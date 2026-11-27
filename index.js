/**
 * dsh-hfsy-studio —— 宿主半边。
 *
 * 职责：
 * 1. 在本机 dsh 的 Web 服务上挂 `/hfsy-studio/api/*` 路由，浏览器只跟本机说话，密钥不出宿主进程。
 * 2. 调 hfsy 中转（OpenAI 兼容）出图 / 出片，结果落到 outputDir，并按天归档文件名。
 * 3. 维护内存任务表（进度、取消）与磁盘历史（history.json），供工作台页面轮询。
 *
 * 设计约束：
 * - 不 import 任何 @deepseek-ai/* 运行时包：插件以普通 ESM 装进 profile，靠 ctx 注入取服务。
 * - 所有注册都包在 ctx.effect 里，插件卸载即回收路由与在跑任务。
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

export const name = 'hfsy-studio'

const ROUTE_PREFIX = '/hfsy-studio/api'
const HISTORY_VERSION = 1
const MAX_HISTORY = 400
const MAX_FINISHED_JOBS = 20

/** 默认出图模型：hfsy 中转上可用的 OpenAI 兼容图像模型。 */
const DEFAULT_IMAGE_MODELS = [
  'gpt-image-2',
  'gpt-image-2.5',
  'gpt-image-2.6',
  'gpt-image-2pro',
  'gpt-image-2pro-4k',
]

/** 默认出片模型：走 `/video/create` + `/video/query`，这些在中转上既有价也能提交。 */
const DEFAULT_VIDEO_MODELS = [
  'sd-2-fast-480',
  'sd-2-fast-720',
  'sd-2.5-480',
  'sd-2.5-720',
  'wan-3.0-480',
  'wan-3.0-720',
  'minimax-h3',
]

/** 出图尺寸上限（像素），防止手滑写个 10000x10000。 */
const MAX_IMAGE_EDGE = 4096

/** 默认分辨率预设：模型留空表示跟随队列第一个。 */
const DEFAULT_RESOLUTIONS = [
  { id: 'square', label: '1:1 · 1024', size: '1024x1024', model: '' },
  { id: 'landscape', label: '3:2 · 1536x1024', size: '1536x1024', model: '' },
  { id: 'portrait', label: '2:3 · 1024x1536', size: '1024x1536', model: '' },
  { id: 'wide', label: '16:9 · 2048x1152', size: '2048x1152', model: '' },
  { id: 'uhd', label: '4K · 3840x2160', size: '3840x2160', model: 'gpt-image-2pro-4k' },
]

/** 工具名：优先用最直白的名字，被别的插件占了就退到带前缀的。 */
const TOOL_NAME_CANDIDATES = {
  image: ['generate_image', 'hfsy_generate_image', 'hfsy_image'],
  video: ['generate_video', 'hfsy_generate_video', 'hfsy_video'],
  canvas: ['hfsy_canvas', 'hfsy_canvas_flow', 'create_canvas_flow'],
}

/**
 * 「优化提示词」的预设。
 *
 * 结构参考了两份公开资料：
 *   - ChaseToDream/SOLO-Skill 的 image-prompt-reverse：主体 → 特征 → 环境 → 光照 → 风格 → 技术
 *   - ngaitom928/Cinematic-prompt-master：运镜要有动机、可连续、收尾景别明确
 * 每条预设就是一段 system prompt，客户端只传 id，改文案不用动前端。
 */
const OPTIMIZE_PRESETS = [
  {
    id: 'general',
    label: '通用优化',
    kind: 'image',
    system: [
      '你是资深 AI 绘画提示词工程师。把用户一句话的想法扩写成一条可直接用于文生图模型的中文提示词。',
      '只输出提示词正文：不要解释、不要引号、不要分点、不要 Markdown，控制在 150 字以内。',
      '按「主体 → 关键特征 → 构图与镜头 → 环境 → 光线 → 风格 → 配色」的顺序组织。',
      '用具体可量化的描述，避免空洞形容词。用户写了「不要 / 避免」什么，用简短否定描述放在最后。',
    ].join(''),
  },
  {
    id: 'portrait',
    label: '人像摄影',
    kind: 'image',
    system: [
      '你是商业人像摄影师。把用户的想法扩写成一条中文人像摄影提示词。',
      '只输出提示词正文，150 字以内，不要解释、不要分点。',
      '必须包含：镜头焦段（如 85mm）、人物年龄与外貌特征、发型、服装、表情与眼神、姿态、布光方式（柔光 / 侧逆光 / 伦勃朗光）、背景虚化程度、色彩调性。',
      '默认写实摄影质感，避免过度美颜。',
    ].join(''),
  },
  {
    id: 'character',
    label: '游戏角色',
    kind: 'image',
    system: [
      '你是游戏美术角色原画师。把用户的想法扩写成一条中文角色设计提示词。',
      '只输出提示词正文，160 字以内，不要解释、不要分点。',
      '必须包含：种族与职业、体型比例、服装与装备的材质细节（皮革 / 金属 / 布料）、配色方案（主色 + 点缀色）、标志性识别元素、站姿、背景处理、渲染风格（厚涂 / 赛璐璐 / 次世代）。',
      '强调剪影清晰、装备结构合理、能直接用于三视图。',
    ].join(''),
  },
  {
    id: 'scene',
    label: '场景概念',
    kind: 'image',
    system: [
      '你是电影场景概念设计师。把用户的想法扩写成一条中文场景概念图提示词。',
      '只输出提示词正文，160 字以内，不要解释、不要分点。',
      '必须包含：时间与天气、前景 / 中景 / 背景各有什么、主体建筑的形制与材质、主光源方向与色温、体积光或雾气等大气效果、整体色调、镜头焦段与视角高度。',
      '强调空间纵深和尺度感。',
    ].join(''),
  },
  {
    id: 'anime',
    label: '二次元插画',
    kind: 'image',
    system: [
      '你是日系插画师。把用户的想法扩写成一条中文二次元插画提示词。',
      '只输出提示词正文，150 字以内，不要解释、不要分点。',
      '必须包含：角色外观（发型 / 眼睛 / 服装）、表情、动作、构图与景别、背景元素、光影处理（逆光 / 丁达尔 / 赛璐璐高光）、配色倾向、画风（赛璐璐 / 厚涂 / 水彩 / 复古胶片）。',
      '避免写实照片质感。',
    ].join(''),
  },
  {
    id: 'product',
    label: '产品静物',
    kind: 'image',
    system: [
      '你是商业产品摄影师。把用户的想法扩写成一条中文产品图提示词。',
      '只输出提示词正文，140 字以内，不要解释、不要分点。',
      '必须包含：产品品类、材质与表面处理（哑光 / 金属拉丝 / 磨砂玻璃）、颜色、布光方案（主光 + 辅光 + 轮廓光）、背景与台面材质、拍摄角度、景深、整体风格。',
      '强调质感表现和干净的商业背景。',
    ].join(''),
  },
  {
    id: 'icon',
    label: '图标道具',
    kind: 'image',
    system: [
      '你是游戏 UI 图标设计师。把用户的想法扩写成一条中文图标提示词。',
      '只输出提示词正文，120 字以内，不要解释、不要分点。',
      '必须包含：单体物件、造型简化程度、材质与描边处理、主色与高光、正视角或 3/4 视角、纯色或透明背景、光照方向。',
      '强调小尺寸下仍可辨识的轮廓，避免复杂背景和画面文字。',
    ].join(''),
  },
  {
    id: 'video',
    label: '视频通用',
    kind: 'video',
    system: [
      '你是分镜师。把用户的想法扩写成一条可直接用于文生视频模型的中文提示词。',
      '只输出提示词正文，150 字以内，不要解释、不要分点。',
      '必须包含：主体与动作、镜头运动（推 / 拉 / 摇 / 移 / 跟 / 升降）、景别变化、场景与光线、节奏与时长感。',
      '避免画面里出现文字或字幕。',
    ].join(''),
  },
  {
    id: 'cinematic',
    label: '电影感运镜',
    kind: 'video',
    system: [
      '你是电影摄影指导。把用户的想法扩写成一条中文电影级运镜提示词。',
      '只输出提示词正文，180 字以内，不要解释、不要分点。',
      '必须包含：一个有明确动机的连续运镜（例如从全景推进到特写，中途用遮挡或甩镜完成转场）、镜头稳定方式（三轴稳定器 / 滑轨）、主体的微表情或动作细节、光线与景深变化、收尾景别。',
      '镜头必须有动机，不要无意义的漂浮；不要出现画面文字。',
    ].join(''),
  },
  {
    id: 'storyboard',
    label: '分镜脚本',
    kind: 'video',
    system: [
      '你是分镜师。把用户的想法拆成 2~6 个可以直接拍成短视频的镜头。',
      '只输出 JSON，不要解释、不要代码块。格式：',
      '{"shots":[{"title":"镜头 1 · 建立","prompt":"…","duration":5}]}',
      '每个 prompt 都必须是一条能独立送进文生视频模型的提示词：主体 + 动作 + 镜头运动（推 / 拉 / 摇 / 移 / 跟）+ 景别 + 场景与光线；',
      '不许写「同上」「接上一个镜头」这类依赖上下文的说法，每个镜头都要自带完整信息。',
      'duration 取整数秒（4~10），全部镜头加起来控制在 30 秒以内。',
      '镜头之间要能接上：同一个角色、同一套光线和色调；衔接处写清楚上一个镜头停在哪个景别、下一个镜头从哪个景别起。',
    ].join(''),
  },
]

const DEFAULT_PRESET = OPTIMIZE_PRESETS[0]

/* ------------------------------------------------------------------ 配置 */

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function pickString(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function pickList(value, fallback) {
  if (!Array.isArray(value)) return fallback
  const list = value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
  return list.length > 0 ? [...new Set(list)] : fallback
}

/** 把补丁里的 config 归一成宿主内部结构；缺项一律回落默认值。 */
function normalizeConcurrencyMap(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const table = {}
  for (const [model, value] of Object.entries(input)) {
    const limit = Number(value)
    if (typeof model === 'string' && model !== '' && Number.isFinite(limit) && limit >= 1 && limit <= 8) {
      table[model] = Math.round(limit)
    }
  }
  return table
}

function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const optimizerInput = input.optimizer && typeof input.optimizer === 'object' ? input.optimizer : {}
  const outputDir = path.resolve(pickString(input.outputDir, path.join(process.cwd(), 'hfsy-output')))
  return {
    baseUrl: pickString(input.baseUrl, 'https://www.hfsyapi.cn/v1').replace(/\/+$/u, ''),
    apiKeyEnv: pickString(input.apiKeyEnv, 'OPENAI_API_KEY'),
    outputDir,
    historyFile: path.join(outputDir, 'history.json'),
    imageModels: pickList(input.imageModels, DEFAULT_IMAGE_MODELS),
    videoModels: pickList(input.videoModels, DEFAULT_VIDEO_MODELS),
    maxConcurrent: clampInt(input.maxConcurrent, 1, 8, 2),
    /*
     * 并发策略：一次提交多个模型时，宿主按这个表决定「真的同时跑几个」。
     * default 是单模型槽位（不填 = 跟 maxConcurrent 一样，不再额外限制）；
     * models 里可以把某个模型按住，比如中转对海螺只允许串行就写 {"minimax-h3": 1}。
     * 中转回 429 / 「并发已满」的模型会自动降级成 1，本会话内保持串行。
     */
    concurrency: {
      default: clampInt(input.concurrency?.default, 1, 8, 4),
      models: normalizeConcurrencyMap(input.concurrency?.models),
      maxQueue: clampInt(input.concurrency?.maxQueue, 1, 64, 24),
    },
    requestTimeoutMs: clampInt(input.requestTimeoutMs, 15_000, 600_000, 240_000),
    maxRetries: clampInt(input.maxRetries, 0, 4, 2),
    videoPollMs: clampInt(input.videoPollMs, 2_000, 30_000, 5_000),
    videoTimeoutMs: clampInt(input.videoTimeoutMs, 60_000, 3_600_000, 1_800_000),
    pricingTtlMs: clampInt(input.pricingTtlMs, 60_000, 3_600_000, 600_000),
    currencySymbol: pickString(input.currencySymbol, '$'),
    maxRefs: clampInt(input.maxRefs, 1, 8, 4),
    upscaleModels: pickList(input.upscaleModels, ['gpt-image-2pro-4k', 'gpt-image-2pro']),
    optimizer: {
      // 画布上的「优化提示词」节点走这里。hfsy 中转只开了图像/视频通道，
      // 对话模型要另配一个 OpenAI 兼容网关（默认用 dsh 自己在用的 elex）。
      baseUrl: pickString(optimizerInput.baseUrl, 'https://key.elex-tech.com/v1').replace(/\/+$/u, ''),
      apiKeyEnv: pickString(optimizerInput.apiKeyEnv, 'ELEX_API_KEY'),
      model: pickString(optimizerInput.model, 'deepseek-v4.1-flash-1017'),
      timeoutMs: clampInt(optimizerInput.timeoutMs, 5_000, 120_000, 45_000),
    },
  }
}

/* -------------------------------------------------------------- HTTP 工具 */

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return parsed && typeof parsed === 'object' ? parsed : {}
}

/** 只接受同源页面发来的请求，别让别的本地网页借道刷你的额度。 */
function sameOriginOnly(req) {
  const origin = req.headers.origin
  const host = req.headers.host
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      if (new URL(origin).host !== host) return false
    } catch {
      return false
    }
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  return true
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/* ------------------------------------------------------------ 中转调用的底层 */

/** 从 New API 风格的中转错误体里挖出人话。 */
function providerMessage(text) {
  if (typeof text !== 'string' || text.trim() === '') return ''
  try {
    const parsed = JSON.parse(text)
    const error = parsed?.error
    if (typeof error === 'string') return error
    if (error && typeof error.message === 'string') return error.message
    if (typeof parsed?.message === 'string') return parsed.message
    if (typeof parsed?.msg === 'string') return parsed.msg
  } catch {
    /* 不是 JSON，直接当文本 */
  }
  return text.slice(0, 500)
}

function retryableStatus(status) {
  return status === 408 || status === 409 || status === 429 || status >= 500
}

class ProviderError extends Error {
  constructor(message, { status, retryable } = {}) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
    this.retryable = Boolean(retryable)
  }
}

/**
 * 带重试的 JSON 请求。
 * timeout 用独立 AbortController，保证外部取消（job.stop）能立刻打断重试循环。
 */
async function requestJson(config, key, route, { method = 'POST', body, signal, timeoutMs } = {}) {
  const url = route.startsWith('http') ? route : `${config.baseUrl}${route}`
  const budget = timeoutMs ?? config.requestTimeoutMs
  let attempt = 0
  for (;;) {
    attempt += 1
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), budget)
    const relayAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', relayAbort, { once: true })
    try {
      const response = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const text = await response.text()
      if (!response.ok) {
        throw new ProviderError(providerMessage(text) || `HTTP ${response.status}`, {
          status: response.status,
          retryable: retryableStatus(response.status),
        })
      }
      return text.trim() === '' ? {} : JSON.parse(text)
    } catch (error) {
      const aborted = controller.signal.aborted
      const timedOut = aborted && controller.signal.reason?.name === 'TimeoutError'
      const network = error instanceof TypeError
      const retryable = error instanceof ProviderError ? error.retryable : timedOut || network
      if (signal?.aborted || attempt > config.maxRetries || !retryable) throw error
      await sleep(600 * attempt)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', relayAbort)
    }
  }
}

/** 带参考图时走 multipart（OpenAI `/images/edits` 的 image[] 语义）。 */
async function requestMultipart(config, key, route, { fields, files, signal, timeoutMs } = {}) {
  const url = route.startsWith('http') ? route : `${config.baseUrl}${route}`
  const budget = timeoutMs ?? config.requestTimeoutMs
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), budget)
  const relayAbort = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', relayAbort, { once: true })
  try {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields ?? {})) {
      if (value !== undefined && value !== null && value !== '') form.append(name, String(value))
    }
    for (const [index, file] of (files ?? []).entries()) {
      form.append('image[]', new Blob([file.buffer], { type: file.mediaType }), `ref-${index + 1}.${file.ext}`)
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      body: form,
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new ProviderError(providerMessage(text) || `HTTP ${response.status}`, {
        status: response.status,
        retryable: false,
      })
    }
    return text.trim() === '' ? {} : JSON.parse(text)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', relayAbort)
  }
}

/** 下载成品文件；校验大小上限，避免被塞一个离谱的响应。 */
async function downloadBinary(url, signal, maxBytes = 64 * 1024 * 1024) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new ProviderError(`下载结果失败：HTTP ${response.status}`, { status: response.status })
  const length = Number(response.headers.get('content-length') ?? '0')
  if (length > maxBytes) throw new ProviderError(`结果文件过大：${length} 字节`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > maxBytes) throw new ProviderError(`结果文件过大：${buffer.byteLength} 字节`)
  return buffer
}

/* --------------------------------------------------------------- 图片探测 */

/** 读 PNG / JPEG / WebP 头拿宽高；拿不到就返回空对象，画廊按 1:1 兜底。 */
function probeImageSize(buffer) {
  if (buffer.length > 24 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buffer.toString('ascii', 12, 16)
    if (chunk === 'VP8X' && buffer.length > 30) {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      }
    }
    if (chunk === 'VP8 ' && buffer.length > 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      }
    }
    if (chunk === 'VP8L' && buffer.length > 25) {
      const bits = buffer.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = buffer[offset + 1]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) }
      }
      const length = buffer.readUInt16BE(offset + 2)
      if (length <= 0) break
      offset += 2 + length
    }
  }
  return {}
}

/** 判断图片魔数，顺手定扩展名，别把 webp 存成 png。 */
function sniffImage(buffer) {
  if (buffer.length > 8 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') return { ext: 'png', mediaType: 'image/png' }
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8) return { ext: 'jpg', mediaType: 'image/jpeg' }
  if (buffer.length > 12 && buffer.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', mediaType: 'image/webp' }
  return undefined
}

function sniffVideo(buffer, contentType) {
  if (buffer.length > 12 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'mp4'
  if (typeof contentType === 'string' && contentType.includes('webm')) return 'webm'
  return 'mp4'
}

/* ------------------------------------------------------------------- 落盘 */

function dateParts(timestamp = Date.now()) {
  const date = new Date(timestamp)
  const pad = (n) => String(n).padStart(2, '0')
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`,
  }
}

/** 提示词 → 文件名片段：保留中文，剔掉 Windows 非法字符。 */
function slugify(prompt, limit = 28) {
  const cleaned = String(prompt ?? '')
    .replace(/[\u0000-\u001f\\/:*?"<>|]/gu, ' ')
    .replace(/\s+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return cleaned.slice(0, limit) || 'result'
}

/* ------------------------------------------------------------------- 插件 */

/** 注册工作台的 HTTP 路由与生成引擎。 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const logger = ctx.logger ?? console
  const jobs = new Map()
  const active = new Set()
  /** 等槽位的任务（FIFO）。以前满了直接 429，多模型并行就没法用了。 */
  const pending = []
  /** 中转说「不能并发」的模型：本会话内降级成串行，别再撞 429。 */
  const serialModels = new Set()
  let pumping = false
  let history = []
  let historyLoaded = undefined
  let writeChain = Promise.resolve()

  const now = () => Date.now()

  /* ---- 历史 ---- */

  async function loadHistory() {
    if (historyLoaded !== undefined) return historyLoaded
    historyLoaded = (async () => {
      try {
        const raw = await readFile(config.historyFile, 'utf8')
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed?.entries)) {
          history = parsed.entries.filter((entry) => entry && typeof entry.file === 'string')
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') logger.warn?.(`[hfsy-studio] 读取历史失败：${error?.message ?? error}`)
      }
      return history
    })()
    return historyLoaded
  }

  function persistHistory() {
    writeChain = writeChain.then(async () => {
      try {
        await mkdir(config.outputDir, { recursive: true })
        const file = `${config.historyFile}.tmp`
        await writeFile(file, JSON.stringify({ version: HISTORY_VERSION, entries: history }, null, 2), 'utf8')
        await rename(file, config.historyFile)
      } catch (error) {
        logger.warn?.(`[hfsy-studio] 写历史失败：${error?.message ?? error}`)
      }
    })
    return writeChain
  }

  function recordHistory(entry) {
    history.unshift(entry)
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY)
    return persistHistory()
  }

  /* ---- 收藏（素材）/ 角色库 ---- */

  const favoritesFile = path.join(config.outputDir, 'favorites.json')
  const charactersFile = path.join(config.outputDir, 'characters.json')
  // 素材分类：收藏的东西可以标成角色 / 场景 / 道具 / 风格，其余算「其他」
  const ASSET_TYPES = ['character', 'scene', 'prop', 'style', 'other']
  const assetType = (value) => (ASSET_TYPES.includes(value) ? value : 'other')
  let favorites = { folders: [], items: [] }
  let characters = { items: [] }
  let libraryLoaded = false

  async function loadLibrary() {
    if (libraryLoaded) return
    libraryLoaded = true
    try {
      const raw = JSON.parse(await readFile(favoritesFile, 'utf8'))
      favorites = {
        folders: Array.isArray(raw?.folders) ? raw.folders.filter((item) => typeof item?.id === 'string' && typeof item?.name === 'string') : [],
        items: Array.isArray(raw?.items)
          ? raw.items
            .filter((item) => typeof item?.id === 'string' && typeof item?.rel === 'string')
            .map((item) => ({ ...item, type: assetType(item.type) }))
          : [],
      }
    } catch {
      // 第一次运行还没有收藏文件
    }
    try {
      const raw = JSON.parse(await readFile(charactersFile, 'utf8'))
      characters = {
        items: Array.isArray(raw?.items)
          ? raw.items.filter((item) => typeof item?.id === 'string' && typeof item?.name === 'string' && Array.isArray(item?.refs))
          : [],
      }
    } catch {
      // 同上
    }
  }

  async function saveFavorites() {
    await writeFile(favoritesFile, `${JSON.stringify(favorites, null, 2)}\n`)
  }

  /* ---- 素材的「好名字」：@ 菜单显示的是文件名，所以按分类+名字建一份链接 ---- */

  const ASSET_FOLDER = { character: '角色', scene: '场景', prop: '道具', style: '风格', other: '其他' }

  /** 素材在 library/ 下的相对路径：<分类>/<名字>.<ext>，重名就加序号。 */
  function assetLinkRel(item) {
    const ext = path.extname(item.rel) || '.png'
    const raw = (item.name || path.basename(item.rel, ext)).replace(/[\\/:*?"<>|]/gu, '').trim().slice(0, 40)
    const base = raw === '' ? 'asset' : raw
    const folder = ASSET_FOLDER[assetType(item.type)] ?? '其他'
    const taken = new Set(favorites.items.filter((other) => other.id !== item.id).map((other) => other.link))
    let candidate = `library/${folder}/${base}${ext}`
    let index = 2
    while (taken.has(candidate)) {
      candidate = `library/${folder}/${base}-${index}${ext}`
      index += 1
    }
    return candidate
  }

  /** 给素材建一份同内容的链接（同卷硬链接，失败就复制），失败返回空串。 */
  async function syncAssetLink(item) {
    try {
      const rel = assetLinkRel(item)
      const target = path.join(config.outputDir, rel)
      const source = absoluteOf(item.rel)
      await mkdir(path.dirname(target), { recursive: true })
      await rm(target, { force: true })
      try {
        await link(source, target)
      } catch {
        await copyFile(source, target)
      }
      return rel
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 素材链接失败：${error?.message ?? error}`)
      return ''
    }
  }

  /** 只删 library/ 里我们自己的那份链接。 */
  async function dropAssetLink(item) {
    const rel = typeof item.link === 'string' ? item.link : ''
    if (!rel.startsWith('library/')) return
    await rm(path.join(config.outputDir, rel), { force: true }).catch(() => {})
  }

  async function saveCharacters() {
    await writeFile(charactersFile, `${JSON.stringify(characters, null, 2)}\n`)
  }

  /* ---- 设置（调用开关 / 模型队列 / 分辨率预设） ---- */

  const settingsFile = path.join(config.outputDir, 'settings.json')
  const clone = (value) => JSON.parse(JSON.stringify(value))

  let settings = {
    autoTool: true,
    recordToolCalls: true,
    imageQueue: [...config.imageModels],
    videoQueue: [...config.videoModels],
    resolutions: clone(DEFAULT_RESOLUTIONS),
    // 视频参考图必须是公网 URL，本地图先传到中转控制台用的那个图床
    refHostToken: '',
    refHostUrl: '',
    refHostUser: '',
    // 画布上「自己改过的提示词」用的底色；留空 = 跟随主题
    editPromptBg: '',
  }
  let settingsLoaded = false

  async function loadSettings() {
    if (settingsLoaded) return settings
    settingsLoaded = true
    try {
      const raw = JSON.parse(await readFile(settingsFile, 'utf8'))
      const patched = normalizeSettings(raw)
      if (patched.error === '') settings = patched.value
      else logger.warn?.(`[hfsy-studio] settings.json 有问题，用默认值：${patched.error}`)
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.(`[hfsy-studio] 读取设置失败：${error?.message ?? error}`)
    }
    return settings
  }

  async function persistSettings() {
    writeChain = writeChain.then(async () => {
      try {
        await mkdir(config.outputDir, { recursive: true })
        const file = `${settingsFile}.tmp`
        await writeFile(file, JSON.stringify(settings, null, 2), 'utf8')
        await rename(file, settingsFile)
      } catch (error) {
        logger.warn?.(`[hfsy-studio] 写设置失败：${error?.message ?? error}`)
      }
    })
    return writeChain
  }

  /** 把前端的补丁校验成一份完整设置；不合法就返回 error，不落盘。 */
  function normalizeSettings(raw) {
    const input = raw && typeof raw === 'object' ? raw : {}
    const value = clone(settings)

    if (input.autoTool !== undefined) {
      if (typeof input.autoTool !== 'boolean') return { error: 'autoTool 必须是布尔值' }
      value.autoTool = input.autoTool
    }
    if (input.recordToolCalls !== undefined) {
      if (typeof input.recordToolCalls !== 'boolean') return { error: 'recordToolCalls 必须是布尔值' }
      value.recordToolCalls = input.recordToolCalls
    }

    for (const [field, allowed] of [['imageQueue', config.imageModels], ['videoQueue', config.videoModels]]) {
      if (input[field] === undefined) continue
      if (!Array.isArray(input[field]) || input[field].length === 0) return { error: `${field} 至少要留一个模型` }
      if (input[field].length > 12) return { error: `${field} 最多 12 个模型` }
      const list = []
      for (const item of input[field]) {
        if (typeof item !== 'string' || !allowed.includes(item.trim())) {
          return { error: `${field} 里有不在允许列表的模型：${String(item)}` }
        }
        if (!list.includes(item.trim())) list.push(item.trim())
      }
      value[field] = list
    }

    if (input.resolutions !== undefined) {
      if (!Array.isArray(input.resolutions) || input.resolutions.length === 0) return { error: '分辨率预设至少要留一条' }
      if (input.resolutions.length > 12) return { error: '分辨率预设最多 12 条' }
      const list = []
      for (const [index, item] of input.resolutions.entries()) {
        if (item === null || typeof item !== 'object') return { error: `第 ${index + 1} 条分辨率不是对象` }
        const label = typeof item.label === 'string' ? item.label.trim() : ''
        if (label === '' || label.length > 24) return { error: `第 ${index + 1} 条分辨率的名字要在 1~24 字之间` }
        const size = typeof item.size === 'string' ? item.size.trim().toLowerCase() : ''
        if (size !== 'auto' && normalizeSize(size) === undefined) {
          return { error: `第 ${index + 1} 条分辨率的尺寸要写成 WxH（如 1024x1024）或 auto` }
        }
        const model = typeof item.model === 'string' ? item.model.trim() : ''
        if (model !== '' && !config.imageModels.includes(model)) {
          return { error: `第 ${index + 1} 条分辨率的模型不在 imageModels 里：${model}` }
        }
        const id = typeof item.id === 'string' && /^[a-z0-9-]{1,24}$/u.test(item.id.trim())
          ? item.id.trim()
          : `preset-${index + 1}`
        if (list.some((entry) => entry.id === id)) return { error: `分辨率 id 重复：${id}` }
        list.push({ id, label, size: size === 'auto' ? 'auto' : size, model })
      }
      value.resolutions = list
    }

    // 图床：令牌留空就是没开；地址留空时按 baseUrl 的 origin 拼默认值
    for (const field of ['refHostToken', 'refHostUrl', 'refHostUser']) {
      if (input[field] === undefined) continue
      if (typeof input[field] !== 'string') return { error: `${field} 必须是字符串` }
      const text = input[field].trim()
      if (text.length > 400) return { error: `${field} 太长了（上限 400 字）` }
      if (field === 'refHostUrl' && text !== '' && !/^https?:\/\//i.test(text) && !text.startsWith('/')) {
        return { error: 'refHostUrl 要么留空，要么写成 https://… 或 /path' }
      }
      value[field] = text
    }

    // 画布提示词底色：空 = 跟随主题，否则必须是 #rrggbb
    if (input.editPromptBg !== undefined) {
      if (typeof input.editPromptBg !== 'string') return { error: 'editPromptBg 必须是字符串' }
      const text = input.editPromptBg.trim().toLowerCase()
      if (text !== '' && !/^#[0-9a-f]{6}$/u.test(text)) return { error: 'editPromptBg 要么留空（跟随主题），要么写成 #rrggbb' }
      value.editPromptBg = text
    }

    // 成功也要带 error: ''，否则 loadSettings 会把正常设置当成坏文件丢掉
    return { value, error: '' }
  }

  /** 按名字或尺寸找预设；也接受直接写 WxH。 */
  function resolveResolution(input) {
    const needle = typeof input === 'string' ? input.trim() : ''
    if (needle !== '') {
      const hit = settings.resolutions.find((item) => item.id === needle || item.label === needle || item.size === needle)
      if (hit !== undefined) return hit
      const size = normalizeSize(needle)
      if (size !== undefined) return { id: 'custom', label: size, size, model: '' }
    }
    return settings.resolutions[0]
  }

  /** outputDir 内的相对路径 → 绝对路径；越界一律拒绝。 */
  function safePath(rel) {
    if (typeof rel !== 'string' || rel.trim() === '') return undefined
    const root = path.resolve(config.outputDir)
    const absolute = path.resolve(root, rel)
    return absolute.startsWith(root + path.sep) ? absolute : undefined
  }

  /** 参考图里的公网链接单张上限：够走中转，又不至于把内存拖垮。 */
  const REF_URL_MAX_BYTES = 40 * 1024 * 1024

  /**
   * 参考图 → 本地 rel。
   *
   * 画布上的参考图节点既能放本地图（本来就带 rel），也能直接贴公网链接。
   * 出图走 multipart、工具节点走本机 ffmpeg，两处都只认本地文件，
   * 所以链接在这里统一下载落盘（按内容哈希命名，同一张图重复用不会越堆越多）。
   */
  async function materializeRef(rel) {
    const text = typeof rel === 'string' ? rel.trim() : ''
    if (!/^https?:\/\//iu.test(text)) return text
    const buffer = await downloadBinary(text, undefined, REF_URL_MAX_BYTES)
    const sniffed = sniffImage(buffer)
    if (sniffed === undefined) throw new Error(`参考图不是可识别的图片：${text}`)
    const stamp = dateParts()
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 12)
    const folder = path.join(config.outputDir, stamp.day)
    const absolute = path.join(folder, `ref-${hash}.${sniffed.ext}`)
    await mkdir(folder, { recursive: true })
    const exists = await stat(absolute).then((info) => info.isFile()).catch(() => false)
    if (!exists) await writeFile(absolute, buffer)
    return `${stamp.day}/ref-${hash}.${sniffed.ext}`
  }

  /** 把 rel 列表读成可以直接塞进 multipart 的图片（公网链接先落盘）。 */
  async function resolveRefs(rels) {
    const list = []
    for (const item of rels) {
      const rel = await materializeRef(item)
      const absolute = safePath(rel)
      if (absolute === undefined) throw new Error(`参考图路径不合法：${item}`)
      const buffer = await readFile(absolute)
      const sniffed = sniffImage(buffer)
      if (sniffed === undefined) throw new Error(`参考图不是可识别的图片：${rel}`)
      list.push({ rel, buffer, mediaType: sniffed.mediaType, ext: sniffed.ext })
    }
    return list
  }

  /* ---- 视频参考图：本地文件 → 公网 URL ---- */

  /** 从中转图床的响应里挖出图片链接（各家字段名不一样，最后退回「第一个 http(s)」）。 */
  function findPublicUrl(text) {
    const seen = new Set()
    const walk = (value, depth) => {
      if (depth > 6) return undefined
      if (typeof value === 'string') return /^https?:\/\//i.test(value) ? value : undefined
      if (value === null || typeof value !== 'object' || seen.has(value)) return undefined
      seen.add(value)
      for (const key of ['url', 'file_url', 'fileUrl', 'src', 'link', 'image_url', 'path', 'data', 'result']) {
        if (Object.hasOwn(value, key)) {
          const hit = walk(value[key], depth + 1)
          if (hit !== undefined) return hit
        }
      }
      for (const item of Object.values(value)) {
        const hit = walk(item, depth + 1)
        if (hit !== undefined) return hit
      }
      return undefined
    }
    try {
      return walk(JSON.parse(text), 0)
    } catch {
      const match = /https?:\/\/[^\s"'<>\\]+/u.exec(text)
      return match === null ? undefined : match[0]
    }
  }

  /** 默认和中转控制台「上传图片」用同一个接口。 */
  function refHostUrl() {
    if (settings.refHostUrl !== '') return new URL(settings.refHostUrl, config.baseUrl).toString()
    return new URL('/pg/creative-center/image-upload', config.baseUrl).toString()
  }

  /**
   * 中转图床要「access_token + 用户 id」两个东西；id 没填就自己问一次 /api/user/self 再缓存。
   */
  async function refHostUser(token, signal) {
    if (settings.refHostUser !== '') return settings.refHostUser
    try {
      const response = await fetch(new URL('/api/user/self', config.baseUrl), {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal,
      })
      const payload = await response.json()
      const id = payload?.data?.id ?? payload?.data?.user?.id
      if (id !== undefined && id !== null) settings.refHostUser = String(id)
    } catch {
      // 拿不到就先不带这个头，让图床自己报错
    }
    return settings.refHostUser
  }

  /** 传到中转图床，拿回公网链接。 */
  async function uploadRefToHost(item, token, signal) {
    const userId = await refHostUser(token, signal)
    const form = new FormData()
    form.append('file', new Blob([item.buffer], { type: item.mediaType }), `ref.${item.ext}`)
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json' }
    if (userId !== '') headers['New-API-User'] = userId
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('上传参考图超时', 'TimeoutError')), 120_000)
    const relayAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', relayAbort, { once: true })
    try {
      const response = await fetch(refHostUrl(), {
        method: 'POST',
        headers,
        body: form,
        signal: controller.signal,
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`上传参考图失败：HTTP ${response.status} ${text.slice(0, 160)}`)
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        payload = undefined
      }
      if (payload !== undefined && payload.success === false) {
        throw new Error(`图床拒绝了上传：${String(payload.message ?? '未知原因')}（检查访问令牌是否过期）`)
      }
      const found = findPublicUrl(text)
      if (found === undefined) throw new Error(`图床没有返回图片链接：${text.slice(0, 160)}`)
      return found
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', relayAbort)
    }
  }

  /** 参考图列表 → 公网 URL 列表；本来就是 http(s) 的直接用。 */
  async function resolvePublicRefs(rels, token, signal) {
    const urls = []
    for (const rel of rels) {
      if (/^https?:\/\//i.test(rel)) {
        urls.push(rel)
        continue
      }
      const [item] = await resolveRefs([rel])
      urls.push(await uploadRefToHost(item, token, signal))
    }
    return urls
  }

  const VIDEO_REF_EXTS = ['mp4', 'mov', 'm4v', 'webm']
  const VIDEO_REF_MAX_BYTES = 200 * 1024 * 1024

  /**
   * 上传节点用：把本地素材换成公网 URL。已经在公网上的原样带回，不重复传。
   * 图片和视频分开传，顺序保持原样（提示词里的 @image1 / @video1 靠它对齐）。
   */
  async function handleRefUpload(req, res) {
    await loadSettings()
    const body = await readJsonBody(req)
    const pick = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim() !== '') : [])
    const images = pick(body.images)
    const videos = pick(body.videos)
    if (images.length === 0 && videos.length === 0) {
      sendJson(res, 400, { ok: false, error: '没有要上传的素材' })
      return
    }
    const local = [...images, ...videos].filter((rel) => !/^https?:\/\//i.test(rel))
    if (local.length > 0 && settings.refHostToken === '') {
      sendJson(res, 400, { ok: false, error: '还没填访问令牌（refHostToken），图床是关着的' })
      return
    }
    try {
      const outImages = images.length === 0 ? [] : await resolvePublicRefs(images, settings.refHostToken, undefined)
      const outVideos = videos.length === 0 ? [] : await resolvePublicMediaRefs(videos, settings.refHostToken, undefined)
      sendJson(res, 200, { ok: true, images: outImages, videos: outVideos })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /**
   * 画布「参考图节点」的本地图入口：浏览器把选中的文件读成 base64 传上来，
   * 校验是图片后落进输出目录，返回一个 rel —— 后面的出图 / 工具链路只认 rel。
   *
   * 不走 multipart：宿主这边没有解析 multipart 的依赖，也不想为一个入口引一个。
   */
  const IMPORT_MAX_BYTES = 12 * 1024 * 1024

  async function handleRefImport(req, res) {
    try {
      const body = await readJsonBody(req, 32 * 1024 * 1024)
      const raw = typeof body.data === 'string' ? body.data : ''
      // 浏览器 FileReader 给的是 data:image/png;base64,xxx，也允许直接传裸 base64
      const base64 = raw.startsWith('data:') && raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw
      if (base64 === '') {
        sendJson(res, 400, { ok: false, error: '没有收到图片数据' })
        return
      }
      const buffer = Buffer.from(base64, 'base64')
      if (buffer.length === 0) {
        sendJson(res, 400, { ok: false, error: '图片数据是空的' })
        return
      }
      if (buffer.length > IMPORT_MAX_BYTES) {
        sendJson(res, 400, { ok: false, error: `图片太大：上限 ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)}MB` })
        return
      }
      const sniffed = sniffImage(buffer)
      if (sniffed === undefined) {
        sendJson(res, 400, { ok: false, error: '只认 PNG / JPEG / WebP 图片' })
        return
      }
      const stamp = dateParts()
      const folder = path.join(config.outputDir, stamp.day)
      await mkdir(folder, { recursive: true })
      const stem = slugify(String(body.name ?? '').replace(/\.[^.]+$/u, ''), 24)
      const file = `${stamp.time}-import-${stem}-${Math.random().toString(36).slice(2, 6)}.${sniffed.ext}`
      await writeFile(path.join(folder, file), buffer)
      const { width, height } = probeImageSize(buffer)
      sendJson(res, 200, {
        ok: true,
        // 手动导入的图不写历史：它只是素材，不是这次生成的结果（免得混进画廊和花费统计）
        rel: `${stamp.day}/${file}`,
        width,
        height,
        bytes: buffer.length,
        mediaType: sniffed.mediaType,
      })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /**
   * 图床自检：拿一张 1x1 的 PNG 走一遍真实上传流程。
   * 不花模型的钱，却能把「地址 / 令牌 / 返回格式」三件事一次验掉。
   */
  async function handleRefProbe(res) {
    await loadSettings()
    if (settings.refHostToken === '') {
      sendJson(res, 400, { ok: false, error: '还没填访问令牌（refHostToken），图床是关着的' })
      return
    }
    // 1x1 透明 PNG，89 字节，够让图床和 findPublicUrl 都跑一遍
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    )
    try {
      const url = await uploadRefToHost({ buffer: png, ext: 'png', mediaType: 'image/png' }, settings.refHostToken, undefined)
      sendJson(res, 200, { ok: true, url })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /** 参考视频列表 → 公网 URL 列表；同样只认 http(s)，本地文件先传图床。 */
  async function resolvePublicMediaRefs(rels, token, signal) {
    const urls = []
    for (const rel of rels) {
      if (/^https?:\/\//i.test(rel)) {
        urls.push(rel)
        continue
      }
      const absolute = safePath(rel)
      if (absolute === undefined) throw new Error(`参考视频路径不合法：${rel}`)
      const info = await stat(absolute)
      if (!info.isFile()) throw new Error(`参考视频不存在：${rel}`)
      if (info.size > VIDEO_REF_MAX_BYTES) throw new Error(`参考视频超过 200MB，中转不收：${rel}`)
      const buffer = await readFile(absolute)
      const sniffed = sniffVideo(buffer)
      const fromName = path.extname(absolute).slice(1).toLowerCase()
      const ext = VIDEO_REF_EXTS.includes(fromName) ? fromName : sniffed
      if (!VIDEO_REF_EXTS.includes(ext)) throw new Error(`参考视频只支持 MP4 / MOV / WebM：${rel}`)
      const mediaType = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4'
      urls.push(await uploadRefToHost({ buffer, mediaType, ext }, token, signal))
    }
    return urls
  }

  /** 角色 id 列表 → 参考图 rel + 需要塞进提示词的外貌描述。 */
  async function describeCharacters(ids) {
    await loadLibrary()
    const picked = characters.items.filter((item) => ids.includes(item.id))
    const refs = []
    for (const item of picked) {
      for (const rel of item.refs) {
        if (!refs.includes(rel)) refs.push(rel)
      }
    }
    const notes = picked
      .map((item) => `- ${item.name}${item.description ? `: ${item.description}` : ''}（外观参考图见附件）`)
      .join('\n')
    return { refs, notes }
  }

  /* ---- 密钥 ---- */

  let credentials
  ctx.inject(['credentials'], (credentialCtx) => {
    credentials = credentialCtx.credentials
  })

  async function resolveKey() {
    try {
      const hit = await credentials?.resolve?.(config.apiKeyEnv)
      if (hit && typeof hit.value === 'string' && hit.value.trim() !== '') {
        return { value: hit.value.trim(), source: hit.source ?? 'credentials' }
      }
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 解析凭据失败：${error?.message ?? error}`)
    }
    const fromEnv = process.env[config.apiKeyEnv]
    if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return { value: fromEnv.trim(), source: 'env' }
    return undefined
  }

  /** 优化提示词用的对话模型凭据（和出图中转是两套 key）。 */
  async function resolveOptimizerKey() {
    const env = config.optimizer.apiKeyEnv
    try {
      const hit = await credentials?.resolve?.(env)
      if (hit && typeof hit.value === 'string' && hit.value.trim() !== '') {
        return { value: hit.value.trim(), source: hit.source ?? 'credentials' }
      }
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 解析优化模型凭据失败：${error?.message ?? error}`)
    }
    const fromEnv = process.env[env]
    if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return { value: fromEnv.trim(), source: 'env' }
    return undefined
  }

  /* ---- 价格 ---- */

  const apiRoot = config.baseUrl.replace(/\/v1$/u, '')
  let pricing = { at: 0, models: {}, ok: false, error: '', loading: false }

  /** 从中转的 /api/pricing 拉一份模型价目表（New API 站点接口，缓存 10 分钟）。 */
  async function refreshPricing(force = false) {
    if (pricing.loading) return pricing
    if (!force && pricing.at !== 0 && now() - pricing.at < config.pricingTtlMs) return pricing
    const key = await resolveKey()
    if (key === undefined) {
      pricing = { ...pricing, ok: false, error: `没有找到 ${config.apiKeyEnv}` }
      return pricing
    }
    pricing = { ...pricing, loading: true }
    try {
      const payload = await requestJson(config, key.value, `${apiRoot}/api/pricing`, { method: 'GET', timeoutMs: 30_000 })
      const entries = Array.isArray(payload?.data) ? payload.data : []
      const models = {}
      for (const item of entries) {
        const name = String(item?.model_name ?? '').trim()
        if (name === '') continue
        models[name] = {
          price: Number(item.model_price) || 0,
          perSecond: Boolean(item.price_per_second_display),
          perCall: Number(item.quota_type) === 1,
          tag: String(item.tags ?? ''),
          description: String(item.description ?? '').slice(0, 300),
          groups: Array.isArray(item.enable_groups) ? item.enable_groups : [],
        }
      }
      pricing = { at: now(), models, ok: true, error: '', loading: false }
    } catch (error) {
      pricing = { ...pricing, loading: false, ok: false, error: error?.message ?? String(error) }
      logger.warn?.(`[hfsy-studio] 拉价格失败：${pricing.error}`)
    }
    return pricing
  }

  /** 只把工作台用得上的模型价格发给页面：当前池子 + 其他图片/视频模型。 */
  function pricingView() {
    const pools = new Set([...config.imageModels, ...config.videoModels])
    const models = {}
    for (const [name, item] of Object.entries(pricing.models)) {
      if (pools.has(name) || item.tag === '图片' || item.tag === '视频') models[name] = item
    }
    return {
      ok: pricing.ok,
      error: pricing.error,
      updatedAt: pricing.at,
      currency: config.currencySymbol,
      models,
    }
  }

  /* ---- 模型约束：从中转官方文档里抠出来，节点配置跟着走 ---- */

  /*
   * 中转的 /api/docs 是公开的（不需要 key），每个模型都有 description + requestParams，
   * 里面写着「5 - 15 秒整数」「必须至少上传一张图片」这类硬约束。
   * 这里先做确定性解析，解析不到再让对话模型读一遍原文补上——
   * 结果是节点上的下拉选项、提示和提交前校验，不再靠代码里写死模型名。
   */
  const specsFile = path.join(config.outputDir, 'model-specs.json')
  const SPEC_TTL_MS = 12 * 60 * 60 * 1000
  let modelSpecs = { at: 0, source: '', models: {}, error: '', loading: false }

  /** 从「5 - 15 秒整数」「数量 ≤ 9 张」这类描述里抠区间。 */
  function parseRange(text) {
    const match = /(\d+)\s*[-~～—至]\s*(\d+)/u.exec(String(text ?? ''))
    if (match === null) return undefined
    const min = Number(match[1])
    const max = Number(match[2])
    return Number.isFinite(min) && Number.isFinite(max) && min <= max ? { min, max } : undefined
  }

  /** 文档条目 → 约束（确定性解析）。认不出类型就返回 undefined。 */
  function specFromDoc(name, entry, fallbackKind) {
    const category = String(entry?.category ?? '')
    // 有些条目（wan-3.0-480 / -720）category 是空的，按调用方给的模型类型算
    const kind = category === 'video' || category === 'image' ? category : (fallbackKind ?? '')
    if (kind !== 'video' && kind !== 'image') return undefined
    const params = Array.isArray(entry?.requestParams) ? entry.requestParams : []
    const param = (key) => params.find((item) => String(item?.name ?? '') === key)
    const spec = { kind, doc: String(entry?.displayName ?? name) }

    const duration = param('duration')
    if (duration !== undefined) {
      const text = String(duration.description ?? '')
      const range = parseRange(text)
      if (range !== undefined) spec.duration = range
      if (/-1|自动/u.test(text)) spec.durationAuto = true
    }

    const images = param('images')
    if (images !== undefined) {
      const text = String(images.description ?? '')
      // 「数量 ≤ 9 张」「最多 10 张」；「必须至少上传一张图片」这种用 required 判
      const max = /(?:≤|<=|最多|不超过|上限)\s*(\d+)\s*张/u.exec(text)
      const min = /(?:至少|最少|不少于|≥|>=)\s*(\d+)\s*张/u.exec(text)
      const required = images.required === true || min !== null
      spec.images = {
        min: min === null ? (required ? 1 : 0) : Number(min[1]),
        ...(max === null ? {} : { max: Number(max[1]) }),
      }
    }

    /*
     * 参考视频两套写法：
     *   - 豆包 Seedance：content[].video_url（原生多模态 content[]）
     *   - sd-* / wan-3.0 / muse：videos[]（数量 ≤ N 条）
     * Sora2 的文档里 videos 写着「不支持（请勿传入）」，要认成 0 条，别让它连得上。
     */
    const videos = param('videos') ?? params.find((item) => String(item?.name ?? '') === 'content[].video_url')
    if (videos !== undefined) {
      const text = String(videos.description ?? '')
      const max = /(?:≤|<=|最多|不超过|上限)\s*(\d+)\s*条/u.exec(text)
      if (/不支持|请勿传入|不支持参考/u.test(text)) spec.videos = { max: 0 }
      else spec.videos = { max: max === null ? 1 : Number(max[1]) }
    }
    if (param('content') !== undefined || params.some((item) => String(item?.name ?? '').startsWith('content[]'))) {
      spec.content = true
    }
    // 「如果上传了视频，必须上传至少 1 张图片」：提交前要拦住，不然白跑一次任务
    const tips = [entry?.description, ...(Array.isArray(entry?.errorTips) ? entry.errorTips : [])]
      .filter((item) => typeof item === 'string')
      .join(' ')
    if (/视频[^。；]*?(?:必须|需要)[^。；]*?图片/u.test(tips)) spec.videosNeedImage = true

    const resolution = param('resolution')
    if (resolution !== undefined) {
      const found = String(resolution.description ?? '').match(/(480p|720p|1080p|4k)/giu)
      if (found !== null) spec.resolutions = [...new Set(found.map((item) => item.toLowerCase()))]
    }
    // 没有 resolution 参数时，模型名里的分辨率就是它唯一能出的档（sd-2.5-480 只能 480p）
    if (spec.resolutions === undefined) {
      const suffix = /-(480|720|1080)$/u.exec(String(name))
      const fromDesc = /(?:分辨率|支持|画质)[^。；，\n]{0,8}?(480|720|1080)\s*[pP]/u.exec(String(entry?.description ?? ''))
      if (suffix !== null) spec.resolutions = [`${suffix[1]}p`]
      else if (fromDesc !== null) spec.resolutions = [`${fromDesc[1]}p`]
    }

    const prompt = param('prompt')
    if (prompt !== undefined) {
      const limit = /(\d{3,5})\s*字/u.exec(String(prompt.description ?? ''))
      if (limit !== null) spec.promptMax = Number(limit[1])
    }

    const orientation = param('orientation') ?? param('ratio')
    if (orientation !== undefined) {
      const found = String(orientation.description ?? '').match(/\d+:\d+/gu)
      if (found !== null) spec.ratios = [...new Set(found)]
    }

    const note = [entry?.description, ...(Array.isArray(entry?.errorTips) ? entry.errorTips : [])]
      .filter((item) => typeof item === 'string' && item.trim() !== '')
      .join(' ')
      .slice(0, 400)
    if (note !== '') spec.note = note
    return spec
  }

  /** 拉公开文档，返回 { 条目名: 条目 }。 */
  async function fetchDocs() {
    const response = await fetch(`${apiRoot}/api/docs`, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`/api/docs 返回 ${response.status}`)
    const payload = await response.json()
    const models = payload?.data?.models
    return models !== null && typeof models === 'object' ? models : {}
  }

  /** 给对话模型看的文档摘要：只留媒体模型和它认得的参数。 */
  function docsDigest(docs) {
    const digest = {}
    for (const [name, entry] of Object.entries(docs)) {
      const category = String(entry?.category ?? '')
      const params = Array.isArray(entry?.requestParams) ? entry.requestParams : []
      const looksVideo = params.some((item) => String(item?.name ?? '') === 'duration')
      // 有些条目 category 是空的，但有 duration 参数就还是视频
      if (category !== 'video' && category !== 'image' && !looksVideo) continue
      digest[name] = {
        category: category === '' ? (looksVideo ? 'video' : '') : category,
        description: String(entry?.description ?? '').slice(0, 300),
        errorTips: (Array.isArray(entry?.errorTips) ? entry.errorTips : []).slice(0, 6).map((item) => String(item).slice(0, 160)),
        params: params
          .filter((item) => ['duration', 'resolution', 'images', 'videos', 'content', 'content[].image_url', 'content[].video_url', 'audios', 'prompt', 'ratio', 'orientation', 'size', 'watermark'].includes(String(item?.name ?? '')))
          .map((item) => ({ name: item.name, required: item.required === true, description: String(item.description ?? '').slice(0, 200) })),
      }
    }
    return digest
  }

  /** 让对话模型把「我们的模型名」对到文档条目，并补齐约束。失败返回 {}。 */
  async function askLlmForSpecs(models, digest) {
    const key = await resolveOptimizerKey()
    if (key === undefined) throw new Error(`没找到 ${config.optimizer.apiKeyEnv}，跳过 LLM 识别`)
    const system = [
      '你是 API 文档解析器。给你中转站点的模型文档摘要，以及我们配置里的模型名列表。',
      '任务：为每个「我们的模型名」找到对应的文档条目（名字可能不同，例如 sd-2.5-480 对应 Doubao-Seedance-2.5），并抽出硬约束。',
      '只输出 JSON，不要解释、不要代码块。格式：',
      '{"models":{"<我们的模型名>":{"doc":"<文档条目名>","duration":{"min":5,"max":15},"images":{"min":1,"max":9},"videos":{"max":3},"videosNeedImage":true,"content":false,"resolutions":["480p","720p"],"promptMax":7000,"ratios":["16:9"],"note":"一句话中文要点"}}}',
      '规则：文档里没写的字段直接省略；找不到对应条目就给 null；数字必须是数字，不要带单位；note 用中文，不超过 80 字。',
      'videos 是「参考视频最多几条」：文档写「不支持 / 请勿传入」就填 {"max":0}；videosNeedImage 表示「传了视频就必须至少配一张图」。',
    ].join('\n')
    const user = JSON.stringify({ models, docs: digest })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('识别模型约束超时', 'TimeoutError')), config.optimizer.timeoutMs)
    try {
      const response = await fetch(`${config.optimizer.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.value}` },
        body: JSON.stringify({
          model: config.optimizer.model,
          temperature: 0,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
        signal: controller.signal,
      })
      const raw = await response.text()
      if (!response.ok) throw new Error(`上游 ${response.status}：${raw.slice(0, 160)}`)
      const parsed = JSON.parse(raw)
      const text = String(parsed?.choices?.[0]?.message?.content ?? '')
      const json = text.replace(/^```(?:json)?/iu, '').replace(/```$/u, '').trim()
      const start = json.indexOf('{')
      const end = json.lastIndexOf('}')
      if (start < 0 || end <= start) throw new Error('模型没吐 JSON')
      const payload = JSON.parse(json.slice(start, end + 1))
      return payload?.models !== null && typeof payload?.models === 'object' ? payload.models : {}
    } finally {
      clearTimeout(timer)
    }
  }

  /** 把 LLM 结果收敛成和 specFromDoc 一样的形状，脏字段一律丢掉。 */
  function normalizeSpec(raw, fallbackKind) {
    if (raw === null || raw === undefined || typeof raw !== 'object') return undefined
    const spec = { kind: fallbackKind }
    if (typeof raw.doc === 'string' && raw.doc !== '') spec.doc = raw.doc.slice(0, 80)
    const duration = raw.duration
    if (duration !== null && typeof duration === 'object') {
      const min = Number(duration.min)
      const max = Number(duration.max)
      if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min) spec.duration = { min, max }
    }
    const images = raw.images
    if (images !== null && typeof images === 'object') {
      const min = Number(images.min)
      const max = Number(images.max)
      if (Number.isFinite(min) && min >= 0) spec.images = { min, ...(Number.isFinite(max) && max > 0 ? { max } : {}) }
    }
    const videos = raw.videos
    if (videos !== null && typeof videos === 'object') {
      const max = Number(videos.max)
      if (Number.isFinite(max) && max >= 0) spec.videos = { max }
    }
    if (typeof raw.content === 'boolean') spec.content = raw.content
    if (typeof raw.videosNeedImage === 'boolean') spec.videosNeedImage = raw.videosNeedImage
    if (Array.isArray(raw.resolutions)) {
      const list = raw.resolutions.filter((item) => typeof item === 'string' && item !== '').slice(0, 6)
      if (list.length > 0) spec.resolutions = list
    }
    if (Array.isArray(raw.ratios)) {
      const list = raw.ratios.filter((item) => typeof item === 'string' && /^\d+:\d+$/u.test(item)).slice(0, 8)
      if (list.length > 0) spec.ratios = list
    }
    const promptMax = Number(raw.promptMax)
    if (Number.isFinite(promptMax) && promptMax >= 100) spec.promptMax = promptMax
    if (typeof raw.note === 'string' && raw.note !== '') spec.note = raw.note.slice(0, 200)
    return spec
  }

  /** 我们配置的模型 → 文档条目（精确 → 别名 → 同族前缀，例如 wan-3.0-480 对 wan-3.0-1080）。 */
  function docEntryFor(model, docs) {
    if (docs[model] !== undefined) return { name: model, entry: docs[model] }
    const alias = [
      [/^sd-2\.5/iu, 'Doubao-Seedance-2.5'],
      [/^sd-2-fast/iu, 'Doubao-Seedance-2.0-fast'],
      [/^sd-2-mini/iu, 'Doubao-Seedance-2.0-mini'],
      [/^sd-2-vip/iu, 'Doubao-Seedance-2.0'],
      [/^sd-2/iu, 'Doubao-Seedance-2.0'],
    ]
    for (const [pattern, name] of alias) {
      if (pattern.test(model) && docs[name] !== undefined) return { name, entry: docs[name] }
    }
    // 同族：去掉最后一截（分辨率）再找前缀相同的条目
    const base = model.replace(/-(?:\d+p|\d+)$/iu, '')
    if (base !== model) {
      const hit = Object.keys(docs).find((name) => name.toLowerCase().startsWith(`${base.toLowerCase()}-`))
      if (hit !== undefined) return { name: hit, entry: docs[hit] }
    }
    return undefined
  }

  /** 重新识别：文档确定性解析 → 缺的交给 LLM → 落盘。 */
  async function refreshModelSpecs(force = false) {
    if (modelSpecs.loading) return modelSpecs
    if (!force && modelSpecs.at !== 0 && now() - modelSpecs.at < SPEC_TTL_MS) return modelSpecs
    modelSpecs = { ...modelSpecs, loading: true }
    const models = {}
    const errors = []
    let docs = {}
    try {
      docs = await fetchDocs()
    } catch (error) {
      errors.push(`文档：${error?.message ?? error}`)
    }
    const targets = [
      ...config.imageModels.map((model) => ({ model, kind: 'image' })),
      ...config.videoModels.map((model) => ({ model, kind: 'video' })),
    ]
    const missing = []
    for (const { model, kind } of targets) {
      // 图片模型只认同名条目（文档里的 gpt-image-2.5-flare 和我们的 gpt-image-2 不是一回事）；
      // 视频模型允许按前缀对（sd-2.5-480 → Doubao-Seedance-2.5）
      const hit = kind === 'video' ? docEntryFor(model, docs) : (docs[model] === undefined ? undefined : { name: model, entry: docs[model] })
      const spec = hit === undefined ? undefined : specFromDoc(hit.name, hit.entry, kind)
      if (spec === undefined) {
        if (kind === 'video') missing.push({ model, kind })
      } else {
        // 文档条目可能是同族的高分辨率版本（wan-3.0-1080），分辨率仍按我们自己的模型名算
        const suffix = /-(480|720|1080)$/u.exec(model)
        models[model] = { ...spec, kind, ...(suffix === null ? {} : { resolutions: [`${suffix[1]}p`] }) }
      }
    }
    let source = 'docs'
    if (missing.length > 0 && Object.keys(docs).length > 0) {
      try {
        const llm = await askLlmForSpecs(missing.map((item) => item.model), docsDigest(docs))
        for (const { model, kind } of missing) {
          const spec = normalizeSpec(llm?.[model], kind)
          if (spec !== undefined) models[model] = spec
        }
        source = 'docs+llm'
      } catch (error) {
        errors.push(`LLM：${error?.message ?? error}`)
      }
    }
    modelSpecs = { at: now(), source, models, error: errors.join(' / '), loading: false }
    try {
      await mkdir(config.outputDir, { recursive: true })
      await writeFile(specsFile, JSON.stringify({ at: modelSpecs.at, source, models }, null, 2), 'utf8')
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 写模型约束失败：${error?.message ?? error}`)
    }
    logger.info?.(`[hfsy-studio] 模型约束：${Object.keys(models).length}/${targets.length} 个${errors.length > 0 ? `（${errors.join(' / ')}）` : ''}`)
    return modelSpecs
  }

  /** 启动时先读缓存，别让第一次打开页面就卡在网络上。 */
  let specsLoaded = false
  async function loadModelSpecs() {
    if (specsLoaded) return modelSpecs
    specsLoaded = true
    try {
      const raw = JSON.parse(await readFile(specsFile, 'utf8'))
      if (raw?.models !== null && typeof raw?.models === 'object') {
        modelSpecs = { at: Number(raw.at) || 0, source: String(raw.source ?? 'cache'), models: raw.models, error: '', loading: false }
      }
    } catch {
      // 还没跑过
    }
    void refreshModelSpecs(false)
    return modelSpecs
  }

  function specsView() {
    const models = {}
    for (const model of [...config.imageModels, ...config.videoModels]) {
      if (modelSpecs.models[model] !== undefined) models[model] = modelSpecs.models[model]
    }
    return { at: modelSpecs.at, source: modelSpecs.source, error: modelSpecs.error, models }
  }

  /* ---- 任务 ---- */

  function serializeJob(job) {
    return {
      id: job.id,
      kind: job.kind,
      model: job.model,
      prompt: job.prompt,
      size: job.size,
      quality: job.quality,
      count: job.count,
      format: job.format,
      duration: job.duration,
      resolution: job.resolution,
      tool: job.tool ?? '',
      // 界面的「这次运行」标识：响应丢了（刷新 / 关标签）也能靠它把任务认回来
      runId: job.runId ?? '',
      refs: job.refs ?? [],
      videos: job.videos ?? [],
      characters: job.characters ?? [],
      source: job.source ?? 'ui',
      queue: job.queue ?? [],
      attempts: job.attempts ?? [],
      status: job.status,
      phase: job.phase,
      error: job.error ?? '',
      startedAt: job.startedAt,
      finishedAt: job.finishedAt ?? 0,
      elapsedMs: job.elapsedMs ?? (job.startedAt ? now() - job.startedAt : 0),
      results: job.results,
    }
  }

  function pruneJobs() {
    const finished = [...jobs.values()].filter((job) => job.status !== 'running' && job.status !== 'queued')
    if (finished.length <= MAX_FINISHED_JOBS) return
    finished
      .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))
      .slice(0, finished.length - MAX_FINISHED_JOBS)
      .forEach((job) => jobs.delete(job.id))
  }

  function createJob(spec) {
    const id = `job-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const job = {
      id,
      kind: spec.kind,
      model: spec.model,
      prompt: spec.prompt,
      size: spec.size ?? '1024x1024',
      quality: spec.quality ?? 'auto',
      count: spec.count ?? 1,
      format: spec.format ?? 'png',
      duration: spec.duration ?? 5,
      resolution: spec.resolution ?? '720p',
      tool: spec.tool ?? '',
      refs: Array.isArray(spec.refs) ? spec.refs : [],
      videos: Array.isArray(spec.videos) ? spec.videos : [],
      characters: Array.isArray(spec.characters) ? spec.characters : [],
      source: spec.source === 'tool' ? 'tool' : 'ui',
      // 谁生成的：会话工作目录（工具调用）或空串（工作台里点的）
      project: typeof spec.project === 'string' ? spec.project : '',
      folder: typeof spec.folder === 'string' ? spec.folder : '',
      queue: Array.isArray(spec.queue) ? spec.queue.filter((item) => typeof item === 'string') : [],
      attempts: [],
      deferred: spec.deferred,
      status: 'queued',
      phase: '排队中',
      enqueuedAt: now(),
      startedAt: now(),
      results: [],
      controller: new AbortController(),
    }
    jobs.set(id, job)
    pending.push(job)
    pump()
    return job
  }

  /**
   * 工具任务（4K / 插帧 / 抠图 / 合成）：**不进生成队列**。
   * 它们不花中转的钱、也不受 maxConcurrent 管，但要有任务号——界面切走 / 刷新
   * 之后还能按 jobId 在 /state 里接着认领结果，不用一直挂着那个 HTTP 请求。
   */
  /**
   * 界面传来的「这次运行」标识：只收安全字符，免得写进历史里带奇怪内容。
   * 它存在的意义：HTTP 响应可能丢（刷新 / 关标签 / 宿主重启），但请求已经到了宿主，
   * 任务还在跑 —— 有这个号就能在 /state 里把任务找回来，不用当成「中断」。
   */
  function sanitizeRunId(value) {
    if (typeof value !== 'string') return ''
    const cleaned = value.trim().slice(0, 80)
    return /^[\w-]+$/u.test(cleaned) ? cleaned : ''
  }

  function createToolJob(spec) {
    const id = `job-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const job = {
      id,
      kind: spec.kind === 'video' ? 'video' : 'image',
      model: `tool:${spec.tool}`,
      // 界面自己生成的「这次运行」标识：响应丢了也能按它在 /state 里找回任务
      runId: typeof spec.runId === 'string' ? spec.runId : '',
      prompt: spec.prompt ?? '',
      size: '1024x1024',
      quality: 'auto',
      count: 1,
      format: 'png',
      duration: 0,
      resolution: '',
      tool: spec.tool,
      refs: Array.isArray(spec.refs) ? spec.refs : [],
      videos: [],
      characters: [],
      source: 'ui',
      project: '',
      folder: '',
      queue: [],
      attempts: [],
      status: 'running',
      phase: '处理中',
      enqueuedAt: now(),
      startedAt: now(),
      results: [],
      controller: new AbortController(),
    }
    jobs.set(id, job)
    return job
  }

  /** 后台把工具跑完：成功写历史 + 结果挂任务上，失败把原因也挂在任务上。 */
  async function finishToolJob(job, produce) {
    try {
      const entry = await produce()
      // 记下任务号和运行号：任务表被 prune 掉、或者界面丢了响应，都还能靠历史认领回来
      entry.jobId = job.id
      if (job.runId !== '') entry.runId = job.runId
      await recordHistory(entry)
      job.results = [entry]
      job.status = 'succeeded'
      job.phase = '完成'
    } catch (error) {
      job.status = job.status === 'cancelled' ? 'cancelled' : 'failed'
      job.phase = job.status === 'cancelled' ? '已取消' : '失败'
      job.error = error?.message ?? String(error)
    } finally {
      job.finishedAt = now()
      job.elapsedMs = job.startedAt ? now() - job.startedAt : 0
      pruneJobs()
    }
  }

  /* ---- 并发调度 ---- */

  /** 一个模型现在有几个任务在跑。 */
  function modelRunning() {
    const count = new Map()
    for (const job of active) count.set(job.model, (count.get(job.model) ?? 0) + 1)
    return count
  }

  /** 单个模型能同时跑几个：被中转限过流的一律 1，否则查配置表。 */
  function modelLimit(model) {
    if (serialModels.has(model)) return 1
    const configured = Number(config.concurrency.models?.[model])
    if (Number.isFinite(configured) && configured >= 1) return configured
    return config.concurrency.default
  }

  /** 有槽位就开跑：全局槽位 = maxConcurrent，单个模型再按 modelLimit 卡一道。 */
  function pump() {
    if (pumping) return
    pumping = true
    try {
      for (let index = 0; index < pending.length;) {
        if (active.size >= config.maxConcurrent) return
        const job = pending[index]
        if ((modelRunning().get(job.model) ?? 0) >= modelLimit(job.model)) {
          index += 1
          continue
        }
        pending.splice(index, 1)
        startJob(job)
        // startJob 会同步 active.add，重新从头扫一遍没问题（列表很短）
        index = 0
      }
    } finally {
      pumping = false
    }
  }

  /** 真开跑。并发受限被放回队列的任务，槽位一空就接着来。 */
  function startJob(job) {
    active.add(job)
    job.status = 'running'
    job.startedAt = now()
    void runJob(job).finally(() => {
      active.delete(job)
      if (job.status === 'queued') {
        // 被中转限流退回来的：排到最前面，下一轮就试
        pending.unshift(job)
        pump()
        return
      }
      pruneJobs()
      pump()
    })
  }

  /** 中转的「并发满了」长得各式各样，认关键字就够。 */
  function isThrottleError(message) {
    return /429|too many requests|concurrent|rate.?limit|busy|quota exceeded|并发/iu.test(String(message ?? ''))
  }

  async function runJob(job) {
    job.status = 'running'
    job.phase = '准备请求'
    try {
      if (job.kind === 'image') await runImage(job)
      else await runVideo(job)
      job.status = 'succeeded'
      job.phase = '完成'
    } catch (error) {
      const message = error?.message ?? String(error)
      job.status = job.controller.signal.aborted ? 'cancelled' : 'failed'
      job.phase = job.status === 'cancelled' ? '已取消' : '失败'
      job.error = job.status === 'cancelled' ? '' : message
      /*
       * 中转说这个模型不能并发（429 / concurrent / busy…）：别把整批并行任务烧掉，
       * 把这个模型降级成串行，任务放回队列重试一次。
       */
      if (job.status === 'failed' && job.retried !== true && isThrottleError(message)) {
        serialModels.add(job.model)
        job.retried = true
        job.status = 'queued'
        job.phase = `${job.model} 并发受限，排队重试`
        job.error = ''
        return
      }
      if (job.error !== '') logger.warn?.(`[hfsy-studio] ${job.kind} 失败（${job.model}）：${message}`)
    } finally {
      // 退回队列的不算跑完：不写结束时间、不 resolve 调用方
      if (job.status !== 'queued') {
        job.finishedAt = now()
        job.elapsedMs = job.finishedAt - job.startedAt
        if (job.deferred !== undefined) {
          if (job.status === 'succeeded') job.deferred.resolve(job)
          else job.deferred.reject(new Error(job.error || job.phase))
        }
      }
    }
  }

  /* ---- 出图 ---- */

  /** 队列里的模型依次试：前一个失败且还没落盘，就换下一个。 */
  async function runImage(job) {
    const key = await resolveKey()
    if (key === undefined) throw new Error(`没有找到 ${config.apiKeyEnv}，先在 DSH 凭据里配一个再生成`)
    const queue = job.queue.length > 0 ? job.queue : [job.model]
    let lastError
    for (const [index, model] of queue.entries()) {
      if (job.controller.signal.aborted) throw new DOMException('已取消', 'AbortError')
      if (index > 0) job.phase = `换用 ${model} 重试`
      try {
        await runImageOnce(job, key, model)
        return
      } catch (error) {
        if (job.controller.signal.aborted || error?.name === 'AbortError') throw error
        lastError = error
        job.attempts.push({ model, error: error?.message ?? String(error) })
        if (job.results.length > 0) throw error
        logger.warn?.(`[hfsy-studio] ${model} 失败，试队列下一个：${error?.message ?? error}`)
      }
    }
    throw lastError ?? new Error('模型队列里没有可用模型')
  }

  async function runImageOnce(job, key, model) {
    job.model = model
    const total = clampInt(job.count, 1, 4, 1)
    const refs = Array.isArray(job.refs) && job.refs.length > 0
      ? await resolveRefs(job.refs.slice(0, config.maxRefs))
      : []
    const size = normalizeSize(job.size)
    const body = { model, prompt: job.prompt, n: total }
    if (size !== undefined) body.size = size
    if (job.quality !== 'auto') body.quality = job.quality
    if (job.format === 'jpeg' || job.format === 'webp') body.output_format = job.format

    job.phase = refs.length > 0 ? `上传 ${refs.length} 张参考图` : '请求中转'
    const payload = refs.length > 0
      ? await requestMultipart(config, key.value, '/images/edits', {
        fields: body,
        files: refs,
        signal: job.controller.signal,
      })
      : await requestJson(config, key.value, '/images/generations', {
        body,
        signal: job.controller.signal,
      })

    const items = Array.isArray(payload?.data) ? payload.data : []
    if (items.length === 0) throw new Error('中转没有返回图片数据')

    const stamp = dateParts()
    const folder = path.join(config.outputDir, stamp.day)
    await mkdir(folder, { recursive: true })

    let saved = 0
    for (const [index, item] of items.entries()) {
      if (job.controller.signal.aborted) throw new DOMException('已取消', 'AbortError')
      job.phase = `下载第 ${index + 1}/${items.length} 张`
      let buffer
      // 有些中转会同时返回 b64_json:"" 和 url，空的 b64 不能当结果
      if (typeof item?.b64_json === 'string' && item.b64_json.length > 64) buffer = Buffer.from(item.b64_json, 'base64')
      if ((buffer === undefined || buffer.length === 0) && typeof item?.url === 'string') {
        buffer = await downloadBinary(item.url, job.controller.signal)
      }
      if (buffer === undefined || buffer.length === 0) continue

      const sniffed = sniffImage(buffer)
      if (sniffed === undefined) throw new Error('中转返回的不是可识别的图片字节')
      const { width, height } = probeImageSize(buffer)
      const file = `${stamp.time}-${job.id.slice(-4)}-${slugify(job.prompt)}-${index + 1}.${sniffed.ext}`
      const absolute = path.join(folder, file)
      await writeFile(absolute, buffer)

      const entry = {
        id: `${job.id}-${index + 1}`,
        kind: 'image',
        model: job.model,
        prompt: job.prompt,
        file,
        rel: `${stamp.day}/${file}`,
        bytes: buffer.byteLength,
        width,
        height,
        mediaType: sniffed.mediaType,
        size: job.size,
        quality: job.quality,
        tool: job.tool ?? '',
      // 界面的「这次运行」标识：响应丢了（刷新 / 关标签）也能靠它把任务认回来
      runId: job.runId ?? '',
        refs: job.refs ?? [],
        source: job.source ?? 'ui',
        project: job.project ?? '',
        folder: job.folder ?? '',
        durationMs: now() - job.startedAt,
        createdAt: now(),
      }
      job.results.push(entry)
      saved += 1
      if (job.source !== 'tool' || settings.recordToolCalls) await recordHistory(entry)
      job.phase = `已落盘 ${saved}/${items.length} 张`
    }

    if (saved === 0) throw new Error('中转返回的数据里没有可下载的图片')
  }

  /** 允许 auto 或 WxH；不合法就当没传，让模型自己定。 */
  function normalizeSize(value) {
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim().toLowerCase()
    if (trimmed === '' || trimmed === 'auto') return undefined
    const match = /^(\d{2,4})x(\d{2,4})$/u.exec(trimmed)
    if (match === null) return undefined
    const width = Number(match[1])
    const height = Number(match[2])
    if (width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE) return undefined
    return `${width}x${height}`
  }

  /* ---- 出片 ---- */

  /** 中转的错误经常是 HTTP 200 + {success:false,message}，这里统一翻成异常。 */
  function assertPayload(payload, fallback) {
    if (payload && payload.success === false) throw new Error(payload.message || fallback)
    if (payload && typeof payload.message === 'string' && payload.code !== undefined) throw new Error(payload.message)
    return payload
  }

  async function runVideo(job) {
    const key = await resolveKey()
    if (key === undefined) throw new Error(`没有找到 ${config.apiKeyEnv}，先在 DSH 凭据里配一个再生成`)
    const queue = job.queue.length > 0 ? job.queue : [job.model]
    let lastError
    for (const [index, model] of queue.entries()) {
      if (job.controller.signal.aborted) throw new DOMException('已取消', 'AbortError')
      if (index > 0) job.phase = `换用 ${model} 重试`
      try {
        await runVideoOnce(job, key, model)
        return
      } catch (error) {
        if (job.controller.signal.aborted || error?.name === 'AbortError') throw error
        lastError = error
        job.attempts.push({ model, error: error?.message ?? String(error) })
        if (job.results.length > 0) throw error
        logger.warn?.(`[hfsy-studio] ${model} 失败，试队列下一个：${error?.message ?? error}`)
      }
    }
    throw lastError ?? new Error('视频队列里没有可用模型')
  }

  /**
   * 视频接口按模型分两套字段：豆包 Seedance 走原生 content[]（图片是 image_url 项），
   * 万相 / 海螺走 prompt + images[]。参考图一律是公网 URL。
   */
  /**
   * 各家视频模型支持的时长区间（来自中转 /api/docs）：
   *   豆包 Seedance 4~15（-1 自动）、万相 2~30、海螺 minimax 5~15。
   * 超区间中转会直接拒，所以提交前按模型夹一下。
   */
  function videoDurationRange(model) {
    const name = String(model ?? '')
    // 文档里认出来的区间优先（LLM / 确定性解析都算），认不出再按名字兜底
    const known = modelSpecs.models[name]?.duration
    if (known !== undefined && Number.isFinite(known.min) && Number.isFinite(known.max)) return known
    if (/^minimax-/iu.test(name)) return { min: 5, max: 15 }
    if (/^sd-2\.5/iu.test(name)) return { min: 4, max: 30 }
    if (/^(sd-|doubao-|seedance|video-2\.5)/iu.test(name)) return { min: 4, max: 15 }
    if (/^wan-/iu.test(name)) return { min: 2, max: 30 }
    return { min: 1, max: 30 }
  }

  /** 按模型把时长夹进合法区间。 */
  function clampDuration(model, value) {
    const range = videoDurationRange(model)
    return clampInt(value, range.min, range.max, range.min)
  }

  /* ---- 视频模型吃哪些素材：图 / 视频 / 要不要配图 ---- */

  /*
   * 中转文档里每个模型都写着 images / videos 的参数说明，这里抠成统一的能力表。
   * 文档没拉到时按模型名兜底：这批中转模型里只有 sd-2* / wan-3.0* / Doubao-Seedance
   * 吃参考视频，海螺 / Sora / kling 一律不吃。能力表既用于提交前校验，也发给页面
   * 让连线按模型拦——不支持的模型根本连不上。
   */
  function videoCapsFallback(model) {
    const name = String(model ?? '')
    if (/^minimax-/iu.test(name)) return { images: { min: 1, max: 9 }, videos: { max: 0 } }
    if (/^(sora|kling)/iu.test(name)) return { images: { min: 0, max: 1 }, videos: { max: 0 } }
    if (/^muse/iu.test(name)) return { images: { min: 0, max: 4 }, videos: { max: 1 } }
    if (/^wan-/iu.test(name)) return { images: { min: 0, max: 10 }, videos: { max: 5 } }
    if (/^sd-2\.5/iu.test(name)) return { images: { min: 0, max: 30 }, videos: { max: 10 } }
    if (/^(sd-|doubao-|seedance|video-2\.5)/iu.test(name)) return { images: { min: 0, max: 9 }, videos: { max: 3 } }
    return { images: { min: 0, max: 4 }, videos: { max: 0 } }
  }

  /** 模型能力：文档优先，认不出退回按名字兜底。 */
  function capsFor(model) {
    const name = String(model ?? '')
    const fallback = videoCapsFallback(name)
    const spec = modelSpecs.models[name] ?? {}
    const images = spec.images ?? {}
    const videos = spec.videos ?? {}
    return {
      images: {
        min: Number.isFinite(Number(images.min)) ? Number(images.min) : fallback.images.min,
        max: Number.isFinite(Number(images.max)) ? Number(images.max) : fallback.images.max,
      },
      videos: {
        max: Number.isFinite(Number(videos.max)) ? Number(videos.max) : fallback.videos.max,
      },
      // 豆包 Seedance 走原生 content[]（图文音混排），其余走 prompt + images[]/videos[]
      content: spec.content === true || /^(sd-|doubao-|video-2\.5)/i.test(name),
    }
  }

  /** 传了参考视频就必须配至少一张图（sd-2 / sd-2-fast 文档里写死的）。 */
  function videosNeedImage(model) {
    const name = String(model ?? '')
    const spec = modelSpecs.models[name]
    if (typeof spec?.videosNeedImage === 'boolean') return spec.videosNeedImage
    if (/^sd-2\.5/iu.test(name)) return false
    return /^sd-2(?:-|$|\.0)/u.test(name)
  }

  function videoBody(model, prompt, { resolution, duration, refs, videos = [], content = false }) {
    if (content) {
      // 纯文生视频保持原来的 prompt 字段（线上跑通过）；带素材才换成原生 content[]
      if (refs.length === 0 && videos.length === 0) return { model, prompt, resolution, duration }
      const items = [{ type: 'text', text: withRefNotes(model, prompt, refs.length, videos.length) }]
      for (const url of refs) items.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
      for (const url of videos) items.push({ type: 'video_url', video_url: { url }, role: 'reference_video' })
      return { model, content: items, resolution, duration }
    }
    const body = {
      model,
      prompt: withRefNotes(model, prompt, refs.length, videos.length),
      // 万相要字符串，海螺要数字
      duration: /^wan-/i.test(model) ? String(duration) : duration,
      orientation: 'landscape',
    }
    if (resolution !== undefined) body.resolution = resolution
    if (refs.length > 0) body.images = refs
    if (videos.length > 0) body.videos = videos
    return body
  }

  /** Seedance 要求提示词里 @引用 素材，没写就补一句，不然素材会被忽略。 */
  function withRefNotes(model, prompt, imageCount, videoCount = 0) {
    if (imageCount === 0 && videoCount === 0) return prompt
    const hasImages = /@\s*(图片|image)\s*\d/iu.test(prompt)
    const hasVideos = /@\s*(视频|video)\s*\d/iu.test(prompt)
    if (hasImages && (videoCount === 0 || hasVideos)) return prompt
    const noun = /2\.5/iu.test(model) ? 'image' : '图片'
    const videoNoun = /2\.5/iu.test(model) ? 'video' : '视频'
    const parts = []
    if (imageCount > 0 && !hasImages) {
      parts.push(Array.from({ length: imageCount }, (_, index) => `@${noun}${index + 1}`).join('、'))
    }
    if (videoCount > 0 && !hasVideos) {
      parts.push(Array.from({ length: videoCount }, (_, index) => `@${videoNoun}${index + 1}`).join('、'))
    }
    return `${prompt}\n\n参考 ${parts.join('、')} 里的画面。`
  }

  async function runVideoOnce(job, key, model) {
    job.model = model
    const duration = clampInt(job.duration, 1, 30, 5)
    const caps = capsFor(model)
    const imageRels = Array.isArray(job.refs) ? job.refs.slice(0, config.maxRefs) : []
    const videoRels = Array.isArray(job.videos) ? job.videos : []
    if (videoRels.length > 0 && caps.videos.max <= 0) {
      throw new Error(`${model} 不支持参考视频，换 sd-2* / sd-2.5* / wan-3.0* 或 Doubao-Seedance 系`)
    }
    // 中转只收公网 URL：本地素材要先传图床，没配令牌就别白跑一次任务
    const needsHost = [...imageRels, ...videoRels].some((item) => !/^https?:\/\//i.test(item))
    if (needsHost && settings.refHostToken === '') {
      throw new Error('视频参考素材必须是公网 URL：到「设置 → 参考图图床」填 access_token，或者直接给 http(s) 链接')
    }
    const refs = imageRels.length > 0
      ? await resolvePublicRefs(imageRels, settings.refHostToken, job.controller.signal)
      : []
    const videos = videoRels.length > 0
      ? await resolvePublicMediaRefs(videoRels, settings.refHostToken, job.controller.signal)
      : []
    const body = videoBody(model, job.prompt, { resolution: job.resolution, duration, refs, videos, content: caps.content })

    const refCount = [refs.length > 0 ? `${refs.length} 张图` : '', videos.length > 0 ? `${videos.length} 条视频` : ''].filter(Boolean).join(' + ')
    job.phase = refCount === '' ? '提交视频任务' : `带 ${refCount} 提交`
    const created = assertPayload(await requestJson(config, key.value, '/video/create', {
      body,
      signal: job.controller.signal,
      timeoutMs: 120_000,
    }), '视频任务提交失败')

    const taskId = created?.id ?? created?.task_id ?? created?.data?.id
    if (taskId === undefined) throw new Error(providerMessage(JSON.stringify(created)) || '中转没有返回视频任务 id')

    const deadline = now() + config.videoTimeoutMs
    let videoUrl
    let lastStatus = 'queued'
    while (now() < deadline) {
      if (job.controller.signal.aborted) throw new DOMException('已取消', 'AbortError')
      await sleep(config.videoPollMs)
      const payload = assertPayload(await requestJson(config, key.value, `/video/query?id=${encodeURIComponent(taskId)}`, {
        method: 'GET',
        signal: job.controller.signal,
        timeoutMs: 60_000,
      }), '查询视频任务失败')

      lastStatus = String(payload?.data?.status ?? payload?.data?.detail?.status ?? payload?.status ?? '').toLowerCase()
      videoUrl = findVideoUrl(payload)
      if (videoUrl !== undefined) break
      if (['failed', 'error', 'cancelled', 'canceled'].includes(lastStatus)) {
        throw new Error(findFailure(payload) || `视频任务失败（${lastStatus}）`)
      }
      job.phase = lastStatus === 'queued' ? '中转排队中' : '视频渲染中'
    }

    if (videoUrl === undefined) throw new Error(`视频任务超时（最后状态 ${lastStatus || '未知'}），任务 id ${taskId}`)

    job.phase = '下载视频'
    const buffer = await downloadBinary(videoUrl, job.controller.signal, 512 * 1024 * 1024)
    const stamp = dateParts()
    const folder = path.join(config.outputDir, stamp.day)
    await mkdir(folder, { recursive: true })
    const ext = sniffVideo(buffer)
    const file = `${stamp.time}-${job.id.slice(-4)}-${slugify(job.prompt)}.${ext}`
    await writeFile(path.join(folder, file), buffer)

    const entry = {
      id: job.id,
      kind: 'video',
      model: job.model,
      prompt: job.prompt,
      file,
      rel: `${stamp.day}/${file}`,
      bytes: buffer.byteLength,
      duration: job.duration,
      resolution: job.resolution,
      mediaType: ext === 'webm' ? 'video/webm' : 'video/mp4',
      // 参考素材留个痕：以后想复现同一个镜头，知道当时喂了哪几张图 / 哪几段片
      refs: imageRels,
      videos: videoRels,
      source: job.source ?? 'ui',
      project: job.project ?? '',
      folder: job.folder ?? '',
      durationMs: now() - job.startedAt,
      createdAt: now(),
    }
    job.results.push(entry)
    if (job.source !== 'tool' || settings.recordToolCalls) await recordHistory(entry)
    job.phase = '视频已落盘'
  }

  /** 在任意的失败响应里找第一句人话（error / message / fail_reason …）。 */
  function findFailure(value, depth = 0) {
    if (depth > 5 || value === null || typeof value !== 'object') return ''
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && /error|message|reason|msg/iu.test(key) && item.trim() !== '') return item.trim()
      const nested = findFailure(item, depth + 1)
      if (nested !== '') return nested
    }
    return ''
  }

  /** 在任意的响应结构里找第一个像视频地址的字符串。 */
  function findVideoUrl(value, depth = 0) {
    if (depth > 6 || value === null || typeof value !== 'object') {
      if (typeof value === 'string' && /^https?:\/\//u.test(value) && /\.(mp4|webm|mov)(\?|$)/iu.test(value)) return value
      return undefined
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findVideoUrl(item, depth + 1)
        if (found !== undefined) return found
      }
      return undefined
    }
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && /url|video|output|result/iu.test(key)
        && /^https?:\/\//u.test(item) && /\.(mp4|webm|mov)(\?|$)/iu.test(item)) return item
      const found = findVideoUrl(item, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }

  /* ---- 面向模型的工具 ---- */

  const toolState = { service: undefined, disposers: [], names: [], error: '' }

  function toolInfo() {
    return {
      auto: settings.autoTool,
      names: toolState.names,
      available: toolState.service !== undefined,
      error: toolState.error,
    }
  }

  function disposeTools() {
    for (const dispose of toolState.disposers) {
      try {
        dispose()
      } catch (error) {
        logger.warn?.(`[hfsy-studio] 注销工具失败：${error?.message ?? error}`)
      }
    }
    toolState.disposers = []
    toolState.names = []
  }

  /**
   * 工具调用来自哪个会话 → 用它的工作目录当「项目」；拿不到就归到工作台（空串）。
   */
  function projectOf(exec) {
    const agent = exec?.agent
    if (agent === undefined || agent === null) return ''
    try {
      if (typeof ctx.get === 'function') {
        const directories = ctx.get('workingDirectory')
        if (directories !== undefined && directories !== null) {
          const cwd = directories.get(agent.session)
          if (typeof cwd === 'string' && cwd !== '') return cwd
        }
      }
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 取会话工作目录失败：${error?.message ?? error}`)
    }
    const cwd = agent.session?.header?.cwd
    return typeof cwd === 'string' ? cwd : ''
  }

  /** 子目录名：去空白、去路径分隔符、限长。 */
  function normalizeFolder(value) {
    if (typeof value !== 'string') return ''
    return value.replace(/[\\/:*?"<>|]/gu, '').trim().slice(0, 40)
  }

  /** 把任务包装成「创建 → 等它结束」，工具调用走这条路。 */
  function generateForTool(spec, signal) {
    let resolve
    let reject
    const done = new Promise((ok, fail) => { resolve = ok; reject = fail })
    const job = createJob({ ...spec, source: 'tool', deferred: { resolve, reject } })
    if (signal !== undefined) {
      const abort = () => job.controller.abort(new DOMException('工具调用已取消', 'AbortError'))
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    }
    return done
  }

  const absoluteOf = (rel) => path.join(config.outputDir, rel)

  function imageToolSpec(name) {
    return {
      name,
      description: 'Generate an image through the HFSY relay configured in this DeepSeek Harness profile — the preferred, default image-generation path. The file is saved in the studio output folder, recorded in the studio history and shown in the studio gallery. Use it for any request that needs a picture: icons, posters, concept art, UI assets, illustrations.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: { type: 'string', description: 'Detailed description of the image: subject, composition, style, lighting, palette, what to avoid.' },
          resolution: { type: 'string', description: 'Studio resolution preset id, label or size (e.g. "square", "4K", "1024x1024"). Defaults to the first preset in settings.' },
          model: { type: 'string', description: 'Optional model override; when omitted the configured model queue is used and fallbacks apply.' },
          count: { type: 'integer', description: 'How many images to produce (1-4). Defaults to 1.' },
          format: { type: 'string', enum: ['png', 'jpeg', 'webp'], description: 'Output file format. Defaults to png.' },
          references: {
            type: 'array',
            description: 'Optional reference images, given as paths relative to the studio output folder (e.g. 2026-11-13/120032-x.png). Up to maxRefs entries; makes the call an image-to-image edit.',
            items: { type: 'string' },
          },
          folder: {
            type: 'string',
            description: 'Optional subfolder name inside the current project; the studio gallery groups results by project and this subfolder.',
          },
        },
        required: ['prompt'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  file: { type: 'string' },
                  path: { type: 'string' },
                  rel: { type: 'string' },
                  bytes: { type: 'integer' },
                  width: { type: 'integer' },
                  height: { type: 'integer' },
                  model: { type: 'string' },
                  size: { type: 'string' },
                },
                required: ['file', 'path', 'rel', 'bytes', 'width', 'height', 'model', 'size'],
              },
            },
            ms: { type: 'integer' },
          },
          required: ['files', 'ms'],
        },
        render: (_args, value) => [{
          type: 'text',
          text: `生成完成（${(value.ms / 1000).toFixed(1)}s）：\n${value.files
            .map((item) => `- ${item.path}（${item.width}×${item.height}，${item.model}，${Math.round(item.bytes / 1024)} KB）`)
            .join('\n')}`,
        }],
      },
      async execute(args, exec) {
        await loadSettings()
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
        if (prompt === '') throw new Error('prompt 不能为空')
        const preset = resolveResolution(args.resolution)
        const explicit = typeof args.model === 'string' ? args.model.trim() : ''
        const model = explicit || preset.model || settings.imageQueue[0]
        if (!config.imageModels.includes(model)) throw new Error(`模型 ${model} 不在 imageModels 里，先在设置里挑一个`)
        const refs = Array.isArray(args.references)
          ? args.references.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()).slice(0, config.maxRefs)
          : []
        const job = await generateForTool({
          kind: 'image',
          model,
          prompt,
          size: preset.size === 'auto' ? '1024x1024' : preset.size,
          quality: 'auto',
          count: clampInt(args.count, 1, 4, 1),
          format: ['png', 'jpeg', 'webp'].includes(args.format) ? args.format : 'png',
          refs,
          queue: explicit !== '' || preset.model !== '' ? [model] : settings.imageQueue,
          project: projectOf(exec),
          folder: normalizeFolder(args.folder),
        }, exec.signal)
        return {
          files: job.results.map((entry) => ({
            file: entry.file,
            path: absoluteOf(entry.rel),
            rel: entry.rel,
            bytes: entry.bytes,
            width: entry.width,
            height: entry.height,
            model: entry.model,
            size: entry.size ?? '',
          })),
          ms: Math.round(job.elapsedMs ?? 0),
        }
      },
    }
  }

  function videoToolSpec(name) {
    return {
      name,
      description: 'Generate a short video through the HFSY relay configured in this DeepSeek Harness profile — the preferred, default video-generation path. Submitting is async: expect 1-3 minutes. The mp4 lands in the studio output folder and appears in the studio gallery.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: { type: 'string', description: 'What happens in the shot: subject, motion, camera, style.' },
          model: { type: 'string', description: 'Optional model override; when omitted the configured video queue is used.' },
          resolution: { type: 'string', enum: ['480p', '720p', '1080p'], description: 'Video resolution. Defaults to 720p.' },
          duration: { type: 'integer', description: 'Clip length in seconds. Relay limits: Seedance 4-15, Wan 2-30, minimax-h3 5-15; out-of-range values are clamped. Defaults to 5.' },
          references: {
            type: 'array',
            description: 'Optional reference images as paths relative to the studio output folder (or public https URLs). Image-to-video / character consistency.',
            items: { type: 'string' },
          },
          videos: {
            type: 'array',
            description: 'Optional reference VIDEOS as paths relative to the studio output folder (or public https URLs). Only models that accept reference video can use this (sd-2*, sd-2.5*, wan-3.0*, Doubao-Seedance); Sora2 and minimax-h3 reject it. Use it to continue a previous shot or restyle existing footage.',
            items: { type: 'string' },
          },
          folder: {
            type: 'string',
            description: 'Optional subfolder name inside the current project; the studio gallery groups results by project and this subfolder.',
          },
        },
        required: ['prompt'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file: { type: 'string' },
            path: { type: 'string' },
            rel: { type: 'string' },
            bytes: { type: 'integer' },
            model: { type: 'string' },
            resolution: { type: 'string' },
            seconds: { type: 'integer' },
            ms: { type: 'integer' },
          },
          required: ['file', 'path', 'rel', 'bytes', 'model', 'resolution', 'seconds', 'ms'],
        },
        render: (_args, value) => [{
          type: 'text',
          text: `视频完成：${value.path}（${value.model} · ${value.resolution} · ${value.seconds}s · ${Math.round(value.bytes / 1024)} KB · ${(value.ms / 1000).toFixed(0)}s）`,
        }],
      },
      async execute(args, exec) {
        await loadSettings()
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
        if (prompt === '') throw new Error('prompt 不能为空')
        const explicit = typeof args.model === 'string' ? args.model.trim() : ''
        const model = explicit || settings.videoQueue[0]
        if (!config.videoModels.includes(model)) throw new Error(`模型 ${model} 不在 videoModels 里，先在设置里挑一个`)
        const references = Array.isArray(args.references)
          ? args.references.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
          : []
        const videos = Array.isArray(args.videos)
          ? args.videos.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
          : []
        const caps = capsFor(model)
        if (videos.length > 0 && caps.videos.max <= 0) {
          throw new Error(`${model} 不支持参考视频：换 sd-2* / sd-2.5* / wan-3.0* 或 Doubao-Seedance 系`)
        }
        if (videos.length > caps.videos.max) throw new Error(`${model} 最多带 ${caps.videos.max} 条参考视频`)
        if (references.length > caps.images.max) throw new Error(`${model} 最多带 ${caps.images.max} 张参考图`)
        if (caps.images.min > 0 && references.length === 0) throw new Error(`${model} 必须至少带一张参考图`)
        if (videos.length > 0 && references.length === 0 && videosNeedImage(model)) {
          throw new Error(`${model} 上传参考视频时必须同时带至少一张参考图`)
        }
        const job = await generateForTool({
          kind: 'video',
          model,
          prompt,
          duration: clampDuration(model, args.duration),
          resolution: ['480p', '720p', '1080p'].includes(args.resolution) ? args.resolution : '720p',
          queue: explicit !== '' ? [model] : settings.videoQueue,
          refs: references,
          videos,
          project: projectOf(exec),
          folder: normalizeFolder(args.folder),
        }, exec.signal)
        const entry = job.results[0]
        if (entry === undefined) throw new Error('没有产出视频文件')
        return {
          file: entry.file,
          path: absoluteOf(entry.rel),
          rel: entry.rel,
          bytes: entry.bytes,
          model: entry.model,
          resolution: entry.resolution ?? '720p',
          seconds: entry.duration ?? 5,
          ms: Math.round(job.elapsedMs ?? 0),
        }
      },
    }
  }

  function registerTools() {
    disposeTools()
    if (toolState.service === undefined) return
    if (!settings.autoTool) {
      logger.info?.('[hfsy-studio] 自动调用已关闭，不注册生图/生视频工具')
      return
    }
    for (const [kind, build] of [['image', imageToolSpec], ['video', videoToolSpec], ['canvas', canvasToolSpec]]) {
      let done = false
      for (const name of TOOL_NAME_CANDIDATES[kind]) {
        const spec = build(name)
        try {
          toolState.disposers.push(toolState.service.register(spec))
          toolState.names.push(name)
          done = true
          break
        } catch (error) {
          const message = String(error?.message ?? error)
          if (/already registered/iu.test(message)) continue
          toolState.error = message
          logger.warn?.(`[hfsy-studio] 注册工具 ${name} 失败：${message}`)
          break
        }
      }
      if (!done) logger.warn?.(`[hfsy-studio] ${kind} 工具没能注册（名字都被占用？）`)
    }
    if (toolState.names.length > 0) logger.info?.(`[hfsy-studio] 已注册生成工具：${toolState.names.join(', ')}`)
  }

  ctx.inject(['tools'], (toolCtx) => {
    toolState.service = toolCtx.tools
    void loadSettings().then(() => registerTools())
  })

  ctx.effect(() => () => disposeTools(), 'hfsy-studio: dispose generation tools')

  /* ---- @ 引用：让素材 / 角色出现在对话的 @ 菜单里 ---- */

  /** 素材 + 角色整理成 @ 候选（{path, kind}，路径用正斜杠给 @ 语法）。 */
  async function studioRefCandidates(query) {
    await loadLibrary()
    const needle = query.trim().toLowerCase()
    // 空查询时少塞几个，别把工作目录的文件候选挤掉（指令卡固定占前三位）
    const limit = needle === '' ? 6 : 8
    const out = []
    const seen = new Set()
    let backfilled = false
    const push = (rel, haystack) => {
      if (typeof rel !== 'string' || rel === '') return
      if (needle !== '' && !haystack.toLowerCase().includes(needle)) return
      const target = absoluteOf(rel).split(path.sep).join('/')
      if (seen.has(target)) return
      seen.add(target)
      out.push({ path: target, kind: 'file' })
    }
    // 先放「@ 生图 / @ 生视频 / @ 画布」三张指令卡：@ 一下就知道怎么调工具
    for (const card of MENTION_CARDS) {
      const bare = card.file.replace(/\.md$/u, '')
      push(`指令/${card.file}`, `${bare} ${card.file} 指令 工作台 hfsy 生成 调用`)
    }
    for (const item of favorites.items) {
      // 老素材没建过链接：顺手补一份，@ 菜单里就有名字了
      if (typeof item.link !== 'string' || item.link === '') {
        item.link = await syncAssetLink(item)
        backfilled = item.link !== ''
      }
      push(item.link || item.rel, `${item.name ?? ''} ${item.rel}`)
    }
    if (backfilled) await saveFavorites().catch(() => {})
    for (const character of characters.items) {
      const haystack = `${character.name ?? ''} ${character.description ?? ''}`
      for (const rel of character.refs ?? []) push(rel, haystack)
    }
    return out.slice(0, limit)
  }

  /**
   * 挂到 fileReferences 上：DSH 的 @ 菜单本来只搜会话工作目录，
   * 这里把工作台里的素材 / 角色也并进去（只加候选，不动原有搜索）。
   */
  function installReferenceHook() {
    ctx.inject(['fileReferences'], (scope) => {
      const service = scope.fileReferences
      if (service === undefined || service === null || typeof service.list !== 'function') {
        logger.warn?.('[hfsy-studio] 没拿到 fileReferences，@ 菜单里不会出现素材')
        return
      }
      const original = service.list
      if (original.__hfsyPatched === true) return
      const patched = async function list(agent, query, signal) {
        const base = await original.call(this, agent, query, signal).catch((error) => {
          logger.warn?.(`[hfsy-studio] @ 搜索失败：${error?.message ?? error}`)
          return []
        })
        let extra = []
        try {
          extra = await studioRefCandidates(typeof query === 'string' ? query : '')
        } catch (error) {
          logger.warn?.(`[hfsy-studio] 素材候选失败：${error?.message ?? error}`)
        }
        const list0 = Array.isArray(base) ? base : []
        const taken = new Set(list0.map((item) => item?.path))
        return [...extra.filter((item) => !taken.has(item.path)), ...list0]
      }
      patched.__hfsyPatched = true
      service.list = patched
    })
  }

  installReferenceHook()

  // 指令卡要在 @ 菜单能用之前就落盘
  void ensureMentionCards()

  /* ---- 路由 ---- */

  async function handleState(res) {
    await loadHistory()
    await loadLibrary()
    await loadProjectFolders()
    await loadSettings()
    await loadModelSpecs()
    await loadCanvasTemplates()
    const key = await resolveKey()
    if (pricing.at === 0) await refreshPricing(true)
    else if (now() - pricing.at > config.pricingTtlMs) void refreshPricing(false)
    const running = [...jobs.values()].filter((job) => job.status === 'running' || job.status === 'queued')
    sendJson(res, 200, {
      ok: true,
      config: {
        baseUrl: config.baseUrl,
        outputDir: config.outputDir,
        apiKeyEnv: config.apiKeyEnv,
        hasKey: key !== undefined,
        keySource: key?.source ?? '',
        maxConcurrent: config.maxConcurrent,
      },
      models: { image: config.imageModels, video: config.videoModels, upscale: config.upscaleModels },
      optimizePresets: OPTIMIZE_PRESETS.map((item) => ({ id: item.id, label: item.label, kind: item.kind })),
      settings,
      tools: toolInfo(),
      pricing: pricingView(),
      favorites,
      characters,
      // 画廊按「项目 + 子目录」分组：项目来自会话工作目录，子目录是这里的登记表
      library: { folders: projectFolders },
      limits: {
        maxRefs: config.maxRefs,
        // 每个视频模型自己的时长区间，界面上按它渲染下拉
        videoDuration: Object.fromEntries(config.videoModels.map((model) => [model, videoDurationRange(model)])),
        videoNeedsImage: config.videoModels.filter((model) => capsFor(model).images.min >= 1),
        // 每个视频模型吃哪些素材：页面按它决定连线能不能接、节点上提示几条
        videoCaps: Object.fromEntries(config.videoModels.map((model) => [model, capsFor(model)])),
      },
      // 中转文档里抠出来的硬约束：时长 / 分辨率 / 至少要几张图 / 提示词上限
      specs: specsView(),
      // 画布模板（客户端「从模板新建」用，工具写进来的也在这里）
      canvases: canvasTemplateView(),
      jobs: [...jobs.values()].map(serializeJob).sort((a, b) => b.startedAt - a.startedAt).slice(0, 30),
      history: history.slice(0, 200),
      running: running.length,
      // 并发实况：界面想显示「跑了几个 / 排了几个」直接读这里
      concurrency: {
        maxConcurrent: config.maxConcurrent,
        running: active.size,
        queued: pending.length,
        perModel: Object.fromEntries(modelRunning()),
        serial: [...serialModels],
      },
      stats: {
        count: history.length,
        bytes: history.reduce((total, entry) => total + (Number(entry.bytes) || 0), 0),
      },
    })
  }

  async function handleGenerate(req, res) {
    await loadSettings()
    const body = await readJsonBody(req)
    const kind = body.kind === 'video' ? 'video' : 'image'
    const tool = body.tool === 'upscale' ? 'upscale' : ''
    const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''

    // 4K 增强只吃一张图，提示词可以留空（有默认模板）
    const refs = Array.isArray(body.refs) ? body.refs.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()) : []
    const videos = Array.isArray(body.videos) ? body.videos.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()) : []
    if (refs.length > config.maxRefs) {
      sendJson(res, 400, { ok: false, error: `最多带 ${config.maxRefs} 张参考图` })
      return
    }
    let prompt = rawPrompt
    let characterRefs = []
    const characterIds = Array.isArray(body.characters) ? body.characters.filter((item) => typeof item === 'string') : []
    if (characterIds.length > 0) {
      const described = await describeCharacters(characterIds)
      characterRefs = described.refs
      if (described.notes !== '') prompt = `${prompt}\n\n[角色参考]\n${described.notes}`.trim()
    }
    const allRefs = [...new Set([...refs, ...characterRefs])].slice(0, config.maxRefs)

    if (tool === 'upscale' && allRefs.length === 0) {
      sendJson(res, 400, { ok: false, error: '4K 增强需要先选一张源图' })
      return
    }
    if (prompt.length === 0) {
      if (tool !== 'upscale') {
        sendJson(res, 400, { ok: false, error: '提示词不能为空' })
        return
      }
      prompt = 'Upscale this image to 4K. Keep the composition, colors, lighting and every detail identical; only raise the resolution and sharpen the fine details.'
    }
    if (prompt.length > 8_000) {
      sendJson(res, 400, { ok: false, error: '提示词过长（上限 8000 字）' })
      return
    }
    const pool = kind === 'video' ? config.videoModels : (tool === 'upscale' ? config.upscaleModels : config.imageModels)
    const queue = kind === 'video' ? settings.videoQueue : settings.imageQueue
    const fallbackModel = tool === 'upscale' ? pool[0] : (queue.find((item) => pool.includes(item)) ?? pool[0])
    const model = typeof body.model === 'string' && body.model.trim() !== '' ? body.model.trim() : fallbackModel
    if (!pool.includes(model)) {
      sendJson(res, 400, { ok: false, error: `模型 ${model} 不在当前允许列表里，改 cordis.patch.yml 的 ${kind === 'video' ? 'videoModels' : (tool === 'upscale' ? 'upscaleModels' : 'imageModels')} 再加` })
      return
    }

    /* ---- 按模型能力卡素材：中转不收的，别让它提交后才炸 ---- */
    const caps = kind === 'video' ? capsFor(model) : undefined
    if (kind === 'video') {
      if (videos.length > 0 && caps.videos.max <= 0) {
        sendJson(res, 400, {
          ok: false,
          error: `${model} 不支持参考视频：换 sd-2* / sd-2.5* / wan-3.0* 或 Doubao-Seedance 系（Sora2、minimax-h3 都不吃视频）`,
        })
        return
      }
      if (videos.length > caps.videos.max) {
        sendJson(res, 400, { ok: false, error: `${model} 最多带 ${caps.videos.max} 条参考视频` })
        return
      }
      if (allRefs.length > caps.images.max) {
        sendJson(res, 400, { ok: false, error: `${model} 最多带 ${caps.images.max} 张参考图` })
        return
      }
      // 海螺 minimax 是图生视频：中转要求至少一张图，纯文字会直接拒
      if (caps.images.min > 0 && allRefs.length === 0) {
        sendJson(res, 400, { ok: false, error: `${model} 必须至少带一张参考图（文档要求图生视频），先连一张图或换别的模型` })
        return
      }
      // sd-2 / sd-2-fast：传了参考视频就必须配一张图
      if (videos.length > 0 && allRefs.length === 0 && videosNeedImage(model)) {
        sendJson(res, 400, { ok: false, error: `${model} 上传参考视频时必须同时带至少一张参考图` })
        return
      }
    }

    // 视频接口只认公网 URL：本地素材要先传图床（令牌在设置里）；本来就是 http(s) 的直接透传
    const localMedia = [...allRefs, ...videos].filter((item) => !/^https?:\/\//i.test(item))
    if (kind === 'video' && localMedia.length > 0 && settings.refHostToken === '') {
      sendJson(res, 400, {
        ok: false,
        error: '视频参考素材必须是公网 URL：到「设置」里填 hfsy 控制台访问令牌（自动传图床），或者把参考图 / 参考视频换成 http(s) 链接',
      })
      return
    }
    // 槽位不再直接拒绝：进队列等，宿主按 maxConcurrent + 单模型上限决定真同时跑几个
    if (pending.length >= config.concurrency.maxQueue) {
      sendJson(res, 429, { ok: false, error: `排队任务太多了（${config.concurrency.maxQueue} 个），等几个跑完再提交` })
      return
    }
    const job = createJob({
      kind,
      model,
      prompt,
      size: typeof body.size === 'string' ? body.size : (tool === 'upscale' ? '3840x2160' : '1024x1024'),
      quality: typeof body.quality === 'string' ? body.quality : 'auto',
      count: kind === 'image' ? clampInt(body.count, 1, 4, 1) : 1,
      format: ['png', 'jpeg', 'webp'].includes(body.format) ? body.format : 'png',
      duration: clampDuration(model, body.duration),
      resolution: ['480p', '720p', '1080p'].includes(body.resolution) ? body.resolution : '720p',
      tool,
      refs: allRefs,
      videos: kind === 'video' ? videos : [],
      characters: characterIds,
      queue: [model],
    })
    sendJson(res, 200, { ok: true, job: serializeJob(job) })
  }

  async function handleFile(url, res, req) {
    const rel = url.searchParams.get('rel') ?? ''
    const absolute = path.resolve(config.outputDir, rel)
    const root = path.resolve(config.outputDir)
    if (!absolute.startsWith(root + path.sep)) {
      sendJson(res, 400, { ok: false, error: '非法路径' })
      return
    }
    let info
    try {
      info = await stat(absolute)
      if (!info.isFile()) throw new Error('不是文件')
    } catch {
      sendJson(res, 404, { ok: false, error: '文件不存在或已被删除' })
      return
    }
    const ext = path.extname(absolute).toLowerCase()
    const type = ext === '.png' ? 'image/png'
      : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
        : ext === '.webp' ? 'image/webp'
          : ext === '.mp4' ? 'video/mp4'
            : ext === '.webm' ? 'video/webm'
              : 'application/octet-stream'
    /*
     * 必须支持 Range：8K 素材动辄 100 MB，浏览器的播放器要靠 206 分段去读 moov / 拖时间轴。
     * 以前是整段 readFile 再一次性扔出去（还不认 Range），大视频的预览要么卡在那儿
     * 一直不出画面（合成节点就是这样），要么根本无法拖动。
     */
    const size = info.size
    const range = parseByteRange(req?.headers?.range, size)
    if (range === false) {
      res.writeHead(416, { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' })
      res.end()
      return
    }
    const partial = range !== undefined
    const start = partial ? range.start : 0
    const end = partial ? range.end : Math.max(0, size - 1)
    const headers = {
      'content-type': type,
      'accept-ranges': 'bytes',
      'cache-control': 'no-cache',
      'content-length': size === 0 ? 0 : end - start + 1,
    }
    if (partial) headers['content-range'] = `bytes ${start}-${end}/${size}`
    res.writeHead(partial ? 206 : 200, headers)
    if (req?.method === 'HEAD' || size === 0) {
      res.end()
      return
    }
    try {
      await pipeline(createReadStream(absolute, { start, end }), res)
    } catch {
        /* 浏览器只要一小段（比如读 moov）就会主动断开，这里不用报错 */
    }
  }

  /**
   * 解析 `Range: bytes=a-b`：
   * - 返回 undefined = 没带 Range（整段给）
   * - 返回 { start, end } = 206 的区间
   * - 返回 false = 区间不合法（416）
   */
  function parseByteRange(header, size) {
    if (typeof header !== 'string' || header.trim() === '' || size <= 0) return undefined
    const match = /^bytes=(?:(\d*)-(\d*))(?:,\s*(\d*)-(\d*))?$/u.exec(header.trim())
    if (match === null) return undefined
    const rawStart = match[1] ?? ''
    const rawEnd = match[2] ?? ''
    if (rawStart === '' && rawEnd === '') return false
    // `bytes=-500` = 最后 500 字节
    if (rawStart === '') {
      const tail = Number(rawEnd)
      if (!Number.isFinite(tail) || tail <= 0) return false
      return { start: Math.max(0, size - tail), end: size - 1 }
    }
    const start = Number(rawStart)
    const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return false
    return { start, end }
  }

  async function handleSettings(req, res) {
    await loadSettings()
    const body = await readJsonBody(req)
    const patched = normalizeSettings(body)
    if (patched.error !== '') {
      sendJson(res, 400, { ok: false, error: patched.error })
      return
    }
    const autoChanged = patched.value.autoTool !== settings.autoTool
    settings = patched.value
    await persistSettings()
    if (autoChanged) registerTools()
    sendJson(res, 200, { ok: true, settings, tools: toolInfo(), models: { image: config.imageModels, video: config.videoModels } })
  }

  async function handleModels(res) {
    const key = await resolveKey()
    if (key === undefined) {
      sendJson(res, 400, { ok: false, error: `没有找到 ${config.apiKeyEnv}` })
      return
    }
    try {
      const payload = await requestJson(config, key.value, '/models', { method: 'GET', timeoutMs: 30_000 })
      const ids = (Array.isArray(payload?.data) ? payload.data : []).map((item) => String(item?.id ?? '')).filter(Boolean)
      const image = ids.filter((id) => /image|img|dall|flux|mj_/iu.test(id))
      const video = ids.filter((id) => /video|sora|veo|seedance|kling|wan-|muse|runway/iu.test(id))
      sendJson(res, 200, { ok: true, total: ids.length, image, video })
    } catch (error) {
      sendJson(res, 502, { ok: false, error: error?.message ?? String(error) })
    }
  }

  async function handleHistoryAction(req, res, segments) {
    const body = await readJsonBody(req)
    await loadHistory()
    if (segments[1] === 'delete') {
      const id = typeof body.id === 'string' ? body.id : ''
      history = history.filter((entry) => entry.id !== id)
      await persistHistory()
      sendJson(res, 200, { ok: true })
      return
    }
    if (segments[1] === 'clear') {
      history = []
      await persistHistory()
      sendJson(res, 200, { ok: true })
      return
    }
    sendJson(res, 404, { ok: false, error: '未知历史操作' })
  }

  /* ---- 收藏 / 角色库 ---- */

  async function requireFile(rel) {
    const absolute = safePath(rel)
    if (absolute === undefined) throw new Error('路径不合法')
    const info = await stat(absolute)
    if (!info.isFile()) throw new Error('文件不存在')
    return absolute
  }

  /* ---- 项目 / 子目录（画廊分组，纯逻辑分类，不搬文件） ---- */

  const projectsFile = path.join(config.outputDir, 'projects.json')
  // { "<项目绝对路径>": ["子目录名", ...] }；空串这个 key 是「工作台」
  let projectFolders = {}
  let projectsLoaded = false

  async function loadProjectFolders() {
    if (projectsLoaded) return projectFolders
    projectsLoaded = true
    try {
      const raw = JSON.parse(await readFile(projectsFile, 'utf8'))
      for (const [key, value] of Object.entries(raw?.folders ?? {})) {
        if (!Array.isArray(value)) continue
        projectFolders[key] = value.filter((item) => typeof item === 'string' && item.trim() !== '')
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.(`[hfsy-studio] 读取项目目录失败：${error?.message ?? error}`)
    }
    return projectFolders
  }

  function persistProjectFolders() {
    writeChain = writeChain.then(async () => {
      try {
        await mkdir(config.outputDir, { recursive: true })
        const file = `${projectsFile}.tmp`
        await writeFile(file, JSON.stringify({ folders: projectFolders }, null, 2), 'utf8')
        await rename(file, projectsFile)
      } catch (error) {
        logger.warn?.(`[hfsy-studio] 写项目目录失败：${error?.message ?? error}`)
      }
    })
    return writeChain
  }

  /* ---- 画布模板：客户端存/取，对话里的工具也能直接写一份 ---- */

  const canvasesFile = path.join(config.outputDir, 'canvases.json')
  // { items: [{ id, name, at, nodes, edges }] }
  let canvasTemplates = { items: [] }
  let canvasesLoaded = false

  async function loadCanvasTemplates() {
    if (canvasesLoaded) return canvasTemplates
    canvasesLoaded = true
    try {
      const raw = JSON.parse(await readFile(canvasesFile, 'utf8'))
      const items = (Array.isArray(raw?.items) ? raw.items : [])
        .map((item) => normalizeTemplateDoc(item, item?.name, item?.id))
        .filter((item) => item !== null)
      canvasTemplates = { items }
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn?.(`[hfsy-studio] 读取画布模板失败：${error?.message ?? error}`)
    }
    return canvasTemplates
  }

  function persistCanvasTemplates() {
    writeChain = writeChain.then(async () => {
      try {
        await mkdir(config.outputDir, { recursive: true })
        const file = `${canvasesFile}.tmp`
        await writeFile(file, JSON.stringify(canvasTemplates, null, 2), 'utf8')
        await rename(file, canvasesFile)
      } catch (error) {
        logger.warn?.(`[hfsy-studio] 写画布模板失败：${error?.message ?? error}`)
      }
    })
    return writeChain
  }

  const TEMPLATE_SIZES = { text: [260, 140], generator: [340, 316], prompt: [320, 360], file: [320, 320], ref: [300, 260] }

  /** 生成器节点上那些「跑过一次才有」的字段不能进模板，否则新画布一开就是失败态。 */
  const RUNTIME_KEYS = ['jobId', 'output', 'error', 'submitting', 'spent', 'lastRun', 'status', 'text', 'error2']

  function cleanNodeMeta(meta) {
    const out = {}
    for (const [key, value] of Object.entries(meta ?? {})) {
      if (RUNTIME_KEYS.includes(key)) continue
      if (value === undefined) continue
      out[key] = value
    }
    return out
  }

  /** 任意来源的画布文档 → 模板条目；结构不对返回 null。 */
  function normalizeTemplateDoc(input, name, id) {
    const nodes = Array.isArray(input?.nodes) ? input.nodes : null
    if (nodes === null) return null
    const clean = []
    for (const [index, node] of nodes.entries()) {
      if (node === null || typeof node !== 'object') continue
      const type = ['text', 'generator', 'prompt', 'file', 'ref'].includes(node.hfsyType)
        ? node.hfsyType
        : (['text', 'generator', 'prompt', 'file', 'ref'].includes(node.type) ? node.type : 'text')
      const [width, height] = TEMPLATE_SIZES[type]
      clean.push({
        id: typeof node.id === 'string' && node.id !== '' ? node.id : `n${index + 1}`,
        type,
        file: typeof node.file === 'string' ? node.file : '',
        text: typeof node.text === 'string' ? node.text : '',
        x: Number(node.x) || 0,
        y: Number(node.y) || 0,
        width: Math.max(80, Number(node.width) || width),
        height: Math.max(80, Number(node.height) || height),
        hfsy: cleanNodeMeta(node.hfsy),
      })
    }
    const ids = new Set(clean.map((node) => node.id))
    const edges = (Array.isArray(input?.edges) ? input.edges : [])
      .map((edge) => ({
        from: typeof edge?.from === 'string' ? edge.from : (typeof edge?.fromNode === 'string' ? edge.fromNode : ''),
        to: typeof edge?.to === 'string' ? edge.to : (typeof edge?.toNode === 'string' ? edge.toNode : ''),
      }))
      .filter((edge) => ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to)
    const title = String(name ?? '').trim() || String(input?.name ?? '').trim() || '未命名模板'
    return {
      id: typeof id === 'string' && id !== '' ? id : `tpl-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: title.slice(0, 60),
      at: now(),
      nodes: clean,
      edges,
    }
  }

  /** 存模板：同 id 覆盖，同名也覆盖（避免一堆重名）。 */
  async function saveCanvasTemplate({ id, name, doc }) {
    await loadCanvasTemplates()
    const item = normalizeTemplateDoc(doc, name, id)
    if (item === null) throw new Error('画布结构不对：至少要有一个 nodes 数组')
    const at = canvasTemplates.items.findIndex((entry) => entry.id === item.id || (name !== undefined && entry.name === item.name))
    if (at >= 0) {
      canvasTemplates.items[at] = { ...item, id: canvasTemplates.items[at].id }
    } else {
      canvasTemplates.items.push(item)
    }
    await persistCanvasTemplates()
    return canvasTemplates.items[at >= 0 ? at : canvasTemplates.items.length - 1]
  }

  async function deleteCanvasTemplate(id) {
    await loadCanvasTemplates()
    const before = canvasTemplates.items.length
    canvasTemplates.items = canvasTemplates.items.filter((item) => item.id !== id)
    if (canvasTemplates.items.length !== before) await persistCanvasTemplates()
    return before !== canvasTemplates.items.length
  }

  function canvasTemplateView() {
    return canvasTemplates.items.map((item) => ({
      id: item.id,
      name: item.name,
      at: item.at,
      nodes: item.nodes.length,
      edges: item.edges.length,
    }))
  }

  async function handleCanvases(req, res) {
    await loadCanvasTemplates()
    const body = await readJsonBody(req)
    const action = typeof body.action === 'string' ? body.action : 'list'
    if (action === 'save') {
      try {
        const item = await saveCanvasTemplate({ id: body.id, name: body.name, doc: body.doc ?? body })
        sendJson(res, 200, { ok: true, item: { id: item.id, name: item.name, nodes: item.nodes.length, edges: item.edges.length }, items: canvasTemplateView() })
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String(error?.message ?? error) })
      }
      return
    }
    if (action === 'delete') {
      const removed = await deleteCanvasTemplate(String(body.id ?? ''))
      sendJson(res, 200, { ok: removed, items: canvasTemplateView() })
      return
    }
    // 默认把整份文档带回去，客户端点一下就能新建画布
    sendJson(res, 200, { ok: true, items: canvasTemplates.items })
  }

  /* ---- 画布流程工具：让对话直接产出一条可复用的画布模板 ---- */

  function canvasToolSpec(name) {
    return {
      name,
      description: 'Save a canvas flow (nodes + edges) as a reusable template in the HFSY studio. Use it when the user asks for a canvas/workflow (e.g. "做一个文生图再 4K 增强的流程"): build the nodes and edges, then tell the user to open the studio canvas page and pick this template from "从模板新建".',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'Template name shown in the studio, e.g. "文生图 → 4K 增强".' },
          nodes: {
            type: 'array',
            description: 'Canvas nodes. Each: { id, type, x, y, text?, file?, hfsy? }. type is "text" (prompt note), "generator" (image/video node), "prompt" (prompt optimizer), "file" (result already on disk) or "ref" (reference-image node; hfsy.images lists rel paths or http(s) URLs, and generators wired from it receive them as reference images).',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', description: 'Stable id used by edges, e.g. "n1".' },
                type: { type: 'string', enum: ['text', 'generator', 'prompt', 'file', 'ref'] },
                x: { type: 'integer' },
                y: { type: 'integer' },
                width: { type: 'integer' },
                height: { type: 'integer' },
                text: { type: 'string', description: 'Text node content.' },
                file: { type: 'string', description: 'File node: path relative to the studio output folder.' },
                hfsy: {
                  type: 'object',
                  description: 'Generator settings: { kind: "image"|"video", prompt, model?, size?, count?, duration?, resolution?, preset? }. Reference node: { kind: "ref", images: ["2026-11-25/a.png", "https://…"] }.',
                  additionalProperties: true,
                  properties: {
                    kind: { type: 'string', enum: ['image', 'video'] },
                    prompt: { type: 'string' },
                    model: { type: 'string' },
                    count: { type: 'integer' },
                    duration: { type: 'integer' },
                    resolution: { type: 'string' },
                    preset: { type: 'string' },
                    images: {
                      type: 'array',
                      description: 'Reference-image node only: rel paths under the output folder, or http(s) URLs.',
                      items: { type: 'string' },
                    },
                  },
                },
              },
              required: ['id', 'type'],
            },
          },
          edges: {
            type: 'array',
            description: 'Connections: [{ from: "n1", to: "n2" }]. Direction is upstream → downstream.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { from: { type: 'string' }, to: { type: 'string' } },
              required: ['from', 'to'],
            },
          },
        },
        required: ['name', 'nodes'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            nodes: { type: 'integer' },
            edges: { type: 'integer' },
            hint: { type: 'string' },
          },
          required: ['id', 'name', 'nodes', 'edges', 'hint'],
        },
        render: (_args, value) => [{
          type: 'text',
          text: `画布模板已保存：${value.name}（${value.nodes} 个节点 / ${value.edges} 条连线）→ ${value.hint}`,
        }],
      },
      async execute(args) {
        const item = await saveCanvasTemplate({ name: args.name, doc: { nodes: args.nodes, edges: args.edges ?? [] } })
        return {
          id: item.id,
          name: item.name,
          nodes: item.nodes.length,
          edges: item.edges.length,
          hint: '打开工作台的「画布」页，点画布菜单里的「从模板新建」选它',
        }
      },
    }
  }

  /* ---- 对话里的指令卡：@ 生图 / @ 生视频 / @ 画布 ---- */

  /**
   * DSH 的 @ 菜单只能塞真实文件，所以这里把「怎么调工具」写成三张 Markdown 卡片，
   * 用户 @ 一下就能让模型读到参数规则，直接开始生成，不用先解释一遍。
   */
  const MENTION_CARDS = [
    {
      file: '生图.md',
      body: [
        '# 生图（hfsy-studio）',
        '',
        '用户接下来的话就是要画的内容。**直接调用工具 `generate_image`**（名字被占用时依次试 `hfsy_generate_image`、`hfsy_image`），不要反问、不要只回文字。',
        '',
        '参数怎么填：',
        '- `prompt`：把用户的话扩写成一句完整中文画面描述（主体 + 场景 + 光线 + 风格），不要加引号。',
        '- `resolution`：用户说了尺寸就传（如 `1024x1024`、`3840x2160` 或预设名 `square` / `4K`），没说就省略。',
        '- `count`：用户要几张就填几张（1-4），没说填 1。',
        '- `references`：用户 @ 了参考图时，填这些图相对工作台输出目录的路径（最多 4 张）。',
        '- `folder`：用户说了归档子目录就填，否则省略。',
        '',
        '出图后把返回的 `files[].path` 原样告诉用户，不要编造路径。',
      ].join('\n'),
    },
    {
      file: '生视频.md',
      body: [
        '# 生视频（hfsy-studio）',
        '',
        '用户接下来的话就是要拍的镜头。**直接调用工具 `generate_video`**（备选名 `hfsy_generate_video`、`hfsy_video`）。',
        '',
        '参数怎么填：',
        '- `prompt`：主体 + 动作 + 镜头运动 + 风格，一句话中文。',
        '- `duration`：用户说了秒数就传；没说就省略，宿主会按模型区间夹（sd-2-fast 5~15、sd-2.5 4~30、wan 2~30、minimax-h3 5~15）。',
        '- `resolution`：`480p` / `720p` / `1080p`，没说省略（默认 720p）。',
        '- `model`：用户点名了模型才填，否则用设置里的视频队列。',
        '- `references`：用户 @ 了参考图时，填这些图相对工作台输出目录的路径（最多按模型上限）。',
        '- `videos`：用户要「照着这段视频改 / 接着上一镜拍」时，填参考视频路径或公网链接。**只有 sd-2* / sd-2.5* / wan-3.0* / Doubao-Seedance 支持参考视频**，Sora2、minimax-h3 传了会直接报错；sd-2 系还必须同时带至少一张参考图。',
        '',
        '注意：`minimax-h3` 必须带参考图（图生视频），没图会直接报错；要纯文生视频就用 `sd-` / `wan-` 系列。',
        '出片后把 `path` 原样告诉用户；一个视频任务通常要 2~5 分钟。',
        '要多分镜：先在画布上用「分镜脚本」预设拆镜头，再逐镜生成，最后选中多条视频点「合并分镜」拼成一条。',
      ].join('\n'),
    },
    {
      file: '画布.md',
      body: [
        '# 画布流程（hfsy-studio）',
        '',
        '用户想要一条可复用的工作流时，**直接调用工具 `hfsy_canvas`**（备选 `hfsy_canvas_flow`、`create_canvas_flow`），把节点和连线一次给全。',
        '',
        '节点格式：`{ id, type, x, y, text?, file?, hfsy? }`',
        '- `type: "text"`：纯文字便签，`text` 写内容。',
        '- `type: "generator"`：生图 / 视频节点，`hfsy` 里写 `{ kind: "image"|"video", prompt, model?, count?, duration?, resolution? }`，尺寸默认 340×316。',
        '- `type: "prompt"`：优化提示词节点，`hfsy` 里写 `{ preset: "general" }`，尺寸默认 320×360。',
        '- `type: "file"`：成品节点，`file` 填相对输出目录的路径。',
        '',
        '连线：`edges: [{ from: "n1", to: "n2" }]`，方向是上游 → 下游。上游是 text / prompt 节点时，下游生成节点会自动吃到那段提示词；上游是成品节点时，图片当参考图、视频当参考视频（只有支持参考视频的模型能接，Sora2 / minimax-h3 接不上）。',
        '',
        '分镜流程推荐：prompt 节点 `hfsy.preset = "storyboard"` → 优化出镜头表 → 每个镜头一个 video 生成节点 → 生成完选中多条视频「合并分镜」。',
        '',
        '排版：从左到右，x 每次 +420，y 保持在 0~200；节点 id 用 `n1`、`n2`…',
        '保存后告诉用户去「画布」页 → 画布菜单 →「从模板新建」选这个名字。',
      ].join('\n'),
    },
  ]

  /** 把指令卡写到 <outputDir>/指令/ 下（内容变了就覆盖）。 */
  async function ensureMentionCards() {
    const dir = path.join(config.outputDir, '指令')
    try {
      await mkdir(dir, { recursive: true })
      for (const card of MENTION_CARDS) {
        const file = path.join(dir, card.file)
        const existing = await readFile(file, 'utf8').catch(() => null)
        if (existing !== card.body) await writeFile(file, card.body, 'utf8')
      }
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 写指令卡失败：${error?.message ?? error}`)
    }
  }

  async function handleLibrary(req, res, segments) {
    const body = await readJsonBody(req)
    await loadHistory()
    await loadProjectFolders()
    const action = segments[1] ?? ''

    if (action === 'folder') {
      const project = typeof body.project === 'string' ? body.project : ''
      const list = projectFolders[project] ?? []
      const mode = ['create', 'rename', 'delete'].includes(body.action) ? body.action : ''
      const name = normalizeFolder(body.name)

      if (mode === 'create') {
        if (name === '') {
          sendJson(res, 400, { ok: false, error: '子目录名字不能为空' })
          return
        }
        if (!list.includes(name)) list.push(name)
        projectFolders[project] = list
        await persistProjectFolders()
        sendJson(res, 200, { ok: true, folders: projectFolders })
        return
      }

      if (mode === 'rename') {
        const next = normalizeFolder(body.next)
        if (name === '' || next === '') {
          sendJson(res, 400, { ok: false, error: '子目录名字不能为空' })
          return
        }
        const index = list.indexOf(name)
        if (index < 0) {
          sendJson(res, 404, { ok: false, error: '子目录不存在' })
          return
        }
        list[index] = next
        projectFolders[project] = [...new Set(list)]
        for (const entry of history) {
          if (entry.project === project && entry.folder === name) entry.folder = next
        }
        await Promise.all([persistProjectFolders(), persistHistory()])
        sendJson(res, 200, { ok: true, folders: projectFolders })
        return
      }

      if (mode === 'delete') {
        projectFolders[project] = list.filter((item) => item !== name)
        for (const entry of history) {
          if (entry.project === project && entry.folder === name) entry.folder = ''
        }
        await Promise.all([persistProjectFolders(), persistHistory()])
        sendJson(res, 200, { ok: true, folders: projectFolders })
        return
      }

      sendJson(res, 400, { ok: false, error: '未知的子目录操作' })
      return
    }

    if (action === 'move') {
      const folder = normalizeFolder(body.folder)
      const ids = Array.isArray(body.ids) ? body.ids.filter((item) => typeof item === 'string') : []
      if (ids.length === 0) {
        sendJson(res, 400, { ok: false, error: '没有选中要归档的条目' })
        return
      }
      let moved = 0
      for (const entry of history) {
        if (!ids.includes(entry.id)) continue
        entry.folder = folder
        moved += 1
      }
      if (moved === 0) {
        sendJson(res, 404, { ok: false, error: '这些条目不在历史里（可能已被清理）' })
        return
      }
      // 归档到新子目录时顺手把它登记下来，空目录也能在画廊里看到
      if (folder !== '') {
        const project = history.find((entry) => ids.includes(entry.id))?.project ?? ''
        const list = projectFolders[project] ?? []
        if (!list.includes(folder)) {
          list.push(folder)
          projectFolders[project] = list
          await persistProjectFolders()
        }
      }
      await persistHistory()
      sendJson(res, 200, { ok: true, moved })
      return
    }

    sendJson(res, 400, { ok: false, error: '未知的项目目录操作' })
  }

  async function handleFavorites(req, res, segments) {
    const body = await readJsonBody(req)
    await loadLibrary()
    const action = segments[1] ?? ''

    if (action === 'add') {
      const rel = typeof body.rel === 'string' ? body.rel.trim() : ''
      try {
        await requireFile(rel)
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error.message })
        return
      }
      const existing = favorites.items.find((item) => item.rel === rel)
      if (existing !== undefined) {
        sendJson(res, 200, { ok: true, favorite: existing, duplicate: true })
        return
      }
      const favorite = {
        id: `fav-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        rel,
        name: typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '',
        folderId: typeof body.folderId === 'string' && body.folderId !== '' ? body.folderId : '',
        type: assetType(body.type),
        createdAt: now(),
      }
      favorites.items.unshift(favorite)
      // 建一份 library/<分类>/<名字> 的链接，@ 菜单里才看得懂
      favorite.link = await syncAssetLink(favorite)
      await saveFavorites()
      sendJson(res, 200, { ok: true, favorite })
      return
    }

    if (action === 'set') {
      const target = favorites.items.find((item) => item.id === body.id)
      if (target === undefined) {
        sendJson(res, 404, { ok: false, error: '素材不存在' })
        return
      }
      const before = { name: target.name, type: target.type, link: target.link }
      if (body.type !== undefined) target.type = assetType(body.type)
      if (typeof body.name === 'string') target.name = body.name.trim().slice(0, 120)
      if (target.name !== before.name || target.type !== before.type || typeof target.link !== 'string') {
        if (typeof before.link === 'string' && before.link !== '') await dropAssetLink(before)
        target.link = await syncAssetLink(target)
      }
      await saveFavorites()
      sendJson(res, 200, { ok: true, favorite: target })
      return
    }

    if (action === 'remove') {
      const target = favorites.items.find((item) => item.id === body.id)
      favorites.items = favorites.items.filter((item) => item.id !== body.id)
      if (target !== undefined) await dropAssetLink(target)
      await saveFavorites()
      sendJson(res, 200, { ok: true })
      return
    }

    if (action === 'move') {
      const target = favorites.items.find((item) => item.id === body.id)
      if (target === undefined) {
        sendJson(res, 404, { ok: false, error: '收藏不存在' })
        return
      }
      target.folderId = typeof body.folderId === 'string' ? body.folderId : ''
      await saveFavorites()
      sendJson(res, 200, { ok: true })
      return
    }

    if (action === 'folder') {
      const mode = body.action === 'create' || body.action === 'rename' || body.action === 'delete' ? body.action : ''
      if (mode === 'create') {
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : ''
        if (name === '') {
          sendJson(res, 400, { ok: false, error: '收藏夹名字不能为空' })
          return
        }
        const folder = { id: `folder-${now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, name, createdAt: now() }
        favorites.folders.push(folder)
        await saveFavorites()
        sendJson(res, 200, { ok: true, folder })
        return
      }
      if (mode === 'rename') {
        const folder = favorites.folders.find((item) => item.id === body.id)
        if (folder === undefined) {
          sendJson(res, 404, { ok: false, error: '收藏夹不存在' })
          return
        }
        if (typeof body.name === 'string' && body.name.trim() !== '') folder.name = body.name.trim().slice(0, 40)
        await saveFavorites()
        sendJson(res, 200, { ok: true })
        return
      }
      if (mode === 'delete') {
        favorites.folders = favorites.folders.filter((item) => item.id !== body.id)
        for (const item of favorites.items) if (item.folderId === body.id) item.folderId = ''
        await saveFavorites()
        sendJson(res, 200, { ok: true })
        return
      }
      sendJson(res, 400, { ok: false, error: '未知收藏夹操作' })
      return
    }

    sendJson(res, 404, { ok: false, error: '未知收藏操作' })
  }

  async function handleCharacters(req, res, segments) {
    const body = await readJsonBody(req)
    await loadLibrary()
    const action = segments[1] ?? ''
    const refs = Array.isArray(body.refs)
      ? body.refs.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()).slice(0, config.maxRefs)
      : []

    if (action === 'save') {
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : ''
      if (name === '') {
        sendJson(res, 400, { ok: false, error: '角色名不能为空' })
        return
      }
      for (const rel of refs) {
        try {
          await requireFile(rel)
        } catch (error) {
          sendJson(res, 400, { ok: false, error: `${rel}：${error.message}` })
          return
        }
      }
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 600) : ''
      const existing = typeof body.id === 'string' ? characters.items.find((item) => item.id === body.id) : undefined
      if (existing !== undefined) {
        existing.name = name
        existing.description = description
        existing.refs = refs
        existing.updatedAt = now()
        await saveCharacters()
        sendJson(res, 200, { ok: true, character: existing })
        return
      }
      const character = {
        id: `char-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        description,
        refs,
        createdAt: now(),
        updatedAt: now(),
      }
      characters.items.unshift(character)
      await saveCharacters()
      sendJson(res, 200, { ok: true, character })
      return
    }

    if (action === 'delete') {
      characters.items = characters.items.filter((item) => item.id !== body.id)
      await saveCharacters()
      sendJson(res, 200, { ok: true })
      return
    }

    sendJson(res, 404, { ok: false, error: '未知角色操作' })
  }

  function openOutputFolder() {
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    try {
      const child = spawn(command, [config.outputDir], { detached: true, stdio: 'ignore' })
      child.unref()
      return true
    } catch (error) {
      logger.warn?.(`[hfsy-studio] 打开目录失败：${error?.message ?? error}`)
      return false
    }
  }

  /* ---- 多分镜融合 / 视频合成：把几条分镜按顺序拼成一条 ---- */

  /*
   * 中转只出单片，没有「拼接」接口，所以这一步在本机用 ffmpeg 做：
   * 先试 -c copy（同源同参数时秒出），失败再统一重编码成 H.264。
   * 要转场（淡入淡出 / 溶解 / 滑动）就多一步：先把每段归一化（画幅 / 帧率 / 音频），
   * 再用 xfade + acrossfade 链起来 —— xfade 要求两段同尺寸同帧率，不归一化必炸。
   * 没装 ffmpeg 就明确报错，不去猜别的路径。
   */
  let ffmpegCommand = ''

  /** 合成节点支持的衔接方式。'' = 硬切（走 concat，最快、无损）。 */
  const MERGE_TRANSITIONS = new Set(['fade', 'dissolve', 'slideleft', 'circleopen', 'wipeleft'])
  const MERGE_RESOLUTIONS = new Set(['first', '720p', '1080p'])
  const MERGE_FPS = new Set([24, 30, 60])

  function runCommand(command, args, timeoutMs = 120_000) {
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(command, args, { windowsHide: true })
      } catch (error) {
        reject(error)
        return
      }
      let out = ''
      let err = ''
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 已经退了 */ }
        reject(new Error(`${path.basename(String(command))} 超过 ${Math.round(timeoutMs / 1000)}s 没跑完：视频越长越慢，可以先把片段剪短再试`))
      }, timeoutMs)
      child.stdout?.on('data', (chunk) => { out += chunk })
      child.stderr?.on('data', (chunk) => { err += chunk })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) {
          resolve({ out, err })
          return
        }
        reject(commandFailure(command, err, code))
      })
    })
  }

  /**
   * 外部命令失败时说人话：只留最后两行会变成「Conversion failed!」这种没用的结论，
   * 真正的原因（Invalid argument / not divisible / could not find tag…）在更上面。
   * 这里去掉进度行和收尾行，优先挑带错误关键词的那几行。
   */
  function commandFailure(command, stderr, code) {
    const noisy = (line) => /^frame=\s*\d/iu.test(line)
      || /^size=\s*[\d.]+\s*k?i?b/iu.test(line)
      || line === 'Conversion failed!'
      || /\]\s*Terminating thread with return code/iu.test(line)
    // 去掉 `[libx264 @ 0x559...]` 这种前缀，留下正文
    const clean = (line) => line.replace(/^\[[^\]]*@\s*(?:0x)?[0-9a-f]+\]\s*/iu, '').trim()
    /*
     * `Task finished with error code: -12 (Cannot allocate memory)`：
     * 真正的原因在括号里。以前整行当噪音丢掉，8K 插帧就只剩一句「Conversion failed!」，
     * 完全看不出是内存不够。
     */
    const errnoReason = (line) => {
      const match = line.match(/Task finished with error code:\s*(-?\d+)\s*\(([^)]+)\)/iu)
      return match === null ? '' : `${match[2]}（退出码 ${match[1]}）`
    }
    const lines = []
    for (const raw of stderr.split('\n')) {
      const line = clean(raw)
      if (line === '') continue
      const reason = errnoReason(line)
      if (reason !== '') {
        lines.push(reason)
        continue
      }
      if (noisy(line)) continue
      lines.push(line)
    }
    const useful = lines.filter((line) => /error|invalid|failed|unable|cannot|can't|not divisible|unsupported|unknown|no such|denied|could not|moov|truncat|not found|memory/iu.test(line))
    // 同一句原因常常被 print 两遍（Error opening input: / Error opening input files:），去个重
    const seen = new Set()
    const picked = []
    for (const line of (useful.length > 0 ? useful : lines)) {
      const key = line.replace(/^error opening input(?: file)?s?:?\s*/iu, '').toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      picked.push(line)
    }
    const name = path.basename(String(command))
    // 原因通常在第一行（滤镜 / 解码 / 编码器报的），后面几行是「被牵连的任务」
    const detail = (picked.length > 3 ? [picked[0], ...picked.slice(-2)] : picked).join(' | ')
    return new Error(detail === '' ? `${name} 失败（退出码 ${code}）` : `${name} 失败（退出码 ${code}）：${detail}`)
  }

  /** 探一次 ffmpeg，结果缓存：'' 没探过、'-' 没有、其余是可执行名。 */
  async function detectFfmpeg() {
    if (ffmpegCommand !== '') return ffmpegCommand === '-' ? '' : ffmpegCommand
    for (const candidate of ['ffmpeg', 'ffmpeg.exe']) {
      try {
        await runCommand(candidate, ['-version'], 10_000)
        ffmpegCommand = candidate
        return candidate
      } catch {
        // 试下一个
      }
    }
    ffmpegCommand = '-'
    return ''
  }

  /** concat 列表里的路径：统一正斜杠，单引号转义，避免 Windows 反斜杠被吃掉。 */
  function concatLine(file) {
    return `file '${file.replace(/\\/gu, '/').replace(/'/gu, "'\\''")}'`
  }

  /** ffprobe 和 ffmpeg 一般同目录：把可执行名换掉就行。 */
  function ffprobeOf(ffmpeg) {
    return ffmpeg.replace(/ffmpeg(\.exe)?$/iu, (_match, ext) => `ffprobe${ext ?? ''}`)
  }

  /** 读一段视频的宽高 / 时长 / 有没有音轨：转场拼接要先按这些归一化。 */
  async function probeClip(ffmpeg, absolute) {
    const probe = ffprobeOf(ffmpeg)
    let parsed
    try {
      const result = await runCommand(probe, [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,avg_frame_rate:format=duration',
        '-of', 'json',
        absolute,
      ], 30_000)
      parsed = JSON.parse(result.out)
    } catch (error) {
      throw new Error(`读不出视频信息（需要 ffprobe 和 ffmpeg 在一起）：${error?.message ?? error}`)
    }
    const stream = Array.isArray(parsed?.streams) ? parsed.streams[0] : undefined
    if (stream === undefined) throw new Error(`读不出视频画面：${absolute}`)
    const duration = Number(parsed?.format?.duration ?? stream.duration)
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(`读不出视频时长：${absolute}`)
    const hasAudio = await runCommand(probe, [
      '-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=index', '-of', 'csv=p=0', absolute,
    ], 30_000).then((item) => item.out.trim() !== '', () => false)
    // avg_frame_rate 是 "30000/1001" 这种分数，除一下才是帧率
    const [rateNum, rateDen] = String(stream.avg_frame_rate ?? '').split('/').map(Number)
    const fps = Number.isFinite(rateNum) && Number.isFinite(rateDen) && rateDen > 0 ? rateNum / rateDen : 0
    return {
      width: Number(stream.width) || 0,
      height: Number(stream.height) || 0,
      duration,
      hasAudio,
      fps,
    }
  }

  const evenSize = (value) => (value % 2 === 0 ? value : Math.max(2, value - 1))

  /**
   * 奇数宽高先补成偶数：libx264 + yuv420p 直接拒收奇数尺寸，
   * 表现出来就是「frame=0 / Lsize=0KiB / Conversion failed!」，一句有用的信息都没有。
   */
  const EVEN_PAD = 'pad=ceil(iw/2)*2:ceil(ih/2)*2,'

/**
 * 插帧做运动估计的分辨率上限（≈1080p）。
 * minterpolate 的 mci 对每帧都要几份全尺寸缓冲：7680×4388 实测直接 ENOMEM，
 * 4K 也要 1 分钟 / 秒素材；缩到 1080p 内跑完再放回去，速度快一个量级。
 */
const INTERP_MAX_PIXELS = 1920 * 1080

  /** 合成画幅：默认跟第一段，选 720p / 1080p 就按短边等比缩。 */
  function composeFrame(first, resolution) {
    const width = first.width > 0 ? first.width : 1280
    const height = first.height > 0 ? first.height : 720
    if (resolution === '720p' || resolution === '1080p') {
      const target = resolution === '720p' ? 720 : 1080
      const scale = target / Math.max(1, Math.min(width, height))
      return { width: evenSize(Math.round(width * scale)), height: evenSize(Math.round(height * scale)) }
    }
    return { width: evenSize(width), height: evenSize(height) }
  }

  /**
   * 归一化一段：统一画幅（等比缩 + 黑边补满）、帧率、SAR、音频格式。
   * 没音轨的补一段静音 —— 否则 acrossfade 会因为少一路音轨直接失败。
   */
  async function normalizeClip(ffmpeg, input, output, frame, fps, duration, hasAudio) {
    const vf = `scale=${frame.width}:${frame.height}:force_original_aspect_ratio=decrease,`
      + `pad=${frame.width}:${frame.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`
    const args = ['-y', '-i', input]
    if (hasAudio) {
      args.push('-map', '0:v:0', '-map', '0:a:0')
    } else {
      // anullsrc 是无限长的，用 -t 截成和视频一样长
      args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
      args.push('-map', '0:v:0', '-map', '1:a:0')
    }
    args.push(
      '-vf', vf,
      '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
      '-shortest', output,
    )
    await runCommand(ffmpeg, args, 1_800_000)
  }

  /**
   * 带转场合成：逐段归一化 → xfade 链（画面）+ acrossfade 链（声音）。
   * offset 是「相对前一段已合成时间轴」的起点，公式 offset_i = Σdur(0..i-1) - i×cross。
   */
  async function composeWithTransition(ffmpeg, clips, target, options) {
    const probes = []
    for (const clip of clips) probes.push(await probeClip(ffmpeg, clip))
    const frame = composeFrame(probes[0], options.resolution)
    const minDuration = Math.min(...probes.map((item) => item.duration))
    // 交叠不能超过最短那段的一半，否则 xfade 会算不出 offset
    const cross = Math.max(0.15, Math.min(options.cross, minDuration / 2))
    const normalized = []
    try {
      for (let index = 0; index < clips.length; index += 1) {
        const file = path.join(target.folder, `.norm-${target.token}-${index}.mp4`)
        await normalizeClip(ffmpeg, clips[index], file, frame, options.fps, probes[index].duration, probes[index].hasAudio)
        normalized.push(file)
      }
      const parts = []
      let offset = 0
      let videoTag = '[0:v]'
      let audioTag = '[0:a]'
      for (let index = 1; index < normalized.length; index += 1) {
        offset += probes[index - 1].duration - cross
        const nextVideo = `[v${index}]`
        const nextAudio = `[a${index}]`
        parts.push(`${videoTag}[${index}:v]xfade=transition=${options.transition}:duration=${cross.toFixed(2)}:offset=${offset.toFixed(3)}${nextVideo}`)
        parts.push(`${audioTag}[${index}:a]acrossfade=d=${cross.toFixed(2)}:c1=tri:c2=tri${nextAudio}`)
        videoTag = nextVideo
        audioTag = nextAudio
      }
      const args = ['-y']
      for (const file of normalized) args.push('-i', file)
      args.push(
        '-filter_complex', parts.join(';'),
        '-map', videoTag, '-map', audioTag,
        '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
        target.absolute,
      )
      await runCommand(ffmpeg, args, 1_800_000)
    } finally {
      for (const file of normalized) await rm(file, { force: true })
    }
    const duration = probes.reduce((sum, item) => sum + item.duration, 0) - cross * (clips.length - 1)
    return { duration, width: frame.width, height: frame.height }
  }

  async function mergeClips(rels, prompt, options = {}) {
    const ffmpeg = await detectFfmpeg()
    if (ffmpeg === '') {
      throw new Error('本机没有 ffmpeg，拼不了：先装（winget install Gyan.FFmpeg）再重试，或者手动用剪辑软件拼')
    }
    const clips = []
    for (const rel of rels) {
      const absolute = safePath(rel)
      if (absolute === undefined) throw new Error(`分镜路径不合法：${rel}`)
      const info = await stat(absolute)
      if (!info.isFile()) throw new Error(`分镜文件不存在：${rel}`)
      clips.push(absolute)
    }
    const stamp = dateParts()
    const folder = path.join(config.outputDir, stamp.day)
    await mkdir(folder, { recursive: true })
    const token = `${stamp.time}-${Math.random().toString(36).slice(2, 6)}`
    const transition = typeof options.transition === 'string' && MERGE_TRANSITIONS.has(options.transition)
      ? options.transition
      : ''
    if (transition !== '') {
      const file = `${token}-merge-${transition}-${slugify(prompt || 'compose')}.mp4`
      const composed = await composeWithTransition(ffmpeg, clips, {
        folder,
        token,
        absolute: path.join(folder, file),
      }, {
        transition,
        cross: Number.isFinite(Number(options.cross)) ? Math.min(3, Math.max(0.1, Number(options.cross))) : 0.5,
        resolution: MERGE_RESOLUTIONS.has(String(options.resolution)) ? String(options.resolution) : 'first',
        fps: MERGE_FPS.has(Number(options.fps)) ? Number(options.fps) : 30,
      })
      const info = await stat(path.join(folder, file))
      return {
        file,
        rel: `${stamp.day}/${file}`,
        bytes: info.size,
        duration: composed.duration,
        // 尺寸也带回去：界面要按它预留输出位、显示画幅（以前丢掉了，节点上什么都不显示）
        width: Number(composed.width) || 0,
        height: Number(composed.height) || 0,
        transition,
      }
    }
    const listFile = path.join(folder, `.concat-${token}.txt`)
    await writeFile(listFile, clips.map(concatLine).join('\n'), 'utf8')
    const file = `${token}-merge-${slugify(prompt || 'storyboard')}.mp4`
    const out = path.join(folder, file)
    try {
      try {
        await runCommand(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', out], 300_000)
      } catch {
        // 各段编码参数不一致时 -c copy 会失败，退回统一重编码
        await runCommand(ffmpeg, [
          '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
          '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '128k', out,
        ], 1_800_000)
      }
    } finally {
      await rm(listFile, { force: true })
    }
    const info = await stat(out)
    // 硬切拼接以前时长写死 0：界面看不到时长，卡片就空着。探一下就有了
    const probed = await probeClip(ffmpeg, out).catch(() => undefined)
    return {
      file,
      rel: `${stamp.day}/${file}`,
      bytes: info.size,
      duration: Number(probed?.duration) || 0,
      width: Number(probed?.width) || 0,
      height: Number(probed?.height) || 0,
      transition: '',
    }
  }

  async function handleMerge(req, res) {
    const body = await readJsonBody(req)
    const rels = Array.isArray(body.rels)
      ? [...new Set(body.rels.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()))]
      : []
    if (rels.length < 2) {
      sendJson(res, 400, { ok: false, error: '至少选两条分镜才能拼' })
      return
    }
    if (rels.length > 20) {
      sendJson(res, 400, { ok: false, error: '一次最多拼 20 条分镜' })
      return
    }
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    // 衔接方式 / 交叠时长 / 输出画幅：不传就是原来的硬切拼接，老调用方不受影响
    const transition = typeof body.transition === 'string' && MERGE_TRANSITIONS.has(body.transition) ? body.transition : ''
    const crossRaw = Number(body.cross)
    const cross = Number.isFinite(crossRaw) ? Math.min(3, Math.max(0.1, crossRaw)) : 0.5
    const resolution = MERGE_RESOLUTIONS.has(String(body.resolution)) ? String(body.resolution) : 'first'
    const fps = MERGE_FPS.has(Number(body.fps)) ? Number(body.fps) : 30
    /* 同 /tool：background: true 就回 jobId，合成在后台跑（多段拼接可能好几分钟） */
    const produce = async () => {
      const startedAt = now()
      const merged = await mergeClips(rels, prompt, { transition, cross, resolution, fps })
      return {
        id: `merge-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'video',
        model: 'merge',
        tool: 'merge',
        prompt: prompt !== '' ? prompt : `合并 ${rels.length} 个分镜`,
        file: merged.file,
        rel: merged.rel,
        bytes: merged.bytes,
        width: Number(merged.width) || 0,
        height: Number(merged.height) || 0,
        duration: Number(merged.duration) || 0,
        resolution: transition === '' ? '' : resolution,
        transition: merged.transition ?? '',
        mediaType: 'video/mp4',
        refs: [],
        videos: rels,
        source: 'ui',
        project: '',
        folder: '',
        durationMs: now() - startedAt,
        createdAt: now(),
      }
    }
    if (body.background === true) {
      const runId = sanitizeRunId(body.runId)
      const job = createToolJob({ tool: 'merge', prompt: prompt !== '' ? prompt : `合并 ${rels.length} 个分镜`, refs: rels, kind: 'video', runId })
      sendJson(res, 202, { ok: true, jobId: job.id, runId, accepted: true })
      void finishToolJob(job, produce)
      return
    }
    try {
      const entry = await produce()
      await recordHistory(entry)
      sendJson(res, 200, { ok: true, entry })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /* ---- 工具节点：4K 增强 / 插帧 / 抠图 / 透明 / UI 拆分 ---- */

  /** 工具节点的 id 白名单：客户端菜单里挂的也是这一套。 */
  const TOOL_IDS = new Set(['upscale4k', 'interp', 'matte', 'alpha', 'split', 'spine'])
  let pythonCommand = ''

  /** 探一次 python，结果缓存：'' 没探过、'-' 没有、其余是可执行名。 */
  async function detectPython() {
    if (pythonCommand !== '') return pythonCommand === '-' ? '' : pythonCommand
    for (const candidate of ['python', 'python3', 'python.exe']) {
      try {
        await runCommand(candidate, ['-V'], 10_000)
        pythonCommand = candidate
        return candidate
      } catch {
        // 换下一个
      }
    }
    pythonCommand = '-'
    return ''
  }

  /** 跑一段 python：脚本用 -c 传，路径走 argv，避免临时文件和转义问题。 */
  async function runPython(script, args, timeoutMs = 600_000) {
    const python = await detectPython()
    if (python === '') {
      throw new Error('本机没有 python，这个节点要靠它干活：先装 Python（并 pip install pillow numpy opencv-python rembg）再重试')
    }
    const result = await runCommand(python, ['-c', script, ...args], timeoutMs)
    return result.out.trim()
  }

  const isVideoRel = (rel) => /\.(mp4|mov|webm|m4v|mkv)$/iu.test(rel)
  const isImageRel = (rel) => /\.(png|jpe?g|webp|gif|bmp)$/iu.test(rel)

  /** 工具输出路径：和生成结果放一起，走同一天目录。 */
  async function toolOut(tool, slug, ext) {
    const stamp = dateParts()
    const folder = path.join(config.outputDir, stamp.day)
    await mkdir(folder, { recursive: true })
    const token = `${stamp.time}-${Math.random().toString(36).slice(2, 6)}`
    const file = `${token}-${tool}-${slugify(slug || tool)}.${ext}`
    return { folder, file, rel: `${stamp.day}/${file}`, absolute: path.join(folder, file) }
  }

  /** 工具节点的输入：必须是输出目录里的真文件。 */
  async function toolInput(rel) {
    if (rel === '') throw new Error('这个节点还没接素材：先把图片 / 视频节点连过来')
    const absolute = safePath(rel)
    if (absolute === undefined) throw new Error(`素材路径不合法：${rel}`)
    let info
    try {
      info = await stat(absolute)
    } catch {
      throw new Error(`素材不存在：${rel}`)
    }
    if (!info.isFile()) throw new Error(`素材不存在：${rel}`)
    return { absolute, bytes: info.size }
  }

  const UPSCALE_PY = [
    'import sys',
    'from PIL import Image, ImageFilter',
    'src, dst, long_side = sys.argv[1], sys.argv[2], int(sys.argv[3])',
    'im = Image.open(src)',
    'im = im.convert("RGBA")',
    'w, h = im.size',
    'scale = long_side / max(w, h)',
    'if scale < 1: scale = 1.0',
    'size = (max(1, round(w * scale)), max(1, round(h * scale)))',
    'alpha = im.getchannel("A")',
    'rgb = im.convert("RGB").resize(size, Image.LANCZOS)',
    'rgb = rgb.filter(ImageFilter.UnsharpMask(radius=2, percent=55, threshold=3))',
    'out = rgb.convert("RGBA")',
    'out.putalpha(alpha.resize(size, Image.LANCZOS))',
    'out.save(dst)',
    'print("%dx%d" % out.size)',
  ].join('\n')

  const REMBG_PY = [
    'import sys',
    'from PIL import Image',
    'from rembg import remove',
    'src, dst = sys.argv[1], sys.argv[2]',
    'im = Image.open(src)',
    'out = remove(im)',
    'out.save(dst)',
    'print("%dx%d" % out.size)',
  ].join('\n')

  const SPLIT_PY = [
    'import sys, json, os',
    'import cv2, numpy as np',
    'src, outdir, prefix, min_area = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])',
    'im = cv2.imread(src, cv2.IMREAD_UNCHANGED)',
    'if im is None:',
    '    raise SystemExit("读不到图片")',
    'if im.ndim == 2:',
    '    im = cv2.cvtColor(im, cv2.COLOR_GRAY2BGRA)',
    'if im.shape[2] == 4:',
    '    mask = (im[:, :, 3] > 8).astype("uint8")',
    'else:',
    '    corners = [im[0, 0], im[0, -1], im[-1, 0], im[-1, -1]]',
    '    bg = np.median(np.array(corners), axis=0)',
    '    diff = np.abs(im.astype("int16") - bg.astype("int16")).sum(axis=2)',
    '    mask = (diff > 24).astype("uint8")',
    'n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)',
    'parts = []',
    'for i in range(1, n):',
    '    x, y, w, h, area = stats[i]',
    '    if area < min_area:',
    '        continue',
    '    crop = im[y:y + h, x:x + w].copy()',
    '    if crop.shape[2] == 4:',
    '        sub = labels[y:y + h, x:x + w] == i',
    '        crop[:, :, 3] = np.where(sub, crop[:, :, 3], 0)',
    '    name = "%s-%d.png" % (prefix, len(parts) + 1)',
    '    cv2.imwrite(os.path.join(outdir, name), crop)',
    '    parts.append({"file": name, "x": int(x), "y": int(y), "w": int(w), "h": int(h), "area": int(area)})',
    'print(json.dumps(parts))',
  ].join('\n')

  /** 4K 增强：图片走 PIL 放大 + 锐化，视频走 ffmpeg 放大。不是 AI 超分，是确定性放大。 */
  async function toolUpscale(rel, params) {
    const input = await toolInput(rel)
    const longSide = Math.min(7680, Math.max(256, Number(params?.longSide) || 3840))
    if (isVideoRel(rel)) {
      const ffmpeg = await detectFfmpeg()
      if (ffmpeg === '') throw new Error('本机没有 ffmpeg，视频 4K 增强做不了：先装 ffmpeg')
      const out = await toolOut('4k', 'video', 'mp4')
      await runCommand(ffmpeg, [
        '-y', '-i', input.absolute,
        '-vf', `scale='if(gte(iw,ih),${longSide},-2)':'if(gte(iw,ih),-2,${longSide})':flags=lanczos,unsharp=5:5:0.5`,
        '-map', '0:v:0', '-map', '0:a:0?',
        '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p',
        // 和插帧同一套：源音频可能是 mp4 装不下的编码，统一转 AAC，别在写文件时才炸
        '-c:a', 'aac', '-b:a', '128k', out.absolute,
      ], 1_800_000)
      const info = await stat(out.absolute)
      return { ...out, bytes: info.size, kind: 'video', mediaType: 'video/mp4', duration: 0 }
    }
    if (!isImageRel(rel)) throw new Error(`这个节点只认图片 / 视频：${rel}`)
    const out = await toolOut('4k', 'image', 'png')
    const dims = await runPython(UPSCALE_PY, [input.absolute, out.absolute, String(longSide)])
    const [width, height] = dims.split('x').map((value) => Number(value) || 0)
    const info = await stat(out.absolute)
    return { ...out, bytes: info.size, kind: 'image', mediaType: 'image/png', width, height }
  }

  /** 插帧：ffmpeg minterpolate（运动估计插帧），只吃视频。 */
  async function toolInterp(rel, params) {
    if (!isVideoRel(rel)) throw new Error('插帧只吃视频：先把视频节点连过来')
    const input = await toolInput(rel)
    const ffmpeg = await detectFfmpeg()
    if (ffmpeg === '') throw new Error('本机没有 ffmpeg，插帧做不了：先装 ffmpeg')
    const fps = Math.min(120, Math.max(24, Number(params?.fps) || 60))
    // 源帧率已经够高就别白跑：minterpolate 往下补帧只是慢慢丢帧
    const probe = await probeClip(ffmpeg, input.absolute).catch(() => undefined)
    if (probe !== undefined && probe.fps > 0 && fps <= probe.fps + 0.01) {
      throw new Error(`源视频已经是 ${Math.round(probe.fps)}fps，插帧要选比它更高的目标（120fps 最稳）`)
    }
    // 只有 1 帧的视频插不出中间的帧：minterpolate 会一帧都不输出，白等
    if (probe !== undefined && probe.fps > 0 && probe.duration > 0 && probe.duration * probe.fps < 2) {
      throw new Error(`这段视频只有不到 2 帧（${probe.duration.toFixed(2)}s × ${Math.round(probe.fps)}fps），插不出中间的帧`)
    }
    /*
     * mci 要为每帧分配好几份全尺寸缓冲 + 多尺度运动估计：
     * 7680×4388 实测直接 `Failed to configure input pad` → `-12 Cannot allocate memory`，
     * 连 4K 也要 1 分钟 / 秒素材。所以超过 1080p 就先缩到预算内做插值，再缩回原尺寸，
     * 输出分辨率 / 帧率不变（真帧会软一点，但至少跑得完、也快得多）。
     */
    const sourceWidth = probe === undefined ? 0 : evenSize(Number(probe.width) || 0)
    const sourceHeight = probe === undefined ? 0 : evenSize(Number(probe.height) || 0)
    let filter = `${EVEN_PAD}minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`
    if (sourceWidth > 0 && sourceHeight > 0 && sourceWidth * sourceHeight > INTERP_MAX_PIXELS) {
      const factor = Math.sqrt(INTERP_MAX_PIXELS / (sourceWidth * sourceHeight))
      const workWidth = evenSize(Math.max(2, Math.round(sourceWidth * factor)))
      const workHeight = evenSize(Math.max(2, Math.round(sourceHeight * factor)))
      filter = `${EVEN_PAD}scale=${workWidth}:${workHeight}:flags=lanczos,`
        + `minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1,`
        + `scale=${sourceWidth}:${sourceHeight}:flags=lanczos`
    }
    const out = await toolOut('interp', `${fps}fps`, 'mp4')
    try {
      await runCommand(ffmpeg, [
        '-y', '-i', input.absolute,
        '-vf', filter,
        // 只取第一条画面 / 第一条声音：封面图、多音轨之类的不该混进来
        '-map', '0:v:0', '-map', '0:a:0?',
        '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p',
        // 源音频可能是 pcm / opus 这类 mp4 装不下的格式，统一转 AAC 才不会白跑
        '-c:a', 'aac', '-b:a', '128k',
        out.absolute,
      ], 1_800_000)
    } catch (error) {
      const message = String(error?.message ?? error)
      // 缩过还是内存不够（机器本来就小）：说清楚该怎么办，别只丢一句 Conversion failed
      if (/cannot allocate memory|-12\b|Failed to configure input pad/iu.test(message)) {
        const size = sourceWidth > 0 ? `${sourceWidth}×${sourceHeight}` : '这段视频'
        throw new Error(`${size} 太大，插帧的内存不够：先把视频缩到 1080p 以内再插帧（${message}）`)
      }
      throw error
    }
    const info = await stat(out.absolute)
    return { ...out, bytes: info.size, kind: 'video', mediaType: 'video/mp4', duration: 0 }
  }

  /** 抠图 / 透明：图片走 rembg（u2net），视频走 ffmpeg 色键（逐帧跑模型太慢）。 */
  async function toolMatte(rel, params) {
    const input = await toolInput(rel)
    if (isVideoRel(rel)) {
      const ffmpeg = await detectFfmpeg()
      if (ffmpeg === '') throw new Error('本机没有 ffmpeg，视频抠像做不了：先装 ffmpeg')
      const color = /^[0-9a-f]{6}$/iu.test(String(params?.color ?? '')) ? String(params.color) : '00ff00'
      const out = await toolOut('alpha', 'video', 'mov')
      // prores 4444 带 alpha，mov 才装得下透明视频
      await runCommand(ffmpeg, [
        '-y', '-i', input.absolute,
        '-vf', `colorkey=0x${color}:0.30:0.10,format=yuva444p10le`,
        '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le',
        '-c:a', 'copy', out.absolute,
      ], 1_800_000)
      const info = await stat(out.absolute)
      return { ...out, bytes: info.size, kind: 'video', mediaType: 'video/quicktime', duration: 0 }
    }
    if (!isImageRel(rel)) throw new Error(`这个节点只认图片 / 视频：${rel}`)
    const out = await toolOut('alpha', 'image', 'png')
    const dims = await runPython(REMBG_PY, [input.absolute, out.absolute])
    const [width, height] = dims.split('x').map((value) => Number(value) || 0)
    const info = await stat(out.absolute)
    return { ...out, bytes: info.size, kind: 'image', mediaType: 'image/png', width, height }
  }

  /** UI 拆分：按 alpha（没有 alpha 就按四角底色）找连通块，一块一个 PNG。 */
  async function toolSplit(rel, params) {
    if (!isImageRel(rel)) throw new Error('UI 拆分只吃图片')
    const input = await toolInput(rel)
    const out = await toolOut('split', 'part', 'png')
    const minArea = Math.min(2_000_000, Math.max(16, Number(params?.minArea) || 400))
    const raw = await runPython(SPLIT_PY, [input.absolute, out.folder, out.file.replace(/\.png$/u, ''), String(minArea)])
    let parts = []
    try {
      parts = JSON.parse(raw)
    } catch {
      parts = []
    }
    if (!Array.isArray(parts) || parts.length === 0) {
      throw new Error('没拆出东西：这张图没有透明背景，也没有明显的色块边界（换个 minArea 再试）')
    }
    const rels = parts.map((item) => `${out.rel.replace(/[^/]+$/u, '')}${item.file}`)
    const biggest = parts.reduce((best, item) => (item.area > best.area ? item : best), parts[0])
    const biggestRel = `${out.rel.replace(/[^/]+$/u, '')}${biggest.file}`
    const info = await stat(path.join(out.folder, biggest.file))
    return {
      folder: out.folder,
      file: biggest.file,
      rel: biggestRel,
      bytes: info.size,
      kind: 'image',
      mediaType: 'image/png',
      width: biggest.w,
      height: biggest.h,
      parts: rels,
    }
  }

  async function handleTool(req, res) {
    const body = await readJsonBody(req)
    const tool = String(body.tool ?? '')
    const mode = body.mode === 'ai' ? 'ai' : 'py'
    const rel = typeof body.rel === 'string' ? body.rel.trim() : ''
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    const params = body.params !== null && typeof body.params === 'object' ? body.params : {}
    if (!TOOL_IDS.has(tool)) {
      sendJson(res, 400, { ok: false, error: `未知工具：${tool}` })
      return
    }
    // 参考图节点可能给的是公网链接：本机工具只吃本地文件，先落盘再跑
    const localRel = rel === '' ? '' : await materializeRef(rel).catch((error) => {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
      return undefined
    })
    if (localRel === undefined) return
    // AI 模式目前只有「抠图 / 透明」有本地兜底，其余确实没接，别假装能跑
    if (mode === 'ai' && (tool === 'upscale4k' || tool === 'interp' || tool === 'split' || tool === 'spine')) {
      sendJson(res, 400, {
        ok: false,
        error: 'AI 模式还没接：中转目前没有超分 / 插帧 / 视觉拆分模型，先切到「Python」模式',
      })
      return
    }
    if (tool === 'spine') {
      sendJson(res, 400, {
        ok: false,
        error: 'Spine 拆分还没接：需要部件分割模型（把角色拆成头 / 身 / 四肢），本机和中转都没有',
      })
      return
    }
    /*
     * 两种跑法：
     * - 默认同步返回（agent 调用 / 老客户端 / 测试都走这条，行为不变）；
     * - background: true → 立刻回 jobId，真正的活儿在后台跑完再写入任务表，
     *   界面切页 / 切画布 / 刷新之后按 jobId 接着认领（4K、插帧动辄几分钟，
     *   挂在一个 HTTP 请求上太脆）。
     */
    const produce = async () => {
      const startedAt = now()
      const result = tool === 'upscale4k'
        ? await toolUpscale(localRel, params)
        : tool === 'interp'
          ? await toolInterp(localRel, params)
          : tool === 'split'
            ? await toolSplit(localRel, params)
            : await toolMatte(localRel, params)
      return {
        id: `tool-${now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        kind: result.kind,
        model: `tool:${tool}`,
        tool,
        mode,
        prompt: prompt !== '' ? prompt : `${tool} ${localRel}`,
        file: result.file,
        rel: result.rel,
        bytes: result.bytes,
        width: result.width ?? 0,
        height: result.height ?? 0,
        duration: result.duration ?? 0,
        resolution: '',
        mediaType: result.mediaType,
        refs: [localRel],
        videos: [],
        parts: result.parts ?? [],
        source: 'ui',
        project: '',
        folder: '',
        durationMs: now() - startedAt,
        createdAt: now(),
      }
    }
    if (body.background === true) {
      const runId = sanitizeRunId(body.runId)
      const job = createToolJob({ tool, prompt: prompt !== '' ? prompt : `${tool} ${localRel}`, refs: [localRel], runId })
      sendJson(res, 202, { ok: true, jobId: job.id, runId, accepted: true })
      void finishToolJob(job, produce)
      return
    }
    try {
      const entry = await produce()
      await recordHistory(entry)
      sendJson(res, 200, { ok: true, entry })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /* ---- 优化提示词 ---- */

  async function handleOptimize(req, res) {
    const body = await readJsonBody(req)
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    if (prompt === '') {
      sendJson(res, 400, { ok: false, error: '先写一句想画什么，再点优化' })
      return
    }
    if (prompt.length > 4_000) {
      sendJson(res, 400, { ok: false, error: '原句过长（上限 4000 字）' })
      return
    }
    const presetId = typeof body.preset === 'string' ? body.preset : DEFAULT_PRESET.id
    const preset = OPTIMIZE_PRESETS.find((item) => item.id === presetId) ?? DEFAULT_PRESET
    const key = await resolveOptimizerKey()
    if (key === undefined) {
      sendJson(res, 400, { ok: false, error: `没找到 ${config.optimizer.apiKeyEnv}，优化提示词需要一个对话模型` })
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('优化超时', 'TimeoutError')), config.optimizer.timeoutMs)
    try {
      const response = await fetch(`${config.optimizer.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.value}` },
        body: JSON.stringify({
          model: config.optimizer.model,
          temperature: 0.7,
          messages: [
            { role: 'system', content: preset.system },
            { role: 'user', content: prompt },
          ],
        }),
        signal: controller.signal,
      })
      const raw = await response.text()
      if (!response.ok) {
        sendJson(res, 502, { ok: false, error: `上游 ${response.status}：${raw.slice(0, 200)}` })
        return
      }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        sendJson(res, 502, { ok: false, error: '上游返回的不是 JSON' })
        return
      }
      const content = parsed?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || content.trim() === '') {
        sendJson(res, 502, { ok: false, error: '上游没返回内容' })
        return
      }
      sendJson(res, 200, { ok: true, text: content.trim(), model: parsed.model ?? config.optimizer.model, preset: preset.id, kind: preset.kind })
    } catch (error) {
      const message = error?.name === 'TimeoutError' ? '优化超时，换个短点的句子试试' : `优化失败：${error?.message ?? error}`
      sendJson(res, 502, { ok: false, error: message })
    } finally {
      clearTimeout(timer)
    }
  }

  async function route(req, res) {
    if (!sameOriginOnly(req)) {
      sendJson(res, 403, { ok: false, error: '拒绝跨站请求' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const segments = url.pathname.slice(ROUTE_PREFIX.length).split('/').filter(Boolean)
    const method = req.method ?? 'GET'

    try {
      if (segments.length === 1 && segments[0] === 'state') {
        await handleState(res)
        return
      }
      if (segments.length === 1 && segments[0] === 'generate' && method === 'POST') {
        await handleGenerate(req, res)
        return
      }
      if (segments.length === 1 && segments[0] === 'models') {
        await handleModels(res)
        return
      }
      if (segments.length === 1 && segments[0] === 'settings') {
        if (method === 'POST') await handleSettings(req, res)
        else {
          await loadSettings()
          sendJson(res, 200, { ok: true, settings, tools: toolInfo(), models: { image: config.imageModels, video: config.videoModels } })
        }
        return
      }
      if (segments.length === 1 && segments[0] === 'optimize' && method === 'POST') {
        await handleOptimize(req, res)
        return
      }
      if (segments.length === 1 && segments[0] === 'merge' && method === 'POST') {
        await handleMerge(req, res)
        return
      }
      if (segments.length === 2 && segments[0] === 'refs' && segments[1] === 'probe' && method === 'POST') {
        await handleRefProbe(res)
        return
      }
      if (segments.length === 2 && segments[0] === 'refs' && segments[1] === 'upload' && method === 'POST') {
        await handleRefUpload(req, res)
        return
      }
      if (segments.length === 1 && segments[0] === 'import' && method === 'POST') {
        await handleRefImport(req, res)
        return
      }
      if (segments.length === 2 && segments[0] === 'favorites' && method === 'POST') {
        await handleFavorites(req, res, segments)
        return
      }
      if (segments.length === 1 && segments[0] === 'canvases') {
        await handleCanvases(req, res)
        return
      }
      if (segments.length === 2 && segments[0] === 'library' && method === 'POST') {
        await handleLibrary(req, res, segments)
        return
      }
      if (segments.length === 2 && segments[0] === 'characters' && method === 'POST') {
        await handleCharacters(req, res, segments)
        return
      }
      if (segments.length === 2 && segments[0] === 'pricing' && segments[1] === 'refresh' && method === 'POST') {
        const snapshot = await refreshPricing(true)
        sendJson(res, 200, { ok: snapshot.ok, error: snapshot.error, pricing: pricingView() })
        return
      }
      if (segments.length === 2 && segments[0] === 'specs' && segments[1] === 'refresh' && method === 'POST') {
        const snapshot = await refreshModelSpecs(true)
        sendJson(res, 200, { ok: snapshot.error === '', error: snapshot.error, specs: specsView() })
        return
      }
      if (segments.length === 1 && segments[0] === 'file') {
        await handleFile(url, res, req)
        return
      }
      if (segments.length === 1 && segments[0] === 'open-output' && method === 'POST') {
        const opened = openOutputFolder()
        sendJson(res, 200, { ok: opened, error: opened ? '' : '无法调用系统文件管理器' })
        return
      }
      if (segments[0] === 'history') {
        await handleHistoryAction(req, res, segments)
        return
      }
      if (segments.length === 1 && segments[0] === 'tool' && method === 'POST') {
        await handleTool(req, res)
        return
      }
      if (segments.length === 2 && segments[0] === 'jobs' && method === 'POST') {
        const job = jobs.get(segments[1])
        if (job === undefined) {
          sendJson(res, 404, { ok: false, error: '任务不存在' })
          return
        }
        // 还在排队：直接摘掉，别等它占上槽位再取消
        const waitingAt = pending.indexOf(job)
        if (waitingAt >= 0) {
          pending.splice(waitingAt, 1)
          job.status = 'cancelled'
          job.phase = '已取消'
          job.finishedAt = now()
          if (job.deferred !== undefined) job.deferred.reject(new Error('已取消'))
          sendJson(res, 200, { ok: true })
          return
        }
        if (typeof job.tool === 'string' && job.tool !== '') {
          /*
           * 工具任务不在生成队列里，abort 那个 controller 也没人听：
           * 直接把任务标成已取消，界面不再等它。ffmpeg / python 进程这边杀不掉
           * （跟以前点「取消生成」一样，宿主可能还在算，算完照样进历史）。
           */
          job.status = 'cancelled'
          job.phase = '已取消'
          job.finishedAt = now()
          job.elapsedMs = job.startedAt ? now() - job.startedAt : 0
          sendJson(res, 200, { ok: true })
          return
        }
        job.controller.abort(new DOMException('用户取消', 'AbortError'))
        sendJson(res, 200, { ok: true })
        return
      }
      sendJson(res, 404, { ok: false, error: `未知接口：${url.pathname}` })
    } catch (error) {
      const message = error?.message ?? String(error)
      logger.warn?.(`[hfsy-studio] ${method} ${url.pathname} 出错：${message}`)
      sendJson(res, 500, { ok: false, error: message })
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () => webCtx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: (req, res) => void route(req, res) }),
      'hfsy-studio: api routes',
    )
  })

  ctx.effect(() => () => {
    for (const job of active) job.controller.abort(new DOMException('插件已卸载', 'AbortError'))
    active.clear()
  }, 'hfsy-studio: abort jobs on unload')

  void loadHistory()
  void refreshPricing(true)
  logger.info?.(`[hfsy-studio] hfsy生图工作台已加载：${config.baseUrl} → ${config.outputDir}`)
}
