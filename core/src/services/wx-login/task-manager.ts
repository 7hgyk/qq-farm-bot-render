import crypto from 'node:crypto';
import { WxLoginService } from './service';
import { createPcmgrQrSession, confirmPcmgrSession } from './pcmgr';
const { createModuleLogger } = require('../logger');
import type { ScanStatus, WxCredential, WxLoginSession } from './service';

export { };

/**
 * 扫码登录任务管理器。
 *
 * 同时被管理面板路由和「掉线自动重连」复用：
 * - 面板通过 /api/wx-login/tasks 创建二维码并轮询；
 * - 自动重连失败后创建二维码，把公开图片地址推送到 PushPlus，
 *   再在这里等待用户扫码并拿到新的 login_buffer / 凭据。
 */

export type LoginTaskStatus = ScanStatus | 'ready_for_code' | 'failed';

export type LoginChannel = 'appstore' | 'pcmgr';

export interface LoginTask {
    id: string;
    createdAt: number;
    status: LoginTaskStatus;
    session: WxLoginSession;
    /** 登录通道：应用宝（默认）或电脑管家。 */
    channel: LoginChannel;
    qr: Buffer;
    code?: string;
    pending?: Promise<void>;
    /** 正在进行的换票（confirm）调用，供面板与自动重连共享，避免同一 code 被兑换两次。 */
    confirming?: Promise<LoginTaskStatus>;
    /** 正在进行的扫码状态查询，避免并发 poll 重复领取同一个 wx_code。 */
    polling?: Promise<LoginTaskStatus>;
}

interface CodeCredential {
    credential: WxCredential;
    createdAt: number;
}

interface PublicQr {
    taskId: string;
    expiresAt: number;
}

export const TASK_TTL_MS = 5 * 60 * 1000;
const CODE_CREDENTIAL_TTL_MS = 10 * 60 * 1000;

const log = createModuleLogger('wx-login');

export class WxLoginTaskManager {
    readonly service = new WxLoginService();
    private readonly tasks = new Map<string, LoginTask>();
    private readonly publicQrTokens = new Map<string, PublicQr>();
    private readonly credentialsByCode = new Map<string, CodeCredential>();

    async createTask(channel: LoginChannel = 'appstore'): Promise<LoginTask> {
        const { session, qr } = channel === 'pcmgr'
            ? await createPcmgrQrSession()
            : await this.service.createQrSession();
        session.channel = channel;
        const task: LoginTask = {
            id: crypto.randomBytes(32).toString('hex'),
            createdAt: Date.now(),
            status: 'waiting',
            session,
            channel,
            qr,
        };
        this.tasks.set(task.id, task);
        return task;
    }

    getTask(taskId: string): LoginTask | null {
        const task = this.tasks.get(String(taskId || ''));
        if (!task) return null;
        if (Date.now() - task.createdAt > TASK_TTL_MS) {
            this.destroyTask(task.id);
            return null;
        }
        return task;
    }

    async poll(taskId: string): Promise<LoginTaskStatus> {
        const task = this.getTask(taskId);
        if (!task) throw new Error('Login task not found or expired');
        if (task.status === 'authorized' || task.status === 'ready_for_code') return task.status;
        // 面板轮询和自动重连等待会同时查状态：并发时共用一次请求，
        // 否则两边都可能领到同一个 wx_code，后面换票必有一次 403。
        if (task.polling) return task.polling;
        task.polling = this.service.poll(task.session)
            .then(status => { task.status = status; return task.status; })
            .finally(() => { task.polling = undefined; });
        return task.polling;
    }

    async confirm(taskId: string): Promise<LoginTaskStatus> {
        const task = this.getTask(taskId);
        if (!task) throw new Error('Login task not found or expired');
        // 已经换过票就直接返回，重复兑换只会拿到 403（微信 oauth code 一次性）。
        if (task.status === 'ready_for_code') return task.status;
        if (task.status !== 'authorized') throw new Error('Waiting for scan authorization');
        if (task.confirming) return task.confirming;
        task.confirming = (async () => {
            if (task.channel === 'pcmgr') {
                try {
                    await confirmPcmgrSession(task.session);
                } catch (error: any) {
                    log.warn(`电脑管家扫码换票失败: ${String(error?.message || error)}`, { taskId: task.id });
                    throw error;
                }
            } else {
                try {
                    await this.service.confirm(task.session);
                } catch (error: any) {
                    const message = String(error?.message || error);
                    log.warn(`扫码换票失败: ${message}`, { taskId: task.id });
                    if (!/HTTP 403/.test(message)) throw error;
                    // 403 常见于 code 已被消耗：清掉旧 code 重新领一次扫码结果，
                    // 拿到新 code 就再换一次票，避免整张二维码直接作废。
                    task.session.oauthCode = '';
                    const again = await this.service.poll(task.session);
                    task.status = again;
                    log.info(`403 后重新领取扫码结果: ${again}`, { taskId: task.id });
                    if (again !== 'authorized') throw error;
                    await this.service.confirm(task.session);
                }
            }
            task.status = 'ready_for_code';
            return task.status;
        })().finally(() => { task.confirming = undefined; });
        return task.confirming;
    }

    /**
     * 用扫码会话换取游戏 Code，并把凭据按 Code 暂存，
     * 供 /api/accounts 建号时自动挂到账号上（浏览器无需接触 token）。
     */
    async issueCode(taskId: string, appId: string): Promise<{ code: string; openid: string; nickname: string }> {
        const task = this.getTask(taskId);
        if (!task) throw new Error('Login task not found or expired');
        if (task.status !== 'ready_for_code') throw new Error('Login code is not ready');
        const code = await this.service.issueCode(task.session, appId);
        task.code = code;
        const credential = this.service.credentialFromSession(task.session);
        if (credential) {
            this.credentialsByCode.set(code, { credential, createdAt: Date.now() });
            this.pruneCredentials();
        }
        return { code, openid: String(task.session.openid || ''), nickname: String(task.session.nickname || '') };
    }

    credentialForCode(code: string): WxCredential | null {
        const entry = this.credentialsByCode.get(String(code || ''));
        if (!entry) return null;
        if (Date.now() - entry.createdAt > CODE_CREDENTIAL_TTL_MS) {
            this.credentialsByCode.delete(String(code));
            return null;
        }
        return { ...entry.credential };
    }

    /** 为推送中的二维码注册公开访问 token（无需面板登录即可加载图片）。 */
    registerPublicQr(taskId: string, ttlMs = TASK_TTL_MS): string {
        const token = crypto.randomBytes(24).toString('hex');
        this.publicQrTokens.set(token, { taskId, expiresAt: Date.now() + ttlMs });
        return token;
    }

    resolvePublicQr(token: string): LoginTask | null {
        const entry = this.publicQrTokens.get(String(token || ''));
        if (!entry) return null;
        if (Date.now() > entry.expiresAt) {
            this.publicQrTokens.delete(String(token));
            return null;
        }
        return this.getTask(entry.taskId);
    }

    destroyTask(taskId: string): void {
        const task = this.tasks.get(String(taskId || ''));
        if (!task) return;
        try { this.service.destroy(task.session); } catch { /* ignore */ }
        task.code = undefined;
        this.tasks.delete(task.id);
        for (const [token, entry] of this.publicQrTokens) {
            if (entry.taskId === task.id) this.publicQrTokens.delete(token);
        }
    }

    credentialFromTask(task: LoginTask): WxCredential | null {
        return this.service.credentialFromSession(task.session);
    }

    private pruneCredentials(): void {
        const now = Date.now();
        for (const [code, entry] of this.credentialsByCode) {
            if (now - entry.createdAt > CODE_CREDENTIAL_TTL_MS) this.credentialsByCode.delete(code);
        }
    }
}

export const wxLoginTaskManager = new WxLoginTaskManager();
