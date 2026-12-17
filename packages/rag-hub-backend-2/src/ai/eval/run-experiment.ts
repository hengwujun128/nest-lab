/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-08 15:47:57
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-17 10:05:06
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/ai/eval/run-experiment.ts
 */
import { NestFactory } from '@nestjs/core'
import { Logger } from '@nestjs/common'
import { LangfuseClient } from '@langfuse/client'
import { AppModule } from '../../app.module'
import { AiStreamService } from '../ai-stream.service'
import { RoleCode } from '../../common/constants/roles'
import { isLangfuseEnabled, startLangfuseTracing, shutdownLangfuseTracing } from '../../observability/langfuse'
import type { AuthUser } from '../../auth/auth-user.interface'
import { GOLDEN_DATASET } from './golden-dataset'
import type { ChatEvalSnapshot } from './eval.types'
import { printSummary } from './summary'
import { evaluate } from './evaluators'

const logger = new Logger('EvalRag')

/** 评测用管理员，避免文档 ACL 把公开制度测成空召回。 */
function evalUser(): AuthUser {
  return {
    userId: process.env.EVAL_USER_ID || 'eval-admin',
    username: 'eval',
    roles: [RoleCode.ADMIN],
    permissions: [],
    teamIds: [],
  }
}

async function main() {
  // 仅评测进程可覆盖单次模型超时，默认沿用服务配置。
  if (process.env.EVAL_CHAT_TIMEOUT_MS) process.env.AI_CHAT_TIMEOUT_MS = process.env.EVAL_CHAT_TIMEOUT_MS
  // 仅影响当前进程，避免外部追踪服务不可用时阻塞本地回归。
  if (process.env.EVAL_LOCAL === '1') {
    process.env.LANGFUSE_PUBLIC_KEY = ''
    process.env.LANGFUSE_SECRET_KEY = ''
  }
  startLangfuseTracing()
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  })
  const stream = app.get(AiStreamService)
  const filters = process.env.EVAL_FILTER?.split(',')
    .map((v) => v.trim())
    .filter(Boolean)
  const data = GOLDEN_DATASET.filter(
    ({ metadata: m }) => !filters?.length || filters.includes(m.id) || filters.includes(m.suite),
  )
  const user = evalUser()
  const records = new Map<string, Awaited<ReturnType<typeof evaluate>>>()
  const task = async ({ input, metadata }: (typeof data)[number]): Promise<ChatEvalSnapshot> => {
    const start = Date.now()
    logger.log('评测 ' + metadata.id)
    try {
      const out = await stream.runForEval(input.question, 5, user)
      if (!out.answer.trim() || out.answer === '未能生成回答。') out.executionError ||= '无有效回答'
      return { ...out, latencyMs: Date.now() - start }
    } catch (e) {
      const executionError = e instanceof Error ? e.message.slice(0, 250) : '执行失败'
      logger.error(metadata.id + ' ' + executionError)
      return {
        question: input.question,
        answer: '',
        executionError,
        latencyMs: Date.now() - start,
        intent: 'kb',
        allowGraph: false,
        allowRetrieve: false,
        allowWeb: false,
        graphQueries: [],
        graphUsed: false,
        webUsed: false,
        retrieveCount: 0,
        rewritten: false,
        rawHits: [],
        gradedHits: [],
        webSnippet: '',
      }
    }
  }
  const evaluator = async (args: Parameters<typeof evaluate>[0]) => {
    const scores = await evaluate(args)
    records.set(args.input.question, scores)
    console.log(
      'EVAL_ITEM',
      args.input.question,
      JSON.stringify(scores.map((s) => [s.name, s.value, s.value < 1 ? s.comment : ''])),
    )
    return scores
  }
  const client = isLangfuseEnabled() ? new LangfuseClient({ timeout: 60 }) : undefined
  try {
    if (!data.length) throw new Error('EVAL_FILTER 未匹配题目')
    if (client) {
      const result = await client.experiment.run({
        name: 'agentic-rag',
        description: 'v2 文档检索、事实依据、端到端成功率',
        data,
        task,
        evaluators: [evaluator],
        maxConcurrency: Number(process.env.EVAL_CONCURRENCY ?? 1),
        metadata: {
          rubric: 'v2',
          planned: data.length,
          chatTimeoutMs: Number(process.env.AI_CHAT_TIMEOUT_MS ?? 60000),
          model: process.env.MODEL_NAME || process.env.LLM_MODEL || 'qwen-plus',
          judge: process.env.EVAL_JUDGE_MODEL || process.env.MODEL_NAME || process.env.LLM_MODEL || 'qwen-plus',
        },
      })
      console.log('EXPERIMENT', result.experimentId, result.experimentUrl)
    } else {
      const pending = data.values()
      const worker = async () => {
        for (const item of pending) await evaluator({ ...item, output: await task(item) })
      }
      await Promise.all(
        Array.from({ length: Math.min(data.length, Math.max(1, Number(process.env.EVAL_CONCURRENCY) || 1)) }, worker),
      )
    }
    printSummary([...records.values()], data.length)
    for (const d of data) if (!records.has(d.input.question)) logger.error('缺失条目 ' + d.metadata.id)
  } finally {
    try {
      await client?.flush()
    } finally {
      await shutdownLangfuseTracing()
      await app.close()
    }
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
