import { summarize } from './summary'
import { evaluate, generationScores, retrievalScores, taskSuccess } from './evaluators'
import type { ChatEvalHit, ChatEvalSnapshot, GoldenExpected } from './eval.types'
import { GOLDEN_DATASET } from './golden-dataset'

function hit(documentTitle: string): ChatEvalHit {
  return { documentTitle, documentId: 'id', heading: null, score: 1, excerpt: '' }
}
const values = (scores: { name: string; value: number }[]) => Object.fromEntries(scores.map((s) => [s.name, s.value]))
const exp: GoldenExpected = { intent: 'kb', keyPoints: ['甲', '乙'] }
const verdict: Parameters<typeof generationScores>[1] = {
  correct: true,
  refused: false,
  forbidden: false,
  relevance: 'full',
  covered: [1, 2],
  available: [1, 2],
  claims: [{ fact: '甲', supported: true }],
  reason: '通过',
}
const base = ['intent_match', 'tool_policy', 'execution_ok', 'judge_ok'].map((name) => ({
  name,
  value: 1,
  comment: '',
}))

it('用文件名精确匹配，重复文档仅贡献一次，缺位计零', () => {
  const raw = ['noise', 'A.pdf', 'a', 'b-extra', 'c', 'b'].map(hit)
  const s = values(retrievalScores(raw, [hit('b'), hit('a')], ['a', 'b']))
  expect(s).toMatchObject({ hit_at_5: 1, precision_at_5: 0.4, recall_at_5: 0.5, mrr_at_5: 0.5, context_doc_recall: 1 })
  expect(s.ndcg_at_5).toBeCloseTo(1 / (1 + Math.log2(3)))
  expect(values(retrievalScores([hit('a')], [], ['a'])).precision_at_5).toBe(0.2)
})
it('无召回计零，空金标只检查保留结果', () => {
  expect(Object.values(values(retrievalScores([], [], ['a']))).every((v) => v === 0)).toBe(true)
  expect(values(retrievalScores([hit('a')], [], []))).toEqual({ irrelevant_context_filter_pass: 1 })
  expect(values(retrievalScores([], [hit('a')], []))).toEqual({ irrelevant_context_filter_pass: 0 })
})
it('要点去重，利用率仅统计证据提供的要点，逐条核对事实', () => {
  const scores = generationScores(exp, {
    ...verdict,
    covered: [1, 1, 10],
    available: [1],
    claims: [...verdict.claims, { fact: '丙', supported: false }],
  })
  expect(values(scores)).toMatchObject({
    faithfulness: 0.5,
    groundedness: 0.5,
    completeness: 0.5,
    context_utilization: 1,
  })
  expect(taskSuccess(exp, [...base, ...scores]).value).toBe(0)
})
it('缺少评审、禁用事实或无证据不能通过正样本', () => {
  const scores = generationScores(exp, verdict)
  expect(taskSuccess(exp, [...base, ...scores]).value).toBe(1)
  expect(taskSuccess(exp, [...base.slice(0, 3), ...scores]).value).toBe(0)
  expect(taskSuccess(exp, [...base, ...generationScores(exp, { ...verdict, claims: [] })]).value).toBe(0)
  expect(taskSuccess(exp, [...base, ...generationScores(exp, { ...verdict, forbidden: true })]).value).toBe(0)
})
it('正确拒答无需虚构事实分数，要求改写的题仍需改写', () => {
  const refusal: GoldenExpected = { intent: 'kb', expectRefusal: true, documentKeys: [] }
  const scores = [
    ...base,
    ...retrievalScores([], [], []),
    ...generationScores(refusal, { ...verdict, refused: true, claims: [] }),
  ]
  expect(values(scores).faithfulness).toBeUndefined()
  expect(taskSuccess(refusal, scores).value).toBe(1)
  expect(taskSuccess({ ...refusal, expectRewrite: true }, scores).value).toBe(0)
})
it('执行异常保留失败记录，无需调用评审', async () => {
  const output = { executionError: 'timeout', latencyMs: 60000 } as ChatEvalSnapshot
  expect(values(await evaluate({ input: { question: 'x' }, output, expectedOutput: exp }))).toEqual({
    execution_ok: 0,
    agent_latency_ms: 60000,
    task_success: 0,
  })
})
it('题号和输入唯一', () => {
  for (const ids of [GOLDEN_DATASET.map((d) => d.metadata.id), GOLDEN_DATASET.map((d) => d.input.question)])
    expect(new Set(ids).size).toBe(ids.length)
})
it('缺失题目保留在任务成功率分母，诊断项仅统计适用题', () => {
  const row = [...base, { name: 'task_success', value: 1 }, { name: 'agent_latency_ms', value: 50 }]
  const { summary, incomplete, p95 } = summarize([row], 2)
  expect(summary[0]).toEqual({ name: 'task_success', mean: 0.5, n: 2, scored: 1 })
  expect(summary.find((s) => s.name === 'intent_match')?.mean).toBe(1)
  expect(incomplete).toBe(true)
  expect(p95).toBe(50)
  expect(summarize([row], 1).incomplete).toBe(false)
})
it('有标准答案却完全拒答时，即使评审认为合理也不能算答对', () => {
  const scores = generationScores(exp, { ...verdict, refused: true, covered: [], available: [], claims: [] })
  expect(values(scores).answer_correctness).toBe(0)
  expect(taskSuccess(exp, [...base, ...scores]).value).toBe(0)
})
