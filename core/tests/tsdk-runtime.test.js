const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

function httpStub() {
    const request = new EventEmitter();
    request.destroy = () => { request.destroyed = true; request.emit('close'); };
    request.end = () => {};
    return request;
}
const { EventEmitter } = require('node:events');

const {
    MINI_PROGRAM_APP_IDS,
    TSDK_SHA256,
    TSDK_VERSION,
    TSDK_BUILDS,
    TsdkRuntime,
    resolveTsdkHostProfile,
} = require('../dist/utils/tsdk-runtime');

test('TSDK uses the WeChat mini-program host profile', () => {
    assert.deepEqual(resolveTsdkHostProfile('wx'), {
        appId: MINI_PROGRAM_APP_IDS.wx,
        debugMode: 2,
        platform: 'wx',
    });
});

test('WeChat virtual user paths stay inside the account TSDK directory', () => {
    const dataDir = path.join(os.tmpdir(), 'farm-tsdk-path-test');
    const runtime = new TsdkRuntime({ dataDir });

    assert.equal(runtime.resolveDataPath('wxfile://usr/state.bin'), path.join(dataDir, 'state.bin'));
    assert.throws(
        () => runtime.resolveDataPath('wxfile://usr/../../outside.bin'),
        /TSDK 文件路径越出账号目录/,
    );
});

test('bundled TSDK matches the audited official WeChat build', () => {
    const wasmPath = path.join(__dirname, '..', 'src', 'utils', 'tsdk-wx.wasm');
    const hash = crypto.createHash('sha256').update(fs.readFileSync(wasmPath)).digest('hex');

    assert.equal(TSDK_VERSION, 'v3.9.0.1798014665');
    assert.equal(hash, TSDK_SHA256);
    assert.equal(TSDK_BUILDS.wx.file, 'tsdk-wx.wasm');
});

test('WeChat loads its audited WASM and reports unsupported host calls without user data', async () => {
    const build = TSDK_BUILDS.wx;
    const originalGet = https.get;
    const originalRequest = https.request;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-tsdk-wx-'));
    let runtime;
    try {
        https.get = httpStub;
        https.request = httpStub;
        runtime = new TsdkRuntime({ dataDir });
        await runtime.init();
        runtime.bindUser('synthetic-wx-openid');
        assert.equal(runtime.getDiagnostics().version, build.version);
        assert.equal(runtime.getDiagnostics().wasmSha256, build.sha256);
        assert.equal(path.basename(runtime.getDiagnostics().wasmPath), 'tsdk-wx.wasm');
        const plaintext = Buffer.from('synthetic-wechat-protocol-vector');
        const ciphertext = runtime.transform(plaintext);
        assert.notDeepEqual(ciphertext, plaintext);
        assert.deepEqual(runtime.transform(ciphertext, true), plaintext);
        assert.equal(runtime.createImports().a.e(), 0);
        assert.equal(runtime.getDiagnostics().unsupportedAceVmCalls, 1);
        assert.ok(runtime.getDiagnostics().lastUnsupportedAceVmAt > 0);
        assert.ok(!JSON.stringify(runtime.getDiagnostics()).includes('synthetic-wx-openid'));
        const pkgAssets = require('../package.json').pkg.assets;
        assert.ok(pkgAssets.includes('src/utils/tsdk-wx.wasm'));
        assert.ok(!pkgAssets.includes('src/utils/tsdk.wasm'));
        assert.match(fs.readFileSync(path.join(__dirname, '../Dockerfile'), 'utf8'), /COPY[^\n]+tsdk-wx\.wasm/);
    } finally {
        runtime?.destroy();
        https.get = originalGet;
        https.request = originalRequest;
        assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep));
        assert.ok(path.basename(dataDir).startsWith('farm-tsdk-wx-'));
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('unsupported ACEVM fingerprints exact bounded bytes without executing or retaining task content', () => {
    const runtime = new TsdkRuntime({ dataDir: path.join(os.tmpdir(), 'synthetic-acevm-diagnostics') });
    runtime.memory = new WebAssembly.Memory({ initial: 2 });
    const view = new Uint8Array(runtime.memory.buffer);
    const invoke = runtime.createImports().a.e;
    try {
        assert.equal(runtime.getDiagnostics().lastUnsupportedAceVmTaskHash, '');
        const tasks = [Buffer.from('{"synthetic":"甲"}'), Buffer.from('{"synthetic":"乙"}'), Buffer.from([0xFF, 0xFE])];
        assert.equal(tasks[0].length, tasks[1].length);
        const hashes = [];
        for (const task of tasks) {
            view.set(task, 64);
            view[64 + task.length] = 0;
            assert.equal(invoke(64), 0);
            const result = runtime.getDiagnostics();
            assert.equal(result.lastUnsupportedAceVmTaskHash, crypto.createHash('sha256').update(task).digest('hex'));
            assert.equal(result.lastUnsupportedAceVmTaskBytes, task.length);
            assert.equal(result.lastUnsupportedAceVmTaskReadFailed, false);
            assert.ok(!JSON.stringify(result).includes('synthetic'));
            hashes.push(result.lastUnsupportedAceVmTaskHash);
        }
        assert.notEqual(hashes[0], hashes[1]);
        assert.equal(runtime.getDiagnostics().unsupportedAceVmCalls, tasks.length);
        for (const ptr of [undefined, 0, -1, view.length, Number.NaN]) {
            assert.equal(invoke(ptr), 0);
            const result = runtime.getDiagnostics();
            assert.equal(result.lastUnsupportedAceVmTaskHash, '');
            assert.equal(result.lastUnsupportedAceVmTaskReadFailed, true);
        }
        view.fill(65, 64, 64 + 65537);
        assert.equal(invoke(64), 0);
        assert.equal(runtime.getDiagnostics().lastUnsupportedAceVmTaskReadFailed, true);
        view[64 + 65536] = 0;
        assert.equal(invoke(64), 0);
        assert.equal(runtime.getDiagnostics().lastUnsupportedAceVmTaskBytes, 65536);
        assert.equal(runtime.getDiagnostics().lastUnsupportedAceVmTaskReadFailed, false);
    } finally {
        runtime.destroy();
    }
    const next = new TsdkRuntime({ dataDir: path.join(os.tmpdir(), 'synthetic-acevm-diagnostics') });
    assert.equal(next.getDiagnostics().unsupportedAceVmCalls, 0);
    assert.equal(next.getDiagnostics().lastUnsupportedAceVmTaskHash, '');
    next.destroy();
});

test('compiled pkg layout resolves WeChat WASM asset from src', async () => {
    const vm = require('node:vm');
    const { createRequire } = require('node:module');
    const filename = path.resolve(__dirname, '../dist/utils/tsdk-runtime.js');
    const realRequire = createRequire(filename);
    const sandbox = {
        require: name => name === '../config/runtime-paths'
            ? { getResourcePath: (...parts) => path.resolve(__dirname, '../dist', ...parts) }
            : realRequire(name),
        module: { exports: {} }, exports: {}, __dirname: path.dirname(filename),
        Buffer, WebAssembly, process, console,
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
    const originalGet = https.get;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-tsdk-pkg-'));
    try {
        https.get = () => ({ on() { return this; } });
        const runtime = new sandbox.module.exports.TsdkRuntime({ dataDir });
        try {
            await runtime.init();
            assert.equal(runtime.getDiagnostics().version, TSDK_BUILDS.wx.version);
            assert.equal(runtime.getDiagnostics().wasmSha256, TSDK_BUILDS.wx.sha256);
            assert.equal(path.basename(runtime.getDiagnostics().wasmPath), TSDK_BUILDS.wx.file);
        } finally { runtime.destroy(); }
    } finally {
        https.get = originalGet;
        assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep));
        assert.ok(path.basename(dataDir).startsWith('farm-tsdk-pkg-'));
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
