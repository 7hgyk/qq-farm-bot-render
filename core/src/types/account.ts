export {};
/**
 * 应用宝（微信扫码）签发的登录凭据。
 *
 * 扫码成功后网关会同时下发 openid / access_token / refresh_token，
 * 其中 access_token 约 2 小时有效，refresh_token 用于续期（扫码授权窗口约 30 天）。
 * 这三者加上 login_buffer 可以重新换取游戏登录 Code，无需再次扫码。
 */
export interface PcmgrCredential {
  /** 电脑管家登录账号 ID（十进制字符串）。 */
  accountId: string;
  /** 电脑管家登录 key，20042 轮换。 */
  loginKey: string;
  /** 扫码会话独立的 clientGuid（32 位小写十六进制）。 */
  clientGuid: string;
  openid: string;
  unionId?: string;
  nickname?: string;
  avatar?: string;
  renewedAt: number;
  renewIntervalSec: number;
}

export interface WxCredential {
  openid: string;
  accessToken: string;
  refreshToken: string;
  /** access_token 过期时间（毫秒时间戳），0 表示未知。 */
  expiresAt: number;
  loginType: string;
  /** 最近一次取得的应用宝 login_buffer，可在有效期内直接换 Code。 */
  loginBuffer?: string;
  loginBufferAt?: number;
  /** 凭据来源通道：应用宝（默认）或电脑管家。 */
  channel?: 'appstore' | 'pcmgr';
  /** 电脑管家凭据。 */
  pcmgr?: PcmgrCredential;
  /** 应用宝设备身份：账号独立 guid 与 PC 型 qimei36（新网关回调/登记用）。 */
  deviceGuid?: string;
  deviceQimei36?: string;
}

export interface Account {
  id: string;
  name: string;
  code: string;
  platform: string;
  uin: string;
  qq: string;
  avatar: string;
  nick?: string;
  /** 应用宝扫码凭据，用于掉线后免扫码自动重连。 */
  wxCredential?: WxCredential;
  createdAt: number;
  updatedAt: number;
}

export interface AccountsData {
  accounts: Account[];
  nextId: number;
}
