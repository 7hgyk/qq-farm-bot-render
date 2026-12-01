import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

const { createAuthRequired, handleApiError } = require('./middleware');

function sendGiftCodeError(res: Response, err: any): void {
    if (Number.isInteger(err?.statusCode)) {
        res.status(err.statusCode).json({
            ok: false,
            error: err?.message || '口令码兑换失败',
            code: err?.code,
        });
        return;
    }
    handleApiError(res, err);
}

function mountGiftCodeRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    app.post('/api/system/gift-code/redeem', authRequired, async (req: Request, res: Response) => {
        try {
            if (typeof ctx.provider?.redeemGiftCodeBatch !== 'function') {
                res.status(503).json({ ok: false, error: '当前运行环境不支持口令码兑换' });
                return;
            }
            const rawAccountIds = req.body?.accountIds;
            if (rawAccountIds !== undefined && rawAccountIds !== null && !Array.isArray(rawAccountIds)) {
                res.status(400).json({ ok: false, error: '账号列表格式无效', code: 'INVALID_ACCOUNT_IDS' });
                return;
            }
            const data = await ctx.provider.redeemGiftCodeBatch({
                code: req.body?.code,
                accountIds: Array.isArray(rawAccountIds) ? rawAccountIds : undefined,
            });
            res.json({ ok: true, data });
        } catch (err: any) {
            sendGiftCodeError(res, err);
        }
    });
}

module.exports = { mountGiftCodeRoutes };
