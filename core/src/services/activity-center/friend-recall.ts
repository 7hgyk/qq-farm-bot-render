export {};
const { toNum, getServerTimeSec } = require('../../utils/utils');

const { types } = require('../../utils/proto');
const { sendMsgAsync } = require('../../utils/network');
const { getItemById, getItemImageById } = require('../../config/gameConfig');
const warehouse = require('../warehouse');

const SERVICE = 'gamepb.activitypb.ActivityService';
const GROUP_ID = '2026121600';
const RECALL_ID = '2026121601';
const ITEM_SHOP_ID = '2026121602';
const PHYSICAL_SHOP_ID = '2026121603';
const COUPON_ITEM_ID = 1050;
const EXCHANGE_OPERATE = 1;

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
    const rawId = value?.item_id ?? value?.itemId ?? value?.id;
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
    if (String(group?.activity?.activity_id) !== GROUP_ID) fail('邀友兑好礼活动目录不匹配');
    return group;
}

function findChild(group: any, activityId: string): any {
    return (group?.children || []).find((child: any) => String(child?.activity?.activity_id) === activityId) || null;
}

async function bagBalances(): Promise<Record<string, number>> {
    try {
        const bagReply = await warehouse.getBag();
        const balances: Record<string, number> = {};
        for (const entry of warehouse.getBagItems(bagReply)) {
            const id = String(toNum(entry?.id));
            balances[id] = (balances[id] || 0) + toNum(entry?.count);
        }
        return balances;
    } catch {
        return {};
    }
}

function goodsFromCatalog(goods: any, balances: Record<string, number>, active: boolean) {
    const reward = item(goods?.item);
    const cost = item(goods?.cost);
    const balance = balances[cost.id] || 0;
    const status = toNum(goods?.status);
    const owned = !!goods?.owned;
    const available = active && !owned && status !== 0 && balance >= toNum(cost.count);
    return {
        goodsId: String(toNum(goods?.goods_id)),
        name: bytesText(goods?.name) || reward.name,
        category: bytesText(goods?.category),
        item: reward,
        cost,
        balance: String(balance),
        owned,
        status,
        sortOrder: toNum(goods?.sort_order),
        available,
        reason: !active ? '活动尚未开放或已经结束' : owned ? '已兑换' : status === 0 ? '当前不可兑换' : balance < toNum(cost.count) ? '兑换券不足' : '',
    };
}

function goodsFromPhysical(goods: any, balances: Record<string, number>, active: boolean, now: number) {
    const itemId = toNum(goods?.item_id);
    const metadata = itemId > 0 ? getItemById(itemId) : undefined;
    const costItemId = toNum(goods?.cost_item_id);
    const costCount = toNum(goods?.cost_count);
    const balance = balances[String(costItemId)] || 0;
    const stocks = (Array.isArray(goods?.stocks) ? goods.stocks : []).map((stock: any) => ({
        slot: toNum(stock?.slot),
        time: toNum(stock?.time),
        stock: toNum(stock?.stock),
    }));
    const currentStock = stocks.filter((stock: any) => stock.time <= now).sort((a: any, b: any) => b.time - a.time)[0];
    const stockNow = currentStock ? currentStock.stock : 0;
    const available = active && costCount > 0 && balance >= costCount && stockNow > 0;
    const reason = !active ? '活动尚未开放或已经结束'
        : balance < costCount ? '兑换券不足'
            : stockNow <= 0 ? '当前档位暂无库存'
                : '';
    return {
        goodsId: String(toNum(goods?.goods_id)),
        name: bytesText(goods?.name) || metadata?.name || `商品 #${toNum(goods?.goods_id)}`,
        item: { id: String(itemId), name: metadata?.name || `物品 #${itemId}`, image: itemId > 0 ? getItemImageById(itemId) : '', count: '1' },
        costItemId: String(costItemId),
        costCount: String(costCount),
        balance: String(balance),
        stockNow,
        available,
        reason,
        unlockTime: toNum(goods?.unlock_time),
        stocks,
        field9: toNum(goods?.field_9),
        field10: toNum(goods?.field_10),
        sortOrder: toNum(goods?.sort_order),
    };
}

/** 邀友兑好礼：进度、道具兑换商店与实物兑换列表。 */
async function getFriendRecallActivity() {
    const group = await getGroup();
    const recallChild = findChild(group, RECALL_ID);
    const itemShopChild = findChild(group, ITEM_SHOP_ID);
    const physicalChild = findChild(group, PHYSICAL_SHOP_ID);
    const recall = recallChild?.friend_recall || {};
    const now = getServerTimeSec();
    const startTime = toNum(group.activity?.begin_time);
    const endTime = toNum(group.activity?.end_time);
    const active = now >= startTime && now < endTime;
    const balances = await bagBalances();
    const itemShop = (Array.isArray(itemShopChild?.catalog?.goods) ? itemShopChild.catalog.goods : [])
        .map((goods: any) => goodsFromCatalog(goods, balances, active))
        .sort((left: any, right: any) => left.sortOrder - right.sortOrder);
    const physicalShop = (Array.isArray(physicalChild?.friend_recall_shop?.goods) ? physicalChild.friend_recall_shop.goods : [])
        .map((goods: any) => goodsFromPhysical(goods, balances, active, now))
        .sort((left: any, right: any) => left.sortOrder - right.sortOrder);
    const coupon = item({ item_id: COUPON_ITEM_ID, count: balances[String(COUPON_ITEM_ID)] || 0 });
    return {
        groupId: GROUP_ID,
        title: bytesText(group.activity?.name) || '邀友兑好礼',
        startTime,
        endTime,
        serverTime: now,
        active,
        rules: rulesOf(recallChild?.activity?.extra),
        invited: toNum(recall?.invited),
        tiers: (Array.isArray(recall?.tiers) ? recall.tiers : []).map((tier: any) => ({
            id: toNum(tier?.tier_id),
            threshold: toNum(tier?.threshold),
            reward: item(tier?.reward),
        })),
        records: (Array.isArray(recall?.records) ? recall.records : []).map((record: any) => ({
            key: toNum(record?.key),
            value: bytesText(record?.value),
        })),
        coupon,
        itemShop,
        physicalShop,
    };
}

/** 道具兑换商店购买（operate_type=1，activity_id=2026121602）。 */
async function exchangeFriendRecallGoods(goodsIdInput: unknown, countInput: unknown = 1) {
    return serialize(async () => {
        const goodsId = String(goodsIdInput ?? '').trim();
        const count = toNum(countInput ?? 1);
        if (!/^\d+$/.test(goodsId) || !Number.isSafeInteger(count) || count < 1 || count > 99) fail('兑换参数无效');
        const state = await getFriendRecallActivity();
        if (!state.active) fail('活动尚未开放或已经结束');
        const goods = state.itemShop.find((entry: any) => entry.goodsId === goodsId);
        if (!goods) fail('道具商品不存在');
        if (!goods.available) fail(goods.reason || '当前不可兑换');
        if (toNum(goods.cost.count) * count > toNum(goods.balance)) fail('兑换券不足');
        const body = types.ExchangeShopRequest.encode(types.ExchangeShopRequest.create({
            activity_id: ITEM_SHOP_ID,
            operate_type: EXCHANGE_OPERATE,
            exchange_shop_operate: { goods_id: toNum(goodsId), count },
        })).finish();
        const response = await sendMsgAsync(SERVICE, 'Operate', body);
        const reply = types.ActivityOperateReply.decode(response.body);
        const teaReply = types.MilkTeaOperateReply.decode(response.body);
        const rawAwards = (Array.isArray(reply?.rewards) && reply.rewards.length > 0)
            ? reply.rewards
            : (teaReply?.shop_buy?.awards || []);
        return {
            message: `已兑换 ${goods.item.name} ×${count}`,
            rewards: items(rawAwards),
            activity: await getFriendRecallActivity(),
        };
    });
}

/** 实物兑换（activity_id=2026121603，ExchangeShopRequest operate_type=1）。 */
async function exchangeFriendRecallPhysical(goodsIdInput: unknown, countInput: unknown = 1) {
    return serialize(async () => {
        const goodsId = String(goodsIdInput ?? '').trim();
        const count = toNum(countInput ?? 1);
        if (!/^\d+$/.test(goodsId) || !Number.isSafeInteger(count) || count !== 1) fail('实物兑换参数无效（每件限兑 1 次）');
        const state = await getFriendRecallActivity();
        if (!state.active) fail('活动尚未开放或已经结束');
        const goods = state.physicalShop.find((entry: any) => entry.goodsId === goodsId);
        if (!goods) fail('实物商品不存在');
        if (!goods.available) fail(goods.reason || '当前不可兑换');
        const body = types.ExchangeShopRequest.encode(types.ExchangeShopRequest.create({
            activity_id: PHYSICAL_SHOP_ID,
            operate_type: EXCHANGE_OPERATE,
            exchange_shop_operate: { goods_id: toNum(goodsId), count: 1 },
        })).finish();
        const response = await sendMsgAsync(SERVICE, 'Operate', body);
        const reply = types.ActivityOperateReply.decode(response.body);
        const teaReply = types.MilkTeaOperateReply.decode(response.body);
        const rawAwards = (Array.isArray(reply?.rewards) && reply.rewards.length > 0)
            ? reply.rewards
            : (teaReply?.shop_buy?.awards || []);
        return {
            message: `已兑换实物 ${goods.name} ×1，礼包已发到仓库`,
            rewards: items(rawAwards),
            activity: await getFriendRecallActivity(),
        };
    });
}

export {
    getFriendRecallActivity,
    exchangeFriendRecallGoods,
    exchangeFriendRecallPhysical,
};
