import crypto from 'node:crypto';
import { requestWithFallback } from './net';

export {};

const WebSocket = require('ws');

/**
 * 应用宝（appstore）扫码设备身份。
 *
 * 2026-12 起 pcyyb_oauth / pcyyb/subscribe 网关要求每个账号独立登记
 * 32 位设备 guid，并携带由 snowflake cpt=1 签发的 PC 型 qimei36（第 25-28
 * 位为 "3000"），仅随机拼出的 36 位串或旧共享值都会被回调 403/-107 拒绝。
 * 流程对齐 YYB-Go-Enhanced（v0.3.26）：
 *   1. 以 guid 确定性生成 PC 设备画像，走 snowflake /ola/v2 签发 qimei36；
 *   2. 打开 wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe，发送 type=1
 *      登记消息，收到 ack 后发送 Ping 与 type=5 设备属性帧；
 *   3. 保持订阅心跳（300 秒），供 pcyyb_oauth 回调及后续保活校验使用。
 */

export const APPSTORE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.8300.6980 Safari/537.36';
export const APPSTORE_REFERER = 'https://open.weixin.qq.com/';

const QIMEI_URL = 'https://snowflake.qq.com/ola/v2';
const QIMEI_APP_KEY = '0WIN0GIA035UNMF7';
const QIMEI_UA = 'Mozilla/5.0 (Windows NT 6.1; Win64; x64; rv:89.0) Gecko/20100101 Firefox/89.0';
const QIMEI_PUBLIC_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApLEpcsiHA/PE4MKl7WS7r11RijhytmEQH8jaY3nKhvq/KC29yEpJVAu+/asRp9mpoxCAiaTxJynVZMw5amwe24ff0Eau/MLCcfG9jFq8fp0LJwXmKtJuwha2hVr6zhW1+Q1h8f3T9hu+QMZTRxqQnIY1mjqDY1/ARAK2hMzS+uoB+COosppWgFxOcQhzkjcM7Oa0RO+rSaatWsgBrKspVEXFMYfHS+awD8qGXZyyOVaiDNvXgLfPecJerKCOFdujwR3isgtEEe8yyRryUm1FZgdIi8e+t23Lp0XDDB6LCox7DWLKmRjQ5K/5R7+HmSwNLANkw6yTUuLtYcoMY2nOUwIDAQAB';

const QIMEI_L1_KEY = Buffer.from([0xFF, 0x80, 0x20, 0x03, 0xF6, 0x7F, 0x55, 0xBE, 0x8B, 0x53, 0x5A, 0x97, 0xB0, 0x1B, 0x45, 0x9D]);
const QIMEI_L1_IV = Buffer.from([0xB8, 0x22, 0x19, 0x69, 0xC2, 0x7A, 0x80, 0x19, 0xD5, 0x33, 0xB1, 0x39, 0xAD, 0xE7, 0x1B, 0xCC]);
const QIMEI_SN_SALT = Buffer.from([0xB4, 0x35, 0xB4, 0x06, 0x9B, 0x69, 0xAD, 0x11, 0xED, 0x30, 0x96, 0x51, 0xF7, 0xDB, 0xFA, 0x2D]);
const QIMEI_NONCE = Buffer.from([0xa3, 0xa2, 0x44, 0xef, 0x7f, 0xe5, 0xa4, 0x65]);

const SUBSCRIBE_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';
const SUBSCRIBE_PING_INTERVAL_MS = 300_000;
const SUBSCRIBE_ACK_TIMEOUT_MS = 10_000;
const SUBSCRIBE_PONG_TIMEOUT_MS = 15_000;

export interface AppstoreDevice {
    guid: string;
    qimei36: string;
}

function normalizeGuid(raw: unknown): string {
    const value = String(raw || '').trim().toLowerCase().replace(/-/g, '');
    if (!/^[0-9a-f]{32}$/.test(value))
        throw new Error('应用宝设备 guid 无效');
    return value;
}

export function isPcQimei36(raw: unknown): boolean {
    const qimei = String(raw || '').trim().toLowerCase();
    return /^[0-9a-f]{36}$/.test(qimei) && qimei.slice(24, 28) === '3000';
}

function newGuid(): string {
    const b = crypto.randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return b.toString('hex');
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ---------- protobuf 基础 ----------

function encodeVarint(value: bigint): Buffer {
    let v = value < 0n ? BigInt.asUintN(64, value) : value;
    const out: number[] = [];
    do {
        let byte = Number(v & 0x7fn);
        v >>= 7n;
        if (v > 0n) byte |= 0x80;
        out.push(byte);
    } while (v > 0n);
    return Buffer.from(out);
}

function fieldVarint(field: number, value: bigint | number): Buffer {
    return Buffer.concat([encodeVarint(BigInt(field) * 8n), encodeVarint(BigInt(value))]);
}

function fieldBytes(field: number, value: Buffer): Buffer {
    return Buffer.concat([encodeVarint(BigInt(field) * 8n + 2n), encodeVarint(BigInt(value.length)), value]);
}

function fieldString(field: number, value: string): Buffer {
    return fieldBytes(field, Buffer.from(value, 'utf8'));
}

interface PbField {
    wire: number;
    n: bigint;
    b: Buffer;
}

function readVarint(raw: Buffer, offset: number): { value: bigint; next: number } {
    let value = 0n;
    let shift = 0n;
    let index = offset;
    for (;;) {
        if (index >= raw.length) throw new Error('truncated protobuf varint');
        const byte = raw[index++];
        value |= BigInt(byte & 0x7f) << shift;
        if (!(byte & 0x80)) return { value, next: index };
        shift += 7n;
        if (shift > 63n) throw new Error('oversized protobuf varint');
    }
}

function parsePb(raw: Buffer): Map<number, PbField> {
    const fields = new Map<number, PbField>();
    let offset = 0;
    while (offset < raw.length) {
        const tag = readVarint(raw, offset);
        offset = tag.next;
        const num = Number(tag.value >> 3n);
        const wire = Number(tag.value & 7n);
        if (wire === 0) {
            const value = readVarint(raw, offset);
            offset = value.next;
            fields.set(num, { wire, n: value.value, b: Buffer.alloc(0) });
        } else if (wire === 2) {
            const len = readVarint(raw, offset);
            offset = len.next;
            const size = Number(len.value);
            if (size < 0 || offset + size > raw.length) throw new Error('truncated protobuf bytes');
            fields.set(num, { wire, n: 0n, b: raw.subarray(offset, offset + size) });
            offset += size;
        } else {
            throw new Error('unsupported protobuf wire type');
        }
    }
    return fields;
}

// ---------- qimei cpt=1 签发 ----------

function md5(data: Buffer | string): Buffer {
    return crypto.createHash('md5').update(data).digest();
}

function aesEncrypt(data: Buffer, key: Buffer, iv: Buffer): Buffer {
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([cipher.update(data), cipher.final()]);
}

function aesDecrypt(data: Buffer, key: Buffer, iv: Buffer): Buffer {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([decipher.update(data), decipher.final()]);
}

function rotl32(value: number, bits: number): number {
    return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

/** qimei.dll 的 ChaCha20 64-bit nonce/64-bit counter block。 */
function chachaBlock(key: Buffer, nonce: Buffer, counter = 0n): Buffer {
    const state = new Uint32Array(16);
    const constants = Buffer.from('expand 32-byte k');
    for (let i = 0; i < 4; i++) state[i] = constants.readUInt32LE(i * 4);
    for (let i = 0; i < 8; i++) state[4 + i] = key.readUInt32LE(i * 4);
    state[12] = Number(counter & 0xffffffffn) >>> 0;
    state[13] = Number((counter >> 32n) & 0xffffffffn) >>> 0;
    state[14] = nonce.readUInt32LE(0);
    state[15] = nonce.readUInt32LE(4);
    const x = Uint32Array.from(state);
    const qr = (a: number, b: number, c: number, d: number) => {
        x[a] = (x[a] + x[b]) >>> 0;
        x[d] = rotl32(x[d] ^ x[a], 16);
        x[c] = (x[c] + x[d]) >>> 0;
        x[b] = rotl32(x[b] ^ x[c], 12);
        x[a] = (x[a] + x[b]) >>> 0;
        x[d] = rotl32(x[d] ^ x[a], 8);
        x[c] = (x[c] + x[d]) >>> 0;
        x[b] = rotl32(x[b] ^ x[c], 7);
    };
    for (let i = 0; i < 10; i++) {
        qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
        qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
    }
    const out = Buffer.alloc(64);
    for (let i = 0; i < 16; i++) out.writeUInt32LE((x[i] + state[i]) >>> 0, i * 4);
    return out;
}

function makeQimeiSN(cpt: string, ky: string, pms: string, tm: string, nn: string): string {
    const digest = md5(cpt + ky + pms + tm + nn);
    const randomByte = crypto.randomBytes(1)[0];
    const tmMs = Number(tm);
    const X = (((tmMs % 1000) * 1000) + (randomByte % 1000)) >>> 0;
    const key = Buffer.alloc(32);
    key.writeUInt32LE(X >>> 0, 0);
    const stream = chachaBlock(key, QIMEI_NONCE);
    const C = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) C[i] = digest[i] ^ stream[i];
    const tail8 = Buffer.from([0x28, C[5], 0x47, 0x2b, digest[4], 0x2c, 0x4c, 0x4b]);
    const second = Buffer.alloc(16);
    digest.copy(second, 0, 0, 4);
    second[4] = (X >>> 24) & 0xff;
    second[5] = 0;
    second[6] = 0;
    second[7] = 0;
    C.copy(second, 8, 1, 5);
    second[12] = 0x78;
    second[13] = 0x56;
    second[14] = 0x34;
    second[15] = 0x12;
    const t = md5(Buffer.concat([QIMEI_SN_SALT, tail8]));
    const final = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) final[i] = t[i] ^ tail8[i % 8] ^ second[i];
    const sn = Buffer.alloc(34);
    Buffer.from([0x4c, 0x43, 0x85, 0x10, digest[4], C[5]]).copy(sn, 0);
    sn.writeUInt32BE(X >>> 0, 6);
    final.copy(sn, 10);
    return sn.toString('hex');
}

function profileRng(guid: string): () => number {
    const seed = crypto.createHash('sha256').update(`yyb:qimei-profile:${guid.toLowerCase()}`).digest();
    let state = seed.readUInt32LE(0);
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const CPU_POOL = [
    { brand: 'Intel64 Family 6 Model 183 Stepping 1, GenuineIntel', name: '13th Gen Intel(R) Core(TM) i7-13700K', family: '6', model: 'b701', feature: 'BFEBFBFF000B0671' },
    { brand: 'Intel64 Family 6 Model 186 Stepping 3, GenuineIntel', name: '13th Gen Intel(R) Core(TM) i5-13400', family: '6', model: 'b903', feature: 'BFEBFBFF000B0671' },
    { brand: 'Intel64 Family 6 Model 158 Stepping 10, GenuineIntel', name: 'Intel(R) Core(TM) i7-9700 CPU @ 3.00GHz', family: '6', model: '9e0a', feature: 'BFEBFBFF000906EA' },
    { brand: 'Intel64 Family 6 Model 167 Stepping 1, GenuineIntel', name: '11th Gen Intel(R) Core(TM) i5-11400F', family: '6', model: 'a701', feature: 'BFEBFBFF000A0671' },
    { brand: 'AMD64 Family 25 Model 33 Stepping 2, AuthenticAMD', name: 'AMD Ryzen 5 5600X 6-Core Processor', family: '25', model: '2102', feature: '178BFBFF00A20F10' },
    { brand: 'AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD', name: 'AMD Ryzen 7 5700X 8-Core Processor', family: '25', model: '5000', feature: '178BFBFF00A20F10' },
];
const MANUFACTURERS = ['ASUS', 'ASUSTeK COMPUTER INC.', 'Gigabyte Technology Co., Ltd.', 'Micro-Star International Co., Ltd.', 'ASRock', 'Colorful'];
const BOARDS = [
    { vendor: 'ASUS', product: 'System Product Name' },
    { vendor: 'ASUSTeK COMPUTER INC.', product: 'PRIME B760M-A D4' },
    { vendor: 'Gigabyte Technology Co., Ltd.', product: 'B650M DS3H' },
    { vendor: 'Micro-Star International Co., Ltd.', product: 'PRO B760M-P DDR4' },
    { vendor: 'ASRock', product: 'B550M Steel Legend' },
];
const BIOSES = [
    { vendor: 'American Megatrends Inc.', version: '1836', date: '04/16/2026' },
    { vendor: 'American Megatrends Inc.', version: '3602', date: '09/07/2025' },
    { vendor: 'American Megatrends Inc.', version: '2423', date: '02/11/2026' },
    { vendor: 'Insyde Corp.', version: '1.13.0', date: '07/22/2025' },
];
const OS_DESCRIPTIONS = ['Windows Windows 10 Pro,level 10.0.26300', 'Windows Windows 10 Home,level 10.0.19045', 'Windows Windows 11 Pro,level 10.0.22631', 'Windows Windows 11 Home,level 10.0.22000'];
const DISKS = [
    { name: 'Samsung SSD 980 PRO 1TB', firmware: '5B2QGXA7' },
    { name: 'WDC WD10EZEX-08WN4A0', firmware: '01.01A01' },
    { name: 'KIOXIA EXCERIA NVMe SSD 512GB', firmware: 'AGHA4101' },
    { name: 'Kingston SA400S37240G', firmware: 'SBFK25D1' },
    { name: 'HFM001GD3JX016N', firmware: 'H5018B10' },
    { name: 'SanDisk SDSSDA-1T00', firmware: '411100RL' },
];
const GPUS = [
    { name: 'Intel(R) UHD Graphics 770', pci: 'PCI\\VEN_8086&DEV_A780&SUBSYS_88821043&REV_04' },
    { name: 'NVIDIA GeForce RTX 4060', pci: 'PCI\\VEN_10DE&DEV_2882&SUBSYS_40601849&REV_A1' },
    { name: 'AMD Radeon(TM) Graphics', pci: 'PCI\\VEN_1002&DEV_1638&SUBSYS_16381002&REV_C6' },
    { name: 'NVIDIA GeForce GTX 1660 SUPER', pci: 'PCI\\VEN_10DE&DEV_21C4&SUBSYS_37071458&REV_A1' },
];
const RESOLUTIONS = ['2560x1440', '1920x1080', '3840x2160', '2560x1080'];
const CHROME_VERSIONS = ['159.0.8154.59', '131.0.6778.86', '138.0.7204.97'];
const EDGE_VERSIONS = ['159.0.4402.55', '131.0.2903.112', '138.0.3351.83'];
const ADAPTERS = [
    { name: 'Intel(R) Ethernet Controller I226-V', type: 6 },
    { name: 'Realtek PCIe GbE Family Controller', type: 6 },
    { name: 'Intel(R) Wi-Fi 6E AX211 160MHz', type: 71 },
    { name: 'Bluetooth Device (Personal Area Network)', type: 6 },
    { name: 'Tailscale Tunnel', type: 53 },
    { name: 'VMware Virtual Ethernet Adapter for VMnet1', type: 6 },
    { name: 'Microsoft Wi-Fi Direct Virtual Adapter', type: 71 },
];
const HOSTNAMES = ['32652', 'DESKTOP-8F2K1QA', 'DESKTOP-J41LM7C', 'LAPTOP-VN08T3R'];
const SERIAL_PLACEHOLDERS = ['System Serial Number', 'To be filled by O.E.M.', 'Default string'];

function formatProfileTime(unixSec: number): string {
    return new Date(unixSec * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function profileUuid(rng: () => number, upper = false): string {
    const bytes = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(rng() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const text = `${bytes.subarray(0, 4).toString('hex')}-${bytes.subarray(4, 6).toString('hex')}-${bytes.subarray(6, 8).toString('hex')}-${bytes.subarray(8, 10).toString('hex')}-${bytes.subarray(10, 16).toString('hex')}`;
    return upper ? text.toUpperCase() : text;
}

function buildAppstoreQimeiProfile(guid: string): Buffer {
    const rng = profileRng(guid);
    const int = (n: number) => Math.floor(rng() * n);
    const pick = <T>(arr: readonly T[]): T => arr[int(arr.length)];
    const randHex = (bytes: number) => {
        const b = Buffer.alloc(bytes);
        for (let i = 0; i < bytes; i++) b[i] = Math.floor(rng() * 256);
        return b.toString('hex');
    };
    const cpu = pick(CPU_POOL);
    const board = pick(BOARDS);
    const bios = pick(BIOSES);
    const disk = pick(DISKS);
    const gpu = pick(GPUS);
    const osDesc = pick(OS_DESCRIPTIONS);
    const manufacturer = pick(MANUFACTURERS);
    const serial = pick(SERIAL_PLACEHOLDERS);
    const resolution = pick(RESOLUTIONS);
    const firstMac = randHex(6);
    const adapters = [`${ADAPTERS[int(2)].name},6,${firstMac}`];
    const used = new Set([ADAPTERS[int(2)].name]);
    const extra = 2 + int(3);
    for (let i = 0; i < extra; i++) {
        const adapter = pick(ADAPTERS);
        if (used.has(adapter.name)) continue;
        used.add(adapter.name);
        adapters.push(`${adapter.name},${adapter.type},${randHex(6)}`);
    }
    const baseSec = 1711956367;
    const eventIds = [43, 19, 7024, 7040, 6005, 6006, 1074];
    const events: string[] = [];
    for (let i = 0; i < 4 + int(3); i++) {
        const id = eventIds[int(7)];
        const sec = baseSec + int(90 * 24 * 3600);
        events.push(`${id},${formatProfileTime(sec)}`);
    }
    const keyTimes: string[] = [];
    for (let i = 1; i <= 6; i++) keyTimes.push(`k${i}:${baseSec + int(30 * 24 * 3600)}`);
    const fifty = {
        edgeid: randHex(16).toUpperCase(),
        gpudn: gpu.name,
        gpupci: gpu.pci,
        ov: '5.1.4.3',
        war: resolution,
        wcv: pick(CHROME_VERSIONS),
        wdl: [45056, 65536, 24576][int(3)],
        wev: pick(EDGE_VERSIONS),
        wlr: resolution,
        wlt: 1,
        wmc: 1,
        wnp: [8, 16, 24][int(3)],
        wot: 0,
        wpr: resolution,
        wul: 'zh-CN',
    };
    const installTime = formatProfileTime(baseSec + int(365 * 24 * 3600));
    const biosTime = formatProfileTime(baseSec + int(365 * 24 * 3600));
    const headerParts: Buffer[] = [
        fieldVarint(1, 1),
        fieldString(2, `${Date.now()}${randHex(8)}`),
        fieldVarint(3, 3),
        fieldString(4, QIMEI_APP_KEY),
        fieldString(5, '5.1.4.3'),
        fieldString(6, '5.10.8300.6980'),
        fieldString(7, osDesc),
        fieldString(8, 'To be filled by O.E.M.'),
        fieldString(9, ''),
        fieldString(10, guid),
        fieldString(11, 'AndrowsStore.exe'),
        fieldString(12, 'net_6'),
        fieldVarint(13, 1),
    ];
    const profileParts: Buffer[] = [
        fieldString(1, pick(HOSTNAMES)),
        fieldString(2, 'C:\\Program Files\\Tencent\\Androws\\Application\\5.10.8300.6980\\AndrowsStore.exe'),
        fieldString(3, '0'),
        fieldString(4, randHex(2).toUpperCase()),
        fieldString(5, manufacturer),
        fieldString(6, 'AMD64'),
        fieldString(7, cpu.brand),
        fieldString(8, cpu.family),
        fieldString(9, cpu.model),
        fieldString(10, installTime),
        fieldString(11, board.vendor),
        fieldString(12, board.product),
        fieldString(13, bios.vendor),
        fieldString(14, bios.version),
        fieldString(15, bios.date),
        fieldString(16, 'Chinese (Simplified) - US Keyboard;'),
        fieldString(17, '中国标准时间'),
        fieldString(18, ['17179869184', '34359738368', '68719476736'][int(3)]),
        fieldString(19, '140737488224256'),
        fieldString(20, firstMac),
        fieldString(21, `${randHex(2)}_${randHex(2)}_${randHex(2)}_${randHex(2)}.`),
        fieldString(22, disk.name),
        fieldString(23, disk.firmware),
        fieldString(24, cpu.name),
        fieldString(25, cpu.feature),
        fieldString(26, `00${String(int(1000)).padStart(3, '0')}-${String(int(100000)).padStart(5, '0')}-${String(int(100000)).padStart(5, '0')}-AA${String(int(1000)).padStart(3, '0')}`),
        fieldString(27, profileUuid(rng)),
        fieldString(28, profileUuid(rng, true)),
        fieldString(29, serial),
        fieldString(30, profileUuid(rng, true)),
        fieldString(32, randHex(16).toUpperCase()),
        fieldString(33, profileUuid(rng, true)),
        fieldString(34, profileUuid(rng, true)),
        fieldString(35, biosTime),
        fieldString(36, `${events.join(';')};`),
        fieldString(38, '0'),
        fieldString(40, '0'),
        fieldString(41, ['500107862016', '1000204886016', '2000398934016'][int(3)]),
        fieldString(42, `${adapters.join(';')};`),
        fieldString(43, `NVMe ${disk.name}`),
        fieldString(44, (100000000000000000n + BigInt(Math.floor(rng() * 89999999999999999))).toString()),
        fieldString(45, `${keyTimes.join(';')};`),
        fieldString(48, `192.168.${int(32)}.${2 + int(250)}`),
        fieldVarint(49, 2),
        fieldString(50, JSON.stringify(fifty)),
        fieldString(54, '{}'),
        fieldString(55, '{}'),
    ];
    return Buffer.concat([
        fieldBytes(1, Buffer.concat(headerParts)),
        fieldBytes(2, Buffer.concat(profileParts)),
    ]);
}

function buildQimeiCpt1(profile: Buffer): { body: Record<string, string>; l2Key: Buffer; l2Iv: Buffer } {
    const publicKey = crypto.createPublicKey({
        key: Buffer.from(QIMEI_PUBLIC_KEY, 'base64'),
        format: 'der',
        type: 'spki',
    });
    const l2Key = crypto.randomBytes(16);
    const l2Iv = crypto.randomBytes(16);
    const ky = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.concat([l2Key, l2Iv])).toString('base64');
    const l1 = aesEncrypt(profile, QIMEI_L1_KEY, QIMEI_L1_IV);
    const layer1 = Buffer.concat([Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01]), l1]);
    const pms = aesEncrypt(layer1, l2Key, l2Iv).toString('base64');
    const tm = String(Date.now());
    const nn = crypto.randomBytes(8).toString('hex');
    const sn = makeQimeiSN('1', ky, pms, tm, nn);
    return {
        body: {
            cpt: '1',
            ext: JSON.stringify({ app_key: QIMEI_APP_KEY }),
            ky,
            nn,
            pms,
            sn,
            tm,
        },
        l2Key,
        l2Iv,
    };
}

async function mintQimeiOnce(guid: string): Promise<AppstoreDevice> {
    const profile = buildAppstoreQimeiProfile(guid);
    const request = buildQimeiCpt1(profile);
    const response = await requestWithFallback(QIMEI_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'User-Agent': QIMEI_UA,
            'Connection': 'Keep-Alive',
            'Cache-Control': 'no-cache',
        },
        body: JSON.stringify(request.body),
        timeoutMs: 15_000,
        retries: 2,
    });
    if (response.status !== 200)
        throw new Error(`snowflake HTTP ${response.status}`);
    let parsed: any;
    try { parsed = JSON.parse(response.body.toString('utf8')); }
    catch { throw new Error('snowflake 返回非 JSON'); }
    if (Number(parsed?.code) !== 0 || typeof parsed?.data !== 'string' || !parsed.data)
        throw new Error(`snowflake 返回 code=${parsed?.code}`);
    const encrypted = Buffer.from(parsed.data, 'base64');
    const plain = aesDecrypt(encrypted, request.l2Key, request.l2Iv);
    const fields = parsePb(plain);
    const qimei36 = fields.get(1)?.b.toString('utf8').trim().toLowerCase() || '';
    if (!isPcQimei36(qimei36))
        throw new Error(`snowflake 返回非 PC 型 qimei36: ${qimei36 || 'empty'}`);
    const guidEcho = fields.get(2)?.b.toString('utf8').trim().toLowerCase() || '';
    if (guidEcho && guidEcho !== guid)
        throw new Error('snowflake 返回的设备 guid 不一致');
    return { guid, qimei36 };
}

export async function mintPcQimei36(guidInput: string): Promise<AppstoreDevice> {
    const guid = normalizeGuid(guidInput);
    let lastError: any;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            return await mintQimeiOnce(guid);
        } catch (error: any) {
            lastError = error;
            if (attempt < 3) await sleep(300 * attempt);
        }
    }
    throw new Error(`签发应用宝设备 qimei36 失败: ${lastError?.message || lastError}`);
}

// ---------- 设备登记 / 订阅心跳 ----------

function attributePayload(guid: string, qimei36: string): string {
    return JSON.stringify({
        attr: {
            env_info: {
                abox_version: '5.10.1399.1196',
                androws_version: '5.10.8300.6980',
                architecture: 'x64',
                architecture_machine: 'x64',
                client_type: 0,
                cpu_core_number: 28,
                cpu_model: 'Intel(R) Core(TM) i7-14700',
                cpu_vendor: 'Intel',
                directx_version: '',
                graphics_model: '',
                graphics_vendor: 'UNKNOWN',
                guid,
                hyperv_env_state: 1,
                hyperv_fix_reboot_state: -2,
                hyperv_state: 1,
                image_version: '5.10.8300.3027',
                is_auto_pre_download: 1,
                is_open_market: 1,
                is_support_hyperv: 1,
                locale: 'zh-CN',
                login_openid: '',
                login_type: '',
                main_version: '5.10.83.10',
                max_disk_size: 307578544128,
                media_channel: '2100100012',
                oem_type: 0,
                physical_cpu_core_number: 20,
                physical_memory: 32,
                qimei: qimei36,
                region: 'CN',
                system_version: '10.0.26300',
                vt_state: 1,
                yyb_install_time: 1797606535,
                yyb_open_time: 0,
            },
            ext_info: { cmd_attr: '{"window_status":"1"}' },
            installed_game_list: [],
            running_game_list: [],
        },
        guid,
        type: 5,
    });
}

interface Subscription {
    guid: string;
    qimei36: string;
    ws: any;
    connected: boolean;
    connecting: Promise<void> | null;
    pingTimer: NodeJS.Timeout | null;
    reconnectTimer: NodeJS.Timeout | null;
    closed: boolean;
    retryMs: number;
}

const subscriptions = new Map<string, Subscription>();

function schedulePing(sub: Subscription): void {
    if (sub.pingTimer) clearInterval(sub.pingTimer);
    sub.pingTimer = setInterval(() => {
        if (!sub.ws || sub.ws.readyState !== 1) return;
        try {
            sub.ws.ping(JSON.stringify({ guid: sub.guid, type: 2 }));
            const attr = attributePayload(sub.guid, sub.qimei36);
            if (attr) sub.ws.send(attr);
        } catch {}
    }, SUBSCRIBE_PING_INTERVAL_MS);
    sub.pingTimer.unref?.();
}

function scheduleReconnect(sub: Subscription): void {
    if (sub.closed || sub.reconnectTimer) return;
    const delay = sub.retryMs;
    sub.retryMs = Math.min(sub.retryMs * 2, 30_000);
    sub.reconnectTimer = setTimeout(() => {
        sub.reconnectTimer = null;
        connectSubscription(sub).catch(() => {});
    }, delay);
    sub.reconnectTimer.unref?.();
}

function connectSubscription(sub: Subscription): Promise<void> {
    if (sub.connected) return Promise.resolve();
    if (sub.connecting) return sub.connecting;
    sub.connecting = new Promise<void>((resolve, reject) => {
        let settled = false;
        let pingSent = false;
        let ackTimer: NodeJS.Timeout | undefined;
        let pongTimer: NodeJS.Timeout | undefined;
        const ws = new WebSocket(SUBSCRIBE_URL, {
            headers: {
                'User-Agent': APPSTORE_USER_AGENT,
                'Cookie': `guid=${sub.guid}; qimei36=${sub.qimei36}`,
            },
            handshakeTimeout: 12_000,
            perMessageDeflate: false,
        });
        sub.ws = ws;
        const fail = (error: any) => {
            if (settled) return;
            settled = true;
            if (ackTimer) clearTimeout(ackTimer);
            if (pongTimer) clearTimeout(pongTimer);
            try { ws.terminate(); } catch {}
            reject(error instanceof Error ? error : new Error(String(error)));
        };
        const sendPing = () => {
            if (pingSent || settled || ws.readyState !== 1) return;
            pingSent = true;
            try {
                ws.ping(JSON.stringify({ guid: sub.guid, type: 2 }));
                const attr = attributePayload(sub.guid, sub.qimei36);
                if (attr) ws.send(attr);
            } catch (error) {
                fail(error);
                return;
            }
            pongTimer = setTimeout(() => fail(new Error('等待订阅心跳 Pong 超时')), SUBSCRIBE_PONG_TIMEOUT_MS);
            pongTimer.unref?.();
        };
        ws.on('open', () => {
            try {
                ws.send(JSON.stringify({ guid: sub.guid, type: 1, qimei36: sub.qimei36 }));
            } catch (error) {
                fail(error);
                return;
            }
            ackTimer = setTimeout(() => {
                // 部分网关不回显 ack，只要连接仍在线就继续以心跳确认。
                if (ws.readyState === 1) sendPing();
            }, SUBSCRIBE_ACK_TIMEOUT_MS);
            ackTimer.unref?.();
        });
        ws.on('message', (raw: any) => {
            let message: any;
            try { message = JSON.parse(raw?.toString?.() ?? String(raw)); }
            catch { return; }
            const ret = message?.Ret ?? message?.ret;
            if (ret === undefined || ret === null) return;
            if (Number(ret) !== 0) {
                fail(new Error(`应用宝设备登记被拒绝: Ret=${Number(ret)}${message?.Msg ? ` Msg=${message.Msg}` : ''}`));
                return;
            }
            sendPing();
        });
        ws.on('pong', () => {
            if (settled) return;
            settled = true;
            if (ackTimer) clearTimeout(ackTimer);
            if (pongTimer) clearTimeout(pongTimer);
            sub.connected = true;
            sub.retryMs = 1_000;
            sub.connecting = null;
            schedulePing(sub);
            resolve();
        });
        ws.on('error', (error: any) => {
            if (!settled) fail(error);
        });
        ws.on('close', () => {
            if (sub.ws === ws) sub.ws = null;
            const wasConnected = sub.connected;
            sub.connected = false;
            if (sub.pingTimer) {
                clearInterval(sub.pingTimer);
                sub.pingTimer = null;
            }
            if (!settled) fail(new Error('应用宝设备订阅连接已关闭'));
            if (wasConnected) scheduleReconnect(sub);
        });
    }).finally(() => {
        sub.connecting = null;
    });
    return sub.connecting;
}

export async function registerAppstoreDevice(device: AppstoreDevice): Promise<void> {
    const guid = normalizeGuid(device.guid);
    if (!isPcQimei36(device.qimei36))
        throw new Error('应用宝设备 qimei36 不是 PC 型');
    let sub = subscriptions.get(guid);
    if (sub && sub.qimei36 !== device.qimei36) {
        sub.closed = true;
        if (sub.pingTimer) clearInterval(sub.pingTimer);
        if (sub.reconnectTimer) clearTimeout(sub.reconnectTimer);
        try { sub.ws?.terminate?.(); } catch {}
        subscriptions.delete(guid);
        sub = undefined;
    }
    if (!sub) {
        sub = {
            guid,
            qimei36: device.qimei36,
            ws: null,
            connected: false,
            connecting: null,
            pingTimer: null,
            reconnectTimer: null,
            closed: false,
            retryMs: 1_000,
        };
        subscriptions.set(guid, sub);
    }
    if (sub.reconnectTimer) {
        clearTimeout(sub.reconnectTimer);
        sub.reconnectTimer = null;
    }
    await connectSubscription(sub);
}

export async function createAppstoreDevice(): Promise<AppstoreDevice> {
    const guid = newGuid();
    const device = await mintPcQimei36(guid);
    let lastError: any;
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            await registerAppstoreDevice(device);
            return device;
        } catch (error: any) {
            lastError = error;
            if (attempt < 2) await sleep(300);
        }
    }
    throw new Error(`登记应用宝设备失败: ${lastError?.message || lastError}`);
}

export function destroyAppstoreSubscriptions(): void {
    for (const sub of subscriptions.values()) {
        sub.closed = true;
        if (sub.pingTimer) clearInterval(sub.pingTimer);
        if (sub.reconnectTimer) clearTimeout(sub.reconnectTimer);
        try { sub.ws?.terminate?.(); } catch {}
    }
    subscriptions.clear();
}

export const __test__ = {
    buildAppstoreQimeiProfile,
    buildQimeiCpt1,
    makeQimeiSN,
    isPcQimei36,
};
