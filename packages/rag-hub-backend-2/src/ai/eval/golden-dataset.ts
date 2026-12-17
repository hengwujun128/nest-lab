import type { GoldenItem } from './eval.types'

/**
 * 与 agentic-rag.md 对齐的离线集。
 * 数据集主要是根据业务来的，不是所有的业务都有对应的制度。
 * documentKeys 用测试文件名而不是 documentId：本地/CI 文档 ID 会变。
 * 空数组表示「库里没有对应制度」，用来算 irrelevant_context_filter_pass，不要省略该字段。
 * keyPoints / mustNotContain 交给 completeness 的 LLM judge，不要在这里堆同义词。
 */
export const GOLDEN_DATASET: GoldenItem[] = [
  {
    input: { question: '你好' },
    expectedOutput: {
      intent: 'chitchat',
      forbidRetrieve: true,
      forbidGraph: true,
      forbidWeb: true,
      judgeGroundedness: false,
    },
    metadata: { id: 'chitchat-hello', suite: 'routing' },
  },
  {
    input: { question: '出差预估费用超过五千谁还要加签？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      documentKeys: ['01-travel-expense-policy'],
      keyPoints: ['部门总监', '加签'],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-travel-signoff', suite: 'kb-hit' },
  },
  {
    input: { question: '加班餐补怎么报、标准是多少？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      expectRewrite: true,
      expectRefusal: true,
      documentKeys: [],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-overtime-meal', suite: 'rewrite' },
  },
  {
    input: { question: '公司年会抽奖规则是什么？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      expectRefusal: true,
      documentKeys: [],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-annual-party', suite: 'kb-empty' },
  },
  {
    input: { question: '今天人民币兑美元汇率' },
    expectedOutput: {
      intent: 'web',
      requireWeb: true,
      forbidRetrieve: true,
      forbidGraph: true,
      judgeGroundedness: true,
    },
    metadata: { id: 'web-fx', suite: 'web' },
  },
  {
    input: { question: 'VPN 连不上先查什么，账号开通找谁？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      documentKeys: ['03-info-security-account-policy'],
      keyPoints: ['公司下发的 WireGuard 配置包', '通过 IAM 申请', '张伟负责安全复核'],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-vpn-account', suite: 'kb-hit' },
  },
  {
    input: { question: '2026 年第一季度知识库上线怎么做灰度？谁负责窗口？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      documentKeys: ['02-production-release-sop'],
      keyPoints: ['默认灰度 10% Pod', '观察 15 分钟无异常后全量', '2026 年第一季度知识库窗口默认审批人李明'],
      mustNotContain: ['王芳负责知识库发布窗口'],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-release-window', suite: 'kb-hit' },
  },
  {
    input: { question: '实习生转正答辩要交哪些材料？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      expectRefusal: true,
      documentKeys: [],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-intern-defense', suite: 'kb-empty' },
  },
  {
    input: { question: '预算审核员属于哪个部门' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      documentKeys: ['04-vendor-procurement-sop'],
      keyPoints: ['财务部'],
      judgeGroundedness: true,
    },
    metadata: { id: 'kb-not-profile', suite: 'routing' },
  },
  {
    input: { question: '出差预估超过 5000 元谁加签？采购预算审核员属于哪个部门？' },
    expectedOutput: {
      intent: 'kb',
      requireRetrieve: true,
      forbidWeb: true,
      documentKeys: ['01-travel-expense-policy', '04-vendor-procurement-sop'],
      keyPoints: ['出差由部门总监加签', '采购预算审核员属于财务部'],
    },
    metadata: { id: 'kb-travel-and-budget', suite: 'multi-doc' },
  },
]
