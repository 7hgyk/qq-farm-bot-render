import type { NotificationTypes } from '../config/notification-types';
import type { RanchAutomationConfig } from '../config/ranch-automation';
export {};
export type PlantingStrategy =
  | 'preferred'
  | 'level'
  | 'max_exp'
  | 'max_fert_exp'
  | 'max_profit'
  | 'max_fert_profit'
  | 'bag_priority';

export type BagSeedFallbackStrategy = Exclude<PlantingStrategy, 'bag_priority'>;

export type FertilizerMode = 'both' | 'normal' | 'organic' | 'smart' | 'none' | 'normal_ripen' | 'organic_ripen';

export type FertilizerLandType = 'blue-crystal' | 'purple-gold' | 'gold' | 'black' | 'red' | 'normal';

export interface AutomationConfig extends RanchAutomationConfig {
  farm: boolean;
  farm_harvest_tiangong: boolean;
  farm_push: boolean;
  land_upgrade: boolean;
  friend: boolean;
  friend_auto_accept: boolean;
  friend_help_exp_limit: boolean;
  friend_steal: boolean;
  friend_help: boolean;
  friend_bad: boolean;
  friend_help_protect_dog_ignore_exp_limit: boolean;
  task: boolean;
  fertilizer_gift: boolean;
  fertilizer_buy_organic: boolean;
  fertilizer_buy_normal: boolean;
  mystery_shop_auto_buy: boolean;
  mystery_shop_allow_gold: boolean;
  mystery_shop_allow_coupon: boolean;
  mystery_shop_allow_gold_bean: boolean;
  mystery_shop_allow_diamond: boolean;
  mystery_shop_arrival_notify: boolean;
  mystery_shop_purchase_notify: boolean;
  sell: boolean;
  fertilizer: FertilizerMode;
  fertilizer_multi_season: boolean;
  fertilizer_land_types: FertilizerLandType[];
  fertilizer_smart_seconds: number;
  skip_own_weed_bug: boolean;
  show_manual_fertilizer: boolean;
  travel_auto_enabled: boolean;
  travel_auto_claim_letter: boolean;
  travel_auto_claim_settle: boolean;
  travel_auto_claim_pass: boolean;
  travel_auto_claim_initial: boolean;
  travel_auto_claim_card: boolean;
  travel_auto_claim_book_progress: boolean;
  travel_auto_activate_collection: boolean;
  travel_auto_invite: boolean;
  travel_auto_accept_invite: boolean;
  travel_auto_invite_uids: string[];
  travel_auto_accept_uids: string[];
  travel_auto_start_trip: boolean;
  travel_auto_buy_food: boolean;
  travel_auto_buy_allow_gold: boolean;
  travel_auto_buy_allow_coupon: boolean;
  travel_auto_buy_allow_diamond: boolean;
  travel_auto_guard_swap: boolean;
  travel_auto_dog_strategy: 'smart' | 'random' | 'fastest';
  restaurant_auto_orders: boolean;
  restaurant_auto_restock: boolean;
  restaurant_auto_research: boolean;
  restaurant_auto_study: boolean;
  restaurant_auto_staff_claim: boolean;
  restaurant_auto_hire: boolean;
  restaurant_auto_use_takeout: boolean;
  restaurant_event_claim: boolean;
  restaurant_auto_tasks: boolean;
  restaurant_auto_daily_gift: boolean;
  restaurant_auto_build: boolean;
  restaurant_auto_skin: boolean;
  restaurant_auto_share: boolean;
  restaurant_check_minutes: number;
  restaurant_check_seconds: number;
  restaurant_restock_threshold_percent: number;
}

export interface IntervalConfig {
  farm: number;
  farmMin: number;
  farmMax: number;
  friendMin: number;
  friendMax: number;
  helpMin: number;
  helpMax: number;
  stealMin: number;
  stealMax: number;
  [key: string]: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  continueFarm: boolean;
}

export interface AccountConfig {
  automation: AutomationConfig;
  plantingStrategy: PlantingStrategy;
  preferredSeedId: number;
  intervals: IntervalConfig;
  friendQuietHours: QuietHoursConfig;
  knownFriendGids: number[];
  knownFriendGidSyncCooldownSec: number;
  friendsListCacheTtlSec: number;
  friendBlacklist: number[];
  ranchFriendBlacklist: number[];
  plantBlacklist: number[];
  stealDelaySeconds: number;
  plantOrderRandom: boolean;
  plantDelaySeconds: number;
  fertilizerBuyOrganicCount: number;
  fertilizerBuyOrganicThresholdHours: number;
  fertilizerBuyNormalCount: number;
  fertilizerBuyNormalThresholdHours: number;
  fertilizerBuyCheckIntervalMinutes: number;
  /** 每天检查邮箱奖励的时间（0-23 点，默认 10 点）；到点后每天只触发一次。 */
  emailClaimHour: number;
  bagSeedPriority: number[];
  /** 是否为明确排在前面的多格背包种子保留尚未连成布局的空地。 */
  bagSeedMultiLandReservationEnabled: boolean;
  /** 背包种子只种在蓝晶土地上（默认开启，蓝晶土地才触发新藏品异变）。 */
  bagSeedBlueCrystalOnly: boolean;
  /** seedId -> 允许种植的土地类型。缺 key 视为不限制。 */
  bagSeedLandTypes: Record<string, FertilizerLandType[]>;
  bagSeedFallbackStrategy: BagSeedFallbackStrategy;
  autoAcceptFriendMinLevel: number;
  autoAcceptRequireOwnLevel: boolean;
  autoAcceptHarvestStealEnabled: boolean;
  autoAcceptHarvestStealHarvest: number;
  autoAcceptHarvestStealSteal: number;
}

export interface OfflineReminderChannel {
  channel: string;
  enabled: boolean;
  endpoint: string;
  token: string;
  secret: string;
}

export interface OfflineReminder {
  notificationTypes: NotificationTypes;
  channels: OfflineReminderChannel[];
  channel: string;
  endpoint: string;
  token: string;
  secret: string;
  title: string;
  msg: string;
  offlineDeleteSec: number;
}

export interface UIConfig {
  theme: 'light' | 'dark';
}

export interface LoginSettings {
  /** 应用宝扫码登录（默认，使用微信扫码实现）。 */
  yybQrLogin: boolean;
  /** 微信扫码登录（与应用宝共用同一渠道）。 */
  wechatQrLogin: boolean;
}

export interface AutoReloginSettings {
  /** 掉线后是否尝试免扫码自动重连。 */
  enabled: boolean;
  /** 每次重连的等待秒数，默认 [3, 60, 180]。 */
  intervalsSec: number[];
}

export interface DeviceInfo {
  os: string;
  clientVersion: string;
  sysSoftware: string;
  network: string;
  memory: string;
  deviceId: string;
  userAgent: string;
}

export interface SystemConfig {
  serverUrl: string;
  clientVersion: string;
  clientVersionUpdatedAt?: number;
  wxClientVersion: string;
  wxClientVersionUpdatedAt?: number;
  platform: string;
  os: string;
  timeZone: string;
  deviceInfo: DeviceInfo;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromName: string;
}

export interface GlobalConfig {
  accountConfigs: Record<string, AccountConfig>;
  defaultAccountConfig: AccountConfig;
  ui: UIConfig;
  loginSettings: LoginSettings;
  autoRelogin: AutoReloginSettings;
  offlineReminder: OfflineReminder;
  smtp: SmtpConfig;
  systemConfig: SystemConfig | null;
}
