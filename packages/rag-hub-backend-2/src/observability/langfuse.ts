/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-08 16:54:56
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-08 17:45:22
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/observability/langfuse.ts
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CallbackHandler } from '@langfuse/langchain'
import { LangfuseSpanProcessor } from '@langfuse/otel'
import { NodeSDK } from '@opentelemetry/sdk-node'

let sdk: NodeSDK | undefined
let starting: Promise<void> | undefined

/** Nest 还没加载 ConfigModule 时，把 .env 里尚未进入进程的变量补上。不覆盖已有环境变量。 */
function loadEnvFile() {
  for (const file of [resolve(process.cwd(), '.env'), resolve(__dirname, '../../.env')]) {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      let value = trimmed.slice(eq + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (process.env[key] === undefined) process.env[key] = value
    }
    return
  }
}

function maskExportedData(data: unknown): unknown {
  if (typeof data === 'string') {
    return data.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
  }
  if (Array.isArray(data)) return data.map((item) => maskExportedData(item))
  if (data && typeof data === 'object') {
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, maskExportedData(value)]))
  }
  return data
}

function langfuseEnabled(): boolean {
  return Boolean(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY)
}

/** 全局注入 Langfuse 回调；CommonJS 编译下 import() 也会转换为 require()。 */
async function registerLangfuseHandler() {
  const { CallbackManager } = await import('@langchain/core/callbacks/manager')
  const handler = new CallbackHandler()
  // 项目关闭了 strictBindCallApply，bind() 的返回类型需要显式保留。
  const original = CallbackManager._configureSync.bind(CallbackManager) as typeof CallbackManager._configureSync
  CallbackManager._configureSync = (...args: Parameters<typeof CallbackManager._configureSync>) => {
    const manager = original(...args) ?? new CallbackManager()
    if (!manager.handlers.some((item) => item.name === handler.name)) {
      manager.addHandler(handler, true)
    }
    return manager
  }
}

/** 在第一次模型调用前启动。重复调用无效果。 */
export function startLangfuse(): Promise<void> {
  starting ??= boot()
  return starting
}

async function boot() {
  loadEnvFile()
  if (!process.env.LANGFUSE_TRACING_ENVIRONMENT) {
    process.env.LANGFUSE_TRACING_ENVIRONMENT = process.env.NODE_ENV === 'production' ? 'production' : 'development'
  }
  if (!langfuseEnabled()) return
  sdk = new NodeSDK({
    spanProcessors: [
      new LangfuseSpanProcessor({
        mask: ({ data }) => maskExportedData(data),
      }),
    ],
  })
  sdk.start()
  await registerLangfuseHandler()
}

export async function shutdownLangfuse() {
  if (!sdk) return
  const current = sdk
  sdk = undefined
  await current.shutdown()
}
