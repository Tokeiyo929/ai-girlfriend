# AI 女友架构

## 运行路径

```mermaid
flowchart LR
  Page[微信页面] --> Session[会话与消息用例]
  Page --> Flow[聊天编排 chatFlow]
  Session --> Flow
  Flow --> Rules[档案、记忆、检索、天气等模块]
  Page --> AI[流式请求 ai]
  AI --> Bridge[Node bridge 或 Cloudflare Worker]
  Bridge --> LLM[模型 API]
```

- `miniprogram/pages/` 管微信事件、页面状态和渲染。聊天页持有消息列表与流式请求状态，通过 `setData` 更新消息窗口。
- `miniprogram/application/` 收拢可独立测试的操作。`chatSession` 负责发送、引用、重试和续写的状态转换，`messageComposer` 构造消息，`chatLifecycle` 处理用户消息后的结算，`handoffs` 与 `searchSession` 管页面交接和搜索历史。
- `miniprogram/utils/` 存放聊天编排、规则和数据模块。新调用直接引用实现文件，例如 `chatFlow` 直接调用 `hisData`、`historySearch` 和 `memory`。
- `miniprogram/platform/` 封装微信同步存储、HTTP 和文件系统。计时使用 JavaScript 自带 API。

## 聊天请求

`chatFlow.buildPayload` 生成 `ingredients`，包含身份和实时数据组成的 `core`、按优先级排序的 `softs`，以及最近的 `messages`。最近消息从历史尾部读取，跳过失败回复，达到上下文数量后结束。聊天记录检索仍可访问整个会话历史。每轮读取一次档案和当前天气，档案摘要与文章检索共用去重后的档案，天气描述与温度问答共用当前天气。

`ai.chatStream` 把原料发给 `POST /chatv2`。Node bridge 与 Cloudflare Worker 共用 `bridge/shared/chat.js` 和 `bridge/assemble.js`，统一校验并按 token 预算装配上下文，再透传模型 SSE。翻译、识图、记忆提炼和摘要经同一请求模块的 `complete` 调用 `POST /chat`。模块统一解析 HTTP 状态与模型响应。主聊天保留已有的流式片段，空响应可以回退整段请求，图片被拒绝时可以改用文字上下文。模型密钥由 bridge 管理。

## 数据与维护

- 消息和草稿用本地存储。退出聊天页和清空聊天时，由页面与会话用例处理正在运行的请求和定时器。
- 情绪、记忆、档案和天气由对应模块读写。设置只持久化用户偏好，bridge 地址、模型、密钥和人设提示词由运行配置提供。旧红包、转账记录按原消息文本显示，历史消息和本地存储键无需迁移。
- 外部项目通过 `POST /facts` 推送事实，小程序用 `GET /profile?since=…` 增量同步。事实清洗和幂等 ID 规则集中在 `bridge/shared/facts.js`。
- 修改聊天或事实协议时，运行共享契约和两条运行时的接线测试。删除旧入口前检查页面注册、模板绑定、模块引用和历史记录读取。

在仓库根目录运行 `npm --prefix test test`，验证平台适配、bridge、聊天规则和页面会话流程。
