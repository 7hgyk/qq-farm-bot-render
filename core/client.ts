export {};
/**
 * 主程序 - 进程管理器
 * 负责启动 Web 面板，并管理多个 Bot 子进程
 */
const path = require('node:path');
const fs = require('node:fs');

// tsx/bun 直接跑 client.ts 时用 src，避免 stale dist 缺新路由。
// node client.js / 打包产物仍优先加载已编译的 dist。
const runningFromSource = /\.[cm]?tsx?$/.test(__filename);
const distDir = path.join(__dirname, 'dist');
const baseDir = !runningFromSource && fs.existsSync(distDir) ? './dist' : './src';

// 打包后 worker 由当前可执行文件以 --worker 模式启动
const isWorkerProcess: boolean = process.env.FARM_WORKER === '1';
if (isWorkerProcess) {
    require(`${baseDir}/core/worker`);
} else {
    const bootstrap = async (): Promise<void> => {
        const { restoreStateSync, startStateSync, flushStateSync } = require(`${baseDir}/services/state-sync`);

        // 必须在 store 之前完成：store 在 require 时就会确定数据文件并读取，
        // 恢复晚一步，空数据会先落盘，还会把远端快照判定成旧数据。
        const restored = await restoreStateSync();

        const { randomUUID } = require('node:crypto');
        const { acquireExclusiveLock } = require('@qq-farm-bot/session-contract');
        const { getRuntimePaths } = require(`${baseDir}/config/runtime-paths`);
        const { runtimeDir } = getRuntimePaths();
        const instanceId = randomUUID();
        process.env.FARM_BACKEND_INSTANCE_ID = instanceId;
        const writer = acquireExclusiveLock(path.join(runtimeDir, 'backend-writer.lock'), {
            role: 'backend', instanceId, nonce: randomUUID(), releaseId: process.env.FARM_RELEASE_ID || 'dev',
        }, { childRegistryPath: path.join(runtimeDir, 'backend-children.json') });
        process.once('exit', () => writer.release());

        const {
            startAdminServer, stopAdminServer,
            emitRealtimeStatus,
            emitRealtimeLog,
            emitRealtimeAccountLog,
        } = require(`${baseDir}/controllers/admin`);
        const { createRuntimeEngine } = require(`${baseDir}/runtime/runtime-engine`);
        const { createModuleLogger } = require(`${baseDir}/services/logger`);
        const mainLogger = createModuleLogger('main');
        if (restored.restored) {
            mainLogger.info('state restored from snapshot', {
                accounts: Array.isArray(restored.accounts) ? restored.accounts : [],
                updatedAt: restored.updatedAt || 0,
            });
        }
        const runtimeEngine = createRuntimeEngine({
            processRef: process,
            mainEntryPath: __filename,
            startAdminServer,
            onStatusSync: (accountId: string, status: any) => {
                emitRealtimeStatus(accountId, status);
            },
            onLog: (entry: any, accountId?: string) => {
                // 确保日志条目包含 accountId
                if (accountId && entry) {
                    entry.accountId = accountId;
                }
                emitRealtimeLog(entry);
            },
            onAccountLog: (entry: any) => {
                emitRealtimeAccountLog(entry);
            },
        });

        let closing = false;
        const shutdown = async (exitCode = 0) => {
            if (closing) return;
            closing = true;
            try {
                // 容器被回收前尽量把最新状态推上去，超时就放弃，不能卡住退出。
                await Promise.race([
                    flushStateSync('shutdown'),
                    new Promise(resolve => setTimeout(resolve, 6000)),
                ]);
            } catch {}
            try { await Promise.all([stopAdminServer(), runtimeEngine.detachAllWorkers()]); }
            finally { process.exit(exitCode); }
        };
        process.once('SIGINT', () => { void shutdown(); });
        process.once('SIGTERM', () => { void shutdown(); });

        // 从快照恢复的实例直接拉起账号；正常启动仍保持原来的“不自动启动”。
        await runtimeEngine.start({
            startAdminServer: true,
            autoStartAccounts: restored.restored,
        });
        startStateSync({ store: runtimeEngine.store });
    };

    bootstrap().catch((err: any) => {
        console.error('[main] runtime bootstrap failed:', err && err.message ? err.message : String(err));
        process.exit(1);
    });
}
