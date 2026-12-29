# 餐厅玩法与协议（1.19.0.8）

2026-12-29 的微信第 102 版小游戏包（`1.19.0.8_20261228`，TSDK `v3.9.0.1798454949`）新增了餐厅场景与 `gamepb.restaurantpb` 服务。本文记录本工具已接入的页面、协议与自动化范围。

## 场景与入口

- 餐厅使用 `Gamepb.GlobalSceneId = 3`（`GLOBAL_SCENE_ID_RESTAURANT`）。
- `PlayerSceneLoginRequest.global_scene_id = 3` 后，`PlayerSceneLoginReply` 的 field 12 `restaurant_scene_ext_data` 返回 `RestaurantSceneExtData`，其中 field 2 是当前餐厅快照。
- 机器人 Web 端新增独立餐厅空间，可从顶部「去餐厅」或侧栏进入；页面操作和自动任务都通过 `inScene(3)` 临时切换餐厅场景，完成后恢复原场景。
- 餐厅未解锁时返回 `RESTAURANT_LOCKED`，是否解锁取登录回包中的 `unlocked_scene_ids`。

## 协议服务

`core/src/proto/restaurantpb.proto` 由客户端生成代码还原，覆盖 208 个消息。主要服务与用途：

| 服务 | 主要方法 | 用途 |
| --- | --- | --- |
| `RestaurantService` | `GetRestaurant` / `CreateRestaurant` / `RenameRestaurant` / `SetRestaurantCharacter` | 餐厅主快照与基础信息 |
| `RestaurantOrderService` | `ProcessOrders` | 顾客下单、上菜和结账 |
| `RestaurantRecipeService` | `GetAllRecipeProgress` / `SelectCuisine` / `TrialRecipe` / `RevealRecipe` / `ResearchRecipe` / `SpeedUpRecipeResearch` / `RestockDish` / `ReplaceDish` / `RecycleDish` | 菜谱、研发、菜系、上架和补货 |
| `RestaurantBuildService` | `GetLayoutSet` / `GetLayout` / `BuyLayout` / `SwitchLayout` / `SaveLayout` / `ExpandLayout` / `UpgradeFurniture` / `GetBuildInventory` | 装修、布局和家具升级 |
| `RestaurantStaffService` | `GetEmployOverview` / `GetStaffCandidates` / `HireStaff` / `ChangeStaffJob` / `DismissStaff` / `ClaimWage` / `ClaimEmploymentReward` / `ResignEmployment` | 店铺员工、兼职和工资奖励 |
| `RestaurantStudyService` | `GetStudyCandidates` / `DispatchStudy` / `GetStudyDispatches` / `PayStudyTuition` / `RecallStudy` / `GetHostLearners` | 去好友餐厅偷师及招待来学习的食客 |
| `RestaurantSocialService` | `MoochDish` / `CleanTrash` / `CleanSocialItems` | 蹭饭和清理垃圾 |
| `itempb.ItemService` | `Use` | 餐厅外卖、餐厅垃圾、鲜花等道具；`UseReply` field 810 是 `RestaurantItemUseResult` |
| `activitypb.ActivityService` | `List` / `Operate` | 开业大吉、爆单计划和餐厅相聚等限时活动 |

## 页面数据

- **概览**：餐厅等级/经验、菜系、装修评分、订单、菜品槽位、员工和偷师记录；支持手动上菜/结账、补货和活动一键领取。
- **菜谱**：菜品目录、菜系筛选、研发状态（可研发 / 已掌握 / 等级不足 / 研发中）、研发/加速、上架替换、槽位补货。
- **工作**：店铺员工、我的兼职、人才市场和好友候选；支持雇佣、换岗、辞退、领取工资和雇佣奖励。
- **装修**：布局方案列表、购买/切换布局、扩建、家具升级和家具图鉴。
- **好友**：好友餐厅列表、可偷师菜品、派遣/召回/支付学费、蹭饭、清垃圾和来本店学习的食客。
- **仓库 / 使用道具**：背包里符合 `ItemUseConfig` 餐厅场景的道具，可手动使用单个或一键全部使用。
- **活动**：开业大吉任务/累计档位、爆单计划成长基金档位、餐厅相聚邀请档位；支持一键领取全部。

## 自动化

账号自动化配置新增：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `restaurant_auto_orders` | 开启 | 自动发送待下单订单和到期结账订单 |
| `restaurant_auto_restock` | 开启 | 槽位库存低于 `restaurant_restock_threshold_percent`（默认 20%）时补货 |
| `restaurant_auto_research` | 开启 | 优先研发无等待中的可研发菜品，并检查美食金币余额 |
| `restaurant_auto_study` | 开启 | 无进行中的偷师时，从可偷师好友中派遣；完成档位尝试结算并召回 |
| `restaurant_auto_staff_claim` | 开启 | 领取已结算的兼职工资 |
| `restaurant_auto_hire` | 开启 | 自动雇佣空闲候选，优先好友，需消耗资源 |
| `restaurant_auto_use_takeout` | 开启 | 自动使用背包中的餐厅外卖奖励 |
| `restaurant_event_claim` | 开启 | 自动领取活动任务、累计档位、成长基金和餐厅相聚邀请奖励 |
| `restaurant_auto_tasks` | 开启 | 自动领取餐厅任务面板的成长任务和每日任务奖励 |
| `restaurant_auto_daily_gift` | 开启 | 自动领取餐厅商城（礼包商店）的每日免费礼包 |
| `restaurant_auto_build` | 开启 | 满足餐厅等级/装修等级且金币足够时自动扩建、升级家具、摆放/购买桌椅 |
| `restaurant_auto_skin` | 开启 | 自动为已摆放家具应用已解锁皮肤中装扮分最高的一款 |
| `restaurant_auto_share` | 开启 | 自动上报餐厅每日分享并领取每日分享礼包/商城分享专属礼包 |
| `restaurant_check_seconds` | 10 | 自动巡查间隔（5–300 秒），默认秒级轮询 |
| `restaurant_restock_threshold_percent` | 20 | 补货阈值（1–100%） |

任务、商城与分享：

- 餐厅任务面板使用 `TaskService.TaskInfo(global_scene_id=3)` 读取成长/每日任务，`ClaimTaskReward` 领取；页面路径 `/restaurant/tasks`。任务 `share_multiple > 1` 时自动传 `do_shared=true` 领取分享 1.5/2 倍奖励，手动领取同样生效。
- 餐厅每日礼包来自 `MallService.GetMallListBySlotType(slot_type=8, global_scene_id=3)` 的免费商品，使用 `MallService.Purchase` 领取每日福利；`ReportShare(share_id=204, doc_id=3001)` 上报餐厅每日分享，`ClaimShareReward(share_id=204)` 领取分享奖励，并领取 `share_only` 且 `share_status=2` 的分享专属礼包。
- 自动装修读取 `RSTRestaurantExpansion` 与 `RSTRestaurantFurnitureLevelNeed`，在条件、1034 美食金币足够时尝试扩建或升级家具；仓库里有未摆放桌椅时按布局方案桌位自动摆放并保存布局。
- 概览资产卡片从背包读取 1034 美食金币、1036 厨神券、1035 时钟、1004 钻石，样式与农场/牧场资产卡片一致，并带对应货币图标。

活动领取操作：

- 任务型活动：`Operate cmd=82`，selector `task_claim`；累计档位 `cmd=83`，selector `task_tier_claim`。
- 成长基金/爆单计划：`cmd=76`，selector `growth_fund_claim`。
- 餐厅相聚/邀请礼：`cmd=110`，selector `invite_gift_claim_all`。

自动任务通过 Worker 的统一调度器与农场、牧场互斥执行；餐厅巡查会在场景内短暂停留轮询订单，再恢复原场景。餐厅概览底部有餐厅日志面板（默认筛选 `restaurant` 模块），可通过日志筛选查看任务、商城、装修和巡查记录。所有购买、雇佣、研究和道具消耗都受上述开关控制。
