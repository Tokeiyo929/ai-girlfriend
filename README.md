# 数字人 · 陪伴聊天小程序

个人使用的微信陪伴聊天小程序。AI 是由「他的档案」里的真实数据定义的数字人：饮食、学历、家人朋友、穿搭足迹都是它本人的亲身经历，第一人称自然记得；聊天另一端的身份可以换预设（女朋友/哥哥/弟弟/爸爸/妈妈/朋友）。回复只依据档案事实、真实天气节日热点与长期记忆，不内置任何虚构人设语料；档案里带链接的文本资料（写过的文章等），聊到相关话题时经服务端抓取正文注入。聊天支持流式文字和照片，识图需要支持 `image_url` 的模型。

从聊天页右上角「···」进入资料页，可以查看朋友圈、点赞评论，也可以打开心动相册，在手机上保存和预览照片。设置页可调整对话参数、查看情绪与长期记忆，选择自己的聊天身份预设。相册原图另存。

## 本地运行

1. 在微信开发者工具中导入 `miniprogram/`，目录内含 `project.config.json`。项目固定使用基础库 `3.8.12`，以兼容开发者工具的域名校验设置。
2. 聊天走 bridge。模型 key 只在 bridge 侧，公网 Worker 用 `wrangler secret put DEEPSEEK_KEY`，本地调试用环境变量 `DEEPSEEK_KEY` 启动服务，详见 `bridge/README.md`。主聊天经 `/chatv2` 在服务端完成提示词预算和 SSE 转发，小请求经 `/chat` 原样转发。
3. 公网 bridge 默认是 `https://aigf.tuqingyu.xyz`，小程序开箱使用内置地址和 PIN。开发者工具本地调试时可在 storage 设置 `aigf_bridge_base` 覆盖地址。真机使用前，将 bridge HTTPS 域名加入微信公众平台的 request 合法域名。

```js
// miniprogram/utils/secret.js（Git 已忽略，只保留语义检索和语音 key）
module.exports = {
  siliconKey: "语义检索/语音转写/她发语音用（可选）"
};
```

`siliconKey` 配好后添加 `https://api.siliconflow.cn` 为合法域名。热点服务默认使用 `https://60s.viki.moe`，也可通过 `trendingApiBase` 指向自己的服务。

## 架构与维护

- 页面入口位于 `miniprogram/pages/`，只处理微信生命周期、事件和视图更新。
- 用户动作进入 `miniprogram/application/`。聊天会话、消息构造、页面交接和搜索历史分别由对应用例维护。
- 领域规则位于 `miniprogram/domain/`，旧 `miniprogram/utils/` 路径继续作为兼容入口，新增业务优先使用领域入口。
- 微信存储、网络、文件和时钟能力集中在 `miniprogram/platform/`，业务模块不直接依赖平台 API。
- Node bridge 与 Cloudflare Worker 共享 `bridge/shared/` 的聊天和事实协议，跨端变更需要同步契约测试。
- 新增话题时，在 `miniprogram/utils/topics/` 编写规则并注册到 `index.js`，再补充 `test/topics.js` 或 `test/smoke.js` 的断言。
- 过时入口先完成依赖审计和测试覆盖，再删除文件。历史数据读取和兼容路径需要保留到迁移完成。

详细分层、状态边界和迁移记录见 [`docs/architecture.md`](docs/architecture.md)。

## 验证

在仓库根目录运行以下命令，离线检查平台适配器、bridge 契约、页面逻辑、话题规则、情绪和记忆。

```sh
npm --prefix test test
```

Windows 开发者工具实测需要已登录的 IDE、已开启的服务端口，以及能访问项目内网测试模型的环境。先设置测试密钥环境变量 `VLLM_API_KEY`，再运行以下命令。

```sh
npm ci --prefix test
node test/with-test-secret.js "node test/automator.run.js"
```

开发者工具的 `App.captureScreenshot` 只返回 CSS 像素，细节检查使用 Electron 宿主的 CDP compositor surface。开发者工具开启自动化端口后运行：

CLI 验收必须先用完整工作区模式打开项目。`auto` 命令会启动 liteMode 小窗口，不能用于最终视觉截图。

```powershell
& 'D:/Tencent/微信web开发者工具/cli.bat' close --project 'D:/GitHub/ai-girlfriend/miniprogram'
& 'D:/Tencent/微信web开发者工具/cli.bat' open --project 'D:/GitHub/ai-girlfriend/miniprogram' --windowMode fullMode
```

也可以直接运行仓库脚本：

```powershell
node ci/open-devtools-fullmode.js
```

需要同时等待 CDP 截图端口时使用 `--wait-cdp`。

```sh
node ci/capture-devtools-cdp.js ci/output/uitest/devtools-phone.png --parent
```

需要保留开发者工具宿主的完整原始 compositor surface 时，加上 `--surface`。这个模式不裁剪、不二次缩放，适合排查中转或截图链路是否压缩。

```powershell
node ci/capture-devtools-cdp.js ci/output/uitest/devtools-surface.png --parent --surface
```

手机画布需要设备像素级原图时使用 `--dpr3`。脚本会在宿主页临时按 3 倍设备像素渲染，再裁出模拟器，不改小程序代码。

```powershell
node ci/capture-devtools-cdp.js ci/output/uitest/devtools-phone-dpr3.png --parent --dpr3
```

脚本读取 `.simulator` 的实际 DOM 边界，只裁剪手机画布，不会把开发者工具外围缩略图当成页面截图。直接抓 WebView 会得到黑帧，这是当前开发者工具的合成层限制。

## 预览与上传

上传脚本需要 `miniprogram-ci`（支持全局安装）和微信公众平台下载的代码上传私钥。私钥放在 `ci/profiles/private.<appid>.key`，其中 `<appid>` 取自 `miniprogram/project.config.json`。

```sh
node ci/upload-miniprogram.js --preview
node ci/upload-miniprogram.js --version 1.429.14 --desc "本次改动说明" --robot 3
```

第一条命令生成 `ci/output/preview-qr.png`，供体验成员或管理员扫码。第二条命令上传开发版本，执行时填写本次的实际版本号和说明。本项目使用机器人 3，与山河手帖等项目共用 AppID。上传会更新后台开发版本，切换体验版会影响其他项目的体验入口。

## 版本记录

当前版本为 v1.431.10。完整的历史实现记录见 [`docs/changelog.md`](docs/changelog.md)。
