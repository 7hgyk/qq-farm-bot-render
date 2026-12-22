import crypto from 'node:crypto';
import { requestWithFallback } from './net';
import type { PcmgrCredential, WxLoginSession } from './service';

export { };

/**
 * 电脑管家（PCMgr）扫码登录通道。
 *
 * 流程（对齐 YYB-Go-Enhanced internal/pcmgr + internal/qr）：
 * 1. 微信 OAuth 扫码（appid=wx5cd60c5d4817a188，redirect=https://security.guanjia.qq.com/login，state=233）；
 * 2. 长轮询拿到 wx_code 后走 https://jprx.m.qq.com/data/3078/forward 换 accountId / loginKey；
 * 3. 原生命令 20138（conna.gj.qq.com，RSA 引导 + AES-GCM 信封）取 login_buffer；
 * 4. login_buffer 交给 getNativeWxLoginCode 换游戏 Code；
 * 5. 续期：原生命令 20042 轮换 loginKey。
 */

export const PCMGR_OAUTH_APP_ID = 'wx5cd60c5d4817a188';
export const PCMGR_HOST_APP_ID = 'wx5cd60c5d4817a188';
const PCMGR_OAUTH_REDIRECT_URI = 'https://security.guanjia.qq.com/login';
const PCMGR_OAUTH_SCOPE = 'snsapi_login,snsapi_runtime_pcsdk';
const PCMGR_OAUTH_STATE = '233';

const QR_CONNECT_URL = 'https://open.weixin.qq.com/connect/qrconnect';
const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const EXCHANGE_URL = 'https://jprx.m.qq.com/data/3078/forward';
const NATIVE_ENDPOINT = 'http://conna.gj.qq.com/';
const NATIVE_PUBLIC_KEY = 'MIGJAoGBAL6yyUhfCwUl37nvZ1Y3wqLxdIeuM1HegcWfoyWW9TJ3PF/Y8VSgdyuJjsN14F608TG5SlGagfT+i3j7JMqKI/Bq6F+nMISkgvMtrQ5NDsbGwerhop1R3MRxIjkNW4ZBtkElF3QbR41K1vpXRtl1goTbL1YTEm75EHNlFoDBIverAgMBAAE=';
const USER_AGENT = 'Mozilla/5.0';
const MAX_RESPONSE = 2_000_000;

// ---------- protobuf 基础 ----------

function encodeVarint(value: bigint): Buffer {
    let v = value < 0n ? BigInt.asUintN(64, value) : value;
    const out: number[] = [];
    do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v > 0n) b |= 0x80;
        out.push(b);
    } while (v > 0n);
    return Buffer.from(out);
}

function readVarint(raw: Buffer, offset: number): { value: bigint; next: number } {
    let value = 0n;
    let shift = 0n;
    let i = offset;
    for (;;) {
        if (i >= raw.length) throw new Error('truncated PCMgr varint');
        const byte = raw[i++];
        value |= BigInt(byte & 0x7f) << shift;
        if (!(byte & 0x80)) return { value, next: i };
        shift += 7n;
        if (shift > 63n) throw new Error('oversized PCMgr varint');
    }
}

function pbInt(field: number, value: bigint | number): Buffer {
    return Buffer.concat([encodeVarint(BigInt(field) * 8n), encodeVarint(BigInt(value))]);
}

function pbBytes(field: number, value: Buffer): Buffer {
    const len = encodeVarint(BigInt(value.length));
    return Buffer.concat([encodeVarint(BigInt(field) * 8n + 2n), len, value]);
}

interface PbValue {
    wire: number;
    n: bigint;
    b: Buffer;
}

function parsePB(raw: Buffer): Map<number, PbValue> {
    const values = new Map<number, PbValue>();
    let offset = 0;
    while (offset < raw.length) {
        const tag = readVarint(raw, offset);
        offset = tag.next;
        const num = Number(tag.value >> 3n);
        const wire = Number(tag.value & 7n);
        if (!num) throw new Error('invalid PCMgr protobuf tag');
        if (values.has(num)) throw new Error('duplicate PCMgr protobuf field');
        if (wire === 0) {
            const v = readVarint(raw, offset);
            offset = v.next;
            values.set(num, { wire, n: v.value, b: Buffer.alloc(0) });
        } else if (wire === 2) {
            const l = readVarint(raw, offset);
            offset = l.next;
            const len = Number(l.value);
            if (offset + len > raw.length) throw new Error('truncated PCMgr protobuf');
            values.set(num, { wire, n: 0n, b: raw.subarray(offset, offset + len) });
            offset += len;
        } else {
            throw new Error('invalid PCMgr protobuf wire type');
        }
    }
    return values;
}

function pbValue(values: Map<number, PbValue>, field: number): PbValue {
    return values.get(field) || { wire: 0, n: 0n, b: Buffer.alloc(0) };
}

function skipFieldValue(raw: Buffer, offset: number, wire: number): number {
    if (wire === 0) return readVarint(raw, offset).next;
    if (wire === 1) return offset + 8;
    if (wire === 2) {
        const l = readVarint(raw, offset);
        return l.next + Number(l.value);
    }
    if (wire === 5) return offset + 4;
    throw new Error('invalid PCMgr protobuf field wire type');
}

// ---------- 传输层：conna.gj.qq.com ----------

function packetHeader(cmd: number, seq: number, size: number): Buffer {
    const b = Buffer.alloc(56);
    b.writeUInt16BE(11, 0);
    b.writeUInt16BE(cmd, 2);
    b.writeUInt16BE(56, 4);
    b.writeUInt16BE(0x5200, 6);
    b.writeUInt32BE(size >>> 0, 8);
    b.writeUInt32BE(seq >>> 0, 12);
    b.writeUInt16BE(1, 40);
    return b;
}

function readPacket(raw: Buffer, cmd: number, seq: number): Buffer {
    if (raw.length < 56 || raw.length > MAX_RESPONSE
        || raw.readUInt16BE(0) !== 11
        || raw.readUInt16BE(2) !== cmd
        || raw.readUInt16BE(4) !== 56
        || raw.readUInt32BE(8) !== raw.length
        || raw.readUInt32BE(12) !== (seq >>> 0)) {
        throw new Error('PCMgr envelope mismatch');
    }
    return raw.subarray(56);
}

function nonceFor(iv: Buffer, seq: number, response: boolean): Buffer {
    const n = Buffer.from(iv);
    const offset = response ? 4 : 0;
    const next = (n.readUInt32LE(offset) + (seq >>> 0)) >>> 0;
    n.writeUInt32LE(next, offset);
    return n;
}

function gcmSeal(key: Buffer, nonce: Buffer, plain: Buffer): Buffer {
    const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce);
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([ct, cipher.getAuthTag()]);
}

function gcmOpen(key: Buffer, nonce: Buffer, sealed: Buffer): Buffer {
    if (sealed.length < 16) throw new Error('invalid PCMgr ciphertext');
    const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonce);
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
}

function decryptPacket(raw: Buffer, key: Buffer, iv: Buffer, cmd: number, seq: number): Buffer {
    const body = readPacket(raw, cmd, seq);
    const tag = raw.subarray(24, 40);
    const plain = gcmOpen(key, nonceFor(iv, seq, true), Buffer.concat([body, tag]));
    if (plain.length < 64
        || plain.readUInt16BE(0) !== 11
        || plain.readUInt16BE(2) !== cmd
        || plain.readUInt32BE(4) !== (seq >>> 0)
        || (plain.readUInt32BE(8) !== plain.length && !(cmd === 395 && plain.readUInt32BE(8) === 64))) {
        throw new Error('PCMgr authenticated response invalid');
    }
    return plain.subarray(64);
}

function appendKVBlob(dst: Buffer, tag: number, value: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(value.length, 0);
    return Buffer.concat([dst, Buffer.from([tag, 14, 1]), len, value]);
}

function parseKV(raw: Buffer): Map<string, { kind: number; b: Buffer }> {
    if (raw.length < 4) throw new Error('truncated PCMgr bootstrap');
    let count = raw.readUInt32BE(0);
    let offset = 4;
    if (count > 64) throw new Error('oversized PCMgr bootstrap');
    const widths = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 16, 20, -1, -1, -1, -1, 4, -1, 0];
    const values = new Map<string, { kind: number; b: Buffer }>();
    for (let i = 0; i < count; i++) {
        if (raw.length - offset < 2) throw new Error('truncated PCMgr bootstrap key');
        const size = raw.readUInt16BE(offset);
        offset += 2;
        if (size < 1 || size > 128 || raw.length - offset < size + 2) throw new Error('invalid PCMgr bootstrap key');
        let nameBuf = raw.subarray(offset, offset + size);
        offset += size;
        if (nameBuf.length > 0 && nameBuf[nameBuf.length - 1] === 0) nameBuf = nameBuf.subarray(0, nameBuf.length - 1);
        const name = nameBuf.toString('utf8');
        const kind = raw[offset];
        offset += 2;
        if (kind >= widths.length) throw new Error('invalid PCMgr bootstrap type');
        let length = widths[kind];
        if (length <= 0) {
            if (raw.length - offset < 4) throw new Error('truncated PCMgr bootstrap length');
            length = raw.readUInt32BE(offset);
            offset += 4;
            if (length > raw.length - offset) throw new Error('truncated PCMgr bootstrap value');
        }
        if (length > raw.length - offset) throw new Error('truncated PCMgr bootstrap value');
        if (values.has(name)) throw new Error('duplicate PCMgr bootstrap key');
        values.set(name, { kind, b: raw.subarray(offset, offset + length) });
        offset += length;
    }
    if (offset !== raw.length) throw new Error('trailing PCMgr bootstrap data');
    return values;
}

let cachedPublicKey: crypto.KeyObject | undefined;
function pcmgrPublicKey(): crypto.KeyObject {
    if (!cachedPublicKey) {
        cachedPublicKey = crypto.createPublicKey({
            key: Buffer.from(NATIVE_PUBLIC_KEY, 'base64'),
            format: 'der',
            type: 'pkcs1',
        });
    }
    return cachedPublicKey;
}

async function exchangePacket(packet: Buffer): Promise<Buffer> {
    const response = await requestWithFallback(NATIVE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: packet,
        timeoutMs: 20_000,
        singleAttempt: true,
    });
    if (response.status !== 200) throw new Error(`PCMgr transport HTTP ${response.status}`);
    if (response.body.length > MAX_RESPONSE) throw new Error('PCMgr response too large');
    return response.body;
}

/**
 * 执行一条原生命令（仅 20138 取 buffer、20042 轮换 loginKey）。
 * 与 Go 实现一致：不重试，避免一次丢失的响应导致 key 被轮换两次。
 */
export async function callPcmgr(cmd: number, guid: Buffer, request: Buffer): Promise<Buffer> {
    if ((cmd !== 20042 && cmd !== 20138) || guid.length !== 16 || request.length > 1_000_000) {
        throw new Error('invalid PCMgr call');
    }
    const seed = crypto.randomBytes(48);
    let key: Buffer = seed.subarray(0, 16);
    let iv: Buffer = seed.subarray(16, 28);
    let seq = (seed.readUInt32LE(28) & 0x7ffffffe) >>> 0;

    let auth: Buffer = Buffer.alloc(4);
    auth.writeUInt32BE(5, 0);
    auth = appendKVBlob(auth, 1, key);
    auth = appendKVBlob(auth, 2, iv);
    auth = Buffer.concat([auth, Buffer.from([3, 6, 1])]);
    const seqBuf = Buffer.alloc(4);
    seqBuf.writeUInt32LE(seq, 0);
    auth = Buffer.concat([auth, seqBuf, Buffer.from([4, 8, 1]), Buffer.alloc(8)]);
    auth = appendKVBlob(auth, 5, guid);

    const encrypted = crypto.publicEncrypt({ key: pcmgrPublicKey(), padding: crypto.constants.RSA_PKCS1_PADDING }, auth);
    let raw: Buffer = await exchangePacket(Buffer.concat([packetHeader(395, seq, 56 + encrypted.length), encrypted]));
    let plain: Buffer = decryptPacket(raw, key, iv, 395, seq);
    const kv = parseKV(plain);
    const ret = kv.get('ret');
    if (!ret || ret.b.length !== 4 || ret.b.readUInt32LE(0) !== 0) throw new Error('PCMgr bootstrap rejected');
    key = kv.get('session_key')?.b || Buffer.alloc(0);
    iv = kv.get('session_aes_iv')?.b || Buffer.alloc(0);
    const sid = kv.get('session_id')?.b || Buffer.alloc(0);
    if (key.length !== 16 || iv.length !== 12 || sid.length !== 8) throw new Error('PCMgr bootstrap missing session');

    seq = (seq + 1) >>> 0;
    const head = Buffer.concat([
        pbBytes(1, guid),
        pbBytes(2, Buffer.alloc(0)),
        pbBytes(3, Buffer.from('thisisjustatestaccount', 'utf8')),
    ]);
    const body = Buffer.concat([pbInt(1, seq), pbInt(2, cmd), pbBytes(3, head), pbBytes(4, request)]);
    const inner = Buffer.alloc(64);
    inner.writeUInt16BE(11, 0);
    inner.writeUInt16BE(cmd, 2);
    inner.writeUInt32BE(seq, 4);
    inner.writeUInt32BE(64 + body.length, 8);
    inner.writeUInt32BE(2010, 12);
    inner.writeUInt32BE(seq, 36);
    inner.writeUInt32BE(30865, 40);
    inner.writeUInt16BE(1, 60);

    const sealed = gcmSeal(key, nonceFor(iv, seq, false), Buffer.concat([inner, body]));
    const outer = packetHeader(cmd, seq, 56 + sealed.length - 16);
    sid.copy(outer, 16);
    sealed.copy(outer, 24, sealed.length - 16);
    raw = await exchangePacket(Buffer.concat([outer, sealed.subarray(0, sealed.length - 16)]));
    plain = decryptPacket(raw, key, iv, cmd, seq);
    const envelope = parsePB(plain);
    if (pbValue(envelope, 2).n !== BigInt(cmd) || pbValue(envelope, 3).wire !== 2) {
        throw new Error('PCMgr response command mismatch');
    }
    const response = parsePB(pbValue(envelope, 3).b);
    if (pbValue(response, 1).n !== BigInt(seq)) throw new Error('PCMgr response sequence mismatch');
    for (const n of [2, 3]) {
        const code = pbValue(response, n).n;
        if (code !== 0n) throw new Error(`PCMgr command ${cmd} rejected: code=${code}`);
    }
    if (pbValue(response, 4).wire !== 2 || pbValue(response, 4).b.length === 0) {
        throw new Error('PCMgr response missing business data');
    }
    return pbValue(response, 4).b;
}

// ---------- 业务层 ----------

function parseBufferResponse(raw: Buffer): string {
    if (raw.length === 0 || raw.length > MAX_RESPONSE) throw new Error('invalid PCMgr response size');
    let code = 0;
    let buffer = '';
    const seen = new Set<number>();
    let offset = 0;
    while (offset < raw.length) {
        const tag = readVarint(raw, offset);
        offset = tag.next;
        const num = Number(tag.value >> 3n);
        const typ = Number(tag.value & 7n);
        if (num <= 5) {
            if (seen.has(num) || (num === 1 && typ !== 0) || (num !== 1 && typ !== 2)) {
                throw new Error('invalid PCMgr response field');
            }
            seen.add(num);
        }
        if (num === 1) {
            if (typ !== 0) throw new Error('invalid PCMgr result');
            const v = readVarint(raw, offset);
            offset = v.next;
            if (v.value !== BigInt.asUintN(64, BigInt.asIntN(32, v.value))) {
                throw new Error('PCMgr result outside int32 range');
            }
            code = Number(BigInt.asIntN(32, v.value));
        } else if (num === 3) {
            if (typ !== 2) throw new Error('invalid PCMgr buffer');
            const l = readVarint(raw, offset);
            offset = l.next;
            const len = Number(l.value);
            if (offset + len > raw.length) throw new Error('malformed PCMgr buffer');
            buffer = raw.subarray(offset, offset + len).toString('utf8');
            offset += len;
        } else {
            offset = skipFieldValue(raw, offset, typ);
        }
    }
    if (code !== 0) {
        throw new Error(`PCMgr GetLoginBuffer rejected: code=${code}${code === 1 ? '（电脑管家授权被上游拒绝，请改用应用宝扫码登录）' : ''}`);
    }
    if (!buffer) throw new Error('PCMgr response has no login buffer');
    return buffer;
}

function validPcmgrCredential(raw: any): PcmgrCredential | null {
    if (!raw || typeof raw !== 'object') return null;
    const accountId = String(raw.accountId ?? '').trim();
    const loginKey = String(raw.loginKey || '');
    const clientGuid = String(raw.clientGuid || '').trim();
    if (!/^\d+$/.test(accountId) || BigInt(accountId) <= 0n) return null;
    if (!loginKey || loginKey.length > 1024) return null;
    if (!/^[0-9a-f]{32}$/.test(clientGuid)) return null;
    return {
        accountId,
        loginKey,
        clientGuid,
        openid: String(raw.openid || '').trim(),
        ...(raw.unionId ? { unionId: String(raw.unionId) } : {}),
        ...(raw.nickname ? { nickname: String(raw.nickname) } : {}),
        ...(raw.avatar ? { avatar: String(raw.avatar) } : {}),
        renewedAt: Number(raw.renewedAt) || Date.now(),
        renewIntervalSec: Number(raw.renewIntervalSec) || 0,
    };
}

function parsePcmgrJsonInteger(value: any): bigint | null {
    try {
        const text = typeof value === 'number' ? String(Math.trunc(value)) : String(value ?? '').trim();
        if (!/^-?\d+$/.test(text)) return null;
        return BigInt(text);
    } catch {
        return null;
    }
}

/**
 * 用扫码拿到的 wx oauth code 换电脑管家凭据。
 * 换互联网关：POST https://jprx.m.qq.com/data/3078/forward
 */
export async function exchangePcmgrCode(code: string, clientGuid: string): Promise<PcmgrCredential> {
    if (!code) throw new Error('PCMgr authorize code missing');
    if (!/^[0-9a-f]{32}$/.test(clientGuid)) throw new Error('invalid PCMgr clientGuid');
    const body = JSON.stringify({ req: { platType: 3, loginAccType: 32, authCode: code, clientGuid } });
    const response = await requestWithFallback(EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
        body,
        timeoutMs: 20_000,
        singleAttempt: true,
    });
    if (response.status !== 200) throw new Error(`PCMgr code exchange HTTP ${response.status}`);
    let result: any;
    try {
        result = JSON.parse(response.body.toString('utf8'));
    } catch {
        throw new Error('invalid PCMgr code exchange response');
    }
    const resp = result?.data?.resp;
    const ret = parsePcmgrJsonInteger(result?.ret);
    const retCode = parsePcmgrJsonInteger(resp?.retCode);
    if (ret === null || retCode === null) throw new Error('PCMgr code exchange missing result');
    if (ret !== 0n || retCode !== 0n) throw new Error(`PCMgr code exchange rejected: gateway=${ret} business=${retCode}`);

    let scopes: string[] = [];
    if (typeof resp.wxscope === 'string') scopes = resp.wxscope.split(',');
    else if (Array.isArray(resp.wxscope)) scopes = resp.wxscope.map((item: any) => String(item));
    if (!scopes.some(item => item.trim() === 'snsapi_runtime_pcsdk')) {
        throw new Error('PCMgr authorization missing mini-program scope');
    }

    const accountId = parsePcmgrJsonInteger(resp?.accountId);
    if (accountId === null || accountId <= 0n) throw new Error('invalid PCMgr account identity');
    const loginKey = typeof resp?.loginkey === 'string' ? resp.loginkey : '';
    if (!loginKey || loginKey.length > 1024) throw new Error('invalid PCMgr loginKey');
    const renewInterval = parsePcmgrJsonInteger(resp?.renewalTime);
    let interval = 0;
    if (renewInterval !== null && renewInterval > 0n && renewInterval <= BigInt(365 * 86400)) {
        interval = Number(renewInterval);
    }
    const third = resp?.thirdPartyAccInfo || {};
    return validPcmgrCredential({
        accountId: accountId.toString(),
        loginKey,
        clientGuid,
        openid: String(third.bindAccount || ''),
        unionId: third.unionId ? String(third.unionId) : undefined,
        nickname: third.nickName ? String(third.nickName) : undefined,
        avatar: third.headUrl ? String(third.headUrl) : undefined,
        renewedAt: Date.now(),
        renewIntervalSec: interval,
    }) as PcmgrCredential;
}

/** 命令 20138：用 loginKey 换 login_buffer（base64 字符串）。 */
export async function fetchPcmgrLoginBuffer(credential: PcmgrCredential): Promise<string> {
    const cred = validPcmgrCredential(credential);
    if (!cred) throw new Error('invalid PCMgr credentials');
    const guid = Buffer.from(cred.clientGuid, 'hex');
    const request = Buffer.concat([
        pbInt(1, BigInt(cred.accountId)),
        pbBytes(2, Buffer.from(cred.loginKey, 'utf8')),
        pbBytes(3, Buffer.from(cred.clientGuid, 'utf8')),
    ]);
    const raw = await callPcmgr(20138, guid, request);
    const buffer = parseBufferResponse(raw);
    const decoded = Buffer.from(buffer, 'base64');
    let fields: Map<number, PbValue>;
    try {
        fields = parsePB(decoded);
    } catch {
        throw new Error('invalid PCMgr ticket encoding');
    }
    if (!pbValue(fields, 1).b.length || !pbValue(fields, 2).b.length
        || pbValue(fields, 3).b.toString('utf8') !== PCMGR_HOST_APP_ID) {
        throw new Error('PCMgr ticket provider mismatch');
    }
    return buffer;
}

/** 命令 20042：轮换 loginKey 并返回新的凭据。 */
export async function renewPcmgrCredential(credential: PcmgrCredential): Promise<PcmgrCredential> {
    const cred = validPcmgrCredential(credential);
    if (!cred) throw new Error('invalid PCMgr credentials');
    const guid = Buffer.from(cred.clientGuid, 'hex');
    const request = Buffer.concat([
        pbInt(1, 2),
        pbInt(2, BigInt(cred.accountId)),
        pbBytes(3, Buffer.from(cred.loginKey, 'utf8')),
        pbBytes(4, Buffer.from(cred.clientGuid, 'utf8')),
    ]);
    const raw = await callPcmgr(20042, guid, request);
    const fields = parsePB(raw);
    const first = pbValue(fields, 1).n;
    if (first !== 0n) throw new Error(`PCMgr command 20042 rejected: code=${first}`);
    const third = pbValue(fields, 3).n;
    if (pbValue(fields, 2).n !== 2n || third !== BigInt(cred.accountId)) {
        throw new Error('PCMgr renewal identity mismatch');
    }
    const keyValue = pbValue(fields, 4);
    const intervalValue = pbValue(fields, 5).n;
    if (keyValue.wire !== 2 || keyValue.b.length < 1 || intervalValue < 1n || intervalValue > 0x7fffffffn) {
        throw new Error('PCMgr renewal interval or key mismatch');
    }
    return {
        ...cred,
        loginKey: keyValue.b.toString('utf8'),
        renewedAt: Date.now(),
        renewIntervalSec: Number(intervalValue),
    };
}

export function normalizePcmgrCredential(raw: any): PcmgrCredential | null {
    return validPcmgrCredential(raw);
}

/** 创建电脑管家扫码会话：二维码 + 每会话独立 clientGuid。 */
export async function createPcmgrQrSession(): Promise<{ session: WxLoginSession; qr: Buffer }> {
    const { request } = require('./service') as typeof import('./service');
    const cookies = new Map<string, string>();
    const clientGuid = crypto.randomBytes(16).toString('hex');
    const params = new URLSearchParams({
        appid: PCMGR_OAUTH_APP_ID,
        redirect_uri: PCMGR_OAUTH_REDIRECT_URI,
        response_type: 'code',
        scope: PCMGR_OAUTH_SCOPE,
        state: PCMGR_OAUTH_STATE,
        self_redirect: 'true',
    });
    const page = await request(`${QR_CONNECT_URL}?${params}`, cookies);
    if (page.status < 200 || page.status >= 300) throw new Error(`Unable to create PCMgr QR session (HTTP ${page.status})`);
    const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
    if (!uuid) throw new Error('Unable to parse PCMgr QR session');
    const qr = await request(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, cookies);
    if (qr.status < 200 || qr.status >= 300) throw new Error(`Unable to download PCMgr QR image (HTTP ${qr.status})`);
    return {
        session: { cookies, uuid, channel: 'pcmgr', clientGuid },
        qr: qr.body,
    };
}

/** 扫码确认后的换票：jprx 换凭据 → 20138 取 login_buffer。 */
export async function confirmPcmgrSession(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string }> {
    if (!session.oauthCode) throw new Error('Waiting for scan authorization');
    const clientGuid = session.clientGuid || crypto.randomBytes(16).toString('hex');
    const credential = await exchangePcmgrCode(session.oauthCode, clientGuid);
    const loginBuffer = await fetchPcmgrLoginBuffer(credential);
    session.pcmgr = credential;
    session.clientGuid = clientGuid;
    session.openid = credential.openid || `pcmgr:${credential.accountId}`;
    session.nickname = credential.nickname || '';
    session.loginBuffer = loginBuffer;
    session.loginType = 'WX';
    session.expiresAt = 0;
    return { openid: session.openid, loginBuffer };
}

// 仅测试用：内部解析器，便于用合成数据校验协议实现
export const __test__ = {
    parseBufferResponse,
    parsePB,
    parseKV,
    pbInt,
    pbBytes,
    validPcmgrCredential,
};
