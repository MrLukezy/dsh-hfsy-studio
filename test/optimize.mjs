/**
 * 「优化提示词」接口验证：宿主路由 → 上游 chat/completions → 回给画布。
 *
 * 上游是本地假服务器，不花钱、不联网。验证：
 *   正常改写、原句为空、上游报错、image/video 两套 system prompt 分流。
 *
 *   node test/optimize.mjs
 */

import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outputDir = path.join(here, 'output-optimize')
await rm(outputDir, { recursive: true, force: true })

process.env.FAKE_LLM_KEY = 'sk-test-optimizer'

/* --------------------------------------------------------------- 假上游 */

const received = []
const upstream = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"nope"}')
      return
    }
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch {
      res.writeHead(400).end('{"error":"bad json"}')
      return
    }
    received.push(parsed)
    if (parsed.messages?.[1]?.content === 'boom') {
      res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"upstream down"}')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      model: 'fake-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '  雨夜霓虹街头，少女疾速奔跑，镜头跟拍。  ' } }],
    }))
  })
})
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
const upstreamBase = `http://127.0.0.1:${upstream.address().port}/v1`

/* --------------------------------------------------------------- 起插件 */

const { apply } = await import('../index.js')

const webHandlers = []
const ctx = {
  logger: { info() {}, warn() {} },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  inject(names, callback) {
    if (names.includes('credentials')) {
      callback({
        credentials: {
          async resolve(name) {
            return name === 'FAKE_LLM_KEY' ? { value: 'sk-test-optimizer', source: 'credentials' } : undefined
          },
        },
      })
    }
    if (names.includes('webServer')) {
      callback({
        webServer: {
          register(spec) { webHandlers.push(spec); return () => {} },
        },
        effect(fn) {
          const dispose = fn()
          return typeof dispose === 'function' ? dispose : () => {}
        },
      })
    }
  },
}

apply(ctx, {
  baseUrl: upstreamBase,
  apiKeyEnv: 'FAKE_LLM_KEY',
  outputDir,
  optimizer: {
    baseUrl: upstreamBase,
    apiKeyEnv: 'FAKE_LLM_KEY',
    model: 'fake-model',
    timeoutMs: 8_000,
  },
})

assert.equal(webHandlers.length, 1, '插件应注册一条路由')
const route = webHandlers[0]
assert.equal(route.path, '/hfsy-studio/api')

const server = createServer((req, res) => {
  if (req.url?.startsWith(route.path) !== true) {
    res.writeHead(404).end('no')
    return
  }
  void route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}${route.path}`

async function call(suffix, options = {}) {
  const init = { method: options.method ?? 'GET', headers: {} }
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }
  const response = await fetch(`${base}${suffix}`, init)
  return { status: response.status, payload: JSON.parse(await response.text()) }
}

/* --------------------------------------------------------------- 断言 */

const ok = await call('/optimize', { method: 'POST', body: { prompt: '雨夜奔跑的少女' } })
assert.equal(ok.status, 200)
assert.equal(ok.payload.ok, true)
assert.equal(ok.payload.text, '雨夜霓虹街头，少女疾速奔跑，镜头跟拍。', '首尾空白应被裁掉')
assert.equal(ok.payload.model, 'fake-model')
assert.equal(ok.payload.preset, 'general', '不传 preset 时应落到通用优化')
assert.equal(ok.payload.kind, 'image')
console.log('✓ 正常改写：', ok.payload.text)

const sent = received.at(-1)
assert.equal(sent.model, 'fake-model')
assert.equal(sent.messages[0].role, 'system')
assert.match(sent.messages[0].content, /文生图/u, '默认应走文生图那套 system prompt')
assert.match(sent.messages[0].content, /通用|主体/u)
assert.equal(sent.messages[1].content, '雨夜奔跑的少女')

/* 预设：视频 / 电影感运镜 / 未知 id 回落 */
const videoRes = await call('/optimize', { method: 'POST', body: { prompt: '镜头推进', preset: 'video' } })
assert.equal(videoRes.payload.preset, 'video')
assert.equal(videoRes.payload.kind, 'video', '视频预设要回传 kind，前端据此决定建什么节点')
const videoSent = received.at(-1)
assert.match(videoSent.messages[0].content, /文生视频/u, 'video 预设应走文生视频那套')
assert.match(videoSent.messages[0].content, /镜头运动/u)

const cineRes = await call('/optimize', { method: 'POST', body: { prompt: '城墙上等一个人', preset: 'cinematic' } })
assert.equal(cineRes.payload.preset, 'cinematic')
assert.equal(cineRes.payload.kind, 'video')
const cineSent = received.at(-1)
assert.match(cineSent.messages[0].content, /运镜/u, '电影感预设应强调运镜')
assert.match(cineSent.messages[0].content, /遮挡|甩镜/u, '电影感预设应要求遮挡/甩镜转场')

const unknownRes = await call('/optimize', { method: 'POST', body: { prompt: '一只猫', preset: 'nope' } })
assert.equal(unknownRes.payload.preset, 'general', '未知预设应回落到通用优化')
console.log('✓ 预设分流：general / video / cinematic / 未知回落')

/* 预设清单要能从 /state 拿到，前端据此渲染下拉 */
const stateRes = await call('/state')
assert.equal(stateRes.status, 200)
const presets = stateRes.payload.optimizePresets
assert.ok(Array.isArray(presets) && presets.length >= 8, `预设太少：${presets?.length}`)
assert.deepEqual(presets[0], { id: 'general', label: '通用优化', kind: 'image' }, '第一项应是通用优化')
assert.ok(presets.every((item) => typeof item.id === 'string' && typeof item.label === 'string' && (item.kind === 'image' || item.kind === 'video')))
assert.ok(presets.some((item) => item.kind === 'video'), '应至少有视频类预设')
console.log('✓ /state 暴露预设：', presets.map((item) => item.label).join(' / '))

const empty = await call('/optimize', { method: 'POST', body: { prompt: '   ' } })
assert.equal(empty.status, 400)
assert.equal(empty.payload.ok, false)
assert.match(empty.payload.error, /先写一句/u)
console.log('✓ 空原句被拦下：', empty.payload.error)

const bad = await call('/optimize', { method: 'POST', body: { prompt: 'boom' } })
assert.equal(bad.status, 502)
assert.match(bad.payload.error, /上游 500/u, `上游报错应透传状态码，实际：${bad.payload.error}`)
console.log('✓ 上游报错透传：', bad.payload.error)

const wrongMethod = await call('/optimize', { method: 'GET' })
assert.equal(wrongMethod.status, 404, 'GET /optimize 应落到未知接口')
console.log('✓ 方法不匹配时不会误接')

upstream.close()
server.close()
await rm(outputDir, { recursive: true, force: true })

console.log('\n全部通过')