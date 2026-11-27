/**
 * 「生成结果落到画布」的链路测试：验证 placeIds → 新节点 这一段真的会跑。
 *
 * 和 canvas.mjs 的区别：这里有一个**能跑 state 和 effect 的迷你 React 运行时**，
 * 所以 CanvasBoard 里的 useEffect（摆节点那段）会真的执行，能验证坐标算得对不对。
 *
 *   node test/placement.mjs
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
const fetchCalls = []
let parallelJobs = 0
// 参考图节点导入：每次 /import 给一个不重名的 rel，好分辨是哪一次进来的
let importSeq = 0
// 关着的时候假宿主走老路（同步回 entry）；情况二十八 打开模拟新宿主（202 + jobId）
let toolBackground = false
const windowListeners = new Map()
const sandbox = {
  console,
  setTimeout: (fn) => { fn(); return 0 },
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  navigator: { language: 'zh-CN' },
  // 工具节点取消要用 AbortController（浏览器自带，测试里补一个）
  AbortController: class { constructor() { this.signal = { aborted: false } } abort() { this.signal.aborted = true } },
  Element: class Element {},
  // 参考图节点的本地图入口：浏览器把文件读成 data URL，这里同步给一个
  FileReader: class {
    readAsDataURL(file) {
      this.result = String(file?.data ?? '')
      this.onload()
    }
  },
  fetch: async (url, init) => {
    fetchCalls.push({ url, method: init?.method ?? 'GET', body: init?.body })
    // 参考图节点：本地图 / 剪贴板里的图传给宿主落盘，回一个 rel
    if (String(url).endsWith('/import')) {
      importSeq += 1
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, rel: `2026-11-19/imported-${importSeq}.png`, width: 32, height: 32 }),
      }
    }
    // 上传节点：把本地素材换成公网链接
    if (String(url).endsWith('/refs/upload')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, images: ['https://cdn.example.com/a.png'], videos: [] }),
      }
    }
    // 工具节点：4K / 插帧 / 抠图都走这里；产出类型跟着输入类型走（视频进 → 视频出）
    if (String(url).endsWith('/tool')) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      // 新宿主：background: true 立刻回任务号，结果从 /state 的任务表里认领
      if (body.background === true && toolBackground) {
        return {
          ok: true,
          status: 202,
          text: async () => JSON.stringify({ ok: true, jobId: 'job-tool-1', accepted: true }),
        }
      }
      const video = /\.(mp4|mov|webm)$/iu.test(String(body.rel ?? ''))
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          entry: video
            ? { rel: '2026-11-19/4k.mp4', kind: 'video', parts: [], durationMs: 12_300 }
            : { rel: '2026-11-19/4k.png', kind: 'image', width: 3840, height: 3840, parts: [], durationMs: 12_300 },
        }),
      }
    }
    // 合成：宿主用 ffmpeg 拼完直接返回一条成品
    if (String(url).endsWith('/merge')) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          entry: {
            id: 'merge-1',
            rel: '2026-11-23/merged.mp4',
            kind: 'video',
            duration: (body.rels?.length ?? 2) - 0.5,
            transition: body.transition ?? '',
          },
        }),
      }
    }
    // 每次提交给一个新任务号：并行提交要能分辨出是几个任务（前缀不同，免得被当成同一个任务的分批产出）
    parallelJobs += 1
    const jobId = parallelJobs === 1 ? 'job-link' : `job-alt-${parallelJobs}`
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, job: { id: jobId, status: 'queued' } }) }
  },
  document: {
    createElement: () => ({ dataset: {}, style: {}, textContent: '', click() {}, remove() {} }),
    head: { append: () => {} },
    querySelector: () => null,
    activeElement: null,
    elementFromPoint: () => null,
  },
  URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
  Blob: class {},
  window: {
    localStorage: { getItem: () => null, setItem: () => {} },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => { fn(); return 0 },
    clearTimeout: () => {},
    addEventListener: (type, fn) => { windowListeners.set(type, fn) },
    removeEventListener: (type) => { windowListeners.delete(type) },
    confirm: () => false,
    // 滚轮判定要看 overflow：假元素自己挂 __style
    getComputedStyle: (element) => element?.__style ?? {},
    __ModuleLoader__: { load(spec) { captured = spec } },
  },
}
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

/* --------------------------------------------------------------- 迷你 React */

let current = null
let canvasBoard = null

function createElement(type, props, ...children) {
  const flat = children.flat(4)
  if (typeof type === 'function') {
    // 只抓 CanvasBoard，其余照常展开
    if (type.name === 'CanvasBoard') {
      canvasBoard = type
      return { type: 'div', props: { 'data-stub': 'canvas-board' }, children: [] }
    }
    const merged = { ...(props ?? {}) }
    if (flat.length === 1) merged.children = flat[0]
    else if (flat.length > 1) merged.children = flat
    return type(merged)
  }
  return { type, props: props ?? {}, children: flat }
}

const React = {
  createElement,
  useState(initial) {
    const rt = current
    const i = rt.cursor++
    if (!(i in rt.states)) rt.states[i] = typeof initial === 'function' ? initial() : initial
    const set = (next) => {
      rt.states[i] = typeof next === 'function' ? next(rt.states[i]) : next
    }
    return [rt.states[i], set]
  },
  useRef(value) {
    const rt = current
    const i = rt.cursor++
    if (!(i in rt.refs)) rt.refs[i] = { current: value }
    return rt.refs[i]
  },
  useMemo(fn) { current.cursor++; return fn() },
  useCallback(fn) { current.cursor++; return fn },
  useEffect(fn) {
    const rt = current
    const i = rt.cursor++
    rt.effects[i] = fn
  },
}

const module = captured.factory((name) => {
  if (name === 'react') return React
  throw new Error(`意外的 require：${name}`)
})

let mainComponent = null
module.apply({
  slots: {
    inject(_key, callback) { callback() },
    register(options, component) {
      if (options.name === 'main') mainComponent = component
      return () => {}
    },
  },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
})

/* 渲染一次主面板，让 createElement 在遇到 CanvasBoard 时把它抓出来 */
current = { cursor: 0, states: [], refs: [], effects: [] }
assert.equal(typeof mainComponent, 'function', '应注册主面板')
mainComponent()
current = null

/* --------------------------------------------------------------- 跑 CanvasBoard */

function runBoard(props) {
  const rt = { cursor: 0, states: [], refs: [], effects: [] }
  current = rt
  const tree = canvasBoard(props)
  // effect 按声明顺序执行（画布这个组件没有依赖变化，跑一轮就够）
  for (const fn of rt.effects) {
    if (typeof fn === 'function') {
      const dispose = fn()
      if (typeof dispose === 'function') dispose()
    }
  }
  current = null
  return tree
}

/** 复用同一个运行时再渲染一次：setState 只改 rt.states，必须重跑组件才看得到新状态。 */
function renderWith(props, rt) {
  rt.cursor = 0
  current = rt
  const tree = canvasBoard(props)
  current = null
  return tree
}

/**
 * 挂载但**不** dispose effect：验证挂在宿主上的原生监听（滚轮缩放）时要用，
 * runBoard / stepBoard 跑完就把监听摘掉了。
 */
function mountBoard(props, rt) {
  rt.cursor = 0
  rt.effects = []
  current = rt
  const tree = canvasBoard(props)
  for (const fn of rt.effects) {
    if (typeof fn === 'function') fn()
  }
  current = null
  return tree
}

/**
 * 复用同一个运行时：重渲染 + 跑一遍 effect。
 * 状态会推进的（一键运行的推进器）必须用这个，不能用 runBoard（那会换一个干净的 rt）。
 */
function stepBoard(props, rt) {
  rt.cursor = 0
  rt.effects = []
  current = rt
  const tree = canvasBoard(props)
  for (const fn of rt.effects) {
    if (typeof fn === 'function') {
      const dispose = fn()
      if (typeof dispose === 'function') dispose()
    }
  }
  current = null
  return tree
}

function walk(node, out = []) {
  if (node === null || typeof node !== 'object') return out
  out.push(node)
  const children = node.children
  if (Array.isArray(children)) for (const child of children) walk(child, out)
  else if (children !== undefined && children !== null) walk(children, out)
  return out
}

const findClass = (tree, name) => walk(tree)
  .filter((item) => String(item.props?.className ?? '').split(/\s+/).includes(name))

/** 把一棵子树里的文本拼起来，用来断言价格那几行到底写了什么。 */
function collectText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node === null || node === undefined) return ''
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node !== 'object') return ''
  return collectText(node.children)
}

/** 价目表：图片按张、视频按秒，数字故意取好算的。 */
const pricing = {
  ok: true,
  currency: '$',
  models: {
    'gpt-image-2': { price: 0.02, perSecond: false },
    'sd-2.5-480': { price: 0.15, perSecond: true },
  },
}

assert.ok(canvasBoard, '应能从渲染树里抓到 CanvasBoard 组件')

const entry = {
  id: 'job-1-1',
  kind: 'image',
  rel: '2026-11-19/1200-abcd-cat-1.png',
  file: '1200-abcd-cat-1.png',
  prompt: '一只猫',
  model: 'gpt-image-2',
  width: 1024,
  height: 1024,
  createdAt: 1000,
}

let doc = { nodes: [], edges: [] }
let placedCalls = 0

const baseProps = {
  doc,
  setDoc: (next) => { doc = typeof next === 'function' ? next(doc) : next },
  history: [entry],
  placeIds: [],
  pricing,
  models: { image: ['gpt-image-2'], video: ['sd-2.5-480'] },
  // 节点默认「跟随队列」，预计 / 单价要按队列头算
  queues: { image: ['gpt-image-2'], video: ['sd-2.5-480'] },
  onPlaced: () => { placedCalls += 1 },
  dock: null,
  favoriteIds: new Set(),
  onOpen: () => {},
  onFavorite: () => {},
  onUseAsRef: () => {},
  onImportLatest: () => {},
}

/* --- 情况一：placeIds 为空，不该凭空造节点 --- */
runBoard(baseProps)
assert.equal(doc.nodes.length, 0, '没有待摆放的结果时不该生成节点')

/* --- 情况二：placeIds 有值，应该摆出一个节点 --- */
doc = { nodes: [], edges: [] }
placedCalls = 0
runBoard({ ...baseProps, doc, placeIds: [entry.id] })

assert.equal(placedCalls, 1, '摆放后应回调一次 onPlaced')
assert.equal(doc.nodes.length, 1, '应把生成结果摆到画布上')

const node = doc.nodes[0]
assert.equal(node.type, 'file')
assert.equal(node.file, entry.rel)
assert.equal(node.id, `node-${entry.id}`)
assert.equal(node.width, 320, '1:1 的图应是 320×320')
assert.equal(node.height, 320)
assert.equal(node.hfsy.historyId, entry.id)
assert.equal(node.hfsy.prompt, '一只猫')
assert.equal(node.hfsy.model, 'gpt-image-2')

/* 视口默认 (90,90,1)，假宿主按 1200×800 兜底：
   centerX = (1200/2 - 90) / 1 = 510，centerY = (800/2 - 90) / 1 = 310
   节点左上角 = 中心 - 半宽半高 → x = 510-160 = 350，y = 310-160 = 150 */
assert.equal(node.x, 350, `节点应落在视口中心，实际 x=${node.x}`)
assert.equal(node.y, 150, `节点应落在视口中心，实际 y=${node.y}`)

/* --- 情况三：连续两个结果不该叠在一起 --- */
doc = { nodes: [], edges: [] }
const second = { ...entry, id: 'job-2-1', rel: '2026-11-19/1201-abcd-dog-1.png', width: 1024, height: 1024 }
runBoard({ ...baseProps, doc, history: [entry, second], placeIds: [entry.id, second.id] })

assert.equal(doc.nodes.length, 2)
const [a, b] = doc.nodes
assert.ok(b.x > a.x, '第二个节点应被挤到右边，不能完全重叠')
assert.equal(a.y, b.y, '同一批结果应对齐在同一行')

/* --- 情况四：竖图按比例缩高，不裁切 --- */
doc = { nodes: [], edges: [] }
runBoard({ ...baseProps, doc, history: [{ ...entry, width: 1024, height: 2048 }], placeIds: [entry.id] })
assert.equal(doc.nodes[0].width, 160, '2:3 竖图宽应是 160')
assert.equal(doc.nodes[0].height, 320, '2:3 竖图高应是 320')

/* --- 情况五：尺寸缺失时给个稳妥的兜底 --- */
doc = { nodes: [], edges: [] }
runBoard({ ...baseProps, doc, history: [{ ...entry, width: 0, height: 0 }], placeIds: [entry.id] })
assert.equal(doc.nodes[0].width, 320)
assert.equal(doc.nodes[0].height, 240, '缺尺寸时应退到 4:3')

/* --- 情况六：第一个结果回填到节点自己身上，多出来的才摆到右侧 --- */
doc = {
  nodes: [{
    id: 'gen-1',
    type: 'generator',
    x: 1000,
    y: 200,
    width: 340,
    height: 316,
    hfsy: { kind: 'image', prompt: '猫', count: 2, jobId: 'job-9', output: null, extras: [] },
  }],
  edges: [],
}
const genHistory = [
  { id: 'job-9-1', kind: 'image', model: 'gpt-image-2', rel: '2026-11-19/a.png', width: 1024, height: 1024 },
  { id: 'job-9-2', kind: 'image', model: 'gpt-image-2', rel: '2026-11-19/b.png', width: 1024, height: 1024 },
  { id: 'job-other-1', kind: 'image', model: 'gpt-image-2', rel: '2026-11-19/c.png', width: 1024, height: 1024 },
]
runBoard({ ...baseProps, doc, history: genHistory, placeIds: [] })

assert.equal(doc.nodes.length, 2, '一个结果回填节点、一个摆右边，别家的不能被吸过来')
const genNode = doc.nodes[0]
assert.equal(genNode.id, 'gen-1')
assert.equal(genNode.hfsy.output.historyId, 'job-9-1', '第一个结果应直接落在节点上')
assert.equal(genNode.hfsy.output.rel, '2026-11-19/a.png')
assert.equal(genNode.height, 316 + 196, '有产出后节点要长高，腾出预览带')
assert.equal(genNode.hfsy.extras.length, 1, '多出来的结果要记账，免得重复摆')
assert.equal(genNode.hfsy.spent.length, 1, '只该记这个节点自己的任务')
assert.equal(genNode.hfsy.spent[0].model, 'gpt-image-2')
assert.equal(genNode.hfsy.spent[0].kind, 'image')
assert.equal(genNode.hfsy.spent[0].units, 2, '两张图就该记两笔，别家任务不算进来')
assert.equal(genNode.hfsy.lastRun.units, 2, '本次消耗按实际落盘张数算')
assert.equal(genNode.hfsy.lastRun.jobId, 'job-9')

/* 节点上要能直接读到单价、本次实付、预计 */
const priceText = (tree) => collectText(findClass(tree, 'hs-gen-price')[0]).replace(/\s+/gu, ' ').trim()
const rtPrice = { cursor: 0, states: [], refs: [], effects: [] }
const priceTree = renderWith({ ...baseProps, doc, history: genHistory, placeIds: [] }, rtPrice)
assert.match(priceText(priceTree), /单价 \$0\.02\/ 张/u, `单价没显示出来：${priceText(priceTree)}`)
assert.match(priceText(priceTree), /本次 \$0\.04/u, `本次消耗没显示出来：${priceText(priceTree)}`)
assert.match(String(findClass(priceTree, 'hs-gen-run')[0].children[0]), /预计 \$0\.04/u, '生成按钮上应带预计花费')

const results = doc.nodes.slice(1)
for (const node of results) {
  assert.equal(node.type, 'file')
  assert.equal(node.hfsy.sourceNodeId, 'gen-1', '结果应记住来源节点')
  assert.equal(node.x, genNode.x + genNode.width + 48, '多余结果应摆在生成节点右侧')
  assert.equal(node.y, genNode.y + 24, '与生成节点顶部对齐')
}

/* --- 情况七：已经有过的结果不能重复回填，也不能重复摆 --- */
runBoard({ ...baseProps, doc, history: genHistory, placeIds: [] })
assert.equal(doc.nodes.length, 2, '同一批结果再跑一次也不该重复添加')
assert.equal(doc.nodes[0].hfsy.output.historyId, 'job-9-1', '产出不应被后来的结果顶掉')

/* --- 情况七点二：升级前跑过的节点（有产出、没记账）也要补出「本次消耗」 --- */
doc = {
  nodes: [{
    id: 'gen-old',
    type: 'generator',
    x: 1000,
    y: 200,
    width: 340,
    height: 512,
    hfsy: {
      kind: 'image',
      prompt: '猫',
      count: 2,
      model: 'gpt-image-2',
      jobId: 'job-9',
      output: { rel: '2026-11-19/a.png', kind: 'image', historyId: 'job-9-1', model: 'gpt-image-2' },
      extras: [{ rel: '2026-11-19/b.png', kind: 'image', historyId: 'job-9-2' }],
    },
  }],
  edges: [],
}
runBoard({ ...baseProps, doc, history: genHistory, placeIds: [] })
const oldNode = doc.nodes[0]
assert.equal(oldNode.hfsy.spent.length, 1, '老节点也要补出一条累计')
assert.equal(oldNode.hfsy.spent[0].units, 2, '已经落盘的两张图都要补进累计')
assert.equal(oldNode.hfsy.lastRun.units, 2, '补出来的「本次」应是整个任务的产出')
assert.equal(oldNode.hfsy.lastRun.jobId, 'job-9')

/* 补过一次就不再补，免得每轮渲染都往上加 */
runBoard({ ...baseProps, doc, history: genHistory, placeIds: [] })
assert.equal(doc.nodes[0].hfsy.spent[0].units, 2, '重复跑 effect 不该重复记账')

/* --- 情况七点三：视频老节点按历史里的时长补 --- */
doc = {
  nodes: [{
    id: 'gen-oldv',
    type: 'generator',
    x: 1000,
    y: 200,
    width: 340,
    height: 512,
    hfsy: {
      kind: 'video',
      prompt: '猫狗对峙',
      model: 'sd-2.5-480',
      jobId: 'job-v1',
      output: { rel: '2026-11-19/clip.mp4', kind: 'video', historyId: 'job-v1', model: 'sd-2.5-480' },
      extras: [],
    },
  }],
  edges: [],
}
const legacyVideo = [{ id: 'job-v1', kind: 'video', model: 'sd-2.5-480', rel: '2026-11-19/clip.mp4', duration: 4, resolution: '480p' }]
runBoard({ ...baseProps, doc, history: legacyVideo, placeIds: [] })
assert.equal(doc.nodes[0].hfsy.spent[0].units, 4, '视频老节点按 4s 补账')
assert.equal(doc.nodes[0].hfsy.lastRun.units, 4)

/* --- 情况七点五：视频任务的落盘记录 id 就是 jobId 本身（图片才带 -1 后缀） --- */
doc = {
  nodes: [{
    id: 'gen-v',
    type: 'generator',
    x: 1000,
    y: 200,
    width: 340,
    height: 316,
    hfsy: { kind: 'video', prompt: '猫狗对峙', jobId: 'job-v1', output: null, extras: [] },
  }],
  edges: [],
}
const videoHistory = [{ id: 'job-v1', kind: 'video', model: 'sd-2.5-480', rel: '2026-11-19/clip.mp4', duration: 4, resolution: '480p', durationMs: 23_400 }]
runBoard({ ...baseProps, doc, history: videoHistory, placeIds: [] })

assert.equal(doc.nodes.length, 1, '视频一个任务只出一个文件，不该多摆节点')
const videoNode = doc.nodes[0]
assert.equal(videoNode.hfsy.output?.historyId, 'job-v1', '视频结果也要回填到节点上，否则节点只有「完成」没有预览')
assert.equal(videoNode.hfsy.output.kind, 'video')
/* 用时：认领产出时就把历史里的 durationMs 记到节点上，任务表被清空后仍显示 */
assert.equal(videoNode.hfsy.elapsedMs, 23_400, `节点要记住这次用了多久：${videoNode.hfsy.elapsedMs}`)
assert.equal(videoNode.height, 316 + 196, '视频有产出后同样要长高，腾出预览带')
assert.equal(videoNode.hfsy.spent.length, 1)
assert.equal(videoNode.hfsy.spent[0].model, 'sd-2.5-480')
assert.equal(videoNode.hfsy.spent[0].kind, 'video')
assert.equal(videoNode.hfsy.spent[0].units, 4, '视频按秒记账：4s 就是 4 个单位')
assert.equal(videoNode.hfsy.lastRun.units, 4)

const rtVideoPrice = { cursor: 0, states: [], refs: [], effects: [] }
const videoPriceTree = renderWith({ ...baseProps, doc, history: videoHistory, placeIds: [] }, rtVideoPrice)
assert.match(priceText(videoPriceTree), /单价 \$0\.15\/ 秒/u, `视频单价没显示：${priceText(videoPriceTree)}`)
assert.match(priceText(videoPriceTree), /本次 \$0\.60/u, `4s × $0.15 应是 $0.60：${priceText(videoPriceTree)}`)

/* --- 情况七点六：同一个节点再跑一次，本次是新的、累计把两次加起来 --- */
const rerunNode = { ...videoNode, hfsy: { ...videoNode.hfsy, jobId: 'job-v2', output: null } }
doc = { nodes: [rerunNode], edges: [] }
const secondVideo = { id: 'job-v2', kind: 'video', model: 'sd-2.5-480', rel: '2026-11-19/clip2.mp4', duration: 4, resolution: '480p' }
runBoard({ ...baseProps, doc, history: [...videoHistory, secondVideo], placeIds: [] })

assert.equal(doc.nodes.length, 1, '重跑一次不该多出节点')
assert.equal(doc.nodes[0].hfsy.spent.length, 1, '同一个模型两次跑完还是一个桶')
assert.equal(doc.nodes[0].hfsy.spent[0].units, 8, '两次的秒数都要进累计')
assert.equal(doc.nodes[0].hfsy.lastRun.jobId, 'job-v2', '本次只算最近一次任务')
assert.equal(doc.nodes[0].hfsy.lastRun.units, 4)

const rtRerun = { cursor: 0, states: [], refs: [], effects: [] }
const rerunTree = renderWith({ ...baseProps, doc, history: [...videoHistory, secondVideo], placeIds: [] }, rtRerun)
assert.match(priceText(rerunTree), /本次 \$0\.60 · 累计 \$1\.20/u, `多次生成要看得出总消耗和当次消耗：${priceText(rerunTree)}`)

/* --- 情况七点六五：整条计费的视频（海螺 minimax-h3 $0.80/条）不能按秒乘 --- */
const flatPricing = {
  ok: true,
  currency: '$',
  models: {
    'gpt-image-2': { price: 0.02, perSecond: false, tag: '图片' },
    'sd-2.5-480': { price: 0.15, perSecond: true, tag: '视频' },
    'minimax-h3': { price: 0.8, perSecond: false, tag: '视频' },
  },
}
doc = {
  nodes: [{
    id: 'node-flat',
    type: 'generator',
    x: 0,
    y: 0,
    width: 340,
    height: 316,
    hfsy: { kind: 'video', model: 'minimax-h3', prompt: '兔子跳舞', duration: 4, jobId: 'job-flat', output: null, extras: [] },
  }],
  edges: [],
}
const flatHistory = [{ id: 'job-flat', kind: 'video', model: 'minimax-h3', rel: '2026-11-20/flat.mp4', duration: 4, resolution: '720p' }]
runBoard({ ...baseProps, doc, history: flatHistory, placeIds: [], pricing: flatPricing })
assert.equal(doc.nodes[0].hfsy.spent[0].units, 1, '整条计费的视频只记 1 条，不按秒乘')
assert.equal(doc.nodes[0].hfsy.lastRun.units, 1)

const rtFlat = { cursor: 0, states: [], refs: [], effects: [] }
const flatTree = renderWith({ ...baseProps, doc, history: flatHistory, placeIds: [], pricing: flatPricing }, rtFlat)
const flatText = priceText(flatTree)
assert.match(flatText, /单价 \$0\.80\/ 条/u, `整条计费的视频该写「/条」而不是「/张」：${flatText}`)
assert.match(flatText, /本次 \$0\.80/u, `4s 的 minimax 也只该算一条 $0.80：${flatText}`)
assert.match(String(findClass(flatTree, 'hs-gen-run')[0].children[0]), /预计 \$0\.80/u, '预计花费不能按秒乘')

// 换成按秒的 sd，同样 4s 就该是 4 × 0.15
const rtFlatSd = { cursor: 0, states: [], refs: [], effects: [] }
const flatSdDoc = { nodes: [{ ...doc.nodes[0], hfsy: { ...doc.nodes[0].hfsy, model: 'sd-2.5-480' } }], edges: [] }
const flatSdTree = renderWith({ ...baseProps, doc: flatSdDoc, history: flatHistory, placeIds: [], pricing: flatPricing }, rtFlatSd)
assert.match(String(findClass(flatSdTree, 'hs-gen-run')[0].children[0]), /预计 \$0\.60/u, '按秒的模型仍要乘时长')

/* --- 情况七点六八：节点配置跟着中转文档的约束走（时长选项 / 提示 / 缺图拦截） --- */
const specProps = {
  ...baseProps,
  models: { image: ['gpt-image-2'], video: ['minimax-h3'] },
  queues: { image: ['gpt-image-2'], video: ['minimax-h3'] },
  limits: { maxRefs: 4, videoDuration: { 'minimax-h3': { min: 5, max: 15 } }, videoNeedsImage: ['minimax-h3'] },
  specs: {
    at: 1,
    source: 'docs',
    models: {
      'minimax-h3': {
        kind: 'video',
        duration: { min: 5, max: 15 },
        images: { min: 1, max: 9 },
        resolutions: ['720p'],
        promptMax: 7000,
        note: '分辨率：720p，支持9图，必须至少一张图片',
      },
    },
  },
}
doc = {
  nodes: [{
    id: 'node-spec',
    type: 'generator',
    x: 0,
    y: 0,
    width: 340,
    height: 316,
    hfsy: { kind: 'video', model: 'minimax-h3', prompt: '兔子跳舞', duration: 4, output: null, extras: [] },
  }],
  edges: [],
}
const rtSpec = { cursor: 0, states: [], refs: [], effects: [] }
const specTree = renderWith({ ...specProps, doc, placeIds: [] }, rtSpec)

const specLine = String(collectText(findClass(specTree, 'hs-gen-spec')[0] ?? {}))
assert.match(specLine, /5~15s/u, `节点上要写清文档给的时长区间：${specLine}`)
assert.match(specLine, /需 ≥1 图/u, `节点上要写清必须带图：${specLine}`)
assert.match(specLine, /720p/u)
assert.match(specLine, /提示词 ≤ 7000/u)
assert.match(specLine, /缺参考图/u, `没连图时这一行要变红提示：${specLine}`)

// 时长下拉只给区间内的值：4s 非法，最小 5s
const specSelects = findClass(specTree, 'hs-gen-row')[0]
const durationSelect = walk(specSelects).find((node) => node.type === 'select' && String(node.props?.value ?? '') === '5')
assert.ok(durationSelect !== undefined, '时长下拉应该夹到 5s')
const options = walk(durationSelect).filter((node) => node.type === 'option').map((node) => String(node.props?.value))
assert.deepEqual(options, ['5', '6', '8', '10', '15'], `海螺只能选 5~15：${JSON.stringify(options)}`)

// 旧宿主（/state 里没有 limits.videoDuration）时，节点上要直说原因，别让人以为约束没生效
const rtStale = { cursor: 0, states: [], refs: [], effects: [] }
const staleTree = renderWith({ ...specProps, limits: undefined, specs: undefined, doc, placeIds: [] }, rtStale)
assert.match(String(collectText(findClass(staleTree, 'hs-gen-spec')[0] ?? {})), /宿主插件未更新/u, '旧宿主要在节点上提示重启')

/* --- 情况七点七：成品节点也要标出这一件的实付 --- */
doc = {
  nodes: [{
    id: 'node-p',
    type: 'file',
    file: entry.rel,
    x: 0,
    y: 0,
    width: 320,
    height: 320,
    hfsy: { historyId: entry.id, kind: 'image', rel: entry.rel, model: 'gpt-image-2' },
  }, {
    id: 'node-vp',
    type: 'file',
    file: '2026-11-19/clip.mp4',
    x: 400,
    y: 0,
    width: 320,
    height: 180,
    hfsy: { historyId: 'job-v1', kind: 'video', rel: '2026-11-19/clip.mp4', model: 'sd-2.5-480', duration: 4 },
  }],
  edges: [],
}
const rtChip = { cursor: 0, states: [], refs: [], effects: [] }
const chipTree = renderWith({ ...baseProps, doc, history: [entry, ...videoHistory], placeIds: [] }, rtChip)
const chips = findClass(chipTree, 'hs-node-price').map((node) => collectText(node))
assert.deepEqual(chips, ['$0.02', '$0.60'], `成品节点的实付角标不对：${JSON.stringify(chips)}`)

/* --- 情况八：右键空白处出「新建」菜单，落点是鼠标位置而不是视口中心 --- */
doc = { nodes: [], edges: [] }
const rtMenu = { cursor: 0, states: [], refs: [], effects: [] }
/** 宿主上挂的原生监听（滚轮缩放）；runBoard 会立刻 dispose，所以另留一份 */
const hostListeners = new Map()
const fakeHost = {
  clientWidth: 1000,
  clientHeight: 700,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 700 }),
  setPointerCapture() {},
  addEventListener: (type, fn) => { hostListeners.set(type, fn) },
  removeEventListener: (type) => { hostListeners.delete(type) },
}
/** 迷你运行时里没人给 ref 赋值，手动把 hostRef（唯一 current 还是 null 的那个）挂上假宿主。 */
function attachHost(rt) {
  const hostRef = Object.values(rt.refs).find((item) => item !== null && typeof item === 'object' && item.current === null)
  assert.ok(hostRef, '应能找到 hostRef')
  hostRef.current = fakeHost
}

renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtMenu)
attachHost(rtMenu)

let prevented = 0
const canvasEl = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtMenu), 'hs-canvas')[0]
assert.ok(canvasEl, '应能拿到画布元素')
assert.equal(typeof canvasEl.props.onContextMenu, 'function', '画布应挂 onContextMenu')
canvasEl.props.onContextMenu({
  preventDefault() { prevented += 1 },
  clientX: 300,
  clientY: 200,
  target: null,
})
assert.equal(prevented, 1, '右键应拦掉浏览器默认菜单')

const bgMenu = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtMenu), 'hs-ctx')[0]
assert.ok(bgMenu, '右键空白处应弹出菜单')
const bgButtons = () => walk(bgMenu).filter((item) => item.type === 'button')
const bgLabels = bgButtons().map((item) => item.children[0])
assert.deepEqual(
  bgLabels,
  ['新建文本节点', '角色节点', '参考图节点', '生成', '处理', '图像', '优化提示词', '从历史挑选'],
  `空白菜单项不对：${bgLabels}`,
)
/* 二级菜单：三个分组带 › 箭头，悬停才展开 */
const groupRows = bgButtons().filter((item) => String(item.props?.className ?? '').includes('hs-ctx-group'))
assert.equal(groupRows.length, 3, `应有 3 个二级分组，实际 ${groupRows.length}`)
assert.equal(findClass(bgMenu, 'hs-ctx-sub').length, 0, '没悬停时不该有二级菜单')

const hoverGroup = (tree, label) => {
  const row = walk(tree).filter((item) => item.type === 'button' && item.children[0] === label)[0]
  assert.ok(row, `菜单里应有「${label}」`)
  row.props.onPointerEnter({})
  return renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtMenu)
}

let subTree = hoverGroup(bgMenu, '处理')
const subMenu = findClass(subTree, 'hs-ctx-sub')[0]
assert.ok(subMenu, '悬停「处理」应浮出二级菜单')
const subLabels = walk(subMenu).filter((item) => item.type === 'button').map((item) => item.children[0])
assert.deepEqual(subLabels, ['4K 增强', '插帧', '透明', '视频合成'], `「处理」的子项不对：${subLabels}`)

subTree = hoverGroup(bgMenu, '生成')
assert.deepEqual(
  walk(findClass(subTree, 'hs-ctx-sub')[0]).filter((item) => item.type === 'button').map((item) => item.children[0]),
  ['生图节点', '视频节点', '角色动画'],
  '「生成」的子项不对',
)

subTree = hoverGroup(bgMenu, '图像')
assert.deepEqual(
  walk(findClass(subTree, 'hs-ctx-sub')[0]).filter((item) => item.type === 'button').map((item) => item.children[0]),
  ['UI 抠图', 'UI 拆分', 'Spine 拆分'],
  '「图像」的子项不对',
)

// 悬停到普通项上，二级菜单要收起来
walk(bgMenu).filter((item) => item.type === 'button' && item.children[0] === '新建文本节点')[0].props.onPointerEnter({})
assert.equal(findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtMenu), 'hs-ctx-sub').length, 0, '移到普通项上应收起二级菜单')

/* 点第一项：按右键落点 (300,200) 换算成世界坐标 (210,110) 建文本节点 */
walk(bgMenu).filter((item) => item.type === 'button')[0].props.onClick()
assert.equal(doc.nodes.length, 1, '应新建一个节点')
assert.equal(doc.nodes[0].type, 'text')
assert.equal(doc.nodes[0].x, 80, `落点 x 应为 210-130=80，实际 ${doc.nodes[0].x}`)
assert.equal(doc.nodes[0].y, 40, `落点 y 应为 110-70=40，实际 ${doc.nodes[0].y}`)

/* --- 情况九：右键节点出节点菜单，不是新建菜单 --- */
doc = {
  nodes: [{ id: 'node-a', type: 'text', text: 'hi', x: 0, y: 0, width: 260, height: 140, hfsy: { kind: 'text' } }],
  edges: [],
}
const rtNode = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtNode)
attachHost(rtNode)
const nodeTarget = new sandbox.Element()
nodeTarget.closest = (selector) => (selector === '[data-node-id]' ? { getAttribute: () => 'node-a' } : null)

const canvasEl2 = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtNode), 'hs-canvas')[0]
canvasEl2.props.onContextMenu({ preventDefault() {}, clientX: 40, clientY: 60, target: nodeTarget })

const nodeMenu = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtNode), 'hs-ctx')[0]
assert.ok(nodeMenu, '右键节点应弹出菜单')
const nodeLabels = walk(nodeMenu).filter((item) => item.type === 'button').map((item) => item.children[0])
assert.deepEqual(nodeLabels, ['编辑文本', '复制节点', '从画布移除'], `节点菜单项不对：${nodeLabels}`)

/* --- 情况十：连线既是输入也是参考 --- */
doc = {
  nodes: [
    { id: 'pic-1', type: 'file', file: '2026-11-19/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } },
    { id: 'prm-1', type: 'prompt', x: 0, y: 400, width: 320, height: 292, hfsy: { input: '一句话', output: '雨夜霓虹街头，少女奔跑', status: 'idle' } },
    { id: 'gen-2', type: 'generator', x: 900, y: 200, width: 340, height: 316, hfsy: { kind: 'image', prompt: '', model: '', jobId: '', error: '', output: null, extras: [] } },
  ],
  edges: [
    { id: 'e1', from: 'pic-1', to: 'gen-2' },
    { id: 'e2', from: 'prm-1', to: 'gen-2' },
  ],
}
const rtLink = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtLink)
attachHost(rtLink)
const linkTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtLink)

const edgePaths = walk(linkTree).filter((item) => String(item.props?.className ?? '') === 'hs-edge')
assert.equal(edgePaths.length, 2, `两条连线应画成两条路径，实际 ${edgePaths.length}`)
assert.match(String(edgePaths[0].props.d), /^M 320 160 C /, `连线应从源节点右侧中点出发：${edgePaths[0].props.d}`)
assert.equal(edgePaths[0].props.markerEnd, 'url(#hs-arrow)', '连线末端应带箭头')

const runBtn = walk(linkTree).filter((item) => item.type === 'button' && String(item.children[0]).startsWith('生成'))[0]
assert.ok(runBtn, '应能找到生成按钮')
assert.equal(runBtn.props.disabled, false, '自己的提示词为空、但上游有提示词时也该能点')

fetchCalls.length = 0
runBtn.props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 5))

assert.equal(fetchCalls.length, 1, '应提交一次任务')
assert.match(fetchCalls[0].url, /\/generate$/)
const sent = JSON.parse(fetchCalls[0].body)
assert.equal(sent.prompt, '雨夜霓虹街头，少女奔跑', '提示词应顺着连线取自上游提示词节点')
assert.deepEqual(sent.refs, ['2026-11-19/a.png'], '上游图片应自动成为参考图')

/* --- 情况十点一：上游提示词是「可编辑内容」，不是占位符 --- */
const genText = (tree) => walk(tree).filter((item) => item.type === 'textarea' && item.props['data-inherited'] !== undefined)[0]
const inheritedText = genText(linkTree)
assert.equal(inheritedText.props.value, '雨夜霓虹街头，少女奔跑', '上游提示词要真的填进输入框，而不是只当占位符')
assert.equal(inheritedText.props['data-inherited'], 'true', '跟随上游时要标出来')
assert.equal(walk(linkTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-reset').length, 0, '还在跟随时不需要「恢复跟随」')

/* 改一个字：落到节点自己身上，不再跟随上游 */
inheritedText.props.onChange({ target: { value: '雨夜霓虹街头，少女狂奔（手改）' } })
assert.equal(doc.nodes[2].hfsy.prompt, '雨夜霓虹街头，少女狂奔（手改）', '编辑要写回节点自己的提示词')
const editedTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtLink)
const editedText = genText(editedTree)
assert.equal(editedText.props.value, '雨夜霓虹街头，少女狂奔（手改）')
assert.equal(editedText.props['data-inherited'], 'false', '改过之后就不再是继承态')
const resetBtn = walk(editedTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-reset')[0]
assert.ok(resetBtn, '自己改过之后要能一键回到跟随上游')
assert.equal(resetBtn.children[0], '恢复跟随上游')

/* 点一下：清空自己的提示词，重新跟着上游走 */
resetBtn.props.onClick({ stopPropagation() {} })
assert.equal(doc.nodes[2].hfsy.prompt, '', '「恢复跟随上游」应清空自己的提示词')
const backTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtLink)
assert.equal(genText(backTree).props.value, '雨夜霓虹街头，少女奔跑', '恢复后应重新显示上游提示词')

/* 改过的字才铺底色（逐字比对），继承态不铺 */
doc.nodes[2].hfsy.prompt = '雨夜霓虹街头，少女狂奔（手改）'
const ownTree = renderWith({ ...baseProps, doc, history: [], placeIds: [], promptBg: '#ffe9c7' }, rtLink)
const ownText = genText(ownTree)
assert.equal(ownText.props['data-own'], 'true', '自己写的要标成 own')
assert.equal(ownText.props.style, undefined, '输入框本身不该整块铺底色')
const marks = walk(ownTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-mark')
assert.ok(marks.length > 0, '改过的字要有高亮')
assert.equal(marks.map((item) => item.children[0]).join(''), '狂（手改）', `只标改过的字，实际标了「${marks.map((item) => item.children[0]).join('')}」`)
assert.equal(marks[0].props.style.background, '#ffe9c7', '高亮要用设置里的底色')

/* 没改字（只是把上游原文原样存成自己的）→ 一个字都不标 */
doc.nodes[2].hfsy.prompt = '雨夜霓虹街头，少女奔跑'
const sameTree = renderWith({ ...baseProps, doc, history: [], placeIds: [], promptBg: '#ffe9c7' }, rtLink)
assert.equal(walk(sameTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-mark').length, 0, '和上游一样时不该有高亮')

/* 继承态：整段蓝字 + 虚线，没有高亮层 */
const inheritTree = renderWith({
  ...baseProps,
  doc: { nodes: [doc.nodes[0], doc.nodes[1], { ...doc.nodes[2], hfsy: { ...doc.nodes[2].hfsy, prompt: '' } }], edges: doc.edges },
  history: [],
  placeIds: [],
  promptBg: '#ffe9c7',
}, rtLink)
assert.equal(genText(inheritTree).props.style, undefined, '继承态不该铺「自己改过」的底色')
assert.equal(genText(inheritTree).props['data-inherited'], 'true')
assert.equal(walk(inheritTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-hl').length, 0, '继承态不该有高亮层')
console.log('✓ 上游提示词可直接编辑：改字→落到本节点，一键可恢复跟随；只给改过的字铺底色')

/* --- 情况十点五：视频节点吃上游图片当参考图，也吃上游视频当参考视频（模型支持时） --- */
doc = {
  nodes: [
    { id: 'pic-1', type: 'file', file: '2026-11-19/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } },
    { id: 'vid-1', type: 'file', file: '2026-11-19/clip.mp4', x: 0, y: 400, width: 320, height: 320, hfsy: { kind: 'video' } },
    { id: 'gen-v', type: 'generator', x: 900, y: 200, width: 340, height: 512, hfsy: { kind: 'video', prompt: '让猫轻轻眨眼', model: '', jobId: '', error: '', output: null, extras: [] } },
  ],
  edges: [
    { id: 'e1', from: 'pic-1', to: 'gen-v' },
    { id: 'e2', from: 'vid-1', to: 'gen-v' },
  ],
}
const rtVideo = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtVideo)
attachHost(rtVideo)
const videoTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtVideo)
const refsLine = walk(videoTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-refs')[0]
assert.ok(refsLine, '视频节点应显示上游信息')
assert.match(refsLine.children.join(''), /参考图 1/u, `视频节点应标出参考图张数：${refsLine.children.join('')}`)
const videoBtn = walk(videoTree).filter((item) => item.type === 'button' && String(item.children[0]).startsWith('生成'))[0]
assert.ok(videoBtn, '视频节点应能找到生成按钮')
fetchCalls.length = 0
videoBtn.props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 5))
const sentVideo = JSON.parse(fetchCalls[0].body)
assert.equal(sentVideo.kind, 'video')
assert.deepEqual(sentVideo.refs, ['2026-11-19/a.png'], '图片走 refs')
assert.deepEqual(sentVideo.videos, ['2026-11-19/clip.mp4'], '视频走 videos，和 refs 分开')
assert.match(refsLine.children.join(''), /参考视频 1/u, `视频节点要标出参考视频条数：${refsLine.children.join('')}`)

/* --- 情况十一：从端口拉线松手在空白处，就地弹「新建」菜单，建完自动连上 --- */
doc = {
  nodes: [{
    id: 'gen-3',
    type: 'generator',
    x: 0,
    y: 0,
    width: 340,
    height: 316,
    hfsy: { kind: 'image', prompt: '小狗', model: '', jobId: '', error: '', output: null, extras: [] },
  }],
  edges: [],
}
const rtPort = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtPort)
attachHost(rtPort)

const portTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtPort)
const port = walk(portTree).find((item) => String(item.props?.className ?? '') === 'hs-port')
assert.ok(port, '生成器节点应有连线端口')
port.props.onPointerDown({ button: 0, clientX: 350, clientY: 160, stopPropagation() {}, preventDefault() {} })
assert.ok(windowListeners.has('pointermove'), '按下端口后应开始跟踪鼠标')
assert.ok(windowListeners.has('pointerup'), '按下端口后应等待松手')

windowListeners.get('pointermove')({ clientX: 700, clientY: 400 })
// 松手落在空白处（elementFromPoint 返回 null）
windowListeners.get('pointerup')({ clientX: 700, clientY: 400 })

const linkMenuTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtPort)
const linkMenu = findClass(linkMenuTree, 'hs-ctx')[0]
assert.ok(linkMenu, '松手在空白处应弹出新建菜单')
const head = findClass(linkMenuTree, 'hs-ctx-head')[0]
assert.ok(head, '拉线弹出的菜单应有「连到新节点」提示')
assert.equal(head.children[0], '连到新节点')
assert.equal(windowListeners.size, 0, '松手后应把临时监听摘掉')

const linkLabels = walk(linkMenu).filter((item) => item.type === 'button').map((item) => item.children[0])
assert.deepEqual(
  linkLabels,
  ['新建文本节点', '生成', '处理', '图像', '优化提示词', '从历史挑选'],
  `拉线菜单项不对：${linkLabels}`,
)
// 角色节点是数据源，不接输入：从端口拉出来的菜单里不该出现
assert.ok(!linkLabels.includes('角色节点'), '拉线菜单里不该有「角色节点」')

/* 悬停「生成」→ 二级菜单里选「生图节点」：新节点建在松手的位置，并自动连回 gen-3 */
const linkGenRow = walk(linkMenu).filter((item) => item.type === 'button' && item.children[0] === '生成')[0]
assert.ok(linkGenRow, '拉线菜单里应有「生成」分组')
linkGenRow.props.onPointerEnter({})
const linkSub = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtPort), 'hs-ctx-sub')[0]
assert.ok(linkSub, '悬停「生成」应浮出二级菜单')
walk(linkSub).filter((item) => item.type === 'button')[0].props.onClick()
assert.equal(doc.nodes.length, 2, '应新建一个节点')
assert.equal(doc.edges.length, 1, '新节点应自动连回源节点')
assert.equal(doc.edges[0].from, 'gen-3')
assert.equal(doc.edges[0].to, doc.nodes[1].id)
assert.equal(doc.nodes[1].type, 'generator')
// 松手点屏幕 (700,400) → 世界坐标 (610,310)；生图节点 340×316 → 左上角 (440,152)
assert.equal(doc.nodes[1].x, 440, `新节点 x 应为 610-170=440，实际 ${doc.nodes[1].x}`)
assert.equal(doc.nodes[1].y, 152, `新节点 y 应为 310-158=152，实际 ${doc.nodes[1].y}`)

/* --- 情况十二：生成中要有可见进度（阶段文案 + 进度条） --- */
const progressNode = {
  id: 'gen-4',
  type: 'generator',
  x: 0,
  y: 0,
  width: 340,
  height: 316,
  hfsy: { kind: 'image', prompt: '一只猫', model: '', jobId: '', error: '', output: null, extras: [] },
}

const statusOf = (tree) => findClass(tree, 'hs-gen-state')[0]?.children?.[0] ?? ''
const barOf = (tree) => findClass(tree, 'hs-gen-bar')[0]?.props?.['data-state']

/* 1) 刚点完生成、还没拿到任务号 */
const rtStatus = { cursor: 0, states: [], refs: [], effects: [] }
let tree = renderWith({ ...baseProps, doc: { nodes: [{ ...progressNode, hfsy: { ...progressNode.hfsy, submitting: true } }], edges: [] }, history: [], placeIds: [] }, rtStatus)
attachHost(rtStatus)
assert.equal(statusOf(tree), '提交中…', '点完生成应立刻有反馈')
assert.equal(barOf(tree), 'running', '提交中进度条应该在动')
const submitBtn = findClass(tree, 'hs-gen-run')[0]
assert.ok(submitBtn, '应能找到生成按钮')
assert.equal(submitBtn.props.disabled, true, '提交中按钮应禁用')

/* 2) 任务在跑：直接用宿主写的 phase + elapsedMs */
tree = renderWith({
  ...baseProps,
  doc: { nodes: [{ ...progressNode, hfsy: { ...progressNode.hfsy, jobId: 'job-1' } }], edges: [] },
  history: [],
  placeIds: [],
  jobs: [{ id: 'job-1', status: 'running', phase: '下载第 1/2 张', elapsedMs: 4200, error: '' }],
}, rtStatus)
assert.equal(statusOf(tree), '下载第 1/2 张 · 4.2s', `阶段文案不对：${statusOf(tree)}`)
assert.equal(barOf(tree), 'running')

/* 3) 完成 */
tree = renderWith({
  ...baseProps,
  doc: { nodes: [{ ...progressNode, hfsy: { ...progressNode.hfsy, jobId: 'job-1' } }], edges: [] },
  history: [],
  placeIds: [],
  jobs: [{ id: 'job-1', status: 'succeeded', phase: '完成', elapsedMs: 12300, error: '' }],
}, rtStatus)
assert.equal(statusOf(tree), '完成 · 12.3s')
assert.equal(barOf(tree), 'done')

/* 4) 失败 */
tree = renderWith({
  ...baseProps,
  doc: { nodes: [{ ...progressNode, hfsy: { ...progressNode.hfsy, jobId: 'job-1' } }], edges: [] },
  history: [],
  placeIds: [],
  jobs: [{ id: 'job-1', status: 'failed', phase: '请求中转', elapsedMs: 800, error: '上游 500' }],
}, rtStatus)
assert.equal(barOf(tree), 'failed')

/* 5) 空闲：不显示文案，进度条也不占视觉 */
tree = renderWith({ ...baseProps, doc: { nodes: [progressNode], edges: [] }, history: [], placeIds: [] }, rtStatus)
assert.equal(statusOf(tree), '', '没跑任务时不该显示状态')
assert.equal(barOf(tree), 'idle')

/* 6) 重启后的老画布：任务表里已经没有这个 jobId 了，不能一直挂「已提交，等状态…」 */
tree = renderWith({
  ...baseProps,
  doc: { nodes: [{ ...progressNode, hfsy: { ...progressNode.hfsy, jobId: 'job-gone' } }], edges: [] },
  history: [],
  placeIds: [],
  jobs: [],
}, rtStatus)
assert.match(statusOf(tree), /重启/u, `老任务要说明是重启丢的：${statusOf(tree)}`)
assert.equal(barOf(tree), 'failed', '丢了任务就别再显示成「跑着」')

/* 7) 已经有产出的节点：任务查不到也应该是「完成」，用时还得记得住 */
tree = renderWith({
  ...baseProps,
  doc: {
    nodes: [{
      ...progressNode,
      hfsy: { ...progressNode.hfsy, jobId: 'job-gone', output: { rel: '2026-11-20/a.png', kind: 'image' }, elapsedMs: 12_300 },
    }],
    edges: [],
  },
  history: [],
  placeIds: [],
  jobs: [],
}, rtStatus)
assert.equal(statusOf(tree), '完成 · 12.3s', `有产出就是完成，且要带上记下的用时：${statusOf(tree)}`)
assert.equal(barOf(tree), 'done')

/* 8) 刚提交、还没轮询到的：仍然是「已提交，等状态…」 */
tree = renderWith({
  ...baseProps,
  doc: { nodes: [{ ...progressNode, hfsy: { ...progressNode.hfsy, jobId: 'job-new', submittedAt: Date.now() } }], edges: [] },
  history: [],
  placeIds: [],
  jobs: [],
}, rtStatus)
assert.match(statusOf(tree), /等状态/u, `刚提交的不该被判死：${statusOf(tree)}`)
assert.equal(barOf(tree), 'running')

console.log('✓ 空 placeIds 不造节点')
console.log('✓ 生成结果能落成节点：', `${node.id} @ (${node.x}, ${node.y}) ${node.width}×${node.height}`)
console.log('✓ 多结果横向排开、不重叠')
console.log('✓ 竖图按比例、缺尺寸兜底')
console.log('✓ 生成器节点按 jobId 认领结果：', results.length, '个，来源', results[0].hfsy.sourceNodeId)
console.log('✓ 重复执行不叠加')
console.log('✓ 右键空白处：', bgLabels.join(' / '))
console.log('✓ 新建节点落在右键位置：', `(${doc.nodes.length ? 80 : '?'}, 40)`)
console.log('✓ 右键节点：', nodeLabels.join(' / '))
console.log('✓ 连线渲染：', edgePaths.length, '条路径，带箭头')
console.log('✓ 连线当输入：提示词 =', sent.prompt)
console.log('✓ 连线当参考：refs =', JSON.stringify(sent.refs))
console.log('✓ 拉线松手在空白：弹菜单 + 建完自动连上（', doc.edges[0].from, '→', doc.edges[0].to, '）')
console.log('✓ 生成进度：提交中 → 阶段+耗时 → 完成 / 失败，进度条四态')
console.log('✓ 花费：单价 / 本次实付 / 多次累计（按模型分桶）+ 成品节点实付角标')
/* --- 情况十二：画布菜单里能存模板 / 从模板新建 --- */
doc = { nodes: [], edges: [] }
let templateSaved = 0
let templatesOpened = 0
const rtTpl = { cursor: 0, states: [], refs: [], effects: [] }
const tplProps = {
  ...baseProps,
  doc,
  history: [],
  placeIds: [],
  onSaveTemplate: () => { templateSaved += 1 },
  onOpenTemplates: () => { templatesOpened += 1 },
}
const switchButton = findClass(renderWith(tplProps, rtTpl), 'hs-canvas-switch')[0]
assert.ok(switchButton, '应能找到画布切换按钮')
switchButton.props.onClick()
const canvasMenu = findClass(renderWith(tplProps, rtTpl), 'hs-ctx')[0]
assert.ok(canvasMenu, '点画布标题应弹出画布菜单')
const menuLabels = walk(canvasMenu).filter((item) => item.type === 'button').map((item) => String(item.children[0]))
assert.ok(menuLabels.includes('存为模板'), `画布菜单要有「存为模板」：${menuLabels.join(' / ')}`)
assert.ok(menuLabels.includes('从模板新建'), `画布菜单要有「从模板新建」：${menuLabels.join(' / ')}`)

const templateButtons = walk(canvasMenu).filter((item) => item.type === 'button')
templateButtons.find((item) => String(item.children[0]) === '存为模板').props.onClick()
assert.equal(templateSaved, 1, '点「存为模板」要真的走存模板逻辑')
switchButton.props.onClick()
const canvasMenu2 = findClass(renderWith(tplProps, rtTpl), 'hs-ctx')[0]
walk(canvasMenu2).filter((item) => item.type === 'button').find((item) => String(item.children[0]) === '从模板新建').props.onClick()
assert.equal(templatesOpened, 1, '点「从模板新建」要打开模板面板')

/* --- 情况十三：分镜脚本 → 一键拆成多个视频节点 --- */
const storyboardOutput = `\`\`\`json
${JSON.stringify({
  shots: [
    { title: '镜头 1 · 建立', prompt: '雨夜霓虹街头，少女疾速奔跑，镜头跟拍', duration: 5 },
    { title: '镜头 2 · 特写', prompt: '少女回头，雨滴打在脸上，85mm 特写', duration: 4 },
    { title: '镜头 3 · 收尾', prompt: '全景拉开，霓虹灯牌熄灭，镜头升起', duration: 6 },
  ],
})}
\`\`\``
doc = {
  nodes: [{
    id: 'prm-sb',
    type: 'prompt',
    x: 0,
    y: 0,
    width: 320,
    height: 292,
    hfsy: { input: '雨夜奔跑的少女', output: storyboardOutput, status: 'idle', preset: 'storyboard', kind: 'video' },
  }],
  edges: [],
}
const rtSb = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtSb)
const sbTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtSb)
const sbButton = walk(sbTree).filter((item) => item.type === 'button' && String(item.children[0]).startsWith('拆成'))[0]
assert.ok(sbButton, `分镜输出应出现「拆成 N 个分镜节点」按钮`)
assert.match(String(sbButton.children[0]), /3/u, `按钮上要写清拆几个：${sbButton.children[0]}`)
sbButton.props.onClick({ stopPropagation() {} })
assert.equal(doc.nodes.length, 4, '应拆出 3 个视频节点')
assert.equal(doc.nodes[1].type, 'generator')
assert.equal(doc.nodes[1].hfsy.kind, 'video')
assert.equal(doc.nodes[1].hfsy.prompt, '雨夜霓虹街头，少女疾速奔跑，镜头跟拍')
assert.equal(doc.nodes[1].hfsy.duration, 5, '时长要跟着镜头表走')
assert.equal(doc.nodes[2].hfsy.duration, 4)
assert.equal(doc.edges.length, 3, '每个分镜都要连回提示词节点')
assert.equal(doc.edges[0].from, 'prm-sb')
console.log('✓ 分镜脚本：一键拆成', doc.nodes.length - 1, '个视频节点，时长跟着镜头表')

/* --- 情况十四：不支持的模型，连线直接被拒（画布上接不上） --- */
const gateCaps = {
  videoCaps: {
    'minimax-h3': { images: { min: 1, max: 9 }, videos: { max: 0 } },
    'sd-2.5-480': { images: { min: 0, max: 30 }, videos: { max: 10 } },
  },
}
const gateProps = { ...baseProps, history: [], placeIds: [], limits: gateCaps }

function dragPortTo(tree, rt, targetId) {
  const port = walk(tree).find((item) => String(item.props?.className ?? '') === 'hs-port')
  assert.ok(port, '应能找到源节点的连线端口')
  attachHost(rt)
  port.props.onPointerDown({ button: 0, clientX: 10, clientY: 10, stopPropagation() {}, preventDefault() {} })
  sandbox.document.elementFromPoint = () => ({
    closest: (selector) => (selector === '[data-node-id]' ? { getAttribute: () => targetId } : null),
  })
  windowListeners.get('pointerup')({ clientX: 900, clientY: 100 })
  sandbox.document.elementFromPoint = () => null
}

const videoFile = { id: 'vid-2', type: 'file', file: '2026-11-19/clip.mp4', x: 0, y: 0, width: 320, height: 180, hfsy: { kind: 'video' } }
const minimaxNode = { id: 'gen-mm', type: 'generator', x: 900, y: 0, width: 340, height: 316, hfsy: { kind: 'video', model: 'minimax-h3', prompt: '猫眨眼', jobId: '', error: '', output: null, extras: [] } }
const sdNode = { id: 'gen-sd', type: 'generator', x: 900, y: 400, width: 340, height: 316, hfsy: { kind: 'video', model: 'sd-2.5-480', prompt: '接着上一镜', jobId: '', error: '', output: null, extras: [] } }

const gateToasts = []
doc = { nodes: [videoFile, minimaxNode], edges: [] }
const rtGate = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...gateProps, doc, onToast: (message) => gateToasts.push(message) }, rtGate)
const gateTree = renderWith({ ...gateProps, doc, onToast: (message) => gateToasts.push(message) }, rtGate)
dragPortTo(gateTree, rtGate, 'gen-mm')
assert.equal(doc.edges.length, 0, 'minimax-h3 不支持参考视频：这条线不能连上')
assert.equal(gateToasts.length, 1, '被拒时要说明原因')
assert.match(gateToasts[0], /不支持参考视频/u, `提示语不对：${gateToasts[0]}`)

// 换成吃参考视频的 sd-2.5：同样的拖拽应该连上
doc = { nodes: [videoFile, sdNode], edges: [] }
const rtGate2 = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...gateProps, doc }, rtGate2)
const gateTree2 = renderWith({ ...gateProps, doc }, rtGate2)
dragPortTo(gateTree2, rtGate2, 'gen-sd')
// 素材接视频节点默认先过上传节点：vid-2 → upload → gen-sd
assert.equal(doc.edges.length, 2, 'sd-2.5 支持参考视频：应该连上（素材→上传→视频）')
const gateUpload = doc.nodes.find((item) => item.type === 'upload')
assert.ok(gateUpload, '接视频节点时应自动插一个上传节点')
assert.ok(doc.edges.some((edge) => edge.from === 'vid-2' && edge.to === gateUpload.id), '素材先连上传节点')
assert.ok(doc.edges.some((edge) => edge.from === gateUpload.id && edge.to === 'gen-sd'), '上传节点再连视频节点')
assert.equal(doc.nodes.find((item) => item.id === 'gen-sd').hfsy.viaUpload, true, '视频节点要记住自己挂了上传节点')
console.log('✓ 连线按模型能力拦：minimax-h3 接不上参考视频，sd-2.5 可以（自动串一个上传节点）')

/* --- 情况十一：视频节点的「上传参考图到中转」开关 → 中间多一个上传节点 --- */
const upPic = { id: 'up-pic', type: 'file', file: '2026-11-19/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } }
const upGen = { id: 'up-gen', type: 'generator', x: 900, y: 200, width: 340, height: 512, hfsy: { kind: 'video', prompt: '让猫眨眼', model: 'sd-2.5-480', duration: 4, jobId: '', error: '', output: null, extras: [] } }
doc = { nodes: [upPic, upGen], edges: [{ id: 'e0', from: 'up-pic', to: 'up-gen' }] }
const rtUp = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtUp)
let upTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtUp)

// 视频节点上有两个开关（上传 / 多模型并行）：这里只挑「上传到中转」那个
const checkboxes = () => walk(upTree).filter((item) => item.type === 'input' && item.props?.type === 'checkbox' && !String(item.props?.className ?? '').includes('hs-parallel-input'))
assert.equal(checkboxes().length, 1, '视频节点上应只有一个「上传参考图到中转」开关')
assert.equal(checkboxes()[0].props.checked, false, '默认不勾')

checkboxes()[0].props.onChange({ target: { checked: true }, stopPropagation() {} })
const uploadNode = doc.nodes.find((item) => item.type === 'upload')
assert.ok(uploadNode, '勾上之后应插入一个上传节点')
assert.equal(doc.nodes.length, 3, '只多一个节点')
assert.equal(doc.nodes.find((item) => item.id === 'up-gen').hfsy.viaUpload, true, '视频节点要记住自己挂了上传节点')
const wired = doc.edges.map((edge) => `${edge.from}>${edge.to}`)
assert.ok(wired.includes(`up-pic>${uploadNode.id}`), `素材应先连到上传节点：${wired}`)
assert.ok(wired.includes(`${uploadNode.id}>up-gen`), `上传节点再连到视频节点：${wired}`)
assert.ok(!wired.includes('up-pic>up-gen'), '原来那条直连线要去掉')
assert.ok(uploadNode.x > upPic.x + upPic.width && uploadNode.x < upGen.x, '上传节点应摆在两者之间')

upTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtUp)
const upCard = findClass(upTree, 'hs-node-up')
assert.equal(upCard.length, 1, '画布上应渲染出上传节点')
assert.match(collectText(upCard[0]), /未上传/u, '还没生成时是「未上传」')
assert.match(collectText(upCard[0]), /生成时才上传/u, '要说清楚不生成就不传')

/* 取消勾选：上传节点摘掉，素材重新直连 */
checkboxes()[0].props.onChange({ target: { checked: false }, stopPropagation() {} })
assert.equal(doc.nodes.length, 2, '取消后应把上传节点删掉')
assert.ok(doc.nodes.every((item) => item.type !== 'upload'))
assert.equal(doc.nodes.find((item) => item.id === 'up-gen').hfsy.viaUpload, false)
assert.equal(doc.edges.map((edge) => `${edge.from}>${edge.to}`).join(','), 'up-pic>up-gen', '要恢复成素材直连视频节点')
console.log('✓ 上传开关：勾上插一个上传节点（素材→上传→视频），取消后还原')

/* --- 情况十二：跑到节点时才上传，之后走缓存 --- */
const upNode = { id: 'up-node', type: 'upload', x: 480, y: 240, width: 300, height: 170, hfsy: { kind: 'upload', urls: [], videoUrls: [], sources: { images: [], videos: [] }, status: 'idle', error: '' } }
doc = {
  nodes: [upPic, upNode, { ...upGen, hfsy: { ...upGen.hfsy, viaUpload: true } }],
  edges: [
    { id: 'e1', from: 'up-pic', to: 'up-node' },
    { id: 'e2', from: 'up-node', to: 'up-gen' },
  ],
}
const rtRun = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRun)
attachHost(rtRun)
fetchCalls.length = 0
const runTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRun)

/* 光渲染不该上传：这就是「不生成就不传」 */
assert.equal(fetchCalls.length, 0, '只是渲染画布时不该发任何请求')
assert.equal(doc.nodes.find((item) => item.id === 'up-node').hfsy.status, 'idle', '没生成时上传节点保持未上传')

const upRunBtn = walk(runTree).filter((item) => item.type === 'button' && String(item.children[0]).startsWith('生成'))[0]
assert.ok(upRunBtn, '应能找到生成按钮')
upRunBtn.props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))

const uploadCall = fetchCalls.find((item) => String(item.url).endsWith('/refs/upload'))
assert.ok(uploadCall, '生成时应先调一次 /refs/upload')
assert.equal(fetchCalls[0].url, uploadCall.url, '上传要发生在提交之前')
assert.deepEqual(JSON.parse(uploadCall.body).images, ['2026-11-19/a.png'], '传上去的是本地相对路径')

const genCall = fetchCalls.find((item) => String(item.url).endsWith('/generate'))
assert.ok(genCall, '上传完还要正常提交')
assert.deepEqual(JSON.parse(genCall.body).refs, ['https://cdn.example.com/a.png'], '提交时用的是公网链接')

const uploaded = doc.nodes.find((item) => item.id === 'up-node').hfsy
assert.equal(uploaded.status, 'done')
assert.equal(uploaded.urls.join(','), 'https://cdn.example.com/a.png')
assert.equal(uploaded.sources.images.join(','), '2026-11-19/a.png')

/* 再跑一次：源素材没变，直接吃缓存，不重复上传 */
fetchCalls.length = 0
const rtRun2 = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRun2)
attachHost(rtRun2)
const runTree2 = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRun2)
walk(runTree2).filter((item) => item.type === 'button' && String(item.children[0]).startsWith('生成'))[0].props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.filter((item) => String(item.url).endsWith('/refs/upload')).length, 0, '缓存命中就不该再传')
assert.deepEqual(JSON.parse(fetchCalls[0].body).refs, ['https://cdn.example.com/a.png'], '缓存里的链接照用')
console.log('✓ 上传只在跑的时候发生，第二次跑直接吃缓存')

/* --- 情况十三：上游图片重新生成 → 上传节点退回未上传；点「立即上传」重传并清掉下游红字 --- */
const regenSrc = {
  id: 'regen-src',
  type: 'generator',
  x: 0,
  y: 0,
  width: 340,
  height: 316,
  hfsy: { kind: 'image', prompt: '猫', model: 'gpt-image-2', jobId: '', error: '', extras: [], output: { rel: '2026-11-19/a.png', kind: 'image' } },
}
const regenVideo = {
  id: 'regen-video',
  type: 'generator',
  x: 900,
  y: 0,
  width: 340,
  height: 512,
  hfsy: { kind: 'video', prompt: '动起来', model: 'sd-2.5-480', duration: 4, viaUpload: true, jobId: '', error: '视频参考素材必须是公网 URL', output: null, extras: [] },
}
const regenUp = {
  id: 'regen-up',
  type: 'upload',
  x: 480,
  y: 24,
  width: 300,
  height: 170,
  hfsy: { kind: 'upload', urls: ['https://cdn.example.com/old.png'], videoUrls: [], sources: { images: ['2026-11-19/a.png'], videos: [] }, status: 'done', error: '' },
}
doc = {
  nodes: [regenSrc, regenUp, regenVideo],
  edges: [{ id: 'r1', from: 'regen-src', to: 'regen-up' }, { id: 'r2', from: 'regen-up', to: 'regen-video' }],
}
const rtRegen = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRegen)
let regenTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRegen)
assert.match(collectText(findClass(regenTree, 'hs-node-up')[0]), /已上传 1/u, '源素材没变时显示已上传')

// 上游重新生成了一张新图：记的链接对不上了
doc = {
  nodes: doc.nodes.map((item) => (item.id === 'regen-src'
    ? { ...item, hfsy: { ...item.hfsy, output: { rel: '2026-11-19/b.png', kind: 'image' } } }
    : item)),
  edges: doc.edges,
}
regenTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRegen)
const regenText = collectText(findClass(regenTree, 'hs-node-up')[0])
assert.match(regenText, /未上传/u, '上游换了就该退回未上传')
assert.match(regenText, /上游素材换过了/u, '要提示需要重新上传')

// 点「立即上传」：按当前上游重传，并把下游那条红字清掉
fetchCalls.length = 0
const goBtn = walk(regenTree).find((item) => String(item.props?.className ?? '') === 'hs-up-go')
assert.ok(goBtn, '上传节点上应有「立即上传」按钮')
goBtn.props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.length, 1, '只该发一次上传请求')
assert.match(fetchCalls[0].url, /\/refs\/upload$/u)
assert.deepEqual(JSON.parse(fetchCalls[0].body).images, ['2026-11-19/b.png'], '传的是重新生成后的新图')
const regenAfter = doc.nodes.find((item) => item.id === 'regen-up')
assert.equal(regenAfter.hfsy.status, 'done')
assert.equal(regenAfter.hfsy.sources.images.join(','), '2026-11-19/b.png')
assert.equal(doc.nodes.find((item) => item.id === 'regen-video').hfsy.error, '', '上传成功要把下游红字清掉')
console.log('✓ 上游重生成 → 退回未上传并提示；点「立即上传」重传并清掉下游报错')

/* --- 情况十四：工具节点（4K 增强）从二级菜单建出来 → 跑一次 → 产出能继续往下接 --- */
doc = {
  nodes: [{ id: 'tool-src', type: 'file', file: '2026-11-19/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } }],
  edges: [],
}
const rtTool = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool)
attachHost(rtTool)
const toolCanvas = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool), 'hs-canvas')[0]
toolCanvas.props.onContextMenu({ preventDefault() {}, clientX: 400, clientY: 300, target: null })
const toolMenu = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool), 'hs-ctx')[0]
// 「4K 增强」在「处理」的二级菜单里：先悬停再点
const processRow = walk(toolMenu).filter((item) => item.type === 'button' && item.children[0] === '处理')[0]
assert.ok(processRow, '菜单里应有「处理」分组')
processRow.props.onPointerEnter({})
const processSub = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool), 'hs-ctx-sub')[0]
assert.ok(processSub, '悬停「处理」应浮出二级菜单')
const toolBtn = walk(processSub).filter((item) => item.type === 'button' && item.children[0] === '4K 增强')[0]
assert.ok(toolBtn, '二级菜单里应有「4K 增强」')
toolBtn.props.onClick()

const toolNode = doc.nodes.find((item) => item.type === 'tool')
assert.ok(toolNode, '应建出一个工具节点')
assert.equal(toolNode.hfsy.tool, 'upscale4k')
assert.equal(toolNode.hfsy.mode, 'py', '默认走 Python 模式')
assert.equal(toolNode.hfsy.params.longSide, 3840, '默认长边 3840')

// 接上素材，再渲染：卡片上应有徽标、长边下拉、运行按钮
doc = { nodes: [doc.nodes[0], toolNode], edges: [{ id: 'e-tool', from: 'tool-src', to: toolNode.id }] }
const toolTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool)
const toolCard = findClass(toolTree, 'hs-node-tool')[0]
assert.ok(toolCard, '工具节点应渲染成 hs-node-tool')
const toolText = collectText(toolCard)
assert.match(toolText, /4K 增强/u, '卡片上要有工具名')
assert.match(toolText, /待运行/u, '还没跑时是待运行')
assert.equal(walk(toolCard).filter((item) => item.type === 'select').length, 1, '4K 增强只有一个长边下拉')
const toolGo = walk(toolCard).filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0]
assert.ok(toolGo, '工具节点应有运行按钮')

fetchCalls.length = 0
toolGo.props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.length, 1, '只该发一次请求')
assert.match(fetchCalls[0].url, /\/tool$/u)
const toolSent = JSON.parse(fetchCalls[0].body)
assert.equal(toolSent.tool, 'upscale4k')
assert.equal(toolSent.rel, '2026-11-19/a.png', '传的是上游素材')
assert.equal(toolSent.params.longSide, 3840)

const toolDone = doc.nodes.find((item) => item.id === toolNode.id)
assert.equal(toolDone.hfsy.status, 'done')
assert.equal(toolDone.hfsy.output.rel, '2026-11-19/4k.png')
assert.equal(toolDone.hfsy.output.kind, 'image')
/* 用时：宿主回来的 durationMs 要落到节点上，卡片上写成「完成 · 12.3s」 */
assert.equal(toolDone.hfsy.elapsedMs, 12_300, `工具节点要记下用时：${toolDone.hfsy.elapsedMs}`)
const toolDoneCard = collectText(findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool), 'hs-node-tool')[0])
assert.match(toolDoneCard, /完成/u)
assert.match(toolDoneCard, /12\.3s/u, `完成后面要写用时：${toolDoneCard}`)

/* 重新载入（没有 startedAt / 只有 elapsedMs）也要照样显示 */
doc = { nodes: [{ ...toolDone, hfsy: { ...toolDone.hfsy, startedAt: undefined } }], edges: [] }
const toolReloadCard = collectText(findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool), 'hs-node-tool')[0])
assert.match(toolReloadCard, /完成 · 12\.3s/u, `重开画布也要看到用时：${toolReloadCard}`)

/* 处理中：按 startedAt 现算已经跑了多久（8K 插帧要跑好几分钟，不能只写「处理中…」） */
doc = { nodes: [{ ...toolDone, hfsy: { ...toolDone.hfsy, status: 'running', startedAt: Date.now() - 4200, elapsedMs: 0 } }], edges: [] }
const toolRunningCard = collectText(findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool), 'hs-node-tool')[0])
assert.match(toolRunningCard, /处理中… · 4\.[2-4]s/u, `处理中要带上已经跑的时间：${toolRunningCard}`)

/* 产出的图能当素材喂给下游：4K 节点 → 视频节点，连线不该被拦 */
const afterGen = { id: 'after-gen', type: 'generator', x: 900, y: 0, width: 340, height: 512, hfsy: { kind: 'video', prompt: '动起来', model: 'sd-2.5-480', duration: 4, jobId: '', error: '', output: null, extras: [] } }
doc = { nodes: [toolDone, afterGen], edges: [] }
const rtTool2 = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool2)
const toolLinkTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtTool2)
dragPortTo(toolLinkTree, rtTool2, 'after-gen')
assert.ok(doc.edges.some((edge) => edge.from === toolDone.id), '工具节点应能连到下游视频节点')
console.log('✓ 工具节点：二级菜单建节点 → 运行 → 产出落盘并当素材喂给下游')

/* --- 情况十五：生成中状态 / 取消要二次确认 / 节点只绑最后一次的结果 --- */
const busyNode = {
  id: 'busy-gen',
  type: 'generator',
  x: 0,
  y: 0,
  width: 340,
  height: 512,
  hfsy: {
    kind: 'video',
    prompt: '让猫眨眼',
    model: 'sd-2.5-480',
    duration: 4,
    // 上一次的产出还在，新的任务刚提交、轮询还没带回来
    output: { rel: '2026-11-19/old.mp4', kind: 'video', historyId: 'job-old' },
    jobId: 'job-new',
    submitting: false,
    submittedAt: Date.now(),
    extras: [],
  },
}
doc = { nodes: [busyNode], edges: [] }
const rtBusy = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtBusy)
let busyTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtBusy)

const runBtnOf = (tree) => walk(tree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-run')[0]
const stateOf = (tree) => walk(tree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-state')[0]

// 刚提交、任务还没回到轮询结果里：不能再显示「完成」，按钮也要禁掉
assert.equal(runBtnOf(busyTree).props.disabled, true, '提交中按钮必须禁用')
assert.match(collectText(runBtnOf(busyTree)), /生成中/u, '按钮上要写生成中')
assert.doesNotMatch(collectText(stateOf(busyTree)), /完成/u, '有旧产出也不能显示完成，会让人以为没在跑')

// 任务出现在轮询结果里之后，可以取消；点了先问一次
doc = {
  nodes: [{ ...busyNode, hfsy: { ...busyNode.hfsy, submitting: false } }],
  edges: [],
}
const rtBusy2 = { cursor: 0, states: [], refs: [], effects: [] }
const runningJob = { id: 'job-new', status: 'running', phase: '视频渲染中', elapsedMs: 1200 }
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [runningJob] }, rtBusy2)
busyTree = renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [runningJob] }, rtBusy2)
assert.match(collectText(stateOf(busyTree)), /视频渲染中/u, '跑起来要显示宿主给到的阶段')

const cancelBtn = walk(busyTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-cancel')[0]
assert.ok(cancelBtn, '跑起来时应有「取消生成」')
fetchCalls.length = 0
cancelBtn.props.onClick({ stopPropagation() {} })

// 第一次点只是弹确认，不能直接取消
busyTree = renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [runningJob] }, rtBusy2)
assert.equal(fetchCalls.length, 0, '第一次点取消不该发请求')
const yesBtn = walk(busyTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-confirm-yes')[0]
const noBtn = walk(busyTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-confirm-no')[0]
assert.ok(yesBtn && noBtn, '取消要二次确认，给出「确定取消 / 继续等」两个选择')

// 点「继续等」：收起确认，任务照旧
noBtn.props.onClick({ stopPropagation() {} })
assert.equal(doc.nodes[0].hfsy.confirmCancel, false)
assert.equal(doc.nodes[0].hfsy.jobId, 'job-new', '继续等就别动任务号')

// 再来一次，这回确认取消
busyTree = renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [runningJob] }, rtBusy2)
walk(busyTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-cancel')[0].props.onClick({ stopPropagation() {} })
busyTree = renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [runningJob] }, rtBusy2)
fetchCalls.length = 0
walk(busyTree).filter((item) => String(item.props?.className ?? '') === 'hs-gen-confirm-yes')[0].props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.length, 1, '确认后要真调一次取消')
assert.match(fetchCalls[0].url, /\/jobs\/job-new$/u)
assert.equal(fetchCalls[0].method, 'POST')
assert.equal(doc.nodes[0].hfsy.jobId, '', '取消完要把任务号清掉，按钮才能再点')
assert.equal(doc.nodes[0].hfsy.canceled, true)

const afterCancel = renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [runningJob] }, rtBusy2)
assert.equal(runBtnOf(afterCancel).props.disabled, false, '取消后按钮要恢复可点')
assert.match(collectText(afterCancel), /已取消/u, '要留一行「已取消」')

/* 结果绑定：再点一次生成，节点上的产出换成新任务的结果（旧的留在历史里） */
const newEntry = {
  id: 'job-newest',
  kind: 'video',
  rel: '2026-11-19/newest.mp4',
  file: 'newest.mp4',
  prompt: '让猫眨眼',
  model: 'sd-2.5-480',
  width: 1280,
  height: 720,
  duration: 4,
  createdAt: 2000,
}
doc = {
  nodes: [{
    ...busyNode,
    hfsy: { ...busyNode.hfsy, jobId: 'job-newest', submitting: false, submittedAt: Date.now(), canceled: false },
  }],
  edges: [],
}
runBoard({ ...baseProps, doc, history: [newEntry], placeIds: [] })
const rebound = doc.nodes.find((item) => item.id === 'busy-gen')
assert.equal(rebound.hfsy.output.rel, '2026-11-19/newest.mp4', '节点要绑最后一次点击生成的结果')
assert.equal(rebound.hfsy.output.historyId, 'job-newest')
console.log('✓ 生成中：状态/按钮禁用 + 取消要二次确认 + 节点只绑最后一次的结果')

/* --- 情况十七：拖右下角抓手改节点大小（提示词框跟着变高） --- */
doc = {
  nodes: [{
    id: 'grip-gen',
    type: 'generator',
    x: 0,
    y: 0,
    width: 340,
    height: 512,
    hfsy: { kind: 'image', prompt: '猫', jobId: '', extras: [], output: { rel: '2026-11-19/a.png', kind: 'image' } },
  }],
  edges: [],
}
const rtGrip = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtGrip)
const gripTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtGrip)
const grip = walk(gripTree).find((item) => String(item.props?.className ?? '') === 'hs-grip')
assert.ok(grip, '生成器节点要有拖动改大小的抓手')

grip.props.onPointerDown({ button: 0, clientX: 100, clientY: 100, stopPropagation() {}, preventDefault() {} })
assert.ok(windowListeners.has('pointermove'), '按下抓手后应开始跟踪鼠标')
windowListeners.get('pointermove')({ clientX: 160, clientY: 260 })
assert.equal(doc.nodes[0].width, 400, '右拖 60px 宽就加 60')
assert.equal(doc.nodes[0].height, 672, '下拖 160px 高就加 160')
assert.equal(doc.nodes[0].hfsy.prompt, '猫', '改大小不该动节点上的其他参数')

// 往回拖过头：宽度有下限，高度不能压到「预览带 + 提示词」都放不下
windowListeners.get('pointermove')({ clientX: -2000, clientY: -2000 })
assert.equal(doc.nodes[0].width, 280, '宽度下限 280')
assert.equal(doc.nodes[0].height, 512, '有产出的节点高度下限是 512（预览带 + 内容）')

windowListeners.get('pointerup')({})
assert.equal(windowListeners.has('pointermove'), false, '松手后要摘掉临时监听')
console.log('✓ 拖动抓手：节点变宽变高、下限夹住，尺寸跟着画布存')

/* --- 情况十六：画布节点上刚提交的任务要驱动 /state 轮询 --- */
/*
 * 画布节点自己不发请求：没有这条轮询，任务跑完了也没人知道，
 * 节点上的旧图要等用户手动刷新才会被顶掉。
 */
const canvasKey = 'dsh-hfsy-studio:canvases:v2'
const locals = new Map()
sandbox.window.localStorage.getItem = (key) => (locals.has(key) ? locals.get(key) : null)
let polls = 0
sandbox.window.setInterval = () => { polls += 1; return 1 }
sandbox.window.clearInterval = () => {}

const canvasStore = (hfsy) => ({
  activeId: 'cv-poll',
  items: [{
    id: 'cv-poll',
    name: '画布 1',
    updatedAt: 1,
    nodes: [{
      id: 'poll-gen',
      type: 'generator',
      x: 0,
      y: 0,
      width: 340,
      height: 512,
      hfsy: { kind: 'image', prompt: '猫', extras: [], ...hfsy },
    }],
    edges: [],
  }],
})

/** 渲染一次主面板并把 effect 全跑一遍（轮询就是这时候挂上去的）。 */
function renderPanel() {
  const rt = { cursor: 0, states: [], refs: [], effects: [] }
  current = rt
  mainComponent()
  current = null
  for (const fn of rt.effects) {
    if (typeof fn !== 'function') continue
    const dispose = fn()
    if (typeof dispose === 'function') dispose()
  }
}

const oldOutput = { rel: '2026-11-19/old.png', kind: 'image', historyId: 'job-old-1' }

// 刚提交、还没认领到产出：任务表里查不到这个 jobId，也必须继续轮询
locals.set(canvasKey, JSON.stringify(canvasStore({
  jobId: 'job-watch',
  submittedAt: Date.now(),
  output: oldOutput,
})))
polls = 0
renderPanel()
assert.ok(polls >= 1, '画布节点上挂着还没出结果的任务时，必须继续轮询 /state')

// 这一版产出已经认领到节点上了：不用再刷
locals.set(canvasKey, JSON.stringify(canvasStore({
  jobId: 'job-watch',
  submittedAt: Date.now(),
  output: { rel: '2026-11-19/new.png', kind: 'image', historyId: 'job-watch-1' },
})))
polls = 0
renderPanel()
assert.equal(polls, 0, '产出已经认领的节点不该再驱动轮询')

// 老画布没有提交时间（重启后也查不到这个任务）：别拿它当轮询理由
locals.set(canvasKey, JSON.stringify(canvasStore({
  jobId: 'job-gone',
  output: oldOutput,
})))
polls = 0
renderPanel()
assert.equal(polls, 0, '没有提交时间的老任务不该一直刷')

// 提交时间已经过了回填窗口、任务表里又查不到：重启前留下的死任务，也别再刷
locals.set(canvasKey, JSON.stringify(canvasStore({
  jobId: 'job-dead',
  submittedAt: Date.now() - 10 * 60_000,
  output: oldOutput,
})))
polls = 0
renderPanel()
assert.equal(polls, 0, '过了回填窗口又查不到的任务不该一直刷')
console.log('✓ 画布节点任务驱动轮询：没出结果就刷，认领完 / 老任务就停')

/* --- 情况十八：节点还在生成中，也要按「类型」先连上，别等到出片才让接 --- */
/*
 * 用户实际遇到的：视频节点还在「视频渲染中」，拖线到下一个视频节点直接被拒，
 * 提示「先连一个图片 / 视频节点进来」。类型明明已经确定了（视频节点就是出视频），
 * 该拦的是「模型不吃参考视频」，不是「它还没跑完」。
 */
const renderingVideo = {
  id: 'vid-rendering',
  type: 'generator',
  x: 0,
  y: 0,
  width: 340,
  height: 316,
  hfsy: {
    kind: 'video', prompt: '猫耳少女挥爪', model: 'sd-2.5-480', duration: 5,
    jobId: 'job-rendering', submitting: false, submittedAt: Date.now(),
    output: null, extras: [],
  },
}
const nextShot = {
  id: 'gen-next',
  type: 'generator',
  x: 900,
  y: 0,
  width: 340,
  height: 316,
  hfsy: { kind: 'video', prompt: '接着上一镜', model: 'sd-2.5-480', duration: 5, jobId: '', error: '', output: null, extras: [] },
}
doc = { nodes: [renderingVideo, nextShot], edges: [] }
const rtRendering = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRendering)
const renderingTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRendering)
dragPortTo(renderingTree, rtRendering, 'gen-next')
assert.equal(doc.edges.length, 2, '渲染中的视频节点也要能先连上（素材 → 上传 → 视频）')
assert.equal(doc.nodes.find((item) => item.id === 'gen-next').hfsy.viaUpload, true, '接视频节点照旧自动串上传节点')

const pendingTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtRendering)
const pendingLine = findClass(pendingTree, 'hs-gen-refs').map((item) => collectText(item)).join(' | ')
assert.match(pendingLine, /上游生成中 1/u, `下游要标出「接上了但还在生成」：${pendingLine}`)
console.log('✓ 生成中的节点按类型先连上：下游标出「上游生成中」，不误报没连线')

/* --- 情况十九：视频进 4K 增强 → 出来的还是视频（类型跟着数据走） --- */
const vidSource = { id: 'vid-src', type: 'file', file: '2026-11-19/clip.mp4', x: 0, y: 0, width: 320, height: 180, hfsy: { kind: 'video' } }
const upscaleVideo = {
  id: 'tool-4k-video',
  type: 'tool',
  x: 500,
  y: 0,
  width: 320,
  height: 320,
  hfsy: { kind: 'tool', tool: 'upscale4k', mode: 'py', prompt: '', params: { longSide: 7680 }, status: 'idle', error: '', output: null },
}
doc = { nodes: [vidSource, upscaleVideo], edges: [{ id: 'e-tv', from: 'vid-src', to: 'tool-4k-video' }] }
const rtToolVideo = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtToolVideo)
let toolVideoTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtToolVideo)
const ioLine = () => collectText(findClass(toolVideoTree, 'hs-tool-io')[0])
assert.match(ioLine(), /输入 \u00b7 视频/u, `输入类型该认出是视频：${ioLine()}`)
assert.match(ioLine(), /输出 \u00b7 视频/u, `4K 增强吃视频就该出视频：${ioLine()}`)

fetchCalls.length = 0
walk(findClass(toolVideoTree, 'hs-node-tool')[0]).filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0]
  .props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.length, 1, '只该发一次请求')
assert.equal(JSON.parse(fetchCalls[0].body).rel, '2026-11-19/clip.mp4', '传给工具的就是那段视频')

const upscaled = doc.nodes.find((item) => item.id === 'tool-4k-video')
assert.equal(upscaled.hfsy.output.kind, 'video', '视频 4K 增强的产出仍是视频')
assert.match(upscaled.hfsy.output.rel, /\.mp4$/u)

toolVideoTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtToolVideo)
assert.match(ioLine(), /输出 \u00b7 视频/u)
assert.equal(findClass(toolVideoTree, 'hs-tool-out').length, 1, '产出应当作视频预览挂在卡片上')
assert.equal(walk(findClass(toolVideoTree, 'hs-tool-out')[0]).filter((item) => item.type === 'video').length, 1, '视频产出要用 <video> 预览，不能塞进 <img>')

// 产出的视频能当下游视频节点的参考素材（照旧自动串上传节点）
const afterVideo = {
  id: 'gen-after', type: 'generator', x: 900, y: 0, width: 340, height: 316,
  hfsy: { kind: 'video', prompt: '超分之后再插帧', model: 'sd-2.5-480', duration: 5, jobId: '', error: '', output: null, extras: [] },
}
doc = { nodes: [upscaled, afterVideo], edges: [] }
const rtAfter = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtAfter)
dragPortTo(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtAfter), rtAfter, 'gen-after')
assert.equal(doc.edges.length, 2, '4K 增强出来的视频能继续往下接')
console.log('✓ 4K 增强：视频进 → 视频出（卡片标输入/输出，产出用 video 预览）')

/* --- 情况二十：上游还没出结果时运行工具 → 说清原因，别发请求 --- */
doc = {
  nodes: [renderingVideo, { ...upscaleVideo, id: 'tool-pending' }],
  edges: [{ id: 'e-tp', from: 'vid-rendering', to: 'tool-pending' }],
}
const rtToolPending = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtToolPending)
const toolPendingTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtToolPending)
const pendingIo = collectText(findClass(toolPendingTree, 'hs-tool-io')[0])
assert.match(pendingIo, /上游生成中/u, `接上了但没结果时要标出来：${pendingIo}`)
fetchCalls.length = 0
walk(findClass(toolPendingTree, 'hs-node-tool')[0]).filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0]
  .props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.length, 0, '上游没结果就不该发请求')
assert.match(String(doc.nodes.find((item) => item.id === 'tool-pending').hfsy.error), /还在生成/u, '要把「等上游」说清楚，不能说「先连一个节点」')
console.log('✓ 上游还在生成时运行工具：明确提示等待，不提交')

/* --- 情况二十一：工具契约拦类型（插帧只吃视频） --- */
const interpNode = {
  id: 'tool-interp',
  type: 'tool',
  x: 900,
  y: 0,
  width: 320,
  height: 320,
  hfsy: { kind: 'tool', tool: 'interp', mode: 'py', prompt: '', params: { fps: 60 }, status: 'idle', error: '', output: null },
}
const interpToasts = []
doc = {
  nodes: [
    { id: 'pic-interp', type: 'file', file: '2026-11-19/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } },
    interpNode,
  ],
  edges: [],
}
const rtInterp = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], onToast: (message) => interpToasts.push(message) }, rtInterp)
dragPortTo(renderWith({ ...baseProps, doc, history: [], placeIds: [], onToast: (message) => interpToasts.push(message) }, rtInterp), rtInterp, 'tool-interp')
assert.equal(doc.edges.length, 0, '图片接不进「只吃视频」的插帧节点')
assert.equal(interpToasts.length, 1, '被拒时要说明原因')
assert.match(interpToasts[0], /只吃视频/u, `提示语不对：${interpToasts[0]}`)
console.log('✓ 工具契约：插帧只吃视频，图片接不上并给出原因')

/* --- 情况二十二：画布角色节点 —— 一张角色卡连给多个镜头，参考图 + 外貌描述一起带上 --- */
const cardA = {
  id: 'char-a', name: '银白猫耳少女', description: '银白短发、琥珀竖瞳、黑短外套', refs: ['2026-11-20/char-a.png'], updatedAt: 1,
}
const cardB = {
  id: 'char-b', name: '棕发犬耳少年', description: '棕发圆眼、连帽衫', refs: ['2026-11-20/char-b.png'], updatedAt: 2,
}
/** 每次都按「当前 doc」现拼 props：setDoc 改的是外层 doc 变量，早先拼好的 props 会看到旧文档。 */
const charPropsNow = (extra) => ({ ...baseProps, doc, history: [], placeIds: [], characters: [cardA, cardB], ...(extra ?? {}) })

doc = { nodes: [], edges: [] }
const rtChar = { cursor: 0, states: [], refs: [], effects: [] }
renderWith(charPropsNow(), rtChar)
attachHost(rtChar)
const charCanvas = findClass(renderWith(charPropsNow(), rtChar), 'hs-canvas')[0]
charCanvas.props.onContextMenu({ preventDefault() {}, clientX: 200, clientY: 200, target: null })
const charMenu = findClass(renderWith(charPropsNow(), rtChar), 'hs-ctx')[0]
walk(charMenu).filter((item) => item.type === 'button' && item.children[0] === '角色节点')[0].props.onClick()

const charNode = doc.nodes.find((item) => item.type === 'character')
assert.ok(charNode, '菜单里应能建出角色节点')
assert.equal(charNode.hfsy.charId, 'char-a', '默认挂第一张角色卡，省掉「先建空节点再选」')
assert.deepEqual([...charNode.hfsy.refs], ['2026-11-20/char-a.png'], '卡片上的参考图要抄到节点上当快照')

let charTree = renderWith(charPropsNow(), rtChar)
const charCard = findClass(charTree, 'hs-node-char')[0]
assert.ok(charCard, '角色节点应渲染成 hs-node-char')
const charText = collectText(charCard)
assert.match(charText, /银白猫耳少女/u, '卡片上要有角色名')
assert.match(charText, /琥珀竖瞳/u, '卡片上要能看到外貌描述')
assert.equal(walk(charCard).filter((item) => String(item.props?.className ?? '') === 'hs-char-ref').length, 1, '要有参考图缩略')

const charSelect = walk(charCard).find((item) => item.type === 'select')
assert.ok(charSelect, '角色卡要能切换')
const charOptions = walk(charSelect).filter((item) => item.type === 'option').map((item) => item.children[0])
assert.deepEqual([...charOptions], ['选择角色卡', '银白猫耳少女', '棕发犬耳少年'], `下拉项不对：${JSON.stringify(charOptions)}`)

charSelect.props.onChange({ target: { value: 'char-b' } })
assert.equal(doc.nodes.find((item) => item.id === charNode.id).hfsy.charId, 'char-b', '换卡片要写回节点')
assert.deepEqual([...doc.nodes.find((item) => item.id === charNode.id).hfsy.refs], ['2026-11-20/char-b.png'])
charTree = renderWith(charPropsNow(), rtChar)
walk(charTree).find((item) => item.type === 'select').props.onChange({ target: { value: 'char-a' } })

/* 连到视频节点：自动串上传节点，refs 里带上角色参考图 */
const charShot = {
  id: 'gen-char',
  type: 'generator',
  x: 900,
  y: 0,
  width: 340,
  height: 316,
  hfsy: { kind: 'video', prompt: '两人在长椅上对坐，樱花飘落', model: 'sd-2.5-480', duration: 5, jobId: '', error: '', output: null, extras: [] },
}
doc = { nodes: [doc.nodes[0], charShot], edges: [] }
const rtCharLink = { cursor: 0, states: [], refs: [], effects: [] }
renderWith(charPropsNow(), rtCharLink)
const charLinkTree = renderWith(charPropsNow(), rtCharLink)
dragPortTo(charLinkTree, rtCharLink, 'gen-char')
assert.equal(doc.edges.length, 2, '角色节点接视频节点：素材 → 上传 → 视频')

const charLinkAfter = renderWith(charPropsNow(), rtCharLink)
const charRefsLine = collectText(findClass(charLinkAfter, 'hs-gen-refs')[0])
assert.match(charRefsLine, /角色 银白猫耳少女/u, `下游要标出用了哪个角色：${charRefsLine}`)

fetchCalls.length = 0
walk(charLinkAfter).filter((item) => item.type === 'button' && String(item.children[0]).startsWith('生成'))[0]
  .props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
const charSent = JSON.parse(fetchCalls.find((item) => String(item.url).endsWith('/generate')).body)
assert.match(charSent.prompt, /\[角色参考\]/u, `外貌描述要写进提示词：${charSent.prompt}`)
assert.match(charSent.prompt, /银白短发、琥珀竖瞳/u)
assert.match(charSent.prompt, /两人在长椅上对坐/u, '自己的提示词要在，不能被角色块顶掉')
assert.deepEqual(charSent.refs, ['https://cdn.example.com/a.png'], '角色参考图要一起提交（走上传节点换成公网链接）')
console.log('✓ 角色节点：卡片可选 / 参考图 + 外貌描述跟着连线走，下游标出角色名')

/* 角色节点只能往下游喂；别的节点也不能往角色节点上连 */
const charToast = []
doc = {
  nodes: [doc.nodes[0], { ...interpNode, id: 'tool-after-char' }],
  edges: [],
}
const rtCharBlock = { cursor: 0, states: [], refs: [], effects: [] }
renderWith(charPropsNow({ onToast: (message) => charToast.push(message) }), rtCharBlock)
dragPortTo(renderWith(charPropsNow({ onToast: (message) => charToast.push(message) }), rtCharBlock), rtCharBlock, 'tool-after-char')
assert.equal(doc.edges.length, 0, '角色节点不能连到处理节点')
assert.match(charToast[0] ?? '', /只能连到生图 \/ 视频节点/u, `提示语不对：${charToast[0]}`)

const intoCharToasts = []
doc = {
  nodes: [
    { id: 'pic-into-char', type: 'file', file: '2026-11-20/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } },
    { id: 'char-2', type: 'character', x: 900, y: 0, width: 300, height: 240, hfsy: { kind: 'character', charId: 'char-a', name: '银白猫耳少女', description: '', refs: ['2026-11-20/char-a.png'] } },
  ],
  edges: [],
}
const rtIntoChar = { cursor: 0, states: [], refs: [], effects: [] }
renderWith(charPropsNow({ onToast: (message) => intoCharToasts.push(message) }), rtIntoChar)
dragPortTo(renderWith(charPropsNow({ onToast: (message) => intoCharToasts.push(message) }), rtIntoChar), rtIntoChar, 'char-2')
assert.equal(doc.edges.length, 0, '角色节点不接输入')
assert.match(intoCharToasts[0] ?? '', /不接上游/u, `提示语不对：${intoCharToasts[0]}`)

/* 角色卡被删了：节点退回自己的快照，画布不能变成空白 */
doc = {
  nodes: [{ id: 'char-gone', type: 'character', x: 0, y: 0, width: 300, height: 240, hfsy: { kind: 'character', charId: 'char-zzz', name: '旧角色', description: '留个底', refs: ['2026-11-20/old.png'] } }],
  edges: [],
}
const rtCharGone = { cursor: 0, states: [], refs: [], effects: [] }
renderWith(charPropsNow(), rtCharGone)
const goneCard = findClass(renderWith(charPropsNow(), rtCharGone), 'hs-node-char')[0]
const goneText = collectText(goneCard)
assert.match(goneText, /旧角色/u, '卡片删了也要显示快照里的名字')
assert.match(goneText, /留个底/u)
assert.match(goneText, /角色卡已删除/u, '要标出这张卡已经不在「角色」页了')
console.log('✓ 角色节点：只往下游喂；卡片被删时退回节点快照，不留空白')

/* --- 情况二十三：视频合成节点 —— 多入单出，顺序就是连线顺序 --- */
const clipA = { id: 'clip-a', type: 'file', file: '2026-11-23/shot-a.mp4', x: 0, y: 0, width: 320, height: 180, hfsy: { kind: 'video' } }
const clipB = { id: 'clip-b', type: 'file', file: '2026-11-23/shot-b.mp4', x: 0, y: 200, width: 320, height: 180, hfsy: { kind: 'video' } }
const clipC = { id: 'clip-c', type: 'file', file: '2026-11-23/shot-c.mp4', x: 0, y: 400, width: 320, height: 180, hfsy: { kind: 'video' } }
const composeNode = {
  id: 'tool-compose',
  type: 'tool',
  x: 900,
  y: 0,
  width: 340,
  height: 430,
  hfsy: {
    kind: 'tool', tool: 'compose', mode: 'py', prompt: '',
    params: { transition: 'fade', cross: 0.5, resolution: 'first' },
    status: 'idle', error: '', output: null,
  },
}
/** 合成卡上的输入行名（按显示顺序）。 */
const composeRows = (tree) => walk(findClass(tree, 'hs-compose-row')[0] ?? {})
const rowNames = (tree) => findClass(tree, 'hs-compose-name').map((node) => collectText(node))

doc = {
  nodes: [clipA, clipB, composeNode],
  edges: [
    { id: 'ca', from: 'clip-a', to: 'tool-compose' },
    { id: 'cb', from: 'clip-b', to: 'tool-compose' },
  ],
}
const rtCompose = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtCompose)
let composeTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtCompose)
const composeCard = findClass(composeTree, 'hs-node-tool')[0]
assert.ok(composeCard, '合成节点应渲染成工具卡片')
const composeText = collectText(composeCard)
assert.match(composeText, /视频合成/u, '卡片上要有工具名')
assert.match(composeText, /输入 2/u, `要显示接了几条：${composeText}`)
assert.deepEqual([...rowNames(composeTree)], ['shot-a.mp4', 'shot-b.mp4'], '输入按连线顺序列出来')
assert.ok(walk(composeCard).some((item) => item.type === 'select'), '衔接方式要能选')

/* 顺序调整：第 1 行按下移 → 变成 b, a */
const firstRowButtons = walk(findClass(composeTree, 'hs-compose-row')[0]).filter((item) => item.type === 'button')
firstRowButtons[1].props.onClick({ stopPropagation() {} })
composeTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtCompose)
assert.deepEqual([...rowNames(composeTree)], ['shot-b.mp4', 'shot-a.mp4'], '下移要真的改连线顺序')
// 再移回来（第 2 行按上移）：后面的断言按 a, b 走
walk(findClass(composeTree, 'hs-compose-row')[1]).filter((item) => item.type === 'button')[0].props.onClick({ stopPropagation() {} })
composeTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtCompose)
assert.deepEqual([...rowNames(composeTree)], ['shot-a.mp4', 'shot-b.mp4'], '上移要能移回去')

/* 运行：把 rels 按顺序交给 /merge，转场参数一起带上 */
fetchCalls.length = 0
walk(composeTree).filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0].props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
const mergeCall = fetchCalls.find((item) => String(item.url).endsWith('/merge'))
assert.ok(mergeCall, '合成要调 /merge')
const mergeBody = JSON.parse(mergeCall.body)
assert.deepEqual(mergeBody.rels, ['2026-11-23/shot-a.mp4', '2026-11-23/shot-b.mp4'], '拼的是连线顺序')
assert.equal(mergeBody.transition, 'fade', '默认带淡入淡出')
assert.equal(mergeBody.cross, 0.5)
assert.equal(mergeBody.resolution, 'first')

const composed = doc.nodes.find((item) => item.id === 'tool-compose')
assert.equal(composed.hfsy.status, 'done')
assert.equal(composed.hfsy.output.kind, 'video', '合成产出是视频')
assert.equal(composed.hfsy.output.rel, '2026-11-23/merged.mp4')
assert.ok(Math.abs(composed.hfsy.output.duration - 1.5) < 0.2, '总时长要跟着回来')

/* 合成出来的视频能继续往下接（例如再插帧 / 再合成） */
const afterCompose = {
  id: 'gen-after-compose', type: 'generator', x: 1500, y: 0, width: 340, height: 316,
  hfsy: { kind: 'video', prompt: '接着拼', model: 'sd-2.5-480', duration: 5, jobId: '', error: '', output: null, extras: [] },
}
doc = { nodes: [composed, afterCompose], edges: [] }
const rtAfterCompose = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtAfterCompose)
dragPortTo(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtAfterCompose), rtAfterCompose, 'gen-after-compose')
assert.ok(doc.edges.some((edge) => edge.from === 'tool-compose'), '合成产出能继续往下接')
console.log('✓ 视频合成节点：多入按顺序拼接（↑↓ 调序）+ 转场参数，产出能继续往下接')

/* 只有一条视频 → 不给跑，说清楚原因 */
doc = { nodes: [clipA, { ...composeNode, id: 'tool-compose-one' }], edges: [{ id: 'c1', from: 'clip-a', to: 'tool-compose-one' }] }
const rtComposeOne = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeOne)
fetchCalls.length = 0
walk(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeOne))
  .filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0].props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.filter((item) => String(item.url).endsWith('/merge')).length, 0, '一条视频不该发合成请求')
assert.match(String(doc.nodes.find((item) => item.id === 'tool-compose-one').hfsy.error), /至少要有两条/u)

/* 上游还在渲染 → 也要拦住并说明 */
const renderingClip = {
  id: 'clip-rendering', type: 'generator', x: 0, y: 600, width: 340, height: 316,
  hfsy: { kind: 'video', prompt: '第三镜', model: 'sd-2.5-480', duration: 5, jobId: 'job-3', output: null, extras: [] },
}
doc = {
  nodes: [clipA, renderingClip, { ...composeNode, id: 'tool-compose-wait' }],
  edges: [
    { id: 'w1', from: 'clip-a', to: 'tool-compose-wait' },
    { id: 'w2', from: 'clip-rendering', to: 'tool-compose-wait' },
  ],
}
const rtComposeWait = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeWait)
fetchCalls.length = 0
walk(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeWait))
  .filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0].props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(fetchCalls.filter((item) => String(item.url).endsWith('/merge')).length, 0, '有素材在渲染就不该提交')
assert.match(String(doc.nodes.find((item) => item.id === 'tool-compose-wait').hfsy.error), /还在生成/u)

/* 摘掉一个输入：列表少一行，边也真的删了 */
doc = {
  nodes: [clipA, clipB, clipC, { ...composeNode, id: 'tool-compose-cut' }],
  edges: [
    { id: 'x1', from: 'clip-a', to: 'tool-compose-cut' },
    { id: 'x2', from: 'clip-b', to: 'tool-compose-cut' },
    { id: 'x3', from: 'clip-c', to: 'tool-compose-cut' },
  ],
}
const rtComposeCut = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeCut)
let cutTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeCut)
assert.equal(rowNames(cutTree).length, 3)
// 第 2 行的 × 是不参与合成
walk(findClass(cutTree, 'hs-compose-row')[1]).filter((item) => item.type === 'button')[2].props.onClick({ stopPropagation() {} })
cutTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtComposeCut)
assert.deepEqual([...rowNames(cutTree)], ['shot-a.mp4', 'shot-c.mp4'], '摘掉中间那条，剩下顺序不变')
assert.equal(doc.edges.filter((edge) => edge.to === 'tool-compose-cut').length, 2)

/* 图片接不进合成节点 */
doc = {
  nodes: [
    { id: 'pic-compose', type: 'file', file: '2026-11-23/a.png', x: 0, y: 0, width: 320, height: 320, hfsy: { kind: 'image' } },
    { ...composeNode, id: 'tool-compose-pic' },
  ],
  edges: [],
}
const composeToasts = []
const rtComposePic = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], onToast: (message) => composeToasts.push(message) }, rtComposePic)
dragPortTo(renderWith({ ...baseProps, doc, history: [], placeIds: [], onToast: (message) => composeToasts.push(message) }, rtComposePic), rtComposePic, 'tool-compose-pic')
assert.equal(doc.edges.length, 0, '图片不能当合成输入')
assert.match(composeToasts[0] ?? '', /只吃视频/u, `提示语不对：${composeToasts[0]}`)
console.log('✓ 视频合成：一条不给跑 / 上游在渲染要等 / 可摘掉某条 / 图片接不进')

/* --- 情况二十四：多模型并行（一个节点把同一句提示词发给几个模型） --- */
const parPricing = {
  ok: true,
  currency: '$',
  models: {
    'gpt-image-2': { price: 0.02, perSecond: false },
    'gpt-image-2.5': { price: 0.03, perSecond: false },
    'gpt-image-2.5-flare': { price: 0.05, perSecond: false },
  },
}
const parPool = ['gpt-image-2', 'gpt-image-2.5', 'gpt-image-2.5-flare']
const parProps = {
  ...baseProps,
  pricing: parPricing,
  models: { image: parPool, video: ['sd-2.5-480'] },
  queues: { image: parPool, video: ['sd-2.5-480'] },
  history: [],
  placeIds: [],
}
const parNode = {
  id: 'gen-par',
  type: 'generator',
  x: 200,
  y: 100,
  width: 340,
  height: 512,
  hfsy: { kind: 'image', prompt: '一只橘猫', model: 'gpt-image-2', count: 1, jobId: '', error: '', output: null, extras: [] },
}
doc = { nodes: [parNode], edges: [] }
const rtPar = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...parProps, doc }, rtPar)
let parTree = renderWith({ ...parProps, doc }, rtPar)

const parMeta = () => doc.nodes.find((item) => item.id === 'gen-par').hfsy
const parConfig = () => parMeta().parallel ?? {}
const parToggleOf = (tree) => walk(tree).filter((item) => item.type === 'input' && String(item.props?.className ?? '').includes('hs-parallel-input'))[0]

/* 默认关着：只有一个模型下拉，没有清单 */
assert.equal(findClass(parTree, 'hs-parallel').length, 0, '默认不该出现模型清单')
assert.ok(parToggleOf(parTree), '生成节点上要有「多模型并行」开关')
assert.equal(parToggleOf(parTree).props.checked, false, '默认不并行')

/* 打开：直接给两行，一行的话看不出「并行」 */
parToggleOf(parTree).props.onChange({ target: { checked: true }, stopPropagation() {} })
parTree = renderWith({ ...parProps, doc }, rtPar)
assert.equal(parConfig().on, true)
assert.deepEqual([...parConfig().models], ['gpt-image-2', 'gpt-image-2.5'], '打开就默认两行（当前模型 + 队列里另一个）')
assert.equal(findClass(parTree, 'hs-parallel').length, 1, '应出现模型清单')
assert.equal(findClass(parTree, 'hs-parallel-minus').length, 2, '每行一个减号')
assert.equal(findClass(parTree, 'hs-parallel-add').length, 1, '底部一个加号')

/* 加号加一行、减号删一行 */
findClass(parTree, 'hs-parallel-add')[0].props.onClick({ stopPropagation() {} })
parTree = renderWith({ ...parProps, doc }, rtPar)
assert.equal(parConfig().models.length, 3, `加号要能加一个：${JSON.stringify(parConfig().models)}`)
assert.equal(findClass(parTree, 'hs-parallel-add')[0].props.disabled, true, '池子里的模型用完了，加号禁用')
findClass(parTree, 'hs-parallel-minus')[1].props.onClick({ stopPropagation() {} })
parTree = renderWith({ ...parProps, doc }, rtPar)
assert.deepEqual([...parConfig().models], ['gpt-image-2', 'gpt-image-2.5-flare'], '减号删的是那一行')
assert.equal(findClass(parTree, 'hs-parallel-add')[0].props.disabled, false, '删掉之后又能加了')

/* 预计花费要把清单里每个模型都算上 */
assert.match(String(findClass(parTree, 'hs-gen-run')[0].children[0]), /预计 \$0\.07/u, '预计 = 两个模型的单价之和')

/* 点一次生成：每个模型各提交一份，提示词完全相同 */
fetchCalls.length = 0
findClass(parTree, 'hs-gen-run')[0].props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
const parCalls = fetchCalls.filter((item) => String(item.url).endsWith('/generate'))
assert.equal(parCalls.length, 2, `并行时每个模型各提交一次，实际 ${parCalls.length}`)
const parBodies = parCalls.map((item) => JSON.parse(item.body))
assert.deepEqual([...parBodies.map((item) => item.model)].sort(), ['gpt-image-2', 'gpt-image-2.5-flare'], '两个不同的模型')
assert.equal(parBodies[0].prompt, parBodies[1].prompt, '用的是同一句提示词')
assert.equal(parBodies[0].count, parBodies[1].count, '其它参数也一致')
assert.equal(parMeta().jobIds.length, 2, '两个任务号都要记下来')
assert.equal(parMeta().jobId, parMeta().jobIds[0], 'jobId 仍指向第一个，老逻辑不用改')

/* 两个任务的产出各归各位：第一个挂节点，第二个摆到右边 */
const [jobA, jobB] = parMeta().jobIds
const parHistory = [
  { id: `${jobA}-1`, kind: 'image', rel: '2026-11-24/par-a.png', file: 'par-a.png', prompt: '一只橘猫', model: 'gpt-image-2', width: 1024, height: 1024, createdAt: 1 },
  { id: `${jobB}-1`, kind: 'image', rel: '2026-11-24/par-b.png', file: 'par-b.png', prompt: '一只橘猫', model: 'gpt-image-2.5-flare', width: 1024, height: 1024, createdAt: 2 },
]
parTree = runBoard({ ...parProps, doc, history: parHistory })
assert.equal(parMeta().output.rel, '2026-11-24/par-a.png', '第一个产出挂到节点上')
assert.equal(parMeta().extras.length, 1, '第二个模型的产出记成追加的')
const parSpilled = doc.nodes.filter((item) => item.type === 'file' && item.hfsy?.sourceNodeId === 'gen-par')
assert.equal(parSpilled.length, 1, '多出来的产出要摆到右边成一个成品节点')
assert.equal(parSpilled[0].file, '2026-11-24/par-b.png')
assert.equal(parMeta().lastRuns.length, 2, '两个模型各记一笔「本次花费」')
assert.deepEqual([...parMeta().spent.map((item) => item.model)].sort(), ['gpt-image-2', 'gpt-image-2.5-flare'], '累计按模型分桶')

/* 进度按整批算：一个在跑、一个排队 */
parTree = renderWith({
  ...parProps,
  doc,
  history: parHistory,
  jobs: [
    { id: jobA, status: 'running', phase: '请求中转', elapsedMs: 1200 },
    { id: jobB, status: 'queued', phase: '排队中' },
  ],
}, rtPar)
const parStatus = String(findClass(parTree, 'hs-gen-state')[0]?.children?.[0] ?? '')
assert.match(parStatus, /0\/2/u, `整批进度要写在状态条上：${parStatus}`)
assert.match(parStatus, /排队 1/u, `队列里的也要说清楚：${parStatus}`)

/* 两个都跑完 */
parTree = renderWith({
  ...parProps,
  doc,
  history: parHistory,
  jobs: [
    { id: jobA, status: 'succeeded', phase: '完成', elapsedMs: 1200 },
    { id: jobB, status: 'succeeded', phase: '完成', elapsedMs: 1500 },
  ],
}, rtPar)
assert.equal(String(findClass(parTree, 'hs-gen-state')[0]?.children?.[0] ?? ''), '完成 2/2', '整批跑完')
assert.equal(findClass(parTree, 'hs-gen-bar')[0].props['data-state'], 'done')

/* 关掉并行：回到单个模型下拉，清单消失，但配置留着 */
parToggleOf(parTree).props.onChange({ target: { checked: false }, stopPropagation() {} })
parTree = renderWith({ ...parProps, doc, history: parHistory }, rtPar)
assert.equal(parConfig().on, false)
assert.equal(findClass(parTree, 'hs-parallel').length, 0, '关掉之后清单不再显示')
assert.equal(parToggleOf(parTree).props.checked, false)
console.log('✓ 多模型并行：开关 + 加减号改模型清单，一次点击每个模型各提交一份（同提示词），产出各占一个位置')

/* --- 情况二十五：一键运行（按叶子 → 根的顺序，上游出结果才跑下游） --- */
const runToasts = []
const runProps = { ...baseProps, jobs: [], onToast: (message) => runToasts.push(message) }
const runLeaf = { id: 'run-leaf', type: 'file', file: '2026-11-19/run-a.png', x: 0, y: 200, width: 320, height: 320, hfsy: { kind: 'image' } }
const runGenNode = {
  id: 'run-gen',
  type: 'generator',
  x: 400,
  y: 200,
  width: 340,
  height: 512,
  hfsy: { kind: 'image', prompt: '一只橘猫', model: 'gpt-image-2', count: 1, jobId: '', error: '', output: null, extras: [] },
}
const runToolNode = {
  // 故意摆在最左边：顺序只能由上下游决定，不能按坐标猜
  id: 'run-tool',
  type: 'tool',
  x: 0,
  y: 0,
  width: 320,
  height: 320,
  hfsy: { kind: 'tool', tool: 'upscale4k', mode: 'py', prompt: '', params: { longSide: 7680 }, status: 'idle', error: '', output: null },
}
const countCalls = (suffix) => fetchCalls.filter((item) => String(item.url).endsWith(suffix)).length
const buttonIn = (tree) => walk(tree).filter((item) => item.type === 'button' && String(item.props?.className ?? '').includes('hs-canvas-run'))[0]
/** 推进器每轮 effect 只前进一步：给它几步，直到按钮回到「运行」 */
const settleRun = async (rt, props) => {
  let tree = null
  for (let i = 0; i < 8; i += 1) {
    tree = stepBoard(props, rt)
    await new Promise((resolve) => setTimeout(resolve, 10))
    if (buttonIn(tree).props['data-running'] === 'false') return tree
  }
  return tree
}

doc = {
  nodes: [runLeaf, runGenNode, runToolNode],
  edges: [
    { id: 'run-e1', from: 'run-leaf', to: 'run-gen' },
    { id: 'run-e2', from: 'run-gen', to: 'run-tool' },
  ],
}
const rtRunAll = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...runProps, doc }, rtRunAll)
let runAllTree = renderWith({ ...runProps, doc }, rtRunAll)
assert.ok(buttonIn(runAllTree), '工具条上要有「运行」按钮')
assert.equal(collectText(buttonIn(runAllTree)), '运行', '默认显示「运行」')
assert.equal(buttonIn(runAllTree).props['data-running'], 'false')

/* 第一次点：只有最上游的生图节点能跑，下游工具必须等 */
fetchCalls.length = 0
buttonIn(runAllTree).props.onClick({ stopPropagation() {} })
runAllTree = stepBoard({ ...runProps, doc }, rtRunAll)
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(countCalls('/generate'), 1, '先跑最靠上游的生图节点')
assert.equal(countCalls('/tool'), 0, '上游还没出结果，下游不许抢跑')
const runJob = String(doc.nodes.find((item) => item.id === 'run-gen').hfsy.jobId ?? '')
assert.ok(runJob !== '', '生图节点应该已经提交')
assert.match(collectText(buttonIn(runAllTree)), /运行中 0\/2/u, `进度直接写在按钮上：${collectText(buttonIn(runAllTree))}`)

/* 上游出结果（任务成功 + 历史里出现文件）：下一轮才轮到下游 */
const runHistory = [{ id: `${runJob}-1`, kind: 'image', rel: '2026-11-19/run-out.png', file: 'run-out.png', prompt: '一只橘猫', model: 'gpt-image-2', width: 1024, height: 1024, createdAt: 1 }]
const runJobs = [{ id: runJob, status: 'succeeded', phase: '完成', elapsedMs: 1200 }]
// 每次都重新取一遍 doc：认领产出会换掉 doc 对象，闭包里留着旧的就永远看不到新产出
const runDone = () => ({ ...runProps, doc, jobs: runJobs, history: runHistory })
runAllTree = stepBoard(runDone(), rtRunAll)
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(countCalls('/tool'), 0, '产出刚认领回来这一轮还不该抢跑下游')
runAllTree = stepBoard(runDone(), rtRunAll)
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(countCalls('/tool'), 1, '上游出结果后下游才跑')
assert.equal(JSON.parse(fetchCalls.find((item) => String(item.url).endsWith('/tool')).body).rel, '2026-11-19/run-out.png', '下游吃的是上游刚出的那张图')

/* 全跑完：按钮回「运行」 */
runAllTree = await settleRun(rtRunAll, runDone())
assert.equal(doc.nodes.find((item) => item.id === 'run-tool').hfsy.status, 'done')
assert.equal(buttonIn(runAllTree).props['data-running'], 'false', '跑完按钮回到「运行」')
assert.equal(collectText(buttonIn(runAllTree)), '运行')
assert.ok(runToasts.some((message) => message.includes('整条链跑完了')), `要有完成提示：${JSON.stringify(runToasts)}`)

/* 都跑完了再点：不重烧钱 */
fetchCalls.length = 0
buttonIn(runAllTree).props.onClick({ stopPropagation() {} })
assert.equal(fetchCalls.length, 0, '已有结果的节点不重跑')
assert.ok(runToasts.includes('所有节点都已有结果，没有要跑的'), `要说清楚为什么没跑：${JSON.stringify(runToasts)}`)

/* 有节点失败：停下，下游不硬跑 */
doc = {
  nodes: [
    { ...runGenNode, id: 'fail-gen' },
    { ...runToolNode, id: 'fail-tool' },
  ],
  edges: [{ id: 'fail-e1', from: 'fail-gen', to: 'fail-tool' }],
}
const rtRunFail = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...runProps, doc }, rtRunFail)
let failTree = renderWith({ ...runProps, doc }, rtRunFail)
fetchCalls.length = 0
buttonIn(failTree).props.onClick({ stopPropagation() {} })
failTree = stepBoard({ ...runProps, doc }, rtRunFail)
await new Promise((resolve) => setTimeout(resolve, 10))
const failJob = String(doc.nodes.find((item) => item.id === 'fail-gen').hfsy.jobId ?? '')
failTree = await settleRun(rtRunFail, {
  ...runProps,
  doc,
  jobs: [{ id: failJob, status: 'failed', phase: '失败', error: '中转 500' }],
  history: [],
})
assert.equal(countCalls('/tool'), 0, '上游失败，下游不能硬跑')
assert.equal(buttonIn(failTree).props['data-running'], 'false', '失败后就停下')
assert.ok(runToasts.some((message) => message.includes('已停下')), `要说清楚是失败了：${JSON.stringify(runToasts)}`)

console.log('✓ 一键运行：按叶子 → 根推进（上游出结果才跑下游、已有结果跳过、失败即停）')

/* --- 情况二十六：滚轮在节点内部的滚动区里要滚内容，不要缩放画布 --- */
doc = { nodes: [], edges: [] }
const rtWheel = { cursor: 0, states: [], refs: [], effects: [] }
// 先渲染一次把 refs 建出来，把假宿主塞进 hostRef，再 re-mount 让 effect 看到它
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtWheel)
attachHost(rtWheel)
mountBoard({ ...baseProps, doc, history: [], placeIds: [] }, rtWheel)
const onWheel = hostListeners.get('wheel')
assert.ok(onWheel, '画布应监听滚轮')

/** 假元素链：节点卡片（overflow:hidden）→ 内部滚动区 → 画布宿主 */
const wheelNode = { scrollTop: 0, scrollHeight: 400, clientHeight: 400, scrollLeft: 0, scrollWidth: 300, clientWidth: 300, __style: { overflowX: 'hidden', overflowY: 'hidden' }, parentElement: fakeHost }
const wheelInner = (extra) => ({
  scrollTop: 0,
  scrollHeight: 600,
  clientHeight: 200,
  scrollLeft: 0,
  scrollWidth: 200,
  clientWidth: 200,
  __style: { overflowX: 'hidden', overflowY: 'auto' },
  parentElement: wheelNode,
  ...extra,
})
const zoomOf = () => rtWheel.states[0].z
const dispatchWheel = (target, deltaY) => {
  let prevented = 0
  onWheel({ target, deltaX: 0, deltaY, clientX: 100, clientY: 100, preventDefault: () => { prevented += 1 } })
  return prevented
}

// 1) 节点里的滚动区还没到底：滚这里，画布不缩放、也不拦默认行为（浏览器自己去滚）
const zoomBefore = zoomOf()
assert.equal(dispatchWheel(wheelInner(), 120), 0, '节点内部该自己滚，不能拦默认行为')
assert.equal(zoomOf(), zoomBefore, '在节点里滚不该缩放画布')

// 2) 已经滚到底了：交给画布缩放，别把人卡在节点里
assert.equal(dispatchWheel(wheelInner({ scrollTop: 400 }), 120), 1, '滚到底了才交回画布缩放')
assert.ok(zoomOf() < zoomBefore, '到底后滚轮要真的缩放')

// 3) 节点卡片空白处（overflow:hidden）照样缩放
const zoomMid = zoomOf()
assert.equal(dispatchWheel(wheelNode, -120), 1, '节点空白处还是缩放')
assert.ok(zoomOf() > zoomMid, '往上滚要放大')

// 4) 滚动区在顶部再往上滚：交回画布
assert.equal(dispatchWheel(wheelInner({ scrollTop: 0 }), -120), 1, '顶部再往上滚要交回画布')

// 5) 内容没超出（没法滚）的输入框：交回画布，不能白吃掉手势
const zoomTight = zoomOf()
assert.equal(dispatchWheel(wheelInner({ scrollHeight: 200, clientHeight: 200 }), 120), 1, '没内容可滚就别拦')
assert.ok(zoomOf() < zoomTight, '没内容可滚时滚轮要缩放')
console.log('✓ 滚轮：节点内部滚动区自己滚（到底/到顶才回到画布缩放），节点空白处仍是缩放')

/* --- 情况二十七：刷新后遗留的「处理中」要自动判成中断（不然永远转下去） --- */
doc = {
  nodes: [
    { id: 'live-video', type: 'file', file: '2026-11-24/clip.mp4', x: 0, y: 0, width: 320, height: 180, hfsy: { kind: 'video', rel: '2026-11-24/clip.mp4' } },
    {
      id: 'zombie-tool',
      type: 'tool',
      x: 400,
      y: 0,
      width: 320,
      height: 320,
      // 两小时前点的运行，页面早刷新过了：请求没了，状态还挂在「处理中」
      hfsy: { kind: 'tool', tool: 'interp', mode: 'py', prompt: '', params: { fps: 120 }, status: 'running', startedAt: Date.now() - 7_200_000, elapsedMs: 0, error: '', output: null },
    },
  ],
  edges: [{ id: 'e-zombie', from: 'live-video', to: 'zombie-tool' }],
}
const rtZombie = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtZombie)
stepBoard({ ...baseProps, doc, history: [], placeIds: [] }, rtZombie)
assert.equal(doc.nodes[1].hfsy.status, 'failed', `没在跑的「处理中」要被清掉：${doc.nodes[1].hfsy.status}`)
assert.match(String(doc.nodes[1].hfsy.error), /中断/u, `要说清是被中断了：${doc.nodes[1].hfsy.error}`)
const zombieCard = collectText(findClass(stepBoard({ ...baseProps, doc }, rtZombie), 'hs-node-tool')[0])
assert.match(zombieCard, /失败/u, `卡片要变成失败：${zombieCard}`)
assert.doesNotMatch(zombieCard, /处理中/u, '不能还显示处理中')

/* 真在跑的不许被误杀：登记过在飞请求的节点保持运行中 */
doc = {
  nodes: [
    { id: 'live-src', type: 'file', file: '2026-11-24/clip.mp4', x: 0, y: 0, width: 320, height: 180, hfsy: { kind: 'video', rel: '2026-11-24/clip.mp4' } },
    {
      id: 'busy-tool',
      type: 'tool',
      x: 400,
      y: 0,
      width: 320,
      height: 320,
      hfsy: { kind: 'tool', tool: 'interp', mode: 'py', prompt: '', params: { fps: 120 }, status: 'idle', error: '', output: null },
    },
  ],
  edges: [{ id: 'e-live', from: 'live-src', to: 'busy-tool' }],
}
const rtLiveTool = { cursor: 0, states: [], refs: [], effects: [] }
let liveToolTree = renderWith({ ...baseProps, doc, history: [entry], placeIds: [] }, rtLiveTool)
const liveToolGo = walk(findClass(liveToolTree, 'hs-node-tool')[0]).filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0]
liveToolGo.props.onClick({ stopPropagation() {} })
liveToolTree = stepBoard({ ...baseProps, doc, history: [entry], placeIds: [] }, rtLiveTool)
await new Promise((resolve) => setTimeout(resolve, 10))
assert.equal(doc.nodes[1].hfsy.status, 'done', `请求回来照常完成：${doc.nodes[1].hfsy.status}`)
console.log('✓ 僵尸任务：刷新遗留的「处理中」自动判中断，真在跑的不会被误杀')

/* --- 情况二十八：工具节点跑在宿主后台，切走再回来照样认领（不靠那条 HTTP 请求） --- */
toolBackground = true
const toolSource = { id: 'bg-src', type: 'file', file: '2026-11-24/clip.mp4', x: 0, y: 0, width: 320, height: 180, hfsy: { kind: 'video', rel: '2026-11-24/clip.mp4' } }
const bgToolNode = () => ({
  id: 'bg-tool',
  type: 'tool',
  x: 400,
  y: 0,
  width: 320,
  height: 320,
  hfsy: { kind: 'tool', tool: 'interp', mode: 'py', prompt: '', params: { fps: 120 }, status: 'idle', error: '', output: null },
})
doc = { nodes: [toolSource, bgToolNode()], edges: [{ id: 'e-bg', from: 'bg-src', to: 'bg-tool' }] }
const rtBg = { cursor: 0, states: [], refs: [], effects: [] }
let bgTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtBg)
const bgGo = walk(findClass(bgTree, 'hs-node-tool')[0]).filter((item) => String(item.props?.className ?? '') === 'hs-tool-go')[0]
fetchCalls.length = 0
bgGo.props.onClick({ stopPropagation() {} })
await new Promise((resolve) => setTimeout(resolve, 10))
const bgSent = JSON.parse(fetchCalls[0].body)
assert.equal(bgSent.background, true, '工具节点要按后台模式提交')
const bgRunning = doc.nodes[1].hfsy
assert.equal(bgRunning.status, 'running', '提交后是处理中')
assert.equal(bgRunning.toolJobId, 'job-tool-1', '要记下任务号，后面靠它认领')
assert.equal(bgRunning.submitting, false, '拿到任务号就不再算「提交中」')
assert.match(String(bgRunning.toolRunId), /^run-/u, '发请求之前就要记下运行号（响应丢了靠它反查）')
assert.equal(bgSent.runId, bgRunning.toolRunId, '运行号要一起发给宿主')

// 任务还在跑：保持处理中，不能判成僵尸
bgTree = stepBoard({ ...baseProps, doc, history: [], placeIds: [], jobs: [{ id: 'job-tool-1', status: 'running', tool: 'interp', startedAt: Date.now() - 30_000, elapsedMs: 30_000 }] }, rtBg)
assert.equal(doc.nodes[1].hfsy.status, 'running', '宿主还在跑就别动它')
assert.match(collectText(findClass(bgTree, 'hs-node-tool')[0]), /处理中/u)

// 切走再回来：换一个干净的运行时（等于重新挂载），只靠 doc 里的任务号 + /state 认领
const historyWithJob = [{ id: 'tool-x', jobId: 'job-tool-1', kind: 'video', rel: '2026-11-24/slow.mp4', durationMs: 183_000, model: 'tool:interp' }]
const rtBgBack = { cursor: 0, states: [], refs: [], effects: [] }
fetchCalls.length = 0
renderWith({ ...baseProps, doc, history: historyWithJob, placeIds: [] }, rtBgBack)
const bgBackTree = stepBoard({
  ...baseProps,
  doc,
  history: historyWithJob,
  placeIds: [],
  jobs: [{ id: 'job-tool-1', status: 'succeeded', tool: 'interp', elapsedMs: 183_000, results: [{ id: 'tool-x', jobId: 'job-tool-1', kind: 'video', rel: '2026-11-24/slow.mp4', durationMs: 183_000 }] }],
}, rtBgBack)
const bgClaimed = doc.nodes[1].hfsy
assert.equal(bgClaimed.status, 'done', `回来之后要认领到结果：${bgClaimed.status}`)
assert.equal(bgClaimed.toolJobId, '', '认领完就清掉任务号')
assert.equal(bgClaimed.output?.rel, '2026-11-24/slow.mp4')
assert.equal(bgClaimed.elapsedMs, 183_000, '用时按宿主记的')
assert.equal(fetchCalls.length, 0, '认领不该再发请求')
// stepBoard 是先渲染再跑 effect，所以再渲染一次才看得到认领后的卡片
const bgClaimedTree = renderWith({ ...baseProps, doc, history: historyWithJob, placeIds: [] }, rtBgBack)
assert.match(collectText(findClass(bgClaimedTree, 'hs-node-tool')[0]), /完成 · 3 分 3 秒/u, '三分钟要写成「3 分 3 秒」')

// 任务表被清空（只剩历史）：按 entry.jobId 回捞
doc = { nodes: [toolSource, { ...bgToolNode(), hfsy: { ...bgToolNode().hfsy, status: 'running', toolJobId: 'job-tool-1', startedAt: Date.now() - 200_000 } }], edges: [{ id: 'e-bg', from: 'bg-src', to: 'bg-tool' }] }
const rtBgPruned = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: historyWithJob, placeIds: [] }, rtBgPruned)
stepBoard({ ...baseProps, doc, history: historyWithJob, placeIds: [], jobs: [] }, rtBgPruned)
assert.equal(doc.nodes[1].hfsy.status, 'done', '任务表清掉了也要从历史里捞出结果')
assert.equal(doc.nodes[1].hfsy.output?.rel, '2026-11-24/slow.mp4')

// /state 还没拉到（刚刷新那一帧）：不许判「任务丢了」
doc = { nodes: [toolSource, { ...bgToolNode(), hfsy: { ...bgToolNode().hfsy, status: 'running', toolJobId: 'job-pending', startedAt: Date.now() - 600_000 } }], edges: [{ id: 'e-bg', from: 'bg-src', to: 'bg-tool' }] }
const rtBgLoading = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: false }, rtBgLoading)
stepBoard({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: false }, rtBgLoading)
assert.equal(doc.nodes[1].hfsy.status, 'running', 'state 没拉到之前不能判死（否则刷新那一帧就把正在跑的任务判中断）')
assert.equal(doc.nodes[1].hfsy.jobMissingAt, undefined, '这时候连「找不到」都不该记')

// 拉到了但这一次快照里没有：只记时间点，不判死
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtBgLoading)
stepBoard({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtBgLoading)
assert.equal(doc.nodes[1].hfsy.status, 'running', '单次 /state 没带上不许判死')
assert.ok(Number(doc.nodes[1].hfsy.jobMissingAt) > 0, '要记下从什么时候开始找不到')

// 持续找不到超过一分钟：才判中断
doc = {
  nodes: [toolSource, { ...bgToolNode(), hfsy: { ...bgToolNode().hfsy, status: 'running', toolJobId: 'job-gone', startedAt: Date.now() - 600_000, jobMissingAt: Date.now() - 61_000 } }],
  edges: [{ id: 'e-bg', from: 'bg-src', to: 'bg-tool' }],
}
const rtBgLost = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtBgLost)
stepBoard({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtBgLost)
assert.equal(doc.nodes[1].hfsy.status, 'failed', '任务彻底没了才算被中断')
assert.match(String(doc.nodes[1].hfsy.error), /中断/u)
toolBackground = false
console.log('✓ 后台任务：提交只拿 jobId，切走/重挂载后按任务号认领，任务被清空时回捞历史')

/* --- 情况二十九：响应丢了（面板卸载 / 刷新）也能靠运行号把任务认回来 --- */
// 这就是线上那次：请求已经到了宿主、任务在跑，但客户端没收到 202，节点上只剩 runId
const lostDoc = () => ({
  nodes: [toolSource, {
    ...bgToolNode(),
    hfsy: { ...bgToolNode().hfsy, status: 'running', submitting: true, toolJobId: '', toolRunId: 'run-lost', startedAt: Date.now() - 300_000 },
  }],
  edges: [{ id: 'e-bg', from: 'bg-src', to: 'bg-tool' }],
})
doc = lostDoc()
const rtLost = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtLost)
// 任务表里有个 runId 对得上的任务：认出它、补上 jobId，而且绝不判中断
stepBoard({
  ...baseProps,
  doc: lostDoc(),
  history: [],
  placeIds: [],
  stateLoaded: true,
  jobs: [{ id: 'job-found', runId: 'run-lost', status: 'running', tool: 'interp', startedAt: Date.now() - 300_000, elapsedMs: 300_000 }],
}, rtLost)
assert.equal(doc.nodes[1].hfsy.status, 'running', '响应丢了也要保持处理中，不能判中断')
assert.equal(doc.nodes[1].hfsy.toolJobId, 'job-found', '按运行号把任务号补回来')
assert.equal(doc.nodes[1].hfsy.submitting, false, '认到任务就不再是提交中')

// 认到之后再跑完：正常认领结果
stepBoard({
  ...baseProps,
  doc,
  history: [],
  placeIds: [],
  stateLoaded: true,
  jobs: [{ id: 'job-found', runId: 'run-lost', status: 'succeeded', tool: 'interp', elapsedMs: 200_000, results: [{ id: 'tool-y', jobId: 'job-found', runId: 'run-lost', kind: 'video', rel: '2026-11-25/lost.mp4', durationMs: 200_000 }] }],
}, rtLost)
assert.equal(doc.nodes[1].hfsy.status, 'done', '任务跑完就认领')
assert.equal(doc.nodes[1].hfsy.output?.rel, '2026-11-25/lost.mp4')
assert.equal(doc.nodes[1].hfsy.toolRunId, '', '认领后运行号也清掉')

// 只有历史里有（任务表已清）：按 runId 回捞
doc = lostDoc()
const rtLostHistory = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtLostHistory)
stepBoard({
  ...baseProps,
  doc,
  history: [{ id: 'tool-y', jobId: '', runId: 'run-lost', kind: 'video', rel: '2026-11-25/lost.mp4', durationMs: 200_000 }],
  placeIds: [],
  stateLoaded: true,
  jobs: [],
}, rtLostHistory)
assert.equal(doc.nodes[1].hfsy.status, 'done', '任务表清掉了也要能从历史按 runId 捞回来')
assert.equal(doc.nodes[1].hfsy.output?.rel, '2026-11-25/lost.mp4')

// 任务和历史都没有：先记时间点，不判死
doc = lostDoc()
const rtLostGone = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtLostGone)
stepBoard({ ...baseProps, doc, history: [], placeIds: [], jobs: [], stateLoaded: true }, rtLostGone)
assert.equal(doc.nodes[1].hfsy.status, 'running', '一次查不到不许判死')
assert.ok(Number(doc.nodes[1].hfsy.jobMissingAt) > 0)
console.log('✓ 运行号：响应丢了（只留下 runId）也能按它在任务表 / 历史里找回任务，不误判中断')

/* --- 情况三十：合成「完成」之后必须真的把产出绑到节点上（预览 + 规格行） --- */
const composeDone = {
  id: 'compose-done',
  type: 'tool',
  x: 0,
  y: 0,
  width: 360,
  height: 420,
  hfsy: {
    kind: 'tool',
    tool: 'compose',
    mode: 'py',
    prompt: '',
    params: { transition: 'fade', cross: 0.5, resolution: 'first' },
    status: 'done',
    error: '',
    elapsedMs: 44_621,
    output: { rel: '2026-11-25/145420-txai-merge-fade-合成-2-段.mp4', kind: 'video', parts: [], width: 7680, height: 4388, duration: 9.8, bytes: 101_761_968, transition: 'fade' },
  },
}
doc = {
  nodes: [
    { id: 'cmp-a', type: 'file', file: '2026-11-24/a.mp4', x: -400, y: 0, width: 200, height: 120, hfsy: { kind: 'video', rel: '2026-11-24/a.mp4' } },
    { id: 'cmp-b', type: 'file', file: '2026-11-24/b.mp4', x: -400, y: 160, width: 200, height: 120, hfsy: { kind: 'video', rel: '2026-11-24/b.mp4' } },
    composeDone,
  ],
  edges: [{ id: 'e1', from: 'cmp-a', to: 'compose-done' }, { id: 'e2', from: 'cmp-b', to: 'compose-done' }],
}
const rtBind = { cursor: 0, states: [], refs: [], effects: [] }
const bindTree = renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtBind)
const bindCard = findClass(bindTree, 'hs-node-tool')[0]
assert.match(collectText(bindCard), /完成 · 44\.6s/u, `完成状态要带用时：${collectText(bindCard)}`)
const bindVideos = walk(bindCard).filter((item) => item?.type === 'video' && String(item.props?.src ?? '').includes('/file?rel='))
assert.equal(bindVideos.length, 1, '完成的合成节点必须挂上产出视频（预览要有 src）')
assert.match(String(bindVideos[0].props.src), /145420-txai-merge-fade/u, `预览要指向真产出：${bindVideos[0].props.src}`)
assert.equal(typeof bindVideos[0].props.onLoadedMetadata, 'function', '预览要 showFirstFrame，否则画面是空的')
assert.match(collectText(bindCard), /7680×4388 · 9\.8s · 97 MB/u, `要显示画幅 / 时长 / 体积：${collectText(bindCard)}`)
// 悬浮预览：视频自己 pointer-events:none，事件得挂在外层容器上
const bindOutBox = findClass(bindCard, 'hs-tool-out')[0]
assert.equal(typeof bindOutBox.props.onMouseEnter, 'function', '合成预览要能悬浮播放')
assert.equal(typeof bindOutBox.props.onMouseLeave, 'function', '移出要暂停')

// 认领路径也要把产出绑上：任务成功 → 节点变完成 + 有预览
doc = {
  nodes: [
    { id: 'cmp-a', type: 'file', file: '2026-11-24/a.mp4', x: -400, y: 0, width: 200, height: 120, hfsy: { kind: 'video', rel: '2026-11-24/a.mp4' } },
    { id: 'cmp-b', type: 'file', file: '2026-11-24/b.mp4', x: -400, y: 160, width: 200, height: 120, hfsy: { kind: 'video', rel: '2026-11-24/b.mp4' } },
    { ...composeDone, hfsy: { ...composeDone.hfsy, status: 'running', output: null, elapsedMs: 0, toolJobId: 'job-merge-1', startedAt: Date.now() - 60_000 } },
  ],
  edges: [{ id: 'e1', from: 'cmp-a', to: 'compose-done' }, { id: 'e2', from: 'cmp-b', to: 'compose-done' }],
}
const rtComposeClaim = { cursor: 0, states: [], refs: [], effects: [] }
renderWith({ ...baseProps, doc, history: [], placeIds: [], stateLoaded: true }, rtComposeClaim)
stepBoard({
  ...baseProps,
  doc,
  history: [],
  placeIds: [],
  stateLoaded: true,
  jobs: [{
    id: 'job-merge-1',
    status: 'succeeded',
    tool: 'merge',
    elapsedMs: 44_621,
    results: [{
      id: 'merge-1',
      jobId: 'job-merge-1',
      kind: 'video',
      rel: '2026-11-25/145420-txai-merge-fade-合成-2-段.mp4',
      width: 7680,
      height: 4388,
      duration: 9.8,
      bytes: 101_761_968,
      durationMs: 44_621,
      transition: 'fade',
    }],
  }],
}, rtComposeClaim)
const claimedCompose = doc.nodes[2].hfsy
assert.equal(claimedCompose.status, 'done', '合成任务成功要认领成完成')
assert.equal(claimedCompose.output?.rel, '2026-11-25/145420-txai-merge-fade-合成-2-段.mp4', '产出要绑到节点上')
assert.equal(claimedCompose.output?.width, 7680, '认领时要带上宽高（界面靠它预留输出位）')
assert.equal(claimedCompose.output?.bytes, 101_761_968, '认领时要带上体积')
console.log('✓ 合成节点：完成就挂预览 + 7680×4388 · 时长 · 体积，认领路径同样绑定产出')

/* --- 情况三十一：工具节点的视频也要能悬浮预览（4K / 插帧的产出同样是视频） --- */
doc = {
  nodes: [
    { id: 'hov-src', type: 'file', file: '2026-11-24/a.mp4', x: -400, y: 0, width: 200, height: 120, hfsy: { kind: 'video', rel: '2026-11-24/a.mp4' } },
    {
      id: 'hov-tool',
      type: 'tool',
      x: 0,
      y: 0,
      width: 320,
      height: 320,
      hfsy: {
        kind: 'tool',
        tool: 'interp',
        mode: 'py',
        prompt: '',
        params: { fps: 120 },
        status: 'done',
        error: '',
        elapsedMs: 183_000,
        output: { rel: '2026-11-24/124624-e5ij-interp-120fps.mp4', kind: 'video', parts: [], width: 7680, height: 4388, duration: 5.2, bytes: 106_244_406 },
      },
    },
  ],
  edges: [{ id: 'e1', from: 'hov-src', to: 'hov-tool' }],
}
const rtHover = { cursor: 0, states: [], refs: [], effects: [] }
const hoverCard = findClass(renderWith({ ...baseProps, doc, history: [], placeIds: [] }, rtHover), 'hs-node-tool')[0]
const hoverVideo = walk(hoverCard).filter((item) => item?.type === 'video' && String(item.props?.src ?? '').includes('/file?rel='))
assert.equal(hoverVideo.length, 1, '工具节点要挂产出视频')
assert.equal(typeof hoverVideo[0].props.onLoadedMetadata, 'function', '工具预览要 showFirstFrame')
const hoverBox = findClass(hoverCard, 'hs-tool-out')[0]
assert.equal(typeof hoverBox.props.onMouseEnter, 'function', '工具预览要能悬浮播放')
assert.equal(typeof hoverBox.props.onMouseLeave, 'function', '移出要暂停')
assert.match(collectText(hoverCard), /7680×4388 · 5\.2s · 101 MB/u, `工具卡也要显示规格行：${collectText(hoverCard)}`)
console.log('✓ 工具节点：视频产出可悬浮预览（播放 / 暂停 + 首帧 + 规格行）')

/* --- 情况三十二：参考图节点四种取图入口（画廊 / 链接 / 角色卡；本地文件要 FileReader，留给真机） --- */
doc = {
  nodes: [{
    id: 'ref-1',
    type: 'ref',
    x: 0,
    y: 0,
    width: 300,
    height: 260,
    hfsy: { kind: 'ref', images: [], importing: 0, error: '' },
  }],
  edges: [],
}
const characters = [{ id: 'char-1', name: '小红', refs: ['2026-11-19/char-ref.png'] }]
const rtRef = { cursor: 0, states: [], refs: [], effects: [] }
const refProps = () => ({ ...baseProps, doc, history: [entry], placeIds: [], characters })
const stop = { stopPropagation() {} }
const clickText = (tree, label) => {
  const button = walk(tree).filter((item) => item.type === 'button' && collectText(item) === label)[0]
  assert.ok(button, `应能找到按钮：${label}`)
  button.props.onClick(stop)
}
const refTree0 = renderWith(refProps(), rtRef)
clickText(refTree0, '+ 贴链接')
let refTree1 = renderWith(refProps(), rtRef)
const urlInput = findClass(refTree1, 'hs-control').filter((item) => item.type === 'input' || item.type === 'textarea')[0]
assert.ok(urlInput, '点「贴链接」应出现输入框')
urlInput.props.onChange({ target: { value: 'https://cdn.example.com/link.png' } })
refTree1 = renderWith(refProps(), rtRef)
const urlForm = findClass(refTree1, 'hs-ref-url')[0]
urlForm.props.onSubmit({ preventDefault() {} })
// hfsy.images 是 vm 沙箱里造的数组：跨 realm 的 prototype 不一样，先摊回本 realm 再比
assert.deepEqual([...doc.nodes[0].hfsy.images], ['https://cdn.example.com/link.png'], '链接应存进 hfsy.images')
assert.equal(doc.nodes[0].hfsy.images.length, 1)

/* 画廊挑选：浮动面板里点一张就加进来，再点一次移出 */
const refTree2 = renderWith(refProps(), rtRef)
clickText(refTree2, '+ 从画廊挑')
const refTree3 = renderWith(refProps(), rtRef)
const pickGrid = findClass(refTree3, 'hs-pickgrid')[0]
assert.ok(pickGrid, '点「从画廊挑」应弹出挑选面板')
const picks = walk(pickGrid).filter((item) => item.type === 'button')
assert.ok(picks.length >= 1, '历史里的成品应出现在挑选面板里')
picks[0].props.onClick(stop)
assert.deepEqual([...doc.nodes[0].hfsy.images], ['https://cdn.example.com/link.png', entry.rel], '选中的成品要加进参考图')
const refTree4 = renderWith(refProps(), rtRef)
walk(findClass(refTree4, 'hs-pickgrid')[0]).filter((item) => item.type === 'button')[0].props.onClick(stop)
assert.deepEqual([...doc.nodes[0].hfsy.images], ['https://cdn.example.com/link.png'], '再点一次应从参考图里移出')

/* 角色卡：整组参考图抄过来 */
const refTree5 = renderWith(refProps(), rtRef)
const charPick = findClass(refTree5, 'hs-ref-char')[0]
assert.ok(charPick, '参考图节点应带角色图下拉')
charPick.props.onChange({ target: { value: 'char-1' } })
assert.ok(doc.nodes[0].hfsy.images.includes('2026-11-19/char-ref.png'), '角色卡的参考图应被抄进节点')

/* 本地图：点「+ 本地图」挂上目标节点，选完文件后走 /import 拿回 rel */
const refTree7 = renderWith(refProps(), rtRef)
clickText(refTree7, '+ 本地图')
const fileInput = walk(renderWith(refProps(), rtRef)).filter((item) => item.type === 'input' && item.props?.type === 'file')[0]
assert.ok(fileInput, '画布上要有一个隐藏的文件选择器')
// onChange 里是 fire-and-forget 的异步导入：等一轮事件循环再看结果
fileInput.props.onChange({ target: { files: [{ name: 'cat.png', data: 'data:image/png;base64,AAA' }], value: '' } })
await new Promise((resolve) => setTimeout(resolve, 0))
assert.ok(doc.nodes[0].hfsy.images.includes('2026-11-19/imported-1.png'), '本地图导入后要加进参考图')
assert.ok(fetchCalls.some((call) => String(call.url).endsWith('/import')), '本地图应发给宿主 /import')

/* 粘贴按钮：剪贴板里的图走同一条 /import 落盘 */
sandbox.navigator.clipboard = {
  read: async () => [{
    types: ['image/png'],
    getType: async () => ({ name: '', data: 'data:image/png;base64,BBB' }),
  }],
}
const refTree8 = renderWith(refProps(), rtRef)
clickText(refTree8, '+ 粘贴')
await new Promise((resolve) => setTimeout(resolve, 0))
assert.ok(doc.nodes[0].hfsy.images.includes('2026-11-19/imported-2.png'), '剪贴板图片应走 /import 加进来')

/* 剪贴板里只有一条链接时，直接当链接加 */
sandbox.navigator.clipboard = {
  read: async () => [{
    types: ['text/plain'],
    getType: async () => ({ text: async () => 'https://cdn.example.com/paste.png' }),
  }],
}
clickText(renderWith(refProps(), rtRef), '+ 粘贴')
await new Promise((resolve) => setTimeout(resolve, 0))
assert.ok(doc.nodes[0].hfsy.images.includes('https://cdn.example.com/paste.png'), '剪贴板里的链接应直接加进来')

/* 选中节点后 Ctrl/Cmd+V：走 paste 事件，不经过按钮 */
sandbox.navigator.clipboard = { read: async () => [] }
const rtPaste = { cursor: 0, states: [], refs: [], effects: [] }
renderWith(refProps(), rtPaste)
attachHost(rtPaste)
const pastedTree = mountBoard(refProps(), rtPaste)
const refNodeEl = findClass(pastedTree, 'hs-node').filter((item) => item.props?.['data-node-id'] === 'ref-1')[0]
assert.ok(refNodeEl, '应能拿到参考图节点的元素')
refNodeEl.props.onPointerDown({ button: 0, pointerId: 1, clientX: 0, clientY: 0, shiftKey: false, stopPropagation() {} })
renderWith(refProps(), rtPaste)
assert.equal(typeof windowListeners.get('paste'), 'function', '画布要监听 paste')
let pastePrevented = 0
windowListeners.get('paste')({
  target: { tagName: 'DIV' },
  clipboardData: { files: [{ name: 'shot.png', type: 'image/png', data: 'data:image/png;base64,CCC' }], getData: () => '' },
  preventDefault() { pastePrevented += 1 },
})
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(pastePrevented, 1, '粘贴到参考图节点要拦掉浏览器默认行为')
assert.ok(doc.nodes[0].hfsy.images.includes('2026-11-19/imported-3.png'), 'Ctrl/Cmd+V 的图片应加进选中的参考图节点')

/* 焦点在输入框里时不抢粘贴 */
const beforeInputPaste = doc.nodes[0].hfsy.images.length
windowListeners.get('paste')({
  target: { tagName: 'TEXTAREA' },
  clipboardData: { files: [{ name: 'skip.png', type: 'image/png', data: 'data:image/png;base64,DDD' }], getData: () => '' },
  preventDefault() {},
})
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(doc.nodes[0].hfsy.images.length, beforeInputPaste, '输入框里的粘贴不能被画布抢走')

/* 缩略图上的 × 只删这一张 */
const refTree6 = renderWith(refProps(), rtRef)
const thumbs = findClass(refTree6, 'hs-ref-thumb')
assert.equal(thumbs.length, 6, '六张图都该画出来')
findClass(refTree6, 'hs-ref-x')[0].props.onClick(stop)
assert.equal(doc.nodes[0].hfsy.images.length, 5, '× 只移出一张')
console.log('✓ 参考图节点：贴链接 / 画廊挑选（再点移出）/ 角色卡抄图 / 本地图导入 / 粘贴按钮（图 + 链接）/ Ctrl+V / 单张移出')

console.log('\n全部通过')
