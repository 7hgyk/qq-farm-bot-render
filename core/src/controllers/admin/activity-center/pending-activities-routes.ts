import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

/** 2026-12 新活动：川蜀纪行（通行证成长基金）与邀友兑好礼。 */
export function mountPendingActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/travel-pass', 'getTravelPassActivity');
    app.post('/api/activity-center/travel-pass/unlock', withAccount((accountId: string) => ctx.provider.unlockTravelPass(accountId)));
    app.post('/api/activity-center/travel-pass/claim', withAccount((accountId: string) => ctx.provider.claimTravelPassTier(accountId)));
    mountGet('/api/activity-center/friend-recall', 'getFriendRecallActivity');
    app.post('/api/activity-center/friend-recall/exchange', withAccount((accountId: string, req: Request) => (
        ctx.provider.exchangeFriendRecallGoods(accountId, req.body?.goodsId, req.body?.count ?? 1)
    )));
    app.post('/api/activity-center/friend-recall/physical-exchange', withAccount((accountId: string, req: Request) => (
        ctx.provider.exchangeFriendRecallPhysical(accountId, req.body?.goodsId, 1)
    )));
}
