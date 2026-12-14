export {};

/**
 * 口令码 / 礼包码兑换服务
 */
const { TextDecoder } = require('node:util');
const protobuf = require('protobufjs');
const network = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');

const GIFT_CODE_SERVICE = 'gamepb.giftcode.GiftCodeService';
const GIFT_CODE_REDEEM_METHOD = 'RedeemGiftCode';
const GIFT_CODE_INVALID_ERROR_CODE = 1048002;
const GIFT_CODE_EXPIRED_OR_NOT_ACTIVE_ERROR_CODE = 1048003;
const GIFT_CODE_LIMIT_REACHED_ERROR_CODE = 1048004;
const MAX_GIFT_CODE_LENGTH = 64;

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

export interface GiftCodeRewardItem {
    id: number;
    count: number;
    name: string;
    image: string;
}

export interface DecodedRedeemReply {
    items: GiftCodeRewardItem[];
    message: string;
    rawByteLength: number;
}

export interface GiftCodeRedeemResult {
    ok: boolean;
    status: 'succeeded' | 'failed' | 'unknown';
    code: string;
    items: GiftCodeRewardItem[];
    message: string;
    errorCode: number;
    error: string;
    outcomeUnknown: boolean;
}

function createGiftCodeError(message: string, statusCode: number, code: string): Error & { statusCode: number; code: string } {
    return Object.assign(new Error(message), { statusCode, code });
}

function normalizeGiftCode(input: unknown): string {
    const code = String(input ?? '')
        .replace(/[\u200B-\u200D\uFEFF\r\n\t]/g, '')
        .trim();
    if (!code) {
        throw createGiftCodeError('请输入口令码', 400, 'EMPTY_GIFT_CODE');
    }
    if (code.length > MAX_GIFT_CODE_LENGTH) {
        throw createGiftCodeError(`口令码长度不能超过 ${MAX_GIFT_CODE_LENGTH} 位`, 400, 'INVALID_GIFT_CODE');
    }
    return code;
}

function getFallbackItemName(id: number): string {
    if (id === 1 || id === 1001) return '金币';
    if (id === 2 || id === 1101) return '经验';
    if (id === 1002) return '点券';
    if (id === 1004) return '钻石';
    if (id === 1005) return '金豆豆';
    return `物品#${id}`;
}

function formatRewardItem(raw: any): GiftCodeRewardItem | null {
    const id = toNum(raw?.id);
    const count = toNum(raw?.count);
    if (id <= 0 || count <= 0) return null;
    const info = getItemById(id);
    const name = String(info?.name || getFallbackItemName(id)).trim();
    const image = String(getItemImageById(id) || '').trim();
    return { id, count, name, image };
}

function tryDecodePrintableMessage(bytes: Buffer): string {
    if (!bytes || bytes.length === 0 || bytes.length > 600) return '';
    try {
        const text = utf8FatalDecoder.decode(bytes).trim();
        if (!text || text.length > 200) return '';
        // 过滤包含控制字符的二进制误判片段
        for (let i = 0; i < text.length; i += 1) {
            const code = text.charCodeAt(i);
            if (code <= 0x1F || code === 0x7F) return '';
        }
        return text;
    } catch {
        return '';
    }
}

function decodeRedeemReply(replyBody: Uint8Array | Buffer | null | undefined): DecodedRedeemReply {
    const buf = replyBody ? Buffer.from(replyBody) : Buffer.alloc(0);
    if (buf.length === 0) {
        return { items: [], message: '', rawByteLength: 0 };
    }

    const items: GiftCodeRewardItem[] = [];
    let decodeFailed = false;

    try {
        if (types.RedeemGiftCodeReply) {
            const reply = types.RedeemGiftCodeReply.decode(buf);
            for (const rawItem of reply?.items || []) {
                const formatted = formatRewardItem(rawItem);
                if (formatted) items.push(formatted);
            }
        } else {
            decodeFailed = true;
        }
    } catch {
        decodeFailed = true;
    }

    let message = '';
    if (decodeFailed || items.length === 0) {
        try {
            const reader = protobuf.Reader.create(buf);
            while (reader.pos < reader.len) {
                const tag = reader.uint32();
                const wireType = tag & 7;
                if (wireType === 0) {
                    reader.uint64();
                } else if (wireType === 1) {
                    reader.fixed64();
                } else if (wireType === 2) {
                    const bytes = Buffer.from(reader.bytes());
                    let matchedItem: GiftCodeRewardItem | null = null;
                    if (types.CoreItem && bytes.length > 0) {
                        try {
                            const parsed = types.CoreItem.decode(bytes);
                            matchedItem = formatRewardItem(parsed);
                        } catch {
                            matchedItem = null;
                        }
                    }
                    if (matchedItem) {
                        items.push(matchedItem);
                    } else if (!message) {
                        message = tryDecodePrintableMessage(bytes);
                    }
                } else if (wireType === 5) {
                    reader.fixed32();
                } else {
                    break;
                }
            }
        } catch {
            // 未知回包结构不阻断成功提示
        }
    }

    return {
        items,
        message,
        rawByteLength: buf.length,
    };
}

function formatRewardSummary(items: GiftCodeRewardItem[]): string {
    return items.map(item => `${item.name}x${item.count}`).join('、');
}

async function redeemGiftCode(codeInput: string): Promise<GiftCodeRedeemResult> {
    const code = normalizeGiftCode(codeInput);
    const body = types.RedeemGiftCodeRequest.encode(
        types.RedeemGiftCodeRequest.create({ code }),
    ).finish();

    try {
        const { body: replyBody } = await network.sendMsgAsync(
            GIFT_CODE_SERVICE,
            GIFT_CODE_REDEEM_METHOD,
            body,
            {
                requestClass: 'foreground',
                timeoutMs: 15000,
                expectedErrorCodes: [
                    GIFT_CODE_INVALID_ERROR_CODE,
                    GIFT_CODE_EXPIRED_OR_NOT_ACTIVE_ERROR_CODE,
                    GIFT_CODE_LIMIT_REACHED_ERROR_CODE,
                ],
            },
        );
        const decoded = decodeRedeemReply(replyBody);
        const message = decoded.message
            || (decoded.items.length > 0 ? '兑换成功' : '兑换成功！奖励已通过邮件发放，请查收。');
        const rewardText = formatRewardSummary(decoded.items);
        log('口令码', rewardText ? `口令码 ${code} 兑换成功：${rewardText}` : `口令码 ${code} 兑换成功`, {
            module: 'gift_code',
            event: 'redeem_gift_code',
            result: 'ok',
            code,
            itemCount: decoded.items.length,
        });
        return {
            ok: true,
            status: 'succeeded',
            code,
            items: decoded.items,
            message,
            errorCode: 0,
            error: '',
            outcomeUnknown: false,
        };
    } catch (err: any) {
        const errorCode = Number(err?.code) || 0;
        const errorMessage = String(err?.errorMessage || err?.error_message || err?.message || '兑换失败').trim() || '兑换失败';
        const outcomeUnknown = Boolean(err?.outcomeUnknown)
            || (errorCode === 0 && (
                /请求超时.*stage=pending/i.test(errorMessage)
                || /请求被中断|连接已关闭|连接关闭|连接已断开|连接已清理/.test(errorMessage)
            ));
        log('口令码', `口令码 ${code} 兑换失败：${errorMessage}${errorCode ? ` (${errorCode})` : ''}`, {
            module: 'gift_code',
            event: 'redeem_gift_code',
            result: outcomeUnknown ? 'unknown' : 'error',
            code,
            errorCode,
        });
        return {
            ok: false,
            status: outcomeUnknown ? 'unknown' : 'failed',
            code,
            items: [],
            message: '',
            errorCode,
            error: errorMessage,
            outcomeUnknown,
        };
    }
}

module.exports = {
    GIFT_CODE_SERVICE,
    GIFT_CODE_REDEEM_METHOD,
    GIFT_CODE_INVALID_ERROR_CODE,
    GIFT_CODE_EXPIRED_OR_NOT_ACTIVE_ERROR_CODE,
    GIFT_CODE_LIMIT_REACHED_ERROR_CODE,
    normalizeGiftCode,
    decodeRedeemReply,
    redeemGiftCode,
};
