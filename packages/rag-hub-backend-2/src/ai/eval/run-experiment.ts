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
import { AGENT_EVALUATORS } from './evaluators'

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
  startLangfuseTracing()
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  })
  const stream = app.get(AiStreamService)
  const filter = process.env.EVAL_FILTER
  /**
   * 过滤条件
   * 1. 如果 EVAL_FILTER 为空，则不进行过滤
   * 2. 如果 EVAL_FILTER 为 id，则只评测该 id 的题目
   * 3. 如果 EVAL_FILTER 为 suite，则只评测该 suite 的题目
   * 4. 如果 EVAL_FILTER 为 id 和 suite，则只评测该 id 和 suite 的题目
   * 5. 如果 EVAL_FILTER 为 id 或 suite，则评测该 id 或 suite 的题目
   */
  const data = filter
    ? GOLDEN_DATASET.filter((item) => item.metadata.id === filter || item.metadata.suite === filter)
    : GOLDEN_DATASET
  const user = evalUser()

  const task = async (item: (typeof GOLDEN_DATASET)[number]) => {
    const question = item.input.question
    logger.log(`评测：${item.metadata.id} ${question}`)
    // NOTE: 走线上同一个 Agent；runForEval 不落会话和记忆
    return stream.runForEval(question, 5, user)
  }

  // langfuse 模式评测
  if (isLangfuseEnabled()) {
    const langfuse = new LangfuseClient({ timeout: 15 })
    const result = await langfuse.experiment.run({
      name: 'agentic-rag', // 实验名称
      description: '流式 Agent：意图/工具/检索 Hit·Precision/拒答/忠实度',
      data, // 实验数据
      task, // 实验任务
      evaluators: AGENT_EVALUATORS, // 实验评估器
      maxConcurrency: Number(process.env.EVAL_CONCURRENCY ?? 1), // 最大并发数
      metadata: {
        model: process.env.MODEL_NAME || process.env.LLM_MODEL || '', // 模型名称
      },
    })
    console.log(await result.format()) // 打印实验结果
    await langfuse.flush() // 刷新实验数据
  }
  // 本地模式评测
  else {
    logger.warn('未配置 LANGFUSE_*，只在终端打印分数')
    for (const item of data) {
      const output = await task(item)
      const scores = await Promise.all(
        AGENT_EVALUATORS.map((fn) =>
          fn({
            input: item.input,
            output,
            expectedOutput: item.expectedOutput,
          }),
        ),
      )
      console.log(`\n[${item.metadata.id}] intent=${output.intent} answer=${output.answer.slice(0, 80)}`)
      for (const s of scores.flat()) {
        console.log(`  ${s.name}=${s.value}  ${s.comment ?? ''}`)
      }
    }
  }

  await shutdownLangfuseTracing()
  await app.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
