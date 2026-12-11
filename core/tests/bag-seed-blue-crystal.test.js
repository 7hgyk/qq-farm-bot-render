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
