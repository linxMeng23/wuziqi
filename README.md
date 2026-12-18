# 五子棋对战 · 微信小程序

两人联机五子棋微信小程序。创建房间 → 分享房间号或邀请卡片给好友 → 双方微信登录后即可对弈。

## 功能

| 模块 | 说明 |
|---|---|
| 对局规则 | 15 × 15 棋盘，无禁手，黑先白后，横/竖/斜先连成五子（含长连）者胜 |
| 匹配 | 创建房间生成 6 位房间号；好友输入房间号或点开微信分享卡片自动加入 |
| 计时 | 每步限时 2 分钟，超时由服务端判定负 |
| 对局操作 | 悔棋（对方同意后撤回自己刚下的一手）、求和（对方同意记和棋）、认输 |
| 结束后 | 再来一局（双方同意后交换黑白）、换个对手（返回大厅） |
| 设置 | 音效 / 振动 / 落子确认，保存在本机 |
| 体验 | 对手落子提示音与振动、最后一手标记、网络不稳定提示、回到上一局 |

**好友挑战（可选）**：这次提供的是原生小程序客户端，不是独立小游戏引擎。普通房仍可直接对弈；只有兼容的测试后端向该房间返回挑战能力和状态时，才会显示赛前挑战。双方可约定轻松、可以拒绝的文字任务（如“给对方讲个笑话”）；不收款、不代转账。抽取结果以同一房间、同一局的服务端快照为准。仅更新前端不会给线上房间开启挑战。

按钮布局参考腾讯《五子棋》联机场：对局页底部为悔棋 / 求和 / 认输 / 更多（设置、离开），左上角返回。

## 技术栈

- 原生微信小程序（WXML / WXSS / JS），无框架、无构建步骤
- 后端：WorkBuddy 云服务（托管 PostgreSQL + 微信登录），业务逻辑全部收口在 `SECURITY DEFINER` 数据库函数中
- 按现有接口设计，轮次、落子合法性、胜负与超时由服务端校验；仓库未包含已部署函数的 SQL，离线测试不能验证实际权限或判定逻辑
- 对局同步：1.2 秒轮询 + 250ms 本地倒计时

## 目录结构

```
app/
├── app.js / app.json / app.wxss
├── pages/
│   ├── index/          首页：登录、创建房间、加入房间、规则
│   └── game/           对局页：棋盘、计时、悔棋/求和/认输、结算
├── utils/
│   ├── cloud.js              云 SDK 初始化（endpoint + publishableKey）
│   ├── game.js               纯函数：棋盘渲染数据、对局视图推导
│   ├── cloud-error.js        把 SDK 错误归一化为中文提示
│   ├── feedback.js           音效 / 振动 / 设置存储
│   └── workbuddy-cloud-diagnostics.js   云请求失败诊断日志
├── assets/sfx/         落子 / 胜 / 负 / 通知 提示音
└── project.config.json
```

## 本地运行

```bash
cd app
npm install                 # 安装云 SDK
```

然后用微信开发者工具打开 `app/` 目录，点「工具 → 构建 npm」。

## 部署前提

1. 在微信公众平台「开发管理 → 开发设置 → 服务器域名」把云服务 endpoint 加入 **request 合法域名**。
2. `app/utils/cloud.js` 中的 `endpoint` 与 `publishableKey` 需替换为你自己开通的云服务配置。
3. 数据库需创建 `gomoku_rooms` 表与 `gomoku_*` 系列函数（见下）。

## 数据库设计

表 `gomoku_rooms`（开启 RLS，终端用户无直接表权限）：

| 列 | 类型 | 说明 |
|---|---|---|
| id | bigint PK | |
| room_code | text UNIQUE | 6 位房间号 |
| status | text | waiting / playing / finished |
| host_id / guest_id | text | 房主与加入者 |
| black_id / white_id | text | 当前局的黑白方（再来一局时交换） |
| moves | jsonb | `[{x, y, c}]` |
| turn | text | black / white |
| winner | text | black / white / draw |
| win_reason | text | five / resign / timeout / draw |
| move_deadline | timestamptz | 当前一步的截止时间 |
| undo_req_by / draw_req_by / rematch_req_by | text | 挂起的请求发起方 |
| round / version | int | 局数 / 乐观版本号 |

业务函数（均 `SECURITY DEFINER`，仅 `authenticated` 可执行）：

| 函数 | 作用 |
|---|---|
| `gomoku_create_room()` | 建房，房主执黑 |
| `gomoku_join_room(code)` | 加入，加入者执白，开始计时 |
| `gomoku_sync(room_id)` | 读取房间，顺带结算已超时的对局 |
| `gomoku_move(room_id, x, y)` | 落子：校验轮次、占用、挂起请求，判定五连 |
| `gomoku_request_undo` / `gomoku_respond_undo` | 悔棋请求 / 回应 |
| `gomoku_request_draw` / `gomoku_respond_draw` | 求和请求 / 回应 |
| `gomoku_resign(room_id)` | 认输 |
| `gomoku_request_rematch(room_id)` | 再来一局：双方同意后交换黑白 |
| `gomoku_cancel_room(room_id)` | 解散房间 |
| `gomoku_finish_timeout(row)` | 内部辅助：结算超时，**不对终端用户授权** |

> 注意：本平台创建函数时默认会把执行权限授予 `anon` 与 `authenticated`。每次 `CREATE OR REPLACE FUNCTION` 之后都必须显式 `REVOKE`，尤其是内部辅助函数。

## 测试

仓库自带的离线测试使用 Node.js 22 或更高版本，不访问微信或 WorkBuddy，也不必安装小程序的云 SDK：

```bash
cd app
npm test
```

测试位于仓库根目录的 `test/`，不会进入 `app/` 小程序包。这是逻辑和接线检查，不等于微信开发者工具编译或双真机联机通过。挑战房的前置条件、组局流程和验收记录见[好友挑战验收清单](docs/friend-challenge-testing.md)。

## 已知限制

- 未包含微信开发者工具编译与真机验证，需绑定小程序后在真实环境测试。
- 超时结算为惰性：只在有人调用接口时结算；双方都离开后房间会停留在 `playing`，下次进入时自动结算。
