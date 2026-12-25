export {};

const { getItemById, getItemImageById, getShopGoodsById } = require('../config/gameConfig');
const { getServerTimeSec, toNum } = require('../utils/utils');
const mallService = require('./mall');
const mysteryShopService = require('./mystery-shop');

let purchaseTail: Promise<void> = Promise.resolve();

function businessError(code: string, message: string): Error {
    const error: any = new Error(message);
    error.code = code;
    return error;
}

function positiveInteger(value: unknown, code: string, label: string): number {
    const text = String(value ?? '').trim();
    if (!/^[1-9]\d*$/.test(text)) throw businessError(code, `${label} must be a positive integer`);
    const result = Number(text);
    if (!Number.isSafeInteger(result)) throw businessError(code, `${label} is too large`);
    return result;
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
    const result = Number(value);
    return Number.isInteger(result) && result >= min && result <= max ? result : fallback;
}

function itemDto(item: any, fallbackName = ''): any {
    const id = Math.max(0, toNum(item?.id));
    const metadata = id > 0 ? getItemById(id) : null;
    return {
        id,
        count: Math.max(0, toNum(item?.count)),
        name: String(metadata?.name || fallbackName || (id > 0 ? `物品 #${id}` : '未知物品')),
        image: id > 0 ? getItemImageById(id) : '',
        rarity: Math.max(0, Number(metadata?.rarity) || 0),
    };
}

async function currencyBalances(ids: number[]): Promise<Record<string, number>> {
    const wanted = new Set(ids.filter(id => id > 0));
    const balances: Record<string, number> = {};
    if (!wanted.size) return balances;
    try {
        const warehouse = require('./warehouse');
        const reply = await warehouse.getBag();
        for (const item of warehouse.getBagItems(reply)) {
            const id = toNum(item?.id);
            if (wanted.has(id)) balances[String(id)] = (balances[String(id)] || 0) + Math.max(0, toNum(item?.count));
        }
        for (const id of wanted) balances[String(id)] ??= 0;
    } catch {
        // Catalog data remains useful while a balance refresh is unavailable.
    }
    if (wanted.has(1004)) {
        try {
            const pay = require('./pay');
            balances['1004'] = Math.max(0, toNum(await pay.getDiamondBalance()));
        } catch {
            delete balances['1004'];
        }
    }
    return balances;
}

function limitDto(limit: any): any {
    if (!limit || toNum(limit.limit_type) === 0) return null;
    const bought = Math.max(0, toNum(limit.bought_count));
    const max = Math.max(0, toNum(limit.limit_count));
    return {
        type: Math.max(0, toNum(limit.limit_type)),
        bought,
        max,
        remaining: Math.max(0, max - bought),
    };
}

function mallAvailability(goods: any, limit: any, slotType: number): { status: string; reason: string } {
    if (goods?.is_owned) return { status: 'owned', reason: '已拥有该商品' };
    if (limit?.remaining === 0) {
        return { status: 'sold_out', reason: goods?.is_free ? '奖励已领取' : '商品已售罄，已达到限购上限' };
    }
    if (goods?.ad_only) return { status: 'ad_required', reason: '请在游戏内观看广告领取' };
    if (goods?.share?.share_only && toNum(goods.share.share_status) !== 2) {
        return { status: 'share_required', reason: '请在游戏内完成分享条件' };
    }
    // Normal unrestricted products omit field 8 in live replies. The official
    // client uses restriction presence/type to distinguish unlimited purchases.
    if (goods?.is_available !== true && !(slotType === 1 && !limit)) {
        return { status: 'unavailable', reason: '商品当前不可购买' };
    }
    return { status: 'available', reason: '' };
}

function mallGoodsDto(goods: any, balances: Record<string, number>, slotType: number): any {
    const price = itemDto(goods?.price);
    const originalPrice = price.count;
    const discountPrice = Math.max(0, toNum(goods?.discount_price));
    const promotionStart = toNum(goods?.promotion_start_time);
    const promotionEnd = toNum(goods?.promotion_end_time);
    const now = getServerTimeSec();
    const promotionActive = discountPrice > 0 && promotionStart <= now && promotionEnd > now;
    if (promotionActive) price.count = discountPrice;
    const limit = limitDto(goods?.purchase_limit);
    const isFree = goods?.is_free === true && price.count === 0;
    const availability = mallAvailability(goods, limit, slotType);
    const balance = price.id > 0 && Object.hasOwn(balances, String(price.id))
        ? balances[String(price.id)]
        : null;
    return {
        id: Math.max(0, toNum(goods?.goods_id)),
        name: String(goods?.name || ''),
        type: Math.max(0, toNum(goods?.goods_type)),
        rewards: (Array.isArray(goods?.reward_items) ? goods.reward_items : []).map((item: any) => itemDto(item)),
        price: { ...price, balance },
        originalPrice: promotionActive ? originalPrice : null,
        isFree,
        limit,
        isLimited: !!limit,
        productType: toNum(goods?.product_type),
        purchaseStatus: availability.status,
        unavailableReason: availability.reason,
        discountText: discountPrice > 0 && !promotionActive ? '' : String(goods?.discount_text || ''),
        isDiscounted: discountPrice > 0 ? promotionActive : !!goods?.is_discounted,
        discountEndTime: Math.max(0, discountPrice > 0 ? promotionEnd : toNum(goods?.discount_end_time)) * 1000,
        available: availability.status === 'available',
        purchasable: availability.status === 'available',
    };
}

async function getMallCatalog(slotTypeInput: unknown = 1, subSlotTypeInput: unknown = 0): Promise<any> {
    const slotType = boundedInteger(slotTypeInput, 1, 1, 100);
    const subSlotType = boundedInteger(subSlotTypeInput, 0, 0, 100);
    const reply = await mallService.getMallListBySlotType(slotType, subSlotType);
    const goods = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
    const currencyIds = goods.map((entry: any) => Math.max(0, toNum(entry?.price?.id))).filter(Boolean);
    const balances = await currencyBalances(currencyIds);
    return {
        slotType,
        subSlotType,
        serverTime: getServerTimeSec() * 1000,
        refreshCountdown: Math.max(0, toNum(reply?.refresh_countdown)),
        currencies: Array.from(new Set(currencyIds), id => ({ ...itemDto({ id, count: balances[String(id)] || 0 }), balanceKnown: Object.hasOwn(balances, String(id)) })),
        goods: goods.map((entry: any) => mallGoodsDto(entry, balances, slotType)),
    };
}

function serializePurchase<T>(operation: () => Promise<T>): Promise<T> {
    const result = purchaseTail.then(operation, operation);
    purchaseTail = result.then(() => undefined, () => undefined);
    return result;
}

async function purchaseMallProduct(goodsIdInput: unknown, countInput: unknown, slotTypeInput: unknown = 1, expectedPrice?: any): Promise<any> {
    const goodsId = positiveInteger(goodsIdInput, 'INVALID_GOODS_ID', 'goodsId');
    const count = positiveInteger(countInput, 'INVALID_PURCHASE_COUNT', 'count');
    if (count > 9999) throw businessError('INVALID_PURCHASE_COUNT', 'count exceeds 9999');

    return serializePurchase(async () => {
        const slotType = Number(slotTypeInput);
        if (slotType !== 1 && slotType !== 4 && slotType !== 5) throw businessError('INVALID_MALL_SLOT', '不支持的商城分页');
        const before = await getMallCatalog(slotType, 0);
        const goods = before.goods.find((entry: any) => entry.id === goodsId);
        if (!goods) throw businessError('GOODS_NOT_FOUND', 'Mall goods not found');
        if (goods.purchaseStatus === 'sold_out') throw businessError('GOODS_SOLD_OUT', goods.unavailableReason);
        if (!goods.purchasable) throw businessError('GOODS_UNAVAILABLE', 'Mall goods is unavailable');
        if (expectedPrice && (Number(expectedPrice.id) !== goods.price.id || Number(expectedPrice.count) !== goods.price.count)) {
            throw businessError('MALL_PRICE_CHANGED', '商品价格已变化，请刷新商城后重新确认');
        }
        if (Array.isArray(expectedPrice?.rewards)) {
            const signature = (items: any[]) => items.map(item => `${item.id}:${item.count}`).sort().join('|');
            if (signature(expectedPrice.rewards) !== signature(goods.rewards)) throw businessError('MALL_CONTENT_CHANGED', '礼包内容已变化，请刷新后重新确认');
        }
        if (!goods.isFree && (goods.price.id <= 0 || goods.price.count <= 0 || goods.price.balance === null)) {
            throw businessError('MALL_BALANCE_UNAVAILABLE', '商品价格或余额未确认，请刷新后重试');
        }
        if (goods.limit?.remaining !== null && goods.limit?.remaining < count) {
            throw businessError('PURCHASE_LIMIT_EXCEEDED', 'Purchase count exceeds the remaining limit');
        }
        if (!goods.isFree && goods.price.balance !== null && goods.price.balance < goods.price.count * count) {
            throw businessError('INSUFFICIENT_BALANCE', 'Insufficient currency balance');
        }

        const reply = await mallService.purchaseMallGoods(goodsId, count);
        let catalog = null;
        try { catalog = await getMallCatalog(slotType, 0); } catch {}
        return {
            purchase: {
                goodsId: Math.max(0, toNum(reply?.goods_id)),
                count,
                rewards: (Array.isArray(reply?.reward_items) ? reply.reward_items : []).map((item: any) => itemDto(item)),
                limit: limitDto(reply?.purchase_limit),
            },
            catalog,
            refreshRequired: !catalog,
        };
    });
}

// ============ 游戏商店（种子/宠物/道具/稀有） ============
// 新版客户端把 ShopService 的四个页签合并在同一个「商店」界面。
// 道具/种子/宠物页签继续使用 ShopInfo + BuyGoods，稀有页签使用 RefreshShop*。
const GAME_SHOP_TABS = Object.freeze([
    { id: 2, key: 'seed', label: '种子', kind: 'shop' },
    { id: 3, key: 'pet', label: '宠物', kind: 'shop' },
    { id: 4, key: 'props', label: '道具', kind: 'shop' },
    { id: 8, key: 'rare', label: '稀有', kind: 'rare' },
]);
const GAME_SHOP_TAB_BY_ID = new Map(GAME_SHOP_TABS.map(tab => [tab.id, tab]));
const RARE_SHOP_ID = 8;

function gameShopTabs(): any[] {
    return GAME_SHOP_TABS.map(tab => ({ ...tab }));
}

function gameShopMeta(shopId: number): any {
    const tab = GAME_SHOP_TAB_BY_ID.get(shopId);
    if (!tab) throw businessError('INVALID_SHOP_ID', '未知的商店页签');
    return tab;
}

function parseGameShopId(value: unknown): number {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || !GAME_SHOP_TAB_BY_ID.has(id)) {
        throw businessError('INVALID_SHOP_ID', '未知的商店页签');
    }
    return id;
}

async function regularGameShop(shopId: number): Promise<any> {
    const meta = gameShopMeta(shopId);
    const reply = await require('./farm/api').getShopInfo(shopId);
    // ShopInfo only sends amounts; the official client resolves currency from Goods.price_id.
    const offers = (reply.goods_list || []).map((goods: any) => {
        const config = getShopGoodsById(toNum(goods.id));
        const currencyId = config?.shop_id === shopId && config.item_id === toNum(goods.item_id)
            ? config.price_id : 0;
        return { goods, currencyId };
    });
    const currencyIds = Array.from(new Set<number>(offers.map((offer: any) => offer.currencyId))).filter(id => id > 0);
    const balances = await currencyBalances(currencyIds);
    const now = getServerTimeSec();
    return {
        shopId,
        shopKey: meta.key,
        label: meta.label,
        kind: meta.kind,
        shops: gameShopTabs(),
        slotType: 0,
        subSlotType: 0,
        serverTime: now * 1000,
        refreshCountdown: 0,
        refresh: null,
        currencies: currencyIds.map(id => ({ ...itemDto({ id, count: balances[id] || 0 }), balanceKnown: Object.hasOwn(balances, id) })),
        goods: offers.map(({ goods, currencyId }: any) => {
            const start = toNum(goods.discount_start_time);
            const end = toNum(goods.discount_end_time);
            // Proto3 omits discount_price=0. Positive, active dates establish
            // a free promotion even when that price has no wire field.
            const promotionActive = start > 0 && end > start && start <= now && now < end;
            const price = promotionActive ? toNum(goods.discount_price) : toNum(goods.price);
            const reward = itemDto({ id: goods.item_id, count: goods.item_count });
            const max = toNum(goods.limit_count);
            const bought = toNum(goods.bought_num);
            const limit = max > 0 ? { type: 1, bought, max, remaining: Math.max(0, max - bought) } : null;
            const valid = currencyId > 0 && Number.isSafeInteger(price) && price >= 0 && reward.id > 0 && Number.isSafeInteger(reward.count) && reward.count > 0;
            const expired = toNum(goods.end_time) > 0 && now >= toNum(goods.end_time);
            const status = goods.owned ? 'owned' : limit?.remaining === 0 ? 'sold_out'
                : goods.unlocked !== true || expired || !valid ? 'unavailable' : 'available';
            const reason = status === 'owned' ? '已拥有该道具' : status === 'sold_out' ? '已达到限购上限'
                : expired ? '商品已下架' : goods.unlocked !== true ? '商品尚未解锁'
                    : currencyId <= 0 ? '商品币种未确认，请更新游戏资源' : !valid ? '商品价格或内容未确认' : '';
            return {
                id: toNum(goods.id), name: reward.name, type: shopId,
                rewards: [reward],
                price: { ...itemDto({ id: currencyId, count: price }), balance: balances[currencyId] ?? null },
                originalPrice: promotionActive ? toNum(goods.price) : null,
                isFree: valid && price === 0,
                limit, isLimited: !!limit,
                discountText: '', isDiscounted: promotionActive, discountEndTime: promotionActive ? end * 1000 : 0,
                purchaseStatus: status, unavailableReason: reason,
                available: status === 'available', purchasable: status === 'available',
            };
        }),
    };
}

function buildRefreshState(reply: any, balances: Record<string, number>): any {
    const channels = Array.isArray(reply.channels) ? reply.channels : [];
    const ad = channels.find((channel: any) => toNum(channel.channel) === 1) || {};
    const item = channels.find((channel: any) => toNum(channel.channel) === 2) || {};
    const costs = (Array.isArray(item.costs) ? item.costs : []).map((cost: any) => {
        const id = Math.max(0, toNum(cost.item_id));
        const count = Math.max(0, toNum(cost.count));
        return {
            ...itemDto({ id, count }),
            balance: id > 0 && Object.hasOwn(balances, String(id)) ? balances[String(id)] : null,
        };
    });
    const state = reply.refresh_state || {};
    return {
        version: Math.max(0, toNum(reply.version)),
        adRemaining: Math.max(0, toNum(ad.limit) - toNum(ad.used)),
        adLimit: Math.max(0, toNum(ad.limit)),
        diamondRemaining: Math.max(0, toNum(item.limit) - toNum(item.used)),
        diamondLimit: Math.max(0, toNum(item.limit)),
        diamondCosts: costs,
        diamondCost: costs[0]?.count || 0,
        diamondCostId: costs[0]?.id || 0,
        diamondBalance: costs[0]?.balance ?? null,
        nextRefreshTime: Math.max(0, toNum(state.next_refresh_time)) * 1000,
        periodNew: !!state.period_new,
        remindUnsold: !!state.remind_unsold,
        remindAd: !!state.remind_ad,
        showIntro: !!reply.show_intro,
        adId: Math.max(0, toNum(reply.ad_id)),
    };
}

async function rareGameShop(): Promise<any> {
    const meta = gameShopMeta(RARE_SHOP_ID);
    const reply = await require('./farm/api').getRefreshShopInfo(RARE_SHOP_ID);
    const rawSlots = Array.isArray(reply.slots) ? reply.slots : [];
    const rawChannels = Array.isArray(reply.channels) ? reply.channels : [];
    const currencyIds = Array.from(new Set<number>([
        ...rawSlots.map((card: any) => toNum(card.cost_item_id)),
        ...rawChannels.flatMap((channel: any) => (channel.costs || []).map((cost: any) => toNum(cost.item_id))),
    ].filter((id: number) => id > 0)));
    const balances = await currencyBalances(currencyIds);
    const refresh = buildRefreshState(reply, balances);
    const now = getServerTimeSec();
    const goods = rawSlots.map((card: any) => {
        const item = itemDto({ id: card.item_id, count: 1 });
        const slot = Math.max(0, toNum(card.slot));
        const remaining = Math.max(0, toNum(card.item_count));
        const maxItemCount = Math.max(0, toNum(card.max_item_count));
        const unitPrice = Math.max(0, toNum(card.unit_price));
        const costItemId = Math.max(0, toNum(card.cost_item_id));
        const balance = costItemId > 0 && Object.hasOwn(balances, String(costItemId)) ? balances[String(costItemId)] : null;
        const valid = slot > 0 && item.id > 0 && costItemId > 0 && Number.isSafeInteger(unitPrice) && unitPrice >= 0;
        const status = remaining <= 0 ? 'sold_out' : !valid ? 'unavailable' : 'available';
        const reason = remaining <= 0 ? '已售罄' : !valid ? '商品价格或内容未确认' : '';
        return {
            id: slot,
            slot,
            name: item.name,
            type: RARE_SHOP_ID,
            rewards: [item],
            price: { ...itemDto({ id: costItemId, count: unitPrice }), balance },
            originalPrice: null,
            isFree: unitPrice === 0,
            limit: maxItemCount > 0
                ? { type: 1, bought: Math.max(0, maxItemCount - remaining), max: maxItemCount, remaining }
                : null,
            isLimited: maxItemCount > 0,
            discountText: String(card.discount || ''),
            isDiscounted: !!card.discount,
            discountEndTime: 0,
            purchaseStatus: status,
            unavailableReason: reason,
            available: status === 'available',
            purchasable: status === 'available',
            remaining,
            maxItemCount,
            displayCount: maxItemCount,
            displayPrice: unitPrice * Math.max(maxItemCount, 1),
            isNew: !!card.need,
        };
    });
    return {
        shopId: RARE_SHOP_ID,
        shopKey: meta.key,
        label: meta.label,
        kind: meta.kind,
        shops: gameShopTabs(),
        slotType: 0,
        subSlotType: 0,
        serverTime: now * 1000,
        refreshCountdown: Math.max(0, Math.floor((refresh.nextRefreshTime - now * 1000) / 1000)),
        refresh,
        currencies: currencyIds.map(id => ({
            ...itemDto({ id, count: balances[id] || 0 }),
            balanceKnown: Object.hasOwn(balances, id),
        })),
        goods,
    };
}

async function getGameShop(shopIdInput: unknown = 2): Promise<any> {
    const shopId = parseGameShopId(shopIdInput);
    return shopId === RARE_SHOP_ID ? rareGameShop() : regularGameShop(shopId);
}

// 兼容旧「道具商店」入口（ShopService 4）。
async function getPropsShop(): Promise<any> {
    return regularGameShop(4);
}

async function availableCurrencyBalance(currencyId: number): Promise<number> {
    if (currencyId === 1004) return Math.max(0, toNum(await require('./pay').getDiamondBalance()));
    const warehouse = require('./warehouse');
    const bag = await warehouse.getBag();
    return warehouse.getBagItems(bag)
        .filter((item: any) => toNum(item.id) === currencyId && !warehouse.isItemLocked(item))
        .reduce((sum: number, item: any) => sum + toNum(item.count), 0);
}

async function purchaseRegularGameGoods(shopId: number, goodsIdInput: unknown, countInput: unknown, expectedOffer: any): Promise<any> {
    const goodsId = positiveInteger(goodsIdInput, 'INVALID_GOODS_ID', 'goodsId');
    const count = positiveInteger(countInput, 'INVALID_PURCHASE_COUNT', 'count');
    if (count > 9999) throw businessError('INVALID_PURCHASE_COUNT', '购买数量超过上限');
    return serializePurchase(async () => {
        const before = await regularGameShop(shopId);
        const goods = before.goods.find((entry: any) => entry.id === goodsId);
        if (!goods?.purchasable) throw businessError('GOODS_UNAVAILABLE', goods?.unavailableReason || '商品已不在当前商店中');
        const signature = (items: any[]) => items.map(item => `${item.id}:${item.count}`).sort().join('|');
        if (!expectedOffer || Number(expectedOffer.price?.id) !== goods.price.id || Number(expectedOffer.price?.count) !== goods.price.count
            || !Array.isArray(expectedOffer.rewards) || signature(expectedOffer.rewards) !== signature(goods.rewards)) {
            throw businessError('SHOP_OFFER_CHANGED', '商品价格或内容已变化，请刷新后重新确认');
        }
        if (goods.limit && goods.limit.remaining < count) throw businessError('PURCHASE_LIMIT_EXCEEDED', '购买数量超过剩余限购数量');
        const amount = goods.price.count * count;
        const rewardAmount = goods.rewards[0].count * count;
        if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(rewardAmount)) throw businessError('INVALID_PURCHASE_COUNT', '购买数量无效');
        if (amount > 0) {
            const available = await availableCurrencyBalance(goods.price.id);
            if (goods.price.balance === null || available < amount) throw businessError('INSUFFICIENT_BALANCE', `${goods.price.name}可用余额不足`);
        }
        const reply = await require('./farm/api').buyGoods(goodsId, count, goods.price.count);
        const rewards = (reply.get_items || []).map((item: any) => itemDto(item));
        const costs = (reply.cost_items || []).map((item: any) => itemDto(item)).filter((item: any) => item.count > 0);
        if (rewards.length !== 1 || rewards[0].id !== goods.rewards[0].id || rewards[0].count !== rewardAmount
            || costs.some((item: any) => item.id !== goods.price.id)
            || costs.reduce((sum: number, item: any) => sum + item.count, 0) !== amount) {
            throw businessError('SHOP_RESULT_UNCONFIRMED', '购买回包与商品不一致，请刷新确认，勿重复购买');
        }
        let catalog = null;
        try { catalog = await getGameShop(shopId); } catch {}
        return {
            purchase: { goodsId, count, rewards },
            catalog,
            refreshRequired: !catalog,
        };
    });
}

async function purchaseRareGameGoods(goodsIdInput: unknown, countInput: unknown, expectedOffer: any): Promise<any> {
    const slot = positiveInteger(goodsIdInput, 'INVALID_GOODS_ID', 'goodsId');
    const count = positiveInteger(countInput, 'INVALID_PURCHASE_COUNT', 'count');
    if (count > 9999) throw businessError('INVALID_PURCHASE_COUNT', '购买数量超过上限');
    return serializePurchase(async () => {
        const before = await rareGameShop();
        if (!expectedOffer || Number(expectedOffer.version) !== before.refresh.version) {
            throw businessError('SHOP_OFFER_CHANGED', '稀有商店或商品已刷新，请重新确认');
        }
        const goods = before.goods.find((entry: any) => entry.id === slot);
        if (!goods?.purchasable) throw businessError('GOODS_UNAVAILABLE', goods?.unavailableReason || '商品已不在当前商店中');
        const signature = (items: any[]) => items.map(item => `${item.id}:${item.count}`).sort().join('|');
        if (Number(expectedOffer.price?.id) !== goods.price.id || Number(expectedOffer.price?.count) !== goods.price.count
            || !Array.isArray(expectedOffer.rewards) || signature(expectedOffer.rewards) !== signature(goods.rewards)) {
            throw businessError('SHOP_OFFER_CHANGED', '商品价格或内容已变化，请刷新后重新确认');
        }
        if (goods.limit && goods.limit.remaining < count) throw businessError('PURCHASE_LIMIT_EXCEEDED', '购买数量超过剩余库存');
        const amount = goods.price.count * count;
        if (!Number.isSafeInteger(amount)) throw businessError('INVALID_PURCHASE_COUNT', '购买数量无效');
        if (amount > 0) {
            const available = await availableCurrencyBalance(goods.price.id);
            if (goods.price.balance === null || available < amount) throw businessError('INSUFFICIENT_BALANCE', `${goods.price.name}可用余额不足`);
        }
        const reply = await require('./farm/api').buyRefreshShop(RARE_SHOP_ID, before.refresh.version, slot, count);
        const rewards = (reply.get_items || []).map((item: any) => itemDto(item));
        const costs = (reply.cost_items || []).map((item: any) => itemDto(item)).filter((item: any) => item.count > 0);
        if (rewards.length !== 1 || rewards[0].id !== goods.rewards[0].id || rewards[0].count !== count
            || costs.some((item: any) => item.id !== goods.price.id)
            || costs.reduce((sum: number, item: any) => sum + item.count, 0) !== amount) {
            throw businessError('SHOP_RESULT_UNCONFIRMED', '购买回包与商品不一致，请刷新确认，勿重复购买');
        }
        let catalog = null;
        try { catalog = await getGameShop(RARE_SHOP_ID); } catch {}
        return {
            purchase: { goodsId: slot, count, rewards },
            catalog,
            refreshRequired: !catalog,
        };
    });
}

async function purchaseGameShop(shopIdInput: unknown, goodsIdInput: unknown, countInput: unknown, expectedOffer: any): Promise<any> {
    const shopId = parseGameShopId(shopIdInput);
    return shopId === RARE_SHOP_ID
        ? purchaseRareGameGoods(goodsIdInput, countInput, expectedOffer)
        : purchaseRegularGameGoods(shopId, goodsIdInput, countInput, expectedOffer);
}

async function purchaseProps(goodsIdInput: unknown, countInput: unknown, expectedOffer: any): Promise<any> {
    return purchaseGameShop(4, goodsIdInput, countInput, expectedOffer);
}

async function refreshGameShop(shopIdInput: unknown, versionInput: unknown): Promise<any> {
    const shopId = parseGameShopId(shopIdInput);
    if (shopId !== RARE_SHOP_ID) throw businessError('REFRESH_NOT_SUPPORTED', '只有稀有商店支持刷新');
    return serializePurchase(async () => {
        const before = await rareGameShop();
        const version = Number(versionInput);
        if (!Number.isInteger(version) || version !== before.refresh.version) {
            throw businessError('SHOP_OFFER_CHANGED', '稀有商店已刷新，请重新确认');
        }
        if (before.refresh.diamondRemaining <= 0) {
            throw businessError('SHOP_REFRESH_LIMIT_REACHED', '今日钻石刷新次数已用完');
        }
        const cost = before.refresh.diamondCosts[0];
        if (cost && cost.id > 0 && cost.count > 0) {
            const available = await availableCurrencyBalance(cost.id);
            if (cost.balance === null || available < cost.count) throw businessError('INSUFFICIENT_BALANCE', `${cost.name}可用余额不足`);
        }
        const reply = await require('./farm/api').refreshShop(RARE_SHOP_ID, version);
        if (!reply || !Array.isArray(reply.slots)) throw businessError('SHOP_REFRESH_UNCONFIRMED', '刷新回包缺少商品数据，请刷新页面确认');
        const catalog = await getGameShop(RARE_SHOP_ID);
        return { catalog, refresh: catalog.refresh };
    });
}

async function getMysteryShop(): Promise<any> {
    const reply = await mysteryShopService.getActiveNPC();
    const npc = reply?.npc;
    if (!npc || !reply?.is_active) {
        return { active: false, serverTime: getServerTimeSec() * 1000, npc: null };
    }
    const currencyId = Math.max(0, toNum(npc.currency_item_id));
    const rewardCount = Math.max(0, toNum(npc.reward_count));
    const unitPrice = Math.max(0, toNum(npc.price));
    const unitOriginalPrice = Math.max(0, toNum(npc.original_price));
    const bought = Boolean(npc.is_bought);
    const balances = await currencyBalances([currencyId]);
    return {
        active: true,
        serverTime: getServerTimeSec() * 1000,
        activeTime: Math.max(0, toNum(reply.active_time)) * 1000,
        expireTime: Math.max(0, toNum(reply.expire_time)) * 1000,
        npc: {
            id: Math.max(0, toNum(npc.npc_id)),
            bought,
            reward: itemDto({ id: npc.reward_item_id, count: rewardCount }, '神秘商品'),
            price: { ...itemDto({ id: currencyId, count: unitPrice * rewardCount }), balance: balances[String(currencyId)] ?? null },
            originalPrice: unitOriginalPrice * rewardCount,
            unitPrice,
            unitOriginalPrice,
            discountPercent: Math.max(0, toNum(npc.discount_percent)),
        },
    };
}

function hasMysteryBuyReplyBody(reply: any): boolean {
    return Boolean(reply && (reply.npc || (Array.isArray(reply.items) && reply.items.length > 0)));
}

function mysteryBuyReplyMatches(reply: any, npcId: number, offer: any): boolean {
    const replyNpc = reply?.npc;
    if (!replyNpc || replyNpc.is_bought !== true) return false;
    if (toNum(replyNpc.npc_id) !== npcId) return false;
    if (toNum(replyNpc.reward_item_id) !== offer.reward.id) return false;
    if (toNum(replyNpc.reward_count) !== offer.reward.count) return false;
    if (toNum(replyNpc.currency_item_id) !== offer.price.id) return false;
    if (toNum(replyNpc.price) !== offer.unitPrice) return false;
    const items = Array.isArray(reply?.items) ? reply.items : [];
    if (items.length === 0) return false;
    const countsById = new Map<number, number>();
    for (const item of items) {
        const id = toNum(item?.id);
        const count = toNum(item?.count);
        if (id <= 0 || count <= 0) return false;
        countsById.set(id, (countsById.get(id) || 0) + count);
    }
    return countsById.size === 1 && countsById.get(offer.reward.id) === offer.reward.count;
}

async function purchaseMysteryOffer(npcIdInput: unknown): Promise<any> {
    const npcId = positiveInteger(npcIdInput, 'INVALID_MYSTERY_NPC_ID', 'npcId');
    return serializePurchase(async () => {
        const before = await getMysteryShop();
        const offer = before.npc;
        if (!before.active || !offer || offer.id !== npcId || (before.expireTime > 0 && before.expireTime <= getServerTimeSec() * 1000) || offer.reward.count <= 0) {
            throw businessError('MYSTERY_OFFER_STALE', 'Mystery shop offer is no longer available');
        }
        if (offer.bought) {
            throw businessError('MYSTERY_PURCHASE_PENDING', '本轮商品已购买，不会重复下单');
        }
        if (offer.price.balance !== null && offer.price.balance < offer.price.count) {
            throw businessError('INSUFFICIENT_BALANCE', 'Insufficient currency balance');
        }

        const reply = await mysteryShopService.buy(npcId);
        let shop: any;
        if (hasMysteryBuyReplyBody(reply)) {
            if (!mysteryBuyReplyMatches(reply, npcId, offer)) {
                throw businessError('MYSTERY_PURCHASE_NOT_CONFIRMED', '购买结果未知，本轮不会重复下单，请在游戏中核对');
            }
            try {
                shop = await getMysteryShop();
                if (shop.activeTime === before.activeTime && shop.npc?.id === npcId && shop.npc) {
                    shop.npc.bought = true;
                }
            } catch {
                shop = {
                    ...before,
                    serverTime: getServerTimeSec() * 1000,
                    npc: { ...offer, bought: true, price: { ...offer.price, balance: null } },
                };
            }
        } else {
            // Fallback for empty replies / legacy mocks: confirm using the same live visit.
            shop = await getMysteryShop();
            const sameVisit = shop.activeTime === before.activeTime && shop.npc?.id === npcId;
            const confirmedOnVisit = !shop.active || (sameVisit && (shop.npc?.bought === true || shop.npc.reward.count < offer.reward.count));
            if ((before.expireTime > 0 && getServerTimeSec() * 1000 >= before.expireTime) || !confirmedOnVisit) {
                throw businessError('MYSTERY_PURCHASE_NOT_CONFIRMED', '购买结果未知，本轮不会重复下单，请在游戏中核对');
            }
        }
        return {
            purchase: {
                npcId,
                reward: offer.reward,
                price: offer.price,
                originalPrice: offer.originalPrice,
                discountPercent: offer.discountPercent,
            },
            shop,
        };
    });
}

module.exports = {
    getGameShop,
    purchaseGameShop,
    refreshGameShop,
    getPropsShop,
    purchaseProps,
    getMallCatalog,
    purchaseMallProduct,
    getMysteryShop,
    purchaseMysteryOffer,
};
