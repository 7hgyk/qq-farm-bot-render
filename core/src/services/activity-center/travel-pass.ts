export {};
const { toNum, getServerTimeSec } = require('../../utils/utils');

const { types } = require('../../utils/proto');
const { sendMsgAsync } = require('../../utils/network');
const { getItemById, getItemImageById } = require('../../config/gameConfig');
const { getDiamondBalance } = require('../pay');
const { getResourcePath } = require('../../config/runtime-paths');
const tierConfig = JSON.parse(require('fs').readFileSync(getResourcePath('activity-data', 'travel-pass-2026122501.json'), 'utf8'));
const tierNeedScore = new Map<string, number>((tierConfig || []).map((row: any) => [String(row.tier_id), Number(row.need_score) || 0]));

const SERVICE = 'gamepb.activitypb.ActivityService';
const GROUP_ID = '2026122500';
const PASS_ID = '2026122501';
const UNLOCK_OPERATE = 75;
const CLAIM_OPERATE = 76;

let tail: Promise<any> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation, operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
}

function fail(message: string): never {
    throw new Error(message);
}

function item(value: any) {
    const rawId = value?.item_id ?? value?.id;
    const id = toNum(rawId);
    const metadata = id > 0 ? getItemById(id) : undefined;
    return {
        id: String(id),
        name: metadata?.name || `物品 #${id}`,
        count: String(toNum(value?.count)),
        image: id > 0 ? getItemImageById(id) : '',
    };
}

function items(values: any[]): any[] {
    return (Array.isArray(values) ? values : []).map(item);
}

function bytesText(value: any): string {
    if (!value) return '';
    if (typeof value === 'string') return value;
    try {
        return Buffer.from(value).toString('utf8');
    } catch {
        return '';
    }
}

function rulesOf(extra: any): string[] {
    try {
        const parsed = JSON.parse(bytesText(extra));
        return (parsed?.tips?.txt || []).map((line: string) => String(line)
            .replace(/<br\s*(?:\/\s*)?>/gi, '\n')
            .replace(/<[^>]+>/g, ''));
    } catch {
        return [];
    }
}

async function getGroup(): Promise<any> {
    const request = types.GetGroupRequest.encode({ group_id: GROUP_ID }).finish();
    const response = await sendMsgAsync(SERVICE, 'GetGroup', request);
    const { group } = types.GetGroupReply.decode(response.body);
    if (String(group?.activity?.activity_id) !== GROUP_ID) fail('川蜀纪行活动目录不匹配');
    return group;
}

function findChild(group: any, activityId: string): any {
    return (group?.children || []).find((child: any) => String(child?.activity?.activity_id) === activityId) || null;
}

/** 川蜀纪行：通行证成长基金状态。 */
async function getTravelPassActivity() {
    const group = await getGroup();
    const child = findChild(group, PASS_ID);
    if (!child) fail('川蜀纪行活动未返回');
    const fund = child.growth_fund || {};
    const now = getServerTimeSec();
    const startTime = toNum(group.activity?.begin_time);
    const endTime = toNum(group.activity?.end_time);
    const active = now >= startTime && now < endTime;
    const tiers = (Array.isArray(fund.tiers) ? fund.tiers : []).map((tier: any) => ({
        id: String(toNum(tier?.tier_id)),
        state: toNum(tier?.state),
        // 字段 3 是进阶奖励，字段 5 是免费奖励（不同列分开展示）。
        rewards: items(tier?.reward),
        freeRewards: items(tier?.free_reward),
        field6: toNum(tier?.field_6),
        conditions: (Array.isArray(tier?.conditions) ? tier.conditions : []).map((condition: any) => ({
            type: bytesText(condition?.type),
            current: toNum(condition?.current_value),
            target: toNum(condition?.target_value),
            reached: !!condition?.reached,
        })),
    }));
    const points = tiers
        .flatMap((tier: any) => tier.conditions)
        .reduce((max: number, condition: any) => Math.max(max, condition.current), 0);
    const claimable = tiers.filter((tier: any) => tier.state === 2).length;
    // 档位门槛取该档第一条条件的目标值（第 1 档 target 为 0）。
    const thresholdOf = (tier: any) => tierNeedScore.get(String(tier.id)) ?? toNum(tier?.conditions?.[0]?.target);
    let level = 0;
    for (const tier of tiers) {
        if (points >= thresholdOf(tier)) level = Math.max(level, Number(tier.id));
        else break;
    }
    const base = tiers.find((tier: any) => Number(tier.id) === level);
    const next = tiers.find((tier: any) => Number(tier.id) === level + 1);
    const baseTarget = base ? thresholdOf(base) : 0;
    const nextTarget = next ? thresholdOf(next) : Math.max(points, baseTarget);
    const progressCurrent = Math.max(0, points - baseTarget);
    const progressTarget = Math.max(1, nextTarget - baseTarget);
    return {
        groupId: GROUP_ID,
        activityId: PASS_ID,
        title: bytesText(group.activity?.name) || '川蜀纪行',
        startTime,
        endTime,
        serverTime: now,
        active,
        rules: rulesOf(child?.activity?.extra),
        unlocked: !!fund.unlocked,
        unlockCost: items(fund.unlock_cost),
        points,
        level,
        maxLevel: tiers.reduce((max: number, tier: any) => Math.max(max, Number(tier.id)), 0),
        progress: { current: progressCurrent, target: progressTarget },
        tiers,
        claimable,
        actions: {
            unlock: active && !fund.unlocked,
            claim: active && !!fund.unlocked && claimable > 0,
        },
    };
}

/** 解锁通行证进阶奖励（75）。参数为空，由活动 ID + operate_type 决定。 */
async function unlockTravelPass() {
    return serialize(async () => {
        const state = await getTravelPassActivity();
        if (!state.active) fail('活动尚未开放或已经结束');
        if (state.unlocked) fail('川蜀纪行通行证已解锁');
        const cost = state.unlockCost.find((entry: any) => entry.id === '1004');
        if (cost) {
            const balance = await getDiamondBalance();
            if (toNum(balance) < toNum(cost.count)) fail('钻石不足，无法解锁通行证');
        }
        const body = types.MilkTeaOperateRequest.encode({
            activity_id: PASS_ID,
            operate_type: UNLOCK_OPERATE,
        }).finish();
        const response = await sendMsgAsync(SERVICE, 'Operate', body);
        types.MilkTeaOperateReply.decode(response.body);
        return { activity: await getTravelPassActivity(), message: '川蜀纪行通行证已解锁' };
    });
}

/** 领取已达成档位的通行证奖励（76）。 */
async function claimTravelPassTier() {
    return serialize(async () => {
        const state = await getTravelPassActivity();
        if (!state.active) fail('活动尚未开放或已经结束');
        if (!state.unlocked) fail('请先解锁通行证进阶奖励');
        const claimable = state.tiers.filter((tier: any) => tier.state === 2);
        if (!claimable.length) fail('暂无可领取的通行证奖励');
        const body = types.MilkTeaOperateRequest.encode({
            activity_id: PASS_ID,
            operate_type: CLAIM_OPERATE,
        }).finish();
        const response = await sendMsgAsync(SERVICE, 'Operate', body);
        const reply = types.MilkTeaOperateReply.decode(response.body);
        const claimedTierIds = (reply?.growth_fund_claim?.claimed_tier_ids || []).map((id: any) => String(toNum(id)));
        const awards = items(reply?.growth_fund_claim?.awards || []);
        return {
            claimedTierIds,
            awards,
            message: `已领取 ${claimedTierIds.length || claimable.length} 档通行证奖励`,
            activity: await getTravelPassActivity(),
        };
    });
}

export {
    getTravelPassActivity,
    unlockTravelPass,
    claimTravelPassTier,
};

