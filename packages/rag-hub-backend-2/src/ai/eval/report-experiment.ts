import { printSummary } from './summary'
import { existsSync } from 'node:fs'
import { LangfuseClient } from '@langfuse/client'

async function pages<T>(
  load: (cursor?: string) => PromiseLike<{ data: T[]; meta: { cursor?: string } }>,
): Promise<T[]> {
  const rows: T[] = []
  let cursor: string | undefined
  do {
    const page = await load(cursor)
    rows.push(...page.data)
    cursor = page.meta.cursor
  } while (cursor)
  return rows
}

// 仅读取本次实验和对应 trace 的生成用量，不下载问答正文。
async function main() {
  if (existsSync('.env')) process.loadEnvFile('.env')
  const experimentId = process.argv[2]
  if (!experimentId) throw new Error('用法 pnpm run eval:report <experimentId> [起始日期]')
  const fromStartTime = new Date(process.argv[3] || Date.now() - 30 * 86400000).toISOString()
  const { api } = new LangfuseClient({ timeout: 60 })
  const items = await pages((cursor) =>
    api.experiments.listItems({
      experimentId,
      fromStartTime,
      cursor,
      fields: 'core,metadata,scores',
      limit: 100,
      scoreLimit: 50,
    }),
  )
  if (!items.length) throw new Error('未查到实验，请检查时间范围或等待 Langfuse 同步')
  const planned = Number(items[0].experimentMetadata?.planned)
  const rows = items.map((item) => {
    const scores = item.scores ?? []
    console.log(
      item.experimentItemMetadata?.id ?? item.id,
      item.traceId,
      scores.length,
      'scores',
      scores.find((s) => s.name === 'task_success')?.value ?? '未评分',
    )
    return scores.flatMap((s) => (typeof s.value === 'number' ? [{ name: s.name, value: s.value }] : []))
  })
  console.log(items[0].experimentName, '计划', planned, '收到', items.length)
  printSummary(rows, planned)
  let cost = 0,
    priced = 0,
    tokens = 0,
    observed = 0,
    generations = 0
  for (const { traceId } of items) {
    const rows = await pages((cursor) =>
      api.observations.getMany({
        traceId,
        cursor,
        type: 'GENERATION',
        fields: 'core,usage',
        limit: 100,
        fromStartTime,
      }),
    )
    if (rows.length) observed++
    generations += rows.length
    for (const row of rows) {
      const usage = row.usageDetails
      tokens += usage?.total ?? (usage?.input ?? 0) + (usage?.output ?? 0)
      if (row.totalCost != null && row.totalCost > 0) {
        priced++
        cost += row.totalCost
      }
    }
  }
  console.log('有生成记录的题数', observed, '已记录 tokens', tokens, '有定价的生成记录', priced, '/', generations)
  if (observed === items.length && priced === generations) console.log('每题已追踪生成成本 USD', cost / items.length)
  else console.log('成本数据不完整，跳过每题成本')
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '读取实验失败')
  process.exitCode = 1
})
