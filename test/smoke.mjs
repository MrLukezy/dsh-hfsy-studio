/**
 * 独立冒烟测试：不启动 dsh，直接把宿主插件挂到一个临时 HTTP 服务上跑。
 *
 *   node test/smoke.mjs          # 只测状态与参数校验，不花钱
 *   node test/smoke.mjs --live   # 真调一次 gpt-image-2，落盘到 test/output
 *
 * 密钥来源：环境变量 OPENAI_API_KEY，或 ~/.dsh/.credentials.yaml 里的 refs.OPENAI_API_KEY。
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, readdir, rm, mkdir, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { apply } from '../index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const outputDir = path.join(here, 'output')
const live = process.argv.includes('--live')
const liveVideo = process.argv.includes('--live-video')
const liveEdit = process.argv.includes('--live-edit')

async function readKeyFromCredentials() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY
  try {
    const raw = await readFile(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const match = /OPENAI_API_KEY:\s*(\S+)/u.exec(raw)
    return match?.[1]
  } catch {
    return undefined
  }
}

const key = await readKeyFromCredentials()
if (key) process.env.OPENAI_API_KEY = key

await rm(outputDir, { recursive: true, force: true })

/** 极简 cordis ctx 替身，只实现插件用到的 inject / effect / logger。 */
const registrations = []
const ctx = {
  logger: {
    info: (message) => console.log('[host]', message),
    warn: (message) => console.warn('[host]', message),
  },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  inject(names, callback) {
    if (names.includes('credentials')) {
      callback({ credentials: { resolve: async () => (key ? { value: key, source: 'credentials' } : undefined) } })
    }
    if (names.includes('webServer')) {
      callback({
        webServer: {
          register(spec) {
            registrations.push(spec)
            return () => {}
          },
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
  baseUrl: process.env.HFSY_BASE_URL || 'https://www.hfsyapi.cn/v1',
  apiKeyEnv: 'OPENAI_API_KEY',
  outputDir,
  maxConcurrent: 2,
})

assert.equal(registrations.length, 1, '插件应注册一组路由')
const route = registrations[0]
assert.equal(route.kind, 'prefix')
assert.equal(route.path, '/hfsy-studio/api')

const server = createServer((req, res) => {
  if (!req.url?.startsWith(route.path)) {
    res.writeHead(404).end('no')
    return
  }
  void route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}${route.path}`

const call = async (suffix, options = {}) => {
  const init = { method: options.method ?? 'GET', headers: {} }
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }
  const response = await fetch(`${base}${suffix}`, init)
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`非 JSON 响应：${text.slice(0, 200)}`)
  }
  return { status: response.status, payload }
}

/* ---------------------------------------------------------------- 状态接口 */

const state = await call('/state')
assert.equal(state.status, 200)
assert.equal(state.payload.ok, true)
assert.equal(state.payload.config.outputDir, outputDir)
assert.ok(Array.isArray(state.payload.models.image) && state.payload.models.image.length > 0)
assert.equal(state.payload.config.hasKey, Boolean(key))
console.log('✓ /state', JSON.stringify({
  hasKey: state.payload.config.hasKey,
  keySource: state.payload.config.keySource,
  imageModels: state.payload.models.image.length,
  videoModels: state.payload.models.video.length,
}))

/* ---------------------------------------------------------------- 价目表 */

let priced
for (let attempt = 0; attempt < 20; attempt += 1) {
  const snapshot = await call('/state')
  priced = snapshot.payload.pricing
  if (priced?.ok === true && Object.keys(priced.models ?? {}).length > 0) break
  await new Promise((resolve) => setTimeout(resolve, 1000))
}
assert.equal(priced?.ok, true, '应能从 /api/pricing 拉到价目表')
const firstImage = state.payload.models.image.find((id) => priced.models[id])
const firstVideo = state.payload.models.video.find((id) => priced.models[id])
assert.ok(firstImage, '出图模型应有标价')
assert.ok(firstVideo, '出片模型应有标价')
assert.ok(priced.models[firstImage].price > 0)
assert.equal(priced.models[firstVideo].perSecond, true, '视频价格应按秒')
console.log('✓ 价目表', JSON.stringify({
  currency: priced.currency,
  models: Object.keys(priced.models).length,
  [firstImage]: priced.models[firstImage].price,
  [firstVideo]: `${priced.models[firstVideo].price}/s`,
}))

/* ---------------------------------------------------------------- 参数校验 */

const empty = await call('/generate', { method: 'POST', body: { prompt: '   ' } })
assert.equal(empty.status, 400)
assert.match(empty.payload.error, /提示词/u)

const badModel = await call('/generate', { method: 'POST', body: { prompt: 'x', model: 'not-a-model' } })
assert.equal(badModel.status, 400)
console.log('✓ 参数校验（空提示词 / 未知模型）')

const traversal = await call('/file?rel=../../evil.txt')
assert.equal(traversal.status, 400)
console.log('✓ 路径穿越被拒')

/* ---------------------------------------------------------------- 收藏 / 角色 / 工具 */

const badFav = await call('/favorites/add', { method: 'POST', body: { rel: '../evil.png' } })
assert.equal(badFav.status, 400)
const badChar = await call('/characters/save', { method: 'POST', body: { name: '  ' } })
assert.equal(badChar.status, 400)
const noSource = await call('/generate', { method: 'POST', body: { kind: 'image', tool: 'upscale', model: 'gpt-image-2pro-4k' } })
assert.equal(noSource.status, 400)
assert.match(noSource.payload.error, /源图/u)
console.log('✓ 收藏 / 角色 / 4K 参数校验')

/* ---------------------------------------------------------------- 设置：开关 / 队列 / 分辨率 */

const settings = await call('/settings')
assert.equal(settings.status, 200)
assert.equal(typeof settings.payload.settings.autoTool, 'boolean')
assert.ok(settings.payload.settings.imageQueue.length > 0)
assert.ok(settings.payload.settings.resolutions.length > 0)
assert.ok(Array.isArray(settings.payload.tools.names))

const badQueue = await call('/settings', { method: 'POST', body: { imageQueue: ['nope'] } })
assert.equal(badQueue.status, 400)
assert.match(badQueue.payload.error, /不在允许列表/u)

const badResolution = await call('/settings', { method: 'POST', body: { resolutions: [{ label: 'x', size: '99999x1' }] } })
assert.equal(badResolution.status, 400)

const badSize = await call('/settings', { method: 'POST', body: { resolutions: [{ label: 'ok', size: 'big' }] } })
assert.equal(badSize.status, 400)

/* 画布「改过的提示词底色」：只收 #rrggbb，空串 = 跟随主题 */
assert.equal(settings.payload.settings.editPromptBg, '', '默认应跟随主题')
const badBg = await call('/settings', { method: 'POST', body: { editPromptBg: 'red' } })
assert.equal(badBg.status, 400, JSON.stringify(badBg.payload))
assert.match(badBg.payload.error, /#rrggbb/u)
const setBg = await call('/settings', { method: 'POST', body: { editPromptBg: '#FFE9C7' } })
assert.equal(setBg.status, 200, JSON.stringify(setBg.payload))
assert.equal(setBg.payload.settings.editPromptBg, '#ffe9c7', '要统一成小写')
assert.equal((await call('/state')).payload.settings.editPromptBg, '#ffe9c7', '/state 要把它发给页面')
const clearBg = await call('/settings', { method: 'POST', body: { editPromptBg: '' } })
assert.equal(clearBg.payload.settings.editPromptBg, '', '空串表示恢复跟随主题')
console.log('✓ 提示词底色设置：只收 #rrggbb，空串跟随主题')

/* 图床自检：/refs/probe 会真跑一遍 multipart 上传，再把 JSON 里的 url 取回来 */
const uploadHits = []
const uploadServer = createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    uploadHits.push({
      auth: req.headers.authorization,
      user: req.headers['new-api-user'],
      type: String(req.headers['content-type'] ?? ''),
      bytes: body.length,
      hasFile: body.toString('latin1').includes('name="file"'),
    })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: { url: 'https://cdn.example.com/ref/1x1.png' } }))
  })
})
await new Promise((resolve) => uploadServer.listen(0, '127.0.0.1', resolve))
const uploadUrl = `http://127.0.0.1:${uploadServer.address().port}/upload`

const probeNoToken = await call('/refs/probe', { method: 'POST' })
assert.equal(probeNoToken.status, 400, JSON.stringify(probeNoToken.payload))
assert.match(probeNoToken.payload.error, /访问令牌/u)

await call('/settings', { method: 'POST', body: { refHostUrl: uploadUrl, refHostToken: 'tok-123', refHostUser: '7' } })
const probeOk = await call('/refs/probe', { method: 'POST' })
assert.equal(probeOk.status, 200, JSON.stringify(probeOk.payload))
assert.equal(probeOk.payload.url, 'https://cdn.example.com/ref/1x1.png', '要把图床返回的链接带回来')
assert.equal(uploadHits.length, 1, '应该只传一次')
assert.equal(uploadHits[0].auth, 'Bearer tok-123', '要带上访问令牌')
assert.equal(uploadHits[0].user, '7', '要带上用户 id 头')
assert.match(uploadHits[0].type, /multipart\/form-data; boundary=/u, '要用 multipart 上传')
assert.equal(uploadHits[0].hasFile, true, '字段名要是 file')
assert.ok(uploadHits[0].bytes > 80, `1x1 PNG 至少 80 字节，实际 ${uploadHits[0].bytes}`)

/* 上传节点接口：本地素材换成公网链接，已经在公网上的原样带回，顺序不变 */
await mkdir(path.join(outputDir, '2026-11-20'), { recursive: true })
await writeFile(path.join(outputDir, '2026-11-20', 'ref.png'), Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
))
await writeFile(path.join(outputDir, '2026-11-20', 'clip.mp4'), Buffer.concat([
  Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42', 'ascii'), Buffer.alloc(64, 1),
]))
const upMixed = await call('/refs/upload', {
  method: 'POST',
  body: { images: ['2026-11-20/ref.png', 'https://cdn.example.com/x.png'], videos: ['2026-11-20/clip.mp4'] },
})
assert.equal(upMixed.status, 200, JSON.stringify(upMixed.payload))
assert.deepEqual(upMixed.payload.images, ['https://cdn.example.com/ref/1x1.png', 'https://cdn.example.com/x.png'], '本地图换链接、公网图原样带回')
assert.deepEqual(upMixed.payload.videos, ['https://cdn.example.com/ref/1x1.png'], '视频也走同一条上传路')

const upEmpty = await call('/refs/upload', { method: 'POST', body: { images: [], videos: [] } })
assert.equal(upEmpty.status, 400, '没素材要拒掉')
assert.match(upEmpty.payload.error, /没有要上传/u)

/* 图床返回坏结构时要报错，不能当成成功 */
uploadHits.length = 0
uploadServer.removeAllListeners('request')
uploadServer.on('request', (req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: false, message: '令牌过期' }))
  })
})
const probeRejected = await call('/refs/probe', { method: 'POST' })
assert.equal(probeRejected.status, 400)
assert.match(probeRejected.payload.error, /令牌过期/u)

uploadServer.close()
await call('/settings', { method: 'POST', body: { refHostUrl: '', refHostToken: '', refHostUser: '' } })
console.log('✓ 图床自检：/refs/probe 真传一次 multipart，读回 JSON 里的 url；被拒会报错')

const reorder = await call('/settings', {
  method: 'POST',
  body: { imageQueue: [state.payload.models.image[1], state.payload.models.image[0]] },
})
assert.equal(reorder.status, 200, JSON.stringify(reorder.payload))
assert.equal(reorder.payload.settings.imageQueue[0], state.payload.models.image[1])

const preset = await call('/settings', {
  method: 'POST',
  body: { resolutions: [{ id: 'hd', label: '16:9 · 2048', size: '2048x1152', model: '' }, { label: '4K', size: '3840x2160', model: 'gpt-image-2pro-4k' }] },
})
assert.equal(preset.status, 200)
assert.equal(preset.payload.settings.resolutions.length, 2)
assert.equal(preset.payload.settings.resolutions[1].label, '4K')
console.log('✓ 设置接口（开关 / 队列顺序 / 分辨率预设校验）')

/* ------------------------------------------------- 视频参考图（假中转，不花钱） */

/**
 * 中转的视频接口只认公网 URL，而且不同模型字段还不一样：
 * 这里起一个假中转，验证「本地图先传图床 → 再按模型拼请求体」这条链路。
 */
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
// 放在 outputDir 下面，跟着开头那次 rm 一起清掉，免得上一次的 settings.json 影响判断
const relayDir = path.join(outputDir, 'relay')
await mkdir(path.join(relayDir, '2026-01-01'), { recursive: true })
await writeFile(path.join(relayDir, '2026-01-01', 'ref.png'), Buffer.from(PNG_1PX, 'base64'))

const seen = { uploads: [], creates: [], edits: [], queries: 0 }
const relayServer = createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const url = req.url ?? ''
    const json = (value) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (url.startsWith('/api/user/self')) {
      json({ success: true, data: { id: 7, username: 'tester' } })
      return
    }
    // 公开的模型文档：插件要从这里抠时长 / 需不需要图 / 分辨率
    if (url.startsWith('/api/docs')) {
      json({
        success: true,
        data: {
          models: {
            'minimax-h3': {
              category: 'video',
              displayName: '海螺 H3',
              description: '分辨率：720p，画面比例：9:16、16:9，支持9图；（参数至少包含一张图片）3音频，5~15秒。',
              requestParams: [
                { name: 'prompt', required: true, description: '≤ 7000字，支持@资源引用' },
                { name: 'duration', required: true, description: ' 5 - 15 秒整数' },
                { name: 'images', required: true, description: '图片URL数组，数量 ≤ 9 张，单图大小 ≤ 20 MB，必须至少上传一张图片' },
                { name: 'orientation', required: true, description: 'landscape（16:9横屏)、portrait（9:16竖屏）' },
              ],
            },
            'sd-2.5-480': {
              category: 'video',
              displayName: 'Seedance 2.5 480p',
              description: '此模型支持最长生成30s，分辨率480P，按秒计费',
              requestParams: [
                { name: 'prompt', required: true, description: '≤ 10000 字，如有上传素材，必须@引用' },
                { name: 'duration', required: true, description: ' 生成视频时长，可选 4 - 30 秒整数' },
                { name: 'images', required: false, description: '图片URL数组，数量 ≤ 30 张，总大小 ≤ 30 MB' },
                { name: 'videos', required: false, description: '视频URL数组，数量 ≤ 10 条，单视频分辨率 720 px - 2160 px，时长 3 - 10 秒，总时长 ≤15 秒' },
              ],
            },
            'sd-2-fast-480': {
              category: 'video',
              displayName: 'Seedance 2.0 fast 480p',
              description: '支持图像、视频、音频多种模态作为参考输入生成视频',
              errorTips: ['素材上限 9 图片 + 3 视频 + 3 音频（如果上传了视频，必须上传至少 1 张图片）'],
              requestParams: [
                { name: 'duration', required: true, description: ' 生成视频时长，可选 5 - 15 秒整数' },
                { name: 'images', required: false, description: '图片URL数组，数量 ≤ 9 张' },
                { name: 'videos', required: false, description: '视频URL数组，数量 ≤ 3 条，单视频时长 3 - 10 秒' },
              ],
            },
            'wan-3.0-1080': {
              category: 'video',
              displayName: '万相 3.0',
              requestParams: [
                { name: 'prompt', required: true, description: '≤ 5000 字' },
                { name: 'duration', required: true, description: ' 生成视频时长，可选 2 - 30 秒整数' },
                { name: 'images', required: false, description: '图片URL数组，数量 ≤ 10 张' },
                { name: 'videos', required: false, description: '视频URL数组，数量 ≤ 5 条，单视频时长 3 - 10 秒' },
              ],
            },
            'Doubao-Seedance-2.5': {
              category: 'video',
              displayName: 'Seedance 2.5 多模态',
              requestParams: [
                { name: 'content', required: true, description: '上传素材必须@引用(参考@image1、@video1、@audio1)' },
                { name: 'duration', required: false, description: '生成视频时长，可选 4～15 整数 或 -1 自动' },
                { name: 'resolution', required: false, description: '分辨率，可选 480p、720p、1080p' },
                { name: 'content[].video_url', required: false, description: '视频项，数量≤10条，单条2-15秒，总时长≤15秒' },
              ],
            },
            'Sora2': {
              category: 'video',
              displayName: 'Sora 2',
              requestParams: [
                { name: 'prompt', required: true, description: '≤10000字' },
                { name: 'duration', required: true, description: '仅支持4,8,12（秒）' },
                { name: 'videos', required: false, description: '不支持（请勿传入）' },
              ],
              errorTips: ['传入视频参考，请求参数携带 videos 字段，会导致请求报错'],
            },
            // 图片模型的文档条目故意和我们的模型名不一致，验证不会乱套
            'gpt-image-2.5-flare': { category: 'image', displayName: 'GPT Image 2.5', requestParams: [] },
          },
        },
      })
      return
    }
    if (url.startsWith('/pg/creative-center/image-upload')) {
      seen.uploads.push({ auth: req.headers.authorization ?? '', user: req.headers['new-api-user'] ?? '', bytes: body.byteLength })
      json({ success: true, data: { url: `https://cdn.example.com/ref-${seen.uploads.length}.png` } })
      return
    }
    if (url.startsWith('/v1/video/create')) {
      const payload = JSON.parse(body.toString('utf8'))
      // 用来验证「中转说不能并发」：带「限流」的提示词第一次回 429，之后正常
      if (String(payload.prompt ?? '').includes('限流') && Number(seen.throttleLeft ?? 0) > 0) {
        seen.throttleLeft -= 1
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Rate limit exceeded', type: 'rate_limit' } }))
        return
      }
      seen.creates.push(payload)
      json({ id: `task-${seen.creates.length}` })
      return
    }
    if (url.startsWith('/v1/video/query')) {
      seen.queries += 1
      json({ data: { id: 'task', status: 'completed', result_url: `${relayOrigin}/media/out.mp4` } })
      return
    }
    if (url.startsWith('/media/out.mp4')) {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      res.end(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42', 'ascii'), Buffer.alloc(64, 1)]))
      return
    }
    // 参考图节点：贴的公网链接要能下载回来（下面用它验证「链接先落盘」）
    if (url.startsWith('/media/ref.png')) {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from(PNG_1PX, 'base64'))
      return
    }
    // 图生图（multipart）：参考图必须真的塞进请求体
    if (url.startsWith('/v1/images/edits')) {
      seen.edits.push({ bytes: body.byteLength, hasPng: body.includes(Buffer.from(PNG_1PX, 'base64').subarray(1, 8)) })
      json({ created: 1, data: [{ b64_json: Buffer.from(PNG_1PX, 'base64').toString('base64') }] })
      return
    }
    res.writeHead(404).end('no')
  })
})
await new Promise((resolve) => relayServer.listen(0, '127.0.0.1', resolve))
const relayOrigin = `http://127.0.0.1:${relayServer.address().port}`

const relayRegistrations = []
const toolSpecs = new Map()
// 假 fileReferences：@ 菜单的原始候选，插件应该把素材并到它前面
const fakeFileReferences = {
  list: async () => [{ path: 'src/app.ts', kind: 'file' }],
}
apply({
  logger: ctx.logger,
  effect: ctx.effect,
  inject(names, callback) {
    if (names.includes('credentials')) callback({ credentials: { resolve: async () => ({ value: 'sk-test', source: 'credentials' }) } })
    if (names.includes('fileReferences')) callback({ fileReferences: fakeFileReferences })
    if (names.includes('tools')) {
      callback({
        tools: {
          register(spec) {
            toolSpecs.set(spec.name, spec)
            return () => { toolSpecs.delete(spec.name) }
          },
        },
      })
    }
    if (names.includes('webServer')) {
      callback({
        webServer: {
          register(spec) {
            relayRegistrations.push(spec)
            return () => {}
          },
        },
        effect: ctx.effect,
      })
    }
  },
}, {
  baseUrl: `${relayOrigin}/v1`,
  apiKeyEnv: 'OPENAI_API_KEY',
  outputDir: relayDir,
  maxConcurrent: 8,
  // 别让「识别模型约束」的兜底 LLM 真的去打网络：这个环境变量不存在，会直接跳过
  optimizer: { apiKeyEnv: 'HFSY_TEST_NO_SUCH_KEY', baseUrl: 'http://127.0.0.1:9/v1' },
})

const relayRoute = relayRegistrations[0]
const relayServer2 = createServer((req, res) => {
  if (!req.url?.startsWith(relayRoute.path)) {
    res.writeHead(404).end('no')
    return
  }
  void relayRoute.handler(req, res)
})
await new Promise((resolve) => relayServer2.listen(0, '127.0.0.1', resolve))
const relayBase = `http://127.0.0.1:${relayServer2.address().port}${relayRoute.path}`
const relayCall = async (suffix, options = {}) => {
  const init = { method: options.method ?? 'GET', headers: {} }
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }
  const response = await fetch(`${relayBase}${suffix}`, init)
  return { status: response.status, payload: JSON.parse(await response.text()) }
}

const waitFor = async (predicate, label) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`等不到${label}`)
}

/* 没配令牌时，视频带本地参考图要直接拒掉，而不是提交后才炸 */
const noToken = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2.5-480', prompt: '猫眨眼', refs: ['2026-01-01/ref.png'], duration: 4, resolution: '480p' },
})
assert.equal(noToken.status, 400)
assert.match(noToken.payload.error, /公网 URL/u)

const tokenSaved = await relayCall('/settings', { method: 'POST', body: { refHostToken: 'tok-test' } })
assert.equal(tokenSaved.status, 200)
assert.equal(tokenSaved.payload.settings.refHostToken, 'tok-test')

/* 纯文生视频不改请求体，避免影响已经跑通的路径 */
const plain = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2.5-480', prompt: '雨夜街头', duration: 4, resolution: '480p' },
})
assert.equal(plain.status, 200, JSON.stringify(plain.payload))
await waitFor(() => seen.creates.length === 1, '文生视频提交')
assert.equal(seen.creates[0].prompt, '雨夜街头')
assert.equal(seen.creates[0].content, undefined, '没有参考图时不该带 content[]')

/* 豆包 Seedance：content[] + image_url，提示词里自动补 @image1 */
const seedance = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2.5-480', prompt: '让猫轻轻眨眼', refs: ['2026-01-01/ref.png'], duration: 4, resolution: '480p' },
})
assert.equal(seedance.status, 200, JSON.stringify(seedance.payload))
await waitFor(() => seen.creates.length === 2, '视频提交')
assert.equal(seen.uploads.length, 1, '本地参考图应先上传图床')
assert.match(seen.uploads[0].auth, /^Bearer tok-test$/u)
assert.equal(seen.uploads[0].user, '7', '图床要带 New-API-User（自动从 /api/user/self 取）')
const seedanceBody = seen.creates[1]
assert.equal(seedanceBody.model, 'sd-2.5-480')
assert.equal(seedanceBody.resolution, '480p')
assert.equal(seedanceBody.duration, 4)
assert.equal(seedanceBody.content[0].type, 'text')
assert.match(seedanceBody.content[0].text, /@image1/u)
const imageItem = seedanceBody.content.find((item) => item.type === 'image_url')
assert.equal(imageItem.image_url.url, 'https://cdn.example.com/ref-1.png')
assert.equal(imageItem.role, 'reference_image')

/* 万相 / 海螺：prompt + images[]，横竖屏必填 */
const wan = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'wan-3.0-480', prompt: '猫眨眼', refs: ['2026-01-01/ref.png'], duration: 5, resolution: '480p' },
})
assert.equal(wan.status, 200, JSON.stringify(wan.payload))
await waitFor(() => seen.creates.length === 3, '万相提交')
const wanBody = seen.creates[2]
assert.deepEqual(wanBody.images, ['https://cdn.example.com/ref-2.png'])
assert.equal(wanBody.orientation, 'landscape')
assert.equal(wanBody.duration, '5', '万相的 duration 要字符串')

/* 已经是公网链接的参考图直接透传，不再上传 */
const direct = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'minimax-h3', prompt: '猫眨眼', refs: ['https://cdn.example.com/direct.png'], duration: 5, resolution: '720p' },
})
assert.equal(direct.status, 200, JSON.stringify(direct.payload))
await waitFor(() => seen.creates.length === 4, '海螺提交')
assert.deepEqual(seen.creates[3].images, ['https://cdn.example.com/direct.png'])
assert.equal(seen.uploads.length, 2, '公网链接不该再上传')

/* ---------------------------------------------- 参考视频：能力表 + 按模型拦 */

// 并发上限是 4（config 里夹到 1~4）：前面几个视频任务还在轮询，先等它们收尾再往下提交
for (let attempt = 0; attempt < 300; attempt += 1) {
  if ((await relayCall('/state')).payload.running === 0) break
  await new Promise((resolve) => setTimeout(resolve, 100))
}

const capsState = await relayCall('/state')
const caps = capsState.payload.limits.videoCaps
assert.ok(caps !== undefined, '/state 要下发 videoCaps（页面靠它决定连线能不能接）')
assert.equal(caps['sd-2.5-480'].videos.max, 10, 'sd-2.5 文档写「视频URL数组，数量 ≤ 10 条」')
assert.equal(caps['sd-2-fast-480'].videos.max, 3, 'sd-2-fast 最多 3 条参考视频')
assert.equal(caps['wan-3.0-480'].videos.max, 5, 'wan-3.0-480 要对到 wan-3.0-1080 的文档')
assert.equal(caps['minimax-h3'].videos.max, 0, '海螺没有 videos 参数：一条都不许')
assert.equal(caps['sd-2-fast-480'].images.max, 9)

/* 海螺不吃参考视频：提交前就拒掉，别等中转报错 */
const noVideos = await relayCall('/generate', {
  method: 'POST',
  body: {
    kind: 'video', model: 'minimax-h3', prompt: '猫眨眼', duration: 5, resolution: '720p',
    refs: ['https://cdn.example.com/a.png'], videos: ['https://cdn.example.com/a.mp4'],
  },
})
assert.equal(noVideos.status, 400, JSON.stringify(noVideos.payload))
assert.match(noVideos.payload.error, /不支持参考视频/u)

/* sd-2 系：传了参考视频必须配一张图 */
const videoNoImage = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2-fast-480', prompt: '接着上一镜', duration: 5, resolution: '480p', videos: ['https://cdn.example.com/a.mp4'] },
})
assert.equal(videoNoImage.status, 400, JSON.stringify(videoNoImage.payload))
assert.match(videoNoImage.payload.error, /参考图/u)

/* sd-2.5 走 content[]：参考视频是 content[].video_url + role=reference_video */
const withVideo = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2.5-480', prompt: '接着上一镜拍', duration: 6, resolution: '480p', videos: ['https://cdn.example.com/a.mp4'] },
})
assert.equal(withVideo.status, 200, JSON.stringify(withVideo.payload))
await waitFor(() => seen.creates.length === 5, '参考视频提交')
const videoItem = seen.creates[4].content.find((item) => item.type === 'video_url')
assert.ok(videoItem, `Seedance 系的参考视频要进 content[]：${JSON.stringify(seen.creates[4])}`)
assert.equal(videoItem.video_url.url, 'https://cdn.example.com/a.mp4')
assert.equal(videoItem.role, 'reference_video')
assert.match(seen.creates[4].content[0].text, /@video1/u, '提示词要自动补 @video1')

/* 万相走 videos[]：和 images 并列 */
const wanVideo = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'wan-3.0-480', prompt: '照着这段运镜', duration: 5, resolution: '480p', videos: ['https://cdn.example.com/a.mp4'] },
})
assert.equal(wanVideo.status, 200, JSON.stringify(wanVideo.payload))
await waitFor(() => seen.creates.length === 6, '万相参考视频提交')
assert.deepEqual(seen.creates[5].videos, ['https://cdn.example.com/a.mp4'], '万相走 videos[]')
assert.match(seen.creates[5].prompt, /@(视频|video)1/u, '提示词里要 @ 引用这段参考视频')

/* 本地视频：先传图床换公网链接，再进 videos[] */
await writeFile(path.join(relayDir, '2026-01-01', 'clip.mp4'), Buffer.concat([
  Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42', 'ascii'), Buffer.alloc(64, 1),
]))
const localVideo = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'wan-3.0-480', prompt: '照着这段运镜', duration: 5, resolution: '480p', videos: ['2026-01-01/clip.mp4'] },
})
assert.equal(localVideo.status, 200, JSON.stringify(localVideo.payload))
await waitFor(() => seen.creates.length === 7, '本地参考视频提交')
assert.equal(seen.uploads.length, 3, '本地视频也要先上传图床')
assert.match(seen.creates[6].videos[0], /^https:\/\/cdn\.example\.com\//u, '传完要换成公网链接')
console.log('✓ 参考视频：能力表按文档解析，海螺直接拒、sd-2 必须配图、Seedance 走 content[]、万相走 videos[]、本地片先传图床')

// 四个任务都跑完（轮询 + 下载）再动历史，免得读到空的
await waitFor(() => seen.queries >= 4, '视频任务收尾')
await new Promise((resolve) => setTimeout(resolve, 600))

/* 项目 / 子目录：画廊分组用的逻辑目录（不搬文件） */
const libState = await relayCall('/state')
const anyEntry = libState.payload.history[0]
assert.ok(anyEntry, '假中转那边应该有历史条目')
assert.equal(anyEntry.project, '', '工作台里提交的归到空项目')

const madeFolder = await relayCall('/library/folder', { method: 'POST', body: { project: '', action: 'create', name: '角色' } })
assert.equal(madeFolder.status, 200, JSON.stringify(madeFolder.payload))
assert.deepEqual(madeFolder.payload.folders[''], ['角色'])

const moved = await relayCall('/library/move', { method: 'POST', body: { ids: [anyEntry.id], folder: '角色' } })
assert.equal(moved.status, 200, JSON.stringify(moved.payload))
assert.equal(moved.payload.moved, 1)
assert.equal((await relayCall('/state')).payload.history.find((item) => item.id === anyEntry.id).folder, '角色')

const renamed = await relayCall('/library/folder', { method: 'POST', body: { project: '', action: 'rename', name: '角色', next: '主角' } })
assert.equal(renamed.status, 200, JSON.stringify(renamed.payload))
assert.deepEqual(renamed.payload.folders[''], ['主角'])
assert.equal((await relayCall('/state')).payload.history.find((item) => item.id === anyEntry.id).folder, '主角', '改名要同步到条目')

const dropped = await relayCall('/library/folder', { method: 'POST', body: { project: '', action: 'delete', name: '主角' } })
assert.equal(dropped.status, 200)
assert.equal((await relayCall('/state')).payload.history.find((item) => item.id === anyEntry.id).folder, '', '删子目录要把条目退回未分类')

const emptyMove = await relayCall('/library/move', { method: 'POST', body: { ids: [], folder: 'x' } })
assert.equal(emptyMove.status, 400)
console.log('✓ 项目子目录：建 / 归档 / 改名 / 删除都会同步到历史条目')

/* 工具调用：项目归属取会话工作目录，folder 直接落在条目上 */
const videoTool = [...toolSpecs.values()].find((spec) => /video/u.test(spec.name))
assert.ok(videoTool, `视频工具应注册成功：${[...toolSpecs.keys()].join(',')}`)
const toolResult = await videoTool.execute(
  { prompt: 'a cat walking on grass', folder: '角色', duration: 5 },
  { agent: { session: { header: { cwd: 'D:/work/a' } } }, signal: new AbortController().signal },
)
assert.ok(typeof toolResult.rel === 'string' && toolResult.rel !== '', '工具应返回落盘路径')
const toolEntry = (await relayCall('/state')).payload.history.find((item) => item.rel === toolResult.rel)
assert.ok(toolEntry, '工具产物要进历史')
assert.equal(toolEntry.project, 'D:/work/a', '项目应取会话工作目录')
assert.equal(toolEntry.folder, '角色', 'folder 参数要落在条目上')
console.log('✓ 工具调用按会话工作目录归项目，folder 参数归档')

/* 画布模板 + 画布工具：对话里能直接产出一条流程，客户端能「从模板新建」 */
const canvasTool = [...toolSpecs.values()].find((spec) => /canvas/u.test(spec.name))
assert.ok(canvasTool, `画布工具应注册成功：${[...toolSpecs.keys()].join(',')}`)

const emptyTemplates = (await relayCall('/canvases')).payload
assert.deepEqual(emptyTemplates.items, [], '一开始不该有模板')

const madeTemplate = await canvasTool.execute({
  name: '文生图 → 4K',
  nodes: [
    { id: 'n1', type: 'text', x: 0, y: 0, text: '一只橘猫' },
    { id: 'n2', type: 'generator', x: 420, y: 0, hfsy: { kind: 'image', prompt: '一只橘猫', jobId: 'job-old', output: { rel: 'x.png' } } },
    { id: 'n3', type: 'generator', x: 840, y: 0, hfsy: { kind: 'image', model: 'gpt-image-2pro-4k' } },
  ],
  edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n9', to: 'n2' }],
}, { signal: new AbortController().signal })
assert.equal(madeTemplate.nodes, 3)
assert.equal(madeTemplate.edges, 2, '指向不存在节点的连线要丢掉')
assert.match(madeTemplate.hint, /从模板新建/u)

const savedTemplates = (await relayCall('/canvases')).payload.items
assert.equal(savedTemplates.length, 1)
assert.equal(savedTemplates[0].name, '文生图 → 4K')
assert.equal(savedTemplates[0].nodes.length, 3)
assert.equal(savedTemplates[0].nodes[1].hfsy.jobId, undefined, '模板不能带跑过的任务 id')
assert.equal(savedTemplates[0].nodes[1].hfsy.output, undefined, '模板不能带产出')
assert.equal(savedTemplates[0].nodes[2].hfsy.model, 'gpt-image-2pro-4k', '参数要留下')
assert.ok((await relayCall('/state')).payload.canvases.length === 1, '/state 也要带模板列表')
assert.ok((await readFile(path.join(relayDir, 'canvases.json'), 'utf8')).includes('文生图'), '模板要落盘')

// 手动存一份 + 删除
const manual = await relayCall('/canvases', { method: 'POST', body: { action: 'save', name: '手动存的', doc: { nodes: [{ id: 'a', type: 'text', x: 0, y: 0, text: 'hi' }], edges: [] } } })
assert.equal(manual.payload.ok, true)
assert.equal(manual.payload.items.length, 2)
const removedTemplate = await relayCall('/canvases', { method: 'POST', body: { action: 'delete', id: manual.payload.item.id } })
assert.equal(removedTemplate.payload.items.length, 1)
console.log('✓ 画布模板：工具直接写、手动存、删除，运行态字段不进模板')

/* @ 菜单里的指令卡：@生图 / @生视频 / @画布 */
const refs = await fakeFileReferences.list(undefined, '')
const cardNames = refs.map((item) => item.path.split('/').pop())
assert.ok(cardNames.includes('生图.md'), `@ 菜单要有生图指令卡：${cardNames.join(',')}`)
assert.ok(cardNames.includes('生视频.md'))
assert.ok(cardNames.includes('画布.md'))
const canvasCard = await readFile(path.join(relayDir, '指令', '画布.md'), 'utf8')
assert.match(canvasCard, /hfsy_canvas/u, '画布指令卡要写清工具名')
assert.match(await readFile(path.join(relayDir, '指令', '生图.md'), 'utf8'), /generate_image/u)
assert.match(await readFile(path.join(relayDir, '指令', '生视频.md'), 'utf8'), /generate_video/u)
console.log('✓ @ 生图 / @ 生视频 / @ 画布 指令卡已落盘并出现在 @ 菜单')

/* 素材分类 + @ 菜单：收藏的东西要能在对话里 @ 出来 */
const added = await relayCall('/favorites/add', { method: 'POST', body: { rel: toolResult.rel, name: '小红', type: 'character' } })
assert.equal(added.status, 200, JSON.stringify(added.payload))
assert.equal(added.payload.favorite.type, 'character', '收藏时可以带分类')

const retyped = await relayCall('/favorites/set', { method: 'POST', body: { id: added.payload.favorite.id, type: 'prop' } })
assert.equal(retyped.status, 200, JSON.stringify(retyped.payload))
assert.equal(retyped.payload.favorite.type, 'prop', '分类可以改')

const badType = await relayCall('/favorites/set', { method: 'POST', body: { id: added.payload.favorite.id, type: 'nope' } })
assert.equal(badType.payload.favorite.type, 'other', '非法分类退回 other')

await relayCall('/favorites/set', { method: 'POST', body: { id: added.payload.favorite.id, type: 'character' } })

const mentionAll = await fakeFileReferences.list({}, '小红', new AbortController().signal)
assert.equal(mentionAll[0].kind, 'file')
assert.ok(mentionAll[0].path.includes('/library/角色/'), `素材应指向 library 链接：${JSON.stringify(mentionAll)}`)
assert.ok(mentionAll[0].path.endsWith('/小红.mp4'), `链接要用素材名：${mentionAll[0].path}`)
assert.ok(mentionAll[0].path.includes('/'), '@ 候选路径要用正斜杠')
assert.equal(mentionAll[1].path, 'src/app.ts', '原有工作目录候选不能被吃掉')
assert.ok((await stat(path.join(relayDir, 'library', '角色', '小红.mp4'))).isFile(), '链接要真的落到磁盘上')
const staleLink = await stat(path.join(relayDir, 'library', '道具', '小红.mp4')).then(() => true, () => false)
assert.equal(staleLink, false, '改分类要把旧链接删掉')

const mentionMiss = await fakeFileReferences.list({}, 'zzz-nothing', new AbortController().signal)
assert.deepEqual(mentionMiss, [{ path: 'src/app.ts', kind: 'file' }], '搜不到素材时只剩原候选')

const persisted = JSON.parse(await readFile(path.join(relayDir, 'favorites.json'), 'utf8'))
assert.equal(persisted.items[0].type, 'character', '分类要落盘')
console.log('✓ 素材分类可改可落盘；@ 菜单里素材排在前面，原候选不丢')

/* 时长区间按模型夹：海螺 5~15、豆包 4~30 / 5~15、万相 2~30 */
const stateLimits = (await relayCall('/state')).payload.limits
assert.deepEqual(stateLimits.videoDuration['minimax-h3'], { min: 5, max: 15 }, '海螺时长区间要发给页面')
assert.deepEqual(stateLimits.videoDuration['sd-2.5-480'], { min: 4, max: 30 }, 'sd-2.5 文档写的是 4~30')
assert.deepEqual(stateLimits.videoDuration['sd-2-fast-480'], { min: 5, max: 15 }, 'sd-2-fast 文档写的是 5~15')
assert.deepEqual(stateLimits.videoDuration['wan-3.0-480'], { min: 2, max: 30 })
assert.deepEqual(stateLimits.videoNeedsImage, ['minimax-h3'], '海螺是图生视频，界面要能提示')

/* 约束来自中转文档（/api/docs），不是代码里写死的模型名 */
const specs = (await relayCall('/specs/refresh', { method: 'POST' })).payload.specs
assert.ok(specs.models['minimax-h3'] !== undefined, `文档里该认出 minimax-h3：${JSON.stringify(specs)}`)
assert.deepEqual(specs.models['minimax-h3'].duration, { min: 5, max: 15 })
assert.deepEqual(specs.models['minimax-h3'].images, { min: 1, max: 9 }, '「数量 ≤ 9 张 + 必须至少一张」要解析出来')
assert.equal(specs.models['minimax-h3'].promptMax, 7000, '「≤ 7000字」要解析出来')
assert.deepEqual(specs.models['minimax-h3'].resolutions, ['720p'], '名字里没有分辨率就从描述/参数取')
assert.deepEqual(specs.models['sd-2.5-480'].resolutions, ['480p'], '480 的模型只能出 480p')
assert.deepEqual(specs.models['sd-2.5-480'].images, { min: 0, max: 30 })
assert.deepEqual(specs.models['wan-3.0-480'].duration, { min: 2, max: 30 }, 'wan-3.0-480 要对到文档的 wan-3.0-1080')
assert.equal(specs.models['wan-3.0-480'].images.max, 10)
assert.equal(specs.models['gpt-image-2'], undefined, '图片模型只认同名条目，不能把 2.5-flare 的约束套到 gpt-image-2 上')
assert.ok((await relayCall('/state')).payload.specs.models['minimax-h3'] !== undefined, '/state 也要带上约束')
console.log('✓ 模型约束从中转文档抠出来：时长 / 需几张图 / 分辨率 / 提示词上限')

const noImage = await relayCall('/generate', { method: 'POST', body: { kind: 'video', model: 'minimax-h3', prompt: '兔子跳舞', duration: 6, resolution: '720p' } })
assert.equal(noImage.status, 400, JSON.stringify(noImage.payload))
assert.match(noImage.payload.error, /参考图/u, '海螺没图要直接说清楚')

const clamped = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'minimax-h3', prompt: '兔子跳舞', duration: 4, resolution: '720p', refs: [toolResult.rel] },
})
assert.equal(clamped.status, 200, JSON.stringify(clamped.payload))
assert.equal(clamped.payload.job.duration, 5, '海螺 4s 要夹到 5s 下限')
await relayCall(`/jobs/${clamped.payload.job.id}`, { method: 'POST', body: {} })

const tooLong = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2-fast-480', prompt: '雨夜霓虹', duration: 30, resolution: '480p' },
})
assert.equal(tooLong.payload.job.duration, 15, 'sd-2-fast 文档上限 15s')
await relayCall(`/jobs/${tooLong.payload.job.id}`, { method: 'POST', body: {} })

const longOk = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'video', model: 'sd-2.5-480', prompt: '雨夜霓虹', duration: 30, resolution: '480p' },
})
assert.equal(longOk.payload.job.duration, 30, 'sd-2.5 文档写的是 4~30，30s 不该被夹')
await relayCall(`/jobs/${longOk.payload.job.id}`, { method: 'POST', body: {} })
console.log('✓ 视频时长按模型区间夹紧（海螺 5~15 / sd-2-fast 5~15 / sd-2.5 4~30 / 万相 2~30），海螺没图直接 400')

/* ---------------------------------------------------- 多分镜融合（本机 ffmpeg） */

const shortMerge = await relayCall('/merge', { method: 'POST', body: { rels: ['2026-01-01/clip.mp4'] } })
assert.equal(shortMerge.status, 400, JSON.stringify(shortMerge.payload))
assert.match(shortMerge.payload.error, /至少/u, '少于两条分镜不该开跑')

const missingClip = await relayCall('/merge', { method: 'POST', body: { rels: ['2026-01-01/clip.mp4', '2026-01-01/nope.mp4'] } })
assert.equal(missingClip.status, 400, '文件不存在要直接说清楚')

const runFfmpeg = promisify(execFile)
const hasFfmpeg = await runFfmpeg('ffmpeg', ['-version'], { timeout: 10_000 }).then(() => true, () => false)
if (hasFfmpeg) {
  // 造两段 1s 的纯色片当分镜，再让插件把它们拼成一条
  for (const [name, color] of [['shot-a.mp4', 'red'], ['shot-b.mp4', 'green']]) {
    await runFfmpeg('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x120:d=1`,
      '-pix_fmt', 'yuv420p', path.join(relayDir, '2026-01-01', name),
    ], { timeout: 60_000 })
  }
  const merged = await relayCall('/merge', {
    method: 'POST',
    body: { rels: ['2026-01-01/shot-a.mp4', '2026-01-01/shot-b.mp4'] },
  })
  assert.equal(merged.status, 200, JSON.stringify(merged.payload))
  const mergedEntry = merged.payload.entry
  assert.match(mergedEntry.rel, /merge/u)
  assert.equal(mergedEntry.kind, 'video')
  assert.ok((await stat(path.join(relayDir, mergedEntry.rel))).size > 0, '合并结果要真落盘')
  const mergedState = await relayCall('/state')
  assert.equal(mergedState.payload.history[0].id, mergedEntry.id, '合并结果要进历史，页面才能摆到画布上')
  console.log('✓ 多分镜融合：ffmpeg 拼接两段 → 落盘 + 进历史')

  /* 带转场的合成：两段都没有音轨，内部要补静音轨，否则 acrossfade 会炸 */
  const faded = await relayCall('/merge', {
    method: 'POST',
    body: {
      rels: ['2026-01-01/shot-a.mp4', '2026-01-01/shot-b.mp4'],
      transition: 'fade',
      cross: 0.5,
      resolution: '720p',
    },
  })
  assert.equal(faded.status, 200, JSON.stringify(faded.payload))
  const fadedEntry = faded.payload.entry
  assert.equal(fadedEntry.transition, 'fade', '要记住用了哪种转场')
  assert.ok(Math.abs(fadedEntry.duration - 1.5) < 0.2, `两段 1s + 0.5s 交叠应约 1.5s，实际 ${fadedEntry.duration}`)
  const fadedFile = path.join(relayDir, fadedEntry.rel)
  assert.ok((await stat(fadedFile)).size > 0, '转场合成结果要真落盘')
  const fadedProbe = await runFfmpeg('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0', fadedFile,
  ], { timeout: 30_000 })
  const fadedSize = fadedProbe.stdout.trim().split(',')
  assert.equal(Number(fadedSize[1]), 720, `720p 输出的短边应是 720，实际 ${fadedProbe.stdout.trim()}`)
  // 尺寸要带回条目：界面靠它预留输出位 / 显示画幅，不能是 0
  assert.equal(Number(fadedEntry.width), Number(fadedSize[0]), `条目要记宽：${JSON.stringify(fadedEntry)}`)
  assert.equal(Number(fadedEntry.height), Number(fadedSize[1]), '条目要记高')
  console.log('✓ 视频合成转场：xfade + acrossfade（无音轨自动补静音）→ 720p 落盘')

  /* /file 要支持 Range：8K 视频一百多 MB，播放器靠 206 分段读 moov / 拖时间轴 */
  const fileUrl = `${relayBase}/file?rel=${encodeURIComponent(fadedEntry.rel)}`
  const ranged = await fetch(fileUrl, { headers: { range: 'bytes=0-1023' } })
  assert.equal(ranged.status, 206, '/file 没有 Range 支持的话大视频预览出不来画面')
  assert.equal(ranged.headers.get('accept-ranges'), 'bytes')
  assert.match(String(ranged.headers.get('content-range')), /^bytes 0-1023\/\d+$/u, 'content-range 要写清区间和总长')
  assert.equal((await ranged.arrayBuffer()).byteLength, 1024, '分段长度要对')
  const beyond = await fetch(fileUrl, { headers: { range: 'bytes=999999999-' } })
  assert.equal(beyond.status, 416, '越界要回 416')
  const whole = await fetch(fileUrl)
  assert.equal(whole.status, 200, '不带 Range 还是整段给')
  assert.ok((await whole.arrayBuffer()).byteLength > 1024)
  console.log('✓ /file 支持 Range：206 分段 / 416 越界 / 无 Range 整段')

  /* 三段链式衔接：offset 要按「已合成时间轴」累加，链错会直接报错或时长不对 */
  await runFfmpeg('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:d=1',
    '-pix_fmt', 'yuv420p', path.join(relayDir, '2026-01-01', 'shot-c.mp4'),
  ], { timeout: 60_000 })
  const tripled = await relayCall('/merge', {
    method: 'POST',
    body: {
      rels: ['2026-01-01/shot-a.mp4', '2026-01-01/shot-b.mp4', '2026-01-01/shot-c.mp4'],
      transition: 'dissolve',
      cross: 0.3,
    },
  })
  assert.equal(tripled.status, 200, JSON.stringify(tripled.payload))
  assert.ok(Math.abs(tripled.payload.entry.duration - 2.4) < 0.3, `三段 1s + 2×0.3s 交叠应约 2.4s，实际 ${tripled.payload.entry.duration}`)
  console.log('✓ 视频合成：三段链式 offset 正确（3s - 2×0.3s ≈ 2.4s）')
} else {
  console.log('· 本机没装 ffmpeg，跳过多分镜融合的真实拼接')
}

/* ---------------------------------------------------- 工具节点：4K / 插帧 / 抠图 / 拆分 */

const badTool = await relayCall('/tool', { method: 'POST', body: { tool: 'nope', rel: '2026-01-01/ref.png' } })
assert.equal(badTool.status, 400, '未知工具要拒')
assert.match(badTool.payload.error, /未知工具/u)

// 没接的能力要明确拒绝，不能假装能跑
const spineTool = await relayCall('/tool', { method: 'POST', body: { tool: 'spine', mode: 'ai', rel: '2026-01-01/ref.png', prompt: '拆一下' } })
assert.equal(spineTool.status, 400, JSON.stringify(spineTool.payload))
assert.match(spineTool.payload.error, /还没接/u, 'Spine 拆分要说明为什么跑不了')

const aiUpscale = await relayCall('/tool', { method: 'POST', body: { tool: 'upscale4k', mode: 'ai', rel: '2026-01-01/ref.png' } })
assert.equal(aiUpscale.status, 400, 'AI 超分没接，要明确拒绝')
assert.match(aiUpscale.payload.error, /还没接/u)

const noInput = await relayCall('/tool', { method: 'POST', body: { tool: 'upscale4k', rel: '' } })
assert.equal(noInput.status, 400)
assert.match(noInput.payload.error, /还没接素材/u, '没接素材要说清楚')

const missingInput = await relayCall('/tool', { method: 'POST', body: { tool: 'upscale4k', rel: '2026-01-01/nope.png' } })
assert.equal(missingInput.status, 400)
assert.match(missingInput.payload.error, /不存在/u)

const hasPython = await runFfmpeg('python', ['-V'], { timeout: 20_000 }).then(() => true, () => false)
if (hasFfmpeg && hasPython) {
  // 4K 增强：按长边放大（长边取小一点，测试快）
  const upscaled = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'upscale4k', mode: 'py', rel: '2026-01-01/ref.png', params: { longSide: 256 } },
  })
  assert.equal(upscaled.status, 200, JSON.stringify(upscaled.payload))
  assert.equal(upscaled.payload.entry.width, 256, '应按长边 256 放大')
  assert.equal(upscaled.payload.entry.height, 256, '1:1 的图放大后还是 1:1')
  assert.ok((await stat(path.join(relayDir, upscaled.payload.entry.rel))).size > 0, '4K 结果要真落盘')
  assert.equal(upscaled.payload.entry.tool, 'upscale4k')

  // 插帧：24fps → 30fps，帧数要变多
  await runFfmpeg('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=24:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(relayDir, '2026-01-01', 'interp-src.mp4'),
  ], { timeout: 60_000 })
  const interpolated = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'interp', mode: 'py', rel: '2026-01-01/interp-src.mp4', params: { fps: 30 } },
  })
  assert.equal(interpolated.status, 200, JSON.stringify(interpolated.payload))
  assert.equal(interpolated.payload.entry.kind, 'video')
  const interpOut = path.join(relayDir, interpolated.payload.entry.rel)
  const interpInfo = await runFfmpeg('ffmpeg', ['-i', interpOut], { timeout: 20_000 }).then((r) => r.stderr, (error) => error.stderr ?? '')
  assert.match(String(interpInfo), /30 fps/u, `插帧结果应是 30fps：${String(interpInfo).split('\n')[0]}`)

  /* 奇数宽高：libx264 + yuv420p 会直接拒收，插帧必须自己补成偶数，不能报 Conversion failed */
  await runFfmpeg('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=321x181:rate=15:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv444p', path.join(relayDir, '2026-01-01', 'interp-odd.mp4'),
  ], { timeout: 60_000 })
  const interpolatedOdd = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'interp', mode: 'py', rel: '2026-01-01/interp-odd.mp4', params: { fps: 30 } },
  })
  assert.equal(interpolatedOdd.status, 200, `奇数宽高也要能插帧：${JSON.stringify(interpolatedOdd.payload)}`)
  const oddOut = path.join(relayDir, interpolatedOdd.payload.entry.rel)
  assert.ok((await stat(oddOut)).size > 0, '奇数源也要真的产出文件')
  const oddSize = await runFfmpeg('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0', oddOut,
  ], { timeout: 30_000 })
  const [oddW, oddH] = oddSize.stdout.trim().split(',').map(Number)
  assert.equal(oddW % 2, 0, `输出宽度要补成偶数：${oddW}`)
  assert.equal(oddH % 2, 0, `输出高度要补成偶数：${oddH}`)

  /* 源帧率已经比目标高：不该白跑几分钟，要直接说清楚 */
  await runFfmpeg('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=60:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(relayDir, '2026-01-01', 'interp-60fps.mp4'),
  ], { timeout: 60_000 })
  const tooSlow = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'interp', mode: 'py', rel: '2026-01-01/interp-60fps.mp4', params: { fps: 30 } },
  })
  assert.equal(tooSlow.status, 400, '目标帧率低于源帧率应直接拒绝')
  assert.match(tooSlow.payload.error, /已经是 60fps/u, `提示要带源帧率：${tooSlow.payload.error}`)

  /*
   * 大分辨率：minterpolate 的 mci 对 7680×4388 直接 ENOMEM（Failed to configure input pad → -12），
   * 所以超过 1080p 要缩到预算内做运动估计、再放回原尺寸。用 4K 源验一遍链路。
   */
  await runFfmpeg('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc=size=3840x2160:rate=24:duration=0.25',
    '-c:v', 'libx264', '-crf', '30', '-pix_fmt', 'yuv420p', path.join(relayDir, '2026-01-01', 'interp-4k.mp4'),
  ], { timeout: 120_000 })
  const interpolatedBig = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'interp', mode: 'py', rel: '2026-01-01/interp-4k.mp4', params: { fps: 120 } },
  })
  assert.equal(interpolatedBig.status, 200, `4K 源也要能插帧：${JSON.stringify(interpolatedBig.payload)}`)
  const bigInfo = await runFfmpeg('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate', '-of', 'csv=p=0',
    path.join(relayDir, interpolatedBig.payload.entry.rel),
  ], { timeout: 30_000 })
  const [bigW, bigH, bigRate] = bigInfo.stdout.trim().split(',')
  assert.equal(Number(bigW), 3840, '输出尺寸不变：缩小只是内部步骤')
  assert.equal(Number(bigH), 2160)
  assert.match(String(bigRate), /^120\/1$/u, `输出要真是 120fps：${bigRate}`)

  /* 坏文件：报错要指向真正的原因，而不是「Conversion failed!」 */
  await writeFile(path.join(relayDir, '2026-01-01', 'broken.mp4'), Buffer.from('not a video at all'), 'utf8')
  const broken = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'interp', mode: 'py', rel: '2026-01-01/broken.mp4', params: { fps: 60 } },
  })
  assert.equal(broken.status, 400, '坏文件要失败')
  assert.doesNotMatch(broken.payload.error, /^Conversion failed!$/u, '不能只留一句 Conversion failed')
  assert.match(broken.payload.error, /Invalid data|moov|not found|Error opening/iu, `要给真正的原因：${broken.payload.error}`)

  /*
   * 后台模式：界面切页 / 切画布 / 刷新都不该打断几分钟的工具任务。
   * 请求立刻回 202 + jobId，活儿进任务表跑，跑完结果挂在 job.results 上。
   */
  const backgroundAccepted = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'upscale4k', mode: 'py', rel: '2026-01-01/ref.png', params: { longSide: 2160 }, background: true, runId: 'run-smoke-1' },
  })
  assert.equal(backgroundAccepted.status, 202, `后台提交要立刻受理：${JSON.stringify(backgroundAccepted.payload)}`)
  const toolJobId = String(backgroundAccepted.payload.jobId ?? '')
  assert.match(toolJobId, /^job-/u, `要回任务号：${toolJobId}`)
  let toolJob
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const snapshot = await relayCall('/state')
    toolJob = (snapshot.payload.jobs ?? []).find((job) => job.id === toolJobId)
    if (toolJob !== undefined && toolJob.status !== 'running' && toolJob.status !== 'queued') break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(toolJob !== undefined, '任务表里要有这个后台工具任务')
  assert.equal(toolJob.status, 'succeeded', `后台任务要跑成功：${JSON.stringify(toolJob)}`)
  assert.equal(toolJob.tool, 'upscale4k')
  assert.equal(toolJob.results.length, 1, '结果要挂在任务上，界面靠它认领')
  const toolEntry = toolJob.results[0]
  assert.equal(toolEntry.jobId, toolJobId, '历史条目要记 jobId：任务表清掉后还能按它回捞')
  assert.ok((await stat(path.join(relayDir, toolEntry.rel))).size > 0, '后台任务的产物要真的落盘')
  assert.ok(toolJob.elapsedMs > 0, '后台任务也要记耗时')
  assert.equal(toolJob.runId, 'run-smoke-1', '运行号要挂在任务上：界面靠它反查丢了响应的任务')
  assert.equal(toolEntry.runId, 'run-smoke-1', '历史条目也带运行号')

  // 抠图：rembg 出带透明通道的 PNG
  const matted = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'matte', mode: 'py', rel: upscaled.payload.entry.rel },
  })
  assert.equal(matted.status, 200, JSON.stringify(matted.payload))
  const matteBytes = await readFile(path.join(relayDir, matted.payload.entry.rel))
  assert.equal(matteBytes[25], 6, 'PNG 颜色类型 6 = RGBA，抠图必须带透明通道')

  // UI 拆分：两个色块 → 两块
  await runFfmpeg('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'color=c=white:s=240x120',
    '-vf', 'drawbox=x=10:y=10:w=40:h=40:color=red:t=fill,drawbox=x=140:y=60:w=30:h=30:color=blue:t=fill',
    '-frames:v', '1', path.join(relayDir, '2026-01-01', 'blobs.png'),
  ], { timeout: 60_000 })
  const split = await relayCall('/tool', {
    method: 'POST',
    body: { tool: 'split', mode: 'py', rel: '2026-01-01/blobs.png', params: { minArea: 100 } },
  })
  assert.equal(split.status, 200, JSON.stringify(split.payload))
  assert.equal(split.payload.entry.parts.length, 2, `应拆出两块，实际 ${JSON.stringify(split.payload.entry.parts)}`)
  for (const rel of split.payload.entry.parts) {
    assert.ok((await stat(path.join(relayDir, rel))).size > 0, `拆出来的块要落盘：${rel}`)
  }

  const toolState = await relayCall('/state')
  assert.equal(toolState.payload.history[0].id, split.payload.entry.id, '工具结果要进历史，页面才能摆到画布上')
  console.log('✓ 工具节点：4K 放大 / 插帧到 30fps / rembg 出 RGBA / 连通块拆两块，结果都落盘进历史')
} else {
  console.log('· 本机缺 ffmpeg 或 python，跳过工具节点的真实处理')
}

/* ---------------------------------------------------- 并发调度：排队而不是 429 */

/**
 * 起一个独立实例：自己的并发配置 + 自己的 HTTP 端口，共用同一个假中转。
 * 用来看「一次提交多个模型」时宿主到底同时跑几个。
 */
async function bootStudio(config) {
  const regs = []
  const toolRegs = new Map()
  apply({
    logger: ctx.logger,
    effect: ctx.effect,
    inject(names, callback) {
      if (names.includes('credentials')) callback({ credentials: { resolve: async () => ({ value: 'sk-test', source: 'credentials' }) } })
      if (names.includes('fileReferences')) callback({ fileReferences: fakeFileReferences })
      if (names.includes('tools')) {
        callback({ tools: { register(spec) { toolRegs.set(spec.name, spec); return () => {} } } })
      }
      if (names.includes('webServer')) {
        callback({ webServer: { register(spec) { regs.push(spec); return () => {} } }, effect: ctx.effect })
      }
    },
  }, config)
  const own = regs[0]
  const ownServer = createServer((req, res) => {
    if (!req.url?.startsWith(own.path)) {
      res.writeHead(404).end('no')
      return
    }
    void own.handler(req, res)
  })
  await new Promise((resolve) => ownServer.listen(0, '127.0.0.1', resolve))
  const ownBase = `http://127.0.0.1:${ownServer.address().port}${own.path}`
  return {
    async call(suffix, options = {}) {
      const init = { method: options.method ?? 'GET', headers: {} }
      if (options.body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(options.body)
      }
      const response = await fetch(`${ownBase}${suffix}`, init)
      const text = await response.text()
      return { status: response.status, payload: text === '' ? {} : JSON.parse(text) }
    },
    close: () => new Promise((resolve) => ownServer.close(resolve)),
  }
}

{
  const solo = await bootStudio({
    baseUrl: `${relayOrigin}/v1`,
    apiKeyEnv: 'OPENAI_API_KEY',
    outputDir: relayDir,
    // 只有 1 个全局槽位：第二个任务必须排队，而不是被 429 拒掉
    maxConcurrent: 1,
    videoPollMs: 2_000,
    optimizer: { apiKeyEnv: 'HFSY_TEST_NO_SUCH_KEY', baseUrl: 'http://127.0.0.1:9/v1' },
  })
  try {
    const bodies = ['并发一号', '并发二号', '并发三号'].map((prompt) => solo.call('/generate', {
      method: 'POST',
      body: { kind: 'video', model: 'sd-2.5-480', prompt, duration: 5, resolution: '480p' },
    }))
    const settled = await Promise.all(bodies)
    for (const item of settled) assert.equal(item.status, 200, `并发提交不该被拒：${JSON.stringify(item.payload)}`)

    const snap = await solo.call('/state')
    assert.equal(snap.payload.concurrency.maxConcurrent, 1)
    assert.equal(snap.payload.concurrency.running, 1, '全局只有 1 个槽位：同时只能跑一个')
    assert.equal(snap.payload.concurrency.queued, 2, '另外两个要在队列里等')
    assert.equal(snap.payload.concurrency.perModel['sd-2.5-480'], 1, '按模型统计正在跑的数量')
    const queued = snap.payload.jobs.filter((job) => job.status === 'queued')
    assert.equal(queued.length, 2, `排队中的任务要出现在任务表里：${JSON.stringify(snap.payload.jobs.map((job) => job.status))}`)
    assert.match(String(queued[0].phase), /排队/u)

    // 排队的一定会轮到：等到全跑完，别把第二个任务饿死
    const deadline = Date.now() + 60_000
    for (;;) {
      const current = await solo.call('/state')
      if (current.payload.concurrency.running === 0 && current.payload.concurrency.queued === 0) {
        const done = current.payload.jobs.filter((job) => job.status === 'succeeded')
        assert.equal(done.length, 3, `三个任务最后都要成功：${JSON.stringify(current.payload.jobs.map((job) => `${job.status}:${job.error ?? ''}`))}`)
        break
      }
      if (Date.now() > deadline) throw new Error('排队任务一直没轮到')
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    console.log('✓ 并发调度：全局 1 个槽位时另外两个排队（不 429），轮到一个跑一个')
  } finally {
    await solo.close()
  }
}

/* 单模型上限：全局槽位还有，但这个模型只让跑一个 */
{
  const capped = await bootStudio({
    baseUrl: `${relayOrigin}/v1`,
    apiKeyEnv: 'OPENAI_API_KEY',
    outputDir: relayDir,
    maxConcurrent: 8,
    videoPollMs: 2_000,
    concurrency: { models: { 'sd-2.5-480': 1 } },
    optimizer: { apiKeyEnv: 'HFSY_TEST_NO_SUCH_KEY', baseUrl: 'http://127.0.0.1:9/v1' },
  })
  try {
    const settled = await Promise.all(['单模型一号', '单模型二号'].map((prompt) => capped.call('/generate', {
      method: 'POST',
      body: { kind: 'video', model: 'sd-2.5-480', prompt, duration: 5, resolution: '480p' },
    })))
    for (const item of settled) assert.equal(item.status, 200, JSON.stringify(item.payload))
    const snap = await capped.call('/state')
    assert.equal(snap.payload.concurrency.maxConcurrent, 8)
    assert.equal(snap.payload.concurrency.running, 1, '全局还有空位，但这个模型被限成 1')
    assert.equal(snap.payload.concurrency.queued, 1)
    console.log('✓ 并发调度：按模型限流（同一个模型只跑 1 个，其它模型不受限）')
  } finally {
    await capped.close()
  }
}

/* 中转回 429：不是整批失败，而是这个模型降级成串行再试 */
{
  seen.throttleLeft = 1
  const degrade = await bootStudio({
    baseUrl: `${relayOrigin}/v1`,
    apiKeyEnv: 'OPENAI_API_KEY',
    outputDir: relayDir,
    maxConcurrent: 8,
    // 关掉内部重试，让 429 直接冒到调度器
    maxRetries: 0,
    videoPollMs: 2_000,
    optimizer: { apiKeyEnv: 'HFSY_TEST_NO_SUCH_KEY', baseUrl: 'http://127.0.0.1:9/v1' },
  })
  try {
    const settled = await Promise.all(['限流一号', '限流二号'].map((prompt) => degrade.call('/generate', {
      method: 'POST',
      body: { kind: 'video', model: 'sd-2.5-480', prompt, duration: 5, resolution: '480p' },
    })))
    for (const item of settled) assert.equal(item.status, 200, JSON.stringify(item.payload))
    const deadline = Date.now() + 60_000
    for (;;) {
      const current = await degrade.call('/state')
      if (current.payload.concurrency.running === 0 && current.payload.concurrency.queued === 0) {
        const done = current.payload.jobs.filter((job) => job.status === 'succeeded')
        assert.equal(done.length, 2, `被限流的任务要重排后成功：${JSON.stringify(current.payload.jobs.map((job) => `${job.status}:${job.error ?? ''}`))}`)
        assert.ok(current.payload.concurrency.serial.includes('sd-2.5-480'), '限流过的模型要记成串行')
        break
      }
      if (Date.now() > deadline) throw new Error('限流重试没跑完')
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    console.log('✓ 并发调度：中转 429 → 该模型降级串行 + 任务重排，两个任务最后都成功')
  } finally {
    await degrade.close()
  }
}

/* ------------------------------------- 参考图节点：本地导入 + 公网链接先落盘 */

/* 本地图：浏览器发 base64 上来，宿主校验后落进输出目录，回一个 rel */
const imported = await relayCall('/import', {
  method: 'POST',
  body: { name: '赛博猫.png', data: `data:image/png;base64,${PNG_1PX}` },
})
assert.equal(imported.status, 200, JSON.stringify(imported.payload))
assert.match(imported.payload.rel, /^\d{4}-\d{2}-\d{2}\/.+\.png$/u, `导入路径异常：${imported.payload.rel}`)
assert.equal(imported.payload.mediaType, 'image/png')
const importedBytes = await readFile(path.join(relayDir, imported.payload.rel))
assert.equal(importedBytes.byteLength, Buffer.from(PNG_1PX, 'base64').byteLength, '导入的字节要原样落盘')
const importedServed = await fetch(`${relayBase}/file?rel=${encodeURIComponent(imported.payload.rel)}`)
assert.equal(importedServed.status, 200, '导入的图要能通过 /file 回读')

/* 不是图片 / 没数据：400 + 说清楚 */
const notImage = await relayCall('/import', { method: 'POST', body: { name: 'x.txt', data: Buffer.from('hello').toString('base64') } })
assert.equal(notImage.status, 400)
assert.match(notImage.payload.error, /PNG/u)
const noImportData = await relayCall('/import', { method: 'POST', body: {} })
assert.equal(noImportData.status, 400)

/* 公网链接：出图前先下载成本地 rel，再按 multipart 提交 */
const urlRefJob = await relayCall('/generate', {
  method: 'POST',
  body: { kind: 'image', model: 'gpt-image-2', prompt: '一只赛博朋克猫', count: 1, refs: [`${relayOrigin}/media/ref.png`] },
})
assert.equal(urlRefJob.status, 200, JSON.stringify(urlRefJob.payload))
{
  const deadline = Date.now() + 30_000
  let job
  for (;;) {
    const snapshot = await relayCall('/state')
    job = snapshot.payload.jobs.find((item) => item.id === urlRefJob.payload.job.id)
    if (job !== undefined && ['succeeded', 'failed', 'cancelled'].includes(job.status)) break
    if (Date.now() > deadline) throw new Error('公网参考图出图超时')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(job.status, 'succeeded', `公网参考图应能出图：${job.error}`)
}
assert.equal(seen.edits.length, 1, '带参考图要走 /images/edits')
assert.equal(seen.edits[0].hasPng, true, '下载回来的链接要以 PNG 字节进 multipart')
const dayDirs = (await readdir(relayDir, { withFileTypes: true })).filter((item) => item.isDirectory() && /^\d{4}-\d{2}-\d{2}$/u.test(item.name))
const materialized = []
for (const dir of dayDirs) {
  for (const file of await readdir(path.join(relayDir, dir.name))) {
    if (file.startsWith('ref-')) materialized.push(`${dir.name}/${file}`)
  }
}
assert.equal(materialized.length, 1, `公网链接应落成一份本地参考图：${JSON.stringify(materialized)}`)
console.log('✓ 参考图节点：/import 落盘本地图，公网链接先下载再进 multipart')

// 四个任务都跑完（轮询 + 下载）再关假中转，免得收尾时报 fetch failed
await waitFor(() => seen.queries >= 4, '视频任务收尾')
await new Promise((resolve) => setTimeout(resolve, 300))
await new Promise((resolve) => relayServer2.close(resolve))
await new Promise((resolve) => relayServer.close(resolve))
console.log('✓ 视频参考图：本地图先传图床，Seedance 走 content[]、万相/海螺走 images[]（纯文生视频请求体不变）')

/* 设置要能落盘再读回来（令牌重启后不能丢） */
const savedSettings = JSON.parse(await readFile(path.join(relayDir, 'settings.json'), 'utf8'))
assert.equal(savedSettings.refHostToken, 'tok-test')
assert.ok(Array.isArray(savedSettings.videoQueue))
console.log('✓ settings.json 能落盘且结构正确')

/* 项目 / 子目录的接口测试挪到关假中转之前，见上面 */
async function runLive() {
  /* -------------------------------------------------------------- 真实生成 */

  assert.equal(state.payload.config.hasKey, true, '真实生成需要 OPENAI_API_KEY')

  const created = await call('/generate', {
    method: 'POST',
    body: { kind: 'image', model: 'gpt-image-2', prompt: 'a red apple on a white table, flat icon style', size: '1024x1024', quality: 'auto', count: 1, format: 'png' },
  })
  assert.equal(created.status, 200)
  assert.equal(created.payload.ok, true)
  const jobId = created.payload.job.id
  console.log('✓ 提交任务', jobId)

  const deadline = Date.now() + 240_000
  let job
  for (;;) {
    const snapshot = await call('/state')
    job = snapshot.payload.jobs.find((item) => item.id === jobId)
    if (job && (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled')) break
    if (Date.now() > deadline) throw new Error('等待生成超时')
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }

  if (job.status !== 'succeeded') throw new Error(`生成失败：${job.error}`)

  assert.equal(job.results.length, 1)
  const entry = job.results[0]
  const absolute = path.join(outputDir, entry.rel)
  const bytes = await readFile(absolute)
  assert.ok(bytes.byteLength > 5_000, '落盘文件应是一张真图')
  console.log('✓ 生成完成', JSON.stringify({ file: entry.file, bytes: entry.bytes, width: entry.width, height: entry.height, ms: job.elapsedMs }))

  const served = await fetch(`${base}/file?rel=${encodeURIComponent(entry.rel)}`)
  assert.equal(served.status, 200)
  assert.match(String(served.headers.get('content-type')), /image\//u)
  console.log('✓ /file 可回读')

  const historyJson = JSON.parse(await readFile(path.join(outputDir, 'history.json'), 'utf8'))
  assert.equal(historyJson.entries.length, 1)
  console.log('✓ history.json 已持久化')
}

async function runLiveVideo() {
  assert.equal(state.payload.config.hasKey, true, '真实出片需要 OPENAI_API_KEY')

  const model = process.env.HFSY_VIDEO_MODEL || 'sd-2-fast-480'
  const created = await call('/generate', {
    method: 'POST',
    body: { kind: 'video', model, prompt: 'a paper boat drifting on a puddle, light rain, slow push in', duration: 4, resolution: '480p' },
  })
  assert.equal(created.status, 200, JSON.stringify(created.payload))
  assert.equal(created.payload.ok, true)
  const jobId = created.payload.job.id
  console.log('✓ 提交视频任务', jobId, model)

  const deadline = Date.now() + 900_000
  let job
  for (;;) {
    const snapshot = await call('/state')
    job = snapshot.payload.jobs.find((item) => item.id === jobId)
    if (job && (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled')) break
    if (Date.now() > deadline) throw new Error('等待出片超时')
    process.stdout.write(`\r  ${job?.phase ?? '…'} ${Math.round((job?.elapsedMs ?? 0) / 1000)}s   `)
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
  process.stdout.write('\n')

  if (job.status !== 'succeeded') throw new Error(`出片失败：${job.error}`)

  const entry = job.results[0]
  const bytes = await readFile(path.join(outputDir, entry.rel))
  assert.ok(bytes.byteLength > 50_000, '落盘文件应是一段真视频')
  assert.match(entry.mediaType, /video\//u)
  console.log('✓ 视频完成', JSON.stringify({ file: entry.file, bytes: entry.bytes, resolution: entry.resolution, duration: entry.duration, ms: job.elapsedMs }))

  const served = await fetch(`${base}/file?rel=${encodeURIComponent(entry.rel)}`)
  assert.equal(served.status, 200)
  assert.match(String(served.headers.get('content-type')), /video\//u)
  console.log('✓ /file 可回读视频')
}

async function runLiveEdit() {
  assert.equal(state.payload.config.hasKey, true, '真实图生图需要 OPENAI_API_KEY')
  await runLive()

  const entry = state.payload.history.length > 0 ? state.payload.history[0] : undefined
  const stateNow = await call('/state')
  const source = stateNow.payload.history[0]
  assert.ok(source, '需要一条历史图才能测收藏 / 角色 / 4K')
  console.log('✓ 源图', source.rel)

  const fav = await call('/favorites/add', { method: 'POST', body: { rel: source.rel } })
  assert.equal(fav.payload.ok, true, JSON.stringify(fav.payload))
  console.log('✓ 收藏已写入 favorites.json')

  const character = await call('/characters/save', {
    method: 'POST',
    body: { name: '测试角色', description: 'a blue glowing sword icon, flat vector', refs: [source.rel] },
  })
  assert.equal(character.payload.ok, true, JSON.stringify(character.payload))
  console.log('✓ 角色已保存', character.payload.character.id)

  const withRefs = await call('/generate', {
    method: 'POST',
    body: { kind: 'image', model: 'gpt-image-2', prompt: 'the same icon but tinted emerald green', count: 1, refs: [source.rel] },
  })
  assert.equal(withRefs.status, 200, JSON.stringify(withRefs.payload))
  console.log('✓ 提交图生图', withRefs.payload.job.id)

  const deadline = Date.now() + 240_000
  let job
  for (;;) {
    const snapshot = await call('/state')
    job = snapshot.payload.jobs.find((item) => item.id === withRefs.payload.job.id)
    if (job && (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled')) break
    if (Date.now() > deadline) throw new Error('图生图超时')
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  if (job.status !== 'succeeded') throw new Error(`图生图失败：${job.error}`)
  assert.equal(job.results.length, 1)
  assert.deepEqual(job.results[0].refs, [source.rel])
  console.log('✓ 图生图完成', JSON.stringify({ file: job.results[0].file, bytes: job.results[0].bytes, ms: job.elapsedMs }))

  const up = await call('/generate', {
    method: 'POST',
    body: { kind: 'image', tool: 'upscale', model: 'gpt-image-2pro-4k', size: '3840x2160', refs: [source.rel], count: 1 },
  })
  assert.equal(up.status, 200, JSON.stringify(up.payload))
  const deadline2 = Date.now() + 300_000
  let upJob
  for (;;) {
    const snapshot = await call('/state')
    upJob = snapshot.payload.jobs.find((item) => item.id === up.payload.job.id)
    if (upJob && (upJob.status === 'succeeded' || upJob.status === 'failed' || upJob.status === 'cancelled')) break
    if (Date.now() > deadline2) throw new Error('4K 超时')
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  if (upJob.status !== 'succeeded') throw new Error(`4K 失败：${upJob.error}`)
  const out = upJob.results[0]
  assert.equal(out.width, 3840)
  assert.equal(out.height, 2160)
  assert.equal(out.tool, 'upscale')
  console.log('✓ 4K 增强完成', JSON.stringify({ file: out.file, size: `${out.width}x${out.height}`, bytes: out.bytes }))
}

// 指令卡是给真机用的；测试跑完删掉，否则它们会出现在工作区的 @ 菜单里（仓库就在 cwd 下）
await rm(path.join(outputDir, '指令'), { recursive: true, force: true })
await rm(path.join(relayDir, '指令'), { recursive: true, force: true })

if (live || liveVideo || liveEdit) {
  try {
    if (live) await runLive()
    if (liveVideo) await runLiveVideo()
    if (liveEdit) await runLiveEdit()
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
  console.log('\n全部通过')
} else {
  console.log('\n跳过真实生成（加 --live 出图 / --live-video 出片）')
  await new Promise((resolve) => server.close(resolve))
}