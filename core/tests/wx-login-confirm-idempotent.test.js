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
