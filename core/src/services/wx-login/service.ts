import crypto from 'node:crypto';
import { getNativeWxLoginCode } from './native-protocol';
import { requestWithFallback } from './net';
import { APPSTORE_REFERER, APPSTORE_USER_AGENT, createAppstoreDevice } from './appstore-device';
import type { AppstoreDevice } from './appstore-device';

const QR_CONNECT_URL = 'https://open.weixin.qq.com/connect/qrconnect';
const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const QR_POLL_URL = 'https://long.open.weixin.qq.com/connect/l/qrconnect';
const CALLBACK_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth';
const LOGIN_BUFFER_URL = 'https://yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth';
const REFRESH_TOKEN_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_refresh_token';
const USER_INFO_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_get_user_info';
const OAUTH_APP_ID = 'wxd44977328b36e647';
const USER_AGENT = 'Mozilla/5.0';
// 应用宝新版 pcyyb_oauth 网关（2026-12-11 起）校验官方客户端特征：
// UA 带 YYBAppClient、Referer 指向扫码页、Cookie 带 guid 与 qimei36，缺一项就 -107 RC_NO_AUTH_ERR。
// 2026-12-19 起还要求 qimei36 为已登记的 PC 型设备标识（见 appstore-device.ts）。
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

export interface WxLoginSession {
    cookies: Map<string, string>;
    uuid: string;
    /** 每次会话独立的 32 位十六进制 state，回调必须原样带回（腾讯 2026-12-11 起校验）。 */
    state?: string;
    /** 36 位十六进制设备标识，回调以 Cookie qimei36 提交。 */
    qimei36?: string;
    /** 应用宝设备 guid（与 state 相同，持久化备查）。 */
    deviceGuid?: string;
    oauthCode?: string;
    openid?: string;
    nickname?: string;
    loginBuffer?: string;
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number;
    loginType?: string;
    /** 通道：appstore（应用宝，默认）或 pcmgr（电脑管家）。 */
    channel?: 'appstore' | 'pcmgr';
    /** 电脑管家会话的设备标识（32 位小写十六进制）。 */
    clientGuid?: string;
    pcmgr?: PcmgrCredential;
}

export interface PcmgrCredential {
    accountId: string;
    loginKey: string;
    clientGuid: string;
    openid: string;
    unionId?: string;
    nickname?: string;
    avatar?: string;
    renewedAt: number;
    renewIntervalSec: number;
}

/** 应用宝扫码后可用于免扫码重登的凭据。 */
export interface WxCredential {
    openid: string;
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    loginType: string;
    loginBuffer?: string;
    loginBufferAt?: number;
    channel?: 'appstore' | 'pcmgr';
    pcmgr?: PcmgrCredential;
    deviceGuid?: string;
    deviceQimei36?: string;
}

interface HttpResult {
    status: number;
    body: Buffer;
    headers: Headers;
}

function cookieHeader(cookies: Map<string, string>): string {
    return Array.from(cookies, ([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(cookies: Map<string, string>, headers: Headers): void {
    const headerValue = headers.get('set-cookie');
    const values = typeof (headers as any).getSetCookie === 'function'
        ? (headers as any).getSetCookie()
        : headerValue ? [headerValue] : [];
    for (const value of values) {
        const pair = value.split(';', 1)[0].trim();
        const separator = pair.indexOf('=');
        if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
}

export async function request(url: string, cookies: Map<string, string>, init: RequestInit = {}, timeout = 35_000, options: { singleAttempt?: boolean; headers?: Record<string, string>; extraCookies?: Record<string, string>; skipCookieHeader?: boolean } = {}): Promise<HttpResult> {
    let currentUrl = url;
    let method = init.method || 'GET';
    let body = init.body;
    for (let redirects = 0; redirects <= 5; redirects++) {
        const headers = new Headers(init.headers as any);
        headers.set('User-Agent', USER_AGENT);
        if (cookies.size && !options.skipCookieHeader) headers.set('Cookie', cookieHeader(cookies));
        for (const [name, value] of Object.entries(options.headers || {})) {
            if (name.toLowerCase() === 'user-agent') headers.set('User-Agent', value);
            else headers.set(name, value);
        }
        if (options.extraCookies || options.skipCookieHeader) {
            // 回调只带官方客户端那两枚 Cookie：把 open.weixin 的会话 Cookie 也发到
            // yybadaccess 域会让新网关判定身份不一致（-107）。
            const merged = new Map<string, string>(options.skipCookieHeader ? [] : cookies);
            // 设备 Cookie 只用于回调首跳；跟随 302 到 login_result 时不能泄漏 guid。
            if (redirects === 0) {
                for (const [name, value] of Object.entries(options.extraCookies || {})) merged.set(name, value);
            }
            if (merged.size) headers.set('Cookie', cookieHeader(merged));
            else headers.delete('cookie');
        }
        // fetch 网络层失败时 requestWithFallback 会重试并按 IP 直连兜底，
        // 抛出的错误里带有 ENOTFOUND / ECONNRESET 这类真实原因。
        const response = await requestWithFallback(currentUrl, {
            method,
            headers,
            body: typeof body === 'string' || Buffer.isBuffer(body) ? body : undefined,
            timeoutMs: timeout,
            singleAttempt: options.singleAttempt === true,
        });
        storeCookies(cookies, response.headers);
        const location = response.headers.get('location');
        if (response.status < 300 || response.status >= 400 || !location) {
            return { status: response.status, body: response.body, headers: response.headers };
        }
        currentUrl = new URL(location, currentUrl).toString();
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
            method = 'GET';
            body = undefined;
        }
    }
    throw new Error('Too many redirects while contacting WeChat');
}

function requiredCookie(cookies: Map<string, string>, name: string): string {
    const value = cookies.get(name);
    if (!value) throw new Error(`WeChat OAuth callback did not provide ${name}`);
    return value;
}

/**
 * Keep the OAuth callback parser as a fallback. The authoritative profile is
 * fetched from pcyyb_get_user_info after the login buffer is issued.
 */
function extractNickname(body: Buffer): string | undefined {
    let callbackData: unknown;
    try {
        callbackData = JSON.parse(body.toString('utf8'));
    } catch {
        return undefined;
    }

    if (!callbackData || typeof callbackData !== 'object') return undefined;
    let userInfo = (callbackData as Record<string, unknown>).user_info;
    if (typeof userInfo === 'string') {
        try {
            userInfo = JSON.parse(userInfo);
        } catch {
            return undefined;
        }
    }
    if (!userInfo || typeof userInfo !== 'object') return undefined;

    const info = userInfo as Record<string, unknown>;
    for (const key of ['nickname', 'nick_name', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
}

function extractUserInfoNickname(data: unknown): string | undefined {
    if (!data || typeof data !== 'object') return undefined;
    const info = data as Record<string, unknown>;
    for (const key of ['nick_name', 'nickname', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }

    // Some responses wrap the profile in user_info; the Go endpoint normally
    // returns nick_name at the top level, but accepting both keeps parsing
    // compatible with deployed response variants.
    let nested = info.user_info;
    if (typeof nested === 'string') {
        try {
            nested = JSON.parse(nested);
        } catch {
            nested = undefined;
        }
    }
    return extractUserInfoNickname(nested);
}

async function fetchUserInfo(
    cookies: Map<string, string>,
    openid: string,
    accessToken: string,
): Promise<unknown> {
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(0, 10000));
    const requestId = String(crypto.randomInt(1000, 10000));
    const signature = crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex');
    const response = await request(USER_INFO_URL, cookies, {
        headers: {
            'Ual-Access-Access-Token': accessToken,
            'Ual-Access-Login-Type': '2',
            'Ual-Access-Openid': openid,
            'Ual-Access-Businessid': 'pc_yyb',
            'Ual-Access-Guid': 'web',
            'Ual-Access-Nonce': nonce,
            'Ual-Access-Requestid': requestId,
            'Ual-Access-Signature': signature,
            'Ual-Access-Timestamp': timestamp,
        },
    });
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`Unable to obtain WeChat user info (HTTP ${response.status})`);
    }
    return JSON.parse(response.body.toString('utf8'));
}

export class WxLoginService {
    /** 可注入的涂抹设备签发/登记入口，测试时可替换为离线桩。 */
    constructor(private readonly createDevice: () => Promise<AppstoreDevice> = createAppstoreDevice) {}

    async createQrSession(): Promise<{ session: WxLoginSession; qr: Buffer }> {
        const cookies = new Map<string, string>();
        // 每次扫码都要新建设备身份：qimei36 必须是 snowflake 签发的 PC 型
        // 并完成 pcyyb/subscribe 登记，回调才不会被新网关 403 拒绝。
        const device = await this.createDevice();
        const state = device.guid;
        const qimei36 = device.qimei36;
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: `${CALLBACK_URL}?login_type=WX`,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            state,
            fast_login: '1',
            self_redirect: 'true',
        });
        // 扫码页也要用官方客户端 UA：微信按 UA 决定签发哪种 code，
        // 网关回调时会核对，页面用普通 UA 拿到的 code 一律 -107。
        const page = await request(`${QR_CONNECT_URL}?${params}`, cookies, {}, 35_000, {
            headers: { 'User-Agent': APPSTORE_USER_AGENT },
        });
        if (page.status < 200 || page.status >= 300) throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await request(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, cookies);
        if (qr.status < 200 || qr.status >= 300) throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        return { session: { cookies, uuid, state, qimei36, deviceGuid: state }, qr: qr.body };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const params = new URLSearchParams({ uuid: session.uuid, _: String(Date.now()) });
        const response = await request(`${QR_POLL_URL}?${params}`, session.cookies, {}, 35_000);
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
            if (!code) throw new Error('WeChat authorization response did not include a code');
            session.oauthCode = code;
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    async confirm(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string }> {
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');
        const state = String(session.state || '');
        const params = new URLSearchParams({ login_type: 'WX', code: session.oauthCode, state: state || 'web' });
        // 换票是一次性动作：不许重试，否则服务端已消费、客户端再发一次必得 403。
        // 新版网关还要求官方客户端特征：UA 带 YYBAppClient、Referer 与 guid/qimei36 Cookie。
        const callback = await request(`${CALLBACK_URL}?${params}`, session.cookies, {}, 20_000, {
            singleAttempt: true,
            skipCookieHeader: true,
            headers: { 'Referer': APPSTORE_REFERER, 'User-Agent': APPSTORE_USER_AGENT },
            extraCookies: {
                ...(state ? { guid: state } : {}),
                ...(session.qimei36 ? { qimei36: session.qimei36 } : {}),
            },
        });
        if (callback.status < 200 || callback.status >= 400) {
            // 把服务端回包带上：403 可能只是 code 用过了，也可能是风控/参数问题，
            // 没有 body 就只能瞎猜。日志里 code 只保留前 6 位。
            const bodyHead = callback.body.toString('utf8').replace(/\s+/g, ' ').slice(0, 300);
            const codeHead = String(session.oauthCode || '').slice(0, 6);
            const reason = callback.status === 403 ? '（oauth code 已使用 / 已过期 / 风控拒绝）' : '';
            throw new Error(`WeChat authorization callback failed (HTTP ${callback.status})${reason}: code=${codeHead}… body=${bodyHead || '(空)'}`);
        }
        const nickname = extractNickname(callback.body);
        const openid = requiredCookie(session.cookies, 'openid');
        const accessToken = requiredCookie(session.cookies, 'accesstoken');
        const payload = JSON.stringify({ extInfo: { listS: { unionid: { value: [openid] }, user_id: { value: [openid] }, access_token: { value: [accessToken] } }, listI: { user_type: { value: [0] } } } });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
        const response = await request(LOGIN_BUFFER_URL, session.cookies, {
            method: 'POST', body: payload,
            headers: { 'Content-Type': 'application/json', 'Ual-Access-Businessid': 'pc_yyb_auth', 'Ual-Access-Timestamp': timestamp, 'Ual-Access-Nonce': nonce, 'Ual-Access-Signature': signature },
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Unable to obtain WeChat login buffer (HTTP ${response.status})`);
        const data = JSON.parse(response.body.toString('utf8'));
        const loginBuffer = data?.code === 0 ? data?.ext_info?.list_s?.login_buffer?.value?.[0] : '';
        if (typeof loginBuffer !== 'string' || !loginBuffer) throw new Error('WeChat login buffer response is invalid');
        let userInfoNickname: string | undefined;
        try {
            const userInfo = await fetchUserInfo(session.cookies, openid, accessToken);
            userInfoNickname = extractUserInfoNickname(userInfo);
        } catch {
            // The Go implementation treats profile lookup as best effort.
        }
        const refreshToken = String(session.cookies.get('refreshtoken') || session.cookies.get('refresh_token') || '');
        const loginType = String(session.cookies.get('logintype') || 'WX');
        const expiresIn = Number(session.cookies.get('expires_in'));
        session.cookies.clear();
        session.openid = openid;
        session.nickname = userInfoNickname || nickname;
        session.loginBuffer = loginBuffer;
        session.accessToken = accessToken;
        session.refreshToken = refreshToken;
        session.loginType = loginType;
        session.expiresAt = Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 2 * 60 * 60 * 1000);
        session.deviceGuid = String(session.state || '');
        return { openid, loginBuffer };
    }

    /** 读取扫码结果中的凭据；电脑管家凭据不依赖 access_token。 */
    credentialFromSession(session: WxLoginSession): WxCredential | null {
        if (session.channel === 'pcmgr' && session.pcmgr && session.loginBuffer) {
            return {
                openid: session.openid || `pcmgr:${session.pcmgr.accountId}`,
                accessToken: '',
                refreshToken: '',
                expiresAt: 0,
                loginType: 'WX',
                loginBuffer: session.loginBuffer,
                loginBufferAt: Date.now(),
                channel: 'pcmgr',
                pcmgr: { ...session.pcmgr },
            };
        }
        if (!session.openid || !session.accessToken) return null;
        return {
            openid: session.openid,
            accessToken: session.accessToken,
            refreshToken: session.refreshToken || '',
            expiresAt: session.expiresAt || (Date.now() + 2 * 60 * 60 * 1000),
            loginType: session.loginType || 'WX',
            loginBuffer: session.loginBuffer,
            loginBufferAt: session.loginBuffer ? Date.now() : undefined,
            deviceGuid: session.deviceGuid,
            deviceQimei36: session.qimei36,
        };
    }

    /** 用 openid / access_token 重新获取应用宝 login_buffer。 */
    async fetchLoginBuffer(credential: WxCredential): Promise<string> {
        const cookies = new Map<string, string>([
            ['openid', credential.openid],
            ['accesstoken', credential.accessToken],
        ]);
        if (credential.refreshToken) cookies.set('refreshtoken', credential.refreshToken);
        const payload = JSON.stringify({
            extInfo: {
                listS: {
                    unionid: { value: [credential.openid] },
                    user_id: { value: [credential.openid] },
                    access_token: { value: [credential.accessToken] },
                },
                listI: { user_type: { value: [0] } },
            },
        });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
        const response = await request(LOGIN_BUFFER_URL, cookies, {
            method: 'POST', body: payload,
            headers: { 'Content-Type': 'application/json', 'Ual-Access-Businessid': 'pc_yyb_auth', 'Ual-Access-Timestamp': timestamp, 'Ual-Access-Nonce': nonce, 'Ual-Access-Signature': signature },
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Unable to refresh login buffer (HTTP ${response.status})`);
        const data = JSON.parse(response.body.toString('utf8'));
        const loginBuffer = data?.code === 0 ? data?.ext_info?.list_s?.login_buffer?.value?.[0] : '';
        if (typeof loginBuffer !== 'string' || !loginBuffer) {
            const message = String(data?.msg || data?.message || '').slice(0, 200);
            throw new Error(`Login buffer rejected: code=${String(data?.code)} ${message}`.trim());
        }
        return loginBuffer;
    }

    /** 用 refresh_token 续期 access_token（pc_yyb 业务）。 */
    async refreshCredential(credential: WxCredential): Promise<WxCredential> {
        if (!credential.refreshToken) throw new Error('缺少应用宝 refresh_token，需要重新扫码');
        const payload = JSON.stringify({
            userInfo: {
                openId: credential.openid,
                refreshToken: credential.refreshToken,
                accessToken: credential.accessToken,
                loginType: credential.loginType || 'WX',
            },
        });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${nonce}`).digest('hex');
        const response = await request(REFRESH_TOKEN_URL, new Map(), {
            method: 'POST', body: payload,
            headers: { 'Content-Type': 'application/json', 'Ual-Access-Businessid': 'pc_yyb', 'Ual-Access-Timestamp': timestamp, 'Ual-Access-Nonce': nonce, 'Ual-Access-Signature': signature },
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Unable to refresh login credential (HTTP ${response.status})`);
        const data = JSON.parse(response.body.toString('utf8'));
        if (Number(data?.code) !== 0) {
            const message = String(data?.msg || data?.message || '').slice(0, 200);
            throw new Error(`Refresh token rejected: code=${String(data?.code)} ${message}`.trim());
        }
        const info = data?.user_info || data?.userInfo || {};
        const accessToken = String(info.access_token || info.accessToken || '');
        if (!accessToken) throw new Error('Refresh token response is missing access_token');
        const refreshToken = String(info.refresh_token || info.refreshToken || credential.refreshToken);
        const expiresIn = Number(info.expires_in ?? info.expiresIn);
        return {
            ...credential,
            accessToken,
            refreshToken,
            expiresAt: Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 2 * 60 * 60 * 1000),
        };
    }

    async issueCode(session: WxLoginSession, appId: string): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        return getNativeWxLoginCode(session.loginBuffer, appId);
    }

    destroy(session: WxLoginSession): void {
        session.cookies.clear();
        session.oauthCode = undefined;
        session.openid = undefined;
        session.nickname = undefined;
        session.loginBuffer = undefined;
        session.accessToken = undefined;
        session.refreshToken = undefined;
        session.expiresAt = undefined;
        session.loginType = undefined;
    }
}
