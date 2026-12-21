# 知序架构

唯一客户端为 ios/Zhixu。SwiftUI 使用一个环境中的 Assistant 管理导航、数据与请求生命周期。

- Core 仅依赖 Foundation。Fact 用来源和业务键选最新版本，空键回退到记录 ID。Lookup 先按日期过滤，再用主题、词组和时间排序。Plan 解析中文待办。Workspace 保存本地状态。
- App 在主线程发布界面变化，检索与快照去重在后台执行。取消和切换权限会使过期请求失效。
- Services 负责钥匙串、本地通知、文件保护和 HTTPS。Vault 串行原子写入，通过版本号丢弃过期保存。资料快照与本地状态分开，普通编辑不重写全部档案。
- UI 分今日、助理、资料库。提醒和笔记均先确认，模型回复不直接触发操作。应用通过 /auth 系列接口登录，使用 GET /profile 读取资料和 POST /chatv2 提问。全量刷新可识别服务端撤销的资料。
- Debug/TestDriver 仅参与调试构建，使用 URLProtocol、临时目录和合成记录。tests/simulator.sh 驱动真实模拟器截屏。Release 使用独立的 iphoneos 构建。

## 服务和数据来源

SDK 与 watchers 向 bridge 推送事实。Node 和 Cloudflare Worker 共用校验、SQL、提示词拼装及正文读取逻辑。数据库保留历史记录。SDK 和服务沿用现有名称以兼容接入项目。手机不持有数据库或模型密钥。

## 设计依据

应用入口参考 [Apple Food Truck](https://github.com/apple/sample-food-truck/blob/3954a769e99f3cc53297d94f2b960ceb2665b3d6/App/App.swift)，在 App 持有状态并注入页面。引用交互参考 [Open WebUI](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/src/lib/components/chat/Messages/Citations.svelte)，点击编号查看对应快照，仅允许打开当前回答中有效的编号。

参考 [Muse](https://apps.apple.com/us/app/id6760173601) 的个人数据授权和 [小豆](https://apps.apple.com/cn/app/id6815582077) 的自然语言助理交互。构建参照本地 MyFood 项目，使用 SwiftUI、iOS 17 和 macOS 上的无签名设备包。工作流只保留 Actions 产物。
