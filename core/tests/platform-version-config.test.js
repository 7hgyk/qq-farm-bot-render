const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { Worker } = require('node:worker_threads');
const test = require('node:test');
const config = require('../dist/config/config');

function load(file, overrides = {}) {
    const filename = path.resolve(__dirname, '../dist', file);
    const realRequire = createRequire(filename);
    const sandbox = {
        require: name => overrides[name] || realRequire(name), module: { exports: {} }, exports: {},
        Buffer, process, console: { warn() {}, error: (...args) => { throw new Error(args.join(' ')); } },
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
    return sandbox.module.exports;
}

function memoryStore(initialSystemConfig) {
    let saved = { systemConfig: initialSystemConfig };
    const overrides = {
        '../../config/runtime-paths': { getDataFile: name => name, ensureDataDir() {} },
        './config-storage': {
            createConfigStorage: () => ({
                load: () => saved,
                saveGlobal: value => { saved = JSON.parse(JSON.stringify(value)); },
            }),
        },
    };
    const shared = load('models/store/shared-state.js', overrides);
    const store = load('models/store/global-config.js', { ...overrides, './shared-state': shared });
    return { store, reload: () => shared.loadGlobalConfig(), saved: () => saved };
}

test('legacy shared versions migrate to the verified WeChat default', () => {
    const h = memoryStore({ clientVersion: 'legacy-custom', clientVersionUpdatedAt: Date.now() });
    const saved = h.store.getSystemConfig();
    assert.equal(saved.wxClientVersion, config.DEFAULT_WX_CLIENT_VERSION);
    assert.equal(saved.wxClientVersionUpdatedAt, config.DEFAULT_WX_CLIENT_VERSION_UPDATED_AT);
    assert.equal(saved.platform, 'wx');
    assert.equal(h.saved().systemConfig.wxClientVersion, config.DEFAULT_WX_CLIENT_VERSION);
});

test('WeChat override persists and never changes platform', () => {
    const h = memoryStore(null);
    const defaults = config.getDefaultSystemConfig();
    h.store.setSystemConfig({ ...defaults, deviceInfo: { ...defaults.deviceInfo, sysSoftware: 'configured OS' }, wxClientVersion: 'wx-custom', wxClientVersionUpdatedAt: Date.now() });
    const wxTimestamp = h.store.getSystemConfig().wxClientVersionUpdatedAt;
    h.store.setSystemConfig({ platform: 'qq', clientVersion: 'legacy-custom', clientVersionUpdatedAt: Date.now() });
    h.reload();
    const saved = h.store.getSystemConfig();
    assert.equal(saved.platform, 'wx');
    assert.equal(saved.wxClientVersion, 'wx-custom');
    assert.equal(saved.wxClientVersionUpdatedAt, wxTimestamp);
    h.store.setSystemConfig({ wxClientVersion: 'wx-next' });
    assert.equal(h.store.getSystemConfig().wxClientVersion, 'wx-next');
    assert.equal(h.store.getSystemConfig().deviceInfo.sysSoftware, 'configured OS');
    assert.equal(h.store.getSystemConfig().serverUrl, defaults.serverUrl);
});

test('configuration snapshots and worker starts carry the WeChat version only', () => {
    const saved = config.getRuntimeConfig();
    try {
        config.updateRuntimeConfig({ platform: 'qq', clientVersion: 'legacy-config', wxClientVersion: 'wx-config' });
        const { createRuntimeState } = require('../dist/runtime/runtime-state');
        const state = createRuntimeState({ store: { getConfigSnapshot: () => ({ automation: {} }) } });
        const { createWorkerManager } = load('runtime/worker-manager.js', {
            '../services/scheduler': { createScheduler: () => ({ clear() {} }) },
        });
        const children = [];
        class Child extends EventEmitter {
            messages = [];
            constructor() { super(); children.push(this); }
            postMessage(value) { this.messages.push(value); }
        }
        const manager = createWorkerManager({
            WorkerThread: Child, processRef: process, workerScriptPath: 'synthetic.js',
            workers: {}, globalLogs: [], log() {}, addAccountLog() {},
            buildConfigSnapshotForAccount: state.buildConfigSnapshotForAccount,
        });
        manager.startWorker({ id: 'wx', name: 'wx', platform: 'qq', code: 'synthetic' });
        assert.equal(children.length, 1);
        const start = children[0].messages[0];
        assert.equal(start.config.platform, 'wx');
        assert.equal(start.config.systemClientVersion, 'wx-config');
        assert.equal(start.config.systemWxClientVersion, 'wx-config');
        assert.deepEqual(start.config.systemDeviceInfo, { ...saved.deviceInfo, clientVersion: 'wx-config' });
    } finally { config.updateRuntimeConfig(saved); }
});

test('WeChat worker selects the WeChat protocol, App ID and WASM', async () => {
    const item = await new Promise((resolve, reject) => {
        const worker = new Worker(`
            const { parentPort, workerData } = require('node:worker_threads');
            const { CONFIG, updateRuntimeConfig } = require(workerData.root + '/config/config');
            const { getClientVersion } = require(workerData.root + '/utils/client-profile');
            const { resolveTsdkHostProfile, TSDK_BUILDS } = require(workerData.root + '/utils/tsdk-runtime');
            const { loadProto, types } = require(workerData.root + '/utils/proto');
            const { buildLoginBody, buildHeartbeatBody } = require(workerData.root + '/utils/network');
            updateRuntimeConfig({ platform: 'qq', clientVersion: '1.15.0.2_legacy', wxClientVersion: '1.15.0.2_wx' });
            loadProto().then(() => {
                const login = types.PlayerLoginRequest.decode(buildLoginBody());
                parentPort.postMessage({ platform: CONFIG.platform, version: getClientVersion(), loginVersion: login.device_info.client_version,
                    heartbeatVersion: types.HeartbeatRequest.decode(buildHeartbeatBody(1)).client_version,
                    channel: login.report_data.minigame_channel, host: resolveTsdkHostProfile(CONFIG.platform), build: TSDK_BUILDS[CONFIG.platform] });
            });
        `, { eval: true, workerData: { root: path.resolve(__dirname, '../dist') } });
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => { if (code) reject(new Error('Worker failed: ' + code)); });
    });
    assert.equal(item.platform, 'wx');
    assert.equal(item.version, '1.15.0.2_wx');
    assert.equal(item.loginVersion, item.version);
    assert.equal(item.heartbeatVersion, item.version);
    assert.equal(item.channel, 'other');
    assert.equal(item.host.appId, 'wx5306c5978fdb76e4');
    assert.equal(item.host.deviceText, undefined);
    assert.equal(item.host.userDataPath, undefined);
    assert.equal(item.build.file, 'tsdk-wx.wasm');
});

test('saving or resetting connection settings never restarts live WeChat accounts', () => {
    const saved = config.getRuntimeConfig();
    try {
        const routes = new Map();
        const h = memoryStore(null);
        const { mountAccountRoutes } = load('controllers/admin/account-routes.js', { '../../models/store': h.store });
        let broadcasts = 0;
        mountAccountRoutes({ get() {}, post: (route, handler) => routes.set(route, handler), delete() {}, put() {} }, { provider: {
            getAccounts: () => ({ accounts: [{ id: 'wx' }] }),
            isAccountRunning: () => true,
            restartAccount: () => assert.fail('Must not replay a used Code or disconnect another platform'),
            broadcastConfig: () => broadcasts++,
        } });
        let response;
        const res = { json: value => { response = value; } };
        routes.get('/api/settings/system-config')({ body: { ...saved, wxClientVersion: 'wx-changed' } }, res);
        assert.equal(response.ok, true);
        assert.equal(response.data.saved.wxClientVersion, 'wx-changed');
        routes.get('/api/settings/system-config/reset')({}, res);
        assert.equal(response.ok, true);
        assert.equal(response.data.current.wxClientVersion, config.DEFAULT_WX_CLIENT_VERSION);
        assert.equal(broadcasts, 2);
    } finally { config.updateRuntimeConfig(saved); }
});
