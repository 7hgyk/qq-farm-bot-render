const test = require('node:test');
const assert = require('node:assert/strict');

const { WxLoginService } = require('../dist/services/wx-login/service.js');

test('回调请求带上新版网关要求的 state / guid / qimei36 / UA / Referer', async () => {
    const service = new WxLoginService(async () => ({ guid: 'a'.repeat(32), qimei36: 'b'.repeat(36) }));
    const state = 'a'.repeat(32);
    const qimei36 = 'b'.repeat(36);
    const session = {
        cookies: new Map([['RK', '1']]),
        uuid: 'uuid-1',
        oauthCode: '0111BAxxxx',
        state,
        qimei36,
    };

    const originalFetch = global.fetch;
    let captured = null;
    global.fetch = async (url, init) => {
        captured = { url: String(url), headers: new Headers(init && init.headers) };
        throw new Error('stop here');
    };
    try {
        await assert.rejects(() => service.confirm(session));
    } finally {
        global.fetch = originalFetch;
    }

    assert.ok(captured, '应当发出回调请求');
    const url = new URL(captured.url);
    assert.equal(url.pathname, '/pc_yyb/pcyyb_oauth');
    assert.equal(url.searchParams.get('login_type'), 'WX');
    assert.equal(url.searchParams.get('code'), '0111BAxxxx');
    assert.equal(url.searchParams.get('state'), state, 'state 必须原样带回');

    assert.match(captured.headers.get('user-agent') || '', /YYBAppClient\/5\.10\.8300\.6980/);
    assert.equal(captured.headers.get('referer'), 'https://open.weixin.qq.com/');
    const cookie = captured.headers.get('cookie') || '';
    assert.match(cookie, new RegExp(`guid=${state}`));
    assert.match(cookie, new RegExp(`qimei36=${qimei36}`));
    assert.doesNotMatch(cookie, /RK=1/, '换票不携带 open.weixin 的会话 Cookie');
});

test('创建二维码时生成 32 位随机 state 与 36 位 qimei36，并原样写进扫码链接', async () => {
    const device = { guid: 'a'.repeat(32), qimei36: 'b'.repeat(36) };
    const service = new WxLoginService(async () => device);
    const originalFetch = global.fetch;
    const seen = [];
    global.fetch = async (url, init) => {
        seen.push({ url: String(url), headers: new Headers(init && init.headers) });
        const u = new URL(String(url));
        if (u.hostname === 'open.weixin.qq.com' && u.pathname === '/connect/qrconnect') {
            return new Response('<img src="/connect/qrcode/abc123uuid">', {
                status: 200,
                headers: { 'content-type': 'text/html' },
            });
        }
        return new Response(Buffer.from([0xff, 0xd8, 0xff]), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
        });
    };
    try {
        const { session } = await service.createQrSession();
        const first = new URL(seen[0].url);
        assert.match(seen[0].headers.get('user-agent') || '', /YYBAppClient\/5\.10\.8300\.6980/, '扫码页必须使用官方 UA');
        assert.equal(first.searchParams.get('appid'), 'wxd44977328b36e647');
        assert.equal(first.searchParams.get('redirect_uri'), 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth?login_type=WX');
        assert.match(session.state, /^[0-9a-f]{32}$/);
        assert.equal(first.searchParams.get('state'), session.state, '扫码链接里的 state 必须与会话一致');
        assert.equal(session.state, device.guid, '应用宝 state 应为登记的 PC 设备 guid');
        assert.match(session.qimei36, /^[0-9a-f]{36}$/);
        assert.equal(session.qimei36, device.qimei36);
        assert.equal(session.uuid, 'abc123uuid');
    } finally {
        global.fetch = originalFetch;
    }
});
