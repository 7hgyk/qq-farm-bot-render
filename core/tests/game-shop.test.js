const test = require('node:test');
const assert = require('node:assert/strict');

const apiPath = require.resolve('../dist/services/farm/api');
const warehousePath = require.resolve('../dist/services/warehouse');
const payPath = require.resolve('../dist/services/pay');

require.cache[apiPath] = {
    id: apiPath,
    filename: apiPath,
    loaded: true,
    exports: {
        async getShopInfo(shopId) {
            if (shopId === 3) {
                return { goods_list: [{ id: 13, bought_num: 0, price: 500000, limit_count: 1, unlocked: true, item_id: 90002, item_count: 1, conds: [] }] };
            }
            return { goods_list: [] };
        },
        async getRefreshShopInfo(shopId) {
            assert.equal(shopId, 8);
            return {
                version: 4,
                slots: [{ slot: 1, item_id: 20525, item_count: 12, cost_item_id: 1001, unit_price: 10000, need: true, max_item_count: 12, discount: '5折' }],
                channels: [
                    { channel: 1, used: 0, limit: 1, costs: [] },
                    { channel: 2, used: 0, limit: 1, costs: [{ item_id: 1004, count: 30 }] },
                ],
                refresh_state: { period_new: true, remind_ad: true, next_refresh_time: 1798200000 },
                show_intro: false,
                ad_id: 0,
            };
        },
    },
};
require.cache[warehousePath] = {
    id: warehousePath,
    filename: warehousePath,
    loaded: true,
    exports: {
        getBag: async () => ({ items: [] }),
        getBagItems: () => [{ id: 1001, count: 500000 }],
        isItemLocked: () => false,
    },
};
require.cache[payPath] = {
    id: payPath,
    filename: payPath,
    loaded: true,
    exports: { getDiamondBalance: async () => 200 },
};

const commerce = require('../dist/services/commerce');

test('game shop returns the four tab metadata and normal shop goods', async () => {
    const pet = await commerce.getGameShop(3);
    assert.equal(pet.label, '宠物');
    assert.deepEqual(pet.shops.map(tab => tab.label), ['种子', '宠物', '道具', '稀有']);
    assert.equal(pet.goods[0].name, '牧羊犬');
    assert.equal(pet.goods[0].price.id, 1001);
    assert.equal(pet.goods[0].price.count, 500000);
    assert.equal(pet.refresh, null);
});

test('rare shop maps cards, channels and diamond refresh cost', async () => {
    const rare = await commerce.getGameShop(8);
    assert.equal(rare.label, '稀有');
    assert.equal(rare.kind, 'rare');
    const card = rare.goods[0];
    assert.equal(card.slot, 1);
    assert.equal(card.name, '森野甜莓种子');
    assert.equal(card.displayCount, 12);
    assert.equal(card.displayPrice, 120000);
    assert.equal(card.price.count, 10000);
    assert.equal(card.limit.remaining, 12);
    assert.equal(card.purchaseStatus, 'available');
    assert.equal(rare.refresh.version, 4);
    assert.equal(rare.refresh.adRemaining, 1);
    assert.equal(rare.refresh.diamondRemaining, 1);
    assert.equal(rare.refresh.diamondCost, 30);
    assert.equal(rare.refresh.diamondCostId, 1004);
    assert.equal(rare.refresh.diamondBalance, 200);
});

test('sold-out rare cards are not purchasable', async () => {
    const original = require.cache[apiPath].exports.getRefreshShopInfo;
    require.cache[apiPath].exports.getRefreshShopInfo = async () => ({
        version: 4,
        slots: [{ slot: 2, item_id: 20525, item_count: 0, cost_item_id: 1004, unit_price: 12, max_item_count: 6 }],
        channels: [],
        refresh_state: {},
    });
    try {
        const rare = await commerce.getGameShop(8);
        assert.equal(rare.goods[0].purchaseStatus, 'sold_out');
        assert.equal(rare.goods[0].purchasable, false);
    } finally {
        require.cache[apiPath].exports.getRefreshShopInfo = original;
    }
});
