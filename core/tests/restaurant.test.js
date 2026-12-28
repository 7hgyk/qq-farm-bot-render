const test = require('node:test');
const assert = require('node:assert/strict');
const { loadProto, types } = require('../dist/utils/proto');
const cfg = require('../dist/config/restaurantConfig');
const service = require('../dist/services/restaurant/service');

test('restaurant protocols, config tables and item-use list load', async () => {
    await loadProto();
    for (const name of ['RstRestaurant', 'RstGetRestaurantReply', 'RstProcessOrdersRequest', 'RstRecipeProgressOverview', 'RstGetBuildInventoryReply', 'TaskClaimReq', 'GrowthFundClaimReq', 'InviteGiftClaimAllReq', 'OperateRequest', 'RestaurantSceneExtData']) {
        assert.ok(types[name], `missing ${name}`);
    }
    assert.ok(cfg.dishes.length > 400);
    assert.ok(cfg.furniture.length > 50);
    assert.equal(cfg.getRestaurantDish(1901001).name, '酸辣土豆丝');
    assert.equal(cfg.getRestaurantItemUseConfigs().filter(row => String(row.scene || '').includes('餐厅')).length, 7);
});

test('restaurant order request encodes repeated checkout order ids as int64', async () => {
    await loadProto();
    const type = types.RstProcessOrdersRequest;
    const body = type.encode(type.fromObject({
        orders: [{ place_id: 1, client_order_id: 2 }],
        checkout_order_ids: [9000000000],
        timestamp: 1798400000000,
    })).finish();
    const decoded = type.decode(body);
    assert.equal(Number(decoded.orders[0].place_id), 1);
    assert.equal(Number(decoded.checkout_order_ids[0]), 9000000000);
});

test('activity task event conversion keeps task and tier claim state', async () => {
    const reply = {
        activities: [{
            activity: { activity_id: 2026122801, name: '开业大吉' },
            task: {
                tasks: [{ task_id: 1, progress: 4, target: 4, status: 2, desc: '摆放4套桌椅', reward: [{ id: 1001, count: 10 }] }],
                tier_points: 10,
                tiers: [{ tier_id: 1, threshold: 30, status: 2, reward: [{ id: 1001, count: 20 }] }],
            },
        }],
    };
    const events = service.taskEventsFromReply(reply);
    assert.equal(events.length, 1);
    assert.equal(events[0].id, 2026122801);
    assert.equal(events[0].name, '开业大吉');
    assert.equal(events[0].tasks[0].status, 2);
    assert.equal(events[0].tasks[0].rewards[0].count, 10);
    assert.equal(events[0].tiers[0].threshold, 30);
});
