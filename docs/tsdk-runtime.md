# TSDK Node.js 运行约定（仅微信端）

机器人自 2026-12-24 起只支持微信端，已移除 QQ 平台、QQ TSDK `tsdk.wasm`、QQ 会员和 QQ 好友链路。

## 当前构建

- 来源：微信第 98 版小游戏包（客户端 `1.18.3.27_20261223`，2026-12-24 提取）。
- 文件：`core/src/utils/tsdk-wx.wasm`。
- 版本：`v3.9.0.1798014665`。
- 大小：161,013 bytes。
- SHA-256：`abcf078d50669831aaf327ec3aa8a581a5e2a053c813747fc5cc1a7a612afc1c`。
- 小程序 App ID：`wx5306c5978fdb76e4`。
- TSDK gameId：`3167`，appKey：`0`。

运行时只加载 `tsdk-wx.wasm`，并按 `TSDK_BUILDS.wx` 校验版本和哈希。实际加载路径与哈希记录在 diagnostics 的 `wasmPath`、`wasmSha256`。

## 微信宿主参数

`core/src/utils/tsdk-runtime.ts` 按微信小游戏提供以下宿主输入：

- 账号隔离目录：`core/data/tsdk/<accountId>/`；
- 设备文本：由系统设置中的设备信息生成 `model;platform;system;Node.js;`，平台名转小写；
- debug 状态：`2`（对应 `enableDebug=false`）；
- App ID：`wx5306c5978fdb76e4`；
- 文件、时钟、随机数、断言和网络上报等 WASM 导入。

微信官方 `imports.a.o` 同时负责环境探测并写回结果。Node.js 宿主没有实现该能力，运行时会记录一次能力缺口警告，不把它伪装成通过。

## 初始化流程

实例化后按以下顺序初始化：

1. 使用 `__mergewasm_shared____wasm_decrypt_strings` 和固定密钥准备 mergewasm 元数据段；
2. 调用 `decrypt_all_data()` 恢复其余数据段；
3. 调用官方启动导出 `x()`；
4. 调用 `G(3167, appKey)` 完成运行时初始化。

`MERGED_DATA_KEY=1871261153`，mergewasm 元数据为 `67371008/404`，`RUNTIME_TABLE` 保持固定。不能在元数据准备前直接调用 `decrypt_all_data()`，否则函数表尚未恢复。

## 关键 ABI

| 能力 | WASM 导出 |
| --- | --- |
| memory | `w` |
| create buffer | `A` |
| destroy buffer | `B` |
| init runtime | `G` |
| encrypted init info | `H` |
| heartbeat tick | `M` |
| data to server | `N` |
| data from server | `O` |
| process received data | `P` |
| encrypt in place | `ba` |
| decrypt in place | `ca` |
| speed detection | `fa` |

## 网关 Token

登录和普通业务请求使用随机 Token：64～127 个字母数字字符加一个 `=`，总长 65～128。账号绑定后读取一次 `H()` 的一次性初始化凭据，以原子方式优先用于下一条完成编码的请求，随后恢复随机 Token。该凭据不按固定 RPC 名称注入，也不复用。

## ACE 生命周期

登录成功后启动 `core/src/services/ace.ts`：

- 每 5 秒读取 `N()`；
- `N()` 非空时发送 `gamepb.acepb.AceService.AntiData`；
- 服务端 `AntiDataReply.result` 非空时传入 `O()`；
- 每 5 秒调用 `P()`，每 25 秒调用 `M()`，每 30 秒执行速度检测，每 150 秒发送 TSDK 状态；
- 同一账号只允许一个 AntiData 请求在途；断线、重连和停止账号时销毁当前 WASM 实例。

## 已知能力边界

- Node.js 无法提供真实小游戏的触摸、陀螺仪和函数完整性上下文；正式 ACEVM 入口未执行任务，返回 `0` 表示失败，并记录调用次数、时间及有界任务哈希。
- 微信环境探测接口未实现，相关诊断会保留缺口状态；这不代表微信初始化凭据已与官方宿主逐字节一致。
- 当前构建已通过 WASM 哈希、初始化、加解密往返、路径隔离和回归测试；官方凭据对齐的历史结论只适用于对应历史版本，不能直接当作当前版本的线上验证。
- 协议与加密链路验证不能替代长期在线稳定性验证。

## 测试与诊断

- `core/tests/tsdk-runtime.test.js` 验证微信宿主配置、虚拟路径隔离、WASM 哈希、加载与加解密、ACEVM 诊断边界和 `pkg` 资源布局。
- 运行诊断中的 `tsdk` 段包含版本、就绪状态、`wasmPath`、`wasmSha256`、ACEVM 调用次数、最近调用时间和有界任务哈希。
- 历史 QQ 抓包与 QQ 构建的验证记录不再作为当前运行时的支持范围。
