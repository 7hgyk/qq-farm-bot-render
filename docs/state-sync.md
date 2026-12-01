# 状态快照同步（state-sync）

Render 免费实例的磁盘是临时的：换容器、重新部署、平台重启都会清空 `core/data/`，
账号和 `wxCredential` 一起丢，只能重新扫码。这个模块把 `data/` 加密后推到私有仓库，
新容器启动时先拉回来再初始化 store，账号就能自己换 code 上线。

## 数据流

```
扫码 → 面板写入 data/accounts.json
     → 数据变化 20 秒后合并上传（10 分钟兜底，另每小时强制上传一次）
     → 私有仓库 state 分支 snapshot.enc（AES-256-GCM 密文）

新容器启动 → 拉 snapshot.enc → 解密写回 data/ → 初始化 store
          → 自动启动账号 → refresh_token 换新 code → 上线
```

远端仓库为空时按全新实例启动，行为与改动前一致。

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `STATE_SYNC_REPO` | 是 | `owner/name`，例如 `7hgyk/qq-farm-bot-state` |
| `STATE_SYNC_TOKEN` | 是 | fine-grained PAT，只给该仓库 `Contents: Read and write` |
| `STATE_SYNC_KEY` | 是 | 快照加密口令，任意长随机串；**改了旧快照就解不开** |
| `STATE_SYNC_BRANCH` | 否 | 默认 `state` |
| `STATE_SYNC_DISABLED` | 否 | 置 `1` 临时关闭同步 |
| `STATE_SYNC_INTERVAL_MIN` | 否 | 强制上传间隔（分钟），默认 60，最小 5 |

三个必填项缺任意一个，模块整体不启用，日志只有一行「状态同步未启用」。

## 仓库形态

- 单次快照约 4 KB（加密后整包，账号越多越大一点），每小时一次约 3 MB/月，对 Render 出网流量无感。
- 每次上传都是 `blob → tree → commit(parents:[]) → ref(force)`，
  分支上永远只有 1 个提交，仓库不会越滚越大。
- 空仓库无法直接走 git data API（会 409），首次会先用 contents API 写一个引导提交。
- 快照内容：`accounts.json`、`store.json`、`admin.json`、`account-configs/*`、
  `known_friend_gids/*`；跳过 `logs/` 和 `runtime/`（单文件上限 4 MB，整包 8 MB）。
- 写入 `logs/`、`runtime/` 不会触发同步；还没扫过号（0 个账号）时不上传，
  免得空数据把已有备份盖掉；把账号删到 0 个属于正常操作，仍然会上传。
- 仓库里只有密文。格式：`QFBS1` + iv(12) + tag(16) + AES-GCM(gzip(JSON))。

## 何时不会恢复

| 情况 | 行为 |
| --- | --- |
| 本地 `accounts.json` 存在且不比远端旧 | 保留本地，不覆盖 |
| 远端无快照 | 全新实例启动 |
| 拉取/解密失败 | 记录错误，按全新实例启动（不阻塞启动） |
| `refresh_token` 已过期 | 恢复出账号但换不到 code，推送二维码让你重扫 |

## 凭据保鲜

`refresh_token` 有约 30 天窗口。模块每 6 天对每个带 `refreshToken` 的账号调一次
`refreshCredential`，把 `access_token` 续上；如果服务端返回了新的 `refresh_token`，
日志会写「已轮换」，窗口继续往后滚。

## 排障

启动日志里看这几行：

```
[state-sync] 状态同步已启用: 7hgyk/qq-farm-bot-state@state
[state-sync] 已从快照恢复 2 个文件、1 个账号: momo
[state-sync] 已上传快照（1 个账号，原因 change）
```

常见失败：

- `上传快照失败: HTTP 401` → PAT 过期或被撤销，换一个写进 Render 环境变量；
- `上传快照失败: HTTP 404` → 仓库名写错，或 PAT 没有被授权到该仓库；
- `恢复快照失败: Unsupported state or unable to authenticate data` → `STATE_SYNC_KEY` 与快照不匹配；
- 一直不出现「已上传快照」 → 检查是否有数据变化（全新的空目录只有日志，不会上传）。

## 关闭

设置 `STATE_SYNC_DISABLED=1` 后重启即可；已有快照保留在仓库里，不删除。
