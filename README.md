# AI 女友 · 小雅

个人使用的微信陪伴聊天小程序。小雅会根据最近的对话、长期记忆、心情和日程回复，也会在久别重逢时先开口。聊天支持流式文字和照片，识图需要支持 `image_url` 的模型。

从聊天页右上角「···」进入小雅的资料页，可以查看朋友圈、点赞评论，也可以打开心动相册，在手机上保存和预览照片。「她的设置」可调整人设和对话参数、查看情绪与长期记忆。换设备前，可在这里将聊天记录导出为 Markdown，将画像、长期记忆和人设等设置备份为可恢复的 JSON。相册原图另存。

## 本地运行

1. 在微信开发者工具中导入 `miniprogram/`，目录内含 `project.config.json`。项目固定使用基础库 `3.8.12`，以兼容开发者工具的域名校验设置。
2. 在本地创建 `miniprogram/utils/secret.js`，填入自己的接口配置。应用直接从小程序请求 OpenAI 兼容的聊天接口，`apiBase` 应填写完整的请求地址。配置会随小程序打包，适用于个人自用。
3. 点击「编译」即可从聊天页发消息。真机正常使用时，在微信公众平台的 request 合法域名中加入所用服务的 HTTPS 域名。

```js
// miniprogram/utils/secret.js（Git 已忽略）
module.exports = {
  apiBase: "https://api.deepseek.com/chat/completions",
  apiKey: "填入自己的密钥",
  model: "deepseek-chat"
};
```

如需语义检索，可在同一文件配置 `siliconKey`，并添加 `https://api.siliconflow.cn` 为合法域名。热点服务默认使用 `https://60s.viki.moe`，也可通过 `trendingApiBase` 指向自己的服务。

## 维护聊天功能

- 聊天页的界面和微信 API 调用在 `miniprogram/pages/chat/`。原始消息保存在页面实例上，界面通过 `renderList` 展示气泡和时间条。失败自动重试一次（v1.184.0，chatgpt-web 模式）：非用户主动停止的失败（网络断开等）800ms 后去掉未落库的失败气泡静默重发同一轮，重试仍失败才落「网络开小差」气泡；ai 层主动停止（reason=已取消）与退出页面立即落气泡不重试，`historyVersion` 守卫保证退出/清空后排下的重试不复活。长按她的消息弹出 action sheet（v1.185.0，微信长按菜单形态）：复制、引用；她的最后一条回复可重新生成（chatgpt-web regenerate 同构）——去掉这条回复让她就同一轮再答一次，不重发他的问题。引用回复（v1.186.0，微信长按→引用同款）：摘录挂起在输入栏上方（超长截 40 字），下一条消息气泡带引用块，上下文里告诉她在回应哪句。长按自己的消息（v1.187.0）走复制/撤回菜单：两分钟内可撤回（微信原生同构），气泡原地变成灰字「你撤回了一条消息」留在账本里——模型照常看到撤回记录（微信里对方也看得见灰字），不挖洞不重排，导出的 Markdown 同样保留。查找聊天内容（v1.188.0，微信聊天信息→查找聊天记录同构）：资料页新入口进搜索页，直接复用她翻聊天记录的检索引擎（同一套抽词/AND→OR 放宽，UI 侧放开条数上限），点结果原路跳回聊天页滚到那条消息（storage 一次性交接 + 气泡挂 id 定位），撤回灰字与纯图消息不参与搜索。收藏（v1.189.0，微信长按→收藏同构）：她/他的长按菜单都有「收藏」，消息副本进独立收藏清单（上限 200 留最新），清空聊天记录不动它；照片收藏把图拷进独立目录 /aigf_fav（聊天图在 /aigf_chat 下清账本会被 cleanDir 删掉），收藏夹因此自带原图；资料页「我的收藏」入口进收藏页，长按条目可删（只删副本不动账本），收藏页 onShow 顺手清孤儿图。聊天背景（v1.190.0，微信 设置→聊天背景 同构）：设置页选一张图拷进独立目录 /aigf_chatbg/bg.jpg（清空聊天记录删不到），路径走 storage，聊天页 onShow 刷新生效——底图铺满页面，导航与消息层浮其上，背景开启时导航让出透明，恢复默认即回到纯底色。
- 系统提示词走 token 预算（v1.182.0，SillyTavern world info budget 同构）：`miniprogram/utils/budget.js` 的 `assemble` 把系统块分两层——core（人设/情绪/日程/时刻）永不裁，其余块按拼接顺序（既定优先级）装进默认 16K token 预算，装不下的整块放弃、绝不截半块；`settings.sysBudget` 可调。预算超限只在 console 静默记一条，不打扰。长期记忆块另有条目级预算（v1.183.0，mem0 新优先同构）：`memoryBlock` 把记忆按记录时间从新到旧逐条装入自身上限（`MEM_TOKEN_CAP` 6000），装不下的旧条目跳过而非整块失忆，过去账本整组让位。
- `miniprogram/utils/chatFlow.js` 组织开屏、收发消息、请求组装和回合结算。历史检索、记忆和情绪各自管理所需的历史范围。
- `miniprogram/utils/schedule.js` 是她一天的时刻账：当前活动纯查表，注入块按段中，刚换段，睡着三态带完成时刻，活动文字不带数字，时刻只以 H:MM 形态出现。
- 新增话题时可参考 `miniprogram/utils/topics/busy.js`，编写匹配条件和分级提示，在同目录的 `index.js` 注册，再在 `test/topics.js` 加入命中、排除和实际请求用例。注册顺序就是多条提示同时命中时的排列顺序。
- 他的档案（v1.181.0 双轨+自动新鲜度+增量同步+静默自动拉取）：其他个人项目的真实数据通过 `bridge/` 接入——各项目脚本层 require `bridge/sdk/aigf-sdk.js` 推事实，公网 Worker（`https://aigf.tuqingyu.xyz`，D1 存储 + X-Pin 鉴权）为主、本机 `bridge/server.js` 为备，Neon 四表由 Windows 计划任务每日两次幂等自动推，设置页填地址 + 访问密码同步进手机（本地有档案时 `?since=` 增量只拉新数据，factId 幂等合并），聊天页 onShow 由 `hisData.autoSync()` 限流 6h 静默增量拉新（请求发出即记节拍，401/断连零提示，本地零档案跳过——首次配对仍手动），`miniprogram/utils/hisData.js` 按话题检索组卷注入聊天。只增不改、零虚构，详见 `bridge/README.md`。长期记忆上限随之放宽到 240 条，提炼时也收录日常稳定细节。
- 常规话题共享最近三条有效用户文字，再按十二小时窗口计数。需要更长历史的规则在模块上声明 `usesFullHistory` 并自行限定范围，现有例子是随礼和宠物寄养。

## 验证

在仓库根目录运行 `npm --prefix test test`，即可离线检查聊天页面、对话编排、话题规则、情绪与记忆和本地存储。测试结果以脚本输出为准。

Windows 开发者工具实测需要已登录的 IDE、已开启的服务端口，以及能访问项目内网测试模型的环境。先设置测试密钥环境变量 `VLLM_API_KEY`，再运行以下命令。实测会清除模拟器内的聊天记录、画像、记忆和设置，然后发送一条测试消息。截图写入 `ci/output/uitest/`。

```sh
npm ci --prefix test
node test/with-test-secret.js "node test/automator.run.js"
```

## 预览与上传

上传脚本需要 `miniprogram-ci`（支持全局安装）和微信公众平台下载的代码上传私钥。私钥放在 `ci/profiles/private.<appid>.key`，其中 `<appid>` 取自 `miniprogram/project.config.json`。

```sh
node ci/upload-miniprogram.js --preview
node ci/upload-miniprogram.js --version 1.167.0 --desc "本次改动说明" --robot 3
```

第一条命令生成 `ci/output/preview-qr.png`，供体验成员或管理员扫码。第二条命令上传开发版本，执行时填写本次的实际版本号和说明。本项目使用机器人 3，与山河手帖等项目共用 AppID。上传会更新后台开发版本，切换体验版会影响其他项目的体验成员。在公众平台「版本管理」选择本次开发版本时，清除上一个项目的体验路径，填写本项目首页 `pages/chat/chat`。

最近的功能版本为 v1.190.0（聊天背景——设置页选图，聊天页铺底，导航透出背景，微信设置聊天背景同构），逐版改动可在仓库根目录用 `git log --oneline` 查看。
