/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-11-02 17:02:32
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-18 17:18:20
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/ai/chat-query-rewrite.service.ts
 */
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { ChatOpenAI } from '@langchain/openai'
import { HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages'

import { z } from 'zod'
import { compactRewriteContext } from './chat-memory.util'
import type { ChunkHit } from '../pipeline/types/pipeline.types'

/** 可观测性 */
import { withObservation } from '../observability/langfuse'

/**
 * 内部模型（意图 / 评估 / 改写）的 run 带这个 tag，LangGraph 的 messages 流会跳过，
 * 结构化 JSON 不会混进 Agent 回答正文；tracing 链路仍挂在 Agent run 下。
 * 见 @langchain/langgraph pregel/messages：tags 含 langsmith:nostream / nostream 时不收集。
 */
const NOSTREAM_TAG = 'langsmith:nostream'

/*
 * 【已停用，保留作对照】invokeIsolated
 *
 * 原思路：Agent 流式运行时，callbacks 存在 AsyncLocalStorage（ALS）里，工具里再 invoke
 * 内部模型会继承 StreamMessagesHandler，JSON 进 messages 流变成回答正文；
 * 用 runWithConfig 在调用期间替换 ALS，切断继承。
 *
 * 停用原因（对照 @langchain/core@1.2.9 singletons runWithConfig 实现）：
 * 1. 实际生效的只是「清空 ALS」：callbacks 为 [] 拿不到 parentRunId，第三个参数 true 又跳过建 RunTree，
 *    最终是 storage.run(undefined, run)。
 * 2. tags / metadata 没有传下去：config 只挂在 runTree.extra 上，runTree 为 undefined 时直接丢弃；
 *    项目里也没有按 kh-internal 过滤的代码，所谓「双保险」两层都不存在。
 * 3. 切断了可观测性：父级 tracer / callback 全部断开，LangSmith 里这几次调用要么变孤立根 run，
 *    要么不可见；按 callback 统计 token 也会漏。
 * 4. 依赖底层 API：AsyncLocalStorageProviderSingleton.runWithConfig 的第三个参数和
 *    CallbackManager._configureSync 行为不在公开文档里，升级 core 可能变。
 *
 * 替代：构造内部模型时带 NOSTREAM_TAG，由 LangGraph 官方逻辑跳过流式收集，见上方。
 *
 * import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons'
 *
 * function invokeIsolated<T>(run: () => Promise<T>): Promise<T> {
 *   return AsyncLocalStorageProviderSingleton.runWithConfig(
 *     {
 *       callbacks: [],
 *       tags: ['kh-internal'],
 *       metadata: { khInternal: true },
 *     },
 *     run,
 *     true,
 *   )
 * }
 */

/** 本轮路由意图。kb = knowledge base（知识库） */
export const CHAT_INTENTS = [
  'chitchat', // 问好、致谢、与库无关的闲聊
  'profile', // 只问/改用户自己的名字、部门、回答偏好
  'kb', // 公司制度、流程、岗位、内部系统
  'web', // 只要公开时效信息
  'kb_then_web', // 先查知识库，不够再联网
] as const

export type ChatIntent = (typeof CHAT_INTENTS)[number]

/** 意图识别结果：同时给出改写检索词，以及本轮允许哪些工具。 */
export type ChatRoutePlan = {
  intent: ChatIntent // 具体意图
  label: string // 意图在过程条上的中文名
  /** 消解指代后的独立短查询，给 RAG / 联网用 */
  query: string
  /** 图谱用的短实体名，如 发票 / 报销 / 差旅；整句不能拿去对图 */
  graphQueries: string[]
  /** kb / kb_then_web 才挂 retrieve_knowledge */
  allowRetrieve: boolean
  /** 与 allowRetrieve 相同：要查知识库的轮次才查图谱 */
  allowGraph: boolean
  /** web / kb_then_web 才挂 web_search */
  allowWeb: boolean
}

/** JSON 对话接口用的精简形态；流式走 ChatRoutePlan */
export type RetrieveQueryPlan = {
  query: string
  needRetrieve: boolean
}

/** 一轮检索后的切题判断。empty 不调模型。 */
export type HitGrade = {
  ok: boolean
  reason:
    /** 没有 chunk 命中 */
    | 'empty'
    /** 命中能支撑作答 */
    | 'relevant'
    /** 有命中但主题不是同一件事 */
    | 'irrelevant'
  text: string
}

/** 意图在过程条上的中文名 */
const INTENT_LABEL: Record<ChatIntent, string> = {
  chitchat: '闲聊',
  profile: '个人偏好',
  kb: '知识库',
  web: '联网搜索',
  kb_then_web: '知识库，不足则联网',
}

/** TIPS:意图识别的结构化输出 */
const routeSchema = z.object({
  intent: z
    .enum(CHAT_INTENTS)
    .describe(
      'chitchat=寒暄闲聊；profile=只改用户自己的名字/偏好；kb=制度流程岗位系统；web=只要公开时效信息；kb_then_web=先查库不够再搜网',
    ),
  standalone_query: z.string().describe('可独立检索的一句中文短查询，消解指代。闲聊/偏好可原样'),
  graph_queries: z
    .array(z.string())
    .optional()
    .describe('图谱短实体名：2～6 个、每个 2～8 字。闲聊/偏好/纯联网必须空数组'),
})

/** 检索切题评估的结构化输出 */
const gradeSchema = z.object({
  relevant: z.boolean().describe('只要有能支撑作答的资料即为 true；仅关键词沾边、主题不是同一件事为 false'),
  reason: z.string().describe('一句中文：为何切题或不切题'),
})

/** 不足后改写检索词的结构化输出 */
const retryRewriteSchema = z.object({
  query: z.string().describe('与上次不同的一句中文检索词，不超过 40 字，针对用户原问题'),
})

/** 判断命中资料是否针对用户问题 */
const GRADE_PROMPT =
  '你是企业知识库的检索评估器。判断命中资料能否回答用户问题。\n' +
  '\n' +
  '- 切题：同一主题、同一制度/岗位/流程，能支撑作答（不必覆盖每个细节）\n' +
  '- 不切题：只是词沾边（如问加班餐补却命中差旅报销）、或完全另一件事\n' +
  '- 只根据给定标题和摘录判断，不要假设库里还有别的文档\n' +
  '- 输出不要解释字段以外的内容'

/** 不足时换一种问法再查知识库 */
const RETRY_REWRITE_PROMPT =
  '你是企业知识库的检索改写器。上次检索不足，请换一种问法再查。\n' +
  '\n' +
  '- 紧扣用户原问题，不要跑题\n' +
  '- 不要重复上次检索词\n' +
  '- 可换同义、补全制度/岗位/补贴类型等核心实体\n' +
  '- 不要编造条款号、专有名词\n' +
  '- 一句中文，尽量不超过 40 字'

/** 本轮意图 + 建议检索词（进 Agent 前只跑一次） */
const ROUTE_PROMPT =
  '你是企业知识库的意图与检索改写器。根据对话判断本轮意图，并给出一条可检索短查询。\n' +
  '\n' +
  '## intent\n' +
  '- chitchat：问好、致谢、与库无关的闲聊\n' +
  '- profile：只问/改「我自己」的名字、我所在部门、回答长短偏好。主语必须是用户本人\n' +
  '- kb：公司制度、流程、岗位、内部系统、文档\n' +
  '- web：只要最新公开信息，明显不是内部制度\n' +
  '- kb_then_web：像内部问题但也可能要外部时效（政策新闻+内部流程）\n' +
  '\n' +
  '## 易混\n' +
  '- 「我是哪个部门 / 以后回答短一点」→ profile\n' +
  '- 「预算审核员属于哪个部门」→ kb，不要因为出现「部门」就判 profile\n' +
  '- 记忆里的用户部门不能改变本题意图\n' +
  '\n' +
  '## standalone_query\n' +
  '- 消解「这个 / 谁负责 / 怎么办」，补全省略主题，一句中文，尽量不超过 40 字\n' +
  '- 不要编造上文没有的专有名词、条款号\n' +
  '- 不要复述助手已给出的制度条文\n' +
  '- 闲聊/偏好：用原问题即可\n' +
  '- 输出不要解释'

/**
 * 对话路由：识别意图 + 给出建议检索词。
 * 闲聊/个人偏好不检索；内部制度走知识库；公开时效走联网；两者都可能时先库后网。
 * 检索后的切题评估与不足时改写，见 gradeHits / rewriteAfterRetrieve。
 */
@Injectable()
export class ChatQueryRewriteService {
  private readonly logger = new Logger(ChatQueryRewriteService.name)
  // 意图识别
  private readonly router?: {
    invoke: (messages: unknown[]) => Promise<z.infer<typeof routeSchema>>
  }
  // 检索评估
  private readonly grader?: {
    invoke: (messages: unknown[]) => Promise<z.infer<typeof gradeSchema>>
  }
  // 不足时改写检索词
  private readonly retryWriter?: {
    invoke: (messages: unknown[]) => Promise<z.infer<typeof retryRewriteSchema>>
  }

  constructor(config: ConfigService) {
    const apiKey =
      config.get<string>('OPENAI_API_KEY') ||
      config.get<string>('LLM_API_KEY') ||
      config.get<string>('DASHSCOPE_API_KEY') ||
      ''
    if (!apiKey) return

    const baseURL =
      config.get<string>('OPENAI_BASE_URL') ||
      config.get<string>('LLM_BASE_URL') ||
      'https://dashscope.aliyuncs.com/compatible-mode/v1'
    const modelName = config.get<string>('MODEL_NAME') || config.get<string>('LLM_MODEL') || 'qwen-plus'

    const llm = new ChatOpenAI({
      apiKey,
      model: modelName,
      temperature: 0,
      timeout: Number(config.get('AI_QUERY_REWRITE_TIMEOUT_MS', 15000)),
      maxRetries: 0,
      streaming: false, // 流式走 ChatRoutePlan，这里 false 单次走完
      useResponsesApi: false,
      configuration: { baseURL },
      // 构造内部模型时传入 tags: [NOSTREAM_TAG]。意图识别、切题评估、检索词改写三个模型都基于同一个 llm，所以全部生效。
      tags: [NOSTREAM_TAG],
    })

    // 结构化输出- 意图识别
    this.router = llm.withStructuredOutput(routeSchema) as ChatQueryRewriteService['router']
    // 结构化输出- 检索评估
    this.grader = llm.withStructuredOutput(gradeSchema) as ChatQueryRewriteService['grader']
    // 结构化输出- 不足时改写检索词
    this.retryWriter = llm.withStructuredOutput(retryRewriteSchema) as ChatQueryRewriteService['retryWriter']
  }

  /** 失败时按 kb 处理，宁可多检索也不漏内部制度。 */
  async classify(question: string, history: BaseMessage[]): Promise<ChatRoutePlan> {
    // TIPS: 可观测性: 意图识别
    return withObservation('intent-classify', async (update) => {
      const fallback = this.toPlan('kb', question)
      if (!this.router) {
        update({ input: question, output: fallback })
        return fallback
      }
      const context = compactRewriteContext(history)

      try {
        // 意图识别只需要传递当前问题和对话历史，不需要传递上下文
        const result = await this.router.invoke([
          new SystemMessage(ROUTE_PROMPT),
          new HumanMessage(context ? `对话：\n${context}\n\n当前问题：${question}` : `当前问题：${question}`),
        ])
        // 首次查询改写,消解指代
        const query = result.standalone_query.trim() || question
        // 意图识别结果转换为tools: ChatRoutePlan
        const plan = this.toPlan(result.intent, query)

        this.logger.log(
          `意图：${plan.intent} query=${plan.query.slice(0, 80)} graph=${plan.graphQueries.join('/') || '-'}`,
        )
        update({ input: question, output: plan })
        return plan
      } catch (error) {
        this.logger.warn(`意图识别失败，按知识库处理：${error instanceof Error ? error.message : error}`)
        update({ input: question, output: fallback, metadata: { error: true } })
        return fallback
      }
    })
  }

  /** 给非流式 /ai/chat 用：只关心要不要查知识库 */
  async rewrite(question: string, history: BaseMessage[]): Promise<RetrieveQueryPlan> {
    const plan = await this.classify(question, history)
    return { query: plan.query, needRetrieve: plan.allowRetrieve }
  }

  /** 有命中再判切题；空结果不调模型。评估失败时有召回则放行，避免误杀。 */
  async gradeHits(question: string, hits: ChunkHit[]): Promise<HitGrade> {
    // TIPS: 可观测性: 检索评估
    return withObservation('grade-hits', async (update) => {
      // 没有检索结果
      if (!hits.length) {
        const empty: HitGrade = { ok: false, reason: 'empty', text: '未检索到资料' }
        update({ input: { question, n: 0 }, output: empty })
        return empty
      }

      // 没有评估模型
      if (!this.grader) {
        const pass = { ok: true, reason: 'relevant', text: '有召回（未配置评估模型）' } as HitGrade
        update({ input: { question, n: hits.length }, output: pass })
        return pass
      }

      try {
        const result = await this.grader.invoke([
          new SystemMessage(GRADE_PROMPT),
          new HumanMessage(`用户问题：${question}\n\n命中资料：\n${summarizeHits(hits)}`),
        ])
        const ok = result.relevant
        const text = result.reason.trim() || (ok ? '资料切题' : '资料不切题')
        this.logger.log(`检索评估：${ok ? '切题' : '不切题'} ${text.slice(0, 80)}`)
        const grade: HitGrade = { ok, reason: ok ? 'relevant' : 'irrelevant', text }

        update({ input: { question, n: hits.length }, output: grade })
        return grade
      } catch (error) {
        this.logger.warn(`检索评估失败，按有召回放行：${error instanceof Error ? error.message : error}`)
        const fallback: HitGrade = { ok: true, reason: 'relevant', text: '评估失败，按有召回处理' }
        update({ input: { question, n: hits.length }, output: fallback })
        return fallback
      }
    })
  }

  /**
   *
   * 首轮空或不切题后改写检索词。
   * 失败或与上次相同则回退用户原问题；原问题也相同则返回空字符串表示无法再查。
   */
  async rewriteAfterRetrieve(
    question: string, // 用户问题
    previousQuery: string, // 上次检索词
    grade: HitGrade, // 切题评估
    hits: ChunkHit[], // 命中资料
  ): Promise<string> {
    // TIPS: 可观测性: 检索改写
    return withObservation('rewrite-query', async (update) => {
      const fallback = distinctQuery(question, previousQuery)
      if (!this.retryWriter) {
        update({ input: previousQuery, output: fallback })
        return fallback
      }

      try {
        const hitBlock = hits.length ? `\n上次命中（不切题）：\n${summarizeHits(hits, 3)}` : '\n上次无命中。'
        // TIPS: 基于用户问题和上次检索词，切题评估进行检索词改写
        const result = await this.retryWriter.invoke([
          new SystemMessage(RETRY_REWRITE_PROMPT),
          new HumanMessage(`用户问题：${question}\n上次检索词：${previousQuery}\n不足原因：${grade.text}${hitBlock}`),
        ])

        // NOTE:
        const query = distinctQuery(result.query.trim(), previousQuery)
        if (query) {
          this.logger.log(`检索改写：${previousQuery.slice(0, 40)} → ${query.slice(0, 40)}`)
          update({ input: previousQuery, output: query })
          return query
        }
        update({ input: previousQuery, output: fallback })
        return fallback
      } catch (error) {
        this.logger.warn(`检索改写失败，回退原问题：${error instanceof Error ? error.message : error}`)
        update({ input: previousQuery, output: fallback })
        return fallback
      }
    })
  }

  /** 意图 → 工具开关。识别失败时 classify 会落到 kb，避免内部问题漏检。 */
  private toPlan(intent: ChatIntent, query: string, graphQueries?: string[]): ChatRoutePlan {
    const kb = intent === 'kb' || intent === 'kb_then_web'
    return {
      intent,
      label: INTENT_LABEL[intent],
      query,
      graphQueries: kb ? (graphQueries ?? []).map((q) => q.trim()).filter(Boolean) : [],
      allowRetrieve: kb,
      allowGraph: kb,
      allowWeb: intent === 'web' || intent === 'kb_then_web',
    }
  }
}

function summarizeHits(hits: ChunkHit[], limit = 5): string {
  return hits
    .slice(0, limit)
    .map((hit, i) => {
      const heading = hit.heading ? ` / ${hit.heading}` : ''
      //const snippet = hit.content.replace(/\s+/g, ' ').trim().slice(0, 180)
      const score = Number.isFinite(hit.score) ? hit.score.toFixed(2) : '-'
      return `${i + 1}. ${hit.documentTitle}${heading}（分=${score}）\n${hit.content.trim()}`
    })
    .join('\n')
}

function distinctQuery(next: string, previous: string): string {
  const query = next.replace(/\s+/g, ' ').trim()
  if (!query) return ''
  if (query === previous.replace(/\s+/g, ' ').trim()) return ''
  return query
}
