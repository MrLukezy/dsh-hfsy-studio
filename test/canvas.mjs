/**
 * 无限画布的渲染冒烟测试：不启动 dsh、不装 React、不碰浏览器。
 *
 * 和 client.mjs 的区别：这里的假 React 会**真的展开函数组件**
 * （createElement 遇到 function 就直接调用），所以 CanvasBoard 的
 * render 体会完整跑一遍，能抓到引用错的变量、拼错的选择器、空指针这类问题。
 *
 *   node test/canvas.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

/* --------------------------------------------------------------- 假的宿主 */

let captured
const store = new Map()
const sandbox = {
  console,
  setTimeout: (fn) => { fn(); return 0 },
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  navigator: { language: 'zh-CN' },
  // 工具节点取消要用 AbortController（浏览器自带，测试里补一个）
  AbortController: class { constructor() { this.signal = { aborted: false } } abort() { this.signal.aborted = true } },
  fetch: async () => ({ ok: false, status: 500, text: async () => '' }),
  document: {
    createElement: () => ({ dataset: {}, style: {}, textContent: '', click() {}, remove() {} }),
    head: { append: () => {} },
    querySelector: () => null,
    activeElement: null,
  },
  URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
  Blob: class { constructor(parts) { store.set('__blob', parts.join('')) } },
  window: {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, value),
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => { fn(); return 0 },
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    confirm: () => false,
    __ModuleLoader__: { load(spec) { captured = spec } },
  },
}
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

/* --------------------------------------------------------------- 会展开组件的假 React */

function createElement(type, props, ...children) {
  const flat = children.flat(4)
  if (typeof type === 'function') {
    const merged = { ...(props ?? {}) }
    if (flat.length === 1) merged.children = flat[0]
    else if (flat.length > 1) merged.children = flat
    return type(merged)
  }
  return { type, props: props ?? {}, children: flat }
}

const React = {
  createElement,
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  useRef(value) { return { current: value } },
  useEffect() {},
}

const module = captured.factory((name) => {
  if (name === 'react') return React
  throw new Error(`意外的 require：${name}`)
})

const registrations = []
module.apply({
  slots: {
    inject(_key, callback) { callback() },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
})

/* --------------------------------------------------------------- 展开整棵树 */

const main = registrations.find((item) => item.options.name === 'main')
const tree = main.component()

/** 把渲染树拍平成一维元素列表，方便按 className 找。 */
function flatten(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out)
    return out
  }
  if (typeof node !== 'object') return out
  out.push(node)
  for (const child of node.children ?? []) flatten(child, out)
  return out
}

const all = flatten(tree)
const byClass = (name) => all.filter((node) => String(node.props?.className ?? '').split(/\s+/).includes(name))

const canvas = byClass('hs-canvas')
assert.equal(canvas.length, 1, '应渲染出唯一一块画布')
assert.equal(canvas[0].props['data-panning'], 'false')
assert.ok(String(canvas[0].props.style.backgroundSize).endsWith('px'), '画布底纹应带尺寸')

const world = byClass('hs-world')
assert.equal(world.length, 1, '应渲染出世界层')
const transform = String(world[0].props.style.transform)
assert.match(transform, /^translate\(-?\d+(\.\d+)?px, -?\d+(\.\d+)?px\) scale\(1\)$/, `世界层变换异常：${transform}`)

const nodes = byClass('hs-node')
assert.equal(nodes.length, 0, '空画布不该有节点')

const empty = byClass('hs-canvas-empty')
assert.equal(empty.length, 1, '空画布应给出空态提示')

const dock = byClass('hs-dock')
assert.equal(dock.length, 0, '画布上不该再常显生成面板，配置都收到节点里')
assert.equal(byClass('hs-ctx-wrap').length, 0, '没右键时不该有菜单')

/* 画布要挂右键菜单入口 */
assert.equal(typeof canvas[0].props.onContextMenu, 'function', '画布应支持右键菜单')
assert.equal(typeof canvas[0].props.onDoubleClick, 'function', '画布应支持双击新建')

const tools = byClass('hs-canvas-tools')
assert.equal(tools.length, 1, '应渲染画布工具条')
const toolButtons = flatten(tools[0]).filter((node) => node.type === 'button')
assert.ok(toolButtons.length >= 6, `工具条按钮偏少：${toolButtons.length}`)

/* 侧栏应把画布放在第一项 */
const nav = byClass('hs-nav-item')
assert.ok(nav.length >= 7, `导航项偏少：${nav.length}`)
assert.equal(nav[0].props['data-active'], 'true', '默认应停在画布页')
assert.equal(String(nav[0].children[1]?.children ?? ''), '画布', '画布应是导航第一项')

/* 不能有 undefined 混进渲染树 */
for (const node of all) {
  for (const [key, value] of Object.entries(node.props ?? {})) {
    assert.notEqual(value, undefined, `节点 ${String(node.type)} 的 ${key} 是 undefined`)
  }
}

/* --------------------------------------------------------------- 场景二：画布上已有节点 */

store.set('dsh-hfsy-studio:canvas:v1', JSON.stringify({
  nodes: [
    {
      id: 'node-a',
      type: 'file',
      file: '2026-11-19/01-pic.png',
      x: 100,
      y: 120,
      width: 320,
      height: 320,
      hfsy: { historyId: 'a', kind: 'image', rel: '2026-11-19/01-pic.png', prompt: '一只猫', model: 'gpt-image-2' },
    },
    {
      id: 'node-b',
      type: 'file',
      file: '2026-11-19/02-clip.mp4',
      x: 460,
      y: 120,
      width: 320,
      height: 180,
      hfsy: { historyId: 'b', kind: 'video', rel: '2026-11-19/02-clip.mp4', prompt: '镜头推进', model: 'sd-3.0' },
    },
    {
      id: 'node-c',
      type: 'text',
      text: '这里写点什么',
      x: 100,
      y: 500,
      width: 260,
      height: 140,
      hfsy: { kind: 'text' },
    },
    {
      id: 'node-d',
      type: 'generator',
      x: 820,
      y: 120,
      width: 340,
      height: 316,
      hfsy: {
        kind: 'image',
        prompt: '一只赛博朋克猫',
        model: 'gpt-image-2',
        count: 2,
        jobId: '',
        output: { rel: '2026-11-19/03-cat.png', kind: 'image', historyId: 'job-5-1', prompt: '一只赛博朋克猫', model: 'gpt-image-2', width: 1024, height: 1024 },
        extras: [],
      },
    },
    {
      id: 'node-e',
      type: 'prompt',
      x: 820,
      y: 500,
      width: 320,
      height: 292,
      hfsy: { input: '雨夜奔跑的少女', output: '雨夜霓虹街头，少女疾速奔跑…', status: 'idle' },
    },
  ],
  edges: [],
}))

const filled = flatten(main.component())
const filledByClass = (name) => filled.filter((node) => String(node.props?.className ?? '').split(/\s+/).includes(name))

const filledNodes = filledByClass('hs-node')
assert.equal(filledNodes.length, 5, '应把五个节点都摆回画布')
assert.equal(filledByClass('hs-canvas-empty').length, 0, '有节点时不该再显示空态')

const [first, second, third, fourth, fifth] = filledNodes
assert.equal(first.props.style.left, '100px')
assert.equal(first.props.style.top, '120px')
assert.equal(first.props.style.width, '320px')
assert.equal(first.props.title, '一只猫', '节点 title 应带提示词')

const firstMedia = flatten(first).find((node) => node.type === 'img')
assert.ok(firstMedia, '图片节点应渲染 img')
assert.match(String(firstMedia.props.src), /rel=2026-11-19%2F01-pic\.png$/, `图片地址异常：${firstMedia.props.src}`)

const secondMedia = flatten(second).find((node) => node.type === 'video')
assert.ok(secondMedia, '视频节点应渲染 video')
assert.equal(secondMedia.props.muted, true)
assert.equal(secondMedia.props.loop, true)
/* video 在 CSS 里是 pointer-events:none，鼠标事件收不到，hover 播放只能挂在节点上 */
assert.equal(typeof second.props.onMouseEnter, 'function', '视频节点的悬停播放应挂在节点上')
assert.equal(typeof second.props.onMouseLeave, 'function', '视频节点的移出暂停应挂在节点上')
assert.equal(secondMedia.props.onMouseEnter, undefined, 'video 自己收不到鼠标事件，别再挂死处理器')
assert.equal(typeof secondMedia.props.onLoadedMetadata, 'function', 'preload=metadata 时要自己推一下首帧')

/* 文本节点：走 .hs-node-text 分支，渲染正文而不是媒体 */
assert.match(String(third.props.className), /hs-node-text/, '文本节点应带 hs-node-text')
const body = filled.filter((node) => String(node.props?.className ?? '').includes('hs-node-body'))
assert.equal(body.length, 1, '文本节点应渲染正文区')
assert.equal(body[0].children[0], '这里写点什么')

/* 生图节点：自带提示词与参数，有自己的生成按钮，不挂媒体底栏 */
assert.match(String(fourth.props.className), /hs-node-gen/, '生图节点应带 hs-node-gen')
const genTexts = flatten(fourth).filter((node) => node.type === 'textarea')
assert.equal(genTexts.length, 1, '生图节点应只有一个提示词输入框')
assert.equal(genTexts[0].props.value, '一只赛博朋克猫')
const genSelects = flatten(fourth).filter((node) => node.type === 'select')
assert.equal(genSelects.length, 2, '生图节点应有模型 + 数量两个下拉')
assert.equal(genSelects[1].props.value, '2', '数量应读回节点自己的参数')
const genRun = flatten(fourth).filter((node) => String(node.props?.className ?? '') === 'hs-gen-run')
assert.equal(genRun.length, 1, '生图节点应有生成按钮')
/* 价格行：没有价目表时也要占位（显示「…」），不能整行消失 */
const genPrice = flatten(fourth).filter((node) => String(node.props?.className ?? '') === 'hs-gen-price')
assert.equal(genPrice.length, 1, '生图节点应有一行单价 / 实付')
assert.equal(flatten(fourth).filter((node) => String(node.props?.className ?? '') === 'hs-node-foot').length, 0, '生图节点不该有媒体底栏')

/* 有产出后，图片直接显示在节点自己身上 */
const outBand = flatten(fourth).filter((node) => String(node.props?.className ?? '') === 'hs-gen-out')
assert.equal(outBand.length, 1, '有产出时应渲染预览带')
const outImage = flatten(outBand[0]).find((node) => node.type === 'img')
assert.ok(outImage, '预览带里应是 img')
assert.match(String(outImage.props.src), /rel=2026-11-19%2F03-cat\.png$/, `预览图地址异常：${outImage.props.src}`)

/* 出过图的节点要给预览带留够高度：老数据存的 316 直接被顶到 512，提示词不会被图挤穿 */
assert.equal(fourth.props.style.height, '512px', '有产出的生图节点应自动补到「预览带 + 内容」的高度')

/* 文字区要能拖动改大小：带文字区的节点有抓手，纯媒体节点没有 */
const grips = (node) => flatten(node).filter((item) => String(item.props?.className ?? '') === 'hs-grip')
assert.equal(grips(fourth).length, 1, '生图节点应有拖动改大小的抓手')
assert.equal(typeof grips(fourth)[0].props.onPointerDown, 'function', '抓手要能接住按下事件')
assert.equal(grips(fifth).length, 1, '提示词节点应有拖动改大小的抓手')
assert.equal(grips(third).length, 1, '文本节点应有拖动改大小的抓手')
assert.equal(grips(first).length, 0, '图片节点不该有抓手')
assert.equal(grips(second).length, 0, '视频节点不该有抓手')

/* 提示词节点：输入 + 优化 + 只读输出 + 转生图节点 */
assert.match(String(fifth.props.className), /hs-node-prompt/, '提示词节点应带 hs-node-prompt')
const promptTexts = flatten(fifth).filter((node) => node.type === 'textarea')
assert.equal(promptTexts.length, 2, '提示词节点应有输入和输出两个框')
assert.equal(promptTexts[0].props.value, '雨夜奔跑的少女')
assert.equal(promptTexts[1].props.readOnly, true, '输出框应只读')
assert.equal(promptTexts[1].props.value, '雨夜霓虹街头，少女疾速奔跑…')
const promptRun = flatten(fifth).filter((node) => String(node.props?.className ?? '') === 'hs-gen-run')
assert.equal(promptRun.length, 1, '提示词节点应有优化按钮')
const promptSelects = flatten(fifth).filter((node) => node.type === 'select')
assert.equal(promptSelects.length, 1, '提示词节点应有预设下拉')
assert.equal(promptSelects[0].props.value, 'general', '没选过预设时应落在通用优化')
assert.equal(flatten(promptSelects[0]).filter((node) => node.type === 'option').length >= 1, true, '预设下拉至少有一项')
assert.equal(flatten(fifth).filter((node) => String(node.props?.className ?? '') === 'hs-gen-link').length, 1, '有输出时应出现「新建生图节点」按钮')

/* 媒体节点 5 个操作按钮 + 1 个连线端口，文本节点 2 个 + 端口 */
for (const [index, node] of filledNodes.entries()) {
  if (index >= 2) break
  const buttons = flatten(node).filter((item) => item.type === 'button')
  assert.equal(buttons.length, 6, `第 ${index + 1} 个节点按钮数量异常：${buttons.length}`)
  const ports = flatten(node).filter((item) => String(item.props?.className ?? '') === 'hs-port')
  assert.equal(ports.length, 1, '每个节点都该有连线端口')
}
const textButtons = flatten(third).filter((item) => item.type === 'button')
assert.equal(textButtons.length, 3, `文本节点按钮数量异常：${textButtons.length}`)

/* --------------------------------------------------------------- 场景三：多画布 + 导入格式 */

store.delete('dsh-hfsy-studio:canvas:v1')
store.set('dsh-hfsy-studio:canvases:v2', JSON.stringify({
  activeId: 'cv-b',
  items: [
    {
      id: 'cv-a',
      name: '草稿',
      updatedAt: 1,
      nodes: [{ id: 'a1', type: 'file', file: 'x/1.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } }],
      edges: [],
    },
    {
      id: 'cv-b',
      name: '正式版',
      updatedAt: 2,
      nodes: [
        { id: 'b1', type: 'file', file: 'x/2.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } },
        /* 从 .canvas 导入的生成器节点：JSON Canvas 里 type 只能是 text，靠 hfsyType 还原 */
        {
          id: 'b2',
          type: 'text',
          text: '猫',
          hfsyType: 'generator',
          x: 400,
          y: 0,
          width: 340,
          height: 316,
          hfsy: { kind: 'image', prompt: '猫', jobId: '', error: '' },
        },
      ],
      /* JSON Canvas 规范用 fromNode / toNode，不是 from / to */
      edges: [{ id: 'e1', fromNode: 'b1', toNode: 'b2' }],
    },
  ],
}))

const multi = flatten(main.component())
const multiByClass = (name) => multi.filter((node) => String(node.props?.className ?? '').split(/\s+/).includes(name))

assert.equal(multiByClass('hs-node').length, 2, '只该渲染当前画布的节点，另一块画布的不许混进来')
const switchBtn = multiByClass('hs-canvas-switch')[0]
assert.ok(switchBtn, '应渲染画布切换按钮')
assert.match(String(switchBtn.children[0]), /正式版/u, `切换按钮应显示当前画布名：${switchBtn.children[0]}`)

assert.equal(multiByClass('hs-node-gen').length, 1, 'hfsyType=generator 的节点应还原成生图节点')
assert.equal(multiByClass('hs-node').length, 2, '两个节点都应渲染')

const multiEdges = multi.filter((node) => String(node.props?.className ?? '') === 'hs-edge')
assert.equal(multiEdges.length, 1, 'fromNode/toNode 的连线应被认出来')
assert.match(String(multiEdges[0].props.d), /^M 320 160 C /u, `导入的连线几何不对：${multiEdges[0].props.d}`)

/* 导出必须是可以被 Obsidian 打开、也能再导入回来的 JSON Canvas */
const exportBtn = multi.find((node) => node.type === 'button' && String(node.children[0]) === '导出 .canvas')
assert.ok(exportBtn, '应能找到导出按钮')
exportBtn.props.onClick()

const exported = JSON.parse(store.get('__blob'))
assert.equal(exported.nodes.length, 2, '两个节点都要导出')
const genOut = exported.nodes.find((node) => node.id === 'b2')
assert.equal(genOut.type, 'text', 'JSON Canvas 里生成器节点只能降级成 text')
assert.equal(genOut.hfsyType, 'generator', '靠 hfsyType 记住原类型')
assert.equal(genOut.text, '猫', '提示词要落到 text 字段，Obsidian 里能直接读到')
assert.equal(exported.nodes.find((node) => node.id === 'b1').file, 'x/2.png', '文件节点保留 file 字段')
assert.deepEqual(exported.edges, [{ id: 'e1', fromNode: 'b1', toNode: 'b2' }], '连线要写成规范的 fromNode/toNode')

/* --------------------------------------------------------------- 场景四：视频节点也要有预览 */

store.set('dsh-hfsy-studio:canvases:v2', JSON.stringify({
  activeId: 'cv-v',
  items: [{
    id: 'cv-v',
    name: '视频',
    updatedAt: 1,
    nodes: [{
      id: 'gen-v',
      type: 'generator',
      x: 0,
      y: 0,
      width: 340,
      height: 512,
      hfsy: {
        kind: 'video',
        prompt: '猫狗对峙',
        model: 'sd-2.5-480',
        duration: 4,
        jobId: 'job-v1',
        output: {
          rel: '2026-11-19/clip.mp4',
          kind: 'video',
          historyId: 'job-v1',
          prompt: '猫狗对峙',
          model: 'sd-2.5-480',
        },
        extras: [],
      },
    }],
    edges: [],
  }],
}))

const videoTree = flatten(main.component())
const videoGen = videoTree.filter((node) => String(node.props?.className ?? '').split(/\s+/).includes('hs-node-gen'))[0]
assert.ok(videoGen, '应渲染视频生成器节点')
const videoBand = flatten(videoGen).filter((node) => String(node.props?.className ?? '') === 'hs-gen-out')[0]
assert.ok(videoBand, '视频有产出时也该渲染预览带')
const bandVideo = flatten(videoBand).find((node) => node.type === 'video')
assert.ok(bandVideo, '预览带里应是 video，不是 img')
assert.match(String(bandVideo.props.src), /rel=2026-11-19%2Fclip\.mp4$/, `视频地址异常：${bandVideo.props.src}`)
assert.equal(typeof videoBand.props.onMouseEnter, 'function', '悬停播放要挂在预览带上')
assert.equal(typeof videoBand.props.onMouseLeave, 'function', '移出暂停要挂在预览带上')
assert.equal(bandVideo.props.onMouseEnter, undefined, 'video 自己是 pointer-events:none，别再挂死处理器')
assert.equal(typeof bandVideo.props.onLoadedMetadata, 'function', '首帧要自己推一下，否则是个黑块')

console.log('✓ 视频预览：生成器节点的产出带渲染 video + 悬停播放挂在容器上')

/* --------------------------------------------------------------- 场景五：上传节点（含被老版本降级成 file 的） */

store.set('dsh-hfsy-studio:canvases:v2', JSON.stringify({
  activeId: 'cv-up',
  items: [{
    id: 'cv-up',
    name: '上传',
    updatedAt: 1,
    nodes: [
      {
        id: 'up-src',
        type: 'file',
        file: '2026-11-19/a.png',
        x: -360,
        y: 0,
        width: 320,
        height: 320,
        hfsy: { kind: 'image' },
      },
      {
        id: 'up-ok',
        type: 'upload',
        x: 0,
        y: 0,
        width: 300,
        height: 170,
        hfsy: { kind: 'upload', urls: ['https://cdn.example.com/a.png'], videoUrls: [], sources: { images: ['2026-11-19/a.png'], videos: [] }, status: 'done', error: '' },
      },
      {
        // 老版本没把 upload 放进 NODE_TYPES，存回去就变成了 file + file:''（渲染成破图）
        id: 'up-old',
        type: 'file',
        file: '',
        x: 0,
        y: 300,
        width: 300,
        height: 170,
        hfsy: { kind: 'upload', urls: [], videoUrls: [], sources: { images: [], videos: [] }, status: 'idle', error: '' },
      },
    ],
    edges: [{ id: 'e-up', from: 'up-src', to: 'up-ok' }],
  }],
}))

const textOf = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object') return ''
  return textOf(node.children)
}

const uploadTree = flatten(main.component())
const uploadCards = uploadTree.filter((node) => String(node.props?.className ?? '').split(/\s+/).includes('hs-node-up'))
assert.equal(uploadCards.length, 2, '两个上传节点都该渲染成上传节点，而不是破图')
for (const card of uploadCards) {
  const broken = flatten(card).filter((node) => node.type === 'img' && !String(node.props?.src ?? '').includes('rel='))
  assert.equal(broken.length, 0, '上传节点里不该出现空的 img')
}
assert.match(textOf(uploadCards[0]), /已上传 1/u, '正常的上传节点显示已上传')
assert.match(textOf(uploadCards[1]), /未上传/u, '被降级过的上传节点要能认回来')

console.log('✓ 上传节点：type=upload 和被降级成 file 的老数据都渲染成上传节点，不出破图')

/* --------------------------------------------------------------- 场景六：参考图节点 */

store.set('dsh-hfsy-studio:canvases:v2', JSON.stringify({
  activeId: 'cv-ref',
  items: [{
    id: 'cv-ref',
    name: '参考图',
    updatedAt: 1,
    nodes: [
      {
        id: 'ref-a',
        type: 'ref',
        x: 0,
        y: 0,
        width: 300,
        height: 260,
        hfsy: { kind: 'ref', images: ['2026-11-19/ref-a.png', 'https://cdn.example.com/ref-b.png'], importing: 0, error: '' },
      },
      {
        // .canvas 导出再导入：JSON Canvas 里只能是 text，靠 hfsyType 认回来
        id: 'ref-old',
        type: 'text',
        text: '2026-11-19/ref-c.png',
        hfsyType: 'ref',
        x: 340,
        y: 0,
        width: 300,
        height: 260,
        hfsy: { kind: 'ref', images: ['2026-11-19/ref-c.png'] },
      },
      {
        id: 'gen-target',
        type: 'generator',
        x: 700,
        y: 0,
        width: 340,
        height: 316,
        hfsy: { kind: 'image', prompt: '赛博朋克猫', model: 'gpt-image-2', jobId: '', output: null, extras: [] },
      },
    ],
    edges: [{ id: 'e-ref', from: 'ref-a', to: 'gen-target' }],
  }],
}))

const refTree = flatten(main.component())
const refCards = refTree.filter((node) => String(node.props?.className ?? '').split(/\s+/).includes('hs-node-ref'))
assert.equal(refCards.length, 2, '参考图节点（含 .canvas 降级过的）都要认回来')
assert.equal(textOf(refCards[0]).includes('2 张'), true, `参考图节点要显示张数：${textOf(refCards[0])}`)
const refThumbs = flatten(refCards[0]).filter((node) => String(node.props?.className ?? '') === 'hs-ref-thumb')
assert.equal(refThumbs.length, 2, '两张图都要画出来')
assert.match(String(refThumbs[0].props.src), /rel=2026-11-19%2Fref-a\.png$/u, '本地图走 /file')
assert.equal(refThumbs[1].props.src, 'https://cdn.example.com/ref-b.png', '公网链接直接当 src，不许再套 /file')
const refActs = flatten(refCards[0]).filter((node) => String(node.props?.className ?? '') === 'hs-ref-act')
assert.equal(refActs.length, 4, '画廊 / 本地 / 链接 / 粘贴 四个入口按钮')
const refActLabels = refActs.map((node) => textOf(node))
assert.deepEqual(refActLabels, ['+ 从画廊挑', '+ 本地图', '+ 贴链接', '+ 粘贴'], `参考图入口按钮不对：${JSON.stringify(refActLabels)}`)
const refCharPick = flatten(refCards[0]).filter((node) => String(node.props?.className ?? '') === 'hs-ref-char')
assert.equal(refCharPick.length, 1, '角色图入口是一个下拉')
assert.equal(flatten(refCards[0]).filter((node) => String(node.props?.className ?? '') === 'hs-port').length, 1, '参考图节点要能往下游连线')
assert.equal(flatten(refCards[0]).filter((node) => String(node.props?.className ?? '') === 'hs-node-foot').length, 0, '参考图节点不该有成品底栏')
assert.equal(refTree.filter((node) => String(node.props?.className ?? '') === 'hs-edge').length, 1, '参考图 → 生图节点的连线要渲染')

const refExportBtn = refTree.find((node) => node.type === 'button' && String(node.children[0]) === '导出 .canvas')
assert.ok(refExportBtn, '应能找到导出按钮')
refExportBtn.props.onClick()
const refExported = JSON.parse(store.get('__blob'))
const exportedRef = refExported.nodes.find((node) => node.id === 'ref-a')
assert.equal(exportedRef.type, 'text', 'JSON Canvas 里参考图节点降级成 text')
assert.equal(exportedRef.hfsyType, 'ref', '靠 hfsyType 记住参考图节点')
assert.equal(exportedRef.text, '2026-11-19/ref-a.png\nhttps://cdn.example.com/ref-b.png', '图清单落到 text 字段')

console.log('✓ 参考图节点：本地图 / 公网链接 / 张数 / 三个入口 / 导出可回读')

console.log('✓ 画布渲染：世界层 / 空态 / 无常显面板 / 工具条', toolButtons.length, '个按钮')
console.log('✓ 默认页：', nav[0].children[1]?.children)
console.log('✓ 渲染树元素数：', all.length)
console.log('✓ 回填节点：', filledNodes.length, '个（图片 / 视频 / 文本 / 生图 / 提示词）')
console.log('✓ 多画布：只渲染「', switchBtn.children[0], '」，共', multiByClass('hs-node').length, '个节点')
console.log('✓ .canvas 导入：hfsyType 还原 + fromNode/toNode 连线')
console.log('✓ .canvas 导出：type 降级 + hfsyType 保留 + fromNode/toNode')
console.log('\n全部通过')