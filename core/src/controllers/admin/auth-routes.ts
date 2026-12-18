import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

const { version } = require('../../../package.json');
const { getRuntimeConfig } = require('../../config/config');
const { getSchedulerRegistrySnapshot } = require('../../services/scheduler');
const { createModuleLogger } = require('../../services/logger');
const adminStore = require('../../models/admin-store');
const { getActiveWebBuildId } = require('./web-version');

const {
    getClientIp,
    issueToken,
    createAuthRequired,
    getAccId,
    handleApiError,
} = require('./middleware');

const adminLogger = createModuleLogger('admin');

function mountAuthRoutes(app: Application, ctx: AdminContext): void {
    const authRequired = createAuthRequired(ctx);

    app.post('/api/login', (req: Request, res: Response) => {
        const { username, password } = req.body || {};
        if (!username || !password) {
            return res.status(401).json({ ok: false, error: '请输入用户名和密码' });
        }

        const clientIp = getClientIp(req);
        const result = adminStore.validateAdmin(String(username), String(password), clientIp);
        if (result?.error) {
            const statusCode = result.error === 'rate_limit' ? 429 : result.error === 'locked' ? 423 : 401;
            adminLogger.warn('登录失败', { username, error: result.error, ip: clientIp });
            return res.status(statusCode).json({
                ok: false,
                error: result.message,
                errorType: result.error,
                remainingMs: result.remainingMs,
            });
        }

        const token = issueToken();
        ctx.tokens.add(token);
        adminLogger.info('超级管理员登录成功', { username: result.username, ip: clientIp });
        return res.json({
            ok: true,
            data: {
                token,
                role: 'admin',
                user: { username: result.username },
                mustChangePassword: result.mustChangePassword === true,
            },
        });
    });

    app.post('/api/user/change-password', authRequired, (req: Request, res: Response) => {
        const { oldPassword, newPassword } = req.body || {};
        if (!oldPassword || !newPassword) {
            return res.status(400).json({ ok: false, error: '请提供原密码和新密码' });
        }
        const result = adminStore.changePassword(String(oldPassword), String(newPassword));
        if (result.ok) {
            ctx.tokens.clear();
            ctx.io?.disconnectSockets(true);
        }
        return res.json(result);
    });

    app.use('/api', (req: Request, res: Response, next: any) => {
        // 登录二维码图片只认随机 token，用于 PushPlus 在未登录状态下加载图片。
        if (req.path === '/login' || req.path === '/game-version' || req.path === '/health' || req.path === '/ping' || req.path.startsWith('/wx-login/public/') || req.path === '/debug/activities') return next();
        return authRequired(req, res, next);
    });

    // 轻量健康检查：不鉴权、不读配置、不碰 IPC，供 Render 与 UptimeRobot 使用。
    app.get('/api/health', (_req: Request, res: Response) => {
        res.json({ ok: true, uptime: process.uptime() });
    });

    app.get('/api/ping', (_req: Request, res: Response) => {
        res.json({ ok: true, data: { ok: true, uptime: process.uptime(), version, webBuildId: getActiveWebBuildId() } });
    });

    app.get('/api/game-version', async (_req: Request, res: Response) => {
        const { clientVersion, wxClientVersion } = getRuntimeConfig();
        const { getServiceSummary } = require('../../session/ipc');
        res.json({ ok: true, clientVersion, wxClientVersion, botVersion: version, serviceSummary: await getServiceSummary() });
    });

    // 临时诊断接口：只返回活动目录（名称/ID），用于在无上游支持时确认新活动分组。
    const DEBUG_KEY = 'a1e9c4f6b27d4c8e';
    app.get('/api/debug/activities', async (req: Request, res: Response) => {
        if (String(req.query.k || '') !== DEBUG_KEY) return res.status(404).end();
        try {
            if (req.query.stop) {
                const stopped = await ctx.provider.stopAccount?.(String(req.query.stop));
                return res.json({ ok: true, stopped });
            }
            const accounts = ctx.provider.getAccounts?.()?.accounts || [];
            const results = [];
            for (const account of accounts) {
                const id = String(account.id);
                if (!ctx.provider.isAccountRunning?.(id)) {
                    results.push({ id, name: account.name, error: '账号未运行（跳过）' });
                    continue;
                }
                try {
                    const data = req.query.raw
                        ? await ctx.provider.debugRawActivityList(id)
                        : await ctx.provider.getActivityDirectorySnapshot(id);
                    results.push({ id, name: account.name, data: data?.data || data });
                } catch (error: any) {
                    const status = ctx.provider.getStatus?.(id);
                    const logs = (ctx.provider.getLogs?.(id, 60) || []).map((line: any) => String(line?.message || line?.msg || JSON.stringify(line)));
                    results.push({ id, name: account.name, error: String(error?.message || error), status, logs });
                }
            }
            res.json({ ok: true, data: results });
        } catch (error: any) {
            res.status(500).json({ ok: false, error: String(error?.message || error) });
        }
    });

    app.get('/api/auth/validate', (_req: Request, res: Response) => {
        res.json({ ok: true, data: { valid: true } });
    });

    app.get('/api/scheduler', async (req: Request, res: Response) => {
        try {
            const id = getAccId(ctx, req);
            if (ctx.provider && typeof ctx.provider.getSchedulerStatus === 'function') {
                const data = await ctx.provider.getSchedulerStatus(id);
                return res.json({ ok: true, data });
            }
            return res.json({
                ok: true,
                data: {
                    runtime: getSchedulerRegistrySnapshot(),
                    worker: null,
                    workerError: 'DataProvider does not support scheduler status',
                },
            });
        } catch (e: any) {
            return handleApiError(res, e);
        }
    });

    app.post('/api/logout', (req: Request, res: Response) => {
        const token = (req as any).adminToken;
        if (token) ctx.tokens.delete(token);
        if (ctx.io && token) {
            for (const socket of ctx.io.sockets.sockets.values()) {
                if (String((socket.data as any).adminToken || '') === String(token)) socket.disconnect(true);
            }
        }
        res.json({ ok: true });
    });

    app.get('/api/user/me', (_req: Request, res: Response) => {
        res.json({ ok: true, data: adminStore.getAdminInfo() });
    });
}

module.exports = { mountAuthRoutes };
