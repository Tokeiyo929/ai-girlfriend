# 知序架构

唯一客户端为 ios/Zhixu。SwiftUI 使用一个环境中的 Assistant 管理导航、数据与请求生命周期。

- Core 仅依赖 Foundation。Plan 解析中文待办。Workspace 保存笔记、待办和最近 80 条问答。LibraryRecord 表示本机内容和本轮引用，兼容读取旧版笔记和问答。
- App 在主线程发布界面变化。取消请求或切换对话会使过期请求失效。
- Services 管理钥匙串、本地通知、文件保护和 HTTPS。Vault 串行原子写入，通过版本号丢弃过期保存。升级时清除旧的全量缓存。
- UI 分今日、助理、资料库。回答中的建议按问答 ID 和序号关联本机待办，确认保存后才安排系统通知。
- Debug/TestDriver 只参与调试构建。模拟器测试使用 URLProtocol、临时目录和合成记录。

## 数据访问

1. 登录后 GET /sources 返回配置的来源目录。浏览时 POST /records 指定表、关键词和分页位置。手机不保存全库副本，也不持有数据库或模型密钥。
2. 所有提问都走 POST /assistant。手机发送问题、同一分支最近四轮上文和本机内容。所有已接入来源可查，旧版排除设置不再读取。资料详情页的引用通过 reference 单独传递，可结合其他来源查询。
3. 需要模型时，先提供来源目录和最近三条偏好摘要。query_source 和 group_source 按需读取业务表或文档。SQL 由服务端固定模板构造，只读声明过的列，搜索值使用参数绑定。读取失败时报告不可用。偏好摘要不限制后续检索范围。
4. search_records、group_counts、compare_terms 和 around_date 用于本机笔记与待办，search_history 单独查问答。read_record 可按编号继续阅读本轮原始引用。查询结果和引用仅限当前请求，手机随问答保存引用。
5. 模型最多发起六轮工具查询、共十二次调用。达到上限后仅生成回答。服务端不持久化本次对话。

## 工具执行

[agent.js](../bridge/shared/agent.js) 负责验证输入、组织上下文和选择执行路径。[toolSession.js](../bridge/shared/toolSession.js) 为每个请求建立工具目录，按已配置的来源和权限注册工具。明确的饮食、足迹和目的地日期问题可以直接调用相应工具。其余问题由 [modelRunner.js](../bridge/shared/modelRunner.js) 负责多轮模型交互，调用同一组工具。两条路径共用参数检查、取消信号、证据编号和查询记录。一次提问内相同参数的成功查询复用结果，失败不记作零条。不同问题之间不共享这些查询结果。

响应中的 provider 标记回答路径，toolCount 统计实际执行次数。一条工具调用可以产生多条说明。iPhone 只对旧记录从首条说明识别回答路径。

只有结构化 tool_calls 才能触发工具。正文出现 DSML 等调用标记时，服务端丢弃这次输出，在剩余轮次内最多重试一次。重试仍失败时客户端保留草稿。旧问答里的异常回复会在展示和组装上下文时被替换，且不参与历史检索。

## 近期生日

[birthdays](../bridge/shared/birthdays.js) 使用手机时区计算查询起止日，默认从今天起 30 天，周一为一周首日。服务端检查联系人和朋友资料中明确标注的公历生日，以及随手记和长期偏好中带人名及月日的生日陈述。联系人查询跳过本人和已故人员。历史问答、出生年份和待办日期不用于推算月日。工具返回日期、命中记录、引用和各来源读取状态。

直接查询还会返回日期范围给 iPhone。在手机上读取获授权的系统通讯录姓名、公历和中国农历生日，按当日对应的历法匹配，区分闰月，平年不把 2 月 29 日顺延。按姓名和日期去重并保留引用。部分授权或拒绝时注明范围。通讯录名单不自动发回服务端。模型单独调用工具只能查看服务端与随手记中的记录。

## 行程数据同步

生产 Worker 构建时生成初始快照。之后每小时第 17 分钟，[定时任务](../bridge/worker/src/index.js) 检查公开行程仓库的提交号。若存储中已有包含游记的相同版本则跳过下载。否则按同一提交号读取行程、城市和根目录中的全部 tripN.md，按 Git blob 标识复用未修改的游记。[校验](../bridge/worker/src/catalog.js) 文件结构、日期、端点坐标与游记关联后，用 Durable Object 事务一起发布版本号与内容。并发更新会核对事务开始前读到的版本。下载中断、目录截断或校验失败均保留上次版本。新部署的初始快照构建失败时不会发布。

资料库和助理读取同一目录。每个请求首次需要行程时，在同一来源的构建快照与已发布快照中选择同步时间较新的版本，之后固定使用它。查询过程无需访问 GitHub，查阅过程会列出行程版本和同步日期。上游故障期间新增行程可能延后出现。足迹、饮食等业务表仍实时只读查询，个人轨迹不写入行程目录。

## 旅行活动

[search_trips](../bridge/shared/travelJournal.js) 根据游记地点、景点和城市关联编号检索目的地。直接询问做过什么时，展示相关游记的日期、地点、手记摘录和独立的交通记录。交通路线和正文中顺带提到的城市不能单独证明发生过活动。日期问题也会独立列出游记标注的日期，避免边界粗略或没有航班时漏掉记录。

细节问题可按关键词查正文和图注。原词优先，限定目的地时还会按中文单字、相邻字对及小标题匹配程度提供相关段落，标明需要核实。助理可用 read_record 继续读本轮引用的全文。每页最多五篇，响应提供下一页起点。资料库的 trips 表仍使用字面搜索。

## 行程日期

按国家或地区询问旅行日期时，travel_dates 使用离线边界匹配行程起终点坐标，并通过 PostgreSQL 内置多边形运算核对历史定位点。按目的地时区汇总连续有定位的日期，多时区地区使用手机时区并注明。记录中断时分段列出。按城市可查行程起终点。

近似海岸线可能漏掉机场。边界以外的点仅在当天有该地区航班记录、且同一大型民航机场中心附近 2.5 公里内至少有三个定位点时计入，同时标明可能转机。定位无法证明入境，只有返程票时不推定到达日期。

## 按日回顾足迹

直接询问某天去向时，服务端按手机时区将当天和次日零点转换为时间戳，读取这段左闭右开区间的全部 track_points。其他涉及行程的提问可由模型调用 track_day。

过滤精度超过 150 米的记录。按时间顺序聚合距当前中心 180 米以内的点，超过 20 分钟的空档单独标出。至少 3 个点且跨度达到 8 分钟才标为可能停留。最多保留 12 段代表性位置，优先展示首尾定位和长停留。直接查询时 iPhone 对去重后的近似坐标调用系统地理编码服务，最多等待 7 秒，未解析的位置保留区域编号和地图入口。

## 设计依据

服务端参考以下开源实现的职责划分，在现有 JavaScript 服务内实现。

- [LangGraph ToolNode](https://github.com/langchain-ai/langgraph/blob/b792412387b682fae4e5468f39e197d6bafccd52/libs/prebuilt/langgraph/prebuilt/tool_node.py#L1124-L1200) 集中管理工具注册、校验与执行。[OpenAI Agents SDK](https://github.com/openai/openai-agents-python/blob/a5c9c90380becbdc8f5a882e08f911b6a845918f/src/agents/run.py#L1251-L1468) 将多轮模型运行与工具实现分开。
- [LlamaIndex IngestionPipeline](https://github.com/run-llama/llama_index/blob/84453fa82764fb8053e4ab9e32d68be486f1230d/llama-index-core/llama_index/core/ingestion/pipeline.py#L469-L540) 独立处理资料变更。[Airbyte CheckpointReader](https://github.com/airbytehq/airbyte-python-cdk/blob/e47853c69dda434e0e0e398dd79705aed3b4cbd4/airbyte_cdk/sources/streams/checkpoint/checkpoint_reader.py#L21-L77) 提供同步进度管理的参考。知序将目录内容和对应的提交号写入同一事务。

应用入口参考 [Apple Food Truck](https://github.com/apple/sample-food-truck/blob/3954a769e99f3cc53297d94f2b960ceb2665b3d6/App/App.swift)，在 App 持有状态并注入页面。引用交互参考 [Open WebUI](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/src/lib/components/chat/Messages/Citations.svelte)，点击编号查看对应快照，仅允许打开当前回答中有效的编号。

参考 [Muse](https://apps.apple.com/us/app/id6760173601) 的个人数据授权和 [小豆](https://apps.apple.com/cn/app/id6815582077) 的自然语言助理交互。构建参照本地 MyFood 项目，使用 SwiftUI、iOS 17 和 macOS 上的无签名设备包。推送版本标签后发布 IPA 和校验文件。
