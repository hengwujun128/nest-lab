type NumericScore = { name: string; value: number }

/** 对每题等权。执行或评分失败时仍保留计划分母，诊断指标只汇总适用题。 */
export function summarize(rows: NumericScore[][], planned: number) {
  const metrics = new Map<string, number[]>([['task_success', []]])
  for (const row of rows) {
    const names = new Set<string>()
    for (const { name, value } of row) {
      if (names.has(name)) throw new Error('同一题重复评分 ' + name)
      names.add(name)
      const values = metrics.get(name) ?? []
      values.push(value)
      metrics.set(name, values)
    }
  }
  const summary = [...metrics].map(([name, values]) => {
    const n = name === 'task_success' ? planned : values.length
    return { name, mean: values.reduce((sum, v) => sum + v, 0) / n, n, scored: values.length }
  })
  const latency = metrics.get('agent_latency_ms')?.sort((a, b) => a - b)
  const incomplete =
    rows.length !== planned ||
    rows.some((row) =>
      ['execution_ok', 'judge_ok', 'task_success'].some(
        (name) => !row.some((s) => s.name === name && (name === 'task_success' || s.value === 1)),
      ),
    )
  return { summary, incomplete, p95: latency?.[Math.ceil(latency.length * 0.95) - 1] }
}

export function printSummary(rows: NumericScore[][], planned: number) {
  if (!Number.isInteger(planned) || planned < 1) throw new Error('缺少有效的计划题数')
  const { summary, incomplete, p95 } = summarize(rows, planned)
  for (const { name, mean, n, scored } of summary) console.log(name, mean, 'n=' + n, 'scored=' + scored)
  if (p95 != null) console.log('p95_ms', p95)
  if (incomplete) {
    console.warn('存在缺失条目、执行失败或评审异常，汇总仅供排查')
    process.exitCode = 1
  }
}
