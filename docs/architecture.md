# 知序架构

唯一客户端为 ios/Zhixu。SwiftUI 使用一个环境中的 Assistant 管理导航、数据与请求生命周期。

- Core 仅依赖 Foundation。Plan 解析中文待办。Workspace 保存笔记、待办、来源偏好和最近 80 条问答。LibraryRecord 表示本机内容和本轮引用，兼容读取旧版笔记和问答。
- App 在主线程发布界面变化。取消和切换来源会使过期请求失效。
- Services 管理钥匙串、本地通知、文件保护和 HTTPS。Vault 串行原子写入，通过版本号丢弃过期保存。升级时清除旧的全量缓存。
- UI 分今日、助理、资料库。回答中的建议按问答 ID 和序号关联本机待办，确认保存后才安排系统通知。
- Debug/TestDriver 只参与调试构建。模拟器测试使用 URLProtocol、临时目录和合成记录。

## 数据访问

1. 登录后 GET /sources 返回配置的来源目录。浏览时 POST /records 指定表、关键词和分页位置。手机不保存全库副本，也不持有数据库或模型密钥。
2. 默认提问走 POST /assistant。手机发送问题、同一分支最近四轮上文、排除项和可检索的本机内容。手选模式走 POST /chatv2，只发送问题和所选片段。
3. 模型先看来源目录和最近三条偏好摘要。query_source 和 group_source 按需读取业务表或配置的 JSON 文件。SQL 由服务端固定模板构造，只读声明过的列，搜索值使用参数绑定。读取失败时报告不可用。只有用户浏览或模型主动调用工具时才读取业务数据。
4. search_records、group_counts、compare_terms 和 around_date 用于本机笔记与待办，search_history 单独查问答。read_record 可按编号继续阅读本轮原始引用。查询结果和引用仅限当前请求，手机随问答保存引用。
5. 单次提问最多六轮工具查询、共十二次调用。达到上限后仅生成回答。服务端不持久化本次对话。

只有结构化 tool_calls 才能触发工具。正文出现 DSML 等调用标记时，服务端丢弃这次输出，在剩余轮次内最多重试一次。重试仍失败时客户端保留草稿。旧问答里的异常回复会在展示和组装上下文时被替换，且不参与历史检索。

## 行程日期

按国家或城市询问旅行日期时，服务端先关联到访城市和行程起终点。明确匹配时直接返回按日期排序的交通记录和引用。其他提问可由模型调用 travel_dates。行程文件从固定的公开地址读取，原始文件服务失败时尝试 GitHub Contents API 的同一文件。两条路径均受「游记」来源开关控制。

## 按日回顾足迹

直接询问某天去向时，服务端按手机时区将当天和次日零点转换为时间戳，读取这段左闭右开区间的全部 track_points。其他涉及行程的提问可由模型调用 track_day。关闭足迹会同时禁用这两条路径及原表查询。

过滤精度超过 150 米的记录。按时间顺序聚合距当前中心 180 米以内的点，超过 20 分钟的空档单独标出。至少 3 个点且跨度达到 8 分钟才标为可能停留。最多保留 12 段代表性位置，优先展示首尾定位和长停留。直接查询时 iPhone 对去重后的近似坐标调用系统地理编码服务，最多等待 7 秒，未解析的位置保留区域编号和地图入口。

## 设计依据

应用入口参考 [Apple Food Truck](https://github.com/apple/sample-food-truck/blob/3954a769e99f3cc53297d94f2b960ceb2665b3d6/App/App.swift)，在 App 持有状态并注入页面。引用交互参考 [Open WebUI](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/src/lib/components/chat/Messages/Citations.svelte)，点击编号查看对应快照，仅允许打开当前回答中有效的编号。

参考 [Muse](https://apps.apple.com/us/app/id6760173601) 的个人数据授权和 [小豆](https://apps.apple.com/cn/app/id6815582077) 的自然语言助理交互。构建参照本地 MyFood 项目，使用 SwiftUI、iOS 17 和 macOS 上的无签名设备包。工作流只保留 Actions 产物。
