export {};

const { sendMsgAsync } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { toNum, log } = require('../../utils/utils');

async function getMallList(slotType: number = 8): Promise<any> {
    const body = types.GetMallListBySlotTypeRequest.encode(types.GetMallListBySlotTypeRequest.create({
        slot_type: slotType, is_manual_open: false, global_scene_id: 3,
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.mallpb.MallService', 'GetMallListBySlotType', body);
    return types.GetMallListBySlotTypeResponse.decode(replyBody);
}

async function purchaseGoods(goodsId: number, count: number = 1): Promise<any> {
    const body = types.PurchaseRequest.encode(types.PurchaseRequest.create({ goods_id: goodsId, count })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.mallpb.MallService', 'Purchase', body);
    const reply = types.PurchaseResponse.decode(replyBody);
    if (reply.success !== true) throw new Error('商城未确认购买成功');
    return reply;
}

async function claimDailyGift(): Promise<number> {
    try {
        const reply = await getMallList(8);
        const goods = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
        const free = goods.filter((g: any) => {
            if (!g || !toNum(g.goods_id)) return false;
            if (g.is_free !== true && toNum(g.price?.count) !== 0) return false;
            if (g.ad_only || g.share?.share_only || /分享/.test(String(g.name || ''))) return false;
            if (g.is_available === false) return false;
            const limit = g.purchase_limit;
            if (limit && toNum(limit.limit_count) > 0 && toNum(limit.bought_count) >= toNum(limit.limit_count)) return false;
            return true;
        });
        let bought = 0;
        for (const g of free) {
            try {
                await purchaseGoods(toNum(g.goods_id), 1);
                bought++;
            } catch (error: any) {
                log('餐厅', `每日礼包领取失败：${g.name || g.goods_id} ${error?.message || error}`, {
                    module: 'restaurant', event: 'restaurant_daily_gift', result: 'error', goodsId: toNum(g.goods_id),
                });
            }
        }
        if (bought > 0) {
            log('餐厅', `领取餐厅商城每日礼包 x${bought}`, {
                module: 'restaurant', event: 'restaurant_daily_gift', result: 'ok', count: bought,
            });
        }
        return bought;
    } catch (error: any) {
        log('餐厅', `读取餐厅商城失败：${error?.message || error}`, {
            module: 'restaurant', event: 'restaurant_daily_gift', result: 'error',
        });
        return 0;
    }
}

module.exports = { getMallList, purchaseGoods, claimDailyGift };
