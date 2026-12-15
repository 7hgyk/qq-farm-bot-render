export {};
/**
 * 状态快照同步。
 *
 * 容器（Render 免费实例）重启就会清空 data/，账号与 wxCredential 一起丢，
 * 只能重新扫码。这里把 data/ 下的账号、配置加密后推到私有仓库，
 * 新容器启动时先拉回来再初始化 store，账号即可自动换码上线。
 *
 * 凭据只从环境变量读取，代码与仓库里不出现任何令牌：
 *   STATE_SYNC_REPO     owner/name，例如 7hgyk/qq-farm-bot-state
 *   STATE_SYNC_TOKEN    fine-grained PAT，只需要该仓库 Contents: Read and write
 *   STATE_SYNC_KEY      快照加密口令（AES-256-GCM，scrypt 派生）
 *   STATE_SYNC_BRANCH   分支名，默认 state
 *   STATE_SYNC_DISABLED 置 1 可临时关闭
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { getDataDir, ensureDataDir } = require('../config/runtime-paths');
const { createModuleLogger } = require('./logger');

const log = createModuleLogger('state-sync');

const API_ROOT = 'https://api.github.com';
const SNAPSHOT_NAME = 'snapshot.enc';
const META_NAME = '.state-sync.json';
const KEEPALIVE_NAME = '.state-sync-keepalive.json';
const SNAPSHOT_VERSION = 1;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const DEBOUNCE_MS = 20_000;
const INTERVAL_MS = 10 * 60_000;
/** 强制兜底上传间隔，默认 1 小时，可用 STATE_SYNC_INTERVAL_MIN 调整（最小 5 分钟）。 */
function forceIntervalMs(): number {
    const minutes = Number.parseInt(String(process.env.STATE_SYNC_INTERVAL_MIN || ''), 10);
    if (!Number.isFinite(minutes) || minutes <= 0) return 60 * 60_000;
    return Math.max(5, minutes) * 60_000;
}
const KEEPALIVE_INTERVAL_MS = 6 * 24 * 60 * 60_000;
const SKIP_DIRS = new Set(['logs', 'runtime']);
const SKIP_FILES = new Set([META_NAME, KEEPALIVE_NAME]);
const MAGIC = Buffer.from('QFBS1');

let dirty = false;
let pushing: Promise<boolean> | null = null;
let watcher: any = null;
let suppressDepth = 0;
let flushTimer: any = null;
let intervalTimer: any = null;
let forceTimer: any = null;
let keepaliveTimer: any = null;
let keepaliveStore: any = null;

function readConfig() {
    const repo = String(process.env.STATE_SYNC_REPO || '').trim();
    const token = String(process.env.STATE_SYNC_TOKEN || '').trim();
    const key = String(process.env.STATE_SYNC_KEY || '').trim();
    const branch = String(process.env.STATE_SYNC_BRANCH || 'state').trim() || 'state';
    const disabled = String(process.env.STATE_SYNC_DISABLED || '0') === '1';
    return { repo, token, key, branch, disabled, enabled: !disabled && !!repo && !!token && !!key };
}

function isStateSyncConfigured(): boolean {
    return readConfig().enabled;
}

/** 加密口令只用于派生密钥，不落盘、不进日志。 */
function deriveKey(passphrase: string): Buffer {
    return crypto.scryptSync(passphrase, `qq-farm-bot-state-v${SNAPSHOT_VERSION}`, 32);
}

function encryptSnapshot(payload: any): Buffer {
    const { key } = readConfig();
    if (!key) throw new Error('缺少 STATE_SYNC_KEY');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(key), iv);
    const plain = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

function decryptSnapshot(buffer: Buffer): any {
    const { key } = readConfig();
    if (!key) throw new Error('缺少 STATE_SYNC_KEY');
    if (buffer.length < 33 || !buffer.subarray(0, 5).equals(MAGIC)) throw new Error('快照格式不正确');
    const iv = buffer.subarray(5, 17);
    const tag = buffer.subarray(17, 33);
    const body = buffer.subarray(33);
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(key), iv);
    decipher.setAuthTag(tag);
    const plain = zlib.gunzipSync(Buffer.concat([decipher.update(body), decipher.final()]));
    return JSON.parse(plain.toString('utf8'));
}

function collectFiles(): Record<string, string> {
    const root = getDataDir();
    const files: Record<string, string> = {};
    let total = 0;
    const walk = (dir: string, rel: string): void => {
        let entries: any[] = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (SKIP_DIRS.has(entry.name)) continue;
                walk(path.join(dir, entry.name), childRel);
                continue;
            }
            if (!entry.isFile() || SKIP_FILES.has(entry.name)) continue;
            const abs = path.join(dir, entry.name);
            let stat: any;
            try {
                stat = fs.statSync(abs);
            } catch {
                continue;
            }
            if (!stat.size || stat.size > MAX_FILE_BYTES) continue;
            total += stat.size;
            if (total > MAX_TOTAL_BYTES) throw new Error('数据目录过大，放弃本次快照');
            files[childRel] = fs.readFileSync(abs).toString('base64');
        }
    };
    walk(root, '');
    return files;
}

function accountNamesFromFiles(files: Record<string, string>): string[] {
    const raw = files['accounts.json'];
    if (!raw) return [];
    try {
        const data = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
        const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
        return accounts.map((item: any) => String(item?.name || item?.id || '')).filter(Boolean);
    } catch {
        return [];
    }
}

function buildSnapshot(reason: string) {
    const files = collectFiles();
    return {
        v: SNAPSHOT_VERSION,
        updatedAt: Date.now(),
        reason,
        instanceId: String(process.env.FARM_BACKEND_INSTANCE_ID || ''),
        accounts: accountNamesFromFiles(files),
        files,
    };
}

function readMeta(): { updatedAt: number; pushedAt: number; accounts: number } {
    try {
        const raw = fs.readFileSync(path.join(getDataDir(), META_NAME), 'utf8');
        const parsed = JSON.parse(raw);
        return {
            updatedAt: Number(parsed?.updatedAt) || 0,
            pushedAt: Number(parsed?.pushedAt) || 0,
            accounts: Number(parsed?.accounts) || 0,
        };
    } catch {
        return { updatedAt: 0, pushedAt: 0, accounts: 0 };
    }
}

function writeMeta(updatedAt: number, accounts = 0): void {
    try {
        ensureDataDir();
        const file = path.join(getDataDir(), META_NAME);
        suppressDepth += 1;
        fs.writeFileSync(file, JSON.stringify({ updatedAt, pushedAt: Date.now(), accounts: Number(accounts) || 0 }, null, 2));
    } catch (error: any) {
        log.warn(`写入同步元信息失败: ${error.message}`);
    } finally {
        suppressDepth = Math.max(0, suppressDepth - 1);
    }
}

function writeFiles(files: Record<string, string>): number {
    const root = getDataDir();
    ensureDataDir();
    let count = 0;
    suppressDepth += 1;
    try {
        for (const [rel, base64] of Object.entries(files || {})) {
            const target = path.resolve(root, rel);
            // 防止快照里带 ../ 越界写到数据目录之外
            if (!target.startsWith(path.resolve(root) + path.sep)) continue;
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, Buffer.from(String(base64), 'base64'));
            count += 1;
        }
    } finally {
        suppressDepth = Math.max(0, suppressDepth - 1);
    }
    return count;
}

async function ghFetch(pathname: string, init: any = {}): Promise<any> {
    const cfg = readConfig();
    if (!cfg.enabled) throw new Error('状态同步未配置');
    const response = await fetch(`${API_ROOT}/repos/${cfg.repo}${pathname}`, {
        method: init.method || 'GET',
        body: init.body,
        headers: {
            authorization: `Bearer ${cfg.token}`,
            accept: 'application/vnd.github+json',
            'user-agent': 'qq-farm-bot-state-sync',
            'content-type': 'application/json',
            ...(init.headers || {}),
        },
    });
    return response;
}

async function readErrorBody(response: any): Promise<string> {
    try {
        const text = await response.text();
        return text.slice(0, 200);
    } catch {
        return '';
    }
}

/** 远端快照 → 明文 payload，空仓库返回 null。 */
async function downloadSnapshot(): Promise<any | null> {
    const cfg = readConfig();
    const response = await ghFetch(`/contents/${SNAPSHOT_NAME}?ref=${encodeURIComponent(cfg.branch)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`拉取快照失败 (HTTP ${response.status}) ${await readErrorBody(response)}`);
    const body = await response.json();
    const raw = Buffer.from(String(body?.content || ''), 'base64');
    if (!raw.length) return null;
    return decryptSnapshot(raw);
}

/**
 * 空仓库没法走 git data API（会报 409 Git Repository is empty），
 * 先用 contents API 建出首个提交，再把 state 分支指过去。
 */
async function bootstrapRepo(snapshot: any): Promise<void> {
    const cfg = readConfig();
    const content = encryptSnapshot(snapshot).toString('base64');
    let response = await ghFetch(`/contents/${SNAPSHOT_NAME}`, {
        method: 'PUT',
        body: JSON.stringify({ message: 'init snapshot', content, branch: cfg.branch }),
    });
    let createdOnBranch = true;
    if (!response.ok) {
        // 分支还不存在时退回默认分支，随后再单独建 state 分支
        createdOnBranch = false;
        response = await ghFetch(`/contents/${SNAPSHOT_NAME}`, {
            method: 'PUT',
            body: JSON.stringify({ message: 'init snapshot', content }),
        });
    }
    if (!response.ok) throw new Error(`初始化仓库失败 (HTTP ${response.status}) ${await readErrorBody(response)}`);
    const info = await response.json();
    const sha = String(info?.commit?.sha || '');
    if (!sha) throw new Error('初始化仓库失败：响应缺少 commit.sha');
    if (!createdOnBranch) {
        const refResponse = await ghFetch('/git/refs', {
            method: 'POST',
            body: JSON.stringify({ ref: `refs/heads/${cfg.branch}`, sha }),
        });
        if (!refResponse.ok) throw new Error(`创建分支失败 (HTTP ${refResponse.status}) ${await readErrorBody(refResponse)}`);
    }
    log.info('远端仓库为空，已写入首个快照提交');
}

/** 用 git data API 重建 orphan 提交，历史永远只有一条，仓库不会越滚越大。 */
async function uploadSnapshot(snapshot: any): Promise<void> {
    try {
        await uploadSnapshotOnce(snapshot);
    } catch (error: any) {
        // 空仓库：先引导出首个提交，再重试一次
        if (/HTTP 409/.test(String(error?.message || ''))) {
            await bootstrapRepo(snapshot);
            await uploadSnapshotOnce(snapshot);
            return;
        }
        throw error;
    }
}

async function uploadSnapshotOnce(snapshot: any): Promise<void> {
    const cfg = readConfig();
    const blobResponse = await ghFetch('/git/blobs', {
        method: 'POST',
        body: JSON.stringify({ content: encryptSnapshot(snapshot).toString('base64'), encoding: 'base64' }),
    });
    if (!blobResponse.ok) throw new Error(`创建 blob 失败 (HTTP ${blobResponse.status}) ${await readErrorBody(blobResponse)}`);
    const blob = await blobResponse.json();

    const treeResponse = await ghFetch('/git/trees', {
        method: 'POST',
        body: JSON.stringify({ tree: [{ path: SNAPSHOT_NAME, mode: '100644', type: 'blob', sha: blob.sha }] }),
    });
    if (!treeResponse.ok) throw new Error(`创建 tree 失败 (HTTP ${treeResponse.status}) ${await readErrorBody(treeResponse)}`);
    const tree = await treeResponse.json();

    const message = `snapshot ${new Date(snapshot.updatedAt).toISOString()} · ${snapshot.accounts.length} account(s) · ${snapshot.reason || 'auto'}`;
    const commitResponse = await ghFetch('/git/commits', {
        method: 'POST',
        body: JSON.stringify({ message, tree: tree.sha, parents: [] }),
    });
    if (!commitResponse.ok) throw new Error(`创建 commit 失败 (HTTP ${commitResponse.status}) ${await readErrorBody(commitResponse)}`);
    const commit = await commitResponse.json();

    const refResponse = await ghFetch(`/git/refs/heads/${encodeURIComponent(cfg.branch)}`, {
        method: 'PATCH',
        body: JSON.stringify({ sha: commit.sha, force: true }),
    });
    if (refResponse.ok) return;
    if (refResponse.status === 422 || refResponse.status === 404) {
        const createResponse = await ghFetch('/git/refs', {
            method: 'POST',
            body: JSON.stringify({ ref: `refs/heads/${cfg.branch}`, sha: commit.sha }),
        });
        if (!createResponse.ok) throw new Error(`创建分支失败 (HTTP ${createResponse.status}) ${await readErrorBody(createResponse)}`);
        return;
    }
    throw new Error(`更新分支失败 (HTTP ${refResponse.status}) ${await readErrorBody(refResponse)}`);
}

/**
 * 启动时调用：必须在 store 初始化之前完成，
 * 否则空数据会先写入磁盘、还把远端快照判定成旧数据。
 */
async function restoreStateSync(): Promise<{ restored: boolean; reason: string; accounts?: string[]; updatedAt?: number; error?: string }> {
    const cfg = readConfig();
    if (!cfg.enabled) {
        log.info('状态同步未启用（缺少 STATE_SYNC_REPO / STATE_SYNC_TOKEN / STATE_SYNC_KEY）');
        return { restored: false, reason: 'disabled' };
    }
    try {
        const remote = await downloadSnapshot();
        if (!remote) {
            log.info('远端还没有快照，按全新实例启动');
            return { restored: false, reason: 'empty' };
        }
        const localMeta = readMeta();
        const hasLocalData = fs.existsSync(path.join(getDataDir(), 'accounts.json'));
        if (hasLocalData && localMeta.updatedAt >= Number(remote.updatedAt || 0)) {
            log.info('本地数据不比远端旧，保留本地');
            return { restored: false, reason: 'local-newer', updatedAt: localMeta.updatedAt };
        }
        const count = writeFiles(remote.files || {});
        writeMeta(Number(remote.updatedAt) || Date.now(), Array.isArray(remote.accounts) ? remote.accounts.length : 0);
        const names = Array.isArray(remote.accounts) ? remote.accounts : [];
        log.info(`已从快照恢复 ${count} 个文件、${names.length} 个账号: ${names.join(', ') || '（无）'}`);
        return { restored: true, reason: 'ok', accounts: names, updatedAt: Number(remote.updatedAt) || 0 };
    } catch (error: any) {
        log.error(`恢复快照失败: ${error.message}`);
        return { restored: false, reason: 'error', error: String(error?.message || error) };
    }
}

async function flushStateSync(reason = 'manual'): Promise<boolean> {
    const cfg = readConfig();
    if (!cfg.enabled) return false;
    if (pushing) return pushing;
    pushing = (async () => {
        try {
            const snapshot = buildSnapshot(reason);
            const previous = readMeta();
            if (!snapshot.accounts.length && !previous.accounts) {
                // 全新实例、还没扫过号：没有任何可备份的内容，
                // 推上去只会用空数据盖掉旧快照，直接跳过。
                dirty = false;
                log.info('本地没有账号，跳过空快照上传');
                return false;
            }
            await uploadSnapshot(snapshot);
            writeMeta(snapshot.updatedAt, snapshot.accounts.length);
            dirty = false;
            log.info(`已上传快照（${snapshot.accounts.length} 个账号，原因 ${reason}）`);
            return true;
        } catch (error: any) {
            log.warn(`上传快照失败: ${error.message}`);
            return false;
        } finally {
            pushing = null;
            // 上传期间又有变化：立刻重新排一次，别等到 10 分钟兜底。
            if (dirty) markDirty();
        }
    })();
    return pushing;
}

function markDirty(): void {
    dirty = true;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        if (dirty) void flushStateSync('change');
    }, DEBOUNCE_MS);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

function startWatcher(): void {
    if (watcher) return;
    const root = getDataDir();
    ensureDataDir();
    try {
        watcher = fs.watch(root, { recursive: true }, (_event: string, filename: string) => {
            if (suppressDepth > 0) return;
            const name = String(filename || '').replace(/\\/g, '/');
            if (!name || name.includes(META_NAME) || name.includes(KEEPALIVE_NAME)) return;
            // 日志与运行时文件不属于账号状态，写一次就触发一次同步纯属浪费。
            if (/^(logs|runtime)(\/|$)/.test(name)) return;
            markDirty();
        });
        if (watcher && typeof watcher.on === 'function') {
            watcher.on('error', (error: any) => log.warn(`监听数据目录失败: ${error?.message || error}`));
        }
    } catch (error: any) {
        log.warn(`无法监听数据目录: ${error.message}`);
    }
}

/** 启动后台同步：数据变化后 20 秒合并上传，另有 10 分钟兜底。 */
function startStateSync(payload: { store?: any } = {}): void {
    const cfg = readConfig();
    if (!cfg.enabled) return;
    keepaliveStore = payload.store || keepaliveStore;
    startWatcher();
    if (!intervalTimer) {
        intervalTimer = setInterval(() => {
            if (dirty) void flushStateSync('interval');
        }, INTERVAL_MS);
        if (typeof intervalTimer.unref === 'function') intervalTimer.unref();
    }
    if (!forceTimer) {
        // 数据没变化也定时传一次：快照时间戳保持新鲜，恢复时日志一眼能看出是什么时候的状态。
        forceTimer = setInterval(() => { void flushStateSync('scheduled'); }, forceIntervalMs());
        if (typeof forceTimer.unref === 'function') forceTimer.unref();
    }
    if (!keepaliveTimer) {
        keepaliveTimer = setInterval(() => { void refreshCredentials('keepalive'); }, KEEPALIVE_INTERVAL_MS);
        if (typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();
    }
    log.info(`状态同步已启用: ${cfg.repo}@${cfg.branch}`);
    // 启动 1 分钟后做一次基线快照，保证新扫的号第一时间有备份。
    const first = setTimeout(() => { void flushStateSync('startup'); }, 60_000);
    if (typeof first.unref === 'function') first.unref();
}

/**
 * 凭据保鲜：refresh_token 有约 30 天窗口，定期续一次把窗口往后推。
 * 返回是否真的有账号被刷新（用来决定要不要立刻同步）。
 */
async function refreshCredentials(reason = 'manual'): Promise<number> {
    const store = keepaliveStore;
    if (!store || typeof store.getAccounts !== 'function') return 0;
    let refreshed = 0;
    let accounts: any[] = [];
    try {
        accounts = store.getAccounts().accounts || [];
    } catch {
        return 0;
    }
    for (const account of accounts) {
        const credential = account?.wxCredential;
        if (credential?.channel === 'pcmgr' && credential.pcmgr) {
            try {
                const { renewPcmgrCredential } = require('./wx-login/pcmgr');
                const next = await renewPcmgrCredential(credential.pcmgr);
                store.addOrUpdateAccount({ id: account.id, wxCredential: { ...credential, pcmgr: next } });
                refreshed += 1;
                log.info(`已刷新 ${account.name} 的电脑管家凭据，原因 ${reason}`);
            } catch (error: any) {
                log.warn(`刷新 ${account?.name || account?.id} 电脑管家凭据失败: ${error.message}`);
            }
            continue;
        }
        if (!credential || !credential.refreshToken) continue;
        try {
            const { wxLoginTaskManager } = require('./wx-login/task-manager');
            const before = String(credential.refreshToken);
            const next = await wxLoginTaskManager.service.refreshCredential(credential);
            store.addOrUpdateAccount({ id: account.id, wxCredential: next });
            refreshed += 1;
            const rotated = String(next?.refreshToken || '') !== before;
            log.info(`已刷新 ${account.name} 的应用宝凭据${rotated ? '（refresh_token 已轮换）' : '（refresh_token 未变化）'}，原因 ${reason}`);
        } catch (error: any) {
            log.warn(`刷新 ${account?.name || account?.id} 凭据失败: ${error.message}`);
        }
    }
    if (refreshed) markDirty();
    return refreshed;
}

function stopStateSync(): void {
    if (watcher) {
        try { watcher.close(); } catch {}
        watcher = null;
    }
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
    if (forceTimer) { clearInterval(forceTimer); forceTimer = null; }
    if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null; }
}

module.exports = {
    isStateSyncConfigured,
    restoreStateSync,
    startStateSync,
    flushStateSync,
    refreshCredentials,
    stopStateSync,
    // 便于测试：不导出到生产调用路径
    __test__: {
        forceIntervalMs,
        encryptSnapshot,
        decryptSnapshot,
        buildSnapshot,
        collectFiles,
        writeFiles,
        readMeta,
        writeMeta,
    },
};
