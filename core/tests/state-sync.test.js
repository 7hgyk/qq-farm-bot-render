const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MODULE_PATH = '../dist/services/state-sync.js';

function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-sync-'));
    process.env.FARM_DATA_DIR = dir;
    process.env.STATE_SYNC_REPO = '7hgyk/qq-farm-bot-state';
    process.env.STATE_SYNC_TOKEN = 'test-token';
    process.env.STATE_SYNC_KEY = 'test-passphrase';
    delete process.env.STATE_SYNC_DISABLED;
    delete require.cache[require.resolve(MODULE_PATH)];
    const mod = require(MODULE_PATH);
    return { dir, mod };
}

function ok(body) {
    return { status: 200, ok: true, json: async () => body, text: async () => '' };
}

function notFound() {
    return { status: 404, ok: false, json: async () => ({ message: 'Not Found' }), text: async () => 'Not Found' };
}

test('快照加解密可往返，篡改后无法解密', () => {
    const { mod } = setup();
    const payload = {
        v: 1,
        updatedAt: 1700000000000,
        accounts: ['测试号'],
        files: { 'accounts.json': Buffer.from('{"accounts":[]}').toString('base64') },
    };
    const buffer = mod.__test__.encryptSnapshot(payload);
    assert.deepEqual(mod.__test__.decryptSnapshot(buffer), payload);

    const tampered = Buffer.from(buffer);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => mod.__test__.decryptSnapshot(tampered));
});

test('空数据目录时从远端快照恢复账号文件', async () => {
    const { dir, mod } = setup();
    const payload = {
        v: 1,
        updatedAt: Date.now(),
        accounts: ['测试号'],
        files: {
            'accounts.json': Buffer.from(JSON.stringify({ accounts: [{ id: '1', name: '测试号', code: 'c1' }], nextId: 2 })).toString('base64'),
            'account-configs/1.json': Buffer.from(JSON.stringify({ note: '配置' })).toString('base64'),
        },
    };
    const buffer = mod.__test__.encryptSnapshot(payload);
    global.fetch = async () => ok({ content: buffer.toString('base64') });

    const result = await mod.restoreStateSync();
    assert.equal(result.restored, true);
    assert.deepEqual(result.accounts, ['测试号']);

    const accounts = JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'));
    assert.equal(accounts.accounts[0].name, '测试号');
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'account-configs', '1.json'), 'utf8'));
    assert.equal(config.note, '配置');
});

test('本地数据比远端新时保留本地，不覆盖', async () => {
    const { dir, mod } = setup();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ accounts: [{ id: '9', name: '本地号' }], nextId: 10 }));
    mod.__test__.writeMeta(Date.now() + 60_000);

    const stale = mod.__test__.encryptSnapshot({ v: 1, updatedAt: Date.now() - 60_000, accounts: ['旧号'], files: {} });
    global.fetch = async () => ok({ content: stale.toString('base64') });

    const result = await mod.restoreStateSync();
    assert.equal(result.restored, false);
    assert.equal(result.reason, 'local-newer');
    const accounts = JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'));
    assert.equal(accounts.accounts[0].name, '本地号');
});

test('远端还没有快照时按全新实例启动', async () => {
    const { mod } = setup();
    global.fetch = async () => notFound();
    const result = await mod.restoreStateSync();
    assert.equal(result.restored, false);
    assert.equal(result.reason, 'empty');
});

test('上传快照走 blob → tree → commit → ref 四步，内容加密且含账号名', async () => {
    const { dir, mod } = setup();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ accounts: [{ id: '1', name: '测试号', code: 'c1' }], nextId: 2 }));

    const calls = [];
    global.fetch = async (url, init = {}) => {
        const target = String(url);
        calls.push({ url: target, method: init.method || 'GET', body: init.body });
        if (target.endsWith('/git/blobs')) return ok({ sha: 'blob-sha' });
        if (target.endsWith('/git/trees')) return ok({ sha: 'tree-sha' });
        if (target.endsWith('/git/commits')) return ok({ sha: 'commit-sha' });
        if (target.includes('/git/refs/heads/state')) return ok({ ref: 'refs/heads/state' });
        return ok({});
    };

    const pushed = await mod.flushStateSync('test');
    assert.equal(pushed, true);
    assert.equal(calls.length, 4);
    assert.ok(calls[0].url.endsWith('/git/blobs'));
    assert.ok(calls[3].method === 'PATCH');

    const blob = JSON.parse(calls[0].body);
    const snapshot = mod.__test__.decryptSnapshot(Buffer.from(blob.content, 'base64'));
    assert.deepEqual(snapshot.accounts, ['测试号']);
    assert.ok(snapshot.files['accounts.json']);
});

test('缺少环境变量时整体不启用', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-sync-'));
    process.env.FARM_DATA_DIR = dir;
    delete process.env.STATE_SYNC_REPO;
    delete process.env.STATE_SYNC_TOKEN;
    delete process.env.STATE_SYNC_KEY;
    delete require.cache[require.resolve(MODULE_PATH)];
    const mod = require(MODULE_PATH);

    assert.equal(mod.isStateSyncConfigured(), false);
    const result = await mod.restoreStateSync();
    assert.equal(result.restored, false);
    assert.equal(result.reason, 'disabled');
    assert.equal(await mod.flushStateSync('test'), false);
});

test('还没扫过号时不上传空快照，避免盖掉旧备份', async () => {
    const { dir, mod } = setup();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ accounts: [], nextId: 1 }));
    const calls = [];
    global.fetch = async (url) => { calls.push(String(url)); return ok({ sha: 'x' }); };

    const pushed = await mod.flushStateSync('startup');
    assert.equal(pushed, false);
    assert.equal(calls.length, 0, '不应调用任何 GitHub 接口');
});

test('账号被删到 0 时仍会同步，让删除操作也持久化', async () => {
    const { dir, mod } = setup();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ accounts: [], nextId: 3 }));
    mod.__test__.writeMeta(Date.now() - 60_000, 2);

    const calls = [];
    global.fetch = async (url, init = {}) => {
        const target = String(url);
        calls.push(target);
        if (target.endsWith('/git/blobs')) return ok({ sha: 'blob-sha' });
        if (target.endsWith('/git/trees')) return ok({ sha: 'tree-sha' });
        if (target.endsWith('/git/commits')) return ok({ sha: 'commit-sha' });
        return ok({ ref: 'refs/heads/state' });
    };

    assert.equal(await mod.flushStateSync('delete'), true);
    assert.equal(calls.length, 4);
});

test('强制上传间隔默认 1 小时，可用环境变量调整且不小于 5 分钟', () => {
    const { mod } = setup();
    delete process.env.STATE_SYNC_INTERVAL_MIN;
    assert.equal(mod.__test__.forceIntervalMs(), 3600000);

    process.env.STATE_SYNC_INTERVAL_MIN = '30';
    assert.equal(mod.__test__.forceIntervalMs(), 1800000);

    process.env.STATE_SYNC_INTERVAL_MIN = '1';
    assert.equal(mod.__test__.forceIntervalMs(), 300000, '最小 5 分钟');

    process.env.STATE_SYNC_INTERVAL_MIN = 'abc';
    assert.equal(mod.__test__.forceIntervalMs(), 3600000);
    delete process.env.STATE_SYNC_INTERVAL_MIN;
});
