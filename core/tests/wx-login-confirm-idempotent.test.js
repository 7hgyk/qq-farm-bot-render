const test = require('node:test');
const assert = require('node:assert/strict');

const { WxLoginTaskManager } = require('../dist/services/wx-login/task-manager.js');

function seedTask(manager, status) {
    const task = {
        id: 'task-1',
        createdAt: Date.now(),
        status,
        session: { cookies: new Map(), uuid: 'uuid-1' },
        qr: Buffer.alloc(0),
    };
    manager.tasks.set(task.id, task);
    return task;
}

test('同一个 oauth code 只兑换一次，并发 confirm 共用同一次调用', async () => {
    const manager = new WxLoginTaskManager();
    seedTask(manager, 'authorized');
    let calls = 0;
    manager.service.confirm = async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 20));
    };

    const [a, b] = await Promise.all([
        manager.confirm('task-1'),
        manager.confirm('task-1'),
    ]);
    assert.equal(calls, 1, '并发两次 confirm 只允许一次真实换票');
    assert.equal(a, 'ready_for_code');
    assert.equal(b, 'ready_for_code');

    // 已经换过票再调用，直接返回状态，不会再打一次请求（否则必 403）
    assert.equal(await manager.confirm('task-1'), 'ready_for_code');
    assert.equal(calls, 1);
});

test('并发 poll 只发一次状态查询，避免两边领到同一个 wx_code', async () => {
    const manager = new WxLoginTaskManager();
    seedTask(manager, 'scanned');
    let calls = 0;
    manager.service.poll = async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 20));
        return 'authorized';
    };

    const [a, b] = await Promise.all([
        manager.poll('task-1'),
        manager.poll('task-1'),
    ]);
    assert.equal(calls, 1, '并发轮询只请求一次');
    assert.equal(a, 'authorized');
    assert.equal(b, 'authorized');
});

test('未扫码时 confirm 仍然报等待授权，不会误发请求', async () => {
    const manager = new WxLoginTaskManager();
    seedTask(manager, 'waiting');
    let calls = 0;
    manager.service.confirm = async () => { calls += 1; };

    await assert.rejects(() => manager.confirm('task-1'), /Waiting for scan authorization/);
    assert.equal(calls, 0);
});

test('换票 403 时重新领取一次 code 并再试，成功则任务继续', async () => {
    const manager = new WxLoginTaskManager();
    seedTask(manager, 'authorized');
    let confirmCalls = 0;
    let pollCalls = 0;
    manager.service.confirm = async () => {
        confirmCalls += 1;
        if (confirmCalls === 1) throw new Error('WeChat authorization callback failed (HTTP 403)');
    };
    manager.service.poll = async () => {
        pollCalls += 1;
        return 'authorized';
    };

    const status = await manager.confirm('task-1');
    assert.equal(status, 'ready_for_code', '重试成功后任务应当可用');
    assert.equal(confirmCalls, 2, '403 后应再换一次票');
    assert.equal(pollCalls, 1, '应先重新领取扫码结果');
});

test('403 后重新领取不到授权时，仍抛回原始错误并保留信息', async () => {
    const manager = new WxLoginTaskManager();
    seedTask(manager, 'authorized');
    manager.service.confirm = async () => {
        throw new Error('WeChat authorization callback failed (HTTP 403) code=abcd… body={"msg":"used"}');
    };
    manager.service.poll = async () => 'expired';

    await assert.rejects(() => manager.confirm('task-1'), /HTTP 403/);
});

test('换票请求只发一次，不因网络失败重试（避免重复消费 oauth code）', async () => {
    const { requestWithFallback } = require('../dist/services/wx-login/net.js');
    const originalFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
        calls += 1;
        throw new Error('socket hang up');
    };
    try {
        await assert.rejects(
            () => requestWithFallback('https://example.invalid/cb', { singleAttempt: true, timeoutMs: 1000 }),
            /socket hang up/,
        );
        assert.equal(calls, 1, 'singleAttempt 只允许一次网络请求');
    } finally {
        global.fetch = originalFetch;
    }
});
