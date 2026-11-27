# hfsy生图工作台（dsh-hfsy-studio）

把 hfsy 中转的**生图 / 生视频**调用包成 DeepSeek Harness 里的一个可视化工作台：
侧栏点「hfsy生图工作台」→ 默认落在**无限画布**上，出图即上画布、随手摆放；
另有竖向导航（画布 / 创作 / 画廊 / 素材 / 角色 / 工具 / 设置）+ 分区页签。
出图直接落到本地目录，历史可回看、可下载、可复制路径。

> 名字里带 hfsy 是有意的：模型清单、队列、参考图图床、计价单位这些都是 **hfsy 中转独有**的设定，换个中转就不成立。包名仍是 `dsh-hfsy-studio`（profile 里 link 的就是它），只有界面上的显示名改了。

![工作台预览](assets/preview.png)

| 参考图 / 角色 | 画廊分类 |
| --- | --- |
| ![参考图](assets/preview-refs.png) | ![画廊](assets/preview-gallery.png) |

| 收藏夹 | 角色卡 | 工具库 |
| --- | --- | --- |
| ![收藏](assets/preview-favorites.png) | ![角色](assets/preview-characters.png) | ![工具](assets/preview-tools.png) |

设置页：调用开关、模型队列、分辨率预设。

![设置](assets/preview-settings.png)
![分辨率预设](assets/preview-settings-presets.png)

## 无限画布

打开插件先看到的是一块可以随便拖、随便缩的画布，生成结果直接落成节点。

- **视口**：滚轮以鼠标位置为锚点缩放（0.08×–4×），拖空白处平移，底纹跟着缩放走。**指针在节点内部能滚的地方（长提示词、工具面板、文本正文）先滚节点内容**，滚到顶 / 到底了才交回画布缩放；节点空白处、没有可滚内容的地方仍然是缩放。**画布整体禁选文字**，只有节点里的输入框和文本正文能选
- **多画布**：左上角显示当前画布名，点开可以切换、新建、重命名、复制一份、删除（至少保留一个）；每块画布各自存节点和连线，切换时视口和选中状态一起归零
- **右键**：空白处出「新建」菜单（文本 / 生图 / 视频 / 优化提示词 / 角色节点 / 参考图节点 / 从历史挑选），节点上出节点菜单（生成 / 优化 / 编辑 / 收藏 / 作参考 / 看大图 / 复制 / 删除；参考图节点还有「清空参考图」「从画廊挑」）；新建的节点落在**右键的位置**，不是视口中心
- **双击空白处**也能直接建文本节点；左上角还留了个「+ 新建」按钮给不习惯右键的人
- **生成器节点**：生图节点 / 视频节点自带提示词、模型、数量（视频是时长），点「生成」提交任务；**提交期间立刻显示「提交中…」**，之后跟着宿主报的阶段走（`请求中转` / `下载第 1/2 张` / `视频渲染中`）并带累计耗时，下方一条滑动进度条，成功变满格、失败变红；**出图 / 出片后成品直接长在节点上**（节点自动长高腾出预览带）：图片显示缩略图，视频显示首帧、**悬停就播**、移开暂停，点预览看大图 / 带控件的播放器；`×2` 以上多出来的结果才摆到右侧。**重跑时旧图先压暗**，任务一完成就自己换成新图——画布节点会自己驱动 `/state` 轮询，不用手动点刷新
- **重启后的状态**：宿主的任务表只在内存里，**重启不会自动重跑**。画布上残留的 `jobId` 靠 `submittedAt` 判断——已经有产出的直接显示「完成」，没产出的超过 90 秒显示「上次的任务随重启中断了，点生成重跑」（进度条转红），不会一直挂「已提交，等状态…」；提交中被打断的 `submitting` 同理
- **花费**：每个节点都带账。生成器节点一行「单价 `$0.15/ 秒`」+ 右对齐「本次 `$0.60` · 累计 `$1.80`」，生成按钮上再带「预计」；成品节点右上角一个实付角标。单价来自中转 `/api/pricing`，图片按张、视频按秒，**实付乘的是实际产出**（真落盘的张数 / 实际时长），不是提交时填的期望值；跑过多次时「累计」按「模型 + 类型」分桶相加，中途换过模型也不会串价。没标价的模型显示「未标价」而不是 0
- **提示词节点**：一句话进，模型扩写成成型的提示词出，可一键「用它新建生图节点」。节点上有个**预设下拉**，默认「通用优化」，另有 10 套按用途分好的模板（见下）
- **角色节点**：右键菜单「角色节点」把「角色」页的角色卡搬到画布上（默认挂第一张卡，卡片下拉随时换）。它**不接上游、只往下游喂**：连到生图 / 视频节点后，卡片上的参考图自动进参考图、外貌描述自动拼进提交的提示词（`[角色参考]` 那段），下游那行会标出「角色 名字」。节点上存了一份卡片快照，卡片被删也能显示并标「角色卡已删除」。跨镜头保形象的正确链路是 `角色节点 → 每镜关键帧生图 → 图生视频`（同一张卡的图 + 同一句描述喂给每个关键帧，再让视频以关键帧为首帧）
- **参考图节点**：右键菜单「参考图节点」，一张卡装 1~N 张图，入口都在卡片底部——`+ 从画廊挑`（历史成品，点缩略图加入 / 再点移出）、`+ 本地图`（选 PNG / JPEG / WebP，浏览器读成 base64 交给宿主 `POST /hfsy-studio/api/import` 落进输出目录，返回 rel）、`+ 贴链接`（`http(s)` 直接存，出图 / 跑工具前由宿主下载成本地文件）、`+ 粘贴`（读剪贴板：截图 / 复制的图同样走 `/import` 落盘，剪贴板里只有一条 `http(s)` 链接时直接当链接存；也可以**选中节点后按 `Ctrl/Cmd+V`**，焦点在输入框里时不抢）、`+ 角色图`（把角色卡的参考图整组抄过来）。它和角色节点一样**不接上游、只往下游喂**：连到生图 / 视频 / 工具 / 上传节点，这几张图就按连线顺序进参考图（受模型上限约束，超出部分裁掉）。缩略图右上角 `×` 单张移出，右键菜单可「清空参考图」。导出的 `.canvas` 里它降级成 `text` + `hfsyType: "ref"`，图清单写在 text 里，来回导不会丢
- **连线**：选中节点后右侧出现一个圆点，拖到另一个节点就连上（带箭头）；**松手在空白处**会就地弹出「新建」菜单，选一种节点建在当前落点并**自动连回源节点**。连线是**下游的输入**——上游图片自动变成参考图，上游视频自动变成**参考视频**（只有吃参考视频的模型连得上，见下），上游提示词节点的产出自动变成提示词；右键连线删除。**连线只按类型判断，不等上游跑完**：还在「视频渲染中」的视频节点也能先连到下一个视频节点 / 4K 增强，下游的「上游 N」那行会标出「上游生成中 1」，真正缺素材时在点「生成 / 运行」的那一下说明。**上游提示词是「可编辑内容」不是占位符**：它直接铺进下游节点的输入框（蓝字 + 虚线边表示还在跟随上游），改一个字就变成这个节点自己的提示词、不再跟着上游变，**只有真正改动过的那几个字会铺底色**（逐字和上游原文比对，没动的字不上色；底色在「设置 → 画布外观」里可改），行内「恢复跟随上游」可以退回跟随
- **多选**：`Shift` + 点击把节点加进选中集合，`Delete` 一次删掉，工具条「合并分镜」把选中的视频按画面从左到右拼成一条（本机 ffmpeg）
- **一键运行**：工具条最左边的「运行」按**叶子 → 根**的依赖顺序把整块画布跑一遍（详见下面「一键运行」一节）
- **节点**：拖拽移动、点选、`Delete` 删除、双击看大图；悬浮出按钮（收藏 / 作参考图 / 复制 / 看大图 / 移出画布）
- **改大小**：生成器 / 提示词 / 文本节点**右下角有抓手**（悬停或选中时出现），拖一下就能改宽高；提示词输入框在卡片里是弹性的，节点一拉高输入框跟着变高。高度不会低于「预览带 + 内容」的下限，所以不会把图或参数挤没；尺寸跟着画布一起存进 `localStorage`
- **文本节点**：双击就地编辑，`Esc` 或点别处结束
- **复制**：节点上的 `⧉`、右键菜单，或选中后 `Ctrl/Cmd+D`
- **导入 / 导出**：工具条「导出 .canvas」存成标准 JSON Canvas（Obsidian 能直接打开）；画布菜单「导入 .canvas」把文件读成一块新画布，来回导不会丢生成器节点和连线；工具条「导入最新」把历史里还没上当前画布的成品一次搬上来（最多 12 个）
- **持久化**：全部画布存在 `localStorage['dsh-hfsy-studio:canvases:v2']`，停手 400ms 落盘；老版本的单画布 key 会自动迁移成「画布 1」

> 画布上**没有常显的生成面板**：提示词、模型、数量这些都在各自的节点里改，画布本身只留视口工具条。

节点类型一览：

| 类型 | JSON Canvas `type` | 干什么 |
|---|---|---|
| 图片 / 视频成品 | `file` | 落盘结果的展示节点，带收藏 / 参考图 / 看大图 |
| 文本 | `text` | 随手记，双击编辑 |
| 生图 / 视频节点 | `generator` | 自带提示词与参数，可反复重跑，出图直接长在节点上 |
| 优化提示词 | `prompt` | 调对话模型把一句话扩写成成型提示词，可选 10 套预设 |
| 角色节点 | `character` | 角色卡数据源：连到生图 / 视频节点就把参考图和外貌描述一起带上，一个节点喂多个镜头 |
| 参考图节点 | `ref` | 参考图数据源：手里放 1~N 张图（画廊成品 / 本地文件 / 公网链接 / 剪贴板粘贴 / 角色卡），连到生图、视频、工具、上传节点就自动当参考图 |

### 优化提示词的预设

预设文案在宿主 `index.js` 的 `OPTIMIZE_PRESETS`，客户端只传 id，改文案不用动前端。
结构参考了 [SOLO-Skill 的提示词模板](https://github.com/ChaseToDream/SOLO-Skill/blob/main/image-prompt-reverse/references/prompt-templates.md)（主体 → 特征 → 环境 → 光照 → 风格 → 技术）
和 [Cinematic-prompt-master](https://github.com/ngaitom928/Cinematic-prompt-master)（运镜要有动机、可连续、收尾景别明确）。

| id | 名称 | 类型 | 侧重 |
|---|---|---|---|
| `general` | 通用优化 | 图 | 主体 / 特征 / 构图 / 环境 / 光线 / 风格 / 配色（默认） |
| `portrait` | 人像摄影 | 图 | 焦段、外貌、布光方式、虚化、色彩调性 |
| `character` | 游戏角色 | 图 | 体型比例、装备材质、主色+点缀、剪影识别度、三视图 |
| `scene` | 场景概念 | 图 | 前中后景、建筑形制、光源色温、体积光、纵深 |
| `anime` | 二次元插画 | 图 | 角色外观、表情动作、光影处理、配色、画风 |
| `product` | 产品静物 | 图 | 材质表面、主辅轮廓三光、背景台面、角度景深 |
| `icon` | 图标道具 | 图 | 单体几何化、描边、纯色背景、小尺寸可辨识 |
| `video` | 视频通用 | 视频 | 主体动作、镜头运动、景别变化、光线、节奏 |
| `cinematic` | 电影感运镜 | 视频 | 有动机的连续运镜、遮挡/甩镜转场、微表情、收尾景别 |
| `storyboard` | 分镜脚本 | 视频 | 拆成 2~6 个镜头，输出 `{"shots":[{title,prompt,duration}]}` JSON |

> `storyboard` 的输出是**镜头表**，提示词节点上会出现「拆成 N 个分镜节点」：一键建出 N 个视频节点（每个自带提示词和时长）并连回提示词节点，逐镜生成后选中它们点「合并分镜」就拼成一条。

### 分镜 / 参考视频 / 多分镜融合

| 能力 | 怎么做 | 限制 |
|---|---|---|
| 分镜 | 提示词节点选「分镜脚本」→ 优化 → 「拆成 N 个分镜节点」 | 镜头数 2~6，总时长按模型上限；单次生成内的多镜头仍靠提示词里的分镜语法 |
| 参考视频 | 把视频成品节点（或视频生成器节点）连到视频生成节点；创作页「视频」模式也能挑参考视频 | 只有 `sd-2*` / `sd-2.5*` / `wan-3.0*` / `Doubao-Seedance` 吃视频；`Sora2`、`minimax-h3` **连不上**。单条 3–10s、总时长 ≤15s、≤200MB、MP4/MOV，且必须是公网 URL（本地文件自动传图床）。`sd-2*` 传了视频还必须配至少一张图 |
| 视频合成（画布节点） | 右键 →「处理」→「视频合成」，把视频节点连进来（可多条） | 多入单出。顺序就是连线顺序（卡片上 `↑ ↓` 调），可选硬切 / 淡入淡出 / 溶解 / 左滑 / 圆形展开 / 左擦除、交叠 0.3 / 0.5 / 1s、输出跟第一段或 720p / 1080p。转场会先把每段归一化再 `xfade` + `acrossfade`，没音轨自动补静音；一条以上才给跑，上游在渲染会提示等待。**本机 ffmpeg，不花钱** |
| 多分镜融合 | `Shift` 多选几条视频 → 工具条「合并分镜」 | 本机要有 `ffmpeg`（没有会明确报错）。先试 `-c copy`，编码不一致时退回 H.264 重编码；结果落盘并进历史，可直接上画布。**要转场就用画布上的「视频合成」节点** |
| 上传节点 | **把图片 / 视频节点连到视频节点时会自动串一个**（素材 → 上传 → 视频）；节点上有「立即上传」按钮，也可以等生成时自动传 | 勾选状态就是「有没有这个节点」：取消勾选会摘掉它并恢复直连，之后再连线也不会自动加。**不生成就不上传**：点「生成」跑到这一步才把本地素材换成公网链接（`POST /refs/upload`），链接记在节点上，源素材没变就复用。**上游图片重新生成过**（`output.rel` 变了）会自动退回「未上传」并提示重新传；手动上传成功会把下游那条「必须是公网 URL」的红字清掉 |

**模型匹配是硬性的**：宿主把中转 `/api/docs` 里的 `images` / `videos` 参数抠成 `limits.videoCaps` 发给页面，画布拖线、创作页选片、`/generate` 提交、`generate_video` 工具四处共用同一份能力表——中转不支持的模型，连线阶段就接不上，不会等到提交才炸。

### 生成中的状态 / 取消 / 结果绑定

| 规则 | 行为 |
|---|---|
| 状态 | 点「生成」立刻变「生成中」并禁用按钮；拿到任务号后按宿主回写的阶段显示（请求中转 / 下载第 1/2 张 / 视频渲染中 · 耗时） |
| 取消 | 跑起来后节点上出现「取消生成」→ 点一下先弹「确定取消 / 继续等」→ 确认后才 `POST /jobs/:id` 中止；取消完留一行「已取消」，按钮立刻恢复 |
| 结果绑定 | 节点永远绑**最后一次点击生成**的结果：再点一次，新任务的第一张顶掉旧产出（旧的仍在历史 / 画廊里），一次出多张时多出来的照旧摆到右边 |

工具节点（4K / 插帧 / 抠图 / 拆分）共用同一套：跑的时候按钮禁用 + 显示「处理中」，**实际活儿跑在宿主后台任务里**（带 `background: true` 提交，立刻拿 `jobId`），所以切标签 / 切画布 / 刷新都不会打断；取消会 `POST /jobs/:id` 把任务标成已取消（宿主那边的 ffmpeg / python 可能还在算，算完照样进历史）。

**每个节点都记用时**：生成器在认领产出时把历史里的 `durationMs` 落到节点上（并行跑多个模型取最慢的那个），工具节点 / 合成节点用宿主 `/tool`、`/merge` 回包里的 `durationMs`，因此任务表被清空、甚至重启后，节点上仍然显示「完成 · 12.3s」。跑的过程中显示「处理中… · 4.2s」并按秒走动（工具节点没有轮询，靠一个只在有工具在跑时才开的 1 秒计时器推重渲染）。一分钟内保留一位小数，再长写「2 分 41 秒」。

**「处理中」不会永远挂着，也不会因为切走就中断**：工具 / 合成节点改成**宿主后台任务**——客户端带 `background: true` 提交，宿主立刻回 `202 + jobId`，活儿在后台跑完写进任务表（`/state` 的 `jobs`），结果挂在 `job.results[0]`、历史条目带 `jobId`。所以切标签、切画布、刷新、甚至重开宿主窗口，回来时节点只要还记着 `toolJobId` 就能把结果认领回来（任务表被 prune 掉就从历史里按 `jobId` 回捞）。老宿主没有后台模式时仍走同步回包，行为不变。

判「中断」必须同时满足三个条件，少一个都会把正在跑的任务误杀（踩过一次：刷新后第一帧 `/state` 还没回来，`jobs` 是空数组，当场把一个还剩两分钟的插帧判成中断）：① `/state` 已经拉到过（`stateLoaded`）；② 任务表里没有、历史里也没有同 `jobId` / `runId` 的条目；③ 这种「找不到」**连续**过了 60s（节点上记 `jobMissingAt`，单帧空快照不算，重跑会重置）。满足才变「失败 + 上次运行被中断了…先去画廊 / 历史看一眼，没有再重跑」。

**`runId`（运行号）是关键**：点「运行」时客户端先生成一个 `run-xxx` 写进节点（**发请求之前**），并随请求发给宿主，宿主把它记在任务上、也写进历史条目（`/state` 的 `jobs[].runId`）。这样即使 202 响应丢了（点完立刻切走 / 关面板 / 刷新，那次 patch 没落盘），回来时节点上还有 `runId`，一两次轮询就能在任务表里把任务认回来、补上 `jobId`，然后照常等结果——这条是踩了第二次才补的：那次的节点只剩 `submitting: true`，没有 `jobId`，90 秒后被僵尸规则判了中断，而宿主那边插帧其实在 3 分钟后正常跑完了。另外画布落盘是 400ms 防抖，组件卸载时会补写一次，避免刚点运行就切走时连 `runId` 都没存下来。

> 刚提交、轮询还没把任务带回来的那一小段也算「生成中」——否则节点上还挂着上次的产出，会误显示成「完成」，第二次点还会重复提交。

### 多模型并行（生图 / 视频节点）

同一个提示词，一次让几个模型各出一份，挑一个最好的继续往下做。节点上的「多模型并行」开关打开后，单模型下拉变成一张**模型清单**：每行一个模型，`−` 删掉这一行，`+ 加一个模型` 补一行（最多 4 个，受可用模型数量限制）。点一次「生成」= 清单里每个模型各提交一次，提示词 / 参考图 / 张数 / 时长全部相同。

对用户来说是一次点击；**真正同时跑几个由宿主决定**，不是无脑并发（`index.js` 的 `pump()`）：

| 层 | 规则 |
|---|---|
| 排队，不拒绝 | 槽位满了不进 429，而是进 FIFO 队列，有任务收尾就自动补位（`/state.concurrency` 能读到 `running / queued / perModel / serial`） |
| 全局槽位 | `maxConcurrent`（默认 4） |
| 单模型槽位 | `concurrency.models[模型]`，没单独配就用 `concurrency.default`（默认 2）；比如中转只允许海螺串行就写 `minimax-h3: 1` |
| 限流自适应 | 中转回 429 / `concurrent` / `busy` / `rate limit` 时，把这个模型记成串行，任务**放回队列重试一次**，不会把整批并行任务烧掉 |
| 排队上限 | `concurrency.maxQueue`（默认 24），超了才拒绝新请求 |

产出的去向：

- 第一个回来的产出挂在节点上，其余每个各占一个成品节点，摆在右边。
- 状态条按整批报：「生成中 0/2 · 排队 1」→「完成 2/2」，进度条四种状态不变。
- 花费按模型分桶：`本次` = 这次清单里每个模型各算一笔再加起来，`累计` 仍是这个节点所有任务的总和。

> 关掉开关只是不并行，清单会留着；下次打开还是上次那组模型。

### 一键运行（叶子 → 根）

工具条最左边那颗「运行」把整块画布按依赖顺序跑一遍，不用一个一个点。

- **顺序**：对节点和连线做拓扑排序，从最上游的「叶子」（素材 / 文本 / 提示词 / 角色这些不产出的节点）排到最下游的「根」（最终的图 / 视频 / 工具产物）。同层按「上 → 下、左 → 右」排，顺序稳定；顺序只由连线决定，跟节点摆在哪无关。
- **推进**：一次只放走「上游都已经出结果」的那批——生图 / 视频节点等的是任务的**产出落盘**（不是「任务成功」），工具节点等的是它自己的 `status: done`。所以 `生图 → 4K → 视频` 这种链会自然地一级一级跑，下游吃的一定是上游刚出的那张。
- **跳过**：已经有结果的节点不重跑（一键运行是用来补齐的，不该无条件再烧一遍钱）。全都跑完了再点，只会提示「所有节点都已有结果」，不发任何请求。
- **同层并行**：同一层的多个节点一起放出去，实际同时跑几个还是宿主那套队列（全局槽位 + 单模型上限 + 429 降级）说了算。
- **失败即停**：任何节点失败就停在这一层，提示里点名是哪个节点/模型；下游不会硬跑出一片红。已经跑完的节点保留产出，修完再点「运行」会从缺的那几个接着跑。
- **中途停下**：运行中按钮变成「运行中 3/7」的进度，再点一次就停下——只是不再放新的节点，已经在跑的任务不会被取消（要取消去节点上点「取消生成」）。

### 工具节点（4K / 插帧 / 抠图 / 拆分）

右键画布「新建」菜单是**悬停展开的二级菜单**：一级是「生成 / 处理 / 图像」，鼠标移上去右侧浮出子项（触摸屏点一下也展开），位置按被悬停那一行实时量出来，所以菜单自己滚动时也不会飘。

- 生成：生图节点 / 视频节点 / 角色动画
- 处理：4K 增强 / 插帧 / 透明
- 图像：UI 抠图 / UI 拆分 / Spine 拆分

工具节点吃一个上游素材，产出类型**跟着输入走**，可以继续往下接。

**类型是推出来的，不是选出来的**（`client.js` 里的 `TOOL_SPECS.accepts / emits` + `mediaKindOf / pickToolInput`）：

- 每个工具声明自己认什么（`accepts`）和出什么（`emits`，`'same'` = 跟输入同类型）。4K 增强 / 抠图 / 透明是 `image|video → same`，插帧是 `video → video`，UI 拆分 / Spine 拆分是 `image → image`。
- 卡片上常显 `输入 · 视频 → 输出 · 视频` 两颗标；上游还没出结果时标成「上游生成中」，点「运行」会明确说「等它出结果」，不会误报「先连一个节点」。
- **视频进来 4K 增强，出去就是视频**（`kind: 'video'`，`<video>` 预览）；下游视频节点能直接把它当参考视频接上，不再被当成图片。
- **预览一定要画出来**：工具 / 合成卡片的 `<video>` 只写 `preload="metadata"` 时，浏览器经常只留一个空框（画廊和生成器节点早就有 `showFirstFrame`，这两个卡片以前漏了）——现在统一在 `loadedmetadata` 时把 `currentTime` 推到 0.05 逼出首帧。右下角还会标 `7680×4388 · 9.8s · 97 MB`，让「产出到底绑上没有」一眼可见。
- **悬浮就播**：视频节点、生成器产出、工具 / 合成产出四处都是「鼠标移上去播放、移出暂停」。`video` 自己是 `pointer-events:none`，所以 `onMouseEnter / onMouseLeave` 挂在外层容器上（`.hs-tool-out` 之前漏了，插帧 / 4K / 合成的产出只能看一张静止帧）。
- 连线在这一层只看**类型**，不看上游跑到哪一步：还在「视频渲染中」的节点也能先连上去（见「连线」一节），真正缺素材的报错留到点「生成 / 运行」的时候说。
- 类型对不上会在连线这一下就拦掉并说明原因（例如图片拖进插帧）。

| 节点 | 模式 | 现在实际做什么 |
|---|---|---|
| 4K 增强 | Python | 图片：PIL LANCZOS 放大到长边 2160 / 3840 / 7680 + 轻度锐化；视频：`ffmpeg scale=…:flags=lanczos,unsharp` 重编码。**是确定性放大，不是 AI 超分** |
| 插帧 | Python | `ffmpeg minterpolate`（运动估计），24 → 30 / 60 / 120fps。先 `ffprobe` 读源帧率：目标不高于源直接拒绝并说清楚（不然只是慢慢丢帧）；奇数宽高先 `pad` 成偶数（`libx264 + yuv420p` 会拒收奇数尺寸，否则报出来只有「Conversion failed!」）；音频统一转 AAC，避免源音频是 pcm / opus 时写到一半才炸。**超过 1080p 的素材先在 1080p 上做运动估计、再缩回原尺寸**：`mci` 要给每帧分配多份全尺寸缓冲，7680×4388 实测直接 `-12 Cannot allocate memory`（报出来只有一句 `Conversion failed!`），4K 也要 1 分钟 / 秒素材。不到 2 帧的片段直接拒绝（插不出中间的帧） |
| 视频合成 | Python | **唯一的多入工具**（`multi: 20`）：上游视频按连线顺序拼成一条，`↑ ↓` 调顺序、`×` 把某条摘出去。衔接方式：硬切（`concat` + `-c copy`，最快）/ 淡入淡出 / 溶解 / 左滑 / 圆形展开 / 左擦除；交叠 0.3 / 0.5 / 1s；输出画幅跟第一段或 720p / 1080p，统一 30fps。转场走 `xfade` + `acrossfade`，**先逐段归一化**（等比缩 + 补黑边 + 统一帧率 / SAR / AAC），没音轨的自动补静音，否则 `acrossfade` 会直接失败。产出的**宽高会写进历史条目**（`composeWithTransition` 本来就算出来了，以前在两个分支里都被丢掉，节点上连画幅都看不到）；硬切分支还会补探一次时长，不再写死 0 |
| 透明 | Python | 图片：`rembg`（u2net）抠出 RGBA PNG；视频：`colorkey` + ProRes 4444 出带 alpha 的 mov |
| UI 抠图 | Python / AI | Python 同上；**AI 模式还没接**（中转没有输出透明通道的模型） |
| UI 拆分 | Python / AI | 按 alpha（没有 alpha 就按四角底色）找连通块，一块一个 PNG，节点上标「拆出 N 块」；**AI 模式还没接** |
| Spine 拆分 | AI | **还没接**：要部件分割模型（头 / 身 / 四肢），本机和中转都没有 |
| 角色动画 | — | 本质是「首帧参考 + 固定镜头」的视频节点，预填了角色动画提示词，直接走视频生成那条链路 |

接口：

```bash
POST /hfsy-studio/api/tool
# {"tool":"upscale4k","mode":"py","rel":"2026-11-20/a.png","params":{"longSide":3840}}
# → {"ok":true,"entry":{…同历史条目，工具结果会直接进历史}}

# 后台模式（界面用的就是这条）：立刻受理，活儿在任务表里跑
POST /hfsy-studio/api/tool  {"tool":"interp",…,"background":true}
# → 202 {"ok":true,"jobId":"job-xxx","accepted":true}
# 之后 GET /state → jobs[] 里那条 status 从 running 变 succeeded，结果在 results[0]
POST /hfsy-studio/api/merge {"rels":[…],"background":true}   # 合成同样支持
POST /hfsy-studio/api/jobs/<jobId>                           # 取消（工具任务直接标已取消）
```

没接的能力一律返回 400 + 原因（例如「AI 模式还没接：中转目前没有超分 / 插帧 / 视觉拆分模型」），不会假装跑成功。

> 本机 ffmpeg 跑挂了，报错会把**真正的原因**带回来（`moov atom not found`、`Invalid data found when processing input`、`not divisible by 2`、`Permission denied`…），而不是只留 ffmpeg 的收尾句「Conversion failed!」——那句谁也定位不了问题。进度行（`frame= …`）和收尾行会被过滤掉。卡片上最多显示三行，悬停看完整原因。

> 目前**不能上传本地图片**：宿主侧还没有接收文件的接口。要的话得先加一个 `/upload` 路由，把图落到输出目录再按 `rel` 引用。

画布内核的视口数学参考 [xiaoiver/infinite-canvas-tutorial](https://github.com/xiaoiver/infinite-canvas-tutorial)（MIT）自己实现，
没有引入任何运行时依赖——这个插件是手写 plain JS、没有构建步骤，装不了 npm 包。
节点数据格式遵循 [obsidianmd/jsoncanvas](https://github.com/obsidianmd/jsoncanvas)（MIT）：

```json
{
  "nodes": [
    { "id": "node-xxx", "type": "file", "file": "2026-11-19/1200-abcd-猫-1.png",
      "x": 0, "y": 0, "width": 320, "height": 320,
      "hfsy": { "historyId": "xxx", "kind": "image", "prompt": "一只猫", "model": "gpt-image-2" } }
  ],
  "edges": []
}
```

`hfsy` 是本插件自己的扩展字段，标准 .canvas 读取器会忽略它。

## 给模型用的工具

开启「自动注册为生图 / 生视频工具」后，宿主里的模型会看到三个工具：

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `generate_image` | `prompt`（必填）、`resolution`、`model`、`count`、`format`、`references`、`folder` | `resolution` 可以填设置里的预设名/id，也可以直接写 `1024x1024`；`references` 是相对输出目录的图片路径，带参考就走 `/images/edits` |
| `generate_video` | `prompt`（必填）、`model`、`resolution`(480p/720p/1080p)、`duration`、`references`、`videos`、`folder` | 走 `/video/create` + `/video/query`，1~3 分钟出片；时长按模型区间夹。`references` 是图片路径（或公网 URL），`videos` 是参考视频路径（或公网 URL），都按模型能力校验，不支持的直接报错 |
| `hfsy_canvas` | `name`（必填）、`nodes`（必填）、`edges` | 把一条画布流程存成模板（`nodes` 里写 `{id, type, x, y, text?, file?, hfsy?}`），存完在画布页「从模板新建」里就能选 |

三者都会：落盘到输出目录 → 记进历史（本机工具带 `tool: 'upscale4k' | 'interp' | 'matte' | 'alpha' | 'split'`，中转 AI 调用带 `source: 'tool'`）→ 画廊按分类落到「4K 增强」或「处理结果」栏，返回值里带绝对路径、尺寸、体积和耗时。`hfsy_canvas` 不产出文件，只写模板（`canvases.json`）。

## 对话里直接 @ 出来

`<输出目录>/指令/` 下有 `生图.md`、`生视频.md`、`画布.md` 三张指令卡，会以候选形式出现在 DSH 的 `@` 菜单最前面：

- `@生图` + 一句描述 → 模型读到卡里的参数规则，直接调 `generate_image` 出图；
- `@生视频` + 一句镜头 → 调 `generate_video`，时长/参考图限制都写在卡里；
- `@画布` + 一句流程描述 → 调 `hfsy_canvas` 生成模板，再去画布页「从模板新建」。

DSH 的 `@` 只插入**路径**（官方说明：文件内容留给 `read` 工具），所以模型会先读一次这张卡再调工具，不会把整张卡塞进每条消息。

**项目归属**：工具调用会把当前会话的工作目录记进历史条目的 `project`，画廊据此按项目分组；`folder` 是项目内的子目录名，留空就落在「未分类」。工作台里手动点的生成没有会话，归到「工作台」这一组。

## 画廊的分类展示

画廊默认**按类型分栏**，不再把图片、视频、4K、工具产出混在一个平铺网格里：

| 分组维度 | 分栏 |
| --- | --- |
| 类型（默认） | 视频 / 图片 / 4K 增强 / 处理结果，每组一个标题条 + 条目数，空组不占位 |
| 日期 | 今天 / 昨天 / 具体日期（`YYYY-MM-DD`），新的在前 |
| 项目 | 工作台 + 每个会话工作目录（项目名取目录名） |

- 分组维度用画廊顶部「分组：类型 / 日期 / 项目」三个胶囊切换，和下面的页面筛选（全部 / 图片 / 视频 / 4K / 处理）**互不影响**：先筛后分栏。
- 分类口径只有一处 `galleryKindOf()`：4K（`upscale4k` 或中转 `upscale`）→ 其它工具 → 视频 → 图片，一个条目只落一个桶。筛选、分栏、磁贴标签全用它，所以不会再出现「4K 页签是空的」（旧实现比的是 `entry.tool === 'upscale'`，而本机 4K 记的是 `upscale4k`）。
- 磁贴左上角的标跟着分类走：普通条目 `IMAGE` / `VIDEO`，4K 条目 `IMAGE 4K` / `VIDEO 4K`。
- 工具条目的标题不再是服务端拼的 `upscale4k 2026-11-23/xxx.png`，换成「工具名 · 文件名」（`4K 增强 · u1.png`、`插帧 · t1.mp4`）。

## 画廊的项目与子目录

画廊顶部多两行筛选：

| 行 | 内容 |
| --- | --- |
| 项目 | 「全部项目」+ 每个项目一组（项目名取目录名，悬停看完整路径），后面跟条目数 |
| 子目录 | 只在选中某个项目后出现：「全部」/「未分类」/ 已建的子目录 + 「新建子目录」 |

选中项目后，每张成品多一个「归档」按钮，填个名字就把它挪到该项目的某个子目录；条目下方会标出 `▸ 子目录名`。子目录是**画廊里的逻辑分类**，不搬磁盘文件——历史里的 `rel` 保持不变，画布节点、收藏、角色引用都不会失效。

接口：

```bash
POST /hfsy-studio/api/library/folder   # {"project":"","action":"create|rename|delete","name":"角色","next":"主角"}
POST /hfsy-studio/api/library/move     # {"ids":["job-xxx-1"],"folder":"角色"}
GET  /hfsy-studio/api/canvases         # 画布模板列表（带完整 nodes/edges，客户端点一下就能建画布）
POST /hfsy-studio/api/canvases         # {"action":"save","name":"文生图 → 4K","doc":{nodes,edges}} / {"action":"delete","id":"tpl-x"}
```

子目录登记表存在 `<outputDir>/projects.json`，条目归属存在历史条目的 `project` / `folder` 字段里。

## 素材与 @ 引用

「素材」页就是原来的收藏夹，加了分类：

| 分类 | 说明 |
| --- | --- |
| 角色 / 场景 / 道具 / 风格 / 其他 | 每张素材卡片下面一个下拉，改完立刻落盘；页头可以按分类筛 |
| 设为角色 | 一键把这张素材存成角色（名字 + 参考图），之后在创作页勾选角色就能复用形象 |
| 改名字 | 素材名就是 @ 菜单里显示的名字，也是 `library/` 里那份链接的文件名 |

@ 引用的实现：插件的宿主侧挂在 `ctx.fileReferences` 上，把素材和角色并进候选列表（原有工作目录搜索不动），所以 DSH 对话里打 `@` 就能选到。选中后插进对话的是真实文件路径，模型用 `read` 打开就是这张图。

素材在磁盘上有一份「好名字」的副本：

```
<outputDir>/library/<分类>/<素材名>.<ext>
```

同卷优先用硬链接（不占空间），跨卷退化成复制。改分类 / 改名会把旧链接删掉再建新的；取消收藏会删掉链接。

接口：

```bash
POST /hfsy-studio/api/favorites/add   # {"rel":"2026-11-19/x.png","name":"小红","type":"character"}
POST /hfsy-studio/api/favorites/set   # {"id":"fav-xxx","type":"prop"} 或 {"id":"fav-xxx","name":"小红"}
```

`type` 只认 `character` / `scene` / `prop` / `style` / `other`，写别的会退回 `other`。

**队列语义**：请求里没指定 `model` 时，按设置页的队列从上到下试，前一个失败了（且还没落盘）就换下一个；指定了 `model` 就只用它。

**分辨率预设**：`{ id, label, size, model }`，`model` 留空表示跟随队列第一个；预设里写死的模型会覆盖队列（比如 4K 预设固定走 `gpt-image-2pro-4k`）。

**画布外观**：`editPromptBg` 是「手动改过的那几个字」在画布上的底色（`#rrggbb`，留空 = 跟随主题）。逐字和上游原文做 LCS 比对，只给改动过的字上色；整段还在跟随上游时用品牌蓝 + 虚线边。

设置存在 `<outputDir>/settings.json`，也可以用接口改：

```bash
GET  /hfsy-studio/api/settings                     # 读
POST /hfsy-studio/api/settings                     # 改（可只传要改的字段）
     {"autoTool": true, "recordToolCalls": true,
      "imageQueue": ["gpt-image-2", "gpt-image-2pro"],
      "videoQueue": ["sd-2-fast-480"],
      "editPromptBg": "#ffe9c7",
      "resolutions": [{"id":"square","label":"1:1 · 1024","size":"1024x1024","model":""}]}
```

队列里的模型必须出现在 `cordis.patch.yml` 的 `imageModels` / `videoModels` 里，否则接口直接 400。

画布上的上传节点用的两个图床接口：

```bash
POST /hfsy-studio/api/refs/probe     # 自检：拿 1x1 PNG 走一遍上传，返回拿到的公网链接
POST /hfsy-studio/api/refs/upload    # {"images":["2026-11-20/a.png"],"videos":[]}
                                     # → {"ok":true,"images":["https://…/a.png"],"videos":[]}
```

参考图节点的本地图入口（浏览器把文件读成 base64 传上来，宿主只认 PNG / JPEG / WebP，单张 ≤ 12MB）：

```bash
POST /hfsy-studio/api/import         # {"name":"cat.png","data":"data:image/png;base64,…"}
                                     # → {"ok":true,"rel":"2026-11-25/160642-import-cat-ab12.png","width":…,"height":…}
```

> 手动导入的图**不写历史**：它只是素材，不进画廊、不算花费。参考图节点里存 `http(s)` 链接时，出图 / 跑工具前会先下载成 `ref-<内容哈希>.<ext>` 落在当天的输出目录里。

## 界面结构

```
┌ 侧栏导航 ─┬ 页头（视图标题 · 刷新 · 密钥 · 输出目录）
│ 画布      │
│ 创作      │   画布页：无限画布 + 底部生成面板 + 右下工具条
│ 画廊      │   创作页：[参数卡] [最新结果 + 概览]
│ 收藏      │   其它页：单卡 + 页签筛选
│ 角色      │
│ 工具      │
└───────────┴ 底部：成品数 / 收藏 / 角色 / 密钥状态
```

## 它能做什么

| 能力 | 说明 |
| --- | --- |
| 自动调用 | 插件会把 `generate_image` / `generate_video` 注册给模型：DSH 里要出图出片时直接走这里的配置，不用模型自己拼请求 |
| 设置页 | 开关（是否自动注册工具 / 是否把调用记进历史）、模型队列顺序（失败自动换下一个）、分辨率预设（名字 → 尺寸 → 模型）都在这里改 |
| 调用记录 | 工具产出的文件带 `tool` 标记，画廊归到「处理结果」一栏（4K 单独一栏），和手动的作品分开看 |
| 三栏工作台 | 左侧竖向导航 + 页头操作区 + 内容卡片；创作页是「参数卡 | 任务/结果」双栏，卡片 20px 圆角、留白 20px，不再挤成一列 |
| 画布模板 | 画布菜单 →「存为模板」把当前流程存起来（只存节点、连线、参数，跑过的任务和产出不入模板）；「从模板新建」一键开一张新画布。模板存在 `<输出目录>/canvases.json`，对话里 `@画布` 让模型生成的流程也进这个列表 |
| 模式页签 | 创作页顶部三档：文生图 / 参考图 / 视频，切换即换整套参数（视频换成时长 + 清晰度） |
| 分类画廊 | 画廊页顶部四档筛选（全部 / 图片 / 视频 / 4K / 处理）+ 按类型 / 日期 / 项目分栏展示，独立成页，不再塞在右栏 |
| 参数面板 | 模型（下拉里直接带单价）、提示词（Ctrl+Enter 生成）、尺寸预设 / 自定义 WxH、质量、数量、格式；视频走时长 + 清晰度 |
| 结果画廊 | 本次任务进度（阶段 + 计时 + 取消）、成品瀑布流、点开灯箱、下载、复制落盘路径、删除记录 |
| 失败可见 | 失败/取消的任务停在「失败 / 已取消」区，原样显示中转返回的错误，可手动关闭 |
| 本地落盘 | 默认 `hfsy-output/<日期>/<时分秒>-<id>-<提示词>.png`，历史写在 `hfsy-output/history.json` |
| 历史持久 | 重启 DSH 后历史仍在（磁盘文件 + history.json 双份） |
| 素材（原「收藏」） | 画廊里点 ☆ 收进素材库，可按收藏夹分组，也可以按分类（角色 / 场景 / 道具 / 风格 / 其他）筛；每张素材能改名、一键「设为角色」 |
| 在对话里 @ 出来 | 素材和角色会挂进 DSH 的 @ 菜单：输入 `@小红` 就能选到，插进对话的是真实文件路径，模型可以直接读图。素材在 `<outputDir>/library/<分类>/<名字>.<ext>` 有一份同内容的硬链接（跨卷退化成复制），@ 菜单里显示的就是这个名字 |
| 参考图 / 图生图 | 从历史或收藏挑最多 4 张参考图，带参考时自动走 `/images/edits`（multipart），不再走纯文生图 |
| 角色库 | 把当前参考图存成角色（名字 + 外貌描述），下次勾选角色即可复用同一形象，描述会自动写进提示词 |
| 画布角色节点 | 右键画布「角色节点」把角色卡搬到画布上当数据源：连线到生图 / 视频节点后，卡片上的参考图**自动进参考图**、外貌描述**自动拼进提示词**；一个角色节点可以连多个镜头。节点上留了卡片快照，卡片被删也不会变成空白（标「角色卡已删除」） |
| 工具库 | 只保留「4K 增强」：选一张图，用 `gpt-image-2pro-4k` 放大到 3840×2160 / 2160×3840 |
| 价格展示 | 自动读中转的 `/api/pricing`：下拉里每个模型带单价，选中后显示「$0.75/秒 · 5s ≈ $3.75」，生成按钮也带本次预计花费 |
| 两种计费方式 | `price_per_second_display=true` 的按秒算（豆包 Seedance、万相），`false` 的是**整条计价**（海螺 minimax-h3 `$0.80/条`）——后者不管多少秒都只收一次，界面写「/ 条」而不是「/ 秒」 |
| 时长按模型夹 | 区间不是写死的，而是从中转文档里读出来的（见下一行）。目前实测：`sd-2-fast-*` **5~15s**、`sd-2.5-*` **4~30s**、`wan-3.0-*` **2~30s**、`minimax-h3` **5~15s**。界面下拉只给合法值，宿主提交前再夹一次，越界不会打出去白花钱 |
| 约束自动识别 | 宿主拉中转公开的 `/api/docs`，把每个模型的 `requestParams` 抠成结构化约束：时长区间、至少要几张图、最多几张、可选分辨率、提示词上限、比例。节点上会显示成一行「5~15s · 需 ≥1 图 ≤9 · 720p · 提示词 ≤ 7000」，下拉只给合法值；对不上文档的模型名交给对话模型（`optimizer` 配的那个）去认，认完落盘到 `model-specs.json`，12 小时或点「刷新」时重算。代码里只剩一层兜底，不再靠模型名写死 |
| 海螺要带图 | `minimax-h3` 文档要求「必须至少上传一张图片」，没连图时节点上那一行变红、点生成直接报错，不会白跑一次 |
| 视频可出片 | 走中转的 `/video/create` + `/video/query`，按秒或按条计费，2~5 分钟出片，成品落盘 mp4 并可在工作台里播放 |
| 视频参考图 | 连线把图片喂给视频节点时会真的带上：豆包 Seedance 走原生 `content[]`（`image_url` + `role: reference_image`，提示词里自动补 `@image1`），万相 / 海螺走 `images[]` + `orientation`。**中转只认公网 URL、明确不支持 base64**，所以本地图会先传到中转图床再把链接交出去——在「设置 → 参考图图床」里填控制台 `access_token` 即可（`refHostUrl` 留空就用中转自带的 `/pg/creative-center/image-upload`）；已经是 `http(s)` 链接的参考图直接透传 |
| 视频参考视频 | 同理，上游视频会进 `videos[]`（万相 / 海螺风格）或 `content[].video_url` + `role: reference_video`（Seedance 风格），提示词里补 `@视频1` / `@video1`；本地 mp4 也先传图床。**中转不支持的模型（Sora2、minimax-h3）在连线阶段就接不上**，不会提交后才报错 |
| 分镜脚本 | 优化提示词的 `storyboard` 预设输出镜头表 JSON，提示词节点上一键「拆成 N 个分镜节点」，每个镜头自带提示词和时长 |
| 多分镜融合 | 工具条「合并分镜」把 `Shift` 多选出来的几条视频按画面顺序用本机 ffmpeg 拼成一条（先 `-c copy`，不行再重编码），结果落盘并进历史；画布上的「视频合成」节点是同一套 ffmpeg 能力，多了转场和顺序调整 |
| 密钥隔离 | 密钥只在宿主进程里解析，浏览器永远拿不到；路由只接受同源请求 |

## 安装

桌面端 profile 由 Electron 独占管理，不能用 CLI 改，所以走界面：

1. 打开 **设置 → 插件 → 安装第三方插件**（添加插件）
2. 填本机目录：`D:\lukezy\deepseek_harness\chat\dsh-hfsy-studio`
3. 装完刷新页面，左侧栏出现「hfsy生图工作台」

> 本地目录安装是**拷贝快照**：以后改了 `index.js` / `client.js`，卸载重装一次才会生效。
> 想在 web profile 里边改边试，可以用 `dsh plugin --profile web add file:<dir>`，再重载页面。

## 配置

改 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里这一行（或直接改本包自带的 `cordis.patch.yml` 后重装）：

```yaml
- id: hfsy-studio
  name: dsh-hfsy-studio
  config:
    baseUrl: https://www.hfsyapi.cn/v1   # OpenAI 兼容根地址，末尾不带 /
    apiKeyEnv: OPENAI_API_KEY            # DSH 凭据名，取不到时回落到同名环境变量
    outputDir: D:/lukezy/deepseek_harness/chat/hfsy-output
    imageModels: [gpt-image-2, gpt-image-2.5, gpt-image-2.6, gpt-image-2pro, gpt-image-2pro-4k]
    videoModels: [sd-2-fast-480, sd-2-fast-720, sd-2.5-480, sd-2.5-720, wan-3.0-480, wan-3.0-720, minimax-h3]
    maxConcurrent: 4                      # 全局并发槽位（满了排队，不拒绝）
    # concurrency:                        # 多模型并行时「真同时跑几个」
    #   default: 2                        #   单个模型的槽位（不填 = 跟 maxConcurrent 一样）
    #   models: { minimax-h3: 1 }         #   单独按住某个模型（中转限流的模型会自动进这里）
    #   maxQueue: 24                      #   排队上限，超了才拒绝新请求
    # requestTimeoutMs: 240000            # 单次请求超时
    # maxRetries: 2                       # 网络 / 429 / 5xx 重试次数
    # videoPollMs: 5000                   # 视频任务轮询间隔
    # videoTimeoutMs: 1800000             # 视频总等待上限（默认 30 分钟）
    # pricingTtlMs: 600000                # 价目表缓存时间，页面「刷新」会强制重拉
    # currencySymbol: $                   # 中转 /api/pricing 的金额单位
    # maxRefs: 4                          # 单次最多几张参考图
    # upscaleModels: [gpt-image-2pro-4k, gpt-image-2pro]   # 工具库「4K 增强」可用模型
    optimizer:                            # 画布「优化提示词」节点用的对话模型
      baseUrl: https://key.elex-tech.com/v1
      apiKeyEnv: ELEX_API_KEY
      model: deepseek-v4.1-flash-1017
      # timeoutMs: 45000
```

视频参考图的图床在**工作台「设置」页**填（存在 `hfsy-output/settings.json`，不进 git）：

| 字段 | 说明 |
| --- | --- |
| `refHostToken` | 图床的访问令牌。hfsy 控制台图床填登录后的 `access_token`（F12 → Application → Local Storage）；自建图床填它自己的令牌。填了才会自动上传本地参考图 |
| `refHostUrl` | 上传地址。留空用 `<baseUrl 的 origin>/pg/creative-center/image-upload` |
| `refHostUser` | 图床的用户 id（hfsy 图床要，自建的可随便填，填了就不会去问 `/api/user/self`） |

留空也能用，但视频节点的参考图必须是 `http(s)` 公网链接；本地图片会直接报错提示，不会白跑一次任务。

配好之后点「设置 → 参考图图床 → **测试上传**」：它会拿一张 1x1 PNG 真走一遍上传，把拿到的公网链接显示出来（不花模型的钱）。

### 自建图床（`deploy/refhost`）

不想依赖中转控制台的 `access_token` 时，可以把参考素材放到自己的机器上。`deploy/refhost/` 里是一套只用标准库的 Python 小服务 + nginx 片段 + systemd unit：

| 文件 | 作用 |
| --- | --- |
| `server.py` | `POST /upload` 收 multipart（字段 `file`），存盘后返回 `{"success":true,"data":{"url":...}}`；`GET /f/<name>` 就是公网链接本身 |
| `nginx-hfsy-refs.conf` | 反代到 `127.0.0.1:8791`，`client_max_body_size 220m`，不改端口也不用额外开防火墙 |
| `hfsy-refs.service` | systemd，令牌放 `/opt/hfsy-refs/token.env`（`chmod 600`） |

部署（以本机在用的腾讯云为例，路径 `/hfsy-refs/`）：

```bash
sudo mkdir -p /opt/hfsy-refs /srv/hfsy-refs/f
sudo cp server.py /opt/hfsy-refs/ && chmod +x /opt/hfsy-refs/server.py
printf 'HFSY_REFS_TOKEN=%s\n' "$(openssl rand -hex 24)" | sudo tee /opt/hfsy-refs/token.env
sudo chmod 600 /opt/hfsy-refs/token.env
sudo cp hfsy-refs.service /etc/systemd/system/ && sudo systemctl enable --now hfsy-refs
sudo cp nginx-hfsy-refs.conf /etc/nginx/snippets/ && \
  sudo sed -i 's|    include snippets/nebula.conf;|&\n    include snippets/hfsy-refs.conf;|' /etc/nginx/sites-enabled/<你的站点>
sudo nginx -t && sudo systemctl reload nginx
```

然后设置里填 `refHostUrl = https://<域名>/hfsy-refs/upload`、`refHostToken = token.env 里那串`、`refHostUser = 0`。

约定（照这个写，别的上传服务也能直接换进来）：`POST` 带 `Authorization: Bearer <token>` 的 `multipart/form-data`，字段名 `file`；返回 JSON 里任意位置有一个 `http(s)` 字符串就会被当成链接（`findPublicUrl` 会自己找）。文件按 sha1 命名、默认保留 3 天，上传时顺手清理过期文件。

> **为什么要单独配 `optimizer`**：hfsy 中转只开了图像 / 视频通道，
> 拿 `gpt-4o-mini`、`deepseek-chat` 去请求 `/chat/completions` 会返回
> `503 No available channel for model ...`。所以改写提示词要另接一个 OpenAI 兼容网关，
> 默认用 dsh 自己在用的 elex 网关。

密钥：DSH 凭据里已有 `OPENAI_API_KEY`（就是 hfsy 的 key）时页头会显示「密钥已就绪 · 来源: file」；没有就显示黄色告警。
「优化提示词」另需 `ELEX_API_KEY`，缺了会在节点上直接提示。

## 接口一览（宿主侧）

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/hfsy-studio/api/state` | 配置、可用模型、价目表、最近任务、历史、统计 |
| POST | `/hfsy-studio/api/pricing/refresh` | 强制重拉中转价目表 |
| POST | `/hfsy-studio/api/specs/refresh` | 重新识别模型约束（读中转 `/api/docs`，认不出的模型交给对话模型）→ `{specs}`，结果落盘到 `model-specs.json` |
| POST | `/hfsy-studio/api/optimize` | 改写提示词 `{prompt, preset}` → `{text, model, preset, kind}`；`preset` 见上表，未知 id 回落到 `general`；走 `optimizer` 配的网关 |
| POST | `/hfsy-studio/api/generate` | 提交任务 `{kind, model, prompt, size, quality, count, format, duration, resolution, refs, videos, characters, tool}`；`refs` 非空即图生图，`videos` 是参考视频（按模型能力校验），`tool: 'upscale'` 走 4K 增强 |
| POST | `/hfsy-studio/api/merge` | 视频合成 `{rels: [相对路径…], transition?, cross?, resolution?, fps?}` → `{entry}`；本机 ffmpeg 拼接（`transition` 为空 = 硬切 concat copy，有值 = 归一化后 xfade），结果落盘并进历史 |
| POST | `/hfsy-studio/api/jobs/<id>` | 取消任务 |
| POST | `/hfsy-studio/api/history/delete` · `/history/clear` | 删一条 / 清空历史（不动磁盘文件） |
| POST | `/hfsy-studio/api/favorites/add` · `/remove` · `/move` · `/folder` | 收藏一张图 / 取消 / 换收藏夹 / 建·改名·删收藏夹 |
| POST | `/hfsy-studio/api/characters/save` · `/delete` | 保存或删除角色（名字 + 描述 + 参考图） |
| GET | `/hfsy-studio/api/models` | 拉中转 `/models` 并按图/视频分类 |
| GET | `/hfsy-studio/api/file?rel=` | 回读落盘文件（限定在 outputDir 内，防路径穿越）；**支持 Range**（`206` + `content-range` + `accept-ranges: bytes`，越界 `416`），8K 一百多 MB 的视频靠它读 moov / 拖时间轴 |
| POST | `/hfsy-studio/api/open-output` | 打开输出目录 |

所有路由都做同源校验（`Origin`/`Sec-Fetch-Site`），跨站请求直接 403。

## 开发与验证

```powershell
node --check index.js
node --check client.js
node test/smoke.mjs               # 状态 / 价目表 / 参数校验 / 路径穿越 / 并发调度，不花钱
node test/smoke.mjs --live        # 真调一次 gpt-image-2 并落盘到 test/output
node test/smoke.mjs --live-video  # 真出一段 4s/480p 视频（sd-2-fast-480），约 2~4 分钟
node test/client.mjs              # 用假 React 跑工厂 + 渲染面板，验证插槽注册
node test/canvas.mjs              # 展开函数组件，验证画布与五种节点的渲染
node test/placement.mjs           # 迷你 React 跑 effect，验证摆放与结果认领
node test/optimize.mjs            # 假上游，验证「优化提示词」路由与预设分流
node test/optimize-live.mjs       # 真网关，把预设挨个跑一遍（花钱）
node test/tool.mjs                # 三个工具的参数校验（参考视频按模型拦）
```

已验证（2026-11-24，一键运行）：

- `placement.mjs`：`素材 → 生图 → 4K` 这条链（工具节点**故意摆在上游左边**，证明顺序来自连线而不是坐标）——点「运行」后只发出 1 个 `/generate`、`/tool` 一次都不发（下游不抢跑），按钮显示「运行中 0/2」；上游产出落盘后仍有一步延迟才轮到下游；`/tool` 拿到的是上游刚出的那张图；全跑完后按钮回「运行」并提示「整条链跑完了」；再点一次不发任何请求、提示「所有节点都已有结果」；上游任务失败时停在那一层（`/tool` 仍为 0）并提示「已停下」。

已验证（2026-11-24，多模型并行）：

- `smoke.mjs`（假中转，三个独立实例）：`maxConcurrent: 1` 时并发提交 3 个视频任务**全部 200 不被拒**，`/state.concurrency` 立刻是 `running: 1 / queued: 2 / perModel['sd-2.5-480']: 1`，排队任务带 `phase: 排队中`，最后 3 个都跑成功；`concurrency.models: {'sd-2.5-480': 1}` 时全局还有 8 个槽位也只跑 1 个、另 1 个排队；假中转对带「限流」的提示词回一次 429（关掉内部重试）后，该模型自动记成串行（`concurrency.serial` 里有它）+ 任务重排，两个任务最后都成功。
- `placement.mjs`：生成节点默认没有并行清单；打开开关默认两行（当前模型 + 队列里另一个）、`+` 加一行（模型用完后加号禁用）、`−` 删掉指定那一行；预计花费是清单里各模型单价之和；点一次生成 → 发 **2 个 `/generate`**、模型不同而提示词与参数完全相同、节点记下两个任务号（`jobId` 仍指第一个）；两个任务的产出回来时第一个挂节点、第二个记 `extras` 并摆到右边、`spent` 按模型分桶、`lastRuns` 两条；状态条按整批显示「0/2 · 排队 1」→「完成 2/2」、进度条 `done`；关掉开关回到单模型下拉。

已验证（2026-11-20，参考视频 / 分镜 / 融合）：

- `smoke.mjs`（假中转）：`/state` 的 `limits.videoCaps` 按文档解析出 `sd-2.5` 视频 ≤10、`sd-2-fast` ≤3、`wan-3.0` ≤5、`minimax-h3` = 0；海螺带 `videos` 直接 400；`sd-2-fast` 只带视频不带图 400；`sd-2.5` 的参考视频进 `content[].video_url`（`role: reference_video`，提示词补 `@video1`）；`wan-3.0` 进 `videos[]`；本地 mp4 先传图床再换成公网链接。
- `smoke.mjs`（本机 ffmpeg 8.1）：两段 1s 纯色片拼成一条，结果落盘、`kind: video`、进历史首条；少于两条 / 文件不存在分别 400。**带转场**：`fade` + 0.5s 交叠合成两段无音轨的纯色片（内部补静音轨）→ 720p 落盘、总时长 ≈1.5s；三段 `dissolve` 链式 offset → 总时长 ≈2.4s。**插帧边界**：奇数宽高（321×181，`yuv444p` 源）也能插到 30fps 且输出宽高被补成偶数；目标帧率低于源帧率（60fps 源选 30）直接 400 并带源帧率；坏文件（`broken.mp4`）报 `Invalid data found / moov atom not found` 而不是 `Conversion failed!`。**大分辨率**：3840×2160 / 24fps 的源插到 120fps 后输出仍是 3840×2160@120（内部先在 1080p 上做运动估计再放回原尺寸）；同一路径也真跑过 7680×4388 的 8K 素材（修 `-12 Cannot allocate memory` 之前它是必失败的）。**后台任务**：`/tool` 带 `background: true` → 202 + `jobId`；轮询 `/state` 等到 `status: 'succeeded'`，`job.results[0].jobId` 与提交号一致、产物真的落盘、`elapsedMs > 0`、`runId` 一路带到历史。**`/file` 支持 Range**：`bytes=0-1023` → `206` + `content-range` + `accept-ranges: bytes` + 正好 1024 字节；越界 `416`；不带 Range 仍是整段 `200`。合成条目要记宽高（跟 `ffprobe` 读出来的一致）。
- `placement.mjs`：`Shift` 多选 / 分镜拆节点 / 连线拦截——`minimax-h3` 接参考视频被拒并弹原因，同样的拖拽换 `sd-2.5` 能连上；分镜 JSON 一键拆出 3 个视频节点且时长跟着镜头表。**用时**：工具节点跑完记下宿主的 `durationMs` 并显示「完成 · 12.3s」，重开画布（只剩 `elapsedMs`、没有 `startedAt`）照样显示，处理中按 `startedAt` 现算成「处理中… · 4.2s」；生成器认领产出时把历史里的 `durationMs` 落到节点上，任务表查不到时仍是「完成 · 12.3s」。**僵尸任务**：`status: 'running'` 但没有在飞请求（模拟刷新后遗留两小时）的节点自动变「失败 + 上次运行被中断了」；点了运行、带着 `AbortController` 在飞的那次不会被误杀，请求回来照常变「完成」。**后台任务**：工具节点提交后只拿到 `jobId`（`background: true`）、状态是「处理中」且不判僵尸；换一个干净运行时（等于切走再回来）后，靠节点上的 `toolJobId` + `/state` 的 `results[0]` 认领成「完成 · 3 分 3 秒」且**不再发任何请求**；任务表被清空时按历史条目的 `jobId` 回捞；「`/state` 还没加载」和「单次快照里没有这个任务」都不许判死（前者连 `jobMissingAt` 都不记，后者只记时间点、继续等），只有连续 60s 找不到才判「被中断」。**运行号**：提交时节点先记 `runId` 并随请求发出去；把节点改成只剩 `runId`（模拟响应丢了）、任务表里有 `runId` 对得上的任务时，能补回 `jobId` 且保持「处理中」；任务跑完后正常认领；只有历史里有（任务表清空）也能按 `runId` 回捞。**合成绑定**：`status: 'done'` 的合成节点必须挂上 `<video>`（`src` 指向真产出、带 `onLoadedMetadata`）、显示「完成 · 44.6s」和 `7680×4388 · 9.8s · 97 MB`；认领路径（任务成功 → 节点）同样把产出的宽高 / 体积绑到 `output` 上。**悬浮预览**：合成卡和工具卡的 `.hs-tool-out` 都要带 `onMouseEnter / onMouseLeave`（视频自己 `pointer-events:none`，事件只能挂容器）。
- `tool.mjs`：`generate_video` 的 `videos` / `references` 参数存在，海螺与 `sd-2-fast` 的错误路径都在提交前拦下（不花钱）。

已验证（2026-11-13）：

- `smoke.mjs --live`：真实出图 1254×1254 / 1.1 MB / 30.3s，`/file` 可回读，`history.json` 已写。
- `smoke.mjs --live-video`：`sd-2-fast-480` 4s 出片成功，mp4 落盘、`/file` 回读 `video/mp4`。
- 参数直连验证：`/video/create` 接受 `{model, prompt, resolution, duration}`，`/video/query?id=` 返回 `data.detail.url` 与 `progress`。
- 价格核对：中转 `/api/pricing` 里 `gpt-image-2 = $0.02`，实测一次出图计费正好 `2`（美分），单位一致。
- `client.mjs`：假 React 渲染出的组件树 100+ 节点、`hs-root` 外壳、样式只注入一次；**画廊分类展示**——按类型分栏顺序与计数（视频 / 图片 / 4K 增强 / 处理结果）、按日期（今天 / 昨天 / 具体日期）、按项目（工作台 / 会话目录）、磁贴分类标（`IMAGE 4K`）、工具条目标题（`4K 增强 · u1.png`），以及「4K」「处理」页签能真正筛出本机工具产出。
- `canvas.mjs`：假 React **真的展开函数组件**跑一遍画布页，断言世界层变换、空态、工具条 7 个按钮、导航第一项是「画布」；再回填图片 / 视频 / 文本 / 生图 / 提示词五个节点，核对坐标、`img`/`video`/正文各自渲染、生图节点的提示词与参数回读、产出预览带、提示词节点的只读输出、按钮数量、渲染树里没有 `undefined`；**多画布**场景验了只渲染 `activeId` 那块、切换按钮显示当前画布名、`hfsyType` 还原生成器节点、`fromNode/toNode` 连线被认出来；**导出**再验一遍产出的 JSON Canvas（`type` 降级成 text、`hfsyType` 保留原类型、连线写 `fromNode/toNode`）。
- `placement.mjs`：带 **state + effect 的迷你 React 运行时**，真跑 `CanvasBoard` 的 effect。验证：空 `placeIds` 不造节点；生成结果落到视口中心 `(350,150) 320×320`；多结果横向排开不重叠；竖图按比例、缺尺寸兜底 4:3；**第一个结果回填到生成器节点自己身上**（`output` + 节点长高 196）、多出来的才摆右侧、重复执行不重复回填；**右键菜单**——空白处五项、点「新建文本节点」按右键落点建在 `(80,40)`、节点上三项、右键会 `preventDefault`；**连线**——两条边画成两条带箭头的贝塞尔、点生成时提示词取自上游提示词节点、上游图片进 `refs`、从端口拉线松手在空白处会弹「连到新节点」菜单且建完自动连回源节点（落点也校验）；**生成中的节点按类型先连上**（视频渲染中也能接，下游标「上游生成中」）；**工具节点类型跟着数据走**（视频进 4K → 输出视频 + `<video>` 预览 + 能当下游参考视频）、上游没结果时运行只提示等待不发请求、图片拖进插帧被拒并说明原因；**角色节点**——菜单建节点 / 默认挂第一张角色卡 / 换卡写回节点 / 连视频节点后参考图进 refs、外貌描述进提示词、下游标出角色名 / 只能往下游喂 / 卡片被删退回节点快照；**视频合成节点**——多入按连线顺序列出、`↑ ↓` 真的改边顺序、`×` 摘掉某条、运行时把 rels 按顺序和转场参数交给 `/merge`、一条不给跑 / 上游渲染中要等 / 图片接不进；**滚轮**——节点内部可滚的容器（`overflow:auto` 且这个方向还有内容）滚内容且不 `preventDefault`，滚到顶 / 到底、或者容器根本没有可滚内容时交回画布缩放，节点卡片空白处（`overflow:hidden`）照旧缩放。
- `optimize.mjs`：本地假上游跑通 `/optimize` 全链路——正常改写并裁掉首尾空白、默认落到 `general`、`video` / `cinematic` 各自走对应的 system prompt 并回传 `kind`、未知预设回落、空原句 400、上游 500 透传成 502、GET 不误接；`/state` 要能给出 10 套预设清单。
- `optimize-live.mjs`（2026-11-19 实测）：真网关 + 真路由把 9 套预设全跑一遍，单条 2.1–7.4s，产出 99–157 字，各自覆盖了该预设要求的维度（人像带 85mm 与伦勃朗光、游戏角色带七头身与主色+点缀、场景概念带 4500K 与前景中景背景、电影感运镜带三轴稳定器与贴地甩镜）。
- 真网关核对（2026-11-19）：`deepseek-v4.1-flash-1017` + `ELEX_API_KEY` 请求 `key.elex-tech.com/v1/chat/completions` 返回 200，同一套 system prompt 实测把「雨夜霓虹街头奔跑的少女」扩写成含主体/构图/风格/光线/配色的完整提示词。
- 中转限制核对：hfsy 中转对 `gpt-4o-mini` / `deepseek-chat` 等对话模型一律返回 `503 No available channel`，所以优化提示词不能走它。
- `tool.mjs`：假 ctx 里挂上 tools 服务，断言注册名、JSON Schema、开关能真正注销；`--live` 会真的调一次 `generate_image`，核对落盘尺寸与 `source: tool` 历史标记。
- `smoke.mjs --live-edit`：真跑通「收藏 → 存角色 → 带参考图生图（39s）→ 4K 增强（3840×2160 / 1.5 MB）」，`favorites.json` / `characters.json` 均已落盘。
- 中转侧直连验证：`/images/edits` 支持 `image[]` 多参考图；`gpt-image-2pro-4k` + `size=3840x2160` 返回真 4K。
- 真实 dsh 实例里打开页面：侧栏入口、面板渲染、UI 内出图、灯箱、失败卡片均正常。

未验证：多图并发出图、`open-output` 在非 Windows 平台的表现。

## 目录

```
index.js            宿主：路由 + 出图/出片引擎 + 落盘 + 历史
client.js           浏览器：侧栏入口 + 工作台页面（React，纯 theme token）
cordis.patch.yml    bundle 补丁与默认配置
locale/{zh,en}.json 插件市场里显示的标题/描述
icon.svg            插件图标
assets/preview*.png 界面截图
test/               smoke / client / canvas / placement / optimize / optimize-live / tool 七个独立测试
```

## 注意

- 视频走 `/video/create` + `/video/query`（按秒计费）；`/video/generations` 在这台中转上会报 `invalid_api_platform`，别走那条。
- `/models` 里列出的视频模型不等于能用：`Doubao-Seedance-*` 未配价格，`muse-video` 没有通道，真正能跑的是 `sd-*` / `wan-3.0-*` / `minimax-h3` 这批。
- 出图模型走 `/images/generations`；MJ 系（`mj_imagine`）协议不同，本版未接。
- 历史只记元数据，删除记录不会删磁盘文件；收藏和角色分别存在 `favorites.json` / `characters.json`。
- 中转有时同时返回 `b64_json:""` 和 `url`，空的 b64 不能当结果（踩过，已修）。
- MJ 系、PSD/动画/素材提取这类工具这次没有迁（只保留 4K 增强）。


