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
    needsLandTypeMap,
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

test('只开全局「仅蓝晶」也必须加载土地类型表，否则限制形同虚设', () => {
    // 这条是线上问题的回归：开关打开但没有单种子配置时，曾因提前 return 导致限制全部失效。
    assert.equal(needsLandTypeMap(0, true), true);
    assert.equal(needsLandTypeMap(0, false), false);
    assert.equal(needsLandTypeMap(2, false), true);
    assert.equal(needsLandTypeMap(2, true), true);
});
