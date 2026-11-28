# AI 女友架构

## 设计目标

项目同时承载微信小程序、Node 本地 bridge、Cloudflare Worker 和多个事实推送脚本。功能迭代速度很快，当前代码已经出现三个明显的耦合中心：

- `miniprogram/pages/chat/chat.js` 同时负责页面状态、文件系统、消息编排和业务动作，当前约 2,500 行。
- `miniprogram/utils/chatFlow.js` 依赖几十个领域模块，任何聊天规则改动都可能触碰整条链路。
- `bridge/server.js` 和 `bridge/worker/src/worker.js` 各自实现请求校验、聊天转发和事实协议，修复容易只落在一条运行时。

目标是让新功能只需要进入一个明确的领域模块，让平台差异停在适配器，让本地 bridge 与 Worker 共享同一份协议行为。

## 当前运行效率策略

- 小程序上传配置开启 `ignoreUploadUnusedFiles`，未被入口引用的文件不会进入上传包。
- 主聊天只发送 `ingredients` 原料，token 预算和 system 拼装在 bridge 完成，减少包体内的重复逻辑和每次发布的同步成本。
- 应用层用例按用户动作加载，页面不再复制消息构造、页面交接和搜索历史的 storage 约定。
- 诊断脚本只位于 `test/`，不会被小程序入口加载。临时探针完成验证后直接删除，长期诊断保留可配置的环境参数。
- 旧 `utils` 路径在迁移期保留，删除前先做入口、测试、动态加载和历史数据审计。

## 目标分层

```mermaid
flowchart LR
  UI[微信页面] --> APP[应用用例]
  APP --> DOMAIN[领域模块]
  APP --> PORTS[端口 interfaces]
  PORTS --> WX[微信适配器]
  PORTS --> HTTP[Bridge HTTP 适配器]
  DOMAIN --> STATE[状态仓储端口]
  STATE --> WX
  STATE --> D1[Bridge / D1]
```

### 1. 页面层

`pages/**` 只做四件事：读取事件、调用应用用例、把结果映射到 `setData`、管理微信生命周期。页面不直接调用 `wx.getStorageSync`，也不直接组合情绪、记忆、地理和提示词。

### 2. 应用层

新增 `miniprogram/application/`，按用户动作组织用例，而不是按技术细节组织函数。第一批用例为：

- `chatSession`：打开会话、发送消息、重试、重新生成、结束流式请求。
- `messageComposer`：位置、照片、语音、红包、转账等消息统一转成领域消息。
- `chatLifecycle`：缺席结算、主动问候、过期账本和后台整理。

用例接收依赖对象，返回明确结果。微信页面只关心 `viewPatch`、`message`、`effects` 和 `error`。

### 3. 领域层

`miniprogram/utils/` 中的规则模块继续保留，但按领域归组迁移：

```text
domain/
  conversation/   chatPayload, historySearch, digest, lorebook
  relationship/   mood, tact, repair, followup, pledge, promises
  world/          geo, schedule, weather, trending, festivals
  memory/         memory, persona, photoMemory, diary
  social/         feed, friends, momentsMine, visits
  message/        redpacket, herpay, herfile, herlink, callin, dice
```

迁移期间原路径保留薄代理，避免一次性改掉现有调用方。领域函数不读写页面状态，不调用 `setData`，不依赖具体页面实例。

### 4. 基础设施层

`miniprogram/platform/` 只放平台适配：

```text
platform/
  storage.js      同步键值存储
  http.js         wx.request 与流式分片
  files.js        用户目录、复制、删除、读取
  clock.js        Date.now 与定时器
```

目前已先落地 `miniprogram/platform/storage.js` 和 `miniprogram/platform/http.js`，`utils/storage.js` 只作为旧路径兼容代理。`store`、`config`、`hisData`、记忆和聊天请求已通过这些适配器访问平台能力。后续迁移其余模块时只替换适配器调用，不再修改业务规则。

## 聊天请求边界

小程序和 bridge 之间只保留两个公开聊天契约：

```json
{
  "model": "deepseek-chat",
  "stream": true,
  "temperature": 0.8,
  "effort": "high",
  "sysBudget": 16000,
  "ingredients": {
    "core": "永不裁剪的系统块",
    "softs": ["按优先级排列的软块"],
    "messages": [{"role": "user", "content": "你好"}]
  }
}
```

`ingredients` 是客户端生成的唯一原料形态。token 预算裁剪和 `messages` 包装只在 bridge 侧完成。`/chat` 继续作为小请求的原样转发口。两个端点都通过同一份契约测试验证状态码、鉴权、上游请求和 SSE 透传。

事实协议保持追加式和幂等：`POST /facts` 只接受清洗后的事实，`GET /profile` 支持 `since` 增量。Node bridge 和 Worker 的 HTTP 外壳可以不同，校验、字段上限、事实 ID 和响应形状必须一致。

## 状态边界

聊天状态分三类保存：

1. **会话状态**：消息、草稿、分页游标、流式请求句柄，只由 `chatSession` 管理。
2. **领域账本**：情绪、记忆、承诺、红包、地理和日程，由对应领域模块管理。
3. **展示偏好**：字号、背景、表情和语音开关，由设置用例管理。

跨类别写入必须通过应用用例完成。例如发送红包需要同时追加消息和更新红包账本，页面不能自行先写一份再调用另一份逻辑。

## 迁移顺序

### 阶段一：建立端口

- [x] 抽出同步存储适配器，并接入所有仍需本地账本的领域模块。
- [x] 抽出 HTTP 适配器，并接入聊天、记忆、天气、日程、热点、TTS 和向量检索。
- [x] 抽出文件适配器并接入聊天、通话、收藏、相册、设置和存储空间页面。
- [x] 抽出时钟适配器，并供应用层消息构造使用。
- [x] 增加 `test/platform-contract.js`，验证适配器在 Node mock 下的边界行为。

### 阶段二：收拢聊天用例

- [x] 建立 `application/chatSession.js`，收拢发送消息、引用、重新生成和继续生成的纯状态转换。
- [x] 将自动重试判定、重试历史、续写收尾和最终文本合并迁移到 `application/chatSession.js`。
- [x] 将流式请求生命周期、自动重试和后台回复结算迁移到 `application/chatSession.js`。
- [x] 建立 `application/messageComposer.js`，统一位置、红包、转账和未接来电消息构造。
- [x] 迁移照片、视频、语音、表情、骰子、猜拳和拍一拍消息构造。
- [x] 建立 `application/handoffs.js` 和 `application/searchSession.js`，统一页面间一次性交接和搜索历史。
- [x] 页面主链路只保留渲染、微信事件和兼容桥接，消息构造、会话生命周期和领域结算由应用层提供。

### 阶段三：统一 bridge 协议

- [x] 让本地 bridge 与 Worker 复用同一份纯提示词拼装函数。
- [x] 建立 `bridge/shared/facts.js`，统一事实清洗、分类和幂等 ID。
- [x] 把聊天校验和上游请求体构造收进 `bridge/shared/chat.js`，覆盖两条运行时。
- [x] Node bridge 与 Worker 的运行时差异收敛在 HTTP、文件/D1 和上游网络适配，纯协议规则位于 `bridge/shared/`。
- [x] 用 `test/bridge-contract.js` 验证共享契约和两条运行时的接线。

### 阶段四：按领域迁移

- [x] 建立 `domain/conversation`、`domain/memory`、`domain/relationship`、`domain/world`、`domain/social` 和 `domain/message` 入口，保留旧 `utils` 路径兼容。
- [x] 聊天编排已切换到领域入口，覆盖聊天上下文、记忆、关系、世界、社交和消息模块。
- [x] 其他页面继续通过稳定的 `utils` 兼容入口调用领域模块，新增业务接入优先使用 `domain` 和 `application` 入口。
- [x] 迁移期间保留旧路径，并运行 `platform-contract`、`bridge-contract`、`smoke` 和 `chat-page`。
- [x] 保留旧 `utils` 路径作为兼容入口，避免破坏现有页面、测试和外部脚本调用方。

## 约束

- 页面不得新增业务规则。
- 领域模块不得直接访问 `wx`、文件系统或网络。
- bridge 不保存模型密钥到小程序包，不把事实协议逻辑复制到 watcher。
- 任何跨端协议变更必须同时更新 Node bridge、Worker、契约测试和文档。
- 先通过现有入口验证，再删除旧入口，保证历史数据和旧版本存储键可继续读取。
