import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

/** 宠物旅行（川蜀纪行活动 2026122501 的玩法）。 */
export function mountTravelActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/travel', 'getTravelActivity');
    mountGet('/api/activity-center/travel/trip', 'getTravelTrip');
    app.post('/api/activity-center/travel/place', withAccount((accountId: string, req: Request) => (
        ctx.provider.placeTravelItem(accountId, {
            foodId: req.body?.foodId,
            foodCount: req.body?.foodCount,
            toyId: req.body?.toyId,
            toyCount: req.body?.toyCount,
            dogId: req.body?.dogId,
            companionUid: req.body?.companionUid,
            inviteCode: req.body?.inviteCode,
        })
    )));
    app.post('/api/activity-center/travel/initial/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelInitialItem(accountId)
    )));
    app.post('/api/activity-center/travel/letter/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelLetter(accountId)
    )));
    app.post('/api/activity-center/travel/settle/claim', withAccount((accountId: string) => (
        ctx.provider.claimTravelSettle(accountId)
    )));
    app.post('/api/activity-center/travel/food/buy', withAccount((accountId: string, req: Request) => (
        ctx.provider.buyTravelFood(accountId, req.body?.goodsId, req.body?.count)
    )));
    app.post('/api/activity-center/travel/dog/withdraw', withAccount((accountId: string) => (
        ctx.provider.withdrawTravelDog(accountId)
    )));
    app.post('/api/activity-center/travel/dog/deploy', withAccount((accountId: string, req: Request) => (
        ctx.provider.deployTravelDog(accountId, req.body?.dogId)
    )));
}
