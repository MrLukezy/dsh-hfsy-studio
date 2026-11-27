/**
 * 「优化提示词」真网关联调：把 9 套预设挨个跑一遍，看实际产出。
 *
 *   node test/optimize-live.mjs            # 用默认样例句跑全部预设
 *   node test/optimize-live.mjs 一只猫     # 换自己的句子
 *
 * 会真的调用对话模型，每次几分钱。密钥从 DSH 凭据库 / 环境变量取。
 */

import { readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outputDir = path.join(here, 'output-optimize-live')

async function readKey() {
  if (process.env.ELEX_API_KEY) return process.env.ELEX_API_KEY
  try {
    const raw = await readFile(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    return /ELEX_API_KEY:\s*(\S+)/u.exec(raw)?.[1]
  } catch {
    return undefined
  }
}

const key = await readKey()
if (key === undefined) {
  console.error('没找到 ELEX_API_KEY，无法联调')
  process.exit(1)
}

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
      callback({ credentials: { resolve: async (name) => (name === 'ELEX_API_KEY' ? { value: key, source: 'credentials' } : undefined) } })
    }
    if (names.includes('webServer')) {
      callback({
        webServer: { register(spec) { webHandlers.push(spec); return () => {} } },
        effect(fn) {
          const dispose = fn()
          return typeof dispose === 'function' ? dispose : () => {}
        },
      })
    }
  },
}

apply(ctx, {
  baseUrl: 'https://www.hfsyapi.cn/v1',
  apiKeyEnv: 'ELEX_API_KEY',
  outputDir,
  optimizer: {
    baseUrl: 'https://key.elex-tech.com/v1',
    apiKeyEnv: 'ELEX_API_KEY',
    model: 'deepseek-v4.1-flash-1017',
    timeoutMs: 90_000,
  },
})

const route = webHandlers[0]
const server = createServer((req, res) => {
  if (req.url?.startsWith(route.path) !== true) {
    res.writeHead(404).end('no')
    return
  }
  void route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}${route.path}`

async function call(suffix, body) {
  const response = await fetch(`${base}${suffix}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, payload: JSON.parse(await response.text()) }
}

const sample = process.argv[2] ?? '小狗和小猫在雨夜的街头'

const state = await call('/state')
const presets = state.payload.optimizePresets ?? []
console.log(`预设 ${presets.length} 套，样例句：「${sample}」\n`)

let failed = 0
for (const preset of presets) {
  const startedAt = Date.now()
  const result = await call('/optimize', { prompt: sample, preset: preset.id })
  const cost = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  if (result.status !== 200) {
    failed += 1
    console.log(`✗ ${preset.label.padEnd(6)} ${cost}  ${result.payload.error}`)
    continue
  }
  const text = result.payload.text
  console.log(`✓ ${preset.label.padEnd(6)} [${result.payload.kind}] ${cost}  ${text.length} 字`)
  console.log(`  ${text}\n`)
}

server.close()
await rm(outputDir, { recursive: true, force: true })
console.log(failed === 0 ? '全部通过' : `${failed} 套失败`)
process.exit(failed === 0 ? 0 : 1)