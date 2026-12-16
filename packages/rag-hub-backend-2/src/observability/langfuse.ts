/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-09 13:41:06
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-15 16:28:59
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/observability/langfuse.ts
 */
import { Logger } from '@nestjs/common'
import { NodeSDK } from '@opentelemetry/sdk-node'
import { LangfuseSpanProcessor } from '@langfuse/otel'
import { startActiveObservation, propagateAttributes } from '@langfuse/tracing'

const logger = new Logger('Langfuse')

let sdk: NodeSDK | undefined

/** 配了公私钥才上报；评测脚本同样依赖这组变量。 */
export function isLangfuseEnabled(): boolean {
  return Boolean(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY)
}

/** 启动 Langfuse 追踪 */
export function startLangfuseTracing(): void {
  if (sdk || !isLangfuseEnabled()) return

  sdk = new NodeSDK({
    spanProcessors: [new LangfuseSpanProcessor()],
  })
  sdk.start()
  logger.log(`Langfuse tracing 已启动 baseUrl=${process.env.LANGFUSE_BASE_URL ?? 'https://cloud.langfuse.com'}`)
}

/** 关闭 Langfuse 追踪 */
export async function shutdownLangfuseTracing(): Promise<void> {
  if (!sdk) return
  await sdk.shutdown()
  sdk = undefined
  logger.log('Langfuse tracing 已关闭')
}

/**定义 span 的名称和运行函数 */
export async function withObservation<T>(
  // span 的名称
  name: string,
  // 运行函数，用于更新 span 的属性
  run: (update: (fields: Record<string, unknown>) => void) => Promise<T>,
): Promise<T> {
  if (!isLangfuseEnabled()) {
    return run(() => undefined)
  }

  return startActiveObservation(name, async (span) =>
    run((fields) => {
      span.update(fields)
    }),
  )
}

export async function withTraceAttrs<T>(
  attrs: {
    userId?: string
    sessionId?: string
    tags?: string[]
  },
  run: () => Promise<T>,
): Promise<T> {
  if (!isLangfuseEnabled()) return run()
  // 将 attrs 中的属性添加到 trace 中
  return propagateAttributes(attrs, run)
}
