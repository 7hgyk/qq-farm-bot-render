/**
 * 好友辅助：通用好友列表、失效好友冷却与主进程消息。
 */

const { parentPort } = require('node:worker_threads');
const { sendMsgAsync, networkEvents } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { toNum, logWarn } = require('../../utils/utils');

const INVALID_FRIEND_COOLDOWN_MS: number = 24 * 60 * 60 * 1000;
const SUMMARY_RETRY_MS = 30 * 60_000;

let invalidFriendCooldownUntil: Map<number, number> = new Map();
const missingSummaries = new Map<number, { retryAt: number; checking: boolean }>();
let summaryGeneration = 0;

function resetSummarySession(): void {
    summaryGeneration++;
    missingSummaries.clear();
}
networkEvents.on('disconnected', resetSummarySession);

export function canScanFriend(gid: number): boolean {
    return !missingSummaries.has(gid) && (invalidFriendCooldownUntil.get(gid) ?? 0) <= Date.now();
}

export function hasDueFriendSummary(): boolean {
    const now = Date.now();
    for (const entry of missingSummaries.values()) {
        if (!entry.checking && entry.retryAt <= now) return true;
    }
    return false;
}

export function postToMaster(payload: any): boolean {
    try {
        if (process.send) {
            process.send(payload);
            return true;
        }
        if (parentPort && typeof parentPort.postMessage === 'function') {
            parentPort.postMessage(payload);
            return true;
        }
    } catch {}
    return false;
}

export function pruneInvalidFriendCooldowns(nowMs: number = Date.now()): void {
    for (const [gid, until] of invalidFriendCooldownUntil.entries()) {
        if (!gid || until <= nowMs) invalidFriendCooldownUntil.delete(gid);
    }
}

export function markFriendUnavailable(friendGid: any, nowMs: number = Date.now()): void {
    const gid: number = toNum(friendGid);
    if (!gid) return;
    invalidFriendCooldownUntil.set(gid, nowMs + INVALID_FRIEND_COOLDOWN_MS);
}

export function getInvalidKnownFriendGidSet(nowMs: number = Date.now()): Set<number> {
    pruneInvalidFriendCooldowns(nowMs);
    return new Set(invalidFriendCooldownUntil.keys());
}

export function clearAllInvalidKnownFriendGidCooldowns(): void {
    invalidFriendCooldownUntil.clear();
    resetSummarySession();
}

export function parseRpcErrorCode(error: any): number {
    if (Number(error?.code) > 0) return Number(error.code);
    const message: string = String((error && error.message) || error || '');
    const match: RegExpMatchArray | null = message.match(/code=(\d+)/i);
    return match ? (Number.parseInt(match[1], 10) || 0) : 0;
}

function isTransientNetworkError(error: any): boolean {
    const message: string = String((error && error.message) || error || '');
    if (!message) return false;
    return [
        '连接未打开',
        '请求超时',
        '请求已中断',
        '连接关闭',
        '连接已在加密途中关闭',
        'worker exited',
    ].some(keyword => message.includes(keyword));
}

export function isInvalidFriendAccessError(error: any, entered: boolean): boolean {
    const code = parseRpcErrorCode(error);
    if (!code || isTransientNetworkError(error)) return false;
    const message = String(error?.errorMessage || error?.message || '');
    if (code === 1001048 || /不是好友|非好友|好友关系不存在|not (?:a |your )?friends?\b/i.test(message)) return true;
    return !entered && /(?:好友|玩家|用户|农场|GID)(?:已被删除|已删除|不存在|无效)|无效的?(?:好友|GID)|(?:friend|user|farm) not found|invalid (?:friend|gid)/i.test(message);
}

export function extractReplyFriends(reply: any): any[] {
    if (Array.isArray(reply && reply.game_friends)) return reply.game_friends;
    if (Array.isArray(reply && reply.gameFriends)) return reply.gameFriends;
    return [];
}

export function removeKnownFriendGid(friendGid: any, friendName?: string, reason: string = ''): boolean {
    const gid: number = toNum(friendGid);
    if (!gid) return false;
    markFriendUnavailable(gid);
    missingSummaries.delete(gid);
    logWarn('好友', `检测到失效好友，已暂停扫描: ${friendName || `GID:${gid}`}`, {
        module: 'friend',
        event: '好友失效',
        result: 'skipped',
        friendName: friendName || `GID:${gid}`,
        friendGid: gid,
        reason: String(reason || ''),
    });
    return true;
}

export async function fetchAllFriendsForScene(sceneId: 1 | 2, priority: 'low' | 'normal' = 'normal'): Promise<any> {
    const body: Uint8Array = types.GetAllFriendsRequest.encode(types.GetAllFriendsRequest.create({ global_scene_id: sceneId })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.friendpb.FriendService', 'GetAll', body, { priority });
    return types.GetAllFriendsReply.decode(replyBody);
}
