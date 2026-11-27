/**
 * dsh-hfsy-studio —— 浏览器半边。
 *
 * 结构：
 *   左侧栏「插件面板」入口 → 全屏工作台（自带一条竖向导航 + 分区页签）
 *   ├─ 画布：无限画布，出图即落成节点，底部浮着生成面板
 *   ├─ 创作：文生图 / 参考图 / 视频 三种模式，右侧是本次任务与最新结果
 *   ├─ 画廊：按 全部 / 图片 / 视频 / 4K 筛选
 *   ├─ 收藏：收藏夹分组
 *   ├─ 角色：角色卡（参考图 + 描述）
 *   └─ 工具：只保留 4K 增强
 *
 * 数据全部来自同源接口 /hfsy-studio/api/*，浏览器拿不到也不保存密钥。
 * 只用 React + 主题变量（--dsw-alias-*），不 import 任何 Harness Client 包。
 */

window.__ModuleLoader__.load({
  id: 'dsh-hfsy-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PLUGIN_ID = 'dsh-hfsy-studio'
    const PANEL_ID = 'hfsy-studio'
    const API = '/hfsy-studio/api'
    const POLL_MS = 1200
    /**
     * 宿主任务表只在内存里（重启就清空）：节点上记的 jobId 超过这么久还没在 /state 里出现，
     * 就是永远等不到的死任务，别让节点一直挂「已提交，等状态…」，也别一直轮询。
     */
    const JOB_STALE_MS = 90_000
    /**
     * 工具任务（4K / 插帧 / 合成）在任务表里「查不到」要持续多久才算真的丢了。
     * 单次 /state 缺这条、或者刚提交还没轮到它，都不能当场判死——这个节点是本地
     * ffmpeg 跑的，一次好几分钟，误判就等于白等一场。
     */
    const JOB_MISSING_MS = 60_000
    /**
     * 真在跑的任务最多盯多久。视频接口自己 30 分钟超时，这里再宽一点兜底，
     * 免得任务卡在 running 时页面按 POLL_MS 刷到天荒地老。
     */
    const JOB_WATCH_MAX_MS = 45 * 60_000
    const FORM_KEY = 'dsh-hfsy-studio:form:v1'

    const zh = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh')

    const T = zh
      ? {
        title: 'hfsy生图工作台',
        subtitle: 'hfsy 中转 · 图片 / 视频',
        navCreate: '创作',
        navGallery: '画廊',
        navFavorites: '素材',
        navCharacters: '角色',
        navTools: '工具',
        navSettings: '设置',
        navCreateHint: '写提示词，出图或出片',
        navGalleryHint: '按类型翻看历史成品',
        navFavoritesHint: '收藏夹与精选图，可在对话里 @ 出来',
        navCharactersHint: '固定形象，跨次复用',
        navToolsHint: '4K 增强',
        navSettingsHint: '调用开关 · 模型队列 · 分辨率',
        modeText: '文生图',
        modeRef: '参考图',
        modeVideo: '视频',
        modeTextHint: '纯提示词出图',
        modeRefHint: '带参考图，走图生图',
        modeVideoHint: '按秒计费，异步任务',
        image: '图片',
        video: '视频',
        model: '模型',
        prompt: '提示词',
        promptPlaceholder: '描述画面：主体、构图、风格、光线、配色、不要什么…（Ctrl+Enter 生成）',
        size: '尺寸',
        quality: '质量',
        count: '数量',
        format: '格式',
        duration: '时长',
        resolution: '清晰度',
        generate: '生成',
        generating: '生成中…',
        cancel: '取消',
        ok: '确定',
        hostStale: '宿主插件还是旧版本（新接口返回 404）：素材分类 / 改名 / 子目录这些要重启 DSH 桌面端才生效。',
        hostStaleShort: '宿主插件未更新：重启 DSH 后时长和参考图限制才按中转文档生效',
        clear: '清空',
        presets: '画风预设',
        running: '进行中',
        failedSection: '失败 / 已取消',
        runningEmpty: '生成中，完成后会出现在这里',
        dismiss: '关闭',
        history: '历史记录',
        latest: '最新结果',
        seeAll: '查看全部',
        empty: '还没有生成记录。左边填个提示词，点「生成」试试。',
        emptyHistory: '历史为空。',
        loading: '读取中…',
        download: '下载',
        copyPath: '复制路径',
        copied: '路径已复制',
        remove: '删除记录',
        openFolder: '打开输出目录',
        refresh: '刷新',
        keyReady: '密钥已就绪',
        keyMissing: '缺少密钥',
        keySource: '来源',
        outputDir: '输出目录',
        videoNote: '视频走中转的 /video/create + /video/query，按秒计费，通常要等 1~3 分钟；同一模型不同清晰度价格不同，选题前看下拉里的标价。',
        priceUnset: '未标价',
        perSecond: '/ 秒',
        perVideo: '/ 条',
        needsImage: '需 ≥1 图',
        maxImages: '最多',
        promptMax: '提示词 ≤',
        specEmpty: '还没识别到约束',
        refsMissing: '缺参考图',
        refreshHint: '重拉价目表 + 重新识别模型约束（读中转 /api/docs）',
        perImage: '/ 张',
        estimate: '预计',
        thisRun: '本次',
        totalSpent: '累计',
        failed: '失败',
        cancelled: '已取消',
        done: '已完成',
        queued: '排队中',
        limit: '并发上限',
        countUnit: '张',
        total: '共',
        items: '条',
        confirmClear: '清空全部历史记录？磁盘上的文件不会删。',
        confirmDelete: '删除这条历史记录？（磁盘文件保留）',
        close: '关闭',
        preview: '预览',
        customSize: '自定义 WxH',
        loadFailed: '读取工作台数据失败',
        refs: '参考图',
        addRefs: '选参考图',
        refsHint: '带参考图时走 /images/edits（图生图 / 角色一致性）',
        refsLimit: '最多',
        clearRefs: '清空参考图',
        characters: '角色',
        addCharacter: '存为角色',
        characterName: '角色名',
        characterDesc: '外貌 / 服装描述（会写进提示词）',
        characterEmpty: '还没有角色。先选参考图，再点「存为角色」。',
        saveCharacter: '保存角色',
        deleteCharacter: '删除角色',
        favorites: '收藏',
        favorite: '收藏',
        favorited: '已收藏',
        unfavorite: '取消收藏',
        allFolders: '全部',
        newFolder: '新建收藏夹',
        folderName: '收藏夹名字',
        assetTypes: { all: '全部', character: '角色', scene: '场景', prop: '道具', style: '风格', other: '其他' },
        assetTypeLabel: '分类',
        setAsCharacter: '设为角色',
        assetHint: '这些素材在对话里 @ 文件名就能引用',
        assetRename: '改名字',
        assetRenamePrompt: '素材叫什么名字（@ 菜单里显示的就是它）',
        favEmpty: '还没有素材：画廊里点 ☆ 收进来，或者把生成结果「设为角色」',
        allProjects: '全部项目',
        workbenchProject: '工作台',
        allSubfolders: '全部',
        unsorted: '未分类',
        newSubfolder: '新建子目录',
        subfolderName: '子目录名字',
        archive: '归档',
        archivePrompt: '归档到哪个子目录？（留空 = 移出子目录）',
        archiveHint: '工具调用会按会话所在项目自动归组',
        moveTo: '移动到',
        tools: '工具库',
        upscale: '4K 增强',
        upscaleHint: '把选中的图放大到 4K，只提清晰度、不改内容',
        upscaleNote: '走 /images/edits + gpt-image-2pro-4k，提示词固定为「保持构图与细节，只提高分辨率」。',
        source: '源图',
        pickSource: '选一张源图',
        runTool: '生成 4K',
        pickTitle: '从历史 / 收藏里挑图',
        selected: '已选',
        filters: { all: '全部', image: '图片', video: '视频', upscale: '4K', tool: '处理' },
        groupBy: '分组',
        groupType: '类型',
        groupDay: '日期',
        groupProject: '项目',
        groupVideo: '视频',
        groupImage: '图片',
        groupUpscale: '4K 增强',
        groupTool: '处理结果',
        groupToday: '今天',
        groupYesterday: '昨天',
        toolMerge: '合并分镜',
        overview: '概览',
        statsItems: '成品',
        statsFav: '收藏',
        statsChar: '角色',
        useChar: '引用',
        fromRefs: '用当前参考图新建',
        noCharRefs: '先在上方选好参考图',
        toolOpen: '选择源图',
        applyRef: '用作参考',
        upscaleThis: '4K 增强',
        settingsTitle: '设置',
        callCard: '模型调用',
        autoTool: '自动注册为生图 / 生视频工具',
        autoToolHint: '开启后，DSH 里模型需要出图出片时会直接调用本插件（走下面这条队列），不再去别处找。',
        recordToolCalls: '把模型调用也记进历史',
        recordToolCallsHint: '关闭后，模型自动生成的图仍然落盘，但不会出现在画廊与历史记录里。',
        toolNames: '已注册工具',
        toolUnavailable: '宿主还没加载 tools 服务',
        noTools: '当前没有注册任何工具',
        queueCard: '模型队列',
        queueHint: '从上到下依次尝试：前一个模型失败（且没出结果）就自动换下一个。',
        imageQueue: '图片队列',
        videoQueue: '视频队列',
        addModel: '添加模型',
        resolutionCard: '分辨率预设',
        resolutionHint: '模型调用时按名字挑分辨率；模型留空表示跟随队列第一个。',
        refHostCard: '参考图图床',
        refHostHint: '中转的视频接口只认公网 URL，本地参考图 / 参考视频会先上传到这里再提交。可以是 hfsy 控制台图床，也可以是自建上传服务（仓库 deploy/refhost 里带一个）。留空则只能用 http(s) 链接。',
        refHostToken: '访问令牌',
        refHostTokenHint: 'hfsy 控制台图床填登录后的 access_token（浏览器 F12 → Application → Local Storage）；自建图床填它自己的令牌。只存在本机设置里。',
        refHostUrl: '上传地址',
        refHostUrlHint: '留空用中转自带的 /pg/creative-center/image-upload。',
        refHostUser: '用户 ID',
        refHostUserHint: '留空会自动从 /api/user/self 取，图床接口要用它。',
        probeHost: '测试上传',
        probing: '上传中…',
        probeOk: '图床正常，拿到链接：',
        probeBad: '图床不可用：',
        editBgCard: '画布外观',
        editBg: '改过的字底色',
        editBgHint: '画布上手动改过的那几个字会铺这个底色（逐字比对上游原文，没动的字不上色）；整段还在跟随上游时用蓝色字 + 虚线边。留空则跟随主题。',
        editBgDefault: '跟随主题',
        editBgReset: '恢复默认',
        presetLabel: '名字',
        presetSize: '尺寸',
        presetModel: '模型',
        followQueue: '跟随队列',
        addPreset: '添加分辨率',
        save: '保存设置',
        saved: '设置已保存',
        unsaved: '有未保存的改动',
        modelPrice: '单价',
        up: '上移',
        down: '下移',
        navCanvas: '画布',
        navCanvasHint: '无限画布：出图即上画布，随意摆放',
        zoomIn: '放大',
        zoomOut: '缩小',
        resetZoom: '回到 100%',
        fitCanvas: '适应画布',
        importLatest: '导入最新',
        importEmpty: '历史里没有可导入的成品了',
        clearCanvas: '清空画布',
        clearCanvasConfirm: '确定清空画布上的所有节点？（不影响已落盘的文件）',
        exportCanvas: '导出 .canvas',
        canvasEmpty: '画布还是空的',
        canvasEmptyHint: '下面写提示词直接出图，或者点「导入最新」把历史成品搬上来',
        canvasHint: '滚轮缩放 · 拖空白平移 · 双击节点看大图 · Shift+点击多选 · Delete 删除',
        nodeOpen: '看大图',
        nodeNoFile: '这个节点没有文件',
        nodeRef: '作参考图',
        nodeDelete: '从画布移除',
        nodeFavorite: '收藏',
        nodeUnfavorite: '取消收藏',
        generatedToCanvas: '已放到画布上',
        newText: '新建文本节点',
        newNode: '新建',
        /* 角色节点：把「角色」页的角色卡搬到画布上当数据源 */
        characterNode: '角色',
        characterNew: '角色节点',
        characterPick: '选择角色卡',
        characterNotSet: '未选角色',
        characterNoRefs: '这个角色卡没有参考图',
        characterNoDesc: '还没有外貌描述：到「角色」页补一句，跨镜头更容易保持一致',
        characterCanvasEmpty: '还没有角色卡：先到「角色」页把一张图存成角色，再回到这里选',
        characterGone: '（角色卡已删除）',
        characterHint: '连到生图 / 视频节点：参考图自动带上，外貌描述写进提示词',
        characterChip: '角色',
        characterNoInput: '角色节点是数据源，不接上游',
        characterOnlyGen: '角色节点只能连到生图 / 视频节点',
        characterNoRefsLink: '这个角色卡还没有参考图，先到「角色」页补一张',
        characterNoteHead: '[角色参考]',
        characterNoteTail: '（外观参考图见附件）',
        /* 参考图节点：手上拿着 1~N 张图，连给谁就把这几张当参考图 */
        refNode: '参考图',
        refNew: '参考图节点',
        refCount: '张',
        refEmptyShort: '空',
        refEmpty: '还没有图：从画廊挑、传本地图、贴链接、粘贴剪贴板，或者拿角色卡上的图',
        refFromGallery: '从画廊挑',
        refFromLocal: '本地图',
        refFromUrl: '贴链接',
        refPaste: '粘贴',
        refPasteHint: '读剪贴板里的图片（截图也行）；选中节点后直接 Ctrl/Cmd+V 也可以',
        refPasteEmpty: '剪贴板里没有图片，也没有 http(s) 链接',
        refPasteBlocked: '这个环境读不到剪贴板：用「本地图」，或者选中节点后直接 Ctrl/Cmd+V',
        refPasteFail: '粘贴失败：',
        refFromCharacter: '角色图',
        refAddUrl: '添加',
        refUrlPlaceholder: 'https://… 图片链接',
        refUrlBad: '链接要写成 http:// 或 https://',
        refRemove: '移出这张',
        refClear: '清空参考图',
        refImporting: '导入中',
        refImportFail: '宿主没有返回图片路径',
        refLocalBlocked: '当前环境打不开文件选择器，先试试「从画廊挑」或「贴链接」',
        refPickHint: '点缩略图加入这张节点，再点一次移出',
        refPickEmpty: '历史里还没有成品：先出几张图再回来挑',
        refNoInput: '参考图节点是数据源，不接上游',
        refOpenFirst: '看第一张',
        pickFromHistory: '从历史挑选',
        pickToCanvas: '挑一张放上画布',
        textPlaceholder: '写点什么…',
        duplicate: '复制节点',
        textHint: '双击空白处也能新建文本节点',
        newImageNode: '生图节点',
        newVideoNode: '视频节点',
        newPromptNode: '优化提示词',
        optimize: '优化提示词',
        optimizing: '优化中…',
        promptInput: '一句话想法，比如「雨夜霓虹街头奔跑的少女」',
        promptOutput: '优化后的提示词会出现在这里',
        sendToImageNode: '用它新建生图节点',
        nodeFollowQueue: '跟随队列',
        /* 多模型并行 */
        parallel: '多模型并行',
        parallelHint: '同一个提示词一次发给多个模型。真同时跑几个由宿主决定：全局槽位 + 单模型上限，中转限流会自动降级成串行',
        parallelCount: '个模型',
        parallelAdd: '加一个模型',
        parallelRemove: '去掉这个模型',
        parallelFoot: '一次点击 = 每个模型各出一份',
        parallelQueued: '排队',
        parallelNoJob: '提交后没拿到任务号',
        /* 一键运行 */
        runAll: '运行',
        runAllRunning: '运行中',
        runAllHint: '按叶子 → 根的依赖顺序把没出结果的节点跑一遍：上游出结果才跑下游，已有结果的跳过；运行中再点一次就停下',
        runAllStart: '开始按顺序运行节点：',
        runAllNothing: '所有节点都已有结果，没有要跑的',
        runAllDone: '整条链跑完了',
        runAllPaused: '已停下（已经在跑的任务不会被打断）',
        runAllStopped: '已停下：这个节点失败了',
        nodeRun: '生成',
        nodeQueued: '排队中',
        nodeRunning: '生成中',
        cancelRun: '取消生成',
        cancelAsk: '确定取消这次生成？已提交的任务会被中止。',
        cancelYes: '确定取消',
        cancelNo: '继续等',
        canceling: '正在取消…',
        canceled: '已取消',
        nodeFailed: '失败',
        nodeCancelled: '已取消',
        nodeDone: '完成',
        submitting: '提交中…',
        submitted: '已提交，等状态…',
        jobLost: '重启已中断，可重跑',
        jobLostHint: '宿主的任务表只在内存里，重启后这条任务的结果已经拿不到了（中转那边可能已经计费）；点「生成」重新提交。画布上已有的产出不受影响。',
        nodeDeleteNode: '删除节点',
        editText: '编辑文本',
        connectHint: '拖到另一个节点上连线',
        resizeHint: '拖动改节点大小（提示词输入框跟着变高）',
        linkToNew: '连到新节点',
        presetGeneral: '通用优化',
        upstream: '上游',
        fromPromptNode: '取自上游提示词',
        promptInheritedHint: '这段来自上游提示词节点的产出，可以直接改：改过的字会铺底色、并变成这个节点自己的提示词，不再跟着上游变。想退回跟随，点下面那行「恢复跟随上游」。',
        followUpstream: '恢复跟随上游',
        followUpstreamHint: '清空自己的提示词，重新跟着上游提示词节点走',
        upload: '上传',
        viaUpload: '上传参考图到中转',
        viaUploadHint: '勾上会在素材节点和本节点之间插一个上传节点：本地图片 / 视频在点生成、跑到这一步时才换成公网链接；不生成就不上传。',
        viaUploadOn: '已经接上了',
        uploadNeedMedia: '先连一个图片 / 视频节点，才有东西要上传',
        uploadIdle: '未上传',
        uploadIdleHint: '生成时才上传，不生成就不传',
        uploadNow: '立即上传',
        uploadAgain: '重新上传',
        uploadStale: '上游素材换过了，需要重新上传',
        uploading: '上传中…',
        uploadDone: '已上传',
        uploadFailed: '上传失败',
        uploadCopy: '点击复制链接',
        uploadNoMedia: '上传节点只能接图片 / 视频',
        uploadNoUpload: '上传节点不能接上传节点',
        uploadOnlyGen: '上传节点只能连到生图 / 视频节点',
        uploadFailPrefix: '上传参考素材失败：',
        /* 菜单分组（二级导航） */
        menuGen: '生成',
        menuProcess: '处理',
        menuImage: '图像',
        menuPrompt: '提示词',
        /* 工具节点 */
        toolUpscale4k: '4K 增强',
        toolInterp: '插帧',
        toolMatte: 'UI 抠图',
        toolAlpha: '透明',
        toolSplit: 'UI 拆分',
        toolSpine: 'Spine 拆分',
        toolCharAnim: '角色动画',
        toolRun: '运行',
        toolModePy: 'Python',
        toolModeAi: 'AI 模型',
        toolIdle: '待运行',
        toolRunning: '处理中…',
        toolDone: '完成',
        toolFailed: '失败',
    toolInterrupted: '上次运行被中断了（刷新页面 / 关标签 / 重启宿主都会这样）。它可能其实已经跑完：先去画廊 / 历史里看一眼，没有再重跑',
        toolNoInput: '先连一个图片 / 视频节点进来',
        toolNoSource: '未接素材',
        toolPendingShort: '上游生成中',
        toolPending: '上游素材还在生成，等它出结果再运行',
        toolNeedsVideo: '这个工具只吃视频：把视频节点接过来',
        toolNeedsImage: '这个工具只吃图片：图片节点 / 生图节点都可以',
        toolInput: '输入',
        toolOutput: '输出',
        toolArrow: '→',
        toolAny: '任意素材',
        pendingUpstream: '上游生成中',
        toolNeedPrompt: 'AI 模式要写一句提示词',
        toolParts: '拆出',
        toolPartsUnit: '块',
        toolSlow: '视频处理慢，可能要几分钟',
        toolModePyHint: '本地 Python / ffmpeg，不花钱',
        toolModeAiHint: '走中转模型，按次计费',
        toolHintUpscale4k: '按长边放大并锐化（确定性放大，不是 AI 超分）',
        toolHintInterp: '运动估计插帧，帧率翻倍更顺滑（超过 1080p 的画面会先在 1080p 上做运动估计再放回原尺寸）',
        /* 合成节点 */
        toolCompose: '视频合成',
        toolHintCompose: '按连线顺序把多条视频拼成一条；不加转场就是硬切',
        composeCut: '硬切（不加转场）',
        composeFade: '淡入淡出',
        composeDissolve: '溶解',
        composeSlide: '左滑',
        composeCircle: '圆形展开',
        composeWipe: '左擦除',
        composeCross: '交叠',
        composeResFirst: '跟第一段',
        composeRes720: '720p',
        composeRes1080: '1080p',
        composeInputs: '输入',
        composeEmpty: '把视频节点连进来：顺序就是连线顺序，用 ↑ ↓ 调',
        composeNeedTwo: '至少要有两条视频才能合成',
        composePending: '有视频还在生成，等它出结果再合成',
        composeTooMany: '一次最多拼 20 条',
        composeOrderHint: '顺序 = 连线顺序',
        composeMoveUp: '上移',
        composeMoveDown: '下移',
        composeDetach: '不参与合成',
        composeFpsHint: '本地 ffmpeg，统一 30fps，不花钱',
        toolHintMatte: 'rembg 抠出主体，输出带透明通道的 PNG',
        toolHintAlpha: '和抠图同一套引擎，默认更保守，适合整图去底',
        toolHintSplit: '按透明通道 / 四角底色找连通块，一块一个 PNG',
        toolHintSpine: '要把角色拆成头 / 身 / 四肢，需要部件分割模型',
        toolUnavailable: '还没接：',
        toolLongSide: '长边',
        toolFps: '帧率',
        canvasDefault: '画布',
        canvasPick: '切换画布',
        canvasNew: '新建画布',
        canvasRename: '重命名',
        canvasCopy: '复制一份',
        canvasDelete: '删除画布',
        canvasSaveTemplate: '存为模板',
        canvasFromTemplate: '从模板新建',
        templateNamePrompt: '给这个模板起个名字',
        templateSaved: '已存为模板',
        templateUsed: '已用模板新建画布',
        templateEmpty: '还没有模板：先把一条流程存成模板，或者在对话里 @画布 让模型生成一条',
        templateHint: '模板只存结构和参数，不存跑过的任务和产出；对话里 @画布 生成的流程也会出现在这里。',
        templateEdges: '连线',
        templateUse: '用它新建',
        delete: '删除',
        canvasImport: '导入 .canvas',
        canvasNamePrompt: '给新画布起个名字',
        canvasRenamePrompt: '改成什么名字',
        canvasCopySuffix: '副本',
        canvasDeleteConfirm: '删除画布',
        canvasLastOne: '至少保留一个画布',
        canvasImportBad: '这个文件不是合法的 .canvas',
        canvasCount: '个节点',
        refVideos: '参考视频',
        videoRefsMax: '参考视频 ≤',
        noVideoRefs: '不支持参考视频',
        linkNoVideo: '不支持参考视频，接不上',
        linkVideoToImage: '视频不能当生图节点的参考',
        mergeShots: '合并分镜',
        mergeNeedTwo: '按住 Shift 多选两条以上视频再合并',
        mergeDone: '已合并成一条分镜',
        mergeFailed: '合并失败',
        merging: '合并中…',
        storyboardSplit: '拆成',
        storyboardSplitUnit: '个分镜节点',
        storyboardBad: '输出里没有可解析的分镜 JSON',
        selectHint: 'Shift + 点击多选节点',
        videoRefsHint: '参考视频用于「接着上一镜拍 / 照着这段视频的运镜和风格」；只有 sd-2*、sd-2.5*、wan-3.0*、Doubao-Seedance 支持，本地视频会先传图床换公网链接。',
      }
      : {
        title: 'hfsy Image Studio',
        subtitle: 'hfsy relay · image / video',
        navCreate: 'Create',
        navGallery: 'Gallery',
        navFavorites: 'Assets',
        navCharacters: 'Characters',
        navTools: 'Tools',
        navSettings: 'Settings',
        navCreateHint: 'Prompt in, pictures out',
        navGalleryHint: 'Browse everything you made',
        navFavoritesHint: 'Keepers you can @ in a conversation',
        navCharactersHint: 'Reusable looks',
        navToolsHint: '4K upscale',
        navSettingsHint: 'Call routing · queues · resolutions',
        modeText: 'Text to image',
        modeRef: 'With references',
        modeVideo: 'Video',
        modeTextHint: 'Prompt only',
        modeRefHint: 'Image-to-image',
        modeVideoHint: 'Per-second, async',
        image: 'Image',
        video: 'Video',
        model: 'Model',
        prompt: 'Prompt',
        promptPlaceholder: 'Describe the shot: subject, composition, style, light, palette, what to avoid…',
        size: 'Size',
        quality: 'Quality',
        count: 'Count',
        format: 'Format',
        duration: 'Duration',
        resolution: 'Resolution',
        generate: 'Generate',
        generating: 'Working…',
        cancel: 'Cancel',
        ok: 'OK',
        hostStale: 'The host plugin is still the old build (new routes 404) — restart the DSH desktop app to enable asset types, rename and subfolders.',
        hostStaleShort: 'Host plugin is stale: restart DSH so duration and reference-image limits follow the relay docs',
        clear: 'Clear',
        presets: 'Style presets',
        running: 'Running',
        failedSection: 'Failed / cancelled',
        runningEmpty: 'Generating — results land here',
        dismiss: 'Dismiss',
        history: 'History',
        latest: 'Latest',
        seeAll: 'See all',
        empty: 'Nothing yet. Write a prompt on the left and hit Generate.',
        emptyHistory: 'History is empty.',
        loading: 'Loading…',
        download: 'Download',
        copyPath: 'Copy path',
        copied: 'Path copied',
        remove: 'Delete record',
        openFolder: 'Open output folder',
        refresh: 'Refresh',
        keyReady: 'Key ready',
        keyMissing: 'No key',
        keySource: 'source',
        outputDir: 'Output',
        videoNote: 'Video uses the relay /video/create + /video/query task API and bills per second; expect 1–3 minutes. Prices differ per resolution.',
        priceUnset: 'no price',
        perSecond: '/ sec',
        perVideo: '/ video',
        needsImage: 'needs ≥1 image',
        maxImages: 'max',
        promptMax: 'prompt ≤',
        specEmpty: 'constraints not detected yet',
        refsMissing: 'missing image',
        refreshHint: 'Reload pricing and re-detect model constraints from /api/docs',
        perImage: '/ image',
        estimate: 'est.',
        thisRun: 'This run',
        totalSpent: 'Total',
        failed: 'Failed',
        cancelled: 'Cancelled',
        done: 'Done',
        queued: 'Queued',
        limit: 'Concurrency',
        countUnit: 'image(s)',
        total: 'Total',
        items: 'records',
        confirmClear: 'Clear all history? Files on disk stay.',
        confirmDelete: 'Delete this history record? The file stays on disk.',
        close: 'Close',
        preview: 'Preview',
        customSize: 'Custom WxH',
        loadFailed: 'Could not load studio state',
        refs: 'References',
        addRefs: 'Pick references',
        refsHint: 'References switch the request to /images/edits (image-to-image)',
        refsLimit: 'max',
        clearRefs: 'Clear references',
        characters: 'Characters',
        addCharacter: 'Save as character',
        characterName: 'Name',
        characterDesc: 'Look / outfit (goes into the prompt)',
        characterEmpty: 'No characters yet. Pick references, then save a character.',
        saveCharacter: 'Save',
        deleteCharacter: 'Delete',
        favorites: 'Favorites',
        favorite: 'Favorite',
        favorited: 'Favorited',
        unfavorite: 'Unfavorite',
        allFolders: 'All',
        newFolder: 'New folder',
        folderName: 'Folder name',
        assetTypes: { all: 'All', character: 'Character', scene: 'Scene', prop: 'Prop', style: 'Style', other: 'Other' },
        assetTypeLabel: 'Type',
        setAsCharacter: 'Make character',
        assetHint: 'Type @ and the file name in a conversation to reference an asset',
        assetRename: 'Rename',
        assetRenamePrompt: 'Asset name (this is what the @ menu shows)',
        favEmpty: 'No assets yet — hit ☆ on a gallery tile, or turn a result into a character',
        allProjects: 'All projects',
        workbenchProject: 'Workbench',
        allSubfolders: 'All',
        unsorted: 'Unsorted',
        newSubfolder: 'New subfolder',
        subfolderName: 'Subfolder name',
        archive: 'File',
        archivePrompt: 'File under which subfolder? (empty = remove from subfolder)',
        archiveHint: 'Tool calls are grouped by the project they ran in',
        moveTo: 'Move to',
        tools: 'Tools',
        upscale: '4K upscale',
        upscaleHint: 'Blow one image up to 4K — detail only, layout untouched',
        upscaleNote: 'Uses /images/edits with gpt-image-2pro-4k and a fixed "same picture, more resolution" prompt.',
        source: 'Source',
        pickSource: 'Pick a source image',
        runTool: 'Make 4K',
        pickTitle: 'Pick from history / favorites',
        selected: 'selected',
        filters: { all: 'All', image: 'Images', video: 'Video', upscale: '4K', tool: 'Tooling' },
        groupBy: 'Group',
        groupType: 'Type',
        groupDay: 'Date',
        groupProject: 'Project',
        groupVideo: 'Video',
        groupImage: 'Images',
        groupUpscale: '4K upscales',
        groupTool: 'Tool results',
        groupToday: 'Today',
        groupYesterday: 'Yesterday',
        toolMerge: 'Merged shots',
        overview: 'Overview',
        statsItems: 'works',
        statsFav: 'favorites',
        statsChar: 'characters',
        useChar: 'Use',
        fromRefs: 'New from current references',
        noCharRefs: 'Pick references above first',
        toolOpen: 'Choose a source',
        applyRef: 'Use as reference',
        upscaleThis: 'Upscale 4K',
        settingsTitle: 'Settings',
        callCard: 'Model calls',
        autoTool: 'Register image / video tools automatically',
        autoToolHint: 'When on, the model in DSH calls this plugin whenever it needs a picture or a clip — following the queue below.',
        recordToolCalls: 'Record model calls in history',
        recordToolCallsHint: 'When off, tool-generated files still land on disk but stay out of the gallery and history.',
        toolNames: 'Registered tools',
        toolUnavailable: 'Host has not loaded the tools service yet',
        noTools: 'No tools registered',
        queueCard: 'Model queue',
        queueHint: 'Tried top to bottom: if a model fails before producing anything, the next one takes over.',
        imageQueue: 'Image queue',
        videoQueue: 'Video queue',
        addModel: 'Add model',
        resolutionCard: 'Resolution presets',
        resolutionHint: 'Tool calls pick a resolution by name; an empty model follows the queue head.',
        refHostCard: 'Reference image host',
        refHostHint: 'The relay only accepts public URLs for video references, so local images/videos are uploaded here first. Works with the hfsy console host or a self-hosted uploader (see deploy/refhost). Empty means http(s) links only.',
        refHostToken: 'Access token',
        refHostTokenHint: 'For the hfsy console host use your access_token (browser DevTools → Application → Local Storage); for a self-hosted host use its own token. Stored locally only.',
        refHostUrl: 'Upload endpoint',
        refHostUrlHint: 'Empty means the relay built-in /pg/creative-center/image-upload.',
        refHostUser: 'User ID',
        refHostUserHint: 'Leave empty to fetch it from /api/user/self; the upload endpoint needs it.',
        probeHost: 'Test upload',
        probing: 'Uploading…',
        probeOk: 'Host OK, got:',
        probeBad: 'Host failed:',
        editBgCard: 'Canvas look',
        editBg: 'Edited character background',
        editBgHint: 'Only the characters you actually changed get this background (diffed against the upstream text); a fully inherited prompt stays blue with a dashed border. Empty follows the theme.',
        editBgDefault: 'Follow theme',
        editBgReset: 'Reset',
        presetLabel: 'Name',
        presetSize: 'Size',
        presetModel: 'Model',
        followQueue: 'Follow queue',
        addPreset: 'Add resolution',
        save: 'Save settings',
        saved: 'Settings saved',
        unsaved: 'Unsaved changes',
        modelPrice: 'Price',
        up: 'Move up',
        down: 'Move down',
        navCanvas: 'Canvas',
        navCanvasHint: 'Infinite canvas: results land here, arrange them freely',
        zoomIn: 'Zoom in',
        zoomOut: 'Zoom out',
        resetZoom: 'Reset to 100%',
        fitCanvas: 'Fit to canvas',
        importLatest: 'Import latest',
        importEmpty: 'Nothing left in history to import',
        clearCanvas: 'Clear canvas',
        clearCanvasConfirm: 'Remove every node from the canvas? Files on disk are untouched.',
        exportCanvas: 'Export .canvas',
        canvasEmpty: 'The canvas is empty',
        canvasEmptyHint: 'Write a prompt below to generate, or hit “Import latest” to pull finished work up here',
        canvasHint: 'Wheel to zoom · drag empty space to pan · double-click a node to open · Shift-click to multi-select · Delete to remove',
        nodeOpen: 'Open',
        nodeNoFile: 'This node has no file',
        nodeRef: 'Use as reference',
        nodeDelete: 'Remove from canvas',
        nodeFavorite: 'Favorite',
        nodeUnfavorite: 'Unfavorite',
        generatedToCanvas: 'Placed on the canvas',
        newText: 'New text node',
        newNode: 'New',
        characterNode: 'Character',
        characterNew: 'Character node',
        characterPick: 'Pick a character',
        characterNotSet: 'No character',
        characterNoRefs: 'This character has no reference images',
        characterNoDesc: 'No look description yet — add one on the Characters page to keep shots consistent',
        characterCanvasEmpty: 'No characters yet — save one on the Characters page, then pick it here',
        characterGone: ' (deleted)',
        characterHint: 'Connect to an image / video node: reference images are attached and the look description goes into the prompt',
        characterChip: 'Character',
        characterNoInput: 'A character node is a source — it takes no input',
        characterOnlyGen: 'A character node only connects to image / video generators',
        characterNoRefsLink: 'This character has no reference image yet — add one on the Characters page',
        characterNoteHead: '[Character reference]',
        characterNoteTail: ' (see the attached reference images)',
        refNode: 'Reference',
        refNew: 'Reference node',
        refCount: 'images',
        refEmptyShort: 'empty',
        refEmpty: 'No images yet — pick from the gallery, upload a local file, paste a link, paste from the clipboard, or pull images off a character card',
        refFromGallery: 'From gallery',
        refFromLocal: 'Local file',
        refFromUrl: 'Paste link',
        refPaste: 'Paste',
        refPasteHint: 'Reads an image from the clipboard (screenshots work); with the node selected, Ctrl/Cmd+V does the same',
        refPasteEmpty: 'The clipboard has no image and no http(s) link',
        refPasteBlocked: 'The clipboard is unavailable here — use “Local file”, or select the node and press Ctrl/Cmd+V',
        refPasteFail: 'Paste failed: ',
        refFromCharacter: 'Character',
        refAddUrl: 'Add',
        refUrlPlaceholder: 'https://… image URL',
        refUrlBad: 'The link must start with http:// or https://',
        refRemove: 'Remove this image',
        refClear: 'Clear reference images',
        refImporting: 'Importing',
        refImportFail: 'The host returned no image path',
        refLocalBlocked: 'The file picker is unavailable here — use “From gallery” or “Paste link”',
        refPickHint: 'Click a thumbnail to add it to this node, click again to remove',
        refPickEmpty: 'No finished images yet — generate a few, then come back',
        refNoInput: 'A reference node is a source — it takes no input',
        refOpenFirst: 'Open the first image',
        pickFromHistory: 'Pick from history',
        pickToCanvas: 'Pick one for the canvas',
        textPlaceholder: 'Type something…',
        duplicate: 'Duplicate node',
        textHint: 'Double-click empty space to add a text node',
        newImageNode: 'Image node',
        newVideoNode: 'Video node',
        newPromptNode: 'Prompt refiner',
        optimize: 'Refine prompt',
        optimizing: 'Refining…',
        promptInput: 'One line, e.g. “a girl running down a neon street at night”',
        promptOutput: 'The refined prompt lands here',
        sendToImageNode: 'Turn it into an image node',
        nodeFollowQueue: 'Follow queue',
        parallel: 'Parallel models',
        parallelHint: 'Send the same prompt to several models at once. The host decides actual concurrency: global slots + per-model caps, throttled models degrade to serial',
        parallelCount: 'models',
        parallelAdd: 'Add a model',
        parallelRemove: 'Remove this model',
        parallelFoot: 'One click = one result per model',
        parallelQueued: 'queued',
        parallelNoJob: 'no job id returned',
        runAll: 'Run',
        runAllRunning: 'Running',
        runAllHint: 'Run every node that has no result yet, in dependency order: upstream first, nodes with a result are skipped; click again to stop scheduling',
        runAllStart: 'Running in order:',
        runAllNothing: 'Every node already has a result',
        runAllDone: 'The whole chain is done',
        runAllPaused: 'Stopped (jobs already running finish on their own)',
        runAllStopped: 'Stopped: a node failed',
        nodeRun: 'Generate',
        nodeQueued: 'Queued',
        nodeRunning: 'Running',
        cancelRun: 'Cancel',
        cancelAsk: 'Cancel this run? The submitted job will be aborted.',
        cancelYes: 'Cancel run',
        cancelNo: 'Keep waiting',
        canceling: 'Cancelling…',
        canceled: 'Cancelled',
        nodeFailed: 'Failed',
        nodeCancelled: 'Cancelled',
        nodeDone: 'Done',
        submitting: 'Submitting…',
        submitted: 'Submitted, waiting…',
        jobLost: 'Interrupted by restart',
        jobLostHint: 'Host jobs live in memory only, so this run cannot be recovered after a restart (the relay may still have billed it). Click Generate to submit again; results already on the canvas are unaffected.',
        nodeDeleteNode: 'Delete node',
        editText: 'Edit text',
        connectHint: 'Drag onto another node to connect',
        resizeHint: 'Drag to resize the node (the prompt box grows with it)',
        linkToNew: 'Connect to a new node',
        presetGeneral: 'General',
        upstream: 'Upstream',
        fromPromptNode: 'prompt inherited',
        promptInheritedHint: 'This text comes from the upstream prompt node and is editable: changed characters get a background and become this node\'s own prompt, so it stops following upstream. Use "Follow upstream again" below to revert.',
        followUpstream: 'Follow upstream again',
        followUpstreamHint: 'Clear this node\'s own prompt and follow the upstream prompt node again',
        upload: 'Upload',
        viaUpload: 'Upload refs to the relay',
        viaUploadHint: 'Adds an upload node between the media nodes and this one: local images/videos are swapped for public URLs only when you run, at that step. No run, no upload.',
        viaUploadOn: 'linked',
        uploadNeedMedia: 'Connect an image or video node first',
        uploadIdle: 'Not uploaded',
        uploadIdleHint: 'Uploads only when you run',
        uploadNow: 'Upload now',
        uploadAgain: 'Upload again',
        uploadStale: 'Upstream media changed, upload again',
        uploading: 'Uploading…',
        uploadDone: 'Uploaded',
        uploadFailed: 'Upload failed',
        uploadCopy: 'Click to copy the link',
        uploadNoMedia: 'The upload node only takes images / videos',
        uploadNoUpload: 'An upload node cannot feed another upload node',
        uploadOnlyGen: 'The upload node only connects to image / video generators',
        uploadFailPrefix: 'Reference upload failed: ',
        menuGen: 'Generate',
        menuProcess: 'Process',
        menuImage: 'Image',
        menuPrompt: 'Prompt',
        toolUpscale4k: '4K upscale',
        toolInterp: 'Interpolate',
        toolMatte: 'UI matte',
        toolAlpha: 'Transparency',
        toolSplit: 'UI split',
        toolSpine: 'Spine split',
        toolCharAnim: 'Character anim',
        toolRun: 'Run',
        toolModePy: 'Python',
        toolModeAi: 'AI model',
        toolIdle: 'Idle',
        toolRunning: 'Working…',
        toolDone: 'Done',
        toolFailed: 'Failed',
    toolInterrupted: 'The last run was interrupted (page reload, tab closed or host restart). It may have finished anyway — check the gallery / history first, then re-run.',
        toolNoInput: 'Connect an image or video node first',
        toolNoSource: 'No input',
        toolPendingShort: 'upstream rendering',
        toolPending: 'The upstream is still rendering — run again once it has an output',
        toolNeedsVideo: 'This tool only takes video — connect a video node',
        toolNeedsImage: 'This tool only takes an image',
        toolInput: 'In',
        toolOutput: 'Out',
        toolArrow: '→',
        toolAny: 'any media',
        pendingUpstream: 'upstream rendering',
        toolNeedPrompt: 'AI mode needs a prompt',
        toolParts: 'Split into',
        toolPartsUnit: 'parts',
        toolSlow: 'Video jobs take a few minutes',
        toolModePyHint: 'Local Python / ffmpeg, free',
        toolModeAiHint: 'Goes through the relay, paid per run',
        toolHintUpscale4k: 'Lanczos upscale + sharpen (deterministic, not AI super-resolution)',
        toolHintInterp: 'Motion-estimated frame interpolation (above 1080p it estimates at 1080p, then scales back)',
        toolCompose: 'Compose',
        toolHintCompose: 'Join several videos in connection order; no transition means a hard cut',
        composeCut: 'Hard cut (no transition)',
        composeFade: 'Cross fade',
        composeDissolve: 'Dissolve',
        composeSlide: 'Slide left',
        composeCircle: 'Circle open',
        composeWipe: 'Wipe left',
        composeCross: 'Overlap',
        composeResFirst: 'Same as first',
        composeRes720: '720p',
        composeRes1080: '1080p',
        composeInputs: 'Inputs',
        composeEmpty: 'Connect video nodes: order follows the connections, use ↑ ↓ to reorder',
        composeNeedTwo: 'Compose needs at least two videos',
        composePending: 'A video is still rendering — compose once it is ready',
        composeTooMany: 'At most 20 clips per compose',
        composeOrderHint: 'Order = connection order',
        composeMoveUp: 'Move up',
        composeMoveDown: 'Move down',
        composeDetach: 'Leave out of compose',
        composeFpsHint: 'Local ffmpeg, normalised to 30fps, free',
        toolHintMatte: 'rembg cuts the subject out as a transparent PNG',
        toolHintAlpha: 'Same engine, gentler defaults for whole-image keying',
        toolHintSplit: 'Connected components by alpha / corner colour, one PNG each',
        toolHintSpine: 'Splitting a character into head/torso/limbs needs a part-segmentation model',
        toolUnavailable: 'Not wired up: ',
        toolLongSide: 'Long side',
        toolFps: 'FPS',
        canvasDefault: 'Canvas',
        canvasPick: 'Switch canvas',
        canvasNew: 'New canvas',
        canvasRename: 'Rename',
        canvasCopy: 'Duplicate',
        canvasDelete: 'Delete canvas',
        canvasSaveTemplate: 'Save as template',
        canvasFromTemplate: 'New from template',
        templateNamePrompt: 'Name this template',
        templateSaved: 'Saved as template',
        templateUsed: 'Canvas created from template',
        templateEmpty: 'No templates yet — save a flow as a template, or @画布 in the chat and let the model build one.',
        templateHint: 'Templates store structure and settings only, not finished jobs or outputs. Flows created by @画布 in chat show up here too.',
        templateEdges: 'edges',
        templateUse: 'Use it',
        delete: 'Delete',
        canvasImport: 'Import .canvas',
        canvasNamePrompt: 'Name the new canvas',
        canvasRenamePrompt: 'Rename to',
        canvasCopySuffix: 'copy',
        canvasDeleteConfirm: 'Delete canvas',
        canvasLastOne: 'Keep at least one canvas',
        canvasImportBad: 'Not a valid .canvas file',
        canvasCount: 'nodes',
        refVideos: 'Reference video',
        videoRefsMax: 'Ref video ≤',
        noVideoRefs: 'No ref video',
        linkNoVideo: "doesn't take reference video",
        linkVideoToImage: 'A video cannot feed an image node',
        mergeShots: 'Merge shots',
        mergeNeedTwo: 'Shift-click two or more videos first',
        mergeDone: 'Shots merged',
        mergeFailed: 'Merge failed',
        merging: 'Merging…',
        storyboardSplit: 'Split into',
        storyboardSplitUnit: 'shot nodes',
        storyboardBad: 'No shot JSON found in the output',
        selectHint: 'Shift-click to multi-select nodes',
        videoRefsHint: 'Reference video is for "continue the previous shot / match this footage"; only sd-2*, sd-2.5*, wan-3.0* and Doubao-Seedance accept it. Local files are uploaded to the relay host first.',
      }

    /** 常用尺寸：gpt-image 系只吃这几档，别的走自定义。 */
    const SIZE_PRESETS = [
      { label: '1:1', value: '1024x1024' },
      { label: '3:2', value: '1536x1024' },
      { label: '2:3', value: '1024x1536' },
      { label: '2:1 宽', value: '2048x1024' },
      { label: '1:2 竖', value: '1024x2048' },
    ]

    const STYLE_PRESETS = [
      { label: '游戏图标', text: 'game icon, centered subject, flat vector, bold outline, subtle glow, no text' },
      { label: '写实', text: 'photorealistic, natural lighting, 35mm lens, high detail' },
      { label: '赛博朋克', text: 'cyberpunk, neon rim light, wet asphalt reflections, teal and magenta palette' },
      { label: '像素风', text: 'pixel art, 32-bit, limited palette, crisp pixels, dithering' },
      { label: '国风', text: 'chinese ink painting style, xuan paper texture, muted colors, negative space' },
      { label: '暗黑奇幻', text: 'dark fantasy, volumetric fog, dramatic chiaroscuro, ember highlights' },
    ]

    const QUALITIES = ['auto', 'low', 'medium', 'high']
    const FORMATS = ['png', 'jpeg', 'webp']
    const DURATIONS = [4, 5, 6, 8, 10, 15, 20, 30]

  /** 视频模型自己的时长区间（宿主按中转文档算好发过来），没有就退回 1~30。 */
  const videoRange = (limits, model) => limits?.videoDuration?.[model] ?? { min: 1, max: 30 }

  /** 把时长夹进模型区间；宿主提交时还会再夹一次，这里是为了界面和预计花费一致。 */
  const clampDurationTo = (limits, model, value) => {
    const range = videoRange(limits, model)
    const number = Number(value)
    return Math.min(range.max, Math.max(range.min, Number.isFinite(number) && number > 0 ? number : range.min))
  }

  /** 某个模型的硬约束（宿主从中转文档里抠出来的）。 */
  const specOf = (specs, model) => (model === undefined || model === '' ? undefined : specs?.models?.[model])

  /**
   * 视频模型吃哪些素材：图最多几张、视频最多几条。
   * 宿主在 /state 的 limits.videoCaps 里按中转文档算好；拿不到就退回 specs，再拿不到
   * 返回 undefined —— 此时一律放行（旧宿主 / 文档还没拉到时不能把路全堵死）。
   */
  const videoCapsOf = (limits, specs, model) => {
    if (typeof model !== 'string' || model === '') return undefined
    const fromLimits = limits?.videoCaps?.[model]
    if (fromLimits !== undefined) return fromLimits
    const spec = specOf(specs, model)
    if (spec === undefined) return undefined
    return { images: spec.images ?? { min: 0, max: 4 }, videos: spec.videos }
  }

  /**
   * 参考视频上限。videos 缺失（旧宿主 / 文档没写）一律当「不限」——
   * 宁可让中转去拒，也不要在页面上把本来能跑的路堵死。
   */
  const videoRefLimit = (caps) => {
    if (caps === undefined || caps === null) return Infinity
    if (caps.videos === undefined || caps.videos === null) return Infinity
    const max = Number(caps.videos.max)
    return Number.isFinite(max) ? Math.max(0, max) : Infinity
  }

  const IMAGE_REL = /\.(png|jpe?g|webp|gif|bmp)$/iu
  const VIDEO_REL = /\.(mp4|mov|webm|m4v)$/iu

  /** 分镜脚本 → 镜头数组。容忍 ```json 代码块和前后废话。 */
  const parseStoryboard = (text) => {
    if (typeof text !== 'string' || text.trim() === '') return []
    const cleaned = text.replace(/^```(?:json)?/iu, '').replace(/```$/u, '').trim()
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start < 0 || end <= start) return []
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1))
      const shots = Array.isArray(parsed?.shots) ? parsed.shots : []
      return shots
        .map((shot, index) => ({
          title: String(shot?.title ?? `镜头 ${index + 1}`).trim(),
          prompt: String(shot?.prompt ?? '').trim(),
          duration: Number(shot?.duration) || 0,
        }))
        .filter((shot) => shot.prompt !== '')
        .slice(0, 12)
    } catch {
      return []
    }
  }

  /** 把约束念成一行：`5~15s · 需 ≥1 图 ≤9 · 720p · 提示词 ≤7000`。 */
  const specHint = (spec) => {
    if (spec === undefined || spec === null) return ''
    const parts = []
    if (spec.duration !== undefined) parts.push(`${spec.duration.min}~${spec.duration.max}s`)
    if (spec.images !== undefined) {
      if (Number(spec.images.min) > 0) parts.push(`${T.needsImage}${spec.images.max !== undefined ? ` ≤${spec.images.max}` : ''}`)
      else if (spec.images.max !== undefined) parts.push(`${T.maxImages} ${spec.images.max}`)
    }
    if (Array.isArray(spec.resolutions) && spec.resolutions.length > 0) parts.push(spec.resolutions.join('/'))
    if (spec.promptMax !== undefined) parts.push(`${T.promptMax} ${spec.promptMax}`)
    return parts.join(' \u00b7 ')
  }
    /** 下拉里能选的时长：落在区间内的预设 + 当前值（免得选中值不在列表里显示成空白）。 */
  const durationChoices = (limits, model, current) => {
    const range = videoRange(limits, model)
    const list = DURATIONS.filter((value) => value >= range.min && value <= range.max)
    if (current >= range.min && current <= range.max && !list.includes(current)) list.push(current)
    list.sort((a, b) => a - b)
    return list.length === 0 ? [range.min] : list
  }

    /* ------------------------------------------------------------------ 样式 */

  /** 设置页色板里「没配过」时显示的颜色，只是预览；真正存的是空串（跟随主题）。 */
  const DEFAULT_EDIT_BG = '#e8efff'

  const CSS = [
      '.hs-root{display:flex;height:100%;min-height:0;background:var(--dsw-alias-bg-base,#0f0f11);color:var(--dsw-alias-label-primary,#e9e9ec);font-size:13px;box-sizing:border-box}',
      '.hs-root *{box-sizing:border-box}',

      /* 左侧导航 */
      '.hs-rail{flex:0 0 208px;display:flex;flex-direction:column;gap:18px;padding:22px 14px 16px;border-right:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.16));background:var(--dsw-alias-bg-layer-1,#141416)}',
      '.hs-brand{display:flex;align-items:center;gap:10px;padding:0 8px}',
      '.hs-brand-name{display:flex;flex-direction:column;line-height:1.25}',
      '.hs-brand-name b{font-size:14px;font-weight:600;letter-spacing:.2px}',
      '.hs-brand-name span{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-nav{display:flex;flex-direction:column;gap:4px}',
      '.hs-nav-item{display:flex;align-items:center;gap:10px;height:40px;padding:0 12px;border:0;border-radius:12px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:13px;cursor:pointer;text-align:left;transition:background .12s ease,color .12s ease}',
      '.hs-nav-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#e9e9ec)}',
      '.hs-nav-item[data-active="true"]{background:var(--dsw-alias-bg-layer-3,#26262b);color:var(--dsw-alias-label-primary,#fff);font-weight:500}',
      '.hs-nav-item .hs-nav-badge{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f95);font-variant-numeric:tabular-nums}',
      '.hs-rail-foot{margin-top:auto;display:flex;flex-direction:column;gap:6px;padding:12px;border-radius:14px;background:var(--dsw-alias-bg-layer-2,#191919);font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-rail-foot b{color:var(--dsw-alias-label-secondary,#b6b9bd);font-weight:500;font-variant-numeric:tabular-nums}',

      /* 右侧舞台 */
      '.hs-stage{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}',
      '.hs-top{display:flex;align-items:center;gap:16px;padding:20px 26px 14px;flex:none}',
      '.hs-top-title{display:flex;flex-direction:column;gap:3px;min-width:0}',
      '.hs-top-title h1{margin:0;font-size:18px;font-weight:600;letter-spacing:.2px}',
      '.hs-top-title span{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-top-actions{margin-left:auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}',
      '.hs-chip{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#161618);color:var(--dsw-alias-label-secondary,#b6b9bd);font-size:11.5px;max-width:300px;overflow:hidden}',
      '.hs-chip .hs-ellip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.hs-chip.ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#3ecf8e) 42%,transparent)}',
      '.hs-chip.warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d29922) 48%,transparent);color:var(--dsw-alias-state-warn-label,#d29922)}',
      '.hs-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}',
      '.hs-dot.ok{background:var(--dsw-alias-state-success-primary,#3ecf8e)}',

      '.hs-content{flex:1;min-height:0;overflow:auto;padding:6px 26px 30px}',
      '.hs-content::-webkit-scrollbar{width:10px}',
      '.hs-content::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(127,127,127,.3));border-radius:8px;border:3px solid transparent;background-clip:content-box}',

      /* 卡片与分栏 */
      '.hs-split{display:grid;grid-template-columns:minmax(340px,420px) minmax(0,1fr);gap:20px;align-items:start}',
      '@media (max-width:1080px){.hs-split{grid-template-columns:1fr}}',
      '.hs-card{display:flex;flex-direction:column;gap:16px;padding:20px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18));border-radius:20px;background:var(--dsw-alias-bg-layer-1,#151517)}',
      '.hs-card-head{display:flex;align-items:center;gap:10px}',
      '.hs-card-head h2{margin:0;font-size:13.5px;font-weight:600}',
      '.hs-card-head .hs-muted{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-card-head .hs-grow{margin-left:auto}',

      /* 页签 */
      '.hs-tabs{display:flex;gap:4px;padding:4px;border-radius:14px;background:var(--dsw-alias-bg-layer-2,#1d1d20)}',
      '.hs-tab{flex:1;height:32px;border:0;border-radius:11px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}',
      '.hs-tab:hover{color:var(--dsw-alias-label-primary,#fff)}',
      '.hs-tab[data-active="true"]{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#111);font-weight:500;box-shadow:0 1px 3px rgba(0,0,0,.18)}',
      '.hs-tabs.ghost{background:transparent;padding:0;gap:8px}',
      '.hs-tabs.ghost .hs-tab{flex:0 0 auto;height:30px;padding:0 14px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:999px;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      '.hs-tabs.ghost .hs-tab[data-active="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-label-primary,#fff);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 16%,transparent)}',
      '.hs-modehint{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f95);margin-top:-6px}',

      /* 表单 */
      '.hs-field{display:flex;flex-direction:column;gap:8px}',
      '.hs-label{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-tertiary,#8a8f95);font-size:11.5px}',
      '.hs-price{font-variant-numeric:tabular-nums;color:var(--dsw-alias-brand-primary,#6c8bff);white-space:nowrap}',
      '.hs-control{width:100%;height:38px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:12px;background:var(--dsw-alias-bg-base,#101012);color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:13px;outline:none}',
      'textarea.hs-control{height:auto;min-height:132px;padding:12px;line-height:1.6;resize:vertical}',
      '.hs-control:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.hs-row2{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
      '.hs-row3{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}',
      '.hs-chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
      '.hs-pill{height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease}',
      '.hs-pill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}',
      '.hs-pill[data-active="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-label-primary,#fff);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 18%,transparent)}',
      '.hs-link{border:none;background:none;color:var(--dsw-alias-brand-primary,#6c8bff);font:inherit;font-size:11.5px;cursor:pointer;padding:0}',
      '.hs-ref{position:relative;width:60px;height:60px;border-radius:14px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26))}',
      '.hs-ref img{width:100%;height:100%;object-fit:cover;display:block}',
      '.hs-ref-x{position:absolute;top:3px;right:3px;width:18px;height:18px;line-height:16px;border:none;border-radius:50%;background:rgba(0,0,0,.62);color:#fff;font-size:11px;cursor:pointer;padding:0}',
      '.hs-thumb{width:72px;height:72px;object-fit:cover;border-radius:14px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24))}',
      '.hs-thumb.wide{width:100%;height:auto;max-height:46vh;object-fit:contain;background:var(--dsw-alias-bg-layer-2,#141416);border-radius:16px}',

      '.hs-actions{display:flex;gap:10px;margin-top:2px}',
      '.hs-button{flex:1;height:42px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:14px;background:var(--dsw-alias-bg-layer-2,#1a1a1d);color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:13px;cursor:pointer}',
      '.hs-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}',
      '.hs-button.primary{background:var(--dsw-alias-label-primary,#e9e9ec);color:var(--dsw-alias-bg-base,#101012);border-color:transparent;font-weight:600}',
      '.hs-button.primary:hover:not(:disabled){opacity:.88}',
      '.hs-button:disabled{opacity:.45;cursor:not-allowed}',
      '.hs-note{font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#8a8f95);padding:10px 12px;border-radius:12px;border:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.24))}',
      '.hs-note.error{color:var(--dsw-alias-label-error,#f16a6a);border-style:solid;border-color:color-mix(in srgb,var(--dsw-alias-label-error,#f16a6a) 40%,transparent)}',

      /* 画廊 */
      '.hs-chips-label{font-size:11px;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      '.hs-gallery-group{display:flex;flex-direction:column;gap:12px;min-width:0}',
      '.hs-group-head{display:flex;align-items:center;gap:8px}',
      '.hs-group-head::before{content:"";width:3px;height:12px;border-radius:2px;background:var(--dsw-alias-brand-primary,#6b8afd)}',
      '.hs-group-title{font-size:12.5px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-primary,#e8e8ea)}',
      '.hs-group-count{padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.14));font-size:10.5px;color:var(--dsw-alias-label-secondary,#9a9aa2)}',
      '.hs-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,200px));gap:16px;justify-content:start}',
      '.hs-tile{display:flex;flex-direction:column;gap:8px;margin:0;padding:10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18));border-radius:18px;background:var(--dsw-alias-bg-layer-1,#151517);position:relative}',
      '.hs-tile-media{width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px;display:block;background:var(--dsw-alias-bg-layer-2,#101012);cursor:zoom-in}',
      '.hs-tile-badge{position:absolute;left:18px;top:18px;padding:2px 8px;border-radius:999px;background:rgba(0,0,0,.55);color:#fff;font-size:10px;letter-spacing:.6px}',
      '.hs-star{position:absolute;right:16px;top:16px;width:26px;height:26px;border:none;border-radius:50%;background:rgba(0,0,0,.45);color:#fff;font-size:13px;cursor:pointer;padding:0;z-index:2}',
      '.hs-star[data-on="true"]{color:#f5c451}',
      '.hs-tile-acts{position:absolute;inset:auto 12px 12px 12px;display:flex;gap:6px;opacity:0;transition:opacity .12s ease}',
      '.hs-tile:hover .hs-tile-acts{opacity:1}',
      '.hs-mini{flex:1;height:26px;border:1px solid rgba(255,255,255,.2);border-radius:9px;background:rgba(0,0,0,.55);color:#fff;font:inherit;font-size:11px;cursor:pointer}',
      '.hs-mini:hover{background:rgba(0,0,0,.75)}',
      '.hs-tile-meta{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f95);white-space:nowrap}',
      '.hs-tile-meta .hs-ellip{min-width:0;flex:1}',

      /* 素材卡：tile + 分类 / 设为角色 */
      '.hs-asset{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.hs-asset-bar{display:flex;gap:6px;align-items:center}',
      '.hs-asset-type{flex:1;min-width:0;height:26px;padding:0 6px;font-size:11px}',
      '.hs-asset-bar .hs-mini{flex:0 0 auto;padding:0 8px;white-space:nowrap}',
      '.hs-hint-inline{max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',

      /* 概览数字 */
      '.hs-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}',
      '.hs-stat{padding:14px;border-radius:14px;background:var(--dsw-alias-bg-layer-2,#191919);display:flex;flex-direction:column;gap:4px}',
      '.hs-stat b{font-size:19px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.3px}',
      '.hs-stat span{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-ellip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',

      /* 任务卡 */
      '.hs-job{display:flex;flex-direction:column;gap:10px;padding:16px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));border-radius:16px;background:var(--dsw-alias-bg-layer-1,#151517);margin-bottom:10px}',
      '.hs-job-head{display:flex;align-items:center;gap:10px;font-size:12.5px}',
      '.hs-job-title{font-weight:500}',
      '.hs-job-state{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8a8f95);font-variant-numeric:tabular-nums}',
      '.hs-bar{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#26262b);overflow:hidden}',
      '.hs-bar i{display:block;height:100%;width:40%;border-radius:999px;background:var(--dsw-alias-brand-primary,#4d6bfe);animation:hs-slide 1.2s ease-in-out infinite}',
      '@keyframes hs-slide{0%{transform:translateX(-100%)}100%{transform:translateX(260%)}}',
      '.hs-job-prompt{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f95);line-height:1.5;max-height:3em;overflow:hidden}',
      '.hs-job-error{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-error,#f16a6a);padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-label-error,#f16a6a) 10%,transparent)}',

      /* 空态 */
      '.hs-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:56px 20px;border:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:20px;color:var(--dsw-alias-label-tertiary,#8a8f95);font-size:12.5px;text-align:center}',

      /* 角色卡 / 工具卡 */
      '.hs-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}',
      '.hs-charcard{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18));border-radius:18px;background:var(--dsw-alias-bg-layer-1,#151517)}',
      '.hs-charcard-top{display:flex;align-items:center;gap:12px}',
      '.hs-charcard-name{font-weight:600;font-size:13px}',
      '.hs-charcard-desc{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8a8f95);max-height:4.6em;overflow:hidden}',
      '.hs-charcard-acts{display:flex;gap:8px}',
      '.hs-charcard-acts .hs-button{height:34px;font-size:12px}',

      /* 设置页 */
      '.hs-setting{display:flex;align-items:flex-start;gap:14px;padding:16px;border-radius:16px;background:var(--dsw-alias-bg-layer-2,#191919)}',
      '.hs-setting .hs-setting-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}',
      '.hs-setting b{font-size:13px;font-weight:500}',
      '.hs-setting span{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-switch{flex:0 0 auto;width:44px;height:26px;padding:2px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:999px;background:var(--dsw-alias-bg-base,#101012);cursor:pointer;transition:background .15s ease}',
      '.hs-switch i{display:block;width:20px;height:20px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#8a8f95);transition:transform .15s ease,background .15s ease}',
      '.hs-switch[data-on="true"]{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:transparent}',
      '.hs-switch[data-on="true"] i{transform:translateX(18px);background:#fff}',
      '.hs-qrow{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));border-radius:12px;background:var(--dsw-alias-bg-base,#101012)}',
      '.hs-qrow .hs-qidx{width:18px;text-align:center;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f95);font-variant-numeric:tabular-nums}',
      '.hs-qrow .hs-qname{flex:1;min-width:0;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.hs-qrow .hs-qprice{font-size:11px;color:var(--dsw-alias-brand-primary,#6c8bff);font-variant-numeric:tabular-nums}',
      '.hs-iconbtn{width:26px;height:26px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:12px;cursor:pointer;padding:0}',
      '.hs-iconbtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}',
      '.hs-iconbtn:disabled{opacity:.35;cursor:not-allowed}',
      '.hs-preset{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr) minmax(0,1.2fr) 26px;gap:10px;align-items:center}',
      '.hs-preset .hs-control{height:34px;font-size:12px;border-radius:10px}',
      '.hs-subhead{display:flex;align-items:center;gap:8px;margin-top:4px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-subhead .hs-grow{margin-left:auto}',

      /* 弹层 */
      '.hs-modal-mask{position:fixed;inset:0;z-index:60;display:grid;place-items:center;padding:40px;background:rgba(0,0,0,.62)}',
      '.hs-modal{width:min(860px,94vw);max-height:86vh;overflow:auto;display:flex;flex-direction:column;gap:16px;padding:22px;border-radius:22px;background:var(--dsw-alias-bg-base,#111);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));box-shadow:0 30px 80px rgba(0,0,0,.5)}',
      '.hs-modal.narrow{width:min(560px,94vw)}',
      '.hs-modal-head{display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '.hs-modal-head strong{font-size:14px}',
      '.hs-pickgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:10px}',
      '.hs-pick{padding:0;border:2px solid transparent;border-radius:14px;overflow:hidden;background:var(--dsw-alias-bg-layer-2,#161618);cursor:pointer;aspect-ratio:1}',
      '.hs-pick[data-active="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.hs-pick img{width:100%;height:100%;object-fit:cover;display:block}',
      '.hs-lightbox{position:fixed;inset:0;z-index:70;display:grid;place-items:center;padding:44px;background:rgba(0,0,0,.8)}',
      '.hs-lightbox img,.hs-lightbox video{max-width:100%;max-height:calc(100vh - 120px);border-radius:18px;box-shadow:0 30px 70px rgba(0,0,0,.6)}',
      '.hs-lb-bar{position:absolute;top:20px;right:22px;display:flex;gap:10px}',
      '.hs-lb-bar button,.hs-lb-bar a{height:34px;padding:0 14px;display:grid;place-items:center;border:1px solid rgba(255,255,255,.22);border-radius:12px;background:rgba(0,0,0,.5);color:#fff;font:inherit;font-size:12px;cursor:pointer;text-decoration:none}',
      '.hs-toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);padding:10px 18px;border-radius:999px;background:var(--dsw-alias-toast-bg,rgba(30,30,34,.95));color:var(--dsw-alias-label-primary,#fff);font-size:12px;box-shadow:0 12px 30px rgba(0,0,0,.4);z-index:80}',

      /* 无限画布 */
      '.hs-canvas-wrap{flex:1;min-height:0;display:flex;flex-direction:column;padding:0 26px 22px;overflow:hidden}',
      '.hs-canvas-host{position:relative;flex:1;min-height:420px;display:flex}',
      '.hs-canvas{position:relative;flex:1;min-width:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));border-radius:20px;background-color:var(--dsw-alias-bg-base,#0b0b0d);background-image:radial-gradient(circle,rgba(127,127,127,.26) 1px,transparent 1px);cursor:grab;touch-action:none;overscroll-behavior:contain;user-select:none;-webkit-user-select:none}',
      '.hs-canvas[data-panning="true"]{cursor:grabbing}',
      '.hs-world{position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;will-change:transform}',
      '.hs-node{position:absolute;border-radius:16px;overflow:hidden;background:var(--dsw-alias-bg-layer-2,#161618);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));box-shadow:0 10px 26px rgba(0,0,0,.34);cursor:grab;user-select:none}',
      '.hs-node:active{cursor:grabbing}',
      '.hs-node[data-selected="true"]{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 46%,transparent),0 12px 30px rgba(0,0,0,.38)}',
      '.hs-node img,.hs-node video{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;background:var(--dsw-alias-bg-layer-1,#101012)}',
      '.hs-node-foot{position:absolute;inset:auto 0 0 0;display:flex;align-items:center;gap:6px;padding:8px 10px;background:linear-gradient(180deg,transparent,rgba(0,0,0,.78));opacity:0;transition:opacity .12s ease}',
      '.hs-node:hover .hs-node-foot,.hs-node[data-selected="true"] .hs-node-foot{opacity:1}',
      '.hs-node-model{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:rgba(255,255,255,.86)}',
      '.hs-node-btn{flex:0 0 auto;width:24px;height:24px;border:1px solid rgba(255,255,255,.24);border-radius:8px;background:rgba(0,0,0,.5);color:#fff;font:inherit;font-size:12px;line-height:1;cursor:pointer;padding:0}',
      '.hs-node-btn:hover{background:rgba(0,0,0,.78)}',
      '.hs-node-btn[data-on="true"]{color:#f5c451;border-color:rgba(245,196,81,.6)}',
      '.hs-canvas-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;pointer-events:none;color:var(--dsw-alias-label-tertiary,#8a8f95);text-align:center;padding:24px}',
      '.hs-canvas-empty b{font-size:14px;font-weight:600;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      '.hs-canvas-empty span{font-size:12px;max-width:380px;line-height:1.6}',
      '.hs-canvas-tools{position:absolute;right:14px;bottom:14px;display:flex;align-items:center;gap:6px;padding:6px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:14px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#141416) 92%,transparent);box-shadow:0 12px 28px rgba(0,0,0,.34);backdrop-filter:blur(8px)}',
      '.hs-canvas-tools .hs-pill{height:26px;font-size:11.5px;padding:0 10px}',
      '.hs-canvas-zoom{min-width:52px;height:26px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:11.5px;font-variant-numeric:tabular-nums;cursor:pointer;padding:0 6px}',
      '.hs-canvas-hint{position:absolute;left:14px;bottom:16px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f95);pointer-events:none;max-width:46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',

      /* 画布：文本节点与新建菜单 */
      '.hs-node-text{background:var(--dsw-alias-bg-layer-1,#151517)}',
      '.hs-node-gen,.hs-node-prompt{cursor:default}',
      // 画布整体禁选，只有真正能输入/该复制的地方放开
      '.hs-gen-text,.hs-gen-row select,.hs-node-body{user-select:text;-webkit-user-select:text}',
      '.hs-node-body{width:100%;height:100%;padding:14px;overflow:auto;font-size:12.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary,#e9e9ec)}',
      '.hs-node-body:empty::before{content:attr(data-placeholder);color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-node-edit{width:100%;height:100%;padding:14px;border:0;outline:none;resize:none;background:transparent;color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:12.5px;line-height:1.6}',
      '.hs-canvas-add{position:absolute;left:14px;top:14px;z-index:6;display:flex;align-items:center;gap:6px}',
      '.hs-canvas-switch{max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.hs-canvas-menu{position:absolute;left:0;top:calc(100% + 8px);display:flex;flex-direction:column;gap:2px;min-width:148px;padding:6px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:12px;background:var(--dsw-alias-bg-layer-1,#151517);box-shadow:0 14px 32px rgba(0,0,0,.42);z-index:6}',
      '.hs-canvas-menu button{height:30px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:12px;text-align:left;cursor:pointer;white-space:nowrap}',
      '.hs-canvas-menu button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16));color:var(--dsw-alias-label-primary,#fff)}',
      '.hs-ctx-wrap{position:absolute;inset:0;z-index:7}',
      '.hs-canvas-menu.hs-ctx{z-index:8;min-width:176px;max-height:60vh;overflow-y:auto}',
      '.hs-canvas-menu button.hs-ctx-danger{color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-canvas-menu button.hs-ctx-danger:hover{background:color-mix(in srgb,var(--dsw-alias-label-error,#f16a6a) 18%,transparent);color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-ctx-sep{height:1px;margin:4px 2px;background:var(--dsw-alias-border-l2,rgba(127,127,127,.26))}',
      '.hs-ctx-head{padding:2px 10px 6px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      /* 二级导航：分组行带一个 ›，悬停时右侧浮出子菜单（浮层挂在菜单外面，免得被裁） */
      '.hs-canvas-menu button.hs-ctx-group{display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '.hs-canvas-menu button.hs-ctx-group-open{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 14%,transparent)}',
      '.hs-ctx-arrow{color:var(--dsw-alias-label-tertiary,#8b8f95);font-size:13px;line-height:1}',
      '.hs-canvas-menu.hs-ctx-sub{z-index:9;min-width:170px;max-height:60vh;overflow-y:auto}',
      /* 工具节点 */
      '.hs-node-tool{background:var(--dsw-alias-bg-layer-2,#17171a)}',
      '.hs-tool{display:flex;flex-direction:column;gap:8px;height:100%;padding:10px 12px}',
      '.hs-tool-body{display:flex;flex-direction:column;gap:7px;flex:1;min-height:0;overflow:auto}',
      '.hs-tool-mode{font-size:11px;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      '.hs-tool-prompt{width:100%;min-height:52px;resize:none;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-base,#0e0e10);color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:11.5px;line-height:1.5;padding:6px 8px;box-sizing:border-box}',
      '.hs-tool-hint{font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      /* 输入 → 输出：类型跟着上游走，生成中也要一眼看出来会出什么 */
      '.hs-tool-io{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      '.hs-tool-io-item{padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3))}',
      '.hs-tool-io-item[data-ready="true"]{color:var(--dsw-alias-label-primary,#e9e9ec);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 45%,transparent)}',
      '.hs-tool-io-item[data-pending="true"]{color:var(--dsw-alias-label-warning,#e0a04a);border-color:color-mix(in srgb,var(--dsw-alias-label-warning,#e0a04a) 45%,transparent)}',
      '.hs-tool-out{position:relative;border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-base,#0e0e10);max-height:120px;display:flex;justify-content:center}',
      '.hs-tool-out img,.hs-tool-out video{max-width:100%;max-height:120px;object-fit:contain;display:block}',
      '.hs-tool-out-info{position:absolute;right:6px;bottom:4px;font-size:10.5px;line-height:1;padding:3px 5px;border-radius:6px;background:rgba(0,0,0,.55);color:#fff;font-variant-numeric:tabular-nums}',
      '.hs-tool-parts{position:absolute;right:6px;bottom:6px;padding:1px 6px;border-radius:999px;background:rgba(0,0,0,.55);color:#fff;font-size:10px}',
      '.hs-tool-go{flex:0 0 auto;height:30px;border-radius:8px;border:1px solid var(--dsw-alias-brand-primary,#4d6bfe);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 18%,transparent);color:var(--dsw-alias-brand-primary,#9db0ff);font:inherit;font-size:12px;cursor:pointer}',
      '.hs-tool-go:disabled{opacity:.55;cursor:default}',

      /* 角色节点 */
      '.hs-node-char{background:var(--dsw-alias-bg-layer-2,#17171a)}',
      '.hs-char{display:flex;flex-direction:column;gap:8px;height:100%;padding:10px 12px;box-sizing:border-box}',
      '.hs-char-body{display:flex;flex-direction:column;gap:7px;flex:1;min-height:0;overflow:auto}',
      '.hs-char-refs{display:flex;gap:6px;align-items:center;flex-wrap:wrap}',
      '.hs-char-ref{width:64px;height:64px;object-fit:cover;border-radius:8px;background:var(--dsw-alias-bg-base,#0e0e10);display:block}',
      '.hs-char-desc{font-size:10.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,#9a9aa2);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}',
      '.hs-char-pick{width:100%;height:26px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-base,#0e0e10);color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:11.5px}',
      '.hs-char-hint{font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8b8f95)}',

      /* 参考图节点：一份可复用的图片清单 */
      '.hs-node-ref{background:var(--dsw-alias-bg-layer-2,#17171a)}',
      '.hs-ref-card{display:flex;flex-direction:column;gap:8px;height:100%;padding:10px 12px;box-sizing:border-box}',
      '.hs-ref-body{display:flex;flex-direction:column;gap:6px;flex:1;min-height:0;overflow:auto}',
      '.hs-ref-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(58px,1fr));gap:6px;align-content:start}',
      '.hs-ref-cell{position:relative;aspect-ratio:1;border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-base,#0e0e10)}',
      '.hs-ref-thumb{width:100%;height:100%;object-fit:cover;display:block}',
      '.hs-ref-x{position:absolute;right:2px;top:2px;width:16px;height:16px;padding:0;border:0;border-radius:6px;background:rgba(0,0,0,.62);color:#fff;font:inherit;font-size:11px;line-height:1;cursor:pointer;opacity:0}',
      '.hs-ref-cell:hover .hs-ref-x,.hs-node-ref[data-selected="true"] .hs-ref-x{opacity:1}',
      '.hs-ref-empty{font-size:10.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      '.hs-ref-url{display:flex;gap:4px;align-items:center}',
      '.hs-ref-url .hs-control{flex:1;min-width:0;height:26px;font-size:11px}',
      '.hs-ref-url .hs-button{flex:none;height:26px;padding:0 8px;font-size:11px}',
      '.hs-ref-acts{display:flex;gap:4px;align-items:center;flex:none;flex-wrap:wrap}',
      '.hs-ref-act{padding:2px 7px;border-radius:7px;border:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.34));background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:10.5px;line-height:1.6;cursor:pointer;white-space:nowrap}',
      '.hs-ref-act:hover{border-style:solid;color:var(--dsw-alias-label-primary,#e9e9ec)}',
      '.hs-ref-char{flex:1;min-width:64px;height:24px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-base,#0e0e10);color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:10.5px}',
      '.hs-ref-char:disabled{opacity:.45}',
      '.hs-ref-status{font-size:10.5px;color:var(--dsw-alias-label-warning,#e0a04a)}',

      /* 合成节点的输入清单 */
      '.hs-compose-list{display:flex;flex-direction:column;gap:4px}',
      '.hs-compose-row{display:flex;align-items:center;gap:4px;font-size:10.5px;color:var(--dsw-alias-label-secondary,#9a9aa2);min-width:0}',
      '.hs-compose-index{flex:none;width:14px;text-align:right;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      '.hs-compose-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}',
      '.hs-compose-btn{flex:none;width:18px;height:18px;padding:0;border-radius:5px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:transparent;color:inherit;font-size:10px;line-height:1;cursor:pointer}',
      '.hs-compose-btn:disabled{opacity:.35;cursor:default}',
      '.hs-compose-empty{font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      '.hs-compose-pending{color:var(--dsw-alias-label-warning,#e0a04a)}',

      /* 一键运行：主按钮 + 运行中的进度 */
      '.hs-canvas-run{border-color:var(--dsw-alias-brand-primary,#4f7cff);color:var(--dsw-alias-brand-primary,#4f7cff);font-weight:600}',
      '.hs-canvas-run.is-running{border-color:var(--dsw-alias-state-warning-primary,#d68b00);color:var(--dsw-alias-state-warning-primary,#d68b00)}',

      /* 多模型并行：一行一个模型，右边减号 */
      '.hs-parallel{display:flex;flex-direction:column;gap:6px;flex:none}',
      '.hs-parallel .hs-gen-row{gap:6px}',
      '.hs-parallel-minus{flex:none;width:28px;height:28px;padding:0;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:14px;line-height:1;cursor:pointer}',
      '.hs-parallel-minus:disabled{opacity:.35;cursor:default}',
      '.hs-parallel-foot{display:flex;align-items:center;gap:8px;flex:none}',
      '.hs-parallel-add{height:26px;padding:0 10px;border:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.34));border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:11px;cursor:pointer}',
      '.hs-parallel-add:disabled{opacity:.35;cursor:default}',
      '.hs-parallel-hint{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b8f95)}',

      /* 画布：生成器节点 / 提示词节点 */
      /* 底部留 16px 给「拖动改大小」的抓手，免得和生成按钮抢点击 */
      '.hs-gen{display:flex;flex-direction:column;gap:8px;height:100%;padding:12px 12px 16px}',
      '.hs-gen-head{display:flex;align-items:center;gap:6px;flex:none}',
      '.hs-gen-badge{flex:none;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 24%,transparent);color:var(--dsw-alias-brand-primary,#9db0ff);font-size:10.5px;white-space:nowrap}',
      '.hs-gen-state{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-gen-state[data-state="running"],.hs-gen-state[data-state="queued"]{color:var(--dsw-alias-state-warn-primary,#d29922)}',
      '.hs-gen-state[data-state="failed"],.hs-gen-state[data-state="cancelled"]{color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-gen-bar{flex:none;height:3px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#26262b);overflow:hidden;opacity:0;transition:opacity .18s ease}',
      '.hs-gen-bar[data-state="running"]{opacity:1}',
      '.hs-gen-bar[data-state="running"]::after{content:"";display:block;height:100%;width:40%;border-radius:999px;background:var(--dsw-alias-brand-primary,#4d6bfe);animation:hs-slide 1.2s ease-in-out infinite}',
      '.hs-gen-bar[data-state="done"]{opacity:1;background:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.hs-gen-bar[data-state="failed"]{opacity:1;background:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-gen-x{flex:none;width:20px;height:20px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f95);font:inherit;font-size:13px;line-height:1;cursor:pointer;padding:0}',
      '.hs-gen-x:hover{background:rgba(127,127,127,.2);color:var(--dsw-alias-label-primary,#fff)}',
      '.hs-gen-text{flex:1;min-height:0;width:100%;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:10px;background:var(--dsw-alias-bg-base,#0e0e10);color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:12px;line-height:1.55;resize:none;outline:none}',
      '.hs-gen-text:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.hs-gen-text[readonly]{border-style:dashed;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      /* 跟随上游：蓝色字 + 虚线边，和「自己改过的」拉开明显差距 */
      '.hs-gen-text[data-inherited="true"]{border-style:dashed;border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.4));color:var(--dsw-alias-brand-primary,#6c8bff)}',
      '.hs-gen-text[data-inherited="true"]:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}',
      /*
       * 自己改过的：只有改动的那几个字铺底色。textarea 画不了局部背景，
       * 所以背后放一层同字号同内边距的镜像文本，用 <mark> 标改动，textarea 背景透明叠上去。
       */
      '.hs-gen-wrap{position:relative;flex:1;min-height:0;display:flex;border-radius:10px;background:var(--dsw-alias-bg-base,#0e0e10)}',
      '.hs-gen-wrap .hs-gen-text{position:relative;z-index:1;background:transparent;scrollbar-gutter:stable}',
      '.hs-gen-hl{position:absolute;inset:1px;padding:8px 10px;border-radius:9px;overflow:hidden;scrollbar-gutter:stable;white-space:pre-wrap;overflow-wrap:break-word;word-break:break-word;font:inherit;font-size:12px;line-height:1.55;color:transparent;pointer-events:none;user-select:none}',
      '.hs-gen-mark{border-radius:2px;color:transparent;background:rgba(108,139,255,.22);background:color-mix(in srgb, var(--dsw-alias-brand-primary,#4d6bfe) 22%, transparent)}',
      '.hs-color{width:44px;height:30px;padding:2px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:8px;background:var(--dsw-alias-bg-base,#0e0e10);cursor:pointer}',
      '.hs-gen-reset{margin-left:6px;border:none;background:none;color:var(--dsw-alias-brand-primary,#6c8bff);font:inherit;font-size:10.5px;cursor:pointer;padding:0;text-decoration:underline;text-underline-offset:2px}',
      /* 视频节点上的「上传参考图到中转」开关 */
      '.hs-gen-check{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary,#b6b9bd);cursor:pointer;user-select:none}',
      '.hs-gen-check input{width:13px;height:13px;margin:0;accent-color:var(--dsw-alias-brand-primary,#4d6bfe);cursor:pointer}',
      '.hs-gen-check-state{color:var(--dsw-alias-brand-primary,#6c8bff);font-size:10.5px}',
      /* 上传节点 */
      '.hs-node-up{background:var(--dsw-alias-bg-layer-2,#17171a);border:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.4))}',
      '.hs-up{display:flex;flex-direction:column;gap:8px;height:100%;padding:10px 12px}',
      '.hs-up-body{display:flex;flex-direction:column;gap:5px;overflow:auto;flex:1;min-height:0}',
      '.hs-up-url{border:none;background:var(--dsw-alias-bg-base,#0e0e10);color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:10.5px;text-align:left;padding:3px 6px;border-radius:6px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.hs-up-url:hover{color:var(--dsw-alias-brand-primary,#6c8bff)}',
      '.hs-up-error{font-size:10.5px;color:var(--dsw-alias-state-error-primary,#e5534b);word-break:break-all}',
      '.hs-up-stale{font-size:10.5px;color:var(--dsw-alias-state-warn-primary,#d29922)}',
      '.hs-up-go{flex:0 0 auto;height:26px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary,#e9e9ec);font:inherit;font-size:11px;cursor:pointer}',
      '.hs-up-go:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary,#4d6bfe);color:var(--dsw-alias-brand-primary,#6c8bff)}',
      '.hs-up-go:disabled{opacity:.5;cursor:default}',
      '.hs-node-empty{display:flex;align-items:center;justify-content:center;height:100%;padding:16px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#b6b9bd);text-align:center}',
      '.hs-gen-row{display:flex;gap:6px;flex:none}',
      '.hs-gen-row select{flex:1;min-width:0;height:28px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.26));border-radius:8px;background:var(--dsw-alias-bg-base,#0e0e10);color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:11.5px;outline:none}',
      '.hs-gen-run{flex:none;height:30px;border:0;border-radius:9px;background:var(--dsw-alias-label-primary,#e9e9ec);color:var(--dsw-alias-bg-base,#101012);font:inherit;font-size:12px;font-weight:600;cursor:pointer}',
      '.hs-gen-run:disabled{opacity:.4;cursor:not-allowed}',
      '.hs-gen-cancel{flex:none;height:28px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.35));border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:11.5px;cursor:pointer}',
      '.hs-gen-cancel:hover:not(:disabled){border-color:var(--dsw-alias-label-error,#f16a6a);color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-gen-cancel:disabled{opacity:.45;cursor:default}',
      '.hs-gen-canceled{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8f95)}',
      '.hs-gen-confirm{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-error,#f16a6a) 10%,transparent)}',
      '.hs-gen-confirm-text{flex:1 1 100%;font-size:11px;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      '.hs-gen-confirm-yes,.hs-gen-confirm-no{flex:1;height:26px;border-radius:7px;font:inherit;font-size:11.5px;cursor:pointer}',
      '.hs-gen-confirm-yes{border:1px solid var(--dsw-alias-label-error,#f16a6a);background:color-mix(in srgb,var(--dsw-alias-label-error,#f16a6a) 18%,transparent);color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-gen-confirm-no{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.35));background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      '.hs-gen-link{flex:none;height:28px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary,#b6b9bd);font:inherit;font-size:11.5px;cursor:pointer}',
      '.hs-gen-link:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.16))}',
      '.hs-gen-error{flex:none;max-height:4.8em;overflow:hidden;overflow-wrap:anywhere;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-gen-spec{flex:none;font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-secondary,#9a9aa2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.hs-gen-spec.bad{color:var(--dsw-alias-label-error,#f16a6a)}',
      '.hs-tpl-list{display:flex;flex-direction:column;gap:8px;max-height:52vh;overflow:auto}',
      '.hs-tpl{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,#2a2a30);background:var(--dsw-alias-bg-l1,#17171a)}',
      '.hs-tpl-main{display:flex;flex-direction:column;gap:3px;min-width:0}',
      '.hs-tpl-main b{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.hs-tpl-acts{display:flex;align-items:center;gap:6px;flex:none}',

      /* 画布：单价 / 实付 */
      '.hs-gen-price{flex:none;display:flex;align-items:baseline;gap:8px;overflow:hidden;font-size:10.5px;line-height:1.4;white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
      '.hs-gen-price b{font-weight:600;color:var(--dsw-alias-brand-primary,#6c8bff)}',
      '.hs-gen-spent{min-width:0;margin-left:auto;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary,#b6b9bd)}',
      '.hs-node-price{position:absolute;right:8px;top:8px;padding:2px 7px;border-radius:999px;background:rgba(0,0,0,.58);color:#fff;font-size:10px;font-variant-numeric:tabular-nums;pointer-events:none}',

      /* 画布：连线与端口 */
      '.hs-edges{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none;z-index:0}',
      '.hs-edge{fill:none;stroke:var(--dsw-alias-brand-primary,#4d6bfe);stroke-width:2;stroke-opacity:.72;pointer-events:stroke;cursor:context-menu}',
      '.hs-edge:hover{stroke-opacity:1;stroke-width:2.6}',
      '.hs-edge-live{stroke-dasharray:7 6;stroke-opacity:.95;pointer-events:none}',
      '.hs-arrow-head{fill:var(--dsw-alias-brand-primary,#4d6bfe);fill-opacity:.82}',
      '.hs-port{position:absolute;right:6px;top:50%;width:18px;height:18px;margin-top:-9px;padding:0;border-radius:50%;border:2px solid var(--dsw-alias-bg-layer-1,#151517);background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:0;cursor:crosshair;z-index:3;transition:opacity .12s ease}',
      '.hs-node[data-selected="true"] .hs-port{opacity:1}',
      /*
       * 右下角抓手：拖一下改节点大小。生成器 / 提示词节点的输入框是 flex:1，
       * 节点一拉长，文字区自己就跟着长，不用单独给 textarea 做 measure。
       */
      '.hs-grip{position:absolute;right:3px;bottom:3px;width:14px;height:14px;border-right:2px solid var(--dsw-alias-label-tertiary,#8a8f95);border-bottom:2px solid var(--dsw-alias-label-tertiary,#8a8f95);border-bottom-right-radius:5px;opacity:0;cursor:nwse-resize;z-index:4;touch-action:none;transition:opacity .12s ease}',
      '.hs-node:hover .hs-grip,.hs-node[data-selected="true"] .hs-grip{opacity:.5}',
      '.hs-grip:hover{opacity:.95}',
      /* 生成器节点：抓手长在提示词框右下角（textarea 自己的原生把手是关掉的） */
      '.hs-gen-wrap .hs-grip{right:3px;bottom:3px;z-index:2}',
      '.hs-node-text .hs-grip{right:6px;bottom:6px}',
      '.hs-gen-out{position:relative;flex:0 0 auto;height:180px;border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-base,#0e0e10);cursor:zoom-in}',
      /* 重跑时旧图先压暗：让人一眼看出「这张是上一版，新的还在跑」 */
      '.hs-gen-out[data-busy="true"]{opacity:.5;filter:saturate(.65)}',
      '.hs-gen-out img,.hs-gen-out video{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}',
      '.hs-gen-refs{flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8a8f95)}',
    ].join('')

    /* ------------------------------------------------------------------ 工具函数 */

    const readForm = () => {
      try {
        const raw = window.localStorage.getItem(FORM_KEY)
        return raw === null ? {} : JSON.parse(raw)
      } catch {
        return {}
      }
    }

    const writeForm = (value) => {
      try {
        window.localStorage.setItem(FORM_KEY, JSON.stringify(value))
      } catch {
        // 隐私模式下写不了，忽略即可
      }
    }

    const formatBytes = (bytes) => {
      const value = Number(bytes) || 0
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`
      if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
      return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
    }

    /**
     * 节点上的「用时」：一分钟内留一位小数（4.2s / 12.3s / 42.7s），
     * 再长就写「2 分 41 秒」——画布上的节点卡片很窄，不能塞一串毫秒。
     */
    const formatElapsed = (milliseconds) => {
      const value = Number(milliseconds)
      if (!Number.isFinite(value) || value <= 0) return ''
      if (value < 60_000) return `${(value / 1000).toFixed(1)}s`
      const seconds = Math.round(value / 1000)
      return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
    }

    /** 用时前面那个分隔点；没有用时就不留空尾巴。 */
    const elapsedSuffix = (milliseconds) => {
      const text = formatElapsed(milliseconds)
      return text === '' ? '' : ` \u00b7 ${text}`
    }

    /**
     * 滚轮该不该被节点内部吃掉。
     *
     * 画布把滚轮绑定成缩放，所以节点里的长提示词输入框、工具面板、正文一律滚不动。
     * 这里沿 target → 画布边界往上找第一个「这个方向还能滚」的元素：
     * 找到就把手势让给它（不 preventDefault，浏览器自己去滚）；
     * 滚到顶 / 到底了返回 false，交回画布缩放——否则一头扎进节点里就出不来。
     */
    const wheelScrollsInside = (target, boundary, deltaX, deltaY) => {
      if (target === null || target === undefined || boundary === null || boundary === undefined) return false
      if (deltaX === 0 && deltaY === 0) return false
      const overflowOf = (element) => {
        try {
          const computed = typeof window?.getComputedStyle === 'function' ? window.getComputedStyle(element) : null
          return { x: String(computed?.overflowX ?? ''), y: String(computed?.overflowY ?? '') }
        } catch {
          return { x: '', y: '' }
        }
      }
      const scrollable = (value) => /auto|scroll|overlay/u.test(value)
      let element = target
      let guard = 0
      while (element !== null && element !== undefined && element !== boundary && guard < 64) {
        guard += 1
        const overflow = overflowOf(element)
        const height = Number(element.scrollHeight) || 0
        const visible = Number(element.clientHeight) || 0
        const width = Number(element.scrollWidth) || 0
        const visibleWidth = Number(element.clientWidth) || 0
        if (scrollable(overflow.y) && height > visible + 1) {
          const top = Number(element.scrollTop) || 0
          if (deltaY < 0 && top > 0) return true
          if (deltaY > 0 && top + visible < height - 1) return true
        }
        if (scrollable(overflow.x) && width > visibleWidth + 1) {
          const left = Number(element.scrollLeft) || 0
          if (deltaX < 0 && left > 0) return true
          if (deltaX > 0 && left + visibleWidth < width - 1) return true
        }
        element = element.parentElement
      }
      return false
    }

    const formatClock = (timestamp) => {
      if (!timestamp) return ''
      const date = new Date(timestamp)
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /*
     * 画廊分类：一个条目只落一个桶（4K → 其它工具 → 视频 → 图片）。
     * 筛选、分组、磁贴标签全走这一套，避免三处口径不一致
     * —— 之前「4K」页签比对的是 entry.tool === 'upscale'，而本机 4K 记的是 'upscale4k'，
     *    结果 4K 页签永远是空的。
     */
    const galleryKindOf = (entry) => {
      const tool = String(entry?.tool ?? '')
      if (tool === 'upscale4k' || tool === 'upscale') return 'upscale'
      if (tool !== '') return 'tool'
      return entry?.kind === 'video' ? 'video' : 'image'
    }
    /** 分组顺序：作品（视频 / 图片）排在前面，处理结果往后。 */
    const GALLERY_KIND_ORDER = ['video', 'image', 'upscale', 'tool']
    const GALLERY_KIND_LABEL = { video: 'groupVideo', image: 'groupImage', upscale: 'groupUpscale', tool: 'groupTool' }
    /** 工具 id → 卡片上能看懂的名字；'upscale' 是中转 AI 超分，'upscale4k' 是本机 4K。 */
    const TOOL_TITLE_KEYS = {
      upscale: 'toolUpscale4k',
      upscale4k: 'toolUpscale4k',
      interp: 'toolInterp',
      compose: 'toolCompose',
      merge: 'toolMerge',
      matte: 'toolMatte',
      alpha: 'toolAlpha',
      split: 'toolSplit',
      spine: 'toolSpine',
    }
    const toolTitle = (id) => T[TOOL_TITLE_KEYS[String(id ?? '')] ?? ''] ?? ''
    /** 工具条目的 prompt 是服务端拼的「工具id 相对路径」，磁贴上换成「工具名 · 文件名」。 */
    const entryTitle = (entry) => {
      const prompt = String(entry?.prompt ?? '')
      const tool = String(entry?.tool ?? '')
      const name = toolTitle(tool)
      if (tool !== '' && name !== '' && prompt.startsWith(`${tool} `)) {
        const file = String(entry?.rel ?? '').split('/').pop()
        return `${name} · ${file}`
      }
      return prompt !== '' ? prompt : String(entry?.file ?? '')
    }

    const fileSrc = (rel) => `${API}/file?rel=${encodeURIComponent(rel)}`
    /** 参考图节点可能存的是公网链接：http(s) 直接当 src，别再套一层 /file。 */
    const mediaSrc = (rel) => (/^https?:\/\//iu.test(String(rel ?? '')) ? String(rel) : fileSrc(rel))

    /*
     * 视频预览：.hs-node video / .hs-gen-out video 在 CSS 里是 pointer-events:none，
     * 鼠标事件落不到 video 上，所以 hover 播放只能挂在外面那层容器上代劳。
     */
    const playPreview = (event) => {
      const video = event.currentTarget.querySelector('video')
      if (video !== null) void video.play().catch(() => {})
    }

    const pausePreview = (event) => {
      const video = event.currentTarget.querySelector('video')
      if (video !== null) video.pause()
    }

    /** preload=metadata 时浏览器不一定画出首帧，轻推一下时间轴，让它解码一帧当封面。 */
    const showFirstFrame = (event) => {
      const video = event.currentTarget
      if (video.currentTime === 0) video.currentTime = 0.05
    }

    /**
     * 工具 / 合成产出的规格行：「7680×4388 · 9.8s · 97 MB」。
     * 有哪项写哪项：老画布上存下来的 output 可能没有宽高，就别写「0×0」。
     */
    const outputInfoText = (output) => {
      const width = Number(output?.width) || 0
      const height = Number(output?.height) || 0
      const duration = Number(output?.duration) || 0
      const bytes = Number(output?.bytes) || 0
      const parts = []
      if (width > 0 && height > 0) parts.push(`${width}\u00d7${height}`)
      if (duration > 0) parts.push(`${duration.toFixed(1)}s`)
      if (bytes > 0) parts.push(`${Math.round(bytes / 1048576)} MB`)
      return parts.join(' \u00b7 ')
    }

    /*
     * 花费：单价来自中转的价目表（图片按张、视频按秒），乘的是**实际产出**——
     * 图片看真的落了几个文件，视频看实际时长，不是提交时填的期望值。
     */

    /** 价目表里某个模型的单价；没标价返回 undefined，界面上写「未标价」而不是 0。 */
    const priceOfModel = (pricing, model) => pricing?.models?.[model]

    /** 一次生成 / 一个成品花了多少。算不出来（没价目表 / 没标价 / 数量为 0）返回 null。 */
    const runCost = (pricing, run) => {
      if (run === null || run === undefined) return null
      const item = priceOfModel(pricing, run.model)
      if (item === undefined) return null
      const units = Number(run.units) || 0
      if (units <= 0) return null
      return { amount: item.price * units, unitPrice: item.price, perSecond: Boolean(item.perSecond), units, kind: run.kind === 'video' ? 'video' : 'image' }
    }

    /** 价目表里带货币符号的金额，全站只留这一处格式化。 */
    const moneyText = (pricing, value) => `${pricing?.currency || '$'}${Number(value || 0).toFixed(2)}`

    /**
     * 单价的量词：按秒计费写「/ 秒」；整条计费的视频写「/ 条」；图片写「/ 张」。
     * 海螺 minimax 就是「$0.80 一整条」，不能按秒乘。
     */
    const unitSuffix = (item) => {
      if (item?.perSecond === true) return T.perSecond
      return item?.tag === '视频' ? T.perVideo : T.perImage
    }

    /** 一次生成算几个计费单位：按秒 → 时长；整条视频 → 1；图片 → 张数。 */
    const billingUnits = (item, kind, seconds, count) => {
      if (kind !== 'video') return count
      if (item?.perSecond === true) return seconds
      return seconds > 0 ? 1 : 0
    }

    /** 单价怎么念：`$0.15/ 秒` / `$0.80/ 条` / `$0.02/ 张` / `未标价`。 */
    const unitPriceText = (pricing, item) => {
      if (item === undefined) return pricing?.ok === true ? T.priceUnset : '…'
      return `${moneyText(pricing, item.price)}${unitSuffix(item)}`
    }

    /** 模型下拉里也带单价：`gpt-image-2 · $0.02/ 张`；没标价就只写模型名。 */
    const modelOptionLabel = (pricing, model) => {
      const item = priceOfModel(pricing, model)
      if (item === undefined) return model
      return `${model} · ${moneyText(pricing, item.price)}${unitSuffix(item)}`
    }

    /** 累计花费：按「模型 + 类型」分桶加起来的总额，算不出来的桶直接跳过。 */
    const spentTotal = (pricing, buckets) => {
      let amount = 0
      let known = false
      for (const bucket of Array.isArray(buckets) ? buckets : []) {
        const cost = runCost(pricing, bucket)
        if (cost === null) continue
        amount += cost.amount
        known = true
      }
      return { amount, known }
    }

    /** 拆开算给人看：`$0.45/ 秒 × 4s = $1.80` / `$0.80/ 条 × 1 = $0.80`，挂在 tooltip 上。 */
    const costBreakdown = (pricing, cost) => {
      if (cost === null || cost === undefined) return ''
      const suffix = cost.perSecond ? T.perSecond : (cost.kind === 'video' ? T.perVideo : T.perImage)
      const times = cost.perSecond ? `${cost.units}s` : `${cost.units}`
      return `${moneyText(pricing, cost.unitPrice)}${suffix} × ${times} = ${moneyText(pricing, cost.amount)}`
    }

    async function api(pathname, options = {}) {
      const init = { method: options.method ?? 'GET', headers: {} }
      if (options.signal !== undefined) init.signal = options.signal
      if (options.body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(options.body)
      }
      const response = await fetch(`${API}${pathname}`, init)
      const text = await response.text()
      let payload
      try {
        payload = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Error(`非 JSON 响应：${text.slice(0, 120)}`)
      }
      if (!response.ok || payload.ok === false) throw new Error(payload.error ?? payload.message ?? `HTTP ${response.status}`)
      return payload
    }

    /* ------------------------------------------------------------------ 图标 */

    function StudioGlyph(props) {
      const size = props.size ?? 18
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 2.6, y: 4.2, width: 18.8, height: 15.6, rx: 4, stroke: 'currentColor', strokeWidth: 1.6 }),
        h('circle', { cx: 8.2, cy: 9.4, r: 1.9, fill: 'currentColor' }),
        h('path', { d: 'M4.6 17.6l4.7-5.1 3 3.1 2.3-2.5 4.8 4.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M18.4 2.6l.66 1.84 1.84.66-1.84.66-.66 1.84-.66-1.84-1.84-.66 1.84-.66.66-1.84Z', fill: 'currentColor', opacity: .85 }))
    }

    function NavIcon(props) {
      const paths = {
        create: h('path', { d: 'M4 20l4.4-1.1L20 7.3a2.1 2.1 0 0 0 0-3L19.7 4a2.1 2.1 0 0 0-3 0L5.1 15.6 4 20Z', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' }),
        gallery: h('g', { stroke: 'currentColor', strokeWidth: 1.6 },
          h('rect', { x: 3.4, y: 3.4, width: 7.2, height: 7.2, rx: 2 }),
          h('rect', { x: 13.4, y: 3.4, width: 7.2, height: 7.2, rx: 2 }),
          h('rect', { x: 3.4, y: 13.4, width: 7.2, height: 7.2, rx: 2 }),
          h('rect', { x: 13.4, y: 13.4, width: 7.2, height: 7.2, rx: 2 })),
        favorites: h('path', { d: 'M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.5 9.8l5.9-.9L12 3.6Z', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' }),
        characters: h('g', { stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' },
          h('circle', { cx: 12, cy: 8.4, r: 3.4 }),
          h('path', { d: 'M4.8 20c.9-3.4 3.6-5.2 7.2-5.2s6.3 1.8 7.2 5.2' })),
        settings: h('g', { stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' },
          h('circle', { cx: 12, cy: 12, r: 3.1 }),
          h('path', { d: 'M12 3.4v2.2M12 18.4v2.2M20.6 12h-2.2M5.6 12H3.4M17.9 6.1l-1.6 1.6M7.7 16.3l-1.6 1.6M17.9 17.9l-1.6-1.6M7.7 7.7L6.1 6.1' })),
        tools: h('g', { stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' },
          h('path', { d: 'M14.2 6.4a3.6 3.6 0 0 1 4.9 4.6l-8 8-4.6.9.9-4.6 6.8-8.9Z' }),
          h('path', { d: 'M9.6 14.4l2 2' })),
      canvas: h('g', { stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' },
          h('path', { d: 'M4 8V5.6A1.6 1.6 0 0 1 5.6 4H8M16 4h2.4A1.6 1.6 0 0 1 20 5.6V8M20 16v2.4a1.6 1.6 0 0 1-1.6 1.6H16M8 20H5.6A1.6 1.6 0 0 1 4 18.4V16' }),
          h('circle', { cx: 12, cy: 12, r: 1.7 })),
      }
      return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' }, paths[props.name] ?? null)
    }

    /* ------------------------------------------------------------------ 小组件 */

    function Field(props) {
      return h('label', { className: 'hs-field' },
        h('span', { className: 'hs-label' }, h('span', null, props.label), props.extra ?? null),
        props.children)
    }

    function Tile(props) {
      const entry = props.entry
      const isVideo = entry.kind === 'video'
      const kind = galleryKindOf(entry)
      // 分类标在磁贴上，不然平铺一屏根本看不出哪张是 4K、哪张是工具产出
      const badge = `${isVideo ? 'VIDEO' : 'IMAGE'}${kind === 'upscale' ? ' 4K' : ''}`
      const title = entryTitle(entry)
      return h('figure', {
        className: 'hs-tile',
        'data-kind': kind,
        // 视频磁贴：悬停就播，移开暂停，等于给了一张会动的封面
        ...(isVideo ? { onMouseEnter: playPreview, onMouseLeave: pausePreview } : {}),
      },
        isVideo
          ? h('video', { className: 'hs-tile-media', src: fileSrc(entry.rel), muted: true, loop: true, playsInline: true, preload: 'metadata', onLoadedMetadata: showFirstFrame, onClick: () => props.onOpen(entry) })
          : h('img', { className: 'hs-tile-media', src: fileSrc(entry.rel), alt: title, loading: 'lazy', onClick: () => props.onOpen(entry) }),
        h('span', { className: 'hs-tile-badge' }, badge),
        props.onFavorite === undefined
          ? null
          : h('button', {
            type: 'button',
            className: 'hs-star',
            'data-on': String(Boolean(props.favorited)),
            title: props.favorited ? T.unfavorite : T.favorite,
            onClick: (event) => { event.stopPropagation(); props.onFavorite(entry) },
          }, props.favorited ? '★' : '☆'),
        h('div', { className: 'hs-tile-acts' },
          h('button', { type: 'button', className: 'hs-mini', onClick: () => props.onOpen(entry) }, T.preview),
          props.onUseAsRef === undefined || isVideo
            ? null
            : h('button', { type: 'button', className: 'hs-mini', title: T.applyRef, onClick: () => props.onUseAsRef(entry) }, T.refs),
          props.onUpscale === undefined || isVideo
            ? null
            : h('button', { type: 'button', className: 'hs-mini', title: T.upscaleThis, onClick: () => props.onUpscale(entry) }, '4K'),
          h('a', { className: 'hs-mini', style: { display: 'grid', placeItems: 'center', textDecoration: 'none' }, href: fileSrc(entry.rel), download: entry.file }, T.download),
          props.onDelete === undefined
            ? null
            : h('button', { type: 'button', className: 'hs-mini', onClick: () => props.onDelete(entry) }, '×'),
          props.onArchive === undefined
            ? null
            : h('button', { type: 'button', className: 'hs-mini', title: T.archivePrompt, onClick: () => props.onArchive(entry) }, T.archive)),
        h('figcaption', { className: 'hs-tile-meta' },
          h('span', { className: 'hs-ellip', title }, title),
          h('span', null, formatBytes(entry.bytes))),
        h('div', { className: 'hs-tile-meta' },
          h('span', { className: 'hs-ellip', title: props.projectLabel || entry.model }, props.projectLabel || entry.model),
          h('span', null, formatClock(entry.createdAt))),
        // 归档后标出子目录，不然看不出这张图被分到哪了
        typeof entry.folder === 'string' && entry.folder !== ''
          ? h('div', { className: 'hs-tile-meta' }, h('span', { className: 'hs-ellip' }, `▸ ${entry.folder}`))
          : null)
    }

    function JobCard(props) {
      const job = props.job
      const running = job.status === 'running' || job.status === 'queued'
      const statusText = job.status === 'failed' ? T.failed
        : job.status === 'cancelled' ? T.cancelled
          : job.status === 'succeeded' ? T.done
            : job.phase || T.queued
      return h('div', { className: 'hs-job' },
        h('div', { className: 'hs-job-head' },
          // 工具任务（4K / 插帧 / 合成）现在也进任务表：标题写「插帧 · 视频」而不是 tool:interp
          h('span', { className: 'hs-job-title' }, typeof job.tool === 'string' && job.tool !== ''
            ? `${toolLabel(job.tool)} · ${job.kind === 'video' ? T.video : T.image}`
            : `${job.model} · ${job.kind === 'video' ? T.video : (job.tool === 'upscale' ? T.upscale : T.image)}`),
          h('span', { className: 'hs-job-state' }, `${statusText} · ${formatElapsed(job.elapsedMs)}`),
          running
            ? h('button', { type: 'button', className: 'hs-pill', onClick: () => props.onCancel(job) }, T.cancel)
            : (props.onDismiss ? h('button', { type: 'button', className: 'hs-pill', onClick: () => props.onDismiss(job) }, T.dismiss) : null)),
        running ? h('div', { className: 'hs-bar' }, h('i')) : null,
        h('div', { className: 'hs-job-prompt' }, job.prompt),
        job.error ? h('div', { className: 'hs-job-error' }, job.error) : null)
    }

    /* ------------------------------------------------------------------ 无限画布 */
    /*
     * 视口数学参考 xiaoiver/infinite-canvas-tutorial（MIT）：
     *   screen = world * zoom + offset
     *   world  = (screen - offset) / zoom
     * 以鼠标为锚点缩放时，按 k = nextZoom / zoom 反解 offset，
     * 保证鼠标下的那个世界坐标点在缩放前后纹丝不动。
     *
     * 节点数据按 obsidianmd/jsoncanvas（MIT）的 .canvas 结构落盘：
     *   { nodes: [{ id, type:'file', file, x, y, width, height }], edges: [] }
     * 生成结果的信息额外挂在 node.hfsy 上，导出文件仍是合法的 .canvas。
     */

    const CANVAS_KEY = 'dsh-hfsy-studio:canvases:v2'
    const LEGACY_CANVAS_KEY = 'dsh-hfsy-studio:canvas:v1'
    const NODE_BASE = 320
    const NODE_TYPES = new Set(['file', 'text', 'generator', 'prompt', 'upload', 'tool', 'character', 'ref'])
    /** 上传节点：认 type，也认 hfsy.kind（老版本存过的可能被降级成 file，靠它认回来）。 */
    const isUploadNode = (node) => node?.type === 'upload' || node?.hfsy?.kind === 'upload'
    const isToolNode = (node) => node?.type === 'tool' || node?.hfsy?.kind === 'tool'
    /**
     * 角色节点：把「角色」页里的角色卡搬到画布上当数据源。
     * 一个角色节点可以连到多个生图 / 视频节点：参考图自动带上，外貌描述写进提示词。
     */
    const isCharacterNode = (node) => node?.type === 'character' || node?.hfsy?.kind === 'character'
    /**
     * 参考图节点：手上拿着 1~N 张图（本地 rel 或公网链接），连给谁就把这几张当参考图。
     * 和角色节点的区别：不绑角色卡、不写外貌描述，就是一份可复用的图片清单。
     */
    const isRefNode = (node) => node?.type === 'ref' || node?.hfsy?.kind === 'ref'
    /** 参考图节点里的图：老数据可能叫 refs，两种都认。 */
    const refImagesOf = (node) => {
      const list = Array.isArray(node?.hfsy?.images)
        ? node.hfsy.images
        : (Array.isArray(node?.hfsy?.refs) ? node.hfsy.refs : [])
      const out = []
      for (const item of list) {
        if (typeof item !== 'string') continue
        const rel = item.trim()
        if (rel !== '' && !out.includes(rel)) out.push(rel)
      }
      return out
    }
    /**
     * 工具节点目录：id 要和宿主的 TOOL_IDS 对齐。
     * modes 决定模式下拉；prompt 表示这个工具要写提示词；param 是唯一的数值参数。
     * accepts 是它认哪几种上游素材，emits 是它产出的类型（'same' = 和输入同类型）。
     * 这两项是「类型跟着数据走」的唯一依据：连线、卡片上的输入/输出、下游接什么全看它，
     * 不要在别处硬编码「4K 只出图」——视频进来它就该出视频。
     */
    const TOOL_SPECS = [
      { id: 'upscale4k', modes: ['py'], prompt: false, param: 'longSide', choices: [2160, 3840, 7680], hint: 'toolHintUpscale4k', accepts: ['image', 'video'], emits: 'same' },
      { id: 'interp', modes: ['py'], prompt: false, param: 'fps', choices: [30, 60, 120], hint: 'toolHintInterp', accepts: ['video'], emits: 'video' },
      // 合成：唯一的多入工具 —— 上游视频按连线顺序排，选项在卡片上单独渲染
      { id: 'compose', modes: ['py'], prompt: false, param: '', choices: [], hint: 'toolHintCompose', accepts: ['video'], emits: 'video', multi: 20 },
      { id: 'matte', modes: ['py', 'ai'], prompt: true, param: '', choices: [], hint: 'toolHintMatte', accepts: ['image', 'video'], emits: 'same' },
      { id: 'alpha', modes: ['py', 'ai'], prompt: true, param: '', choices: [], hint: 'toolHintAlpha', accepts: ['image', 'video'], emits: 'same' },
      { id: 'split', modes: ['py', 'ai'], prompt: false, param: 'minArea', choices: [200, 400, 1200], hint: 'toolHintSplit', accepts: ['image'], emits: 'image' },
      { id: 'spine', modes: ['ai'], prompt: true, param: '', choices: [], hint: 'toolHintSpine', accepts: ['image'], emits: 'image' },
    ]
    const toolSpec = (id) => TOOL_SPECS.find((item) => item.id === id)
    /** 素材类型的短标签：工具节点的「输入 / 输出」用得上。 */
    const kindLabel = (kind) => (kind === 'video' ? T.video : kind === 'image' ? T.image : T.toolAny)
    const toolLabel = (id) => T[toolSpec(id) === undefined ? '' : ({
      upscale4k: 'toolUpscale4k',
      interp: 'toolInterp',
      compose: 'toolCompose',
      matte: 'toolMatte',
      alpha: 'toolAlpha',
      split: 'toolSplit',
      spine: 'toolSpine',
    })[id]] ?? id
    const defaultToolParams = (id) => {
      if (id === 'upscale4k') return { longSide: 3840 }
      if (id === 'interp') return { fps: 60 }
      if (id === 'split') return { minArea: 400 }
      // 合成参数：衔接方式 / 交叠时长 / 输出画幅（'' = 硬切，走 concat，最快）
      if (id === 'compose') return { transition: 'fade', cross: 0.5, resolution: 'first' }
      return {}
    }
    /** 合成节点支持的衔接方式和画幅：id 要和宿主 MERGE_TRANSITIONS / MERGE_RESOLUTIONS 对齐。 */
    const COMPOSE_TRANSITIONS = [
      { id: '', label: 'composeCut' },
      { id: 'fade', label: 'composeFade' },
      { id: 'dissolve', label: 'composeDissolve' },
      { id: 'slideleft', label: 'composeSlide' },
      { id: 'circleopen', label: 'composeCircle' },
      { id: 'wipeleft', label: 'composeWipe' },
    ]
    const COMPOSE_CROSSES = [0.3, 0.5, 1]
    const COMPOSE_RESOLUTIONS = [
      { id: 'first', label: 'composeResFirst' },
      { id: '720p', label: 'composeRes720' },
      { id: '1080p', label: 'composeRes1080' },
    ]
    /** 角色动画：本质是「首帧参考 + 固定镜头」的视频生成，直接复用视频节点。 */
    const CHAR_ANIM_PROMPT = '保持角色的外观、比例、服装和配色完全不变，让角色完成一段可循环的动作（待机呼吸 → 抬手 → 放下），镜头固定不动，背景保持干净单一颜色，动作连贯、不要跳帧。'
    const GENERATOR_HEIGHT = 316
    /** 生成器节点出结果后，顶部多出来的预览带高度 */
    const OUTPUT_BAND = 196
    /**
     * 生成器节点「装得下内容」的最小高度：出过图就得多留一条预览带。
     * 只按这个值往上补，不往下压——用户自己拉大的节点不会被缩回去。
     */
    const nodeFloorHeight = (type, meta) => {
      if (type !== 'generator') return 0
      const hasOutput = meta?.output !== undefined && meta?.output !== null
      return hasOutput ? GENERATOR_HEIGHT + OUTPUT_BAND : GENERATOR_HEIGHT
    }
    const NODE_SIZES = {
      text: { width: 260, height: 140 },
      generator: { width: 340, height: GENERATOR_HEIGHT },
      prompt: { width: 320, height: 360 },
      upload: { width: 300, height: 190 },
      tool: { width: 320, height: 320 },
      character: { width: 300, height: 240 },
      ref: { width: 300, height: 260 },
    }
    const ZOOM_MIN = 0.08
    const ZOOM_MAX = 4
    const GRID_STEP = 24

    const emptyCanvas = () => ({ nodes: [], edges: [] })

    const newCanvasId = () => `cv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

    /** 把任意来源（localStorage / .canvas 文件）的 {nodes, edges} 归一成内部结构。 */
    const normalizeDoc = (parsed) => {
      if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.nodes)) return null
      const nodes = parsed.nodes
        .filter((node) => node !== null && typeof node === 'object' && typeof node.id === 'string')
        .map((node) => {
          // 导出时生成器/提示词节点降级成 text，靠 hfsyType 还原
          // 上传节点被老版本存成 file 的，这里认回 upload，免得渲染成一张破图
          const type = node.hfsy?.kind === 'upload'
            ? 'upload'
            : node.hfsy?.kind === 'tool'
              ? 'tool'
              : node.hfsy?.kind === 'character'
                ? 'character'
                : node.hfsy?.kind === 'ref'
                  ? 'ref'
                  : (NODE_TYPES.has(node.hfsyType) ? node.hfsyType : (NODE_TYPES.has(node.type) ? node.type : 'file'))
          const height = Math.max(80, Number(node.height) || NODE_BASE)
          return {
            id: node.id,
            type,
            file: typeof node.file === 'string' ? node.file : '',
            text: typeof node.text === 'string' ? node.text : '',
            x: Number(node.x) || 0,
            y: Number(node.y) || 0,
            width: Math.max(80, Number(node.width) || NODE_BASE),
            // 出过图的生成器节点必须留出预览带：老画布存下来的高度只有 316，图会把提示词挤穿
            height: Math.max(height, nodeFloorHeight(type, node.hfsy)),
            hfsy: node.hfsy !== null && typeof node.hfsy === 'object' ? node.hfsy : {},
          }
        })
      const ids = new Set(nodes.map((node) => node.id))
      const edges = (Array.isArray(parsed.edges) ? parsed.edges : [])
        .filter((edge) => edge !== null && typeof edge === 'object')
        .map((edge) => ({
          // JSON Canvas 规范用 fromNode / toNode，自己导出的用 from / to，两种都认
          from: typeof edge.from === 'string' ? edge.from : (typeof edge.fromNode === 'string' ? edge.fromNode : ''),
          to: typeof edge.to === 'string' ? edge.to : (typeof edge.toNode === 'string' ? edge.toNode : ''),
          id: typeof edge.id === 'string' ? edge.id : '',
        }))
        .filter((edge) => edge.from !== '' && edge.to !== '' && edge.from !== edge.to && ids.has(edge.from) && ids.has(edge.to))
        .map((edge) => ({ id: edge.id !== '' ? edge.id : `edge-${edge.from}-${edge.to}`, from: edge.from, to: edge.to }))
      return { nodes, edges }
    }

    const makeCanvas = (name, doc) => ({
      id: newCanvasId(),
      name,
      updatedAt: Date.now(),
      nodes: doc?.nodes ?? [],
      edges: doc?.edges ?? [],
    })

    /** 画布库：{ activeId, items: [{ id, name, updatedAt, nodes, edges }] } */
    const readCanvases = () => {
      try {
        const raw = window.localStorage.getItem(CANVAS_KEY)
        if (raw !== null) {
          const parsed = JSON.parse(raw)
          const items = (Array.isArray(parsed?.items) ? parsed.items : [])
            .map((item) => {
              const doc = normalizeDoc(item)
              if (doc === null) return null
              return {
                id: typeof item.id === 'string' && item.id !== '' ? item.id : newCanvasId(),
                name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : '画布',
                updatedAt: Number(item.updatedAt) || 0,
                ...doc,
              }
            })
            .filter((item) => item !== null)
          if (items.length > 0) {
            const activeId = items.some((item) => item.id === parsed?.activeId) ? parsed.activeId : items[0].id
            return { activeId, items }
          }
        }
        // 老版本只有一个画布，搬进来当第一个
        const legacy = window.localStorage.getItem(LEGACY_CANVAS_KEY)
        if (legacy !== null) {
          const doc = normalizeDoc(JSON.parse(legacy))
          if (doc !== null && (doc.nodes.length > 0 || doc.edges.length > 0)) {
            const item = makeCanvas('画布 1', doc)
            return { activeId: item.id, items: [item] }
          }
        }
      } catch {
        /* 坏数据就当没有，下面兜个空画布 */
      }
      const item = makeCanvas('画布 1', emptyCanvas())
      return { activeId: item.id, items: [item] }
    }

    const writeCanvases = (store) => {
      try {
        window.localStorage.setItem(CANVAS_KEY, JSON.stringify(store))
      } catch {
        /* localStorage 写满也不该打断创作，忽略 */
      }
    }

    /** 按真实像素比算一个不裁切不拉伸的节点盒子。 */
    const fitNodeSize = (entry) => {
      const width = Number(entry?.width)
      const height = Number(entry?.height)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return { width: NODE_BASE, height: Math.round(NODE_BASE * 0.75) }
      }
      const ratio = width / height
      return ratio >= 1
        ? { width: NODE_BASE, height: Math.max(120, Math.round(NODE_BASE / ratio)) }
        : { width: Math.max(120, Math.round(NODE_BASE * ratio)), height: NODE_BASE }
    }

    /** 导出成合法的 JSON Canvas：生成器 / 提示词节点降级成 text，靠 hfsyType 还原。 */
    const toJsonCanvas = (doc) => ({
      nodes: doc.nodes.map((node) => {
        const base = {
          id: node.id,
          x: Math.round(node.x),
          y: Math.round(node.y),
          width: Math.round(node.width),
          height: Math.round(node.height),
        }
        if (node.type === 'text') return { ...base, type: 'text', text: node.text ?? '' }
        if (node.type === 'file') return { ...base, type: 'file', file: node.file }
        // 参考图节点没有 media 字段：把图清单写进 text，Obsidian 里至少能看到用了哪几张
        if (node.type === 'ref') return { ...base, type: 'text', text: refImagesOf(node).join('\n'), hfsyType: 'ref', hfsy: node.hfsy ?? {} }
        const text = node.type === 'generator'
          ? String(node.hfsy?.prompt ?? '')
          : node.type === 'character'
            // 角色节点降级成文本时留个能认回来的名字，别导出成一堆空字符串
            ? [String(node.hfsy?.name ?? ''), String(node.hfsy?.description ?? '')].filter((item) => item !== '').join(' · ')
            : String(node.hfsy?.output ?? node.hfsy?.input ?? '')
        return { ...base, type: 'text', text, hfsyType: node.type, hfsy: node.hfsy ?? {} }
      }),
      edges: (doc.edges ?? []).map((edge) => ({ id: edge.id, fromNode: edge.from, toNode: edge.to })),
    })

    const safeFileName = (name) => {
      const cleaned = String(name ?? '').replace(/[\\/:*?"<>|]/gu, '_').trim().slice(0, 60)
      return cleaned === '' ? 'canvas' : cleaned
    }

    const exportCanvasFile = (name, doc) => {
      try {
        const payload = JSON.stringify(toJsonCanvas(doc), null, 2)
        const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `${safeFileName(name)}.canvas`
        anchor.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      } catch {
        /* 下载失败不致命 */
      }
    }

    function CanvasBoard(props) {
      const { doc, setDoc, history, placeIds, onPlaced } = props
      const [cam, setCam] = useState({ x: 90, y: 90, z: 1 })
      const [selected, setSelected] = useState('')
      // Shift + 点击多选：合并分镜要一次框住好几条视频
      const [extraSelected, setExtraSelected] = useState([])
      const [merging, setMerging] = useState(false)
      const [panning, setPanning] = useState(false)
      const [editing, setEditing] = useState('')
      const [menu, setMenu] = useState(null)
      // 二级菜单：{ index, left, top }，位置是相对画布量的
      const [subMenu, setSubMenu] = useState(null)
      const [linking, setLinking] = useState(null)
      // 参考图节点：画廊挑选面板（存节点 id）/ 链接输入框
      const [refPick, setRefPick] = useState('')
      const [refUrl, setRefUrl] = useState({ nodeId: '', value: '' })
      /*
       * 工具节点跑的时候没有轮询（不像生成任务有 /state），想让「处理中 · 1:23」
       * 自己走起来就得有个每秒钟的重渲染：只用这个版本号当「现在」。
       */
      const [clockTick, setClockTick] = useState(0)
      const hostRef = useRef(null)
      const camRef = useRef(cam)
      camRef.current = cam
      const docRef = useRef(doc)
      docRef.current = doc
      // 工具节点正在跑的请求：取消时直接 abort（宿主那边可能还在跑，但这边不再等）
      const toolAborts = useRef({})
      /*
       * 参考图节点的本地图入口：一个隐藏的 file input，以及「这次选的文件要加到哪个节点」。
       * 放在已有的 ref 后面，别抢 hostRef 的位置（也免得测试里按「第一个 current 为 null 的 ref」找不到宿主）。
       */
      const importTarget = useRef('')
      const fileInputRef = useRef(null)
      // 当前选中的节点：Ctrl/Cmd+V 粘贴时要判断焦点在哪个参考图节点上
      const selectedRef = useRef('')
      selectedRef.current = selected

      /* 有工具节点在跑才开计时器，一秒钟推一次；跑完自己就停 */
      const anyToolRunning = doc.nodes.some((item) => item.type === 'tool' && item.hfsy?.status === 'running')
      useEffect(() => {
        if (!anyToolRunning) return undefined
        const timer = setInterval(() => setClockTick((value) => value + 1), 1000)
        return () => clearInterval(timer)
      }, [anyToolRunning])
      // 处理中的节点用它算「已经跑了多久」；clockTick 每变一次就跟着往前走
      const nowMs = useMemo(() => Date.now(), [clockTick, anyToolRunning])

      /*
       * 工具 / 合成节点现在跑在宿主的后台任务里（提交时只拿到 jobId），
       * 「处理中」由这里对账：任务表里还在跑就继续等，出结果就认领，失败就照抄原因。
       * 所以切标签、切画布、刷新之后回来，照样能把这个节点接上。
       */
      useEffect(() => {
        /*
         * /state 还没回来时不能判「任务丢了」：刚刷新 / 刚切回来那一帧
         * props.jobs 还是空数组，一判就等于把正在跑的 3 分钟任务当场判死。
         */
        if (props.stateLoaded === false) return
        const waiting = doc.nodes.filter((node) => (node.type === 'tool' || node.type === 'compose')
          && (String(node.hfsy?.toolJobId ?? '') !== '' || String(node.hfsy?.toolRunId ?? '') !== ''))
        if (waiting.length === 0) return
        const jobs = Array.isArray(props.jobs) ? props.jobs : []
        const history = Array.isArray(props.history) ? props.history : []
        const claim = (entry) => ({
          status: 'done',
          error: '',
          submitting: false,
          toolJobId: '',
          toolRunId: '',
          jobMissingAt: 0,
          elapsedMs: Number(entry.durationMs) || 0,
          output: {
            rel: String(entry.rel ?? ''),
            kind: entry.kind === 'video' ? 'video' : 'image',
            parts: Array.isArray(entry.parts) ? entry.parts : [],
            width: Number(entry.width) || 0,
            height: Number(entry.height) || 0,
            duration: Number(entry.duration) || 0,
            bytes: Number(entry.bytes) || 0,
            transition: String(entry.transition ?? ''),
          },
          lastRun: Date.now(),
        })
        const patches = new Map()
        for (const node of waiting) {
          const runId = String(node.hfsy.toolRunId ?? '')
          /*
           * 认任务有两条路：手上有 jobId 就直接查；只有 runId（响应丢了、或者面板被卸载
           * 导致那次 patch 没落盘）就按 runId 在任务表里反查 —— 宿主建任务时就记了它。
           */
          let job = String(node.hfsy.toolJobId ?? '') === ''
            ? undefined
            : jobs.find((item) => item.id === String(node.hfsy.toolJobId))
          if (job === undefined && runId !== '') job = jobs.find((item) => String(item.runId ?? '') === runId)
          const jobId = job === undefined ? String(node.hfsy.toolJobId ?? '') : String(job.id)
          const findByEntry = (item) => (jobId !== '' && String(item?.jobId ?? '') === jobId)
            || (runId !== '' && String(item?.runId ?? '') === runId)
          if (job === undefined) {
            // 任务表里没有：多半是跑完被清掉了（只留最近几十条），去历史里按 jobId / runId 找
            const entry = history.find(findByEntry)
            if (entry !== undefined) {
              patches.set(node.id, claim(entry))
              continue
            }
            /*
             * 都没有：可能是刚提交、任务表还没轮到它，也可能只是这一次 /state 还没带上。
             * 所以先在节点上记「从什么时候开始找不到」，持续一段时间（跨过好几次轮询）
             * 才判中断——单帧的空快照不该把还在跑的任务判死。
             */
            const missingAt = Number(node.hfsy.jobMissingAt) || 0
            if (missingAt === 0) {
              patches.set(node.id, { jobMissingAt: Date.now() })
              continue
            }
            if (Date.now() - missingAt > JOB_MISSING_MS) {
              patches.set(node.id, {
                status: 'failed',
                submitting: false,
                toolJobId: '',
                toolRunId: '',
                jobMissingAt: 0,
                elapsedMs: 0,
                error: T.toolInterrupted,
              })
            }
            continue
          }
          if (job.status === 'succeeded') {
            const entry = Array.isArray(job.results) ? job.results[0] : undefined
            const fallback = entry === undefined ? history.find(findByEntry) : entry
            if (fallback !== undefined) patches.set(node.id, claim(fallback))
            continue
          }
          // 任务还在跑：顺手把 jobId 补到节点上（响应丢了的那种就是靠这一步补回来的）
          if (jobId !== '' && jobId !== String(node.hfsy.toolJobId ?? '')) {
            patches.set(node.id, { toolJobId: jobId, submitting: false, jobMissingAt: 0 })
          }
          if (job.status === 'failed') {
            patches.set(node.id, {
              status: 'failed',
              submitting: false,
              toolJobId: '',
              toolRunId: '',
              jobMissingAt: 0,
              elapsedMs: Number(job.elapsedMs) || 0,
              error: String(job.error ?? '') === '' ? T.toolFailed : String(job.error),
            })
            continue
          }
          if (job.status === 'cancelled') {
            patches.set(node.id, {
              status: 'idle',
              submitting: false,
              toolJobId: '',
              toolRunId: '',
              jobMissingAt: 0,
              canceled: true,
              elapsedMs: 0,
            })
          }
        }
        if (patches.size === 0) return
        setDoc((current) => ({
          nodes: current.nodes.map((node) => (patches.has(node.id)
            ? { ...node, hfsy: { ...node.hfsy, ...patches.get(node.id) } }
            : node)),
          edges: current.edges,
        }))
        // 认领完都算跑完了：请外面刷一次 /state，让画廊立刻看到这条新产出
        if (typeof props.onRefresh === 'function') props.onRefresh()
      }, [doc, props.jobs, props.history, props.stateLoaded, setDoc])

      /*
       * 工具节点的「处理中」如果没有后台任务号、也没有在飞请求，就说明它不属于这一页：
       * 刷新 / 关标签 / 宿主重启之后就再没人把它改回来了 —— 节点会一直显示「处理中…」，
       * 取消也没反应，看起来像跑了两个小时（实际进程早没了）。这种一律判成「被中断」。
       */
      useEffect(() => {
        const isZombie = (node) => {
          if (node.type !== 'tool' && node.type !== 'compose') return false
          const meta = node.hfsy ?? {}
          if (meta.status !== 'running') return false
          // 这一页里还在飞的请求：正常跑着，不能动它
          if (toolAborts.current[node.id] !== undefined) return false
          // 有任务号 / 运行号：交给上面的对账逻辑，跑多久都算正常
          if (typeof meta.toolJobId === 'string' && meta.toolJobId !== '') return false
          if (typeof meta.toolRunId === 'string' && meta.toolRunId !== '') return false
          if (meta.submitting === true) {
            // 老版本留下的节点（没有运行号、还在「提交中」）：过宽限期就说明那次提交没了
            const startedAt = Number(meta.startedAt) || 0
            return startedAt > 0 && Date.now() - startedAt > JOB_STALE_MS
          }
          return true
        }
        const zombies = doc.nodes.filter(isZombie).map((node) => node.id)
        if (zombies.length === 0) return
        setDoc((current) => ({
          nodes: current.nodes.map((node) => (zombies.includes(node.id)
            ? { ...node, hfsy: { ...node.hfsy, status: 'failed', startedAt: undefined, elapsedMs: 0, error: T.toolInterrupted } }
            : node)),
          edges: current.edges,
        }))
      }, [doc, props.jobs, setDoc])

      const favoriteIds = props.favoriteIds

      /* React 17+ 把 onWheel 注册成 passive，preventDefault 会被忽略，只能用原生监听 */
      useEffect(() => {
        const host = hostRef.current
        if (host === null) return undefined
        const onWheel = (event) => {
          /*
           * 鼠标在节点内部（长提示词、工具面板、正文这些自己带滚动条的）时，
           * 滚轮先滚节点里的内容；滚到边界了才回到画布缩放。
           * 在节点外、或者节点里没什么可滚的，仍然是缩放。
           */
          const deltaX = Number(event.deltaX) || 0
          const deltaY = Number(event.deltaY) || 0
          if (wheelScrollsInside(event.target, host, deltaX, deltaY)) return
          event.preventDefault()
          const rect = host.getBoundingClientRect()
          const px = event.clientX - rect.left
          const py = event.clientY - rect.top
          const current = camRef.current
          const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, current.z * Math.exp(-event.deltaY * 0.0015)))
          if (next === current.z) return
          const k = next / current.z
          setCam({ x: px - (px - current.x) * k, y: py - (py - current.y) * k, z: next })
        }
        host.addEventListener('wheel', onWheel, { passive: false })
        return () => { host.removeEventListener('wheel', onWheel) }
      }, [])

      /* 删除 / 复制选中节点 */
      useEffect(() => {
        if (selected === '' && extraSelected.length === 0) return undefined
        const onKey = (event) => {
          const tag = document.activeElement === null ? '' : String(document.activeElement.tagName)
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
          if ((event.ctrlKey || event.metaKey) && (event.key === 'd' || event.key === 'D')) {
            event.preventDefault()
            duplicateSelected()
            return
          }
          if (event.key !== 'Delete' && event.key !== 'Backspace') return
          event.preventDefault()
          const doomed = new Set([selected, ...extraSelected].filter((id) => id !== ''))
          setDoc((current) => ({
            nodes: current.nodes.filter((node) => !doomed.has(node.id)),
            edges: current.edges.filter((edge) => !doomed.has(edge.from) && !doomed.has(edge.to)),
          }))
          setSelected('')
          setExtraSelected([])
        }
        window.addEventListener('keydown', onKey)
        return () => { window.removeEventListener('keydown', onKey) }
      }, [selected, extraSelected, setDoc])

      /* 新结果 / 手动导入：在视口中心附近找空位摆下 */
      useEffect(() => {
        if (placeIds.length === 0) return
        const entries = placeIds
          .map((id) => history.find((entry) => entry.id === id))
          .filter((entry) => entry !== undefined)
        onPlaced()
        if (entries.length === 0) return
        setDoc((current) => {
          const host = hostRef.current
          const rect = host === null ? { width: 1200, height: 800 } : host.getBoundingClientRect()
          const camera = camRef.current
          const nodes = [...current.nodes]
          const overlaps = (x, y, w, h) => nodes.some((node) => (
            Math.abs((node.x + node.width / 2) - (x + w / 2)) < (node.width + w) / 2 + 16
            && Math.abs((node.y + node.height / 2) - (y + h / 2)) < (node.height + h) / 2 + 16
          ))
          const centerX = (rect.width / 2 - camera.x) / camera.z
          const centerY = (rect.height / 2 - camera.y) / camera.z
          entries.forEach((entry, index) => {
            const size = fitNodeSize(entry)
            let x = centerX - size.width / 2 + index * (size.width + 28)
            let y = centerY - size.height / 2
            let guard = 0
            while (overlaps(x, y, size.width, size.height) && guard < 60) {
              x += size.width + 28
              guard += 1
            }
            nodes.push({
              id: `node-${entry.id}`,
              type: 'file',
              file: entry.rel,
              x: Math.round(x),
              y: Math.round(y),
              width: size.width,
              height: size.height,
              hfsy: {
                historyId: entry.id,
                kind: entry.kind,
                rel: entry.rel,
                prompt: entry.prompt ?? '',
                model: entry.model ?? '',
                duration: Number(entry.duration) || 0,
                createdAt: entry.createdAt ?? 0,
              },
            })
          })
          return { nodes, edges: current.edges }
        })
      }, [placeIds, history, setDoc, onPlaced])

      /* 生成器节点跑出来的结果：第一张直接回填到节点上，多出来的再摆到右侧 */
      useEffect(() => {
        const plan = []
        for (const node of doc.nodes) {
          if (node.type !== 'generator') continue
          const meta = node.hfsy ?? {}
          // 并行时一个节点挂着一串任务号：每个任务各自认领自己的产出
          const jobIds = generatorJobIds(meta)
          if (jobIds.length === 0) continue
          const claimed = new Set([meta.output?.historyId, ...(meta.extras ?? []).map((item) => item.historyId)].filter((id) => typeof id === 'string'))
          const ofJobId = (entry, jobId) => entry.id === jobId || entry.id.startsWith(`${jobId}-`)
          const runs = []
          for (const jobId of jobIds) {
            const fresh = history
              // 图片是 `${jobId}-1`、`${jobId}-2`…；视频一个任务只出一个文件，历史里的 id 就是 jobId 本身
              .filter((entry) => ofJobId(entry, jobId) && !claimed.has(entry.id))
              .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
            /*
             * 老节点（记账之前跑过的）已经有产出、但还没有 spent：拿还留在历史里的同一任务结果补一次账，
             * 这样升级后老画布上的节点也能立刻看到「本次消耗」，不用重新生成。
             */
            const legacy = meta.spent === undefined || meta.spent === null
              ? [...claimed].map((id) => history.find((entry) => entry.id === id)).filter((entry) => entry !== undefined && ofJobId(entry, jobId))
              : []
            if (fresh.length > 0 || legacy.length > 0) runs.push({ jobId, fresh, legacy })
          }
          if (runs.length === 0) continue
          /*
           * 节点上永远绑「最近一次点击生成」的结果：再点一次生成，新任务的第一张会顶掉旧产出，
           * 旧的那张还留在历史里，不会丢。多出来的（一次出多张 / 并行几个模型）照旧摆到右边。
           */
          plan.push({ node, runs, jobIds })
        }
        if (plan.length === 0) return
        setDoc((current) => {
          let nodes = [...current.nodes]
          for (const { node, runs, jobIds } of plan) {
            const flat = runs.flatMap((run) => run.fresh)
            const legacyFlat = runs.flatMap((run) => run.legacy)
            const [first, ...rest] = flat
            const legacyFirst = legacyFlat[0]
            if (first !== undefined) {
              nodes = nodes.map((item) => (item.id === node.id
                ? {
                  ...item,
                  // 新产出要顶掉旧图：高度只往上补到「放得下预览带」，已经拉大的节点不动
                  height: Math.max(Number(item.height) || 0, nodeFloorHeight(item.type, { output: first })),
                  hfsy: {
                    ...item.hfsy,
                    output: {
                      rel: first.rel,
                      kind: first.kind,
                      historyId: first.id,
                      prompt: first.prompt ?? '',
                      model: first.model ?? '',
                      width: first.width ?? 0,
                      height: first.height ?? 0,
                    },
                  },
                }
                : item))
            }
            const extras = first === undefined ? flat : rest
            const extraRecords = []
            for (const entry of extras) {
              const id = `node-${entry.id}`
              extraRecords.push({ rel: entry.rel, kind: entry.kind, historyId: entry.id })
              if (nodes.some((item) => item.id === id)) continue
              const size = fitNodeSize(entry)
              let x = node.x + node.width + 48
              let y = node.y + 24
              let guard = 0
              while (nodes.some((item) => Math.abs(item.x - x) < 16 && Math.abs(item.y - y) < 16) && guard < 40) {
                y += size.height + 24
                guard += 1
              }
              nodes.push({
                id,
                type: 'file',
                file: entry.rel,
                x: Math.round(x),
                y: Math.round(y),
                width: size.width,
                height: size.height,
                hfsy: {
                  historyId: entry.id,
                  kind: entry.kind,
                  rel: entry.rel,
                  prompt: entry.prompt ?? '',
                  model: entry.model ?? '',
                  duration: Number(entry.duration) || 0,
                  createdAt: entry.createdAt ?? 0,
                  sourceNodeId: node.id,
                },
              })
            }
            /*
             * 记账：`spent` 是累计，按「模型 + 类型」合并（换模型 / 换队列也能各自算价）；
             * 并行时每个任务按自己的模型记一笔。
             * `lastRuns` 只留最近这一次点击的任务，同一个任务分几批回来就接着累加，不另起一条。
             * 图片按实际落盘的张数算；视频看这个模型怎么计费——按秒就按时长，
             * 整条计费（海螺 minimax）就记 1 条，不然会按秒多算钱。
             */
            const runsCosted = runs.map((run) => {
              const sample = run.fresh[0] ?? run.legacy[0]
              const runKind = sample.kind === 'video' ? 'video' : 'image'
              const runModel = String(sample.model ?? '')
              const priceItem = priceOfModel(props.pricing, runModel)
              const job = (props.jobs ?? []).find((item) => item.id === run.jobId)
              // 视频按秒计费，历史条目里记着请求时长；条目缺字段时退回任务上的时长
              const seconds = Number(sample.duration ?? job?.duration) || 0
              const freshUnits = run.fresh.length === 0 ? 0 : billingUnits(priceItem, runKind, seconds, run.fresh.length)
              const legacyUnits = run.legacy.length === 0 ? 0 : billingUnits(priceItem, runKind, Number(run.legacy[0]?.duration) || 0, run.legacy.length)
              return { jobId: run.jobId, model: runModel, kind: runKind, units: freshUnits + legacyUnits }
            }).filter((run) => run.units > 0)
            nodes = nodes.map((item) => {
              if (item.id !== node.id) return item
              const current = item.hfsy ?? {}
              const spent = (Array.isArray(current.spent) ? current.spent : []).map((bucket) => ({ ...bucket }))
              for (const run of runsCosted) {
                const bucket = spent.find((entry) => entry.model === run.model && entry.kind === run.kind)
                if (bucket === undefined) spent.push({ model: run.model, kind: run.kind, units: run.units })
                else bucket.units = (Number(bucket.units) || 0) + run.units
              }
              // 同一个任务分几批回来要累加到同一条，不能每批新开一条
              const previous = Array.isArray(current.lastRuns) ? current.lastRuns : []
              const lastRuns = runsCosted.map((run) => {
                const before = previous.find((entry) => entry.jobId === run.jobId)
                return {
                  jobId: run.jobId,
                  model: run.model,
                  kind: run.kind,
                  units: (before === undefined ? 0 : Number(before.units) || 0) + run.units,
                  at: before === undefined ? Date.now() : before.at,
                }
              })
              // 并行时可能只回来了一部分：属于这一批、还没产出的那条保持原样，别把它抹掉
              // （换了一批任务就不留了：不然「本次」会把上一次的钱也加进来）
              for (const entry of previous) {
                if (!jobIds.includes(entry.jobId)) continue
                if (!lastRuns.some((run) => run.jobId === entry.jobId)) lastRuns.push(entry)
              }
              /*
               * 用时也落到节点上：宿主的任务表只留最近几十条、重启还会清空，
               * 光靠 job.elapsedMs 的话过一阵节点上就只剩「完成」两个字了。
               * 并行跑几个模型时取最慢的那个（整批跑完要等它）。
               */
              const samples = runs.map((run) => Number((run.fresh[0] ?? run.legacy[0])?.durationMs)).filter((value) => Number.isFinite(value) && value > 0)
              return {
                ...item,
                hfsy: {
                  ...current,
                  extras: [...(current.extras ?? []), ...extraRecords],
                  spent,
                  lastRuns,
                  // 老字段留着：别的地方（模板 / 旧画布）还在读它
                  lastRun: lastRuns.length === 0 ? null : { ...lastRuns[0] },
                  // 这一批的用时（取最慢的一个）；一条都拿不到就别覆盖上一次的
                  ...(samples.length === 0 ? {} : { elapsedMs: Math.max(...samples) }),
                },
              }
            })
          }
          return { nodes, edges: current.edges }
        })
      }, [history, doc.nodes, setDoc])

      /* --------------------------------------------------- 一键运行（叶子 → 根） */

      /**
       * 拓扑序：从最上游（素材 / 提示词这些没有入边的「叶子」）排到最下游的产物（「根」）。
       * 同层按「上 → 下、左 → 右」排，顺序稳定，不会每次点运行换一个次序。
       * 有环（画布理论上不该有）就把剩下的按现有顺序补在末尾，至少不漏节点。
       */
      const topoOrder = (nodes, edges) => {
        const byId = new Map(nodes.map((item) => [item.id, item]))
        const indegree = new Map(nodes.map((item) => [item.id, 0]))
        const children = new Map(nodes.map((item) => [item.id, []]))
        for (const edge of edges ?? []) {
          if (!byId.has(edge.from) || !byId.has(edge.to)) continue
          indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
          children.get(edge.from).push(edge.to)
        }
        const place = (id) => {
          const node = byId.get(id) ?? {}
          return (Number(node.y) || 0) * 10000 + (Number(node.x) || 0)
        }
        const ready = nodes.filter((item) => (indegree.get(item.id) ?? 0) === 0).map((item) => item.id)
        const order = []
        while (ready.length > 0) {
          ready.sort((a, b) => place(a) - place(b))
          const id = ready.shift()
          order.push(id)
          for (const child of children.get(id) ?? []) {
            indegree.set(child, (indegree.get(child) ?? 0) - 1)
            if (indegree.get(child) === 0) ready.push(child)
          }
        }
        for (const item of nodes) if (!order.includes(item.id)) order.push(item.id)
        return order
      }

      /** 会产出东西的节点（素材 / 文本 / 提示词 / 角色卡不用跑）。 */
      const RUNNABLE_TYPES = new Set(['generator', 'tool'])
      const isRunnable = (node) => RUNNABLE_TYPES.has(node?.type)

      /**
       * 一键运行用：这个节点现在算跑完了 / 还在跑 / 失败了。
       * 生成器看宿主任务（下载完 → 认领产出才算完），工具看自己的 status。
       */
      const runStatusOf = (node) => {
        if (node === undefined || node === null) return 'done'
        const meta = node.hfsy ?? {}
        if (node.type === 'generator') {
          const ids = generatorJobIds(meta)
          const batch = ids.map((id) => (props.jobs ?? []).find((job) => job.id === id)).filter((job) => job !== undefined)
          if (meta.submitting === true) return 'running'
          if (batch.some((job) => job.status === 'running' || job.status === 'queued')) return 'running'
          // 已有产出就先算完成：并行时个别模型失败也不该把整条链掐掉
          if (String(meta.output?.rel ?? '') !== '') return 'done'
          if (meta.error !== undefined && meta.error !== '') return 'failed'
          if (batch.some((job) => job.status === 'failed' || job.status === 'cancelled')) return 'failed'
          // 任务成功了、产出还没认领回来：等下一轮 history
          if (batch.some((job) => job.status === 'succeeded' || job.status === 'done')) return 'running'
          // 有任务号却查不到：刚提交 / 宿主重启过，交给 staleSince 决定还等不等
          if (ids.length > 0) return staleSince(meta) === false ? 'running' : 'failed'
          return 'idle'
        }
        const status = String(meta.status ?? '')
        if (status === 'running') return 'running'
        if (String(meta.output?.rel ?? '') !== '') return 'done'
        if (status === 'failed') return 'failed'
        return 'idle'
      }

      /* 运行状态：queue 是这一轮要跑的节点（已经是拓扑序），started 是已经点过生成的 */
      const [runner, setRunner] = useState(null)
      /** 这一轮已经放出去过的节点：effect 万一被跑两遍（StrictMode）也只会提交一次。 */
      const runLatch = useRef(new Set())

      /**
       * 点「运行」：把没有结果的节点按叶子 → 根排好，一次只放走「上游都出结果」的那批。
       * 已有结果的不重跑（一键运行是用来补齐的，不该无条件再烧一遍钱）。
       */
      const startRunAll = () => {
        const order = topoOrder(doc.nodes, doc.edges ?? []).filter((id) => {
          const node = doc.nodes.find((item) => item.id === id)
          if (!isRunnable(node)) return false
          const status = runStatusOf(node)
          return status !== 'done' && status !== 'running'
        })
        if (order.length === 0) {
          if (props.onToast !== undefined) props.onToast(T.runAllNothing)
          return
        }
        runLatch.current.clear()
        setRunner({ queue: order, started: [], at: Date.now() })
        if (props.onToast !== undefined) props.onToast(`${T.runAllStart} ${order.length}`)
      }

      const stopRunAll = () => {
        if (runner === null) return
        setRunner(null)
        if (props.onToast !== undefined) props.onToast(T.runAllPaused)
      }

      /*
       * 任务表是外部轮询进来的：它变了推进器也得看一眼，否则「任务失败了但没有新产出」
       * 这种情况 doc 一动不动，推进器会一直停在等。用「id:状态」串当依赖，长度变了、
       * 状态变了都能触发，任务没变就不重复跑。
       */
      const jobSweep = (props.jobs ?? []).map((job) => `${job.id}:${job.status}`).join('|')

      /**
       * 推进器：每次 doc / 任务表变化就看一眼——上游都完事的节点放它跑；
       * 全部跑完就收工；中途有节点失败就停下（下游拿不到素材，硬跑只会一片红）。
       */
      useEffect(() => {
        if (runner === null) return
        const byId = new Map(doc.nodes.map((item) => [item.id, item]))
        const failed = runner.started.map((id) => byId.get(id)).find((node) => runStatusOf(node) === 'failed')
        if (failed !== undefined) {
          setRunner(null)
          if (props.onToast !== undefined) {
            const name = failed.type === 'tool' ? String(failed.hfsy?.tool ?? '') : String(failed.hfsy?.model ?? '')
            props.onToast(`${T.runAllStopped}${name === '' ? '' : `（${name}）`}`)
          }
          return
        }
        const pending = runner.queue.filter((id) => !runner.started.includes(id))
        if (pending.length === 0) {
          // 都放出去了：等最后几个落盘
          const busy = runner.started.some((id) => runStatusOf(byId.get(id)) === 'running')
          if (busy) return
          setRunner(null)
          if (props.onToast !== undefined) props.onToast(T.runAllDone)
          return
        }
        const ready = pending.filter((id) => {
          const node = byId.get(id)
          if (node === undefined) return false
          // 上游只要是「会产出的节点」，就必须先出结果；素材 / 文本 / 提示词节点天然就绪
          return upstreamOf(node).every((item) => {
            if (!isRunnable(item)) return true
            const status = runStatusOf(item)
            if (status === 'done') return true
            // 正在跑（可能是这一轮刚点的，也可能是手点的）：等它
            if (status === 'running') return false
            // 这一轮还没轮到它：等
            if (runner.queue.includes(item.id)) return false
            // 本来就失败的、或者不在这一轮的：让它自己的报错说话，别把整条链卡死
            return true
          })
        })
        if (ready.length === 0) return
        setRunner((current) => (current === null ? null : { ...current, started: [...current.started, ...ready] }))
        for (const id of ready) {
          const node = byId.get(id)
          if (node === undefined) continue
          if (runLatch.current.has(id)) continue
          // 防呆：已经在跑的不重复提交（并行提交在自己的任务号上，这里只看节点状态）
          if (runStatusOf(node) === 'running') continue
          runLatch.current.add(id)
          if (node.type === 'generator') void runGenerator(node)
          else void runTool(node)
        }
      }, [doc, runner, jobSweep])

      /** 视口中心对应的世界坐标，新节点都从这里长出来。 */
      function viewCenter() {
        const host = hostRef.current
        const rect = host === null ? { width: 1200, height: 800 } : host.getBoundingClientRect()
        const camera = camRef.current
        return { x: (rect.width / 2 - camera.x) / camera.z, y: (rect.height / 2 - camera.y) / camera.z }
      }

      /** 把屏幕坐标换成世界坐标（右键落点用）。 */
      function worldAt(clientX, clientY) {
        const host = hostRef.current
        if (host === null) return viewCenter()
        const rect = host.getBoundingClientRect()
        const camera = camRef.current
        return { x: (clientX - rect.left - camera.x) / camera.z, y: (clientY - rect.top - camera.y) / camera.z }
      }

      function addNode(type, extra, at, linkFrom) {
        const center = at ?? viewCenter()
        const size = NODE_SIZES[type] ?? { width: 320, height: 240 }
        const node = {
          id: `${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          type,
          x: Math.round(center.x - size.width / 2),
          y: Math.round(center.y - size.height / 2),
          width: size.width,
          height: size.height,
          ...extra,
        }
        // 源节点 → 新节点这条线也要过模型能力：接不上的就别连，节点照样建出来
        const from = typeof linkFrom === 'string' && linkFrom !== '' && linkFrom !== node.id
          ? docRef.current.nodes.find((item) => item.id === linkFrom)
          : undefined
        const blocked = from === undefined ? '' : linkBlocked(from, node)
        if (blocked !== '' && props.onToast !== undefined) props.onToast(blocked)
        setDoc((current) => ({ nodes: [...current.nodes, node], edges: current.edges }))
        // 从端口拖出来的：新节点顺手接上源节点（素材接视频节点时会自动插上传节点）
        if (from !== undefined && blocked === '') linkMedia(from, node)
        setSelected(node.id)
        setMenu(null)
        setLinking(null)
        return node
      }

      /** 生成器节点的初始 hfsy 字段：参数跟着节点走，不跟全局表单走。 */
      function generatorMeta(kind, prompt) {
        return {
          kind,
          prompt: prompt ?? '',
          model: '',
          size: '1024x1024',
          quality: 'auto',
          count: 1,
          duration: 5,
          resolution: '720p',
          jobId: '',
          error: '',
          output: null,
          extras: [],
        }
      }

      function addTextNode(at, linkFrom) {
        const node = addNode('text', { text: '', hfsy: { kind: 'text' } }, at, linkFrom)
        setEditing(node.id)
      }

      function addGeneratorNode(kind, prompt, at, linkFrom) {
        addNode('generator', { hfsy: generatorMeta(kind, prompt) }, at, linkFrom)
      }

      function addPromptNode(at, linkFrom) {
        addNode('prompt', { hfsy: { input: '', output: '', status: 'idle', error: '', preset: 'general', kind: 'image' } }, at, linkFrom)
      }

      function addToolNode(tool, at, linkFrom) {
        const spec = toolSpec(tool)
        // 合成节点要放得下输入清单：默认高一点，省得建出来就滚
        const size = tool === 'compose' ? { width: 340, height: 430 } : {}
        addNode('tool', {
          hfsy: {
            kind: 'tool',
            tool,
            mode: spec?.modes?.[0] ?? 'py',
            prompt: '',
            params: defaultToolParams(tool),
            status: 'idle',
            error: '',
            output: null,
          },
          ...size,
        }, at, linkFrom)
      }

      /**
       * 角色节点：默认拿「角色」页的第一张卡，省掉「先建空节点再选」这一步。
       * 卡片信息在节点上留一份快照，卡片删了画布也不会变成一片空白。
       */
      function addCharacterNode(at, linkFrom) {
        const first = (Array.isArray(props.characters) ? props.characters : [])[0]
        addNode('character', {
          hfsy: {
            kind: 'character',
            charId: String(first?.id ?? ''),
            name: String(first?.name ?? ''),
            description: String(first?.description ?? ''),
            refs: Array.isArray(first?.refs) ? [...first.refs] : [],
          },
        }, at, linkFrom)
      }

      /** 参考图节点：建出来是空的，图从画廊 / 本地 / 链接 / 角色卡四种入口往里加。 */
      function addRefNode(at, linkFrom) {
        addNode('ref', { hfsy: { kind: 'ref', images: [], importing: 0, error: '' } }, at, linkFrom)
      }

      /** 换一张角色卡：把卡片上的名字 / 描述 / 参考图抄到节点上。 */
      const pickCharacter = (node, id) => {
        const card = (Array.isArray(props.characters) ? props.characters : []).find((item) => item.id === id)
        patchNode(node.id, {
          charId: String(card?.id ?? ''),
          name: String(card?.name ?? ''),
          description: String(card?.description ?? ''),
          refs: Array.isArray(card?.refs) ? [...card.refs] : [],
        })
      }

      /** 工具节点跑一次：把上游素材交给宿主处理，产出落到 output。 */
      const runTool = async (node) => {
        const meta = node.hfsy ?? {}
        const tool = String(meta.tool ?? '')
        const mode = meta.mode === 'ai' ? 'ai' : 'py'
        const spec = toolSpec(tool)
        // 合成是唯一的多入工具：走自己的收集逻辑，不按「就近取一个素材」来
        if (tool === 'compose') {
          await runCompose(node, meta, spec)
          return
        }
        // 输入按工具契约就近取，类型对不上 / 还没落盘都分开说，不要笼统报「先连一个节点」
        const source = pickToolInput(node)
        if (source === undefined) {
          patchNode(node.id, { error: T.toolNoInput })
          return
        }
        if (source.rel === '') {
          patchNode(node.id, { error: T.toolPending })
          return
        }
        const rel = source.rel
        const prompt = String(meta.prompt ?? '').trim()
        if (mode === 'ai' && spec?.prompt === true && prompt === '') {
          patchNode(node.id, { error: T.toolNeedPrompt })
          return
        }
        // 先把「在飞请求」登记上，再标运行中：反过来的话中间那一帧会被当成僵尸任务清掉
        const controller = new AbortController()
        toolAborts.current[node.id] = controller
        /*
         * runId 是这次运行的身份证，**必须在发请求之前**就落到节点上：
         * 万一响应丢了（刷新 / 关标签 / 宿主重启 / 面板卸载），宿主那边任务还在跑，
         * 回来时靠它在 /state 里把任务找回来 —— 否则就只剩「中断」一条路。
         */
        const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        patchNode(node.id, {
          status: 'running',
          error: '',
          startedAt: Date.now(),
          elapsedMs: 0,
          submitting: true,
          toolJobId: '',
          toolRunId: runId,
          // 重跑一次就重新开始数「找不到」的时间
          jobMissingAt: 0,
          canceled: false,
          confirmCancel: false,
          canceling: false,
        })
        try {
          const result = await api('/tool', {
            method: 'POST',
            signal: controller.signal,
            body: { tool, mode, rel, prompt, params: meta.params ?? {}, background: true, runId },
          })
          const jobId = typeof result?.jobId === 'string' ? result.jobId : ''
          if (jobId !== '') {
            /*
             * 后台跑：这里只拿到任务号，结果由「认领」那个 effect 从 /state 里取。
             * 所以切标签 / 切画布 / 刷新都不会把 4K、插帧这种几分钟的活儿打断。
             */
            patchNode(node.id, { submitting: false, toolJobId: jobId })
            return
          }
          // 老宿主（没有后台模式）：还是同步回包，直接落地
          const entry = result?.entry ?? {}
          patchNode(node.id, {
            status: 'done',
            error: '',
            submitting: false,
            // 用时以宿主记的为准（服务端从收到请求算起），拿不到才用本地时钟兜一下
            elapsedMs: Number(entry.durationMs) || (Number(meta.startedAt) > 0 ? Date.now() - Number(meta.startedAt) : 0),
            output: {
              rel: String(entry.rel ?? ''),
              kind: entry.kind === 'video' ? 'video' : 'image',
              parts: Array.isArray(entry.parts) ? entry.parts : [],
              width: Number(entry.width) || 0,
              height: Number(entry.height) || 0,
              duration: Number(entry.duration) || 0,
              bytes: Number(entry.bytes) || 0,
            },
            lastRun: Date.now(),
          })
        } catch (error) {
          // 用户自己按的取消：别当成失败，给一行「已取消」
          if (error?.name === 'AbortError') {
            patchNode(node.id, { status: 'idle', submitting: false, canceled: true, canceling: false })
          } else {
            patchNode(node.id, { status: 'failed', submitting: false, error: String(error?.message ?? error) })
          }
        } finally {
          delete toolAborts.current[node.id]
        }
      }

      /** 工具节点取消：后台任务就通知宿主取消，老路径 abort 掉请求。 */
      const cancelTool = (node) => {
        const meta = node.hfsy ?? {}
        const jobId = typeof meta.toolJobId === 'string' ? meta.toolJobId : ''
        patchNode(node.id, { confirmCancel: false, canceling: true })
        if (jobId !== '') {
          patchNode(node.id, { status: 'idle', toolJobId: '', submitting: false, canceled: true, canceling: false, elapsedMs: 0 })
          // 宿主那边不会中断已经跑起来的 ffmpeg（跟以前一样），但任务表会标成已取消
          void api(`/jobs/${jobId}`, { method: 'POST' }).catch(() => undefined)
          return
        }
        const controller = toolAborts.current[node.id]
        patchNode(node.id, { confirmCancel: false, canceling: true })
        if (controller === undefined) {
          patchNode(node.id, { status: 'idle', canceled: true, canceling: false })
          return
        }
        controller.abort()
      }

      function patchNode(id, patch) {
        setDoc((current) => ({
          nodes: current.nodes.map((node) => (node.id === id ? { ...node, hfsy: { ...node.hfsy, ...patch } } : node)),
          edges: current.edges,
        }))
      }

      const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

      /* ---- 参考图节点：四种取图入口（画廊 / 本地文件 / 链接 / 角色卡） ---- */

      /** 往参考图节点里加图：去重，空串忽略；顺手把上一次的报错清掉。 */
      const addRefImages = (nodeId, list) => {
        if (!Array.isArray(list) || list.length === 0) return
        setDoc((current) => ({
          nodes: current.nodes.map((item) => {
            if (item.id !== nodeId) return item
            const next = [...refImagesOf(item)]
            for (const value of list) {
              const rel = typeof value === 'string' ? value.trim() : ''
              if (rel !== '' && !next.includes(rel)) next.push(rel)
            }
            return { ...item, hfsy: { ...item.hfsy, images: next, error: '' } }
          }),
          edges: current.edges,
        }))
      }

      const removeRefImage = (node, index) => {
        const images = refImagesOf(node)
        setDoc((current) => ({
          nodes: current.nodes.map((item) => (item.id === node.id
            ? { ...item, hfsy: { ...item.hfsy, images: images.filter((_, at) => at !== index) } }
            : item)),
          edges: current.edges,
        }))
      }

      /** 链接入口提交：只收 http(s)，本地路径走「本地图」。 */
      const addRefUrl = (node) => {
        const value = (refUrl.nodeId === node.id ? refUrl.value : '').trim()
        if (value === '') return
        if (!/^https?:\/\//iu.test(value)) {
          patchNode(node.id, { error: T.refUrlBad })
          return
        }
        addRefImages(node.id, [value])
        setRefUrl({ nodeId: '', value: '' })
      }

      /** 角色卡入口：把卡片上的参考图整组抄过来（没图就说清楚，别让人以为点了没反应）。 */
      const addRefCharacter = (node, id) => {
        const card = (Array.isArray(props.characters) ? props.characters : []).find((item) => item.id === id)
        const refs = Array.isArray(card?.refs) ? card.refs : []
        if (refs.length === 0) {
          if (props.onToast !== undefined) props.onToast(T.characterNoRefs)
          return
        }
        addRefImages(node.id, refs)
      }

      const pickRefLocal = (node) => {
        importTarget.current = node.id
        const input = fileInputRef.current
        if (input === null || input === undefined || typeof input.click !== 'function') {
          if (props.onToast !== undefined) props.onToast(T.refLocalBlocked)
          return
        }
        input.click()
      }

      /** 浏览器 FileReader → data URL；宿主只认 base64，不解析 multipart。 */
      const readImageBase64 = (file) => new Promise((resolve, reject) => {
        if (typeof FileReader === 'undefined') {
          reject(new Error(T.refLocalBlocked))
          return
        }
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(reader.error ?? new Error(T.refLocalBlocked))
        reader.readAsDataURL(file)
      })

      /**
       * 一批图片交宿主落盘：一张一张传，失败的单独记下来，不影响已经加进去的。
       * 本地文件选择和剪贴板粘贴共用这一条（宿主只认 base64，不解析 multipart）。
       */
      const importRefBlobs = async (nodeId, blobs, label = 'paste') => {
        const list = Array.isArray(blobs) ? blobs.filter((item) => item !== null && item !== undefined) : []
        if (nodeId === '' || list.length === 0) return
        const failures = []
        let done = 0
        patchNode(nodeId, { importing: list.length, error: '' })
        for (const blob of list) {
          const name = String(blob?.name ?? '') || label
          try {
            const data = await readImageBase64(blob)
            const result = await api('/import', { method: 'POST', body: { name, data } })
            const rel = typeof result?.rel === 'string' ? result.rel.trim() : ''
            if (rel === '') throw new Error(T.refImportFail)
            addRefImages(nodeId, [rel])
          } catch (error) {
            failures.push(`${name}：${String(error?.message ?? error)}`)
          }
          done += 1
          patchNode(nodeId, { importing: Math.max(0, list.length - done) })
        }
        patchNode(nodeId, { importing: 0, error: failures.join(' / ') })
      }

      /** 本地文件入口：选中文件后走同一条导入链路。 */
      const onImportFiles = async (event) => {
        const input = event?.target
        const files = input !== null && input !== undefined && input.files !== null && input.files !== undefined
          ? [...input.files]
          : []
        if (input !== null && input !== undefined) input.value = ''
        const nodeId = importTarget.current
        importTarget.current = ''
        await importRefBlobs(nodeId, files, 'local')
      }

      /**
       * 粘贴入口：读剪贴板。
       * 图片走 /import 落盘（截图、复制的图都算），纯文字只认整段就是 http(s) 链接的那种。
       */
      const pasteIntoRef = async (node) => {
        const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
        if (clipboard === null || clipboard === undefined || typeof clipboard.read !== 'function') {
          if (props.onToast !== undefined) props.onToast(T.refPasteBlocked)
          return
        }
        try {
          const items = await clipboard.read()
          const blobs = []
          let url = ''
          for (const item of Array.isArray(items) ? items : []) {
            const types = Array.isArray(item?.types) ? item.types : []
            for (const type of types) {
              if (type === 'text/plain' && typeof item.getType === 'function') {
                const text = String(await (await item.getType(type)).text()).trim()
                // 只把「整段就是一个链接」当参考图；带别的文字说明的当普通文本，别乱猜
                if (/^https?:\/\/\S+$/iu.test(text)) url = text
                continue
              }
              if (!type.startsWith('image/') || typeof item.getType !== 'function') continue
              const blob = await item.getType(type)
              if (blob !== null && blob !== undefined && blobs.length < 4) blobs.push(blob)
            }
          }
          if (blobs.length === 0 && url === '') {
            if (props.onToast !== undefined) props.onToast(T.refPasteEmpty)
            return
          }
          if (blobs.length === 0) {
            addRefImages(node.id, [url])
            return
          }
          await importRefBlobs(node.id, blobs, 'paste')
        } catch (error) {
          if (props.onToast !== undefined) props.onToast(`${T.refPasteFail}${String(error?.message ?? error)}`)
        }
      }

      /*
       * 直接粘贴：选中参考图节点后 Ctrl/Cmd+V，把剪贴板里的图 / 链接加进这个节点。
       * 焦点在输入框、文本域里时不抢——那是正常编辑。
       */
      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onPaste = (event) => {
          /*
           * 正在输入的地方不抢：事件目标可能是 body，所以再看一眼 document.activeElement
           * （生成页的提示词框、链接输入框里粘贴都是正常编辑）。
           */
          const active = typeof document === 'undefined' ? null : document.activeElement
          const typing = [event?.target, active].some((item) => {
            const tag = String(item?.tagName ?? '').toUpperCase()
            return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || item?.isContentEditable === true
          })
          if (typing) return
          const node = docRef.current.nodes.find((item) => item.id === selectedRef.current)
          if (node === undefined || !isRefNode(node)) return
          const data = event?.clipboardData
          const files = data === null || data === undefined
            ? []
            : [...(data.files ?? [])].filter((file) => String(file?.type ?? '').startsWith('image/'))
          const text = typeof data?.getData === 'function' ? String(data.getData('text/plain') ?? '').trim() : ''
          const url = /^https?:\/\/\S+$/iu.test(text) ? text : ''
          if (files.length === 0 && url === '') return
          event.preventDefault()
          if (files.length > 0) void importRefBlobs(node.id, files, 'paste')
          else addRefImages(node.id, [url])
        }
        window.addEventListener('paste', onPaste)
        return () => window.removeEventListener('paste', onPaste)
      }, [])

      const sameList = (a, b) => Array.isArray(a) && Array.isArray(b)
        && a.length === b.length && a.every((item, index) => item === b[index])
      /** 上传节点记的素材清单和当前上游是否一致（图片重新生成过就不一致了）。 */
      const sameSources = (sources, media) => sameList(sources?.images, media.images) && sameList(sources?.videos, media.videos)

      const uploadSpot = (sources, node) => {
        const size = NODE_SIZES.upload
        const right = Math.max(...sources.map((item) => Number(item.x) + Number(item.width)))
        const gap = Math.max(0, Number(node.x) - right)
        return { x: right + Math.max(24, gap / 2 - size.width / 2), y: Number(node.y) + 24 }
      }

      const makeUploadNode = (spot) => ({
        id: newId('upload'),
        type: 'upload',
        x: Math.round(spot.x),
        y: Math.round(spot.y),
        width: NODE_SIZES.upload.width,
        height: NODE_SIZES.upload.height,
        hfsy: { kind: 'upload', urls: [], videoUrls: [], sources: { images: [], videos: [] }, status: 'idle', error: '' },
      })

      /** 上传成功后，把下游节点上那条「必须是公网 URL」的红字清掉。 */
      const clearDownstreamError = (uploadNode) => {
        for (const edge of docRef.current.edges ?? []) {
          if (edge.from !== uploadNode.id) continue
          const target = docRef.current.nodes.find((item) => item.id === edge.to)
          if (target?.type === 'generator' && String(target.hfsy?.error ?? '') !== '') patchNode(edge.to, { error: '' })
        }
      }

      /**
       * 并行开关：打开时默认给两行（当前模型 + 队列里另一个），一行的话看不到「并行」的效果。
       * 关掉只把 on 置 false，清单留着——下次打开还是上次那组模型。
       */
      const setParallel = (node, kind, meta, on, pool) => {
        const current = parallelOf(meta)
        if (!on) {
          patchNode(node.id, { parallel: { on: false, models: current.models } })
          return
        }
        const single = effectiveModel(kind, meta)
        const seed = current.models.length > 0 ? current.models : (single === '' ? [] : [single])
        const second = pool.find((id) => !seed.includes(id))
        const models = seed.length >= 2 || second === undefined ? seed : [...seed, second]
        patchNode(node.id, { parallel: { on: true, models: models.length === 0 ? [''] : models } })
      }

      const setParallelModel = (node, index, model) => {
        const current = parallelOf(node.hfsy ?? {})
        const models = [...current.models]
        if (index < 0 || index >= models.length) return
        models[index] = String(model ?? '')
        patchNode(node.id, { parallel: { on: true, models } })
      }

      /** 加一行：挑一个还没用过的模型，省得加出来还得手动改重复项。 */
      const addParallelModel = (node, kind, pool) => {
        const current = parallelOf(node.hfsy ?? {})
        const used = current.models.filter((id) => id !== '')
        const next = pool.find((id) => !used.includes(id))
        if (next === undefined) return
        patchNode(node.id, { parallel: { on: true, models: [...used, next] } })
      }

      const removeParallelModel = (node, index) => {
        const current = parallelOf(node.hfsy ?? {})
        if (current.models.length <= 1 || index < 0 || index >= current.models.length) return
        patchNode(node.id, { parallel: { on: true, models: current.models.filter((_, position) => position !== index) } })
      }

      /**
       * 勾上「上传参考图到中转」：在上游素材和本节点之间插一个上传节点。
       * 只改接线，不传任何东西——真正的上传要等到点生成、跑到这里才发生。
       */
      const attachUpload = (node) => {
        if (upstreamUpload(node) !== undefined) return true
        const sources = upstreamOf(node).filter((item) => mediaKindOf(item) !== '')
        if (sources.length === 0) {
          if (props.onToast !== undefined) props.onToast(T.uploadNeedMedia)
          return false
        }
        const upload = makeUploadNode(uploadSpot(sources, node))
        const sourceIds = new Set(sources.map((item) => item.id))
        setDoc((current) => {
          // 素材 → 本节点 的直连线改成 素材 → 上传节点 → 本节点
          const edges = current.edges.filter((edge) => !(edge.to === node.id && sourceIds.has(edge.from)))
          const next = [...edges]
          for (const item of sources) next.push({ id: newId('edge'), from: item.id, to: upload.id })
          next.push({ id: newId('edge'), from: upload.id, to: node.id })
          return { nodes: [...current.nodes, upload], edges: next }
        })
        patchNode(node.id, { viaUpload: true })
        return true
      }

      /**
       * 接一条线。素材接视频节点时默认先过上传节点（不想要就把开关取消，viaUpload=false 会尊重）。
       */
      const linkMedia = (fromNode, toNode) => {
        if (fromNode === undefined || toNode === undefined || fromNode.id === toNode.id) return
        const auto = toNode.type === 'generator'
          && toNode.hfsy?.kind === 'video'
          && mediaKindOf(fromNode) !== ''
          && toNode.hfsy?.viaUpload !== false
        const addEdge = (from, to) => {
          setDoc((current) => (current.edges.some((edge) => edge.from === from && edge.to === to)
            ? current
            : { nodes: current.nodes, edges: [...current.edges, { id: newId('edge'), from, to }] }))
        }
        if (!auto) {
          addEdge(fromNode.id, toNode.id)
          return
        }
        const existing = upstreamUpload(toNode)
        if (existing !== undefined) {
          addEdge(fromNode.id, existing.id)
          return
        }
        const upload = makeUploadNode(uploadSpot([fromNode], toNode))
        setDoc((current) => ({
          nodes: [...current.nodes, upload],
          edges: [
            ...current.edges,
            { id: newId('edge'), from: fromNode.id, to: upload.id },
            { id: newId('edge'), from: upload.id, to: toNode.id },
          ],
        }))
        patchNode(toNode.id, { viaUpload: true })
      }

      /** 取消勾选：把上传节点摘掉，素材重新直连本节点。 */
      const detachUpload = (node) => {
        const upload = upstreamUpload(node)
        if (upload === undefined) {
          patchNode(node.id, { viaUpload: false })
          return
        }
        const sources = upstreamOf(upload)
        setDoc((current) => {
          let edges = current.edges.filter((edge) => edge.from !== upload.id && edge.to !== upload.id)
          for (const item of sources) {
            if (!edges.some((edge) => edge.from === item.id && edge.to === node.id)) {
              edges = [...edges, { id: newId('edge'), from: item.id, to: node.id }]
            }
          }
          return { nodes: current.nodes.filter((item) => item.id !== upload.id), edges }
        })
        patchNode(node.id, { viaUpload: false })
      }

      /**
       * 真正上传：只在生成的时候调一次，源素材没变就直接用上次的链接。
       * 返回 { images, videos }，里面全是公网 URL。
       */
      const ensureUploaded = async (uploadNode, media, force = false) => {
        const meta = uploadNode.hfsy ?? {}
        const cached = !force && sameSources(meta.sources, media)
          && Array.isArray(meta.urls) && Array.isArray(meta.videoUrls)
        if (cached) return { images: meta.urls, videos: meta.videoUrls }
        patchNode(uploadNode.id, { status: 'running', error: '' })
        try {
          const result = await api('/refs/upload', { method: 'POST', body: { images: media.images, videos: media.videos } })
          const urls = Array.isArray(result?.images) ? result.images : []
          const videoUrls = Array.isArray(result?.videos) ? result.videos : []
          patchNode(uploadNode.id, {
            status: 'done',
            error: '',
            urls,
            videoUrls,
            sources: { images: [...media.images], videos: [...media.videos] },
            uploadedAt: Date.now(),
          })
          return { images: urls, videos: videoUrls }
        } catch (error) {
          const message = String(error?.message ?? error)
          patchNode(uploadNode.id, { status: 'failed', error: message })
          throw new Error(message)
        }
      }

      /** 节点上的「立即上传」：手动跑一次，成功就把下游的红字清掉。 */
      const uploadNow = async (node) => {
        const media = upstreamMedia(node)
        if (media.images.length === 0 && media.videos.length === 0) {
          if (props.onToast !== undefined) props.onToast(T.uploadNeedMedia)
          return
        }
        try {
          await ensureUploaded(node, media, true)
          clearDownstreamError(node)
        } catch {
          // 失败原因已经写在节点上了
        }
      }

      async function runGenerator(node) {
        const meta = node.hfsy ?? {}
        const kind = meta.kind === 'video' ? 'video' : 'image'
        const own = String(meta.prompt ?? '').trim()
        // 自己的提示词为空时，顺着连线吃上游提示词节点的产出
        const prompt = own !== '' ? own : upstreamPrompt(node)
        if (prompt === '') return
        /*
         * 上游挂着的角色卡：参考图已经在 media 里了，这里只补一句外貌描述。
         * 描述写进提示词而不是塞成隐藏参数 —— 提交出去的东西在节点上看得见（见角色 chip）。
         */
        const cast = upstreamCharacters(node)
        const finalPrompt = cast.length === 0 ? prompt : `${prompt}\n\n${characterPromptBlock(cast)}`
        const activeModel = meta.model || (kind === 'video' ? (props.queues?.video?.[0] ?? '') : (props.queues?.image?.[0] ?? ''))
        /*
         * 并行：同一个提示词一次发给清单里的每个模型。
         * 客户端只管把请求排出去，真同时跑几个由宿主按 maxConcurrent + 单模型上限决定
         * （见 index.js 的 pump()：排队而不是 429，中转限流的模型会被降级成串行）。
         */
        const models = generatorModels(meta, kind)
        // 上游素材分两路：图片当参考图，视频当参考视频（只有吃参考视频的模型能接）
        const media = upstreamMedia(node)
        const capsOf = (model) => (kind === 'video' ? videoCapsOf(props.limits, props.specs, model) : undefined)
        let refs = media.images.slice(0, Math.min(4, capsOf(activeModel)?.images?.max ?? 4))
        // 每个模型都要过一遍自己的硬约束：任何一条不满足就别提交，指名叫哪个模型不行
        for (const model of models) {
          const caps = capsOf(model)
          const limit = videoRefLimit(caps)
          if (kind === 'video' && media.videos.length > 0 && caps !== undefined && limit <= 0) {
            patchNode(node.id, { error: `${model} ${T.linkNoVideo}` })
            return
          }
          const needImages = Number(caps?.images?.min ?? specOf(props.specs, model)?.images?.min ?? 0)
          if (needImages > Math.min(refs.length, Number(caps?.images?.max ?? refs.length))) {
            // 图上还挂着「生成中」的上游时，真正的原因不是没连图，别误报
            const waiting = upstreamMediaNodes(node).filter((item) => item.rel === '')
            patchNode(node.id, {
              error: waiting.length > 0
                ? `${T.pendingUpstream}（${waiting.length} 个）还没出结果，等它生成完再点生成`
                : `${model || '这个模型'} 需要至少 ${needImages} 张参考图，先连一张图再生成`,
            })
            return
          }
          if (kind === 'video' && media.videos.length > 0 && refs.length === 0 && needImages === 0) {
            const spec = specOf(props.specs, model)
            if (spec?.videosNeedImage === true) {
              patchNode(node.id, { error: `${model} 上传参考视频时必须同时带至少一张参考图` })
              return
            }
          }
        }
        let videos = kind === 'video' ? media.videos.slice(0, videoRefLimit(capsOf(activeModel))) : []
        // 提交期间先用 submitting 撑住 UI，别让按钮看起来没反应
        // submittedAt 是「这条任务什么时候提交的」：宿主重启后靠它判断任务是不是已经没了
        patchNode(node.id, { error: '', jobId: '', jobIds: [], submitting: true, submittedAt: Date.now(), canceled: false, confirmCancel: false, canceling: false })
        // 勾了「上传参考图到中转」：先把本地素材换成公网链接，再拿链接去提交
        const uploadNode = kind === 'video' ? upstreamUpload(node) : undefined
        if (uploadNode !== undefined && (refs.length > 0 || videos.length > 0)) {
          try {
            const uploaded = await ensureUploaded(uploadNode, { images: refs, videos })
            refs = uploaded.images
            videos = uploaded.videos
          } catch (error) {
            patchNode(node.id, { submitting: false, submittedAt: 0, error: `${T.uploadFailPrefix}${String(error?.message ?? error)}` })
            return
          }
        }
        try {
          // 每个模型按自己的能力夹时长：海螺 5~15、豆包 4~15、万相 2~30
          const submitOne = async (model) => {
            const duration = kind === 'video'
              ? clampDurationTo(props.limits, model, meta.duration)
              : (Number(meta.duration) || 5)
            const result = await api('/generate', {
              method: 'POST',
              body: {
                kind,
                model,
                prompt: finalPrompt,
                refs,
                videos,
                size: meta.size ?? '1024x1024',
                quality: meta.quality ?? 'auto',
                count: Number(meta.count) || 1,
                duration,
                resolution: meta.resolution ?? '720p',
                format: 'png',
              },
            })
            return typeof result?.job?.id === 'string' ? result.job.id : ''
          }
          /*
           * 并行提交：请求本身很轻，宿主收下后进队列。allSettled 保证某个模型挂了
           * 不影响其它几个 —— 已经排出去的任务照旧出结果，只把失败的写回节点。
           */
          const settled = await Promise.allSettled(models.map((model) => submitOne(model)))
          const jobIds = []
          const failures = []
          settled.forEach((item, index) => {
            if (item.status === 'fulfilled' && item.value !== '') jobIds.push(item.value)
            else if (item.status === 'rejected') failures.push(`${models[index]}：${item.reason?.message ?? item.reason}`)
            else failures.push(`${models[index]}：${T.parallelNoJob}`)
          })
          patchNode(node.id, {
            submitting: false,
            submittedAt: Date.now(),
            jobId: jobIds[0] ?? '',
            jobIds,
            error: failures.length === 0 ? '' : failures.join(' / '),
          })
          /*
           * 节点自己不会轮询：这里立刻拉一次状态，让宿主任务表里先有这条任务。
           * 之后 StudioPanel 会盯着「还没认领到产出的节点」按 POLL_MS 继续刷，
           * 出图/出片才会自己顶掉节点上的旧产出，不用手动点刷新。
           */
          if (typeof props.onRefresh === 'function') props.onRefresh()
        } catch (error) {
          patchNode(node.id, { submitting: false, submittedAt: 0, error: String(error?.message ?? error) })
        }
      }

      /**
       * 取消生成：确认之后才真调宿主中止任务，然后把这个节点的任务号清掉，
       * 按钮立刻能再点。已经落盘的产出不动（它绑的是上一次的任务）。
       */
      const cancelRun = async (node) => {
        const jobIds = generatorJobIds(node.hfsy ?? {})
        const jobId = jobIds[0] ?? ''
        patchNode(node.id, { confirmCancel: false })
        if (jobId === '') {
          // 还没拿到任务号：只可能是提交请求还在飞，直接退回可点状态
          patchNode(node.id, { submitting: false, submittedAt: 0, canceled: true, jobId: '', jobIds: [] })
          return
        }
        patchNode(node.id, { canceling: true, error: '' })
        try {
          // 并行时会有一串任务号：全都撤掉，别只停第一个
          const results = await Promise.allSettled(jobIds.map((id) => api(`/jobs/${id}`, { method: 'POST', body: {} })))
          const failed = results.filter((item) => item.status === 'rejected')
          patchNode(node.id, {
            canceling: false,
            jobId: '',
            jobIds: [],
            submitting: false,
            submittedAt: 0,
            canceled: true,
            ...(failed.length === 0 ? {} : { error: `取消 ${failed.length} 个任务失败：${failed[0].reason?.message ?? failed[0].reason}` }),
          })
        } catch (error) {
          patchNode(node.id, { canceling: false, error: `取消失败：${String(error?.message ?? error)}` })
        }
      }

      async function runOptimize(node) {
        const input = String(node.hfsy?.input ?? '').trim()
        if (input === '') return
        patchNode(node.id, { status: 'running', statusAt: Date.now(), error: '' })
        try {
          const result = await api('/optimize', {
            method: 'POST',
            body: { prompt: input, preset: node.hfsy?.preset ?? 'general' },
          })
          patchNode(node.id, {
            status: 'idle',
            output: String(result.text ?? ''),
            model: String(result.model ?? ''),
            kind: result.kind === 'video' ? 'video' : 'image',
          })
        } catch (error) {
          patchNode(node.id, { status: 'idle', error: String(error?.message ?? error) })
        }
      }

      function sendToGenerator(node) {
        const text = String(node.hfsy?.output ?? '').trim()
        if (text === '') return
        // 分镜脚本输出的是镜头表：一个镜头一个视频节点，而不是把整段 JSON 塞进一个节点
        const shots = node.hfsy?.preset === 'storyboard' ? parseStoryboard(text) : []
        if (shots.length > 0) {
          splitStoryboard(node, shots)
          return
        }
        addGeneratorNode(node.hfsy?.kind === 'video' ? 'video' : 'image', text)
      }

      /** 镜头表 → 一排视频节点（每个镜头自带提示词和时长），并从提示词节点连过去。 */
      function splitStoryboard(node, shots) {
        const size = NODE_SIZES.generator
        const stamp = Date.now().toString(36)
        const created = []
        const links = []
        shots.forEach((shot, index) => {
          const id = `generator-${stamp}-${index}-${Math.random().toString(36).slice(2, 5)}`
          const column = index % 3
          const row = Math.floor(index / 3)
          created.push({
            id,
            type: 'generator',
            x: Math.round(node.x + node.width + 64 + column * (size.width + 32)),
            y: Math.round(node.y + row * (size.height + 32)),
            width: size.width,
            height: size.height,
            hfsy: { ...generatorMeta('video', shot.prompt), duration: shot.duration > 0 ? shot.duration : 5 },
          })
          links.push({ id: `edge-${stamp}-${index}`, from: node.id, to: id })
        })
        setDoc((current) => ({
          nodes: [...current.nodes, ...created],
          edges: [...current.edges, ...links.filter((link) => current.nodes.some((item) => item.id === link.from))],
        }))
        if (props.onToast !== undefined) props.onToast(`${T.storyboardSplit} ${created.length} ${T.storyboardSplitUnit}`)
      }

      /** 多选出来的视频节点 → 一条拼接片（后端调 ffmpeg）。 */
      async function mergeShots() {
        const picked = [...new Set([selected, ...extraSelected])]
          .map((id) => docRef.current.nodes.find((node) => node.id === id))
          .filter((node) => node !== undefined && mediaKindOf(node) === 'video')
        // 按画面位置排成「从上到下、从左到右」：先按 y 分行（容差 60px），行内再按 x
        const ordered = []
        for (const node of [...picked].sort((a, b) => (a.y - b.y) || (a.x - b.x))) {
          const row = ordered[ordered.length - 1]
          if (row === undefined || Math.abs(node.y - row.anchor) > 60) ordered.push({ anchor: node.y, items: [node] })
          else row.items.push(node)
        }
        picked.length = 0
        for (const row of ordered) {
          for (const node of row.items.sort((a, b) => a.x - b.x)) picked.push(node)
        }
        if (picked.length < 2) {
          if (props.onToast !== undefined) props.onToast(T.mergeNeedTwo)
          return
        }
        const rels = picked
          .map((node) => (node.type === 'file' ? String(node.file ?? '') : String(node.hfsy?.output?.rel ?? '')))
          .filter((rel) => rel !== '')
        if (rels.length < 2) {
          if (props.onToast !== undefined) props.onToast(T.mergeNeedTwo)
          return
        }
        setMerging(true)
        try {
          const data = await api('/merge', { method: 'POST', body: { rels } })
          const entry = data?.entry
          if (entry === undefined || typeof entry.rel !== 'string') throw new Error('没有返回合并结果')
          const id = `node-${entry.id}`
          const right = Math.max(...picked.map((node) => node.x + node.width))
          const top = Math.min(...picked.map((node) => node.y))
          setDoc((current) => (current.nodes.some((node) => node.id === id)
            ? current
            : {
              nodes: [...current.nodes, {
                id,
                type: 'file',
                file: entry.rel,
                x: Math.round(right + 64),
                y: Math.round(top),
                width: 320,
                height: 180,
                hfsy: {
                  historyId: entry.id,
                  kind: 'video',
                  rel: entry.rel,
                  prompt: entry.prompt ?? '',
                  model: entry.model ?? 'merge',
                  duration: 0,
                  createdAt: entry.createdAt ?? 0,
                },
              }],
              edges: current.edges,
            }))
          setSelected(id)
          setExtraSelected([])
          if (props.onToast !== undefined) props.onToast(T.mergeDone)
          if (typeof props.onRefresh === 'function') props.onRefresh()
        } catch (error) {
          if (props.onToast !== undefined) props.onToast(`${T.mergeFailed}：${error?.message ?? error}`)
        } finally {
          setMerging(false)
        }
      }

      function commitText(id, text) {
        setDoc((current) => ({
          nodes: current.nodes.map((node) => (node.id === id ? { ...node, text } : node)),
          edges: current.edges,
        }))
      }

      function duplicateNode(id) {
        const source = docRef.current.nodes.find((node) => node.id === id)
        if (source === undefined) return
        const copy = {
          ...source,
          id: `${source.type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          x: source.x + 32,
          y: source.y + 32,
          // 复制出来的生成器不能继承 jobId，否则会把同一个任务的结果再认领一遍；
          // 花费也归零——这个副本还没花过钱，别把源节点的账挂过来
          ...(source.type === 'generator' ? { hfsy: { ...source.hfsy, jobId: '', jobIds: [], error: '', spent: [], lastRun: null, lastRuns: null } } : {}),
        }
        setDoc((current) => ({ nodes: [...current.nodes, copy], edges: current.edges }))
        setSelected(copy.id)
      }

      function duplicateSelected() {
        duplicateNode(selected)
      }

      const zoomAt = (px, py, factor) => {
        setCam((current) => {
          const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, current.z * factor))
          const k = next / current.z
          return { x: px - (px - current.x) * k, y: py - (py - current.y) * k, z: next }
        })
      }

      const zoomCenter = (factor) => {
        const host = hostRef.current
        const rect = host === null ? { width: 800, height: 600 } : host.getBoundingClientRect()
        zoomAt(rect.width / 2, rect.height / 2, factor)
      }

      const fitToContent = () => {
        const host = hostRef.current
        if (host === null || doc.nodes.length === 0) return
        const rect = host.getBoundingClientRect()
        const minX = Math.min(...doc.nodes.map((node) => node.x))
        const minY = Math.min(...doc.nodes.map((node) => node.y))
        const maxX = Math.max(...doc.nodes.map((node) => node.x + node.width))
        const maxY = Math.max(...doc.nodes.map((node) => node.y + node.height))
        const spanX = Math.max(1, maxX - minX)
        const spanY = Math.max(1, maxY - minY)
        const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min((rect.width - 120) / spanX, (rect.height - 120) / spanY, 1)))
        setCam({
          x: (rect.width - spanX * z) / 2 - minX * z,
          y: (rect.height - spanY * z) / 2 - minY * z,
          z,
        })
      }

      const onBackgroundDown = (event) => {
        if (event.button !== 0) return
        if (event.target instanceof Element && event.target.closest('.hs-node') !== null) return
        const host = hostRef.current
        if (host === null) return
        closeMenu()
        host.setPointerCapture(event.pointerId)
        setPanning(true)
        setSelected('')
        const start = { px: event.clientX, py: event.clientY, x: camRef.current.x, y: camRef.current.y }
        const move = (moveEvent) => {
          setCam({ x: start.x + (moveEvent.clientX - start.px), y: start.y + (moveEvent.clientY - start.py), z: camRef.current.z })
        }
        const up = () => {
          setPanning(false)
          host.removeEventListener('pointermove', move)
          host.removeEventListener('pointerup', up)
          host.removeEventListener('pointercancel', up)
        }
        host.addEventListener('pointermove', move)
        host.addEventListener('pointerup', up)
        host.addEventListener('pointercancel', up)
      }

      const closeMenu = () => {
        setMenu(null)
        setSubMenu(null)
        setLinking(null)
      }

      /** 右键：空白处出「新建」菜单，节点上出节点菜单。 */
      const onContextMenu = (event) => {
        event.preventDefault()
        const host = hostRef.current
        if (host === null) return
        setLinking(null)
        const rect = host.getBoundingClientRect()
        const x = event.clientX - rect.left
        const y = event.clientY - rect.top
        const nodeEl = event.target instanceof Element ? event.target.closest('[data-node-id]') : null
        const nodeId = nodeEl?.getAttribute('data-node-id') ?? ''
        if (nodeId !== '') {
          setSelected(nodeId)
          setSubMenu(null)
          setMenu({ kind: 'node', nodeId, x, y })
          return
        }
        setSubMenu(null)
        setMenu({ kind: 'bg', x, y, world: worldAt(event.clientX, event.clientY) })
      }

      /** 一条连线的三次贝塞尔：从源节点右侧中点拉到目标节点左侧中点。 */
      const edgeGeometry = (a, b) => {
        const x1 = a.x + a.width
        const y1 = a.y + a.height / 2
        const x2 = b.x
        const y2 = b.y + b.height / 2
        const dx = Math.max(48, Math.abs(x2 - x1) * 0.4)
        return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
      }

      /** 顺着连线找上游节点：图片当参考图，提示词节点当提示词。 */
      const upstreamOf = (node) => {
        const byId = new Map(doc.nodes.map((item) => [item.id, item]))
        return (doc.edges ?? [])
          .filter((edge) => edge.to === node.id)
          .map((edge) => byId.get(edge.from))
          .filter((item) => item !== undefined)
      }

      /**
       * 合成节点的输入：按连线顺序排好的上游视频节点（穿过上传节点，按节点去重）。
       * edges 数组顺序就是合成顺序 —— 卡片上的 ↑ ↓ 也是改这个顺序。
       */
      const toolVideoSources = (node, depth = 0, out = []) => {
        if (depth > 6 || node === undefined || node === null) return out
        for (const item of upstreamOf(node)) {
          if (isUploadNode(item)) {
            toolVideoSources(item, depth + 1, out)
            continue
          }
          if (mediaKindOf(item, depth + 1) !== 'video') continue
          if (!out.some((existing) => existing.id === item.id)) out.push(item)
        }
        return out
      }

      /** 调换两条入边在 edges 里的位置：合成顺序就是这个数组顺序。 */
      const moveToolInput = (node, index, delta) => {
        setDoc((current) => {
          const slots = []
          current.edges.forEach((edge, position) => { if (edge.to === node.id) slots.push(position) })
          const target = index + delta
          if (index < 0 || target < 0 || index >= slots.length || target >= slots.length) return current
          const edges = [...current.edges]
          const [a, b] = [slots[index], slots[target]]
          const swap = edges[a]
          edges[a] = edges[b]
          edges[b] = swap
          return { nodes: current.nodes, edges }
        })
      }

      /**
       * 把一个输入从合成里摘掉：直连的删那条边；
       * 中间挂了上传节点的，把上传节点那两条边一起摘掉，顺便清掉不再用的孤儿节点。
       */
      const detachToolInput = (node, source) => {
        setDoc((current) => {
          const byId = new Map(current.nodes.map((item) => [item.id, item]))
          const edges = current.edges.filter((edge) => {
            if (edge.from === source.id && edge.to === node.id) return false
            const to = byId.get(edge.to)
            const from = byId.get(edge.from)
            if (edge.from === source.id && to !== undefined && isUploadNode(to)
              && current.edges.some((next) => next.from === to.id && next.to === node.id)) return false
            if (edge.to === node.id && from !== undefined && isUploadNode(from)
              && current.edges.some((prev) => prev.from === source.id && prev.to === from.id)) return false
            return true
          })
          const used = new Set()
          for (const edge of edges) { used.add(edge.from); used.add(edge.to) }
          return { nodes: current.nodes.filter((item) => !isUploadNode(item) || used.has(item.id)), edges }
        })
      }

      /**
       * 合成节点跑一次：上游视频按顺序交给宿主的 /merge（转场在宿主用 ffmpeg 做）。
       * 这是唯一的多入工具：其它工具还是「就近取一个素材」。
       */
      const runCompose = async (node, meta, spec) => {
        const sources = toolVideoSources(node)
        const ready = sources.filter((item) => outputRelOf(item) !== '')
        const waiting = sources.length - ready.length
        const limit = Number(spec?.multi) || 20
        if (ready.length < 2) {
          patchNode(node.id, { error: waiting > 0 ? T.composePending : T.composeNeedTwo })
          return
        }
        if (ready.length > limit) {
          patchNode(node.id, { error: T.composeTooMany })
          return
        }
        const params = meta.params ?? {}
        // 同 runTool：先登记在飞请求，再标运行中；跑法也走后台任务
        const controller = new AbortController()
        toolAborts.current[node.id] = controller
        // 同 runTool：运行号先落盘，响应丢了还能反查任务
        const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        patchNode(node.id, {
          status: 'running',
          error: '',
          startedAt: Date.now(),
          elapsedMs: 0,
          submitting: true,
          toolJobId: '',
          toolRunId: runId,
          // 重跑一次就重新开始数「找不到」的时间
          jobMissingAt: 0,
          canceled: false,
          confirmCancel: false,
          canceling: false,
        })
        try {
          const result = await api('/merge', {
            method: 'POST',
            signal: controller.signal,
            body: {
              rels: ready.map((item) => outputRelOf(item)),
              transition: String(params.transition ?? ''),
              cross: Number(params.cross) || 0.5,
              resolution: String(params.resolution ?? 'first'),
              fps: 30,
              background: true,
              runId,
              prompt: `合成 ${ready.length} 段`,
            },
          })
          const jobId = typeof result?.jobId === 'string' ? result.jobId : ''
          if (jobId !== '') {
            // 合成可能要几分钟：交给后台任务，节点靠 jobId 认领
            patchNode(node.id, { submitting: false, toolJobId: jobId })
            return
          }
          const entry = result?.entry ?? {}
          patchNode(node.id, {
            status: 'done',
            error: '',
            submitting: false,
            // 同 /tool：优先用宿主记的耗时
            elapsedMs: Number(entry.durationMs) || (Number(meta.startedAt) > 0 ? Date.now() - Number(meta.startedAt) : 0),
            output: {
              rel: String(entry.rel ?? ''),
              kind: 'video',
              parts: [],
              width: Number(entry.width) || 0,
              height: Number(entry.height) || 0,
              duration: Number(entry.duration) || 0,
              bytes: Number(entry.bytes) || 0,
              transition: String(entry.transition ?? ''),
            },
            lastRun: Date.now(),
          })
          if (typeof props.onRefresh === 'function') props.onRefresh()
        } catch (error) {
          if (error?.name === 'AbortError') {
            patchNode(node.id, { status: 'idle', submitting: false, canceled: true, canceling: false })
          } else {
            patchNode(node.id, { status: 'failed', submitting: false, error: String(error?.message ?? error) })
          }
        } finally {
          delete toolAborts.current[node.id]
        }
      }

      /**
       * 角色节点当前代表的角色卡。
       * 优先用「角色」页里的最新卡片（改了描述立刻生效）；卡片被删了就退回节点上存的那份快照，
       * 这样断网 / 宿主还没把 /state 带回来时，画布也画得出来。
       */
      const characterOf = (node) => {
        const meta = node?.hfsy ?? {}
        const cards = Array.isArray(props.characters) ? props.characters : []
        const live = cards.find((item) => item.id === meta.charId)
        const refs = Array.isArray(live?.refs) ? live.refs : (Array.isArray(meta.refs) ? meta.refs : [])
        return {
          id: String(live?.id ?? meta.charId ?? ''),
          name: String(live?.name ?? meta.name ?? ''),
          description: String(live?.description ?? meta.description ?? ''),
          refs: refs.filter((rel) => typeof rel === 'string' && rel !== ''),
          live: live !== undefined,
        }
      }

      /** 角色节点能提供的参考图（它就是靠这几张图保住形象的）。 */
      const characterRefs = (node) => (isCharacterNode(node) ? characterOf(node).refs : [])

      /** 角色卡 → 写进提示词的那一段（格式和宿主 /generate 里的一致，换端看也一样）。 */
      const characterPromptBlock = (cards) => [
        T.characterNoteHead,
        ...cards.map((card) => `- ${card.name}${card.description !== '' ? `: ${card.description}` : ''}${T.characterNoteTail}`),
      ].join('\n')

      /** 节点自己已经落盘的素材路径：'' 表示还没有产出（生成器还在跑 / 工具还没跑）。 */
      const outputRelOf = (node) => {
        if (node === undefined || node === null) return ''
        if (node.type === 'file') return String(node.file ?? '')
        if (node.type === 'generator' || isToolNode(node)) return String(node.hfsy?.output?.rel ?? '')
        return ''
      }

      /**
       * 一个节点会产出的媒体类型：'image' / 'video' / ''（文本 / 提示词 / 类型未知）。
       *
       * 关键点：**按节点声明的类型算，不等它跑完**。
       * 生成器看 hfsy.kind（渲染中的视频节点现在就是视频，线可以先接上）；
       * 工具节点看契约，emits='same' 的工具顺着上游推 —— 上游是视频，4K 出来的就是视频。
       */
      const mediaKindOf = (node, depth = 0) => {
        if (node === undefined || node === null || depth > 8) return ''
        // 角色节点：对外就是「几张参考图」，有图才算素材
        if (isCharacterNode(node)) return characterRefs(node).length > 0 ? 'image' : ''
        // 参考图节点同理：图清单不为空就是一份图片来源
        if (isRefNode(node)) return refImagesOf(node).length > 0 ? 'image' : ''
        if (isToolNode(node)) {
          const rel = outputRelOf(node)
          if (rel !== '') {
            const kind = node.hfsy?.output?.kind
            if (kind === 'video' || kind === 'image') return kind
            return VIDEO_REL.test(rel) ? 'video' : 'image'
          }
          const spec = toolSpec(node.hfsy?.tool)
          if (spec === undefined) return ''
          if (spec.emits !== 'same') return spec.emits
          const source = pickToolInput(node, depth + 1)
          return source?.kind ?? ''
        }
        if (node.type === 'file') {
          const rel = String(node.file ?? '')
          if (VIDEO_REL.test(rel)) return 'video'
          if (IMAGE_REL.test(rel)) return 'image'
          return ''
        }
        if (node.type === 'generator') {
          const output = node.hfsy?.output
          if (output !== null && output !== undefined) {
            if (output.kind === 'video' || output.kind === 'image') return output.kind
            // 老节点 / 手写模板里的 output 可能没带 kind，退回看扩展名
            const rel = String(output.rel ?? '')
            if (rel !== '') return VIDEO_REL.test(rel) ? 'video' : 'image'
          }
          // 还没出结果：按节点自己声明的类型算（渲染中的视频节点不该被当成「不能接」）
          const declared = node.hfsy?.kind
          return declared === 'video' || declared === 'image' ? declared : ''
        }
        return ''
      }

      /** 产出是否已经落盘：false 只代表「先接上了」，下游真要用还得等它跑完。 */
      const mediaReady = (node) => outputRelOf(node) !== ''

      /**
       * 顺着连线找上游素材节点（穿过上传节点），就近优先。
       * 返回 [{ node, kind, rel }]；rel 为空 = 这个素材还没落盘（上游还在生成）。
       */
      const upstreamMediaNodes = (node, depth = 0, out = []) => {
        if (depth > 6 || node === undefined || node === null) return out
        for (const item of upstreamOf(node)) {
          if (isUploadNode(item)) {
            upstreamMediaNodes(item, depth + 1, out)
            continue
          }
          // 角色节点不是一份文件，而是「几张参考图」：按张摊开，下游照常当图片用
          if (isCharacterNode(item)) {
            for (const rel of characterRefs(item)) out.push({ node: item, kind: 'image', rel })
            continue
          }
          // 参考图节点也一样：清单里每张图都是下游的一个参考图
          if (isRefNode(item)) {
            for (const rel of refImagesOf(item)) out.push({ node: item, kind: 'image', rel })
            continue
          }
          const kind = mediaKindOf(item, depth + 1)
          if (kind === '') continue
          out.push({ node: item, kind, rel: outputRelOf(item) })
        }
        return out
      }

      /** 上游挂着的角色卡（穿过上传节点），按 id 去重：提示词里每个角色只写一遍。 */
      const upstreamCharacters = (node, depth = 0, out = []) => {
        if (depth > 6 || node === undefined || node === null) return out
        for (const item of upstreamOf(node)) {
          if (isUploadNode(item)) {
            upstreamCharacters(item, depth + 1, out)
            continue
          }
          if (!isCharacterNode(item)) continue
          const card = characterOf(item)
          if (card.id === '' && card.refs.length === 0) continue
          if (card.id !== '' && out.some((existing) => existing.id === card.id)) continue
          out.push(card)
        }
        return out
      }

      /**
       * 工具节点吃哪一个上游：就近取第一个本工具认的素材类型。
       * rel 为空表示素材还没落盘 —— 那和「没接线」是两回事，提示要分开。
       */
      const pickToolInput = (node, depth = 0) => {
        if (node === undefined || node === null) return undefined
        const accepts = toolSpec(node.hfsy?.tool)?.accepts ?? ['image', 'video']
        const candidates = upstreamMediaNodes(node, depth).filter((item) => accepts.includes(item.kind))
        return candidates.find((item) => item.rel !== '') ?? candidates[0]
      }

      /**
       * 上游素材分两桶：图片进 refs，视频进 videos。
       * 视频能不能真的当参考，取决于目标节点的模型吃不吃参考视频（见 linkBlocked）。
       * 还没落盘的素材不进桶 —— 提交前会被当成「缺素材」，见 runGenerator。
       */
      const upstreamMedia = (node) => {
        const images = []
        const videos = []
        for (const item of upstreamMediaNodes(node)) {
          if (item.rel === '') continue
          if (item.kind === 'video') {
            if (!videos.includes(item.rel)) videos.push(item.rel)
          } else if (!images.includes(item.rel)) {
            images.push(item.rel)
          }
        }
        return { images, videos }
      }

      /** 本节点上游的上传节点（勾了「上传参考图到中转」才会有）。 */
      const upstreamUpload = (node) => upstreamOf(node).find((item) => isUploadNode(item))

      /**
       * 这条线能不能接：上游视频 → 只吃图片的节点，或上游视频 → 不支持参考视频的模型，
       * 都直接拒绝。返回 '' 表示放行，否则是要弹给用户的原因。
       *
       * 只看**类型**，不看上游跑到哪一步：视频节点还在渲染时也能先连上，
       * 真正缺素材的报错留到点「生成 / 运行」的时候说，而不是在连线的这一下就拦死。
       */
      const linkBlocked = (from, to) => {
        if (to === undefined || to === null) return ''
        // 角色节点是数据源：不接输入，只能往下游喂
        if (isCharacterNode(to)) return T.characterNoInput
        // 参考图节点同样是数据源
        if (isRefNode(to)) return T.refNoInput
        if (isCharacterNode(from)) {
          if (isUploadNode(to)) return ''
          if (to.type !== 'generator') return T.characterOnlyGen
          return characterRefs(from).length > 0 ? '' : T.characterNoRefsLink
        }
        // 上传节点：只接媒体、只连生成器
        if (isUploadNode(to)) {
          if (isUploadNode(from)) return T.uploadNoUpload
          return mediaKindOf(from) === '' ? T.uploadNoMedia : ''
        }
        if (isUploadNode(from) && to.type !== 'generator') return T.uploadOnlyGen
        // 工具节点：按契约认类型（插帧只吃视频、拆分只吃图），不看上游跑没跑完
        if (isToolNode(to)) {
          const kind = mediaKindOf(from)
          if (kind === '') return T.toolNoInput
          const accepts = toolSpec(to.hfsy?.tool)?.accepts ?? ['image', 'video']
          if (accepts.includes(kind)) return ''
          return accepts.includes('image') ? T.toolNeedsImage : T.toolNeedsVideo
        }
        if (to.type !== 'generator') return ''
        const media = mediaKindOf(from)
        if (media !== 'video') return ''
        const kind = to.hfsy?.kind === 'video' ? 'video' : 'image'
        if (kind !== 'video') return T.linkVideoToImage
        const caps = videoCapsOf(props.limits, props.specs, effectiveModel('video', to.hfsy))
        if (caps === undefined) return ''
        if (videoRefLimit(caps) <= 0) {
          return `${effectiveModel('video', to.hfsy) || T.video} ${T.linkNoVideo}`
        }
        return ''
      }

      const upstreamPrompt = (node) => {
        for (const item of upstreamOf(node)) {
          if (item.type !== 'prompt') continue
          const text = String(item.hfsy?.output ?? '').trim() || String(item.hfsy?.input ?? '').trim()
          if (text !== '') return text
        }
        return ''
      }

      const removeEdge = (id) => {
        setDoc((current) => ({ nodes: current.nodes, edges: current.edges.filter((edge) => edge.id !== id) }))
      }

      /** 从节点右侧的端口拖出一条线，松手落在哪个节点就连到哪。 */
      const startLink = (node, event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        event.preventDefault()
        const from = worldAt(event.clientX, event.clientY)
        setLinking({ from: node.id, x: from.x, y: from.y })
        const move = (moveEvent) => {
          const point = worldAt(moveEvent.clientX, moveEvent.clientY)
          setLinking({ from: node.id, x: point.x, y: point.y })
        }
        const up = (upEvent) => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          const target = document.elementFromPoint?.(upEvent.clientX, upEvent.clientY)
          const targetId = target?.closest?.('[data-node-id]')?.getAttribute('data-node-id') ?? ''
          if (targetId !== '' && targetId !== node.id) {
            setLinking(null)
            const targetNode = docRef.current.nodes.find((item) => item.id === targetId)
            const blocked = linkBlocked(node, targetNode)
            if (blocked !== '') {
              if (props.onToast !== undefined) props.onToast(blocked)
              return
            }
            linkMedia(node, targetNode)
            return
          }
          if (targetId === node.id) {
            setLinking(null)
            return
          }
          // 松手在空白处：就地弹「新建」菜单，建完自动连回源节点；虚线先留着当提示
          const host = hostRef.current
          if (host === null) {
            setLinking(null)
            return
          }
          const rect = host.getBoundingClientRect()
          setSubMenu(null)
          setMenu({
            kind: 'bg',
            x: upEvent.clientX - rect.left,
            y: upEvent.clientY - rect.top,
            world: worldAt(upEvent.clientX, upEvent.clientY),
            linkFrom: node.id,
          })
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }

      const onNodeDown = (node, event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        // Shift + 点击 = 多选（合并分镜要用），这一下不拖动节点
        if (event.shiftKey === true) {
          setExtraSelected((current) => (current.includes(node.id)
            ? current.filter((id) => id !== node.id)
            : [...current, node.id]))
          return
        }
        const host = hostRef.current
        if (host === null) return
        setSelected(node.id)
        if (extraSelected.length > 0) setExtraSelected([])
        host.setPointerCapture(event.pointerId)
        const zoom = camRef.current.z
        const start = { px: event.clientX, py: event.clientY, x: node.x, y: node.y }
        const move = (moveEvent) => {
          const dx = (moveEvent.clientX - start.px) / zoom
          const dy = (moveEvent.clientY - start.py) / zoom
          setDoc((current) => ({
            nodes: current.nodes.map((item) => (item.id === node.id ? { ...item, x: start.x + dx, y: start.y + dy } : item)),
            edges: current.edges,
          }))
        }
        const up = () => {
          host.removeEventListener('pointermove', move)
          host.removeEventListener('pointerup', up)
          host.removeEventListener('pointercancel', up)
        }
        host.addEventListener('pointermove', move)
        host.addEventListener('pointerup', up)
        host.addEventListener('pointercancel', up)
      }

      /** 节点最小尺寸：生成器节点还得放得下预览带，别拖到图都看不见。 */
      const minNodeSize = (node) => (node?.type === 'generator'
        ? { width: 280, height: nodeFloorHeight('generator', node.hfsy) }
        : { width: 160, height: 96 })

      /**
       * 拖右下角改节点大小：文字区在卡片里是 flex:1，节点一变高输入框就跟着变高，
       * 不用单独给 textarea 记高度。松手后尺寸就落在 node.width / height 上，跟画布一起存。
       */
      const startResize = (node, event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        event.preventDefault()
        const zoom = camRef.current.z > 0 ? camRef.current.z : 1
        const floor = minNodeSize(node)
        const start = {
          px: event.clientX,
          py: event.clientY,
          width: Number(node.width) || floor.width,
          height: Number(node.height) || floor.height,
        }
        const move = (moveEvent) => {
          const width = Math.max(floor.width, Math.round(start.width + (moveEvent.clientX - start.px) / zoom))
          const height = Math.max(floor.height, Math.round(start.height + (moveEvent.clientY - start.py) / zoom))
          setDoc((current) => ({
            nodes: current.nodes.map((item) => (item.id === node.id ? { ...item, width, height } : item)),
            edges: current.edges,
          }))
        }
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          window.removeEventListener('pointercancel', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
        window.addEventListener('pointercancel', up)
      }

      const openNode = (node) => {
        const meta = node.hfsy ?? {}
        props.onOpen({
          rel: node.file,
          file: node.file.split('/').pop(),
          kind: meta.kind === 'video' ? 'video' : 'image',
          prompt: meta.prompt ?? '',
          model: meta.model ?? '',
        })
      }

      const removeNode = (node) => {
        // 删上传节点：素材重新直连下游，并把下游的勾去掉，别留个空勾
        if (isUploadNode(node)) {
          const sources = upstreamOf(node)
          const targets = (docRef.current.edges ?? []).filter((edge) => edge.from === node.id).map((edge) => edge.to)
          setDoc((current) => {
            let edges = current.edges.filter((edge) => edge.from !== node.id && edge.to !== node.id)
            for (const toId of targets) {
              for (const item of sources) {
                if (!edges.some((edge) => edge.from === item.id && edge.to === toId)) {
                  edges = [...edges, { id: newId('edge'), from: item.id, to: toId }]
                }
              }
            }
            return { nodes: current.nodes.filter((item) => item.id !== node.id), edges }
          })
          for (const toId of targets) {
            const target = docRef.current.nodes.find((item) => item.id === toId)
            if (target?.type === 'generator') patchNode(toId, { viaUpload: false })
          }
          if (selected === node.id) setSelected('')
          return
        }
        setDoc((current) => ({ nodes: current.nodes.filter((item) => item.id !== node.id), edges: current.edges.filter((edge) => edge.from !== node.id && edge.to !== node.id) }))
        if (selected === node.id) setSelected('')
      }

      /*
       * 宿主的任务表只在内存里（重启就清空），所以画布上存下来的 jobId 有两种命运：
       * 刚提交的（几十秒内）还在等 /state 回填；老的就是永远等不到的死任务。
       * 用提交时间区分，别让节点一直挂「已提交，等状态…」。
       */

      /** true = 肯定过期了，false = 还新鲜，undefined = 老画布没记提交时间。 */
      const staleSince = (meta) => {
        const at = Number(meta?.submittedAt ?? meta?.statusAt)
        if (!Number.isFinite(at) || at <= 0) return undefined
        return Date.now() - at > JOB_STALE_MS
      }

      const hasOutput = (meta) => meta?.output !== undefined && meta.output !== null

      const statusLabel = (job, meta) => {
        if (job === undefined) {
          if (meta?.submitting === true) return staleSince(meta) === true ? T.jobLost : T.submitting
          if (typeof meta?.jobId !== 'string' || meta.jobId === '') return ''
          /*
           * 刚点完生成、轮询还没把这个任务带回来：这时候节点上还挂着上一次的产出，
           * 不能再报「完成」，否则看起来像根本没在跑。
           */
          if (staleSince(meta) === false) return T.submitted
          // 已经有产出了：任务早就跑完了，只是重启后任务表里查不到它
          if (hasOutput(meta)) return `${T.nodeDone}${elapsedSuffix(meta.elapsedMs)}`
          return T.jobLost
        }
        // 宿主每一步都会写 phase（请求中转 / 下载第 1/2 张 / 视频渲染中…），直接用
        const phase = typeof job.phase === 'string' ? job.phase : ''
        const elapsed = Number(job.elapsedMs)
        const clock = elapsed > 0 ? elapsedSuffix(elapsed) : elapsedSuffix(meta.elapsedMs)
        if (job.status === 'queued') return `${phase || T.nodeQueued}${clock}`
        if (job.status === 'running') return `${phase || T.nodeRunning}${clock}`
        if (job.status === 'failed') return `${phase || T.nodeFailed}${clock}`
        if (job.status === 'cancelled') return `${phase || T.nodeCancelled}${clock}`
        return `${T.nodeDone}${clock}`
      }

      /** 进度条只分四种态：空闲 / 跑着（滑动）/ 成功（满格）/ 失败（红满格）。 */
      const barState = (job, meta) => {
        if (job === undefined) {
          if (meta?.submitting === true) return staleSince(meta) === true ? 'failed' : 'running'
          if (typeof meta?.jobId !== 'string' || meta.jobId === '') return 'idle'
          // 同上：刚提交、任务还没出现在轮询结果里，进度条也要走「进行中」
          if (staleSince(meta) === false) return 'running'
          if (hasOutput(meta)) return 'done'
          return 'failed'
        }
        if (job.status === 'queued' || job.status === 'running') return 'running'
        if (job.status === 'succeeded' || job.status === 'done') return 'done'
        if (job.status === 'failed' || job.status === 'cancelled') return 'failed'
        return 'idle'
      }

      /** 节点上「真正会用的模型」：自己选过就用自己选的，跟随队列时按宿主的取法回落。 */
      const effectiveModel = (kind, meta) => {
        const pool = (kind === 'video' ? props.models?.video : props.models?.image) ?? []
        if (typeof meta?.model === 'string' && meta.model !== '') return meta.model
        const queue = (kind === 'video' ? props.queues?.video : props.queues?.image) ?? []
        return queue.find((id) => pool.includes(id)) ?? pool[0] ?? ''
      }

      /** 并行配置：开了就是一张模型清单，没开就还是单个 model。 */
      const parallelOf = (meta) => {
        const raw = meta?.parallel
        return {
          on: raw?.on === true,
          models: Array.isArray(raw?.models) ? raw.models.map((item) => String(item ?? '')).filter((item) => item !== '') : [],
        }
      }

      /** 这次点生成要跑哪几个模型：并行开着按清单，否则就是单个模型。 */
      const generatorModels = (meta, kind) => {
        const single = effectiveModel(kind, meta)
        const parallel = parallelOf(meta)
        if (!parallel.on) return single === '' ? [] : [single]
        const list = [...new Set(parallel.models)]
        return list.length === 0 ? (single === '' ? [] : [single]) : list
      }

      /** 节点上记的任务号：并行会有一串，老节点只有一个 jobId。 */

      /** 成品节点这一件花了多少：优先查历史条目（带真实模型 / 时长），查不到退回节点自己记的。 */
      const historyById = new Map((props.history ?? []).map((entry) => [entry.id, entry]))
      const costOfFileNode = (node) => {
        const meta = node.hfsy ?? {}
        const entry = historyById.get(meta.historyId)
        const kind = (entry?.kind ?? meta.kind) === 'video' ? 'video' : 'image'
        const model = entry?.model ?? meta.model ?? ''
        const item = priceOfModel(props.pricing, model)
        const seconds = Number(entry?.duration ?? meta.duration) || 0
        const units = billingUnits(item, kind, seconds, 1)
        return runCost(props.pricing, { model, kind, units })
      }

      /**
       * 上游原文 vs 现在这份：返回 [{text, changed}]，只把「真正改过」的字标出来。
       * 先削掉公共前后缀（绝大多数编辑都在两端），剩下的用 LCS 对齐，对不上的才是改的。
       */
      const diffSegments = (before, after) => {
        if (typeof before !== 'string' || before === '' || before === after) return []
        const a = [...before]
        const b = [...after]
        let head = 0
        while (head < a.length && head < b.length && a[head] === b[head]) head += 1
        let tail = 0
        while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
        const coreA = a.slice(head, a.length - tail)
        const coreB = b.slice(head, b.length - tail)
        const segments = []
        const push = (text, changed) => {
          if (text === '') return
          const last = segments[segments.length - 1]
          if (last !== undefined && last.changed === changed) last.text += text
          else segments.push({ text, changed })
        }
        push(a.slice(0, head).join(''), false)
        // 太长就不做 LCS 了（几万字会把一帧算卡），整段标成改过
        const tooLong = coreA.length * coreB.length > 200_000
        if (coreA.length === 0 || coreB.length === 0 || tooLong) {
          push(coreB.join(''), true)
        } else {
          const cols = coreB.length + 1
          const table = new Uint16Array((coreA.length + 1) * cols)
          for (let i = coreA.length - 1; i >= 0; i -= 1) {
            for (let j = coreB.length - 1; j >= 0; j -= 1) {
              table[i * cols + j] = coreA[i] === coreB[j]
                ? table[(i + 1) * cols + (j + 1)] + 1
                : Math.max(table[(i + 1) * cols + j], table[i * cols + (j + 1)])
            }
          }
          let i = 0
          let j = 0
          while (i < coreA.length && j < coreB.length) {
            if (coreA[i] === coreB[j]) {
              push(coreB[j], false)
              i += 1
              j += 1
            } else if (table[(i + 1) * cols + j] >= table[i * cols + (j + 1)]) {
              // 上游有、这份没有：删掉的字没东西可标
              i += 1
            } else {
              push(coreB[j], true)
              j += 1
            }
          }
          while (j < coreB.length) {
            push(coreB[j], true)
            j += 1
          }
        }
        push(a.slice(a.length - tail).join(''), false)
        return segments
      }

      /** 生图 / 视频节点：参数自带，点一次就提交一次任务。 */
      const renderGenerator = (node, meta) => {
        const kind = meta.kind === 'video' ? 'video' : 'image'
        const pool = (kind === 'video' ? props.models?.video : props.models?.image) ?? []
        const job = (props.jobs ?? []).find((item) => item.id === meta.jobId)
        // 并行时一个节点挂着好几个任务：进度和状态按整批算
        const parallel = parallelOf(meta)
        const plannedModels = generatorModels(meta, kind)
        const jobIds = generatorJobIds(meta)
        const batchJobs = jobIds.map((id) => (props.jobs ?? []).find((item) => item.id === id)).filter((item) => item !== undefined)
        const settledCount = batchJobs.filter((item) => item.status === 'succeeded' || item.status === 'done' || item.status === 'failed' || item.status === 'cancelled').length
        const queuedCount = batchJobs.filter((item) => item.status === 'queued').length
        const multi = jobIds.length > 1
        const jobId = typeof meta.jobId === 'string' ? meta.jobId : ''
        const jobLive = job !== undefined
          ? (job.status === 'running' || job.status === 'queued')
          : batchJobs.some((item) => item.status === 'running' || item.status === 'queued')
        /*
         * 点完「生成」到拿到 jobId 之间也有反馈，否则按钮像没反应；
         * 拿到 jobId 之后、轮询还没把任务带回来这段也算在跑——不然第二次点就重复提交了。
         */
        const pending = meta.submitting === true
          || (jobId !== '' && job === undefined && staleSince(meta) === false)
        const busy = pending || jobLive
        const stop = (event) => event.stopPropagation()
        const output = meta.output ?? null
        const upstream = upstreamOf(node)
        /*
         * 上游提示词直接铺进输入框当「可编辑内容」，而不是占位符：
         * 占位符看不见也改不动，用户只会以为节点坏了。改一个字就落到节点自己身上
         * （meta.prompt 非空 = 不再跟随上游），想退回跟随点那行小字「恢复跟随上游」。
         */
        const upstreamText = upstreamPrompt(node)
        const ownPrompt = String(meta.prompt ?? '')
        const followsUpstream = ownPrompt.trim() === ''
        const inherited = followsUpstream ? upstreamText : ''
        const promptText = followsUpstream ? upstreamText : ownPrompt
        // 上游素材分图片 / 视频两桶，这里和提交时用的是同一份口径
        const media = upstreamMedia(node)
        // 已经接上但还没出结果的素材：不是「没接线」，节点上要分开说
        const pendingUpstream = upstreamMediaNodes(node).filter((item) => item.rel === '')
        // 上游挂着的角色卡：参考图会进 refs，外貌描述会被拼进提示词
        const cast = upstreamCharacters(node)
        const caps = kind === 'video' ? videoCapsOf(props.limits, props.specs, effectiveModel('video', meta)) : undefined
        const refs = media.images.slice(0, Math.min(4, caps?.images?.max ?? 4))
        const videoRefs = kind === 'video' ? media.videos.slice(0, videoRefLimit(caps)) : []
        // 提交失败看 meta.error，任务本身失败看 job.error
        const shownError = meta.error !== undefined && meta.error !== ''
          ? meta.error
          : (job?.status === 'failed' ? String(job.error ?? '') || T.nodeFailed : '')

        /* ---- 花费：单价按当前参数算预计，实付看真正跑出来的产出 ---- */
        const activeModel = effectiveModel(kind, meta)
        // 中转文档里认出来的硬约束：时长区间 / 分辨率 / 至少要几张图 / 提示词上限
        const spec = specOf(props.specs, activeModel)
        const needImages = Number(spec?.images?.min ?? 0)
        const missingImages = needImages > 0 && refs.length < needImages
        // 视频模型吃不吃参考视频：直接标在节点上，免得连了线才发现不支持
        const videoCapText = kind !== 'video' || caps === undefined
          ? ''
          : (videoRefLimit(caps) > 0 ? ` \u00b7 ${T.videoRefsMax}${Number.isFinite(videoRefLimit(caps)) ? videoRefLimit(caps) : ''}` : ` \u00b7 ${T.noVideoRefs}`)
        const constraint = `${specHint(spec)}${videoCapText}`
        // 旧宿主没有 limits.videoDuration / specs，时长只能退回 1~30：在节点上说清楚
        const staleLimits = kind === 'video' && props.limits?.videoDuration === undefined
        const priceItem = priceOfModel(props.pricing, activeModel)
        const planCount = Number(meta.count) || 1
        // 并行时预计花费要把清单里每个模型都算上，不能只报第一个
        const estimates = plannedModels.map((model) => {
          const item = priceOfModel(props.pricing, model)
          if (item === undefined) return null
          return item.price * billingUnits(item, kind, clampDurationTo(props.limits, model, meta.duration), planCount)
        })
        const estimateText = estimates.some((value) => value === null) || estimates.length === 0
          ? ''
          : `${T.estimate} ${moneyText(props.pricing, estimates.reduce((sum, value) => sum + value, 0))}`
        const buckets = Array.isArray(meta.spent) ? meta.spent : []
        // 并行时「本次」是几个模型各算一笔，加起来；老节点退回单个 lastRun
        const lastRuns = Array.isArray(meta.lastRuns) ? meta.lastRuns : (meta.lastRun ? [meta.lastRun] : [])
        const lastCost = lastRuns.length === 0 ? null : spentTotal(props.pricing, lastRuns)
        const lastCostTitle = lastRuns
          .map((run) => costBreakdown(props.pricing, runCost(props.pricing, run)))
          .filter((text) => text !== '')
          .join(' + ')
        const total = spentTotal(props.pricing, buckets)
        // 只跑过一次时「本次」就等于「累计」，重复念一遍没意义
        const onceOnly = lastRuns.length > 0
          && buckets.length === lastRuns.length
          && lastRuns.every((run) => buckets.some((bucket) => bucket.model === run.model
            && bucket.kind === run.kind && Number(bucket.units) === Number(run.units)))
        // 并行时状态条说的是「整批」：几个跑完 / 几个还在排队
        const statusText = multi
          ? (busy
            ? `${T.nodeRunning} ${settledCount}/${jobIds.length}${queuedCount > 0 ? ` \u00b7 ${T.parallelQueued} ${queuedCount}` : ''}`
            : (settledCount >= jobIds.length
              ? `${T.nodeDone} ${settledCount}/${jobIds.length}`
              : statusLabel(job, meta)))
          : statusLabel(job, meta)
        const bar = multi
          ? (settledCount >= jobIds.length && !pending ? (batchJobs.some((item) => item.status === 'succeeded' || item.status === 'done') ? 'done' : 'failed') : (busy ? 'running' : barState(job, meta)))
          : barState(job, meta)
        // 只有「有上游原文、且自己改过」时才逐字比对，标出真正动过的那几个字
        const marks = !followsUpstream && upstreamText !== '' ? diffSegments(upstreamText, ownPrompt) : []
        const markBg = typeof props.promptBg === 'string' ? props.promptBg : ''
        return h('div', { className: 'hs-gen' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, kind === 'video' ? T.video : T.image),
            h('span', {
              className: 'hs-gen-state',
              'data-state': bar === 'running' ? 'running' : bar === 'failed' ? 'failed' : bar === 'done' ? 'succeeded' : 'idle',
              // 状态条只有一行，长解释放 title
              title: statusText === T.jobLost ? T.jobLostHint : statusText,
            }, statusText),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),

          h('div', { className: 'hs-gen-bar', 'data-state': barState(job, meta) }),

          output === null
            ? null
            : h('div', {
              className: 'hs-gen-out',
              // 正在跑新一版：旧图压暗，跑完被新图顶掉
              'data-busy': String(busy),
              onPointerDown: stop,
              onMouseEnter: playPreview,
              onMouseLeave: pausePreview,
              onClick: (event) => {
                event.stopPropagation()
                props.onOpen({
                  rel: output.rel,
                  file: String(output.rel).split('/').pop(),
                  kind: output.kind === 'video' ? 'video' : 'image',
                  prompt: output.prompt ?? '',
                  model: output.model ?? '',
                })
              },
            },
            output.kind === 'video'
              ? h('video', {
                src: fileSrc(output.rel),
                muted: true,
                loop: true,
                playsInline: true,
                preload: 'metadata',
                onLoadedMetadata: showFirstFrame,
              })
              : h('img', { src: fileSrc(output.rel), alt: output.prompt ?? '', draggable: false })),

          /* 输入框 + 背后的高亮层：改过的字铺底色，其他字保持原样 */
          h('div', { className: 'hs-gen-wrap' },
            marks.length === 0
              ? null
              : h('div', { className: 'hs-gen-hl', 'aria-hidden': 'true' },
                marks.map((segment, index) => (segment.changed
                  ? h('mark', {
                    key: index,
                    className: 'hs-gen-mark',
                    ...(markBg !== '' ? { style: { background: markBg } } : {}),
                  }, segment.text)
                  : segment.text))),
            h('textarea', {
              className: 'hs-gen-text',
              value: promptText,
              // 跟着上游走时描虚线边 + 蓝字；自己改过的按字标底色，两者一眼能分清
              'data-inherited': String(inherited !== ''),
              'data-own': String(!followsUpstream),
              title: inherited !== '' ? T.promptInheritedHint : '',
              placeholder: T.promptPlaceholder,
              spellCheck: false,
              onPointerDown: stop,
              onChange: (event) => patchNode(node.id, { prompt: event.target.value }),
              // 滚动时把背后的高亮层一起滚，否则长提示词会错位
              onScroll: (event) => {
                const layer = event.currentTarget?.previousElementSibling
                if (layer !== null && layer !== undefined) layer.scrollTop = event.currentTarget.scrollTop
              },
            }),
            /* 抓手就在提示词框右下角：往下拖，输入框跟着变高（节点一起长） */
            h('div', {
              className: 'hs-grip',
              title: T.resizeHint,
              'aria-hidden': 'true',
              onPointerDown: (event) => startResize(node, event),
            })),

          upstream.length === 0
            ? null
            : h('div', { className: 'hs-gen-refs' },
              `${T.upstream} ${upstream.length}`,
              inherited !== '' ? ` \u00b7 ${T.fromPromptNode}` : '',
              refs.length > 0 ? ` \u00b7 ${T.refs} ${refs.length}` : '',
              videoRefs.length > 0 ? ` \u00b7 ${T.refVideos} ${videoRefs.length}` : '',
              // 角色是「谁在这个镜头里」，比张数更重要，排在生成中提示前面
              cast.length > 0 ? ` \u00b7 ${T.characterChip} ${cast.map((item) => item.name || item.id).join(' / ')}` : '',
              // 上游先接上了、但还没跑完：先说明白，别让人以为线没连上
              pendingUpstream.length > 0 ? ` \u00b7 ${T.pendingUpstream} ${pendingUpstream.length}` : '',
              // 自己改过之后还能一键回到「跟随上游」
              !followsUpstream && upstreamText !== ''
                ? h('button', {
                  type: 'button',
                  className: 'hs-gen-reset',
                  title: T.followUpstreamHint,
                  onPointerDown: stop,
                  onClick: (event) => { event.stopPropagation(); patchNode(node.id, { prompt: '' }) },
                }, T.followUpstream)
                : null),

          /* 视频节点独有：把「上传到中转」变成画布上一颗看得见的节点 */
          kind !== 'video'
            ? null
            : h('label', { className: 'hs-gen-check', title: T.viaUploadHint, onPointerDown: stop },
              h('input', {
                type: 'checkbox',
                checked: meta.viaUpload === true,
                onChange: (event) => {
                  event.stopPropagation()
                  if (event.target.checked) attachUpload(node)
                  else detachUpload(node)
                },
              }),
              h('span', null, T.viaUpload),
              upstreamUpload(node) === undefined
                ? null
                : h('span', { className: 'hs-gen-check-state' }, T.viaUploadOn)),

          /* 并行：把同一个提示词一次发给多个模型。真同时跑几个由宿主决定（排队 + 单模型上限 + 限流降级） */
          h('label', { className: 'hs-gen-check', title: T.parallelHint, onPointerDown: stop },
            h('input', {
              type: 'checkbox',
              className: 'hs-parallel-input',
              checked: parallel.on,
              onChange: (event) => {
                event.stopPropagation()
                setParallel(node, kind, meta, event.target.checked, pool)
              },
            }),
            h('span', null, T.parallel),
            parallel.on ? h('span', { className: 'hs-gen-check-state' }, `${plannedModels.length} ${T.parallelCount}`) : null),

          // 开了并行：一个模型一行，加号加一个、减号删一个
          parallel.on
            ? h('div', { className: 'hs-parallel' },
              plannedModels.map((model, index) => h('div', { className: 'hs-gen-row', key: `pm-${index}` },
                h('select', {
                  value: pool.includes(model) ? model : '',
                  onPointerDown: stop,
                  onChange: (event) => setParallelModel(node, index, event.target.value),
                },
                h('option', { value: '' }, T.nodeFollowQueue),
                pool.map((id) => h('option', { key: id, value: id }, modelOptionLabel(props.pricing, id)))),
                h('button', {
                  type: 'button',
                  className: 'hs-parallel-minus',
                  title: T.parallelRemove,
                  disabled: plannedModels.length <= 1,
                  onPointerDown: stop,
                  onClick: (event) => { event.stopPropagation(); removeParallelModel(node, index) },
                }, '\u2212'))),
              h('div', { className: 'hs-parallel-foot' },
                h('button', {
                  type: 'button',
                  className: 'hs-parallel-add',
                  disabled: plannedModels.length >= Math.min(4, Math.max(1, pool.length)),
                  onPointerDown: stop,
                  onClick: (event) => { event.stopPropagation(); addParallelModel(node, kind, pool) },
                }, `+ ${T.parallelAdd}`),
                h('span', { className: 'hs-parallel-hint' }, T.parallelFoot)))
            : null,

          h('div', { className: 'hs-gen-row' },
            // 并行开着就把单个模型下拉藏掉：模型在上面的清单里逐个选
            parallel.on
              ? null
              : h('select', {
                value: pool.includes(meta.model) ? meta.model : '',
                onPointerDown: stop,
                onChange: (event) => {
                  const next = event.target.value
                  const target = next === '' ? (props.queues?.video?.[0] ?? '') : next
                  const range = videoRange(props.limits, target)
                  const current = Number(meta.duration) || range.min
                  patchNode(node.id, kind === 'video'
                    ? { model: next, duration: Math.min(range.max, Math.max(range.min, current)) }
                    : { model: next })
                },
              },
              h('option', { value: '' }, T.nodeFollowQueue),
              pool.map((id) => h('option', { key: id, value: id }, modelOptionLabel(props.pricing, id)))),

            kind === 'video'
              ? h('select', {
                value: String(clampDurationTo(props.limits, effectiveModel(kind, meta), meta.duration)),
                onPointerDown: stop,
                onChange: (event) => patchNode(node.id, { duration: Number(event.target.value) }),
              }, durationChoices(props.limits, effectiveModel(kind, meta), Number(meta.duration) || 5)
                .map((value) => h('option', { key: value, value: String(value) }, `${value}s`)))
              : h('select', {
                value: String(meta.count ?? 1),
                onPointerDown: stop,
                onChange: (event) => patchNode(node.id, { count: Number(event.target.value) }),
              }, [1, 2, 3, 4].map((value) => h('option', { key: value, value: String(value) }, `\u00d7${value}`)))),

          shownError === '' ? null : h('div', { className: 'hs-gen-error' }, shownError),

          /* 中转文档里的硬约束：时长区间 / 需几张图 / 分辨率 / 提示词上限 */
          constraint === ''
            ? (staleLimits ? h('div', { className: 'hs-gen-spec bad' }, T.hostStaleShort) : null)
            : h('div', {
              className: missingImages ? 'hs-gen-spec bad' : 'hs-gen-spec',
              title: spec?.note ?? '',
            }, missingImages ? `${constraint} \u00b7 ${T.refsMissing}` : constraint),

          /* 单价 + 实付：跑过之后「本次」是最近一次任务的产出折价，「累计」是这个节点所有任务 */
          h('div', { className: 'hs-gen-price' },
            h('span', null, `${T.modelPrice} `, h('b', null, unitPriceText(props.pricing, priceItem))),
            lastCost === null
              ? null
              : h('span', {
                className: 'hs-gen-spent',
                title: lastCostTitle === '' ? '' : `${T.thisRun} ${lastCostTitle}`,
              },
                `${T.thisRun} ${lastCost.known ? moneyText(props.pricing, lastCost.amount) : '\u2014'}`,
                total.known && !onceOnly ? ` \u00b7 ${T.totalSpent} ${moneyText(props.pricing, total.amount)}` : '')),

          h('button', {
            type: 'button',
            className: 'hs-gen-run',
            disabled: busy || promptText.trim() === '',
            onPointerDown: stop,
            onClick: (event) => { event.stopPropagation(); void runGenerator(node) },
          }, busy ? T.nodeRunning : (estimateText === '' ? T.nodeRun : `${T.nodeRun} \u00b7 ${estimateText}`)),

          /* 在跑的时候给一条取消：二次确认后才真中止；取消完留一行提示 */
          cancelControls(node, meta, busy, cancelRun, stop))
      }

      /** 优化提示词节点：一句话进，成型的提示词出，可以一键变成生图节点。 */
      const renderPromptNode = (node, meta) => {
        const stop = (event) => event.stopPropagation()
        // 重启后残留的 running 会把按钮永久禁掉：过了时限就当它没在跑
        const running = meta.status === 'running' && staleSince(meta) !== true
        const presets = (props.optimizePresets ?? []).length > 0
          ? props.optimizePresets
          : [{ id: 'general', label: T.presetGeneral, kind: 'image' }]
        return h('div', { className: 'hs-gen' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, T.newPromptNode),
            h('span', { className: 'hs-gen-state' }, meta.model ?? ''),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),

          h('div', { className: 'hs-gen-row' },
            h('select', {
              value: presets.some((item) => item.id === meta.preset) ? meta.preset : 'general',
              onPointerDown: stop,
              onChange: (event) => patchNode(node.id, { preset: event.target.value }),
            }, presets.map((item) => h('option', { key: item.id, value: item.id }, item.label)))),

          h('textarea', {
            className: 'hs-gen-text',
            style: { flex: '0 0 72px' },
            value: meta.input ?? '',
            placeholder: T.promptInput,
            spellCheck: false,
            onPointerDown: stop,
            onChange: (event) => patchNode(node.id, { input: event.target.value }),
          }),

          h('button', {
            type: 'button',
            className: 'hs-gen-run',
            disabled: running || String(meta.input ?? '').trim() === '',
            onPointerDown: stop,
            onClick: (event) => { event.stopPropagation(); void runOptimize(node) },
          }, running ? T.optimizing : T.optimize),

          h('textarea', {
            className: 'hs-gen-text',
            readOnly: true,
            value: meta.output ?? '',
            placeholder: T.promptOutput,
            onPointerDown: stop,
          }),

          meta.output
            ? h('button', {
              type: 'button',
              className: 'hs-gen-link',
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); sendToGenerator(node) },
            }, meta.preset === 'storyboard' && parseStoryboard(meta.output).length > 0
              ? `${T.storyboardSplit} ${parseStoryboard(meta.output).length} ${T.storyboardSplitUnit}`
              : T.sendToImageNode)
            : null,

          meta.error ? h('div', { className: 'hs-gen-error', title: String(meta.error) }, meta.error) : null)
      }

      /** 上传节点：负责在生成时把本地素材换成公网链接，也可以手动点「立即上传」。 */
      const renderUploadNode = (node, meta) => {
        const urls = Array.isArray(meta.urls) ? meta.urls : []
        const videoUrls = Array.isArray(meta.videoUrls) ? meta.videoUrls : []
        const all = [...urls, ...videoUrls]
        // 上游图片重新生成过 → 记的链接对不上了，退回「未上传」
        const current = upstreamMedia(node)
        const hasSources = current.images.length + current.videos.length > 0
        // 上游只是还没跑完：不是没接线，得说清楚，免得以为上传节点坏了
        const waiting = upstreamMediaNodes(node).filter((item) => item.rel === '').length
        const stale = all.length > 0 && hasSources && !sameSources(meta.sources, current)
        const fresh = all.length > 0 && hasSources && !stale
        const running = meta.status === 'running'
        const failed = meta.status === 'failed'
        const state = running ? 'running' : failed ? 'failed' : fresh ? 'done' : 'idle'
        const label = running ? T.uploading : failed ? T.uploadFailed : fresh ? `${T.uploadDone} ${all.length}` : T.uploadIdle
        const short = (url) => {
          const text = String(url).replace(/^https?:\/\//iu, '')
          return text.length > 30 ? `${text.slice(0, 29)}…` : text
        }
        const copy = (url) => {
          void navigator.clipboard?.writeText?.(url).then(() => {
            if (props.onToast !== undefined) props.onToast(T.copied)
          })
        }
        return h('div', { className: 'hs-up' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, T.upload),
            h('span', { className: 'hs-gen-state', 'data-state': state === 'running' ? 'running' : state === 'failed' ? 'failed' : state === 'done' ? 'succeeded' : 'idle' }, label),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: (event) => event.stopPropagation(),
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),
          h('div', { className: 'hs-gen-bar', 'data-state': state === 'failed' ? 'failed' : state === 'running' ? 'running' : state === 'done' ? 'done' : 'idle' }),
          h('div', { className: 'hs-up-body' },
            stale ? h('span', { className: 'hs-up-stale' }, T.uploadStale) : null,
            waiting > 0 && !hasSources ? h('span', { className: 'hs-muted' }, `${T.pendingUpstream} \u00b7 ${waiting}`) : null,
            all.length === 0
              ? h('span', { className: 'hs-muted' }, T.uploadIdleHint)
              : all.map((url, index) => h('button', {
                key: index,
                type: 'button',
                className: 'hs-up-url',
                title: `${T.uploadCopy}\n${url}`,
                onPointerDown: (event) => event.stopPropagation(),
                onClick: (event) => { event.stopPropagation(); copy(url) },
              }, short(url))),
            meta.error === undefined || meta.error === ''
              ? null
              : h('span', { className: 'hs-up-error' }, String(meta.error))),
          h('button', {
            type: 'button',
            className: 'hs-up-go',
            disabled: running,
            onPointerDown: (event) => event.stopPropagation(),
            onClick: (event) => { event.stopPropagation(); void uploadNow(node) },
          }, running ? T.uploading : (fresh ? T.uploadAgain : T.uploadNow)))
      }

      /**
       * 工具节点那行状态：跑着和完成都带用时。
       * 跑着按 startedAt 现算（每秒由 clockTick 推一次），跑完用宿主记的 durationMs。
       */
      const toolStatusLabel = (meta, running, failed, done) => {
        const startedAt = Number(meta.startedAt) || 0
        const elapsed = running
          ? (startedAt > 0 ? Math.max(0, nowMs - startedAt) : 0)
          : Number(meta.elapsedMs) || 0
        if (running) return `${T.toolRunning}${elapsedSuffix(elapsed)}`
        if (failed) return T.toolFailed
        if (done) return `${T.toolDone}${elapsedSuffix(elapsed)}`
        return T.toolIdle
      }

      /**
       * 合成节点：多入单出。卡片上直接管三件事 —— 顺序、衔接方式、输出画幅。
       * 不拆成「拼接节点 + 转场节点」：转场只是同一次合成的一个参数，拆开要多连一次、多跑一次。
       */
      const renderComposeNode = (node, meta) => {
        const params = meta.params ?? {}
        const output = meta.output ?? null
        const running = meta.status === 'running'
        const done = meta.status === 'done' && mediaReady(node)
        const failed = meta.status === 'failed'
        const state = running ? 'running' : failed ? 'failed' : done ? 'done' : 'idle'
        const label = toolStatusLabel(meta, running, failed, done)
        const stop = (event) => event.stopPropagation()
        const sources = toolVideoSources(node)
        const waiting = sources.filter((item) => outputRelOf(item) === '').length
        const transition = COMPOSE_TRANSITIONS.some((item) => item.id === String(params.transition ?? ''))
          ? String(params.transition ?? '')
          : 'fade'
        const cross = COMPOSE_CROSSES.includes(Number(params.cross)) ? Number(params.cross) : 0.5
        const resolution = COMPOSE_RESOLUTIONS.some((item) => item.id === String(params.resolution ?? ''))
          ? String(params.resolution)
          : 'first'
        const sourceName = (item) => {
          const rel = outputRelOf(item)
          if (rel !== '') return String(rel).split('/').pop()
          const prompt = String(item?.hfsy?.prompt ?? '').trim()
          return prompt !== '' ? prompt : String(item?.id ?? '')
        }
        const patchParams = (patch) => patchNode(node.id, { params: { ...params, ...patch } })
        return h('div', { className: 'hs-tool' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, toolLabel('compose')),
            h('span', {
              className: 'hs-gen-state',
              'data-state': state === 'running' ? 'running' : state === 'failed' ? 'failed' : state === 'done' ? 'succeeded' : 'idle',
            }, label),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),
          h('div', { className: 'hs-gen-bar', 'data-state': state === 'failed' ? 'failed' : state === 'running' ? 'running' : state === 'done' ? 'done' : 'idle' }),
          h('div', { className: 'hs-tool-body' },
            h('div', { className: 'hs-tool-io' },
              h('span', {
                className: 'hs-tool-io-item',
                'data-ready': String(sources.length >= 2 && waiting === 0),
                'data-pending': String(waiting > 0),
              }, `${T.composeInputs} ${sources.length} \u00b7 ${T.video}`),
              h('span', null, T.toolArrow),
              h('span', {
                className: 'hs-tool-io-item',
                'data-ready': String(done),
              }, `${T.toolOutput} \u00b7 ${T.video}`),
              waiting > 0 ? h('span', null, `${T.toolPendingShort} ${waiting}`) : null),
            sources.length === 0
              ? h('div', { className: 'hs-compose-empty' }, T.composeEmpty)
              : h('div', { className: 'hs-compose-list' },
                sources.map((item, index) => {
                  const ready = outputRelOf(item) !== ''
                  return h('div', { className: 'hs-compose-row', key: item.id },
                    h('span', { className: 'hs-compose-index' }, String(index + 1)),
                    h('span', {
                      className: ready ? 'hs-compose-name' : 'hs-compose-name hs-compose-pending',
                      title: ready ? outputRelOf(item) : T.toolPendingShort,
                    }, ready ? sourceName(item) : `${sourceName(item)} \u00b7 ${T.toolPendingShort}`),
                    h('button', {
                      type: 'button',
                      className: 'hs-compose-btn',
                      title: T.composeMoveUp,
                      disabled: index === 0,
                      onPointerDown: stop,
                      onClick: (event) => { event.stopPropagation(); moveToolInput(node, index, -1) },
                    }, '\u2191'),
                    h('button', {
                      type: 'button',
                      className: 'hs-compose-btn',
                      title: T.composeMoveDown,
                      disabled: index === sources.length - 1,
                      onPointerDown: stop,
                      onClick: (event) => { event.stopPropagation(); moveToolInput(node, index, 1) },
                    }, '\u2193'),
                    h('button', {
                      type: 'button',
                      className: 'hs-compose-btn',
                      title: T.composeDetach,
                      onPointerDown: stop,
                      onClick: (event) => { event.stopPropagation(); detachToolInput(node, item) },
                    }, '\u00d7'))
                }),
                h('div', { className: 'hs-tool-hint' }, T.composeOrderHint)),
            h('div', { className: 'hs-gen-row' },
              h('select', {
                value: transition,
                onPointerDown: stop,
                onChange: (event) => patchParams({ transition: event.target.value }),
              }, COMPOSE_TRANSITIONS.map((item) => h('option', { key: item.id, value: item.id }, T[item.label]))),
              h('select', {
                value: String(cross),
                disabled: transition === '',
                onPointerDown: stop,
                onChange: (event) => patchParams({ cross: Number(event.target.value) }),
              }, COMPOSE_CROSSES.map((value) => h('option', { key: value, value: String(value) }, `${T.composeCross} ${value}s`)))),
            h('div', { className: 'hs-gen-row' },
              h('select', {
                value: resolution,
                onPointerDown: stop,
                onChange: (event) => patchParams({ resolution: event.target.value }),
              }, COMPOSE_RESOLUTIONS.map((item) => h('option', { key: item.id, value: item.id }, T[item.label]))),
              h('span', { className: 'hs-tool-hint' }, T.composeFpsHint)),
            output !== null && String(output.rel ?? '') !== ''
              ? h('div', {
                className: 'hs-tool-out',
                // 鼠标悬浮就播：视频在 CSS 里 pointer-events:none，事件挂外层容器上代劳
                onMouseEnter: playPreview,
                onMouseLeave: pausePreview,
              },
                // 合成产出的预览也要 showFirstFrame：只写 preload=metadata 的话画面是空的
                h('video', { src: fileSrc(output.rel), muted: true, loop: true, playsInline: true, preload: 'metadata', onLoadedMetadata: showFirstFrame }),
                outputInfoText(output) === '' ? null : h('div', { className: 'hs-tool-out-info' }, outputInfoText(output)))
              : null,
            meta.error === undefined || meta.error === '' ? null : h('div', { className: 'hs-gen-error', title: String(meta.error) }, String(meta.error))),
          h('button', {
            type: 'button',
            className: 'hs-tool-go',
            disabled: running,
            onPointerDown: stop,
            onClick: (event) => { event.stopPropagation(); void runTool(node) },
          }, running ? T.toolRunning : T.toolRun),
          cancelControls(node, meta, running, cancelTool, stop))
      }

      /** 角色节点：一张卡 = 一组参考图 + 一句外貌描述，连给谁就喂给谁。 */
      const renderCharacterNode = (node) => {
        const card = characterOf(node)
        const cards = Array.isArray(props.characters) ? props.characters : []
        const gone = card.id !== '' && !card.live
        const stop = (event) => event.stopPropagation()
        return h('div', { className: 'hs-char' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, T.characterNode),
            h('span', {
              className: 'hs-gen-state',
              'data-state': card.refs.length > 0 ? 'succeeded' : 'idle',
            }, card.name || T.characterNotSet),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),
          h('div', { className: 'hs-gen-bar', 'data-state': card.refs.length > 0 ? 'done' : 'idle' }),
          h('div', { className: 'hs-char-body' },
            h('div', { className: 'hs-char-refs' },
              card.refs.slice(0, 3).map((rel, index) => h('img', {
                key: index,
                className: 'hs-char-ref',
                src: fileSrc(rel),
                alt: card.name,
                draggable: false,
                loading: 'lazy',
              })),
              card.refs.length === 0 ? h('span', { className: 'hs-muted' }, T.characterNoRefs) : null),
            h('div', { className: 'hs-char-desc' }, card.description || T.characterNoDesc),
            h('select', {
              className: 'hs-char-pick',
              value: card.id,
              onPointerDown: stop,
              onChange: (event) => pickCharacter(node, event.target.value),
            },
            h('option', { value: '' }, T.characterPick),
            cards.map((item) => h('option', { key: item.id, value: item.id }, item.name)),
            // 卡片被删了也要能看出这里原来挂的是谁，否则下拉会显示成「未选角色」
            gone ? h('option', { key: card.id, value: card.id }, `${card.name}${T.characterGone}`) : null),
            h('div', { className: 'hs-char-hint' }, cards.length === 0 ? T.characterCanvasEmpty : T.characterHint)))
      }

      /**
       * 参考图节点：一份可复用的图片清单。
       * 四种入口（画廊 / 本地文件 / 链接 / 角色卡）都只往 hfsy.images 里塞，
       * 下游谁连上来就自动吃这几张当参考图。
       */
      const renderRefNode = (node, meta) => {
        const images = refImagesOf(node)
        const importing = Number(meta.importing) || 0
        const cards = Array.isArray(props.characters) ? props.characters : []
        const stop = (event) => event.stopPropagation()
        const editingUrl = refUrl.nodeId === node.id
        return h('div', { className: 'hs-ref-card' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, T.refNode),
            h('span', {
              className: 'hs-gen-state',
              'data-state': images.length > 0 ? 'succeeded' : 'idle',
            }, images.length > 0 ? `${images.length} ${T.refCount}` : T.refEmptyShort),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),
          h('div', { className: 'hs-gen-bar', 'data-state': images.length > 0 ? 'done' : 'idle' }),
          h('div', { className: 'hs-ref-body' },
            images.length === 0
              ? h('div', { className: 'hs-ref-empty' }, T.refEmpty)
              : h('div', { className: 'hs-ref-grid' }, images.map((rel, index) => h('div', {
                key: `${index}-${rel}`,
                className: 'hs-ref-cell',
                title: rel,
              },
              h('img', { className: 'hs-ref-thumb', src: mediaSrc(rel), alt: '', draggable: false, loading: 'lazy' }),
              h('button', {
                type: 'button',
                className: 'hs-ref-x',
                title: T.refRemove,
                onPointerDown: stop,
                onClick: (event) => { event.stopPropagation(); removeRefImage(node, index) },
              }, '\u00d7')))),
            editingUrl
              ? h('form', {
                className: 'hs-ref-url',
                onPointerDown: stop,
                onSubmit: (event) => { event.preventDefault(); addRefUrl(node) },
              },
              h('input', {
                className: 'hs-control',
                value: refUrl.value,
                placeholder: T.refUrlPlaceholder,
                autoFocus: true,
                onChange: (event) => setRefUrl({ nodeId: node.id, value: event.target.value }),
                onKeyDown: (event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setRefUrl({ nodeId: '', value: '' })
                  }
                },
              }),
              h('button', { type: 'submit', className: 'hs-button primary' }, T.refAddUrl),
              h('button', {
                type: 'button',
                className: 'hs-button',
                onPointerDown: stop,
                onClick: (event) => { event.stopPropagation(); setRefUrl({ nodeId: '', value: '' }) },
              }, T.cancel))
              : null,
            meta.error === undefined || meta.error === ''
              ? null
              : h('div', { className: 'hs-gen-error', title: String(meta.error) }, String(meta.error)),
            importing > 0 ? h('div', { className: 'hs-ref-status' }, `${T.refImporting} ${importing}`) : null),
          h('div', { className: 'hs-ref-acts' },
            h('button', {
              type: 'button',
              className: 'hs-ref-act',
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); setRefPick(node.id) },
            }, `+ ${T.refFromGallery}`),
            h('button', {
              type: 'button',
              className: 'hs-ref-act',
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); pickRefLocal(node) },
            }, `+ ${T.refFromLocal}`),
            h('button', {
              type: 'button',
              className: 'hs-ref-act',
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); setRefUrl({ nodeId: editingUrl ? '' : node.id, value: '' }) },
            }, `+ ${T.refFromUrl}`),
            h('button', {
              type: 'button',
              className: 'hs-ref-act',
              title: T.refPasteHint,
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); void pasteIntoRef(node) },
            }, `+ ${T.refPaste}`),
            h('select', {
              className: 'hs-ref-char',
              value: '',
              disabled: cards.length === 0,
              onPointerDown: stop,
              onChange: (event) => addRefCharacter(node, event.target.value),
            },
            h('option', { value: '' }, T.refFromCharacter),
            cards.map((card) => h('option', { key: card.id, value: card.id }, card.name)))))
      }

      /**
       * 取消控件：在跑的时候给「取消生成」，点了先问一次再真取消；
       * 取消完留一行「已取消」。生成节点和工具节点共用同一套。
       */
      const cancelControls = (node, meta, busy, onCancel, stop) => {
        if (busy !== true) {
          return meta.canceled === true ? h('div', { className: 'hs-gen-canceled' }, T.canceled) : null
        }
        if (meta.confirmCancel === true) {
          return h('div', { className: 'hs-gen-confirm' },
            h('span', { className: 'hs-gen-confirm-text' }, T.cancelAsk),
            h('button', {
              type: 'button',
              className: 'hs-gen-confirm-yes',
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); onCancel(node) },
            }, T.cancelYes),
            h('button', {
              type: 'button',
              className: 'hs-gen-confirm-no',
              onPointerDown: stop,
              onClick: (event) => { event.stopPropagation(); patchNode(node.id, { confirmCancel: false }) },
            }, T.cancelNo))
        }
        return h('button', {
          type: 'button',
          className: 'hs-gen-cancel',
          // 还在提交请求里飞（没拿到任务号）就没东西可取消，先灰着
          disabled: meta.canceling === true || meta.submitting === true || String(meta.jobId ?? '') === '',
          onPointerDown: stop,
          onClick: (event) => { event.stopPropagation(); patchNode(node.id, { confirmCancel: true }) },
        }, meta.canceling === true ? T.canceling : T.cancelRun)
      }

      /** 工具节点：4K 增强 / 插帧 / 抠图 / 透明 / UI 拆分 / Spine 拆分。 */
      const renderToolNode = (node, meta) => {
        const tool = String(meta.tool ?? '')
        const spec = toolSpec(tool)
        const modes = spec?.modes ?? ['py']
        const mode = modes.includes(meta.mode) ? meta.mode : modes[0]
        const params = meta.params ?? {}
        const output = meta.output ?? null
        const running = meta.status === 'running'
        const done = meta.status === 'done' && mediaReady(node)
        const failed = meta.status === 'failed'
        const state = running ? 'running' : failed ? 'failed' : done ? 'done' : 'idle'
        const label = toolStatusLabel(meta, running, failed, done)
        const stop = (event) => event.stopPropagation()
        const parts = Array.isArray(output?.parts) ? output.parts : []
        // 输入 / 输出类型都由数据推出来：视频进来，4K 出来的就是视频，不用人指定
        const source = pickToolInput(node)
        const outKind = mediaKindOf(node)
        return h('div', { className: 'hs-tool' },
          h('div', { className: 'hs-gen-head' },
            h('span', { className: 'hs-gen-badge' }, toolLabel(tool)),
            h('span', {
              className: 'hs-gen-state',
              'data-state': state === 'running' ? 'running' : state === 'failed' ? 'failed' : state === 'done' ? 'succeeded' : 'idle',
            }, label),
            h('button', {
              type: 'button',
              className: 'hs-gen-x',
              title: T.nodeDeleteNode,
              onPointerDown: (event) => event.stopPropagation(),
              onClick: (event) => { event.stopPropagation(); removeNode(node) },
            }, '\u00d7')),
          h('div', { className: 'hs-gen-bar', 'data-state': state === 'failed' ? 'failed' : state === 'running' ? 'running' : state === 'done' ? 'done' : 'idle' }),
          h('div', { className: 'hs-tool-body' },
            h('div', { className: 'hs-gen-row' },
              modes.length < 2
                ? h('span', { className: 'hs-tool-mode' }, T.toolModePy)
                : h('select', {
                  value: mode,
                  onPointerDown: (event) => event.stopPropagation(),
                  onChange: (event) => patchNode(node.id, { mode: event.target.value }),
                },
                modes.map((item) => h('option', { key: item, value: item }, item === 'ai' ? T.toolModeAi : T.toolModePy))),
              spec?.param !== undefined && spec.param !== '' && spec.choices.length > 0
                ? h('select', {
                  value: String(params[spec.param] ?? spec.choices[0]),
                  onPointerDown: (event) => event.stopPropagation(),
                  onChange: (event) => patchNode(node.id, { params: { ...params, [spec.param]: Number(event.target.value) } }),
                }, spec.choices.map((value) => h('option', {
                  key: value,
                  value: String(value),
                }, spec.param === 'fps' ? `${value} fps` : spec.param === 'longSide' ? `${T.toolLongSide} ${value}` : String(value))))
                : null),
            mode === 'ai' && spec?.prompt === true
              ? h('textarea', {
                className: 'hs-tool-prompt',
                value: String(meta.prompt ?? ''),
                placeholder: T.toolNeedPrompt,
                onPointerDown: (event) => event.stopPropagation(),
                onChange: (event) => patchNode(node.id, { prompt: event.target.value }),
              })
              : null,
            h('div', { className: 'hs-tool-hint' }, T[spec?.hint ?? ''] ?? ''),
            /*
             * 输入 → 输出：类型是推出来的，不是选出来的。
             * 上游还在生成时输入那颗标成「待就绪」，一眼能看出为什么点运行会报错。
             */
            h('div', { className: 'hs-tool-io' },
              h('span', {
                className: 'hs-tool-io-item',
                'data-ready': String(source !== undefined && source.rel !== ''),
                'data-pending': String(source !== undefined && source.rel === ''),
                title: source === undefined
                  ? T.toolNoSource
                  : String(source.node?.hfsy?.prompt ?? source.node?.file ?? ''),
              }, `${T.toolInput} \u00b7 ${source === undefined ? T.toolNoSource : kindLabel(source.kind)}`),
              h('span', null, T.toolArrow),
              h('span', {
                className: 'hs-tool-io-item',
                'data-ready': String(done),
              }, `${T.toolOutput} \u00b7 ${kindLabel(outKind)}`),
              source !== undefined && source.rel === '' ? h('span', null, T.toolPendingShort) : null),
            mode === 'ai' ? h('div', { className: 'hs-tool-hint' }, T.toolModeAiHint) : null,
            output !== null && String(output.rel ?? '') !== ''
              ? h('div', {
                className: 'hs-tool-out',
                // 跟生成器 / 文件节点一致：悬浮播放、移出暂停
                onMouseEnter: playPreview,
                onMouseLeave: pausePreview,
              },
                output.kind === 'video'
                  // 工具节点（插帧 / 4K）的预览同样要 showFirstFrame，否则只有空框
                  ? h('video', { src: fileSrc(output.rel), muted: true, loop: true, playsInline: true, preload: 'metadata', onLoadedMetadata: showFirstFrame })
                  : h('img', { src: fileSrc(output.rel), alt: toolLabel(tool), draggable: false, loading: 'lazy' }),
                parts.length > 1
                  ? h('span', { className: 'hs-tool-parts' }, `${T.toolParts} ${parts.length} ${T.toolPartsUnit}`)
                  : null,
                outputInfoText(output) === ''
                  ? null
                  // 拆分工具右下角已经有「N 块」：规格行往上让一格，别叠在一起
                  : h('div', { className: 'hs-tool-out-info', style: parts.length > 1 ? { bottom: '24px' } : undefined }, outputInfoText(output)))
              : null,
            meta.error === undefined || meta.error === '' ? null : h('div', { className: 'hs-gen-error', title: String(meta.error) }, String(meta.error))),
          h('button', {
            type: 'button',
            className: 'hs-tool-go',
            disabled: running,
            onPointerDown: (event) => event.stopPropagation(),
            onClick: (event) => { event.stopPropagation(); void runTool(node) },
          }, running ? T.toolRunning : T.toolRun),
          cancelControls(node, meta, running, cancelTool, stop))
      }

      const renderNode = (node) => {
        const meta = node.hfsy ?? {}
        const isText = node.type === 'text'
        const isGenerator = node.type === 'generator'
        const isPrompt = node.type === 'prompt'
        const isUpload = isUploadNode(node)
        const isTool = isToolNode(node)
        const isCompose = isTool && String(meta.tool ?? '') === 'compose'
        const isCharacter = isCharacterNode(node)
        const isRef = isRefNode(node)
        const isFile = !isText && !isGenerator && !isPrompt && !isUpload && !isTool && !isCharacter && !isRef
        const isVideo = isFile && meta.kind === 'video'
        const favorited = isFile && favoriteIds.has(node.file)
        const fileCost = isFile ? costOfFileNode(node) : null
        const isEditing = isText && editing === node.id
        return h('div', {
          key: node.id,
          className: isText
            ? 'hs-node hs-node-text'
          : isGenerator ? 'hs-node hs-node-gen' : isPrompt ? 'hs-node hs-node-prompt' : isUpload ? 'hs-node hs-node-up' : isTool ? 'hs-node hs-node-tool' : isCharacter ? 'hs-node hs-node-char' : isRef ? 'hs-node hs-node-ref' : 'hs-node',
          'data-selected': String(selected === node.id || extraSelected.includes(node.id)),
          'data-node-id': node.id,
          style: {
            left: `${node.x}px`,
            top: `${node.y}px`,
            width: `${node.width}px`,
            height: `${node.height}px`,
          },
          title: isText ? (node.text ?? '') : isFile ? (meta.prompt || node.file) : '',
          // 视频节点：hover 播放、移出暂停。事件挂节点上，video 自己是 pointer-events:none
          ...(isVideo ? { onMouseEnter: playPreview, onMouseLeave: pausePreview } : {}),
          onPointerDown: (event) => onNodeDown(node, event),
          onDoubleClick: () => {
            if (isText) setEditing(node.id)
            else if (isFile) openNode(node)
            else if (isRef) {
              // 双击参考图节点 = 看第一张大图（没有图就什么都不做）
              const first = refImagesOf(node)[0]
              if (first !== undefined) {
                props.onOpen({ rel: first, file: first.split('/').pop(), kind: 'image', prompt: '', model: '' })
              }
            }
          },
        },
        isGenerator
          ? renderGenerator(node, meta)
          : isUpload
            ? renderUploadNode(node, meta)
            : isTool
              ? (isCompose ? renderComposeNode(node, meta) : renderToolNode(node, meta))
              : isCharacter
                ? renderCharacterNode(node)
                : isRef
                  ? renderRefNode(node, meta)
              : isPrompt
                ? renderPromptNode(node, meta)
                : isText
                  ? (isEditing
            ? h('textarea', {
              className: 'hs-node-edit',
              autoFocus: true,
              value: node.text ?? '',
              placeholder: T.textPlaceholder,
              onPointerDown: (event) => event.stopPropagation(),
              onDoubleClick: (event) => event.stopPropagation(),
              onChange: (event) => commitText(node.id, event.target.value),
              onBlur: () => setEditing(''),
              onKeyDown: (event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setEditing('')
                }
              },
            })
            : h('div', { className: 'hs-node-body', 'data-placeholder': T.textPlaceholder }, node.text ?? ''))
          : (isVideo
            ? h('video', {
              src: fileSrc(node.file),
              muted: true,
              loop: true,
              playsInline: true,
              preload: 'metadata',
              onLoadedMetadata: showFirstFrame,
            })
            /* 没有文件就别渲染 <img>，否则画布上只剩一张破图图标，看不出是哪出错 */
            : String(node.file ?? '') === ''
              ? h('div', { className: 'hs-node-empty' }, T.nodeNoFile)
              : h('img', { src: fileSrc(node.file), alt: meta.prompt || node.file, draggable: false, loading: 'lazy' })),

        /* 成品节点：这一件花了多少钱，常显在右上角（角标不挡点击） */
        isFile && fileCost !== null
          ? h('span', {
            className: 'hs-node-price',
            title: `${String(meta.model ?? '') || T.image} · ${costBreakdown(props.pricing, fileCost)}`,
          }, moneyText(props.pricing, fileCost.amount))
          : null,

        isEditing || isGenerator || isPrompt || isUpload || isTool || isCharacter || isRef ? null : h('div', { className: 'hs-node-foot' },
          h('span', { className: 'hs-node-model' }, isText ? T.newText : (meta.model || (isVideo ? T.video : T.image))),
          isText ? null : h('button', {
            type: 'button',
            className: 'hs-node-btn',
            'data-on': String(favorited),
            title: favorited ? T.nodeUnfavorite : T.nodeFavorite,
            onClick: (event) => { event.stopPropagation(); props.onFavorite({ rel: node.file }) },
          }, favorited ? '\u2605' : '\u2606'),
          isText ? null : h('button', {
            type: 'button',
            className: 'hs-node-btn',
            title: T.nodeRef,
            onClick: (event) => { event.stopPropagation(); props.onUseAsRef({ rel: node.file }) },
          }, '\u2295'),
          h('button', {
            type: 'button',
            className: 'hs-node-btn',
            title: T.duplicate,
            onClick: (event) => { event.stopPropagation(); duplicateNode(node.id) },
          }, '\u29c9'),
          isText ? null : h('button', {
            type: 'button',
            className: 'hs-node-btn',
            title: T.nodeOpen,
            onClick: (event) => { event.stopPropagation(); openNode(node) },
          }, '\u2197'),
          h('button', {
            type: 'button',
            className: 'hs-node-btn',
            title: T.nodeDelete,
            onClick: (event) => { event.stopPropagation(); removeNode(node) },
          }, '\u00d7')),

        /* 右侧端口：拖出去连到别的节点，作为下游的输入 / 参考 */
        isEditing ? null : h('button', {
          type: 'button',
          className: 'hs-port',
          title: T.connectHint,
          onPointerDown: (event) => startLink(node, event),
        }),

        /* 右下角抓手：提示词节点 / 文本节点挂在卡片角上；生成器节点挂在提示词框角上 */
        isPrompt || isText
          ? h('div', {
            className: 'hs-grip',
            title: T.resizeHint,
            'aria-hidden': 'true',
            onPointerDown: (event) => startResize(node, event),
          })
          : null)
      }

      const gridSize = GRID_STEP * cam.z

      /** 菜单项按「空白 / 节点」两种场景各自生成。 */
      const menuItems = () => {
        if (menu === null) return []
        if (menu.kind === 'canvas') {
          const items = (props.canvases ?? []).map((item) => ({
            label: `${item.id === props.canvas?.id ? '\u2713 ' : ''}${item.name}${item.count > 0 ? ` \u00b7 ${item.count} ${T.canvasCount}` : ''}`,
            run: () => { setMenu(null); props.onSwitchCanvas(item.id) },
          }))
          items.push({ sep: true })
          items.push({ label: T.canvasNew, run: () => { setMenu(null); props.onNewCanvas() } })
          items.push({ label: T.canvasRename, run: () => { setMenu(null); props.onRenameCanvas() } })
          items.push({ label: T.canvasCopy, run: () => { setMenu(null); props.onCopyCanvas() } })
          items.push({ label: T.canvasImport, run: () => { setMenu(null); props.onImportCanvas() } })
          items.push({ sep: true })
          // 模板：当前流程存成模板 / 用模板开一张新画布（对话里 @画布 生成的也在这）
          items.push({ label: T.canvasSaveTemplate, run: () => { setMenu(null); props.onSaveTemplate() } })
          items.push({ label: T.canvasFromTemplate, run: () => { setMenu(null); props.onOpenTemplates() } })
          items.push({ sep: true })
          items.push({ label: T.canvasDelete, danger: true, run: () => { setMenu(null); props.onDeleteCanvas() } })
          return items
        }
        if (menu.kind === 'bg') {
          const at = menu.world
          const linkFrom = menu.linkFrom
          const items = linkFrom === undefined ? [] : [{ header: T.linkToNew }]
          items.push({ label: T.newText, run: () => addTextNode(at, linkFrom) })
          // 角色节点是数据源：不接输入，所以只在不带 linkFrom 的空白菜单里给
          if (linkFrom === undefined) items.push({ label: T.characterNew, run: () => addCharacterNode(at) })
          // 参考图节点同样是数据源：图从四种入口挑，只往下游喂
          if (linkFrom === undefined) items.push({ label: T.refNew, run: () => addRefNode(at) })
          // 二级菜单：鼠标悬停在这些分组上时，右侧浮出子项
          items.push({
            label: T.menuGen,
            children: [
              { label: T.newImageNode, run: () => addGeneratorNode('image', '', at, linkFrom) },
              { label: T.newVideoNode, run: () => addGeneratorNode('video', '', at, linkFrom) },
              {
                label: T.toolCharAnim,
                run: () => addNode('generator', {
                  hfsy: { ...generatorMeta('video', CHAR_ANIM_PROMPT), label: T.toolCharAnim },
                }, at, linkFrom),
              },
            ],
          })
          items.push({
            label: T.menuProcess,
            children: [
              { label: T.toolUpscale4k, run: () => addToolNode('upscale4k', at, linkFrom) },
              { label: T.toolInterp, run: () => addToolNode('interp', at, linkFrom) },
              { label: T.toolAlpha, run: () => addToolNode('alpha', at, linkFrom) },
              { label: T.toolCompose, run: () => addToolNode('compose', at, linkFrom) },
            ],
          })
          items.push({
            label: T.menuImage,
            children: [
              { label: T.toolMatte, run: () => addToolNode('matte', at, linkFrom) },
              { label: T.toolSplit, run: () => addToolNode('split', at, linkFrom) },
              { label: T.toolSpine, run: () => addToolNode('spine', at, linkFrom) },
            ],
          })
          items.push({ label: T.newPromptNode, run: () => addPromptNode(at, linkFrom) })
          items.push({ sep: true })
          items.push({ label: T.pickFromHistory, run: () => { closeMenu(); props.onPickFromHistory() } })
          return items
        }
        const node = doc.nodes.find((item) => item.id === menu.nodeId)
        if (node === undefined) return []
        const meta = node.hfsy ?? {}
        const items = []
        if (node.type === 'generator') {
          items.push({ label: T.nodeRun, run: () => { setMenu(null); void runGenerator(node) } })
        }
        if (node.type === 'prompt') {
          items.push({ label: T.optimize, run: () => { setMenu(null); void runOptimize(node) } })
          if (String(meta.output ?? '').trim() !== '') {
            items.push({ label: T.sendToImageNode, run: () => { setMenu(null); sendToGenerator(node) } })
          }
        }
        if (node.type === 'text') {
          items.push({ label: T.editText, run: () => { setMenu(null); setEditing(node.id) } })
        }
        if (isRefNode(node)) {
          if (refImagesOf(node).length > 0) {
            items.push({
              label: T.refClear,
              run: () => { setMenu(null); patchNode(node.id, { images: [], error: '' }) },
            })
          }
          items.push({ label: T.refFromGallery, run: () => { setMenu(null); setRefPick(node.id) } })
        }
        if (node.type === 'file') {
          items.push({
            label: favoriteIds.has(node.file) ? T.nodeUnfavorite : T.nodeFavorite,
            run: () => { setMenu(null); props.onFavorite({ rel: node.file }) },
          })
          items.push({ label: T.nodeRef, run: () => { setMenu(null); props.onUseAsRef({ rel: node.file }) } })
          items.push({ label: T.nodeOpen, run: () => { setMenu(null); openNode(node) } })
        }
        if (items.length > 0) items.push({ sep: true })
        items.push({ label: T.duplicate, run: () => { setMenu(null); duplicateNode(node.id) } })
        items.push({ label: T.nodeDelete, danger: true, run: () => { setMenu(null); removeNode(node) } })
        return items
      }

      const menuHost = hostRef.current
      const menuMaxX = Math.max(12, (menuHost?.clientWidth ?? 480) - 200)
      const menuMaxY = Math.max(12, (menuHost?.clientHeight ?? 360) - 40)
      const menuList = menu === null ? [] : menuItems()
      const menuLeft = menu === null ? 0 : Math.min(menu.x, menuMaxX)
      const menuTop = menu === null ? 0 : Math.min(menu.y, menuMaxY)

      /**
       * 悬停展开二级菜单：位置靠被悬停那一行量出来，因为菜单本身可以滚动，
       * 用序号估高会飘。量不到（测试环境 / 还没布局）就退回估算值。
       */
      const openSubMenu = (index, event) => {
        const target = event?.currentTarget
        const rect = typeof target?.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : undefined
        const hostRect = typeof menuHost?.getBoundingClientRect === 'function' ? menuHost.getBoundingClientRect() : undefined
        const width = menuHost?.clientWidth ?? 480
        if (rect !== undefined && hostRect !== undefined && rect.width > 0) {
          setSubMenu({
            index,
            left: Math.max(8, Math.min(rect.right - hostRect.left + 2, width - 190)),
            top: Math.max(8, rect.top - hostRect.top - 4),
          })
          return
        }
        setSubMenu({ index, left: menuLeft + 184, top: menuTop + 8 })
      }

      return h('div', { className: 'hs-canvas-host' },
        /* 参考图节点的本地图入口：一个隐藏的文件选择器，点哪张卡片就把图加到哪个节点 */
        h('input', {
          ref: fileInputRef,
          type: 'file',
          accept: 'image/png,image/jpeg,image/webp',
          multiple: true,
          style: { display: 'none' },
          onChange: (event) => { void onImportFiles(event) },
        }),
        h('div', {
          ref: hostRef,
          className: 'hs-canvas',
          'data-panning': String(panning),
          style: {
            backgroundSize: `${gridSize}px ${gridSize}px`,
            backgroundPosition: `${cam.x}px ${cam.y}px`,
          },
          onPointerDown: onBackgroundDown,
          onContextMenu,
          onDoubleClick: (event) => {
            if (event.target instanceof Element && event.target.closest('.hs-node') !== null) return
            addTextNode()
          },
        },
        h('div', {
          className: 'hs-world',
          style: { transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` },
        },
        h('svg', { className: 'hs-edges' },
          h('defs', null, h('marker', {
            id: 'hs-arrow',
            viewBox: '0 0 10 10',
            refX: 9,
            refY: 5,
            markerWidth: 7,
            markerHeight: 7,
            orient: 'auto-start-reverse',
          }, h('path', { d: 'M 0 0 L 10 5 L 0 10 z', className: 'hs-arrow-head' }))),

          (doc.edges ?? []).map((edge) => {
            const from = doc.nodes.find((item) => item.id === edge.from)
            const to = doc.nodes.find((item) => item.id === edge.to)
            if (from === undefined || to === undefined) return null
            return h('path', {
              key: edge.id,
              d: edgeGeometry(from, to),
              className: 'hs-edge',
              markerEnd: 'url(#hs-arrow)',
              onContextMenu: (event) => {
                event.preventDefault()
                event.stopPropagation()
                removeEdge(edge.id)
              },
            })
          }),

          linking === null
            ? null
            : (() => {
              const from = doc.nodes.find((item) => item.id === linking.from)
              if (from === undefined) return null
              return h('path', {
                d: edgeGeometry(from, { x: linking.x, y: linking.y, width: 0, height: 0 }),
                className: 'hs-edge hs-edge-live',
              })
            })()),

        doc.nodes.map(renderNode)),
        doc.nodes.length === 0
          ? h('div', { className: 'hs-canvas-empty' },
            h(StudioGlyph, { size: 34 }),
            h('b', null, T.canvasEmpty),
            h('span', null, T.canvasEmptyHint))
          : null),

        h('div', { className: 'hs-canvas-hint' }, T.canvasHint),

        h('div', { className: 'hs-canvas-add' },
          h('button', {
            type: 'button',
            className: 'hs-pill hs-canvas-switch',
            title: T.canvasPick,
            onClick: () => (menu === null ? setMenu({ kind: 'canvas', x: 14, y: 50 }) : closeMenu()),
          }, `${props.canvas?.name ?? T.canvasDefault} \u25be`),
          h('button', {
            type: 'button',
            className: 'hs-pill',
            title: T.newNode,
            onClick: () => (menu === null ? setMenu({ kind: 'bg', x: 14, y: 50, world: viewCenter() }) : closeMenu()),
          }, `+ ${T.newNode}`)),

        h('div', { className: 'hs-canvas-tools' },
          /* 一键运行：按叶子 → 根的顺序把没有结果的节点跑出来（上游先出结果才跑下游） */
          h('button', {
            type: 'button',
            className: runner === null ? 'hs-pill hs-canvas-run' : 'hs-pill hs-canvas-run is-running',
            title: T.runAllHint,
            'data-running': String(runner !== null),
            onClick: () => (runner === null ? startRunAll() : stopRunAll()),
          }, runner === null
            ? T.runAll
            : `${T.runAllRunning} ${runner.started.filter((id) => runStatusOf(doc.nodes.find((item) => item.id === id)) === 'done').length}/${runner.queue.length}`),
          h('button', { type: 'button', className: 'hs-iconbtn', title: T.zoomOut, onClick: () => zoomCenter(1 / 1.2) }, '\u2212'),
          h('button', { type: 'button', className: 'hs-canvas-zoom', title: T.resetZoom, onClick: () => setCam((current) => ({ ...current, z: 1 })) }, `${Math.round(cam.z * 100)}%`),
          h('button', { type: 'button', className: 'hs-iconbtn', title: T.zoomIn, onClick: () => zoomCenter(1.2) }, '+'),
          h('button', { type: 'button', className: 'hs-pill', onClick: fitToContent }, T.fitCanvas),
          h('button', { type: 'button', className: 'hs-pill', onClick: () => props.onImportLatest() }, T.importLatest),
          h('button', { type: 'button', className: 'hs-pill', onClick: () => exportCanvasFile(props.canvas?.name, doc) }, T.exportCanvas),
          /* 多分镜融合：Shift 多选几条视频，按画面从左到右的顺序拼成一条 */
          h('button', {
            type: 'button',
            className: 'hs-pill',
            title: T.selectHint,
            disabled: merging,
            onClick: () => { void mergeShots() },
          }, merging ? T.merging : T.mergeShots),
          h('button', {
            type: 'button',
            className: 'hs-pill',
            onClick: () => {
              if (doc.nodes.length === 0) return
              if (!window.confirm(T.clearCanvasConfirm)) return
              setDoc({ nodes: [], edges: [] })
              setSelected('')
              setExtraSelected([])
            },
          }, T.clearCanvas)),

        menu === null ? null : h('div', {
          className: 'hs-ctx-wrap',
          onPointerDown: () => closeMenu(),
          onContextMenu: (event) => { event.preventDefault(); closeMenu() },
        },
        h('div', {
          className: 'hs-canvas-menu hs-ctx',
          style: {
            left: `${menuLeft}px`,
            top: `${menuTop}px`,
          },
          onPointerDown: (event) => event.stopPropagation(),
        }, menuList.map((item, index) => {
          if (item.sep === true) return h('div', { key: `sep-${index}`, className: 'hs-ctx-sep' })
          if (item.header !== undefined) return h('div', { key: `head-${index}`, className: 'hs-ctx-head' }, item.header)
          const group = Array.isArray(item.children) && item.children.length > 0
          return h('button', {
            key: `${index}-${item.label}`,
            type: 'button',
            className: [
              item.danger === true ? 'hs-ctx-danger' : '',
              group ? 'hs-ctx-group' : '',
              group && subMenu !== null && subMenu.index === index ? 'hs-ctx-group-open' : '',
            ].filter((value) => value !== '').join(' ') || undefined,
            // 悬停就展开，点一下也展开（触摸屏没有悬停）
            onPointerEnter: (event) => {
              if (group) openSubMenu(index, event)
              else setSubMenu(null)
            },
            onClick: (event) => {
              if (group) openSubMenu(index, event)
              else item.run()
            },
          }, item.label, group ? h('span', { className: 'hs-ctx-arrow', 'aria-hidden': 'true' }, '\u203a') : null)
        })),

        /* 二级菜单挂在滚动容器外面，不然会被菜单自己的 overflow 裁掉 */
        subMenu === null || menuList[subMenu.index] === undefined
          ? null
          : h('div', {
            className: 'hs-canvas-menu hs-ctx-sub',
            style: { left: `${subMenu.left}px`, top: `${subMenu.top}px` },
            onPointerDown: (event) => event.stopPropagation(),
            onPointerEnter: () => {},
            onPointerLeave: () => setSubMenu(null),
          }, (menuList[subMenu.index].children ?? []).map((child, index) => h('button', {
            key: `${index}-${child.label}`,
            type: 'button',
            onClick: () => child.run(),
          }, child.label)))),

        /* 参考图节点的画廊挑选：点缩略图加入 / 再点一次移出，面板不关，方便一次挑好几张 */
        refPick === ''
          ? null
          : (() => {
            const target = doc.nodes.find((item) => item.id === refPick)
            const picked = target === undefined ? [] : refImagesOf(target)
            const entries = (Array.isArray(props.history) ? props.history : [])
              .filter((entry) => entry !== null && entry !== undefined && entry.kind !== 'video'
                && typeof entry.rel === 'string' && entry.rel !== '')
              .slice(0, 60)
            return h('div', { className: 'hs-modal-mask', onClick: () => setRefPick('') },
              h('div', { className: 'hs-modal', onClick: (event) => event.stopPropagation() },
                h('div', { className: 'hs-modal-head' },
                  h('strong', null, `${T.refFromGallery} · ${T.refPickHint}`),
                  h('button', { type: 'button', className: 'hs-pill', onClick: () => setRefPick('') }, T.ok)),
                entries.length === 0
                  ? h('div', { className: 'hs-note' }, T.refPickEmpty)
                  : h('div', { className: 'hs-pickgrid' }, entries.map((entry) => h('button', {
                    key: entry.id,
                    type: 'button',
                    className: 'hs-pick',
                    'data-active': String(picked.includes(entry.rel)),
                    onClick: () => {
                      if (picked.includes(entry.rel)) removeRefImage(target, picked.indexOf(entry.rel))
                      else addRefImages(refPick, [entry.rel])
                    },
                  }, h('img', { src: mediaSrc(entry.rel), alt: '', loading: 'lazy' }))))))
          })())
    }

    /* ------------------------------------------------------------------ 主面板 */

    /**
     * 节点上记的任务号：并行时一串，老节点只有一个 jobId。
     * 放在两个组件外面：画布认领产出和面板的轮询判断都要用同一份口径。
     */
    const generatorJobIds = (meta) => {
      const list = Array.isArray(meta?.jobIds) ? meta.jobIds.filter((id) => typeof id === 'string' && id !== '') : []
      const single = typeof meta?.jobId === 'string' && meta.jobId !== '' ? [meta.jobId] : []
      return [...new Set([...single, ...list])]
    }

    function StudioPanel() {
      const saved = useMemo(readForm, [])
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [toast, setToast] = useState('')
      const [dismissed, setDismissed] = useState(() => [])
      const [lightbox, setLightbox] = useState(null)
      const [view, setView] = useState('canvas')
      const [canvasStore, setCanvasStore] = useState(readCanvases)
      // null = 模板面板关着；数组 = 打开并展示这些模板
      const [templates, setTemplates] = useState(null)
      const activeCanvas = canvasStore.items.find((item) => item.id === canvasStore.activeId) ?? canvasStore.items[0]
      const canvasDoc = { nodes: activeCanvas.nodes, edges: activeCanvas.edges }
      /* 画布库是唯一真相源：CanvasBoard 的 setDoc 落到当前画布上 */
      const setCanvasDoc = useCallback((next) => {
        setCanvasStore((store) => {
          const at = store.items.findIndex((item) => item.id === store.activeId)
          if (at < 0) return store
          const current = { nodes: store.items[at].nodes, edges: store.items[at].edges }
          const updated = typeof next === 'function' ? next(current) : next
          const items = store.items.slice()
          items[at] = {
            ...items[at],
            nodes: Array.isArray(updated?.nodes) ? updated.nodes : items[at].nodes,
            edges: Array.isArray(updated?.edges) ? updated.edges : items[at].edges,
            updatedAt: Date.now(),
          }
          return { ...store, items }
        })
      }, [])

      /* 画布库改动后停手 400ms 落盘，拖动时不会每帧写 localStorage */
      useEffect(() => {
        const timer = window.setTimeout(() => writeCanvases(canvasStore), 400)
        return () => { window.clearTimeout(timer) }
      }, [canvasStore])

      /*
       * 卸载时补一次落盘：点「运行」之后 400ms 内就切走 / 关面板的话，那个 400ms 的
       * 防抖还来不及写——节点上刚记下的 runId 就丢了，回来只能当成「中断」。
       */
      const canvasStoreRef = useRef(canvasStore)
      canvasStoreRef.current = canvasStore
      useEffect(() => () => { writeCanvases(canvasStoreRef.current) }, [])

      const importCanvasRef = useRef(null)

      const switchCanvas = (id) => {
        setPlaceIds([])
        setCanvasStore((store) => (store.items.some((item) => item.id === id) ? { ...store, activeId: id } : store))
      }

      const createCanvas = async () => {
        const fallback = `${T.canvasDefault} ${canvasStore.items.length + 1}`
        // Electron 里 window.prompt 不可用，统一走自己的输入弹窗
        const name = await askText(T.canvasNamePrompt, fallback)
        if (name === null) return
        const item = makeCanvas(name.trim() === '' ? fallback : name.trim(), emptyCanvas())
        setPlaceIds([])
        setCanvasStore((store) => ({ activeId: item.id, items: [...store.items, item] }))
      }

      const renameCanvas = async () => {
        const name = await askText(T.canvasRenamePrompt, activeCanvas.name)
        if (name === null || name.trim() === '') return
        setCanvasStore((store) => ({
          ...store,
          items: store.items.map((item) => (item.id === store.activeId ? { ...item, name: name.trim() } : item)),
        }))
      }

      const copyCanvas = () => {
        // 节点 id 必须换掉，否则两份画布会共用同一批 id，连线也会指错
        const map = new Map()
        const nodes = activeCanvas.nodes.map((node) => {
          const id = `${node.id}-c${Math.random().toString(36).slice(2, 6)}`
          map.set(node.id, id)
          return { ...node, id }
        })
        const edges = (activeCanvas.edges ?? [])
          .filter((edge) => map.has(edge.from) && map.has(edge.to))
          .map((edge) => ({ id: `edge-${map.get(edge.from)}-${map.get(edge.to)}`, from: map.get(edge.from), to: map.get(edge.to) }))
        const item = makeCanvas(`${activeCanvas.name} ${T.canvasCopySuffix}`, { nodes, edges })
        setPlaceIds([])
        setCanvasStore((store) => ({ activeId: item.id, items: [...store.items, item] }))
      }

      const deleteCanvas = () => {
        if (canvasStore.items.length <= 1) {
          window.alert(T.canvasLastOne)
          return
        }
        if (!window.confirm(`${T.canvasDeleteConfirm}「${activeCanvas.name}」？`)) return
        setPlaceIds([])
        setCanvasStore((store) => {
          const items = store.items.filter((item) => item.id !== store.activeId)
          return { activeId: items[0].id, items }
        })
      }

      /* ---- 画布模板：存当前流程 / 从模板（含对话里 @画布 生成的）开新画布 ---- */

      const saveTemplate = async () => {
        const name = await askText(T.templateNamePrompt, activeCanvas.name)
        if (name === null || name.trim() === '') return
        try {
          // 只存结构，跑过的任务 id / 产出留在原画布上
          await api('/canvases', {
            method: 'POST',
            body: { action: 'save', name: name.trim(), doc: { nodes: activeCanvas.nodes, edges: activeCanvas.edges } },
          })
          await load(true)
          setToast(T.templateSaved)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const openTemplates = async () => {
        try {
          const data = await api('/canvases')
          setTemplates(Array.isArray(data?.items) ? data.items : [])
        } catch (caught) {
          setError(caught.message)
        }
      }

      const useTemplate = (item) => {
        const created = makeCanvas(item.name, { nodes: item.nodes ?? [], edges: item.edges ?? [] })
        // 模板里的节点 id 是模板自己的，换掉才不会和现有画布串线
        const map = new Map()
        const nodes = created.nodes.map((node) => {
          const id = `${node.id}-t${Math.random().toString(36).slice(2, 6)}`
          map.set(node.id, id)
          return { ...node, id }
        })
        const edges = (created.edges ?? [])
          .filter((edge) => map.has(edge.from) && map.has(edge.to))
          .map((edge) => ({ id: `edge-${map.get(edge.from)}-${map.get(edge.to)}`, from: map.get(edge.from), to: map.get(edge.to) }))
        setTemplates(null)
        setPlaceIds([])
        setCanvasStore((store) => ({ activeId: created.id, items: [...store.items, { ...created, nodes, edges }] }))
        setToast(T.templateUsed)
      }

      const deleteTemplate = async (id) => {
        try {
          const data = await api('/canvases', { method: 'POST', body: { action: 'delete', id } })
          setTemplates((current) => (current ?? []).filter((item) => item.id !== id))
          void data
        } catch (caught) {
          setError(caught.message)
        }
      }

      const importCanvas = (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file === undefined) return
        const reader = new FileReader()
        reader.onload = () => {
          try {
            const doc = normalizeDoc(JSON.parse(String(reader.result)))
            if (doc === null) {
              window.alert(T.canvasImportBad)
              return
            }
            const fallback = String(file.name).replace(/\.canvas$/iu, '') || T.canvasDefault
            const item = makeCanvas(fallback, doc)
            setPlaceIds([])
            setCanvasStore((store) => ({ activeId: item.id, items: [...store.items, item] }))
          } catch {
            window.alert(T.canvasImportBad)
          }
        }
        reader.readAsText(file)
      }
      const [placeIds, setPlaceIds] = useState([])
      const beforeGenerateRef = useRef(null)
      const [mode, setMode] = useState(saved.mode === 'ref' || saved.mode === 'video' ? saved.mode : 'text')
      const [model, setModel] = useState(saved.model || '')
      const [prompt, setPrompt] = useState(saved.prompt || '')
      const [size, setSize] = useState(saved.size || '1024x1024')
      const [customSize, setCustomSize] = useState(saved.customSize || '')
      const [quality, setQuality] = useState(saved.quality || 'auto')
      const [count, setCount] = useState(saved.count || 1)
      const [format, setFormat] = useState(saved.format || 'png')
      const [duration, setDuration] = useState(saved.duration || 5)
      const [resolution, setResolution] = useState(saved.resolution || '720p')
      const [refs, setRefs] = useState(() => (Array.isArray(saved.refs) ? saved.refs : []))
      // 视频参考：只有吃参考视频的模型能选（能力表在 limits.videoCaps 里）
      const [videoRefs, setVideoRefs] = useState([])
      const [pickedChars, setPickedChars] = useState(() => (Array.isArray(saved.characters) ? saved.characters : []))
      const [folderId, setFolderId] = useState('')
      const [assetType, setAssetType] = useState('all')
      const [galleryFilter, setGalleryFilter] = useState('all')
      // 画廊分组维度：类型 / 日期 / 项目（默认按类型分栏，平铺一屏看不出哪张是什么）
      const [galleryGroup, setGalleryGroup] = useState('type')
      // 画廊的项目 / 子目录筛选：'*' = 全部项目，'' = 工作台，其余是会话工作目录
      const [projectKey, setProjectKey] = useState('*')
      const [folderKey, setFolderKey] = useState('*')
      const [picker, setPicker] = useState(null)
      const [charDraft, setCharDraft] = useState(null)
      const [toolSource, setToolSource] = useState(null)
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      // 图床自检的结果：成功显示拿到的公网链接，失败显示原因
      const [probe, setProbe] = useState('')
      const [probing, setProbing] = useState(false)
      // Electron 里 window.prompt 不可用，所有「输入一个名字」都走这个弹窗
      const [ask, setAsk] = useState(null)
      const aliveRef = useRef(true)

      /** 弹一个输入框，返回用户输入（取消返回 null）。 */
      const askText = (title, value = '', hint = '') => new Promise((resolve) => {
        setAsk({ title, hint, value, resolve })
      })

      /** 关掉输入框并把结果交回去。 */
      const answerAsk = (text) => {
        if (ask !== null) ask.resolve(text)
        setAsk(null)
      }

      const load = useCallback(async (silent) => {
        try {
          const data = await api('/state')
          if (!aliveRef.current) return
          setState(data)
          if (!silent) setError('')
        } catch (caught) {
          if (!aliveRef.current) return
          setError(`${T.loadFailed}：${caught.message}`)
        }
      }, [])

      useEffect(() => {
        aliveRef.current = true
        void load(false)
        return () => { aliveRef.current = false }
      }, [load])

      const jobs = state?.jobs ?? []
      const history = state?.history ?? []
      const runningJobs = jobs.filter((job) => job.status === 'running' || job.status === 'queued')
      const failedJobs = jobs.filter((job) => (job.status === 'failed' || job.status === 'cancelled') && !dismissed.includes(job.id))
      /*
       * 画布上的生成器节点会自己提交任务，但它自己不发请求：
       * 只要还有「提交中 / 还没认领到这一版产出」的节点，就按 POLL_MS 盯着 /state，
       * 否则任务跑完了也没人知道，节点上的图要等手动刷新才换得掉。
       * 这里扫的是所有画布：任务跑着的时候切到别的画布，回来时结果也该在。
       */
      const canvasJobPending = canvasStore.items.some((canvas) => {
        const canvasNodes = canvas.nodes ?? []
        // 工具 / 合成节点：还挂着任务号或运行号就继续刷 /state，直到结果认领回来
        const toolPending = canvasNodes.some((node) => {
          if (node.type !== 'tool' && node.type !== 'compose') return false
          const meta = node.hfsy ?? {}
          const hasJob = typeof meta.toolJobId === 'string' && meta.toolJobId !== ''
          const hasRun = typeof meta.toolRunId === 'string' && meta.toolRunId !== ''
          if (!hasJob && !hasRun) return false
          const startedAt = Number(meta.startedAt) || 0
          // 早就过了盯梢上限：别按 POLL_MS 刷到天荒地老
          return !(startedAt > 0 && Date.now() - startedAt > JOB_WATCH_MAX_MS)
        })
        if (toolPending) return true
        return canvasNodes.some((node) => {
        if (node.type !== 'generator') return false
        const meta = node.hfsy ?? {}
        const submitting = meta.submitting === true
        // 并行时一串任务号：只要还有一个没认领到产出，就继续刷
        const jobIds = generatorJobIds(meta)
        if (!submitting && jobIds.length === 0) return false
        const submittedAt = Number(meta.submittedAt) || 0
        // 老画布没有提交时间 / 早过了任务上限：拿不到结果了，别一直刷
        if (submittedAt <= 0 || Date.now() - submittedAt > JOB_WATCH_MAX_MS) return false
        const claimedIds = [meta.output?.historyId, ...(meta.extras ?? []).map((item) => item.historyId)].filter((id) => typeof id === 'string')
        const claimed = (jobId) => claimedIds.some((id) => String(id).startsWith(jobId))
        const waiting = jobIds.filter((jobId) => {
          if (claimed(jobId)) return false
          const known = jobs.find((job) => job.id === jobId)
          // 任务表里查不到、又早就过了「回填窗口」：重启前留下的死任务，刷也刷不出来
          if (known === undefined && Date.now() - submittedAt > JOB_STALE_MS) return false
          return known === undefined || (known.status !== 'failed' && known.status !== 'cancelled')
        })
        if (!submitting && waiting.length === 0) return false
        return waiting.length > 0 || submitting
        })
      })
      const hasRunning = runningJobs.length > 0 || canvasJobPending

      useEffect(() => {
        if (!hasRunning) return undefined
        const timer = window.setInterval(() => { void load(true) }, POLL_MS)
        return () => { window.clearInterval(timer) }
      }, [hasRunning, load])

      useEffect(() => {
        if (!hasRunning) return undefined
        const timer = window.setTimeout(() => { void load(true) }, 300)
        return () => { window.clearTimeout(timer) }
      }, [hasRunning, load])

      // 设置页草稿：服务端设置变了（首次拉取 / 保存后）就同步一次
      useEffect(() => {
        if (state?.settings === undefined) return
        setDraft((current) => (current === null ? state.settings : current))
      }, [state])

      // 宿主第一轮拉价目表可能还没回来，这里补几次
      useEffect(() => {
        if (state === undefined || state?.pricing?.ok !== false) return undefined
        const timer = window.setTimeout(() => { void load(true) }, 2500)
        return () => { window.clearTimeout(timer) }
      }, [state, load])

      // 画布上刚发出的任务出结果了：把新条目排队放到视口中央
      useEffect(() => {
        if (beforeGenerateRef.current === null) return
        const before = beforeGenerateRef.current
        const fresh = history.filter((entry) => !before.has(entry.id))
        if (fresh.length === 0) return
        beforeGenerateRef.current = null
        setPlaceIds(fresh.map((entry) => entry.id))
      }, [history])

      const models = state?.models ?? { image: [], video: [], upscale: [] }
      const kind = mode === 'video' ? 'video' : 'image'
      const pool = kind === 'video' ? models.video : models.image
      const activeModel = pool.includes(model) ? model : (pool[0] ?? '')
      // 中转文档里识别出来的约束（时长 / 分辨率 / 需几张图 / 提示词上限）
      const activeSpec = specOf(state?.specs, activeModel)

      useEffect(() => {
        if (kind !== 'video') return
        const match = /(480|720|1080)/u.exec(activeModel)
        if (match !== null) setResolution(`${match[1]}p`)
      }, [kind, activeModel])

      // 换模型时长区间会变（海螺 5~15、万相 2~30），越界就夹回来
      useEffect(() => {
        if (kind !== 'video') return
        const range = videoRange(state?.limits, activeModel)
        if (duration < range.min) setDuration(range.min)
        else if (duration > range.max) setDuration(range.max)
      }, [kind, activeModel, duration, state?.limits])

      // 文档写明了可选分辨率的，当前档不在里面就换到第一档
      useEffect(() => {
        if (kind !== 'video') return
        const list = activeSpec?.resolutions
        if (Array.isArray(list) && list.length > 0 && !list.includes(resolution)) setResolution(list[0])
      }, [kind, activeModel, resolution, activeSpec])

      /* ---- 价格 ---- */
      const pricing = state?.pricing ?? { ok: false, models: {}, currency: '$', error: '' }
      const money = (value) => moneyText(pricing, value)
      const priceOf = (id) => (pricing.models ? pricing.models[id] : undefined)

      const optionLabel = (id) => modelOptionLabel(pricing, id)

      const priceLine = (id) => {
        const item = priceOf(id)
        if (item === undefined) return h('span', { className: 'hs-price' }, pricing.ok ? T.priceUnset : '…')
        const units = billingUnits(item, kind, duration, count)
        const suffix = unitSuffix(item)
        const total = item.price * units
        if (units > 1) return h('span', { className: 'hs-price' }, `${money(item.price)}${suffix} ×${units} ≈ ${money(total)}`)
        return h('span', { className: 'hs-price' }, `${money(item.price)}${suffix}`)
      }

      const estimate = (() => {
        const item = priceOf(activeModel)
        if (item === undefined) return ''
        const total = item.price * billingUnits(item, kind, duration, count)
        return `${T.estimate} ${money(total)}`
      })()

      useEffect(() => {
        const payload = { mode, model: activeModel, prompt, size, customSize, quality, count, format, duration, resolution, refs, characters: pickedChars }
        writeForm(payload)
      }, [mode, activeModel, prompt, size, customSize, quality, count, format, duration, resolution, refs, pickedChars])

      useEffect(() => {
        if (lightbox === null) return undefined
        const onKey = (event) => { if (event.key === 'Escape') setLightbox(null) }
        window.addEventListener('keydown', onKey)
        return () => { window.removeEventListener('keydown', onKey) }
      }, [lightbox])

      useEffect(() => {
        if (toast === '') return undefined
        const timer = window.setTimeout(() => setToast(''), 1800)
        return () => { window.clearTimeout(timer) }
      }, [toast])

      const generate = async () => {
        if (prompt.trim() === '' || busy) return
        // 记下此刻已有结果，出图回来后靠差集挑出「这次新生成的」放上画布
        beforeGenerateRef.current = new Set(history.map((entry) => entry.id))
        setBusy(true)
        setError('')
        try {
          await api('/generate', {
            method: 'POST',
            body: {
              kind,
              model: activeModel,
              prompt,
              size: customSize.trim() !== '' ? customSize.trim() : size,
              quality,
              count,
              format,
              duration,
              resolution,
              refs: mode === 'ref' || mode === 'video' ? refs : [],
              videos: mode === 'video' ? videoRefs : [],
              characters: mode === 'ref' ? pickedChars : [],
            },
          })
          await load(true)
          setView('create')
        } catch (caught) {
          setError(caught.message)
        } finally {
          setBusy(false)
        }
      }

      const cancelJob = async (job) => {
        try {
          await api(`/jobs/${encodeURIComponent(job.id)}`, { method: 'POST' })
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const deleteEntry = async (entry) => {
        if (!window.confirm(T.confirmDelete)) return
        try {
          await api('/history/delete', { method: 'POST', body: { id: entry.id } })
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const copyPath = async (entry) => {
        const full = `${state?.config?.outputDir ?? ''}/${entry.rel}`
        try {
          await navigator.clipboard.writeText(full)
          setToast(T.copied)
        } catch {
          setError(`复制失败，路径是：${full}`)
        }
      }

      const openFolder = async () => {
        try {
          await api('/open-output', { method: 'POST' })
        } catch (caught) {
          setError(caught.message)
        }
      }

      /* ---- 收藏 / 角色 / 工具 ---- */
      const favoriteIds = new Set((state?.favorites?.items ?? []).map((item) => item.rel))
      const allFavorites = state?.favorites?.items ?? []
      const folders = state?.favorites?.folders ?? []
      const favorites = folderId === '' ? allFavorites : allFavorites.filter((item) => item.folderId === folderId)
      // 素材分类筛选：'all' = 不分类，其余按 type 过滤
      const shownFavorites = assetType === 'all' ? favorites : favorites.filter((item) => (item.type ?? 'other') === assetType)
      const characters = state?.characters?.items ?? []
      const maxRefs = state?.limits?.maxRefs ?? 4

      const addRef = (entry) => {
        setRefs((current) => (current.includes(entry.rel) ? current : [...current, entry.rel].slice(0, maxRefs)))
        setMode('ref')
        setToast(`${T.refs} +1`)
      }

      /* ---- 项目 / 子目录 ---- */

      /* ---- 素材：分类 / 设为角色 ---- */

      const setFavoriteType = async (favorite, type) => {
        try {
          await api('/favorites/set', { method: 'POST', body: { id: favorite.id, type } })
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const renameFavorite = async (favorite) => {
        const fallback = favorite.name || favorite.rel.split('/').pop() || ''
        const name = await askText(T.assetRenamePrompt, fallback)
        if (name === null || name.trim() === '') return
        try {
          await api('/favorites/set', { method: 'POST', body: { id: favorite.id, name: name.trim() } })
          await load(true)
          setToast(T.saved)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const favoriteToCharacter = async (favorite) => {
        const fallback = favorite.name || favorite.rel.split('/').pop() || ''
        const name = await askText(T.characterName, fallback)
        if (name === null || name.trim() === '') return
        try {
          await api('/characters/save', { method: 'POST', body: { name: name.trim(), refs: [favorite.rel], description: '' } })
          await api('/favorites/set', { method: 'POST', body: { id: favorite.id, type: 'character' } })
          await load(true)
          setToast(T.saved)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const newProjectFolder = async () => {
        if (projectKey === '*') return
        const name = await askText(T.subfolderName)
        if (name === null || name.trim() === '') return
        try {
          await api('/library/folder', { method: 'POST', body: { project: projectKey, action: 'create', name: name.trim() } })
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const archiveEntry = async (entry) => {
        const current = typeof entry.folder === 'string' ? entry.folder : ''
        const answer = await askText(T.archivePrompt, current, T.archiveHint)
        if (answer === null) return
        try {
          await api('/library/move', { method: 'POST', body: { ids: [entry.id], folder: answer.trim() } })
          await load(true)
          setToast(T.saved)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const toggleFavorite = async (entry) => {
        const hit = allFavorites.find((item) => item.rel === entry.rel)
        try {
          if (hit === undefined) {
            await api('/favorites/add', { method: 'POST', body: { rel: entry.rel } })
            setToast(T.favorited)
          } else {
            await api('/favorites/remove', { method: 'POST', body: { id: hit.id } })
            setToast(T.unfavorite)
          }
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const newFolder = async () => {
        const name = await askText(T.folderName)
        if (name === null || name.trim() === '') return
        try {
          await api('/favorites/folder', { method: 'POST', body: { action: 'create', name: name.trim() } })
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const saveCharacter = async (draft) => {
        try {
          await api('/characters/save', { method: 'POST', body: draft })
          setCharDraft(null)
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const deleteCharacter = async (id) => {
        try {
          await api('/characters/delete', { method: 'POST', body: { id } })
          setPickedChars((current) => current.filter((item) => item !== id))
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const saveSettings = async () => {
        if (draft === null || saving) return
        setSaving(true)
        try {
          const data = await api('/settings', { method: 'POST', body: draft })
          setDraft(data.settings)
          setToast(T.saved)
          await load(true)
        } catch (caught) {
          setError(caught.message)
        } finally {
          setSaving(false)
        }
      }

      /** 图床自检：先把草稿存了再试，否则测的是旧令牌。 */
      const probeHost = async () => {
        if (probing) return
        setProbing(true)
        setProbe('')
        try {
          if (draft !== null && JSON.stringify(draft) !== JSON.stringify(state?.settings ?? null)) {
            const saved = await api('/settings', { method: 'POST', body: draft })
            setDraft(saved.settings)
            await load(true)
          }
          const data = await api('/refs/probe', { method: 'POST' })
          setProbe(`${T.probeOk} ${data.url}`)
        } catch (caught) {
          setProbe(`${T.probeBad} ${caught.message}`)
        } finally {
          setProbing(false)
        }
      }

      const runUpscale = async (source, modelId, targetSize) => {
        try {
          await api('/generate', {
            method: 'POST',
            body: { kind: 'image', tool: 'upscale', model: modelId, size: targetSize, prompt: '', refs: [source], count: 1, format: 'png' },
          })
          setToolSource(null)
          setView('create')
          await load(true)
        } catch (caught) {
          setError(caught.message)
        }
      }

      const config = state?.config
      const sizeValue = SIZE_PRESETS.some((item) => item.value === size) ? size : ''
      const favCount = allFavorites.length
      const stats = state?.stats ?? { count: 0, bytes: 0 }
      const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(state?.settings ?? null)

      const patchDraft = (fn) => setDraft((current) => (current === null ? current : fn(current)))
      const moveQueue = (field, index, delta) => patchDraft((current) => {
        const list = [...current[field]]
        const target = index + delta
        if (target < 0 || target >= list.length) return current
        ;[list[index], list[target]] = [list[target], list[index]]
        return { ...current, [field]: list }
      })
      const addQueue = (field, id) => patchDraft((current) => (
        current[field].includes(id) ? current : { ...current, [field]: [...current[field], id] }
      ))
      const removeQueue = (field, index) => patchDraft((current) => {
        if (current[field].length <= 1) return current
        return { ...current, [field]: current[field].filter((_, at) => at !== index) }
      })
      const updateResolution = (index, patch) => patchDraft((current) => ({
        ...current,
        resolutions: current.resolutions.map((item, at) => (at === index ? { ...item, ...patch } : item)),
      }))
      const addResolution = () => patchDraft((current) => ({
        ...current,
        resolutions: [...current.resolutions, {
          id: `preset-${current.resolutions.length + 1}-${Math.random().toString(36).slice(2, 5)}`,
          label: '新预设',
          size: '1024x1024',
          model: '',
        }],
      }))
      const removeResolution = (index) => patchDraft((current) => (
        current.resolutions.length <= 1 ? current : { ...current, resolutions: current.resolutions.filter((_, at) => at !== index) }
      ))

      /* ---- 视图数据 ---- */

      // 项目 = 生成它的那个会话的工作目录；工具调用才有，工作台里点的是空串
      const projectOf = (entry) => (typeof entry.project === 'string' ? entry.project : '')
      const projectLabel = (key) => {
        if (key === '') return T.workbenchProject
        const parts = key.split(/[\\/]/u).filter(Boolean)
        return parts[parts.length - 1] ?? key
      }
      const projectCounts = new Map()
      for (const entry of history) {
        const key = projectOf(entry)
        projectCounts.set(key, (projectCounts.get(key) ?? 0) + 1)
      }
      const projectList = [...projectCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([key, count]) => ({ key, count }))
      const folderList = projectKey === '*'
        ? []
        : (state?.library?.folders?.[projectKey] ?? [])

      const galleryItems = history.filter((entry) => {
        if (projectKey !== '*' && projectOf(entry) !== projectKey) return false
        if (folderKey !== '*') {
          const folder = typeof entry.folder === 'string' ? entry.folder : ''
          if (folder !== folderKey) return false
        }
        if (galleryFilter === 'all') return true
        // 和分组共用同一套分类：4K 页签不会再因为 'upscale4k' ≠ 'upscale' 而空掉
        return galleryKindOf(entry) === galleryFilter
      })

      /* ---- 分组展示：类型 / 日期 / 项目 ---- */
      const galleryDayOf = (entry) => {
        const created = Number(entry?.createdAt) || 0
        const date = new Date(created)
        const today = new Date()
        const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
        const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
        const days = Math.round((todayStart.getTime() - start.getTime()) / 86_400_000)
        if (days <= 0) return { key: 'today', label: T.groupToday }
        if (days === 1) return { key: 'yesterday', label: T.groupYesterday }
        const pad = (value) => String(value).padStart(2, '0')
        return {
          key: `d${start.getTime()}`,
          label: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
        }
      }
      const groupGallery = (items, mode) => {
        if (mode === 'day' || mode === 'project') {
          const map = new Map()
          for (const entry of items) {
            const group = mode === 'day'
              ? galleryDayOf(entry)
              : { key: projectOf(entry) === '' ? '__local' : projectOf(entry), label: projectLabel(projectOf(entry)) }
            if (!map.has(group.key)) map.set(group.key, { key: group.key, label: group.label, items: [] })
            map.get(group.key).items.push(entry)
          }
          return [...map.values()]
        }
        // 类型：固定顺序，空组不占位置
        return GALLERY_KIND_ORDER
          .map((kind) => ({
            key: kind,
            label: T[GALLERY_KIND_LABEL[kind]],
            items: items.filter((entry) => galleryKindOf(entry) === kind),
          }))
          .filter((group) => group.items.length > 0)
      }
      const latest = history.filter((entry) => entry.kind === 'image').slice(0, 6)
      const historyByRel = new Map(history.map((entry) => [entry.rel, entry]))

      const viewMeta = {
        canvas: { title: T.navCanvas, hint: T.navCanvasHint },
        create: { title: T.navCreate, hint: T.navCreateHint },
        gallery: { title: T.navGallery, hint: T.navGalleryHint },
        favorites: { title: T.navFavorites, hint: T.navFavoritesHint },
        characters: { title: T.navCharacters, hint: T.navCharactersHint },
        tools: { title: T.navTools, hint: T.navToolsHint },
        settings: { title: T.navSettings, hint: T.navSettingsHint },
      }[view]

      /* ---- 子视图 ---- */

      // 视频模式能吃哪些素材，按当前模型的能力表来（不支持参考视频的模型直接不给选）
      const videoCaps = mode === 'video' ? videoCapsOf(state?.limits, state?.specs, activeModel) : undefined
      const maxVideoRefs = videoRefLimit(videoCaps)
      const canVideoRefs = mode === 'video' && maxVideoRefs > 0

      const refsField = h(Field, {
        label: `${T.refs} ${refs.length}/${maxRefs}`,
        extra: h('button', { type: 'button', className: 'hs-link', onClick: () => setPicker('refs') }, `+ ${T.addRefs}`),
      },
      refs.length === 0
        ? h('div', { className: 'hs-note' }, T.refsHint)
        : h('div', { className: 'hs-chips' },
          refs.map((rel) => h('div', { key: rel, className: 'hs-ref' },
            h('img', { src: fileSrc(rel), alt: '' }),
            h('button', { type: 'button', className: 'hs-ref-x', title: T.remove, onClick: () => setRefs((current) => current.filter((item) => item !== rel)) }, '×'))),
          h('button', { type: 'button', className: 'hs-link', onClick: () => setRefs([]) }, T.clearRefs)))

      const videoRefsField = h(Field, {
        label: `${T.refVideos} ${videoRefs.length}${Number.isFinite(maxVideoRefs) ? `/${maxVideoRefs}` : ''}`,
        extra: canVideoRefs
          ? h('button', { type: 'button', className: 'hs-link', onClick: () => setPicker('videos') }, `+ ${T.refVideos}`)
          : null,
      },
      canVideoRefs
        ? (videoRefs.length === 0
          ? h('div', { className: 'hs-note' }, T.videoRefsHint)
          : h('div', { className: 'hs-chips' },
            videoRefs.map((rel) => h('div', { key: rel, className: 'hs-ref' },
              h('video', { src: fileSrc(rel), muted: true, preload: 'metadata' }),
              h('button', { type: 'button', className: 'hs-ref-x', title: T.remove, onClick: () => setVideoRefs((current) => current.filter((item) => item !== rel)) }, '×'))),
            h('button', { type: 'button', className: 'hs-link', onClick: () => setVideoRefs([]) }, T.clearRefs)))
        : h('div', { className: 'hs-note' }, `${activeModel || T.video} ${T.noVideoRefs}`))

      const charsField = h(Field, {
        label: T.characters,
        extra: refs.length === 0
          ? h('span', { className: 'hs-price' }, T.noCharRefs)
          : h('button', { type: 'button', className: 'hs-link', onClick: () => setCharDraft({ refs }) }, `+ ${T.addCharacter}`),
      },
      characters.length === 0
        ? h('div', { className: 'hs-note' }, T.characterEmpty)
        : h('div', { className: 'hs-chips' }, characters.map((character) => h('button', {
          key: character.id,
          type: 'button',
          className: 'hs-pill',
          'data-active': String(pickedChars.includes(character.id)),
          title: [character.name, character.description].filter(Boolean).join(' · '),
          onClick: () => setPickedChars((current) => (current.includes(character.id) ? current.filter((item) => item !== character.id) : [...current, character.id])),
          onContextMenu: (event) => {
            event.preventDefault()
            if (window.confirm(`${T.deleteCharacter}：${character.name}?`)) void deleteCharacter(character.id)
          },
        }, character.name))))

      const formCard = h('section', { className: 'hs-card' },
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.title),
          h('span', { className: 'hs-grow' }),
          h('span', { className: 'hs-muted' }, mode === 'video' ? T.video : mode === 'ref' ? T.modeRef : T.image)),
        h('div', { className: 'hs-tabs' },
          h('button', { type: 'button', className: 'hs-tab', 'data-active': String(mode === 'text'), onClick: () => setMode('text') }, T.modeText),
          h('button', { type: 'button', className: 'hs-tab', 'data-active': String(mode === 'ref'), onClick: () => setMode('ref') }, T.modeRef),
          h('button', { type: 'button', className: 'hs-tab', 'data-active': String(mode === 'video'), onClick: () => setMode('video') }, T.modeVideo)),
        h('div', { className: 'hs-modehint' },
          mode === 'video' ? T.modeVideoHint : mode === 'ref' ? T.modeRefHint : T.modeTextHint),

        mode === 'video' ? h('div', { className: 'hs-note' }, T.videoNote) : null,

        h(Field, { label: T.model, extra: priceLine(activeModel) },
          h('select', {
            className: 'hs-control',
            value: activeModel,
            onChange: (event) => setModel(event.target.value),
            disabled: pool.length === 0,
          }, pool.length === 0 ? h('option', { value: '' }, '—') : pool.map((id) => h('option', { key: id, value: id }, optionLabel(id))))),

        h(Field, { label: T.prompt, extra: h('span', null, `${prompt.length}/8000`) },
          h('textarea', {
            className: 'hs-control',
            value: prompt,
            placeholder: T.promptPlaceholder,
            spellCheck: false,
            onChange: (event) => setPrompt(event.target.value),
            onKeyDown: (event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                void generate()
              }
            },
          })),

        mode === 'ref' ? refsField : null,
        mode === 'ref' ? charsField : null,
        mode === 'video' ? refsField : null,
        mode === 'video' ? videoRefsField : null,

        mode === 'video'
          ? h('div', { className: 'hs-row2' },
            h(Field, { label: T.duration },
              h('select', { className: 'hs-control', value: String(duration), onChange: (event) => setDuration(Number(event.target.value)) },
                durationChoices(state?.limits, activeModel, duration).map((value) => h('option', { key: value, value: String(value) }, `${value}s`)))),
            h(Field, { label: T.resolution },
              h('select', { className: 'hs-control', value: resolution, onChange: (event) => setResolution(event.target.value) },
                // 文档写了可选分辨率的就用文档的，没写就退回默认三档
                (specOf(state?.specs, activeModel)?.resolutions ?? ['480p', '720p', '1080p'])
                  .map((value) => h('option', { key: value, value }, value)))))
          : h(Field, { label: T.size },
            h('div', { className: 'hs-chips' },
              SIZE_PRESETS.map((item) => h('button', {
                key: item.value,
                type: 'button',
                className: 'hs-pill',
                'data-active': String(sizeValue === item.value && customSize.trim() === ''),
                onClick: () => { setSize(item.value); setCustomSize('') },
              }, `${item.label} · ${item.value}`)),
              h('input', {
                className: 'hs-control',
                style: { width: '128px', height: '30px', borderRadius: '999px', fontSize: '12px' },
                placeholder: T.customSize,
                value: customSize,
                onChange: (event) => setCustomSize(event.target.value),
              }))),

        mode === 'video'
          ? null
          : h('div', { className: 'hs-row3' },
            h(Field, { label: T.quality },
              h('select', { className: 'hs-control', value: quality, onChange: (event) => setQuality(event.target.value) },
                QUALITIES.map((value) => h('option', { key: value, value }, value)))),
            h(Field, { label: T.count },
              h('select', { className: 'hs-control', value: String(count), onChange: (event) => setCount(Number(event.target.value)) },
                [1, 2, 3, 4].map((value) => h('option', { key: value, value: String(value) }, `${value}`)))),
            h(Field, { label: T.format },
              h('select', { className: 'hs-control', value: format, onChange: (event) => setFormat(event.target.value) },
                FORMATS.map((value) => h('option', { key: value, value }, value))))),

        /* 中转文档里的硬约束，换模型就跟着换 */
        specHint(activeSpec) === ''
          ? null
          : h('div', { className: 'hs-note', title: activeSpec?.note ?? '' }, `${activeModel}：${specHint(activeSpec)}`),

        h(Field, { label: T.presets },
          h('div', { className: 'hs-chips' },
            STYLE_PRESETS.map((item) => h('button', {
              key: item.label,
              type: 'button',
              className: 'hs-pill',
              onClick: () => setPrompt((current) => (current.trim() === '' ? item.text : `${current.replace(/[,，\s]+$/u, '')}, ${item.text}`)),
            }, item.label)))),

        h('div', { className: 'hs-actions' },
          h('button', {
            type: 'button',
            className: 'hs-button primary',
            disabled: busy || prompt.trim() === '' || activeModel === '',
            onClick: () => void generate(),
          }, busy ? T.generating : (estimate === '' ? T.generate : `${T.generate} · ${estimate}`)),
          h('button', { type: 'button', className: 'hs-button', style: { flex: '0 0 96px' }, onClick: () => setPrompt('') }, T.clear)),

        config
          ? h('div', { className: 'hs-note' },
            `${T.limit} ${config.maxConcurrent} · ${T.total} ${stats.count} ${T.items} · ${formatBytes(stats.bytes)}`)
          : null)

      const jobsColumn = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } },
        runningJobs.length > 0
          ? h('section', { className: 'hs-card' },
            h('div', { className: 'hs-card-head' }, h('h2', null, T.running), h('span', { className: 'hs-muted' }, `${runningJobs.length}`)),
            h('div', null, runningJobs.map((job) => h(JobCard, { key: job.id, job, onCancel: cancelJob }))))
          : null,

        failedJobs.length > 0
          ? h('section', { className: 'hs-card' },
            h('div', { className: 'hs-card-head' }, h('h2', null, T.failedSection), h('span', { className: 'hs-muted' }, `${failedJobs.length}`)),
            h('div', null, failedJobs.map((job) => h(JobCard, {
              key: job.id,
              job,
              onDismiss: (item) => setDismissed((current) => [...current, item.id]),
            }))))
          : null,

        h('section', { className: 'hs-card' },
          h('div', { className: 'hs-card-head' },
            h('h2', null, T.latest),
            h('span', { className: 'hs-muted' }, `${stats.count} ${T.items}`),
            h('span', { className: 'hs-grow' }),
            h('button', { type: 'button', className: 'hs-pill', onClick: () => setView('gallery') }, T.seeAll)),
          latest.length === 0
            ? h('div', { className: 'hs-empty' },
              h(StudioGlyph, { size: 36 }),
              h('div', null, state === null ? T.loading : runningJobs.length > 0 ? T.runningEmpty : T.empty))
            : h('div', { className: 'hs-grid' }, latest.map((entry) => h(Tile, {
              key: entry.id,
              entry,
              onOpen: setLightbox,
              onCopy: copyPath,
              favorited: favoriteIds.has(entry.rel),
              onFavorite: toggleFavorite,
              onUseAsRef: addRef,
              onUpscale: (item) => setToolSource(item.rel),
            })))),

        h('section', { className: 'hs-card' },
          h('div', { className: 'hs-card-head' }, h('h2', null, T.overview), h('span', { className: 'hs-grow' }), h('span', { className: 'hs-muted' }, formatBytes(stats.bytes))),
          h('div', { className: 'hs-stats' },
            h('div', { className: 'hs-stat' }, h('b', null, `${stats.count}`), h('span', null, T.statsItems)),
            h('div', { className: 'hs-stat' }, h('b', null, `${favCount}`), h('span', null, T.statsFav)),
            h('div', { className: 'hs-stat' }, h('b', null, `${characters.length}`), h('span', null, T.statsChar)),
            h('div', { className: 'hs-stat' }, h('b', null, `${history.filter((entry) => entry.kind === 'video').length}`), h('span', null, T.video)))))

      const galleryView = h('section', { className: 'hs-card' },
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.navGallery),
          h('span', { className: 'hs-muted' }, `${galleryItems.length} / ${stats.count}`),
          h('span', { className: 'hs-grow' }),
          h('div', { className: 'hs-tabs ghost' },
            ['all', 'image', 'video', 'upscale', 'tool'].map((key) => h('button', {
              key,
              type: 'button',
              className: 'hs-tab',
              'data-active': String(galleryFilter === key),
              onClick: () => setGalleryFilter(key),
            }, T.filters[key])))),

        // 项目：工具调用按会话工作目录自动归组，工作台里点的归到「工作台」
        h('div', { className: 'hs-chips' },
          h('button', {
            type: 'button',
            className: 'hs-pill',
            'data-active': String(projectKey === '*'),
            onClick: () => { setProjectKey('*'); setFolderKey('*') },
          }, T.allProjects),
          projectList.map((item) => h('button', {
            key: item.key === '' ? '__local' : item.key,
            type: 'button',
            className: 'hs-pill',
            'data-active': String(projectKey === item.key),
            title: item.key === '' ? T.workbenchProject : item.key,
            onClick: () => { setProjectKey(item.key); setFolderKey('*') },
          }, `${projectLabel(item.key)} · ${item.count}`))),

        // 选定项目后才显示子目录
        projectKey === '*'
          ? null
          : h('div', { className: 'hs-chips' },
            h('button', { type: 'button', className: 'hs-pill', 'data-active': String(folderKey === '*'), onClick: () => setFolderKey('*') }, T.allSubfolders),
            h('button', { type: 'button', className: 'hs-pill', 'data-active': String(folderKey === ''), onClick: () => setFolderKey('') }, T.unsorted),
            folderList.map((name) => h('button', {
              key: name,
              type: 'button',
              className: 'hs-pill',
              'data-active': String(folderKey === name),
              onClick: () => setFolderKey(name),
            }, name)),
            h('button', { type: 'button', className: 'hs-pill', onClick: () => void newProjectFolder() }, `+ ${T.newSubfolder}`)),

        // 分组维度：默认按类型分栏；按项目分栏时磁贴不再重复标项目名
        h('div', { className: 'hs-chips' },
          h('span', { className: 'hs-chips-label' }, T.groupBy),
          [['type', T.groupType], ['day', T.groupDay], ['project', T.groupProject]].map(([key, label]) => h('button', {
            key,
            type: 'button',
            className: 'hs-pill',
            'data-active': String(galleryGroup === key),
            onClick: () => setGalleryGroup(key),
          }, label))),

        galleryItems.length === 0
          ? h('div', { className: 'hs-empty' }, h(StudioGlyph, { size: 36 }), h('div', null, T.emptyHistory))
          : groupGallery(galleryItems, galleryGroup).map((group) => h('section', { key: group.key, className: 'hs-gallery-group' },
            h('div', { className: 'hs-group-head' },
              h('span', { className: 'hs-group-title' }, group.label),
              h('span', { className: 'hs-group-count' }, String(group.items.length))),
            h('div', { className: 'hs-grid' }, group.items.map((entry) => h(Tile, {
              key: entry.id,
              entry,
              projectLabel: galleryGroup === 'project' || projectKey !== '*' ? '' : projectLabel(projectOf(entry)),
              onOpen: setLightbox,
              onCopy: copyPath,
              onDelete: deleteEntry,
              favorited: favoriteIds.has(entry.rel),
              onFavorite: toggleFavorite,
              onUseAsRef: addRef,
              onUpscale: (item) => setToolSource(item.rel),
              onArchive: projectKey === '*' ? undefined : archiveEntry,
            }))))))

      const favoritesView = h('section', { className: 'hs-card' },
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.navFavorites),
          h('span', { className: 'hs-muted' }, `${favorites.length}`),
          h('span', { className: 'hs-grow' }),
          h('span', { className: 'hs-muted hs-hint-inline', title: T.assetHint }, T.assetHint),
          h('button', { type: 'button', className: 'hs-pill', onClick: () => void newFolder() }, `+ ${T.newFolder}`)),
        h('div', { className: 'hs-chips' },
          h('button', { type: 'button', className: 'hs-pill', 'data-active': String(folderId === ''), onClick: () => setFolderId('') }, T.allFolders),
          folders.map((folder) => h('button', {
            key: folder.id,
            type: 'button',
            className: 'hs-pill',
            'data-active': String(folderId === folder.id),
            onClick: () => setFolderId(folder.id),
          }, folder.name))),
        // 分类：素材可以标成角色 / 场景 / 道具 / 风格
        h('div', { className: 'hs-chips' },
          ['all', 'character', 'scene', 'prop', 'style', 'other'].map((key) => h('button', {
            key,
            type: 'button',
            className: 'hs-pill',
            'data-active': String(assetType === key),
            onClick: () => setAssetType(key),
          }, T.assetTypes[key]))),
        shownFavorites.length === 0
          ? h('div', { className: 'hs-empty' }, h(StudioGlyph, { size: 36 }), h('div', null, T.favEmpty))
          : h('div', { className: 'hs-grid' }, shownFavorites.map((favorite) => h('div', { key: favorite.id, className: 'hs-asset' },
            h(Tile, {
              entry: historyByRel.get(favorite.rel) ?? {
                id: favorite.id,
                rel: favorite.rel,
                file: favorite.rel.split('/').pop(),
                kind: favorite.rel.endsWith('.mp4') ? 'video' : 'image',
                prompt: favorite.rel.split('/').pop(),
                model: '—',
                createdAt: favorite.createdAt,
              },
              onOpen: setLightbox,
              onCopy: copyPath,
              favorited: true,
              onFavorite: () => toggleFavorite(favorite),
              onUseAsRef: addRef,
              onUpscale: (item) => setToolSource(item.rel),
            }),
            h('div', { className: 'hs-asset-bar' },
              h('select', {
                className: 'hs-control hs-asset-type',
                value: favorite.type ?? 'other',
                title: T.assetTypeLabel,
                onChange: (event) => void setFavoriteType(favorite, event.target.value),
              }, ['character', 'scene', 'prop', 'style', 'other'].map((key) => h('option', { key, value: key }, T.assetTypes[key]))),
              h('button', {
                type: 'button',
                className: 'hs-mini',
                title: T.assetRename,
                onClick: () => void renameFavorite(favorite),
              }, '✎'),
              h('button', {
                type: 'button',
                className: 'hs-mini',
                title: T.setAsCharacter,
                onClick: () => void favoriteToCharacter(favorite),
              }, T.setAsCharacter))))))

      const charactersView = h('section', { className: 'hs-card' },
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.navCharacters),
          h('span', { className: 'hs-muted' }, `${characters.length}`),
          h('span', { className: 'hs-grow' }),
          h('button', {
            type: 'button',
            className: 'hs-pill',
            disabled: refs.length === 0,
            title: refs.length === 0 ? T.noCharRefs : T.fromRefs,
            onClick: () => setCharDraft({ refs }),
          }, `+ ${T.addCharacter}`)),
        characters.length === 0
          ? h('div', { className: 'hs-empty' }, h(NavIcon, { name: 'characters' }), h('div', null, T.characterEmpty))
          : h('div', { className: 'hs-cards' }, characters.map((character) => h('div', { key: character.id, className: 'hs-charcard' },
            h('div', { className: 'hs-charcard-top' },
              h('img', { className: 'hs-thumb', src: fileSrc(character.refs[0] ?? ''), alt: '' }),
              h('div', { style: { minWidth: 0 } },
                h('div', { className: 'hs-charcard-name' }, character.name),
                h('div', { className: 'hs-charcard-desc' }, character.description || '—'))),
            h('div', { className: 'hs-charcard-acts' },
              h('button', {
                type: 'button',
                className: 'hs-button primary',
                onClick: () => {
                  setPickedChars((current) => (current.includes(character.id) ? current : [...current, character.id]))
                  setMode('ref')
                  setView('create')
                  setToast(`${T.useChar} ${character.name}`)
                },
              }, T.useChar),
              h('button', { type: 'button', className: 'hs-button', onClick: () => void deleteCharacter(character.id) }, T.deleteCharacter))))))

      const toolsView = h('section', { className: 'hs-card', style: { maxWidth: '760px' } },
        h('div', { className: 'hs-card-head' }, h('h2', null, T.tools), h('span', { className: 'hs-muted' }, `${models.upscale.length}`)),
        h('div', { className: 'hs-charcard' },
          h('div', { className: 'hs-charcard-top' },
            h('div', { style: { display: 'grid', placeItems: 'center', width: '72px', height: '72px', borderRadius: '18px', background: 'var(--dsw-alias-bg-layer-2,#161618)' } }, h(NavIcon, { name: 'tools' })),
            h('div', { style: { minWidth: 0 } },
              h('div', { className: 'hs-charcard-name' }, T.upscale),
              h('div', { className: 'hs-charcard-desc' }, T.upscaleHint))),
          h('div', { className: 'hs-note' }, T.upscaleNote),
          h('div', { className: 'hs-chips' },
            h('span', { className: 'hs-pill', style: { cursor: 'default' } }, '3840 \u00d7 2160'),
            h('span', { className: 'hs-pill', style: { cursor: 'default' } }, '2160 \u00d7 3840')),
          h('div', { className: 'hs-charcard-acts' },
            h('button', {
              type: 'button',
              className: 'hs-button primary',
              style: { flex: '0 0 auto', padding: '0 20px' },
              onClick: () => setPicker('upscale'),
            }, T.toolOpen))))

      const queueEditor = (field, models) => {
        const list = draft === null ? [] : draft[field]
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('div', { className: 'hs-subhead' },
            h('span', null, field === 'imageQueue' ? T.imageQueue : T.videoQueue),
            h('span', { className: 'hs-grow' }),
            h('span', null, `${list.length}`)),
          list.map((id, index) => {
            const price = priceOf(id)
            return h('div', { key: id, className: 'hs-qrow' },
              h('span', { className: 'hs-qidx' }, `${index + 1}`),
              h('span', { className: 'hs-qname' }, id),
              h('span', { className: 'hs-qprice' }, price === undefined ? '' : `${money(price.price)}${unitSuffix(price)}`),
              h('button', {
                type: 'button',
                className: 'hs-iconbtn',
                title: T.up,
                disabled: index === 0,
                onClick: () => moveQueue(field, index, -1),
              }, '\u2191'),
              h('button', {
                type: 'button',
                className: 'hs-iconbtn',
                title: T.down,
                disabled: index === list.length - 1,
                onClick: () => moveQueue(field, index, 1),
              }, '\u2193'),
              h('button', {
                type: 'button',
                className: 'hs-iconbtn',
                title: T.remove,
                disabled: list.length <= 1,
                onClick: () => removeQueue(field, index),
              }, '\u00d7'))
          }),
          h('select', {
            className: 'hs-control',
            style: { width: '220px', height: '34px', borderRadius: '10px', fontSize: '12px' },
            value: '',
            onChange: (event) => {
              if (event.target.value !== '') addQueue(field, event.target.value)
              event.target.value = ''
            },
          },
          h('option', { value: '' }, `+ ${T.addModel}`),
          models.filter((id) => !list.includes(id)).map((id) => h('option', { key: id, value: id }, id))))
      }

      const resolutionEditor = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        h('div', { className: 'hs-preset' },
          h('span', { className: 'hs-subhead', style: { margin: 0 } }, T.presetLabel),
          h('span', { className: 'hs-subhead', style: { margin: 0 } }, T.presetSize),
          h('span', { className: 'hs-subhead', style: { margin: 0 } }, T.presetModel),
          h('span')),
        (draft === null ? [] : draft.resolutions).map((item, index) => h('div', { key: item.id, className: 'hs-preset' },
          h('input', {
            className: 'hs-control',
            value: item.label,
            maxLength: 24,
            onChange: (event) => updateResolution(index, { label: event.target.value }),
          }),
          h('input', {
            className: 'hs-control',
            value: item.size,
            onChange: (event) => updateResolution(index, { size: event.target.value }),
            placeholder: '1024x1024',
          }),
          h('select', {
            className: 'hs-control',
            value: item.model,
            onChange: (event) => updateResolution(index, { model: event.target.value }),
          },
          h('option', { value: '' }, T.followQueue),
          (state?.models?.image ?? []).map((id) => h('option', { key: id, value: id }, id))),
          h('button', {
            type: 'button',
            className: 'hs-iconbtn',
            title: T.remove,
            disabled: (draft === null ? [] : draft.resolutions).length <= 1,
            onClick: () => removeResolution(index),
          }, '\u00d7'))),
        h('button', { type: 'button', className: 'hs-pill', style: { alignSelf: 'flex-start' }, onClick: addResolution }, `+ ${T.addPreset}`))

      const settingToggle = (key, title, hint) => h('div', { className: 'hs-setting' },
        h('div', { className: 'hs-setting-body' }, h('b', null, title), h('span', null, hint)),
        h('button', {
          type: 'button',
          className: 'hs-switch',
          'data-on': String(Boolean(draft === null ? false : draft[key])),
          role: 'switch',
          'aria-checked': String(Boolean(draft === null ? false : draft[key])),
          onClick: () => patchDraft((current) => ({ ...current, [key]: !current[key] })),
        }, h('i')))

      const settingsView = h('section', { className: 'hs-card', style: { maxWidth: '900px' } },
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.settingsTitle),
          h('span', { className: 'hs-muted' }, T.callCard),
          h('span', { className: 'hs-grow' }),
          dirty ? h('span', { className: 'hs-muted' }, T.unsaved) : null,
          h('button', {
            type: 'button',
            className: 'hs-button primary',
            style: { flex: '0 0 auto', height: '34px', padding: '0 18px' },
            disabled: !dirty || saving,
            onClick: () => void saveSettings(),
          }, saving ? T.loading : T.save)),

        settingToggle('autoTool', T.autoTool, T.autoToolHint),
        settingToggle('recordToolCalls', T.recordToolCalls, T.recordToolCallsHint),

        h('div', { className: 'hs-field' },
          h('span', { className: 'hs-label' },
            h('span', null, T.toolNames),
            h('span', { className: 'hs-price' }, state?.tools?.available === false ? T.toolUnavailable : '')),
          h('div', { className: 'hs-chips' },
            (state?.tools?.names ?? []).length === 0
              ? h('span', { className: 'hs-muted' }, T.noTools)
              : state.tools.names.map((name) => h('span', { key: name, className: 'hs-pill', style: { cursor: 'default' } }, name)))),

        h('div', { style: { height: '1px', background: 'var(--dsw-alias-border-l2,rgba(127,127,127,.16))' } }),
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.queueCard),
          h('span', { className: 'hs-muted' }, T.queueHint)),
        queueEditor('imageQueue', state?.models?.image ?? []),
        queueEditor('videoQueue', state?.models?.video ?? []),

        h('div', { style: { height: '1px', background: 'var(--dsw-alias-border-l2,rgba(127,127,127,.16))' } }),
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.refHostCard),
          h('span', { className: 'hs-muted' }, T.refHostHint)),
        h('div', { className: 'hs-field' },
          h('span', { className: 'hs-label' }, T.refHostToken),
          h('input', {
            className: 'hs-control',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            value: draft?.refHostToken ?? '',
            placeholder: 'access_token',
            onChange: (event) => patchDraft((current) => ({ ...current, refHostToken: event.target.value })),
          }),
          h('span', { className: 'hs-muted', style: { fontSize: '11px' } }, T.refHostTokenHint)),
        h('div', { className: 'hs-field' },
          h('span', { className: 'hs-label' }, T.refHostUrl),
          h('input', {
            className: 'hs-control',
            spellCheck: false,
            value: draft?.refHostUrl ?? '',
            placeholder: '/pg/creative-center/image-upload',
            onChange: (event) => patchDraft((current) => ({ ...current, refHostUrl: event.target.value })),
          }),
          h('span', { className: 'hs-muted', style: { fontSize: '11px' } }, T.refHostUrlHint)),
        h('div', { className: 'hs-field' },
          h('span', { className: 'hs-label' }, T.refHostUser),
          h('input', {
            className: 'hs-control',
            spellCheck: false,
            value: draft?.refHostUser ?? '',
            placeholder: '1',
            onChange: (event) => patchDraft((current) => ({ ...current, refHostUser: event.target.value })),
          }),
          h('span', { className: 'hs-muted', style: { fontSize: '11px' } }, T.refHostUserHint)),
        h('div', { className: 'hs-field' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            h('button', {
              type: 'button',
              className: 'hs-button',
              style: { flex: '0 0 auto', height: '30px', padding: '0 14px' },
              disabled: probing,
              onClick: () => void probeHost(),
            }, probing ? T.probing : T.probeHost),
            probe === ''
              ? null
              : h('span', {
                className: 'hs-muted',
                style: { fontSize: '11px', wordBreak: 'break-all', color: probe.startsWith(T.probeOk) ? '' : 'var(--dsw-alias-state-error-primary,#e5534b)' },
              }, probe))),

        h('div', { style: { height: '1px', background: 'var(--dsw-alias-border-l2,rgba(127,127,127,.16))' } }),
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.editBgCard),
          h('span', { className: 'hs-muted' }, T.editBgHint)),
        h('div', { className: 'hs-field' },
          h('span', { className: 'hs-label' }, T.editBg),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            h('input', {
              type: 'color',
              className: 'hs-color',
              // 没配过就显示默认底色的预览值，但保存的是空串（= 跟随主题）
              value: draft?.editPromptBg || DEFAULT_EDIT_BG,
              onChange: (event) => patchDraft((current) => ({ ...current, editPromptBg: event.target.value })),
            }),
            h('span', { className: 'hs-muted', style: { fontSize: '11px' } }, draft?.editPromptBg || T.editBgDefault),
            draft?.editPromptBg
              ? h('button', {
                type: 'button',
                className: 'hs-link',
                onClick: () => patchDraft((current) => ({ ...current, editPromptBg: '' })),
              }, T.editBgReset)
              : null)),

        h('div', { style: { height: '1px', background: 'var(--dsw-alias-border-l2,rgba(127,127,127,.16))' } }),
        h('div', { className: 'hs-card-head' },
          h('h2', null, T.resolutionCard),
          h('span', { className: 'hs-muted' }, T.resolutionHint)),
        resolutionEditor)

      /* ---- 画布 ---- */
      const clearPlaceIds = useCallback(() => setPlaceIds([]), [])

      const importLatest = () => {
        const placed = new Set(canvasDoc.nodes.map((node) => node.hfsy?.historyId).filter(Boolean))
        const picked = history.filter((entry) => !placed.has(entry.id)).slice(0, 12).map((entry) => entry.id)
        if (picked.length === 0) {
          setToast(T.importEmpty)
          return
        }
        setPlaceIds(picked)
      }

      const canvasView = h(CanvasBoard, {
        // 换画布就整个重挂，视口和选中状态一起归零
        key: activeCanvas.id,
        doc: canvasDoc,
        setDoc: setCanvasDoc,
        history,
        jobs,
        // /state 拉到了没有：没拉到之前不许把「任务查不到」当成任务丢了（刷新那一帧会误判）
        stateLoaded: state !== undefined,
        models: { image: state?.models?.image ?? [], video: state?.models?.video ?? [] },
        // 价目表 + 队列：节点上的单价 / 预计 / 实付都要按「真正会用的那个模型」算
        pricing: state?.pricing,
        // 中转文档里抠出来的模型约束 + 时长区间：节点上的下拉和校验都按它来
        specs: state?.specs,
        limits: state?.limits,
        // 「自己改过的提示词」底色（设置里可改，空 = 跟随主题）
        promptBg: state?.settings?.editPromptBg ?? '',
        queues: { image: state?.settings?.imageQueue ?? [], video: state?.settings?.videoQueue ?? [] },
        optimizePresets: state?.optimizePresets ?? [],
        // 画布上的角色节点直接读这份「角色」页的卡片列表
        characters,
        placeIds,
        onPlaced: clearPlaceIds,
        favoriteIds,
        onOpen: setLightbox,
        onFavorite: toggleFavorite,
        onUseAsRef: addRef,
        onImportLatest: importLatest,
        onPickFromHistory: () => setPicker('canvas'),
        // 画布上的提示 / 拦截原因用同一个 toast；合并完成后顺手刷新历史
        onToast: setToast,
        onRefresh: () => { void load(true) },
        canvas: { id: activeCanvas.id, name: activeCanvas.name },
        canvases: canvasStore.items.map((item) => ({ id: item.id, name: item.name, count: item.nodes.length })),
        onSwitchCanvas: switchCanvas,
        onNewCanvas: createCanvas,
        onRenameCanvas: renameCanvas,
        onCopyCanvas: copyCanvas,
        onDeleteCanvas: deleteCanvas,
        onSaveTemplate: saveTemplate,
        onOpenTemplates: openTemplates,
        onImportCanvas: () => importCanvasRef.current?.click(),
      })

      const viewBody = view === 'canvas'
        ? canvasView
        : view === 'create'
          ? h('div', { className: 'hs-split' }, formCard, jobsColumn)
          : view === 'gallery' ? galleryView
            : view === 'favorites' ? favoritesView
              : view === 'characters' ? charactersView
                : view === 'settings' ? settingsView
                  : toolsView

      const navItems = [
        { key: 'canvas', label: T.navCanvas, icon: 'canvas', badge: canvasDoc.nodes.length > 0 ? `${canvasDoc.nodes.length}` : '' },
        { key: 'create', label: T.navCreate, icon: 'create', badge: runningJobs.length > 0 ? `${runningJobs.length}` : '' },
        { key: 'gallery', label: T.navGallery, icon: 'gallery', badge: `${stats.count}` },
        { key: 'favorites', label: T.navFavorites, icon: 'favorites', badge: `${favCount}` },
        { key: 'characters', label: T.navCharacters, icon: 'characters', badge: `${characters.length}` },
        { key: 'tools', label: T.navTools, icon: 'tools' },
        { key: 'settings', label: T.navSettings, icon: 'settings' },
      ]

      return h('div', { className: 'hs-root' },
        h('input', {
          ref: importCanvasRef,
          type: 'file',
          accept: '.canvas,application/json',
          style: { display: 'none' },
          onChange: importCanvas,
        }),
        h('aside', { className: 'hs-rail' },
          h('div', { className: 'hs-brand' },
            h(StudioGlyph, { size: 22 }),
            h('div', { className: 'hs-brand-name' }, h('b', null, T.title), h('span', null, T.subtitle))),
          h('nav', { className: 'hs-nav' }, navItems.map((item) => h('button', {
            key: item.key,
            type: 'button',
            className: 'hs-nav-item',
            'data-active': String(view === item.key),
            onClick: () => setView(item.key),
          }, h(NavIcon, { name: item.icon }), h('span', null, item.label), item.badge ? h('span', { className: 'hs-nav-badge' }, item.badge) : null))),
          h('div', { className: 'hs-rail-foot' },
            h('div', null, `${T.statsItems} `, h('b', null, `${stats.count}`), ` · ${formatBytes(stats.bytes)}`),
            h('div', null, `${T.statsFav} `, h('b', null, `${favCount}`), ` · ${T.statsChar} `, h('b', null, `${characters.length}`)),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              h('span', { className: `hs-dot ${config?.hasKey ? 'ok' : ''}` }),
              h('span', null, config?.hasKey ? `${T.keyReady} · ${config.keySource}` : T.keyMissing)))),

        h('main', { className: 'hs-stage' },
          h('header', { className: 'hs-top' },
            h('div', { className: 'hs-top-title' }, h('h1', null, viewMeta.title), h('span', null, viewMeta.hint)),
            h('div', { className: 'hs-top-actions' },
              h('button', {
                type: 'button',
                className: 'hs-pill',
                title: T.refreshHint,
                onClick: () => {
                  // 价目表和模型约束一起重拉：约束要重新读中转文档
                  void api('/pricing/refresh', { method: 'POST' }).catch(() => {})
                  void api('/specs/refresh', { method: 'POST' }).catch(() => {})
                  void load(false)
                },
              }, T.refresh),
              config?.hasKey
                ? h('span', { className: 'hs-chip ok' }, h('span', { className: 'hs-dot ok' }), h('span', null, `${T.keyReady} · ${config.apiKeyEnv}`))
                : h('span', { className: 'hs-chip warn' }, h('span', { className: 'hs-dot' }), h('span', null, T.keyMissing)),
              config
                ? h('button', { type: 'button', className: 'hs-chip', title: config.outputDir, onClick: () => void openFolder() },
                  h('span', { className: 'hs-ellip' }, `${T.outputDir} ${config.outputDir}`))
                : null)),
          h('div', { className: view === 'canvas' ? 'hs-canvas-wrap' : 'hs-content' },
            error !== '' ? h('div', { className: 'hs-note error', style: { marginBottom: view === 'canvas' ? '10px' : '16px' } }, error) : null,
            // 页面是热更的、宿主插件不是：宿主还是旧版时，新接口会 404，先把原因说清楚
            state !== undefined && state !== null && (state.library === undefined || state.limits?.videoDuration === undefined)
              ? h('div', { className: 'hs-note error', style: { marginBottom: view === 'canvas' ? '10px' : '16px' } }, T.hostStale)
              : null,
            viewBody)),

        picker !== null
          ? h('div', { className: 'hs-modal-mask', onClick: () => setPicker(null) },
            h('div', { className: 'hs-modal', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'hs-modal-head' },
                h('strong', null, picker === 'refs' ? T.addRefs : picker === 'videos' ? T.refVideos : picker === 'canvas' ? T.pickToCanvas : T.pickSource),
                h('button', { type: 'button', className: 'hs-pill', onClick: () => setPicker(null) }, T.close)),
              h('div', { className: 'hs-pickgrid' },
                history.filter((entry) => (picker === 'canvas' ? true : picker === 'videos' ? entry.kind === 'video' : entry.kind === 'image')).slice(0, 60).map((entry) => h('button', {
                  key: entry.id,
                  type: 'button',
                  className: 'hs-pick',
                  'data-active': String(picker === 'refs' ? refs.includes(entry.rel) : picker === 'videos' ? videoRefs.includes(entry.rel) : picker === 'canvas' ? false : toolSource === entry.rel),
                  onClick: () => {
                    if (picker === 'canvas') {
                      setPlaceIds([entry.id])
                      setPicker(null)
                      return
                    }
                    if (picker === 'videos') {
                      setVideoRefs((current) => (current.includes(entry.rel)
                        ? current.filter((item) => item !== entry.rel)
                        : [...current, entry.rel].slice(0, maxVideoRefs > 0 ? maxVideoRefs : 1)))
                      return
                    }
                    if (picker === 'refs') {
                      setRefs((current) => (current.includes(entry.rel) ? current.filter((item) => item !== entry.rel) : [...current, entry.rel].slice(0, maxRefs)))
                    } else {
                      setToolSource(entry.rel)
                      setPicker(null)
                    }
                  },
                }, entry.kind === 'video'
                  ? h('video', { src: fileSrc(entry.rel), muted: true, preload: 'metadata' })
                  : h('img', { src: fileSrc(entry.rel), alt: '', loading: 'lazy' }))))))
          : null,

        charDraft !== null
          ? h('div', { className: 'hs-modal-mask', onClick: () => setCharDraft(null) },
            h('form', {
              className: 'hs-modal narrow',
              onClick: (event) => event.stopPropagation(),
              onSubmit: (event) => {
                event.preventDefault()
                const data = new FormData(event.currentTarget)
                void saveCharacter({
                  name: String(data.get('name') ?? '').trim(),
                  description: String(data.get('description') ?? '').trim(),
                  refs: charDraft.refs,
                  ...(charDraft.id === undefined ? {} : { id: charDraft.id }),
                })
              },
            },
            h('div', { className: 'hs-modal-head' }, h('strong', null, T.addCharacter)),
            h(Field, { label: T.characterName }, h('input', { className: 'hs-control', name: 'name', defaultValue: charDraft.name ?? '', required: true, maxLength: 60 })),
            h(Field, { label: T.characterDesc }, h('textarea', { className: 'hs-control', name: 'description', rows: 3, defaultValue: charDraft.description ?? '', maxLength: 600 })),
            h('div', { className: 'hs-chips' }, charDraft.refs.map((rel) => h('img', { key: rel, className: 'hs-thumb', src: fileSrc(rel), alt: '' }))),
            h('div', { className: 'hs-actions' },
              h('button', { type: 'submit', className: 'hs-button primary' }, T.saveCharacter),
              h('button', { type: 'button', className: 'hs-button', onClick: () => setCharDraft(null) }, T.cancel))))
          : null,

        ask !== null
          ? h('div', { className: 'hs-modal-mask', onClick: () => answerAsk(null) },
            h('form', {
              className: 'hs-modal narrow',
              onClick: (event) => event.stopPropagation(),
              onSubmit: (event) => {
                event.preventDefault()
                const data = new FormData(event.currentTarget)
                answerAsk(String(data.get('value') ?? ''))
              },
            },
            h('div', { className: 'hs-modal-head' }, h('strong', null, ask.title)),
            ask.hint === '' ? null : h('div', { className: 'hs-note' }, ask.hint),
            h('input', {
              className: 'hs-control',
              name: 'value',
              defaultValue: ask.value,
              autoFocus: true,
              maxLength: 120,
              onKeyDown: (event) => { if (event.key === 'Escape') answerAsk(null) },
            }),
            h('div', { className: 'hs-actions' },
              h('button', { type: 'submit', className: 'hs-button primary' }, T.ok),
              h('button', { type: 'button', className: 'hs-button', onClick: () => answerAsk(null) }, T.cancel))))
          : null,

        templates !== null
          ? h('div', { className: 'hs-modal-mask', onClick: () => setTemplates(null) },
            h('div', { className: 'hs-modal narrow', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'hs-modal-head' },
                h('strong', null, T.canvasFromTemplate),
                h('button', { type: 'button', className: 'hs-pill', onClick: () => setTemplates(null) }, T.close)),
              templates.length === 0
                ? h('div', { className: 'hs-note' }, T.templateEmpty)
                : h('div', { className: 'hs-tpl-list' }, templates.map((item) => {
                  const meta = `${(item.nodes ?? []).length} ${T.canvasCount} \u00b7 ${(item.edges ?? []).length} ${T.templateEdges}${item.at ? ` \u00b7 ${new Date(item.at).toLocaleString()}` : ''}`
                  return h('div', { key: item.id, className: 'hs-tpl' },
                    h('div', { className: 'hs-tpl-main' }, h('b', null, item.name), h('span', { className: 'hs-hint-inline' }, meta)),
                    h('div', { className: 'hs-tpl-acts' },
                      h('button', { type: 'button', className: 'hs-button primary', onClick: () => useTemplate(item) }, T.templateUse),
                      h('button', { type: 'button', className: 'hs-pill', title: T.delete, onClick: () => void deleteTemplate(item.id) }, '\u00d7')))
                })),
              h('div', { className: 'hs-note' }, T.templateHint)))
          : null,

        toolSource !== null
          ? h('div', { className: 'hs-modal-mask', onClick: () => setToolSource(null) },
            h('div', { className: 'hs-modal narrow', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'hs-modal-head' },
                h('strong', null, `${T.tools} · ${T.upscale}`),
                h('button', { type: 'button', className: 'hs-pill', onClick: () => setToolSource(null) }, T.close)),
              h('img', { className: 'hs-thumb wide', src: fileSrc(toolSource), alt: '' }),
              h('div', { className: 'hs-note' }, T.upscaleHint),
              h('div', { className: 'hs-actions' },
                h('button', { type: 'button', className: 'hs-button primary', onClick: () => void runUpscale(toolSource, 'gpt-image-2pro-4k', '3840x2160') }, `${T.runTool} · 3840×2160`),
                h('button', { type: 'button', className: 'hs-button', onClick: () => void runUpscale(toolSource, 'gpt-image-2pro-4k', '2160x3840') }, `${T.runTool} · 2160×3840`))))
          : null,

        lightbox
          ? h('div', { className: 'hs-lightbox', role: 'dialog', 'aria-modal': 'true', onClick: () => setLightbox(null) },
            h('div', { className: 'hs-lb-bar', onClick: (event) => event.stopPropagation() },
              h('button', { type: 'button', onClick: () => void toggleFavorite(lightbox) }, favoriteIds.has(lightbox.rel) ? `★ ${T.unfavorite}` : `☆ ${T.favorite}`),
              h('a', { href: mediaSrc(lightbox.rel), download: lightbox.file }, T.download),
              h('button', { type: 'button', onClick: () => setLightbox(null) }, T.close)),
            lightbox.kind === 'video'
              ? h('video', { src: mediaSrc(lightbox.rel), controls: true, autoPlay: true, onClick: (event) => event.stopPropagation() })
              : h('img', { src: mediaSrc(lightbox.rel), alt: lightbox.prompt || lightbox.file, onClick: (event) => event.stopPropagation() }))
          : null,

        toast !== '' ? h('div', { className: 'hs-toast' }, toast) : null)
    }

    /* ------------------------------------------------------------------ 入口 */

    function apply(ctx) {
      ctx.effect(() => {
        if (document.querySelector(`style[data-plugin="${PLUGIN_ID}"]`)) return undefined
        const style = document.createElement('style')
        style.dataset.plugin = PLUGIN_ID
        style.textContent = CSS
        document.head.append(style)
        return () => { style.remove() }
      }, 'hfsy-studio: panel styles')

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 30,
        label: T.title,
      }, StudioGlyph))

      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, StudioPanel))
    }

    return { name: 'hfsy-studio', inject: ['slots'], apply }
  },
})
