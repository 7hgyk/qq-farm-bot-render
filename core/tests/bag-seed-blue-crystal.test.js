const assert = require('node:assert/strict');
const test = require('node:test');

const {
    DEFAULT_ACCOUNT_CONFIG,
    globalConfig,
    normalizeAccountConfig,
} = require('../dist/models/store/shared-state');
const {
    applyConfigSnapshot,
    getBagSeedBlueCrystalOnly,
} = require('../dist/models/store/account-config');
const {
    resolveEffectiveSeedLandTypes,
    resolveSeedLandTypes,
    rankLayoutsByBlueCrystal,
} = require('../dist/services/farm/planting');

test('背包种子仅种蓝晶土地默认开启', () => {
    assert.equal(DEFAULT_ACCOUNT_CONFIG.bagSeedBlueCrystalOnly, true);
    assert.equal(normalizeAccountConfig({}).bagSeedBlueCrystalOnly, true);
    assert.equal(normalizeAccountConfig({ bagSeedBlueCrystalOnly: false }).bagSeedBlueCrystalOnly, false);
});

test('蓝晶专用开关可以往返读写', () => {
    const accountId = '__blue_crystal_only_test__';
    try {
        const off = applyConfigSnapshot({ bagSeedBlueCrystalOnly: false }, { accountId, persist: false });
        assert.equal(off.bagSeedBlueCrystalOnly, false);
        assert.equal(getBagSeedBlueCrystalOnly(accountId), false);

        const on = applyConfigSnapshot({ bagSeedBlueCrystalOnly: true }, { accountId, persist: false });
        assert.equal(on.bagSeedBlueCrystalOnly, true);
        assert.equal(getBagSeedBlueCrystalOnly(accountId), true);
    } finally {
        delete globalConfig.accountConfigs[accountId];
    }
});

test('未配置过该字段的老账号仍按默认打开处理', () => {
    const accountId = '__blue_crystal_only_legacy__';
    try {
        // 老配置文件里没有这个键，归一化后应当补成 true
        const legacy = normalizeAccountConfig({ bagSeedMultiLandReservationEnabled: false });
        assert.equal(legacy.bagSeedBlueCrystalOnly, true);
        assert.equal(legacy.bagSeedMultiLandReservationEnabled, false);
    } finally {
        delete globalConfig.accountConfigs[accountId];
    }
});

test('土地限制优先级：单种子显式配置 ＞ 全局仅蓝晶 ＞ 不限制', () => {
    // 全局开启，种子没单独配 → 只种蓝晶
    assert.deepEqual(resolveEffectiveSeedLandTypes(null, true, true), ['blue-crystal']);
    // 全局开启，种子单独配了黑土 → 以单独配置为准
    assert.deepEqual(resolveEffectiveSeedLandTypes(['black'], true, true), ['black']);
    // 全局关闭 → 不限制
    assert.equal(resolveEffectiveSeedLandTypes(null, false, true), null);
    // 拿不到土地类型表 → 不限制，避免整轮种不下去
    assert.equal(resolveEffectiveSeedLandTypes(null, true, false), null);
    assert.equal(resolveEffectiveSeedLandTypes(['black'], true, false), null);
});

test('单独种子的土地配置解析：空数组与全选都等于不限制', () => {
    const all = ['blue-crystal', 'purple-gold', 'gold', 'black', 'red', 'normal'];
    assert.equal(resolveSeedLandTypes({}, 1), null);
    assert.equal(resolveSeedLandTypes({ 1: [] }, 1), null);
    assert.equal(resolveSeedLandTypes({ 1: all }, 1), null);
    assert.deepEqual(resolveSeedLandTypes({ 1: ['blue-crystal'] }, 1), ['blue-crystal']);
});

test('2x2 布局按蓝晶数量降序，凑不出四方福地时选蓝晶最多的地块', () => {
    // 地块类型：1-4 全蓝晶（可组成四方福地），5/6/7/8 三蓝一普通，9-12 全普通
    const landTypeById = new Map([
        [1, 'blue-crystal'], [2, 'blue-crystal'], [3, 'blue-crystal'], [4, 'blue-crystal'],
        [5, 'blue-crystal'], [6, 'blue-crystal'], [7, 'blue-crystal'], [8, 'normal'],
        [9, 'normal'], [10, 'normal'], [11, 'normal'], [12, 'normal'],
    ]);
    const layouts = [
        { anchorLandId: 1, landIds: [1, 2, 3, 4] },
        { anchorLandId: 5, landIds: [5, 6, 7, 8] },
        { anchorLandId: 9, landIds: [9, 10, 11, 12] },
    ];
    const ranked = rankLayoutsByBlueCrystal(layouts, landTypeById);
    assert.deepEqual(ranked.map(item => item.anchorLandId), [1, 5], '全是普通土的地块被剔除');
});

test('蓝晶最多个数相同时按锚点地块序号稳定排序', () => {
    const landTypeById = new Map([
        [1, 'blue-crystal'], [2, 'blue-crystal'], [3, 'normal'], [4, 'normal'],
        [5, 'blue-crystal'], [6, 'blue-crystal'], [7, 'normal'], [8, 'normal'],
    ]);
    const layouts = [
        { anchorLandId: 5, landIds: [5, 6, 7, 8] },
        { anchorLandId: 1, landIds: [1, 2, 3, 4] },
    ];
    const ranked = rankLayoutsByBlueCrystal(layouts, landTypeById);
    assert.deepEqual(ranked.map(item => item.anchorLandId), [1, 5]);
});

test('没有土地类型表时 2x2 蓝晶优先直接返回空，保持不误种', () => {
    assert.deepEqual(rankLayoutsByBlueCrystal([{ anchorLandId: 1, landIds: [1, 2, 3, 4] }], undefined), []);
    assert.deepEqual(rankLayoutsByBlueCrystal([{ anchorLandId: 1, landIds: [1, 2, 3, 4] }], new Map()), []);
});
