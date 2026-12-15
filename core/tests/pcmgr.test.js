const test = require('node:test');
const assert = require('node:assert/strict');
const {
    exchangePcmgrCode,
    __test__,
} = require('../dist/services/wx-login/pcmgr.js');

function encodeExchange(body) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
}

test('电脑管家 code 换票：校验业务码、scope 和身份', async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => encodeExchange({
        ret: 0,
        data: {
            resp: {
                retCode: 0,
                accountId: '123456789',
                loginkey: 'test-login-key',
                renewalTime: '5097600',
                wxscope: 'snsapi_login,snsapi_runtime_pcsdk',
                thirdPartyAccInfo: { bindAccount: 'openid-x', unionId: 'union-x', nickName: 'demo', headUrl: 'https://avatar' },
            },
        },
    });
    try {
        const cred = await exchangePcmgrCode('code-abc', 'a'.repeat(32));
        assert.equal(cred.accountId, '123456789');
        assert.equal(cred.loginKey, 'test-login-key');
        assert.equal(cred.openid, 'openid-x');
        assert.equal(cred.nickname, 'demo');
        assert.equal(cred.renewIntervalSec, 5097600);
    } finally {
        global.fetch = originalFetch;
    }
});

test('电脑管家 code 换票：缺 snsapi_runtime_pcsdk 或 retCode 非 0 必须拒绝', async () => {
    const originalFetch = global.fetch;
    const cases = [
        { ret: 0, data: { resp: { retCode: 0, accountId: '1', loginkey: 'k', wxscope: 'snsapi_login' } } },
        { ret: 0, data: { resp: { retCode: 2, accountId: '1', loginkey: 'k', wxscope: 'snsapi_runtime_pcsdk' } } },
        { ret: 1, data: { resp: { retCode: 0, accountId: '1', loginkey: 'k', wxscope: 'snsapi_runtime_pcsdk' } } },
    ];
    try {
        for (const body of cases) {
            global.fetch = async () => encodeExchange(body);
            await assert.rejects(() => exchangePcmgrCode('code-abc', 'a'.repeat(32)));
        }
    } finally {
        global.fetch = originalFetch;
    }
});

test('20138 回包解析：result 为 0 时取字段 3 的 buffer，非 0 拒绝', () => {
    const pbBytes = __test__.pbBytes;
    const valid = Buffer.concat([__test__.pbInt(1, 0), pbBytes(3, Buffer.from('ZmFrZS1idWZmZXI='))]);
    assert.equal(__test__.parseBufferResponse(valid), 'ZmFrZS1idWZmZXI=');

    const rejected = Buffer.concat([__test__.pbInt(1, 7), pbBytes(3, Buffer.from('ZmFrZS1idWZmZXI='))]);
    assert.throws(() => __test__.parseBufferResponse(rejected), /rejected: code=7/);

    const empty = __test__.pbInt(1, 0);
    assert.throws(() => __test__.parseBufferResponse(empty), /no login buffer/);
});

test('电脑管家凭据校验：accountId / loginKey / clientGuid 格式', () => {
    const base = { accountId: '42', loginKey: 'k', clientGuid: 'b'.repeat(32), openid: 'o', renewedAt: 1, renewIntervalSec: 10 };
    assert.ok(__test__.validPcmgrCredential(base));
    assert.equal(__test__.validPcmgrCredential({ ...base, accountId: 'abc' }), null);
    assert.equal(__test__.validPcmgrCredential({ ...base, accountId: '0' }), null);
    assert.equal(__test__.validPcmgrCredential({ ...base, loginKey: '' }), null);
    assert.equal(__test__.validPcmgrCredential({ ...base, clientGuid: 'NOT-HEX' }), null);
    assert.equal(__test__.validPcmgrCredential({ ...base, clientGuid: 'A'.repeat(32) }), null);
});
