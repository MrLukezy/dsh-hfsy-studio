/**
 * 浏览器半边的结构冒烟测试：不启动 dsh、不装 React。
 *
 * 用假的 React（createElement 出普通对象、hooks 返回桩值）跑一遍工厂函数，
 * 验证：ModuleLoader 注册 id 正确、apply 注册了侧栏入口 + 主面板、
 * 面板组件能完整执行 render 体而不抛错、样式只注入一次。
 *
 *   node test/client.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// Electron 不支持 window.prompt（点了没反应），输入一律走自带的弹窗
assert.ok(!/window\.prompt\s*\(/u.test(source), 'client.js 里不能再用 window.prompt，改成 askText()')

/* --------------------------------------------------------------- 假的宿主 */

let captured
const styleCalls = []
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
    createElement: () => ({ dataset: {}, style: {}, textContent: '', remove() {} }),
    head: { append: (node) => styleCalls.push(node) },
    querySelector: () => null,
  },
  window: {
    localStorage: { getItem: () => null, setItem: () => {} },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => { fn(); return 0 },
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    confirm: () => true,
    __ModuleLoader__: {
      load(spec) { captured = spec },
    },
  },
}
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

assert.ok(captured, 'client.js 应调用 window.__ModuleLoader__.load')
assert.equal(captured.id, 'dsh-hfsy-studio')

/* --------------------------------------------------------------- 假的 React */

const hooks = []
function makeReact() {
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(4) })
  // 按「初始值」排队的覆盖：同一个初始值出现多次时按声明顺序取
  const queue = new Map()
  return {
    createElement,
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial
      const pending = queue.get(value)
      if (pending !== undefined && pending.length > 0) return [pending.shift(), () => {}]
      return [value, () => {}]
    },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
    useRef(value) { return { current: value } },
    useEffect(fn) { hooks.push(fn) },
    /** 让下一次渲染从指定状态开始（比如直接落到画廊）。 */
    override(initial, values) { queue.set(initial, [...values]) },
  }
}

const React = makeReact()
const module = captured.factory((name) => {
  if (name === 'react') return React
  throw new Error(`意外的 require：${name}`)
})

assert.equal(module.inject[0], 'slots')
assert.equal(typeof module.apply, 'function')

/* --------------------------------------------------------------- 注册与渲染 */

const registrations = []
const ctx = {
  slots: {
    inject(_key, callback) { callback() },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
}

module.apply(ctx)

assert.equal(registrations.length, 2, '应注册侧栏入口 + 主面板两个插槽')
const sidebar = registrations.find((item) => item.options.name === 'sidebar.panellist')
const main = registrations.find((item) => item.options.name === 'main')
assert.ok(sidebar && main)
assert.equal(sidebar.options.id, 'hfsy-studio')
assert.equal(main.options.key, 'hfsy-studio')

const glyph = sidebar.component({ size: 18, active: false })
assert.equal(glyph.type, 'svg')

const tree = main.component()
assert.equal(tree.type, 'div')
assert.equal(tree.props.className, 'hs-root')

/** 递归数节点，顺带确认没有 undefined 混进 children。 */
function walk(node, depth = 0) {
  if (node === null || node === undefined) return 0
  if (Array.isArray(node)) return node.reduce((total, item) => total + walk(item, depth), 0)
  if (typeof node !== 'object') return 0
  if (node.type === undefined && node.children.length === 0) {
    throw new Error('渲染树里出现了没有 type 的对象')
  }
  let count = 1
  for (const child of node.children ?? []) count += walk(child, depth + 1)
  return count
}

const nodes = walk(tree)
assert.ok(nodes > 30, `面板应渲染出完整结构，实际节点 ${nodes}`)
assert.equal(styleCalls.length, 1, '样式只应注入一次')

const css = styleCalls[0].textContent
assert.ok(css.includes('.hs-root'))
assert.ok(!css.includes('undefined'), 'CSS 里不该出现 undefined')
// 上游提示词（继承态）要和手写内容长得不一样，否则用户分不清这段是谁的
assert.ok(css.includes('.hs-gen-text[data-inherited="true"]'), '继承态要有独立配色')
assert.ok(/\.hs-gen-text\[data-inherited="true"\][^}]*color:var\(--dsw-alias-brand-primary/u.test(css), '继承态文字要用品牌色（和正文色拉开差距）')
assert.ok(/\.hs-gen-mark\{[^}]*background:/u.test(css), '改过的字要有底色（逐字高亮）')
assert.ok(css.includes('.hs-gen-hl{'), '逐字高亮要靠背后的镜像层')
assert.ok(css.includes('.hs-gallery-group'), '画廊分组容器要有样式')
assert.ok(css.includes('.hs-group-head'), '分组标题条要有样式')

console.log('✓ ModuleLoader 注册 id:', captured.id)
console.log('✓ 插槽注册:', registrations.map((item) => item.options.name).join(', '))
console.log('✓ 侧栏图标 / 主面板渲染节点数:', nodes)
console.log('✓ 样式注入一次，长度', css.length)

/* ------------------------------------------------- 画廊：按项目 + 子目录分组 */

/** 把渲染树里的文字拼起来（函数组件就地展开），方便断言。 */
function textOf(node, depth = 0) {
  if (node === null || node === undefined) return ''
  if (Array.isArray(node)) return node.map((item) => textOf(item, depth)).join('')
  if (typeof node !== 'object') return String(node)
  if (typeof node.type === 'function' && depth < 20) return textOf(node.type(node.props), depth + 1)
  return (node.children ?? []).map((item) => textOf(item, depth + 1)).join('')
}

const fakeState = {
  ok: true,
  config: { baseUrl: 'https://relay/v1', outputDir: 'D:/out', hasKey: true, maxConcurrent: 2 },
  models: { image: ['gpt-image-2'], video: ['sd-2.5-480'], upscale: [] },
  settings: {
    autoTool: true,
    recordToolCalls: true,
    imageQueue: ['gpt-image-2'],
    videoQueue: ['sd-2.5-480'],
    resolutions: [{ id: 'square', label: '1:1', size: '1024x1024', model: '' }],
    refHostToken: '',
    refHostUrl: '',
    refHostUser: '',
  },
  pricing: { ok: true, currency: '$', models: { 'gpt-image-2': { price: 0.02, perSecond: false }, 'sd-2.5-480': { price: 0.45, perSecond: true } } },
  favorites: {
    folders: [],
    items: [{ id: 'f1', rel: '2026-11-19/a.png', name: '小红', type: 'character', folderId: '', createdAt: 1 }],
  },
  characters: [],
  // 项目 → 子目录登记表
  library: { folders: { 'D:/work/a': ['角色'] } },
  limits: { maxRefs: 4 },
  jobs: [],
  running: 0,
  stats: { count: 2, bytes: 200 },
  optimizePresets: [],
  tools: { auto: true, names: [], available: true, error: '' },
  history: [
    { id: 'h1', kind: 'image', rel: '2026-11-19/a.png', file: 'a.png', prompt: '猫', model: 'gpt-image-2', bytes: 100, createdAt: 1, project: 'D:/work/a', folder: '角色' },
    { id: 'h2', kind: 'image', rel: '2026-11-19/b.png', file: 'b.png', prompt: '狗', model: 'gpt-image-2', bytes: 100, createdAt: 2, project: '', folder: '' },
  ],
}

/** 面板第一次 useState(null) 是 state，直接把假数据塞进去；再把视图切到指定页。 */
function renderView(view, overrides = []) {
  React.override(null, [fakeState])
  React.override('canvas', [view])
  React.override('*', overrides)
  return main.component()
}

const renderGallery = (overrides = []) => renderView('gallery', overrides)

const allProjectsTree = renderGallery(['*', '*'])
const allText = textOf(allProjectsTree)
assert.ok(allText.includes('全部项目'), '画廊应有「全部项目」筛选')
assert.ok(allText.includes('a · 1'), `应按项目统计：${allText.slice(0, 200)}`)
assert.ok(allText.includes('工作台 · 1'), '工作台里生成的也要有一组')
assert.ok(allText.includes('猫') && allText.includes('狗'), '全部项目时应看到所有条目')

const oneProjectTree = renderGallery(['D:/work/a', '*'])
const oneText = textOf(oneProjectTree)
assert.ok(oneText.includes('猫'), '选中项目后应看到该项目的条目')
assert.ok(!oneText.includes('狗'), '不该混进别的项目的条目')
assert.ok(oneText.includes('角色'), '子目录应出现在筛选里')
assert.ok(oneText.includes('新建子目录'), '应能新建子目录')
assert.ok(oneText.includes('归档'), '选中项目后条目应能归档到子目录')

console.log('✓ 画廊按项目分组 + 项目内子目录筛选 / 新建 / 归档')

/* ------------------------------------------------- 画廊：分类 / 分组展示 */

/** 找出所有满足条件的节点（函数组件就地展开，磁贴内部也能查到）。 */
function findAll(node, predicate, out = [], depth = 0) {
  if (node === null || node === undefined || depth > 20) return out
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, out, depth)
    return out
  }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') return findAll(node.type(node.props), predicate, out, depth + 1)
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, out, depth + 1)
  return out
}

const dayMs = 86_400_000
const base = Date.now()
const mixedState = {
  ...fakeState,
  stats: { count: 6, bytes: 600 },
  history: [
    { id: 'g1', kind: 'video', rel: '2026-11-24/v1.mp4', file: 'v1.mp4', prompt: '三轴稳定器跟拍', model: 'sd-2.5-480', bytes: 10, createdAt: base - 1000, project: '', folder: '' },
    { id: 'g2', kind: 'image', rel: '2026-11-24/i1.png', file: 'i1.png', prompt: '一只小狗', model: 'gpt-image-2', bytes: 10, createdAt: base - 2000, project: '', folder: '' },
    { id: 'g3', kind: 'image', rel: '2026-11-24/u1.png', file: 'u1.png', prompt: 'upscale4k 2026-11-24/i1.png', model: 'tool:upscale4k', tool: 'upscale4k', bytes: 10, createdAt: base - 3000, project: '', folder: '' },
    { id: 'g4', kind: 'video', rel: '2026-11-24/t1.mp4', file: 't1.mp4', prompt: 'interp 2026-11-24/v1.mp4', model: 'tool:interp', tool: 'interp', bytes: 10, createdAt: base - 4000, project: '', folder: '' },
    { id: 'g5', kind: 'image', rel: '2026-11-23/y1.png', file: 'y1.png', prompt: '昨天的小猫', model: 'gpt-image-2', bytes: 10, createdAt: base - dayMs - 4000, project: '', folder: '' },
    { id: 'g6', kind: 'image', rel: '2026-11-22/p1.png', file: 'p1.png', prompt: '项目里的图', model: 'gpt-image-2', bytes: 10, createdAt: base - 2 * dayMs, project: 'D:/work/a', folder: '' },
  ],
}

/** 分类筛选 / 分组维度都是 useState，只能按初始值覆盖（顺序：assetType → galleryFilter，graphGroup）。 */
function renderGalleryWith(state, { filter = 'all', group = 'type' } = {}) {
  React.override(null, [state])
  React.override('canvas', ['gallery'])
  React.override('*', ['*', '*'])
  React.override('all', ['all', filter])
  React.override('type', [group])
  return main.component()
}

/** 每个分组的「标题:条目数」，用来验证分组口径和顺序。 */
function groupHeads(tree) {
  return findAll(tree, (node) => String(node.props?.className ?? '') === 'hs-gallery-group').map((section) => {
    const title = findAll(section, (node) => String(node.props?.className ?? '') === 'hs-group-title')[0]
    const count = findAll(section, (node) => String(node.props?.className ?? '') === 'hs-group-count')[0]
    return `${textOf(title)}:${textOf(count)}`
  })
}

// 默认按类型分栏：视频 / 图片 / 4K / 处理，一个条目只落一个桶
const typeTree = renderGalleryWith(mixedState)
assert.deepEqual(groupHeads(typeTree), ['视频:1', '图片:3', '4K 增强:1', '处理结果:1'], `按类型分组不对：${groupHeads(typeTree)}`)
assert.ok(textOf(typeTree).includes('分组'), '要有分组维度选择')

// 磁贴自己带分类标：4K 条目要看得出是 4K，不再是纯 IMAGE
const badges = findAll(typeTree, (node) => String(node.props?.className ?? '') === 'hs-tile-badge').map((node) => textOf(node))
assert.ok(badges.includes('IMAGE 4K'), `4K 条目应标出 4K：${badges}`)
assert.ok(badges.includes('IMAGE') && badges.includes('VIDEO'), `普通条目保留图片 / 视频标：${badges}`)
// 工具条目的标题从「upscale4k 2026-11-24/i1.png」换成看得懂的名字
assert.ok(textOf(typeTree).includes('4K 增强 · u1.png'), '工具条目标题应换成工具名')

// 按日期分栏：今天 / 昨天 / 具体日期（日期标签按运行当天算，别写死，否则换一天就红）
const pad2 = (value) => String(value).padStart(2, '0')
const older = new Date(base - 2 * dayMs)
const olderLabel = `${older.getFullYear()}-${pad2(older.getMonth() + 1)}-${pad2(older.getDate())}`
const dayTree = renderGalleryWith(mixedState, { group: 'day' })
assert.deepEqual(groupHeads(dayTree), ['今天:4', '昨天:1', `${olderLabel}:1`], `按日期分组不对：${groupHeads(dayTree)}`)

// 按项目分栏：工作台 / 会话目录
const projTree = renderGalleryWith(mixedState, { group: 'project' })
assert.deepEqual(groupHeads(projTree), ['工作台:5', 'a:1'], `按项目分组不对：${groupHeads(projTree)}`)

// 分类筛选和分组共用一套判断：4K 页签这次真的有东西了（旧实现比 'upscale'，本机记的是 'upscale4k'）
const fourKTree = renderGalleryWith(mixedState, { filter: 'upscale' })
assert.deepEqual(groupHeads(fourKTree), ['4K 增强:1'], `4K 筛选不该是空的：${groupHeads(fourKTree)}`)
assert.ok(!textOf(fourKTree).includes('一只小狗'), '4K 筛选不该混进普通图片')

const toolTree = renderGalleryWith(mixedState, { filter: 'tool' })
assert.deepEqual(groupHeads(toolTree), ['处理结果:1'], `处理筛选只留工具产出：${groupHeads(toolTree)}`)
assert.ok(textOf(toolTree).includes('插帧'), '插帧这类工具产出要能被「处理」筛出来')

const imageTree = renderGalleryWith(mixedState, { filter: 'image' })
assert.deepEqual(groupHeads(imageTree), ['图片:3'], `图片筛选不该包含 4K：${groupHeads(imageTree)}`)

console.log('✓ 画廊分类展示：按类型 / 日期 / 项目分栏，筛选与分组共用同一套分类')

/* ------------------------------------------------- 素材：分类 / 设为角色 */

const assetsText = textOf(renderView('favorites'))
assert.ok(assetsText.includes('素材'), '侧栏入口应改叫「素材」')
assert.ok(assetsText.includes('角色') && assetsText.includes('场景') && assetsText.includes('道具'), '素材应能按角色/场景/道具分类')
assert.ok(assetsText.includes('设为角色'), '素材卡应能一键设为角色')
assert.ok(assetsText.includes('@'), '素材页要提示可以在对话里 @ 出来')

console.log('✓ 素材：分类筛选 + 一键设为角色 + @ 提示')

/* ------------------------------------------------- 设置：画布外观（提示词底色） */

const collect = (node, out = []) => {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const item of node) collect(item, out); return out }
  if (typeof node !== 'object') return out
  out.push(node)
  if (typeof node.type === 'function') collect(node.type(node.props), out)
  else collect(node.children ?? [], out)
  return out
}

const settingsTree = renderView('settings')
const settingsText = textOf(settingsTree)
assert.ok(settingsText.includes('画布外观'), `设置页要有「画布外观」：${settingsText.slice(0, 120)}`)
assert.ok(settingsText.includes('改过的字底色'), '设置页要有改字的底色')
const colorInput = collect(settingsTree).find((item) => item.type === 'input' && item.props?.type === 'color')
assert.ok(colorInput, '底色要用取色器')
assert.equal(colorInput.props.value, '#e8efff', '没配过时显示默认预览色')

console.log('✓ 设置：提示词底色可配（取色器 + 恢复默认）')
console.log('\n全部通过')