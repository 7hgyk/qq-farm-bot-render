> 声明：本仓库是纯 AI 生成/整理的代码仓库，内容来自多位原作者项目的二次开发与整合，并附加了个人需求补丁；仅作个人使用，版权归原作者所有。

<div align="center">

# 微信农场机器人

</div>

## 部署到 Render

已内置 Render 部署支持：设置环境变量 `ADMIN_USERNAME`、`ADMIN_PASSWORD`、`PUSHPLUS_TOKEN` 后，管理面板登录与 PushPlus 推送直接读取这些变量，无需再改本地配置文件。

- Blueprint：连接仓库后按根目录 `render.yaml` 创建服务
- 手动：Docker 运行时，Dockerfile 选 `core/Dockerfile`，构建上下文为仓库根目录
- 详细说明见 [docs/render-deploy.md](docs/render-deploy.md)
- Render 选择 Node 语言时：Build Command 用 `sh scripts/render-build.sh`，Start Command 用 `sh scripts/start-render.sh`（自动处理 `NODE_OPTIONS` / `tsx/cjs` 报错）

## 登录与自动重连

- 仅支持微信端：应用宝 / 微信扫码登录（同一渠道，默认应用宝）。
- 掉线后按 3 秒 / 1 分钟 / 3 分钟自动重连；三次失败会用 PushPlus 推送新的登录二维码，扫码后自动恢复。
- 间隔可在「设置 → 登录与自动重连」调整，详见 [docs/yyb-auto-relogin.md](docs/yyb-auto-relogin.md)。

## 餐厅

- 第 100 版微信包新增餐厅，客户端版本同步为 `1.19.0.2_20261228`。
- 提供独立的餐厅空间入口，包含概览、菜谱、工作、装修、好友/偷师、仓库道具和活动页面；操作方式与牧场一致。
- 支持自动上菜/结账、补货、研发、偷师、员工工资、餐厅外卖、成长/每日任务、商城每日礼包，以及开业大吉、爆单计划、餐厅相聚等限时活动奖励；符合等级/装修等级条件时自动扩建和升级家具。
- 餐厅概览集成资产卡片（美食金币、厨神券、时钟、钻石）和与其他空间一致的日志面板，可按任务、商城、装修筛选查看自动化记录。
- 自动巡查支持秒级轮询；满足条件时自动摆放仓库桌椅、升级家具、扩建，并在餐厅场景内等待新订单出现后立即上菜/结账。
- 协议、字段和自动化策略见 [docs/restaurant.md](docs/restaurant.md)。

## 商城与商店

- 「商城」保留游戏商城、限时商店、商店和神秘商人。
- 「商店」按游戏当前界面提供 **种子、宠物、道具、稀有** 四个页签，商品、库存、价格、折扣和售罄状态均从游戏读取。
- 稀有商店显示今日刷新次数、钻石费用和下次刷新时间；支持手动钻石刷新和手动购买，不自动购买、不自动刷新。
- 机器人无法观看游戏广告，看广告刷新需要在游戏内操作。
- 协议和字段说明见 [docs/shop-protocols.md](docs/shop-protocols.md)。
