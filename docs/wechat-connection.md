# 微信连接与掉线诊断

## 当前状态（2026-12-25）

机器人只支持微信端，平台固定为 `wx`。QQ 平台、QQ 登录、QQ TSDK、QQ 会员/SVIP、QQ 好友 GID 同步和 QQ 本地资源缓存均已移除。

- 客户端版本：`1.18.3.29_20261223`（微信第 99 版小游戏包）。
- TSDK：`v3.9.0.1798110183`，`core/src/utils/tsdk-wx.wasm`，160,949 bytes，SHA-256 `1e4294c22c8944ac2adf245acfc73636caa36d4edf463b0f92def736989c4aa6`。
- 小程序 App ID：`wx5306c5978fdb76e4`。
- 登录版本读取 `CONFIG.wxClientVersion`；旧 `clientVersion` 字段仅作兼容保留，不参与微信连接版本选择。
- 系统设置中不再提供平台选择和 QQ 客户端版本输入；旧 QQ 账号会从账号列表过滤。

## 登录与连接流程

1. 使用应用宝 / 微信扫码或电脑管家备用通道取得一次性 Code；
2. WebSocket 握手使用 `platform=wx`、`ver=<wxClientVersion>`；
3. 登录请求为 `PlayerLogin`，登录渠道 `minigame_channel=other`；
4. 单独 Code 没有小游戏入口上下文时省略 `scene_id`；
5. 收到 `PlayerLoginReply` 后调用 `PlayerSceneLogin(global_scene_id=1)`；
6. 农场场景回包完整后才启动农场、好友、牧场和活动自动化；
7. 历史旧版本（小于 1.15）仍保留单阶段 `Login` 兼容路径。

连接创建时固定本次会话的微信版本，握手、登录和心跳复用该值；保存或重置设置不会重启在线账号，新参数在下次取得 Code 登录时生效。

## 设备与登录字段

微信登录从设备配置读取 `network`、`memory` 和 `device_id`，设备平台文本按微信格式转小写。没有启动上下文时不套用某个入口的 `scene_id`，也不硬编码设备内存或标识。

UA 中的 `NetType/VPN:...` 会在配置加载和保存时统一规范为 `NetType/WIFI`，避免把代理/VPN 状态带入请求。

## 诊断字段

断线和主动停止都会在清空队列、销毁 WASM 前记录 `connection_summary`：

- `platform`、`clientVersion`、`connectionAgeMs`、`onlineAgeMs`；
- `heartbeat.attempts/replies/failures`、`lastInboundAgeMs`、`lastHeartbeatAgeMs`、`heartbeatMissCount`；
- `pendingRequests`、`queuedRequests` 和请求积压；
- `ace` 的请求/回复/非空回复/失败次数、最近收发时间、`lastFailureStage`、`taskFailures`、`lastFailedTask`；
- `tsdk` 的版本、就绪状态、`wasmPath`、`wasmSha256`、ACEVM 调用次数、最近调用时间和有界任务哈希。

登录 Code、Token、OpenID 和原始回包不会写入诊断日志；任务哈希只用于识别相同输入，不代表任务已执行或服务端认可。

## 已知边界

- Node.js 宿主未实现微信环境探测接口；诊断会保留能力缺口，不修改 WASM 自检结果。
- 正式 ACEVM 入口在 Node.js 中未执行任务，返回 `0` 表示失败，不代表 AntiData 检查通过。
- WASM 哈希、初始化和加解密往返通过不等于长期在线稳定；当前版本仍需通过实际账号持续观察掉线和重连行为。
- 新活动协议（雪乡围炉祈愿、年度报告等）尚未接入机器人；资源已同步但玩法未适配。

## 历史记录

带日期的抓包与版本记录保存在对应专题文档中，属于历史验证；其中出现的 QQ 平台、QQ TSDK 和双端对比不再属于当前支持范围。
