import type { Account, AccountsData, WxCredential } from '../../types/account';
export {};

const { ensureDataDir } = require('../../config/runtime-paths');
const { readJsonFileStrict, writeJsonFileAtomic, storageError } = require('../../services/json-db');

const { ACCOUNTS_FILE } = require('./shared-state');
let accountsCache: AccountsData | null = null;

function cloneAccounts(data: AccountsData): AccountsData {
    return { accounts: data.accounts.map(account => ({ ...account })), nextId: data.nextId };
}

function loadAccounts(): AccountsData {
    accountsCache = null;
    try {
        ensureDataDir();
        const raw = readJsonFileStrict(ACCOUNTS_FILE, () => ({ accounts: [], nextId: 1 }));
        if (!raw || !Array.isArray(raw.accounts)) throw new Error('Invalid accounts data');
        const data = normalizeAccountsData(raw);
        if (raw.accounts.some((account: any) => !Number(account?.createdAt))) saveAccounts(data);
        accountsCache = data;
        return cloneAccounts(data);
    } catch (error: any) {
        throw storageError('读取', ACCOUNTS_FILE, error);
    }
}

function saveAccounts(data: AccountsData): void {
    let normalized: AccountsData;
    try {
        ensureDataDir();
        normalized = normalizeAccountsData(data);
        writeJsonFileAtomic(ACCOUNTS_FILE, normalized);
    }
    catch (error: any) { throw storageError('保存', ACCOUNTS_FILE, error); }
    accountsCache = normalized;
}

function getAccounts(): AccountsData {
    return accountsCache ? cloneAccounts(accountsCache) : loadAccounts();
}

function normalizeAccountsData(raw: unknown): AccountsData {
    const data: any = raw && typeof raw === 'object' ? raw : {};
    const accounts: Account[] = (Array.isArray(data.accounts) ? data.accounts : []).map(normalizeAccount);
    const maxId = accounts.reduce((m: number, a: any) => Math.max(m, Number.parseInt(a && a.id, 10) || 0), 0);
    let nextId = Number.parseInt(data.nextId, 10);
    if (!Number.isFinite(nextId) || nextId <= 0) nextId = maxId + 1;
    if (accounts.length === 0) nextId = 1;
    if (nextId <= maxId) nextId = maxId + 1;
    return { accounts, nextId };
}

function normalizePcmgrCredential(raw: any): any {
    if (!raw || typeof raw !== 'object') return undefined;
    const accountId = String(raw.accountId ?? '').trim();
    const loginKey = String(raw.loginKey || '');
    const clientGuid = String(raw.clientGuid || '').trim();
    if (!/^\d+$/.test(accountId) || BigInt(accountId) <= 0n) return undefined;
    if (!loginKey || loginKey.length > 1024) return undefined;
    if (!/^[0-9a-f]{32}$/.test(clientGuid)) return undefined;
    const renewedAt = Number(raw.renewedAt);
    const renewIntervalSec = Number(raw.renewIntervalSec);
    return {
        accountId,
        loginKey,
        clientGuid,
        openid: String(raw.openid || '').trim(),
        ...(raw.unionId ? { unionId: String(raw.unionId) } : {}),
        ...(raw.nickname ? { nickname: String(raw.nickname) } : {}),
        ...(raw.avatar ? { avatar: String(raw.avatar) } : {}),
        renewedAt: Number.isFinite(renewedAt) && renewedAt > 0 ? renewedAt : Date.now(),
        renewIntervalSec: Number.isFinite(renewIntervalSec) && renewIntervalSec >= 0 ? renewIntervalSec : 0,
    };
}

function normalizeWxCredential(raw: any): WxCredential | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const openid = String(raw.openid || '').trim();
    const accessToken = String(raw.accessToken || raw.access_token || '').trim();
    const pcmgr = normalizePcmgrCredential(raw.pcmgr);
    if (!openid || (!accessToken && !pcmgr)) return undefined;
    const refreshToken = String(raw.refreshToken || raw.refresh_token || '').trim();
    const expiresAt = Number(raw.expiresAt);
    const loginBuffer = String(raw.loginBuffer || '').trim();
    const loginBufferAt = Number(raw.loginBufferAt);
    const deviceGuid = /^[0-9a-f]{32}$/.test(String(raw.deviceGuid || '').trim()) ? String(raw.deviceGuid).trim() : undefined;
    const deviceQimei36 = /^[0-9a-f]{36}$/.test(String(raw.deviceQimei36 || '').trim()) ? String(raw.deviceQimei36).trim() : undefined;
    return {
        openid,
        accessToken,
        refreshToken,
        expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
        loginType: String(raw.loginType || 'WX'),
        ...(loginBuffer ? { loginBuffer } : {}),
        ...(Number.isFinite(loginBufferAt) && loginBufferAt > 0 ? { loginBufferAt } : {}),
        ...(deviceGuid ? { deviceGuid } : {}),
        ...(deviceQimei36 ? { deviceQimei36 } : {}),
        ...(pcmgr ? { channel: 'pcmgr' as const, pcmgr } : {}),
    };
}

function normalizeAccount(raw: any): Account {
    const source = raw && typeof raw === 'object' ? raw : {};
    const account: Account = {
        id: String(source.id || ''),
        name: String(source.name || ''),
        code: String(source.code || ''),
        platform: String(source.platform || 'wx'),
        uin: String(source.uin || ''),
        qq: String(source.qq || source.uin || ''),
        avatar: String(source.avatar || source.avatarUrl || ''),
        createdAt: Number(source.createdAt) || Date.now(),
        updatedAt: Number(source.updatedAt) || Date.now(),
    };
    const nick = String(source.nick || '').trim();
    if (nick) account.nick = nick;
    const wxCredential = normalizeWxCredential(source.wxCredential || source.wx_credential);
    if (wxCredential) account.wxCredential = wxCredential;
    return account;
}

function addOrUpdateAccount(acc: Partial<Account> & { avatarUrl?: string }): AccountsData {
    const { ensureAccountConfig } = require('./account-config');
    const data = getAccounts();
    let touchedAccountId = '';
    const source: any = acc || {};
    const cleanAccount: any = {};
    for (const key of ['id', 'name', 'code', 'platform', 'uin', 'qq', 'avatar', 'avatarUrl', 'nick', 'wxCredential']) {
        if (source[key] !== undefined) cleanAccount[key] = source[key];
    }
    acc = cleanAccount;
    if (acc.id) {
        const idx = data.accounts.findIndex(a => a.id === acc.id);
        if (idx >= 0) {
            data.accounts[idx] = { ...data.accounts[idx], ...acc, name: acc.name !== undefined ? acc.name : data.accounts[idx].name, updatedAt: Date.now() };
            touchedAccountId = String(data.accounts[idx].id || '');
        }
    } else {
        const id = data.nextId++;
        touchedAccountId = String(id);
        data.accounts.push({
            id: touchedAccountId,
            name: acc.name || `账号${id}`,
            code: acc.code || '',
            platform: acc.platform || 'wx',
            uin: acc.uin ? String(acc.uin) : '',
            qq: acc.qq ? String(acc.qq) : (acc.uin ? String(acc.uin) : ''),
            avatar: acc.avatar || acc.avatarUrl || '',
            ...(acc.wxCredential ? { wxCredential: normalizeWxCredential(acc.wxCredential) } : {}),
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
    }
    if (touchedAccountId) {
        ensureAccountConfig(touchedAccountId);
    }
    saveAccounts(data);
    return data;
}

function deleteAccount(id: unknown): AccountsData {
    const { removeAccountConfig } = require('./account-config');
    const data = getAccounts();
    data.accounts = data.accounts.filter(a => a.id !== String(id));
    if (data.accounts.length === 0) {
        data.nextId = 1;
    }
    saveAccounts(data);
    removeAccountConfig(id);
    return data;
}

module.exports = {
    loadAccounts,
    saveAccounts,
    getAccounts,
    normalizeAccountsData,
    addOrUpdateAccount,
    deleteAccount,
};
