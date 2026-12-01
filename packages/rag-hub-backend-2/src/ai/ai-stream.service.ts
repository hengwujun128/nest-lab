import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createUIMessageStream, pipeUIMessageStreamToResponse, type UIMessage, type UIMessageStreamWriter } from 'ai'
import { toUIMessageStream } from '@ai-sdk/langchain'
import { ChatOpenAI } from '@langchain/openai'
import { HumanMessage, type BaseMessage } from '@langchain/core/messages'
import type { StructuredToolInterface } from '@langchain/core/tools'
import { createAgent, modelCallLimitMiddleware, summarizationMiddleware, tool } from 'langchain'
import { z } from 'zod'
import type { Response } from 'express'
import { HybridRetrievalService } from './hybrid-retrieval.service'
import { ChatSessionService } from './chat-session.service'
import { ChatShortMemoryService } from './chat-short-memory.service'
import { ChatLongMemoryService } from './chat-long-memory.service'
import { ChatQueryRewriteService, type ChatRoutePlan } from './chat-query-rewrite.service'
import { retrieveAndGrade, type RetrieveEval } from './agentic-retrieve'
import { WebSearchService } from './web-search.service'
import { dbRowsToMessages } from './chat-memory.util'
import type { AuthUser } from '../auth/auth-user.interface'
import type { ChatSource } from './chat.types'
import type { ChatStreamDto } from './dto/chat-stream.dto'
import type { ChunkHit } from '../pipeline/types/pipeline.types'

/* ---------------------------------- 图谱相关 ---------------------------------- */
import { formatGraphContext, GraphBuildService, type GraphChatHit } from '../pipeline/graph-build.service'
import { accessFromUser } from '../document/document-access'

/** 引用摘录截断长度（字符） */
const EXCERPT_LEN = 200

type KhUIMessage = UIMessage<
  unknown,
  {
    /** 过程条状态文案，如正在识别意图 */
    status: { stage: string; text: string }
    think: { text: string }
    sources: ChatSource[]
    retrieve: {
      query: string
      items: Array<{
        index: number
        documentId: string
        documentTitle: string
        heading: string | null
      }>
    }
    /** 意图识别卡 */
    intent: {
      intent: ChatRoutePlan['intent']
      label: string
      query: string
      graphQueries: string[] // 图谱用的短实体名，如 发票 / 报销 / 差旅；整句不能拿去对图
      allowRetrieve: boolean // kb / kb_then_web 才挂 retrieve_knowledge
      allowGraph: boolean // 与 allowRetrieve 相同：要查知识库的轮次才查图谱
      allowWeb: boolean // web / kb_then_web 才挂 web_search
    }
    /** 检索切题评估卡 */
    eval: RetrieveEval
    /** 图谱实体与关系 */
    graph: GraphChatHit[]
    session: { sessionId: string }
  }
>

@Injectable()
export class AiStreamService {
  private readonly logger = new Logger(AiStreamService.name)
  private readonly llm?: ChatOpenAI
  private readonly compactLlm?: ChatOpenAI

  constructor(
    config: ConfigService,
    private readonly retrieval: HybridRetrievalService,
    private readonly sessions: ChatSessionService,
    private readonly webSearch: WebSearchService,
    private readonly shortMemory: ChatShortMemoryService,
    private readonly longMemory: ChatLongMemoryService,
    private readonly queryRewrite: ChatQueryRewriteService,
    private readonly graph: GraphBuildService,
  ) {
    const apiKey =
      config.get<string>('OPENAI_API_KEY') ||
      config.get<string>('LLM_API_KEY') ||
      config.get<string>('DASHSCOPE_API_KEY') ||
      ''
    const baseURL =
      config.get<string>('OPENAI_BASE_URL') ||
      config.get<string>('LLM_BASE_URL') ||
      'https://dashscope.aliyuncs.com/compatible-mode/v1'
    const modelName = config.get<string>('MODEL_NAME') || config.get<string>('LLM_MODEL') || 'qwen-plus'
    const enableThinking = config.get<string>('LLM_ENABLE_THINKING') !== 'false'

    if (!apiKey) return

    this.llm = new ChatOpenAI({
      apiKey,
      model: modelName,
      // 思考模式低温易陷入「等等…最终回应…」死循环，思考溢出到 content；Qwen 官方建议 0.6 / 0.95
      temperature: enableThinking ? 0.6 : 0.2,
      topP: enableThinking ? 0.95 : undefined,
      timeout: Number(config.get('AI_CHAT_TIMEOUT_MS', 60000)),
      maxRetries: 0,
      useResponsesApi: false,
      streamUsage: false,
      configuration: { baseURL },
      // TIPS: 并行调用工具，提高响应速度
      modelKwargs: {
        ...(enableThinking ? { enable_thinking: true } : {}),
        parallel_tool_calls: true, // 并行调用工具
      },
    })
    // 摘要/分类不要开思考，结构化输出更容易稳
    this.compactLlm = new ChatOpenAI({
      apiKey,
      model: modelName,
      temperature: 0,
      timeout: Number(config.get('AI_CHAT_TIMEOUT_MS', 60000)),
      maxRetries: 0,
      useResponsesApi: false,
      configuration: { baseURL },
    })
  }

  /**
   * 按本轮意图挂工具。知识库与图谱都是 Agent tool，首次应并行调用；改写/再检索由循环调度。
   * @param user 用户
   * @param topK 知识库检索条数
   * @param persistSources 持久化源,主要用于具体命中后的溯源  
   * @param writer 写入器,用于写入UIMessage
   * @param plan 意图路由,用于确定本轮意图
   * @param question 用户问题,用于确定本轮意图
   * @returns Agent
   */
  private createTurnAgent(
    user: AuthUser,
    topK: number,
    persistSources: ChatSource[],
    writer: UIMessageStreamWriter<KhUIMessage>,
    plan: ChatRoutePlan,
    question: string,
  ) {
    if (!this.llm || !this.compactLlm) return undefined
    const retrieval = this.retrieval // 检索服务
    const queryRewrite = this.queryRewrite // 检索改写服务
    const search = this.webSearch // 联网搜索服务
    const logger = this.logger // 日志服务
    const graph = this.graph
    const tools: StructuredToolInterface[] = [] // 工具列表
    let retrieveCount = 0 // 检索次数
    let lastRetrieve: Awaited<ReturnType<typeof retrieveAndGrade>> | undefined // 上次检索结果
    // 如果允许检索，则添加检索工具
    if (plan.allowRetrieve) {
      tools.push(
        // 混合检索工具:
        tool(
          async (input: { query: string; topK?: number }) => {
            if (retrieveCount >= 2) {
              return {
                query: input.query,
                items: [],
                insufficient: true,
                error: '本轮知识库最多检索两次，请根据已有评估作答或联网',
              }
            }
            retrieveCount += 1
            const result = await retrieveAndGrade({
              question,
              query: input.query,
              topK: input.topK ?? topK,
              user,
              retrieval, // 透传检索服务
              rewrite: queryRewrite, // 透传检索改写服务
              retried: retrieveCount > 1, // 基于检索次数判断是否重试
              previousQuery: lastRetrieve?.usedQuery, // 透传上次检索词
            })
            lastRetrieve = result // 更新上次检索结果
            writer.write({ type: 'data-eval', data: result.eval })
            if (result.eval.reason === 'error') {
              logger.warn(`RAG 检索失败：${result.eval.text}`)
              return {
                query: result.usedQuery,
                items: [],
                error: result.eval.text,
                insufficient: true,
                eval: result.eval,
              }
            }
            if (!result.eval.ok) {
              return packRetrieveResult([], result.usedQuery, persistSources, writer, {
                insufficient: true,
                eval: result.eval,
              })
            }
            return packRetrieveResult(result.hits, result.usedQuery, persistSources, writer, { eval: result.eval })
          },
          {
            name: 'retrieve_knowledge',
            description:
              // '检索企业知识库一次（仅当前用户可见文档）并评估是否切题。不会自动再查。eval.ok 为 false 时先 rewrite_query，再用新词再调本工具。本轮最多两次。',
              '检索企业知识库一次（仅当前用户可见文档）并评估是否切题。不会自动再查。首次必须与 retrieve_graph 在同一次并行调用。eval.ok 为 false 时先 rewrite_query，再用新词再调本工具。本轮最多两次。',
            schema: z.object({
              query: z.string().min(1).describe('适合检索的关键词或短句'),
              topK: z.number().int().min(1).max(10).optional().describe('条数，默认与请求一致'),
            }),
          },
        ),
      )
      // 改写检索词工具:
      tools.push(
        tool(
          async (input: { focus?: string }) => {
            // 如果上次检索结果为空，则返回错误
            if (!lastRetrieve) {
              return { error: '请先调用 retrieve_knowledge' }
            }
            // 如果上次检索结果为切题，则返回错误
            if (lastRetrieve.eval.ok) {
              return {
                error: '当前资料已切题，无需改写',
                query: lastRetrieve.usedQuery,
              }
            }
            writer.write({
              type: 'data-status',
              data: { stage: 'rewrite', text: '正在改写检索词…' },
            })
            // 改写检索词(混合检索切题评估后的 改写检索词)
            const retryQuery = await queryRewrite.rewriteAfterRetrieve(
              question,
              lastRetrieve.usedQuery, // 上次检索词
              lastRetrieve.grade, // 上次检索切题评估
              lastRetrieve.rawHits, // 上次检索结果
            )
            if (!retryQuery) {
              return {
                error: '无法改写出与上次不同的检索词',
                previousQuery: lastRetrieve.usedQuery,
                reason: lastRetrieve.eval.text,
              }
            }
            return {
              query: retryQuery,
              previousQuery: lastRetrieve.usedQuery,
              reason: lastRetrieve.eval.text,
              focus: input.focus,
            }
          },
          {
            name: 'rewrite_query',
            description:
              '根据上次检索评估改写检索词。仅在 retrieve_knowledge 返回 insufficient 后调用，再把返回的 query 交给 retrieve_knowledge。',
            schema: z.object({
              focus: z.string().optional().describe('希望改写时强调的缺口，可空'),
            }),
          },
        ),
      )
    }

    // 如果允许图谱，则添加图谱工具
    if (plan.allowGraph) {
      tools.push(
        tool(
          async (input: { query: string }) => {
            const keywords = [...plan.graphQueries, ...(input.query.trim() ? [input.query.trim()] : [])]
            const hit = await graph.retrieveForChat(keywords, 8, accessFromUser(user))
            writer.write({ type: 'data-graph', data: hit })
            return {
              query: hit.query,
              entities: hit.entities,
              relations: hit.relations,
              documents: hit.documents,
              context: formatGraphContext(hit),
              insufficient: !hit.entities.length && !hit.relations.length,
            }
          },
          {
            name: 'retrieve_graph',
            description:
              '检索知识图谱实体与关系（仅当前用户可见文档抽取出的图）。入参必须是短实体名，多个用空格或 / 分隔，例如「发票 / 报销」，不要整句。首次检索知识库时必须与 retrieve_knowledge 在同一次并行调用。图谱只说明实体关系，不能当制度原文。仅当还要查其他实体名时再单独再调。',
            schema: z.object({
              query: z.string().min(1).describe('短实体名，多个用空格或 / 分隔，不要整句'),
            }),
          },
        ),
      )
    }
    // 如果允许联网，则添加联网工具
    if (plan.allowWeb) {
      tools.push(
        tool(async (input: { query: string; count?: number }) => search.search(input.query, input.count ?? 5), {
          name: 'web_search',
          description:
            '联网搜索公开信息（Bocha）。仅在知识库循环结束后仍 insufficient，或本轮只需公开时效信息时调用。不要用网页替代已切题的知识库资料。',
          schema: z.object({
            query: z.string().min(1).describe('搜索关键词'),
            count: z.number().int().min(1).max(10).optional().describe('条数，默认 5'),
          }),
        }),
      )
    }
    // 创建 Agent，挂载工具、系统提示词、中间件
    return createAgent({
      // 闲聊 / 个人偏好不需要推理，关掉思考，省时也避免思考泄漏到正文
      model: plan.intent === 'chitchat' || plan.intent === 'profile' ? this.compactLlm : this.llm,
      tools, // 挂载不同的 tools 列表
      systemPrompt: systemForPlan(plan),
      middleware: [
        // 摘要/分类不要开思考，结构化输出更容易稳
        summarizationMiddleware({
          model: this.compactLlm,
          trigger: { messages: 12 },
          keep: { messages: 6 },
          summaryPrompt:
            '用中文简洁总结对话：话题、已确认结论、待办。不要写入知识库条文。\n\n待摘要的对话：\n{messages}\n\n摘要：',
        }),
        // TODO: 限制模型调用次数，防止模型无限循环, 限制模型调用工具的次数?
        modelCallLimitMiddleware({ runLimit: 8, exitBehavior: 'end' }),
      ],
    })
  }

  async streamChat(dto: ChatStreamDto, user: AuthUser, res: Response) {
    const question = lastUserText(dto.messages)
    const topK = dto.topK ?? 5
    let persistSessionId = dto.sessionId
    const persistSources: ChatSource[] = []
    let persistHistory: BaseMessage[] = []

    // SDK 只提供 UI Message 协议；会话、RAG、data-* 和 Agent 流要在 execute 里自己编排
    const stream = createUIMessageStream<KhUIMessage>({
      execute: async ({ writer }) => {
        // 开始流式响应
        writer.write({ type: 'start' })

        // 如果用户问题为空，则提示请输入问题，并结束流式响应
        if (!question) {
          writer.write({ type: 'text-start', id: 'empty' })
          writer.write({
            type: 'text-delta',
            id: 'empty',
            delta: '请输入问题。',
          })
          writer.write({ type: 'text-end', id: 'empty' })
          writer.write({ type: 'finish' })
          return
        }

        // 创建|更新 session 会话 (创建 session 或更新 session 标题)
        const session = dto.sessionId
          ? await this.sessions.touchTitle(user.userId, dto.sessionId, question)
          : await this.sessions.create(user.userId, {
              title: titleFromQuestion(question),
            })

        // 获取 session会话 ID
        persistSessionId = session.id
        writer.write({
          type: 'data-session',
          data: { sessionId: session.id },
        })

        // 根据 session会话 ID 加载短期记忆，用于问题重写和知识库检索
        // 短期记忆: 只保留 human/ai message，即 human/ai message
        const history = await this.loadWorkingHistory(user.userId, session.id)
        persistHistory = history

        writer.write({
          type: 'data-status',
          data: { stage: 'intent', text: '正在识别意图…' },
        })
        // 路由在 Agent 之前完成：工具列表按 plan 挂载，前端立刻能画意图卡
        const plan = await this.queryRewrite.classify(question, history)
        writer.write({
          type: 'data-intent',
          data: {
            intent: plan.intent,
            label: plan.label,
            query: plan.query,
            graphQueries: plan.graphQueries,
            allowGraph: plan.allowGraph,
            allowRetrieve: plan.allowRetrieve,
            allowWeb: plan.allowWeb,
          },
        })

        // 加载长期记忆,用于后续的 Agent 循环
        const memHitsP = this.longMemory.search(user.userId, session.id, question)
        const memHits = await memHitsP

        // 处理长期记忆为 systemMessage(不同于短期记忆)，用于 Agent 循环的系统提示词
        const memoryMsg = this.longMemory.buildSystemMessage(memHits)

        // TODO: 这里不需要了
        // const humanParts = [
        //   plan.allowRetrieve ? `建议检索词（可按问题改写后再检索）：${plan.query}` : '',
        //   `用户问题：${question}`,
        // ].filter(Boolean)
        // const human = humanParts.join('\n\n')

        // 创建 Agent，挂载不同的工具(根据意图识别的结果来挂载)、系统提示词、中间件
        // const agent = this.createTurnAgent(user, topK, persistSources, writer, plan, human)
        const agent = this.createTurnAgent(user, topK, persistSources, writer, plan, question)
        if (!agent) {
          writer.write({
            type: 'error',
            errorText: '未配置 LLM Key，无法生成回答',
          })
          writer.write({ type: 'finish' })
          return
        }

        // 流式调用 Agent，循环作答
        const langchainStream = await agent.stream(
          {
            // 长期记忆+短期记忆+用户问题
            messages: [...(memoryMsg ? [memoryMsg] : []), ...history, new HumanMessage(question)],
          },
          // 只用 messages：tool_call 分片和 ToolMessage 已足够生成 tool-* 事件。
          // 再加 'tools' 时同一 toolCallId 会在下一步被 ToolMessage 再发一次 tool-input-start，前端出现重复卡片
          { streamMode: ['messages'] },
        )

        writer.merge(
          // 将 LangChain 流转换为 UIMessage 流，并合并到 writer 中
          toUIMessageStream(mapReasoningStream(langchainStream) as never, {
            // 外层 execute 已写 start，流结束由 createUIMessageStream 收口，避免重复
            sendStart: false,
            sendFinish: false,
            onError: (error) => {
              this.logger.warn(`LangChain 流失败：${error.message}`)
            },
          }) as never,
        )
      },
      onFinish: async ({ responseMessage }) => {
        const parts = responseMessage?.parts ?? []
        const answer = stripLeakedThink(
          parts
            .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
            .map((p) => p.text)
            .join(''),
        )
        const used = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])))
        const sources = used.size ? persistSources.filter((s) => used.has(s.index)) : []
        if (!question || !persistSessionId) return
        const finalAnswer = answer || '未能生成回答。'
        try {
          await this.sessions.appendTurn(user.userId, persistSessionId, question, finalAnswer, sources)
          await this.shortMemory.appendTurn(user.userId, persistSessionId, persistHistory, question, finalAnswer)
        } catch (error) {
          this.logger.warn(`流式对话落库失败：${error instanceof Error ? error.message : error}`)
        }
        this.longMemory.rememberTurn(user.userId, persistSessionId, question, finalAnswer)
      },
      onError: (error) => (error instanceof Error ? error.message : String(error)),
    })

    await pipeUIMessageStreamToResponse({ response: res, stream })
  }

  private async loadWorkingHistory(userId: string, sessionId: string) {
    const cached = await this.shortMemory.tryLoad(userId, sessionId)
    if (cached) return cached
    const rows = await this.sessions.listRecentMessages(userId, sessionId, this.shortMemory.windowSize)
    const history = dbRowsToMessages(rows)
    if (history.length) {
      await this.shortMemory.save(userId, sessionId, history)
      this.logger.log(`短期记忆从库回填：sessionId=${sessionId}, n=${history.length}`)
    }
    return history
  }
}

/**
 *   思考要靠 mapReasoningStream：百炼把思考放在 reasoning_content，它先改成适配器认的格式。
 * 百炼兼容口把思考放在 reasoning_content；适配包只认
 * additional_kwargs.reasoning.summary，这里转一下。
 */
async function* mapReasoningStream(stream: AsyncIterable<unknown>): AsyncIterable<unknown> {
  for await (const event of stream) {
    attachDashScopeReasoning(event)
    yield event
  }
}

/** 递归找 additional_kwargs.reasoning_content 并改写成适配包要的 reasoning.summary；seen 防循环引用 */
function attachDashScopeReasoning(value: unknown, seen = new Set<object>()): void {
  if (value == null || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) attachDashScopeReasoning(item, seen)
    return
  }
  const obj = value as Record<string, unknown>
  const kwargs = obj.additional_kwargs as Record<string, unknown> | undefined
  if (typeof kwargs?.reasoning_content === 'string' && kwargs.reasoning_content) {
    kwargs.reasoning = {
      summary: [{ type: 'summary_text', text: kwargs.reasoning_content }],
    }
  }
  attachDashScopeReasoning(obj.chunk, seen)
  attachDashScopeReasoning(obj.data, seen)
  attachDashScopeReasoning(obj.kwargs, seen)
  attachDashScopeReasoning(obj.messages, seen)
}

function lastUserText(messages: ChatStreamDto['messages'] | undefined): string {
  if (!messages?.length) return ''
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg.role !== 'user') continue
    const text = (msg.parts ?? [])
      .filter((p) => p.type === 'text' && p.text)
      .map((p) => p.text)
      .join('')
    return text.trim()
  }
  return ''
}

/** 思考溢出到 content 时正文形如「…思考…</think>回答」，落库和写记忆只留 </think> 之后 */
function stripLeakedThink(text: string) {
  const end = text.lastIndexOf('</think>')
  return (end >= 0 ? text.slice(end + '</think>'.length) : text).trim()
}

function titleFromQuestion(question: string) {
  const text = question.replace(/\s+/g, ' ').trim()
  return text.length > 30 ? `${text.slice(0, 30)}…` : text
}

function excerpt(content: string) {
  const text = content.replace(/\s+/g, ' ').trim()
  if (text.length <= EXCERPT_LEN) return text
  return `${text.slice(0, EXCERPT_LEN)}...`
}

/** Agent 循环：检索 → 评估 → 不足则改写再检索 → 仍不足才联网 → 作答。 */
function systemForPlan(plan: ChatRoutePlan) {
  let prompt =
    '你是企业知识库助手，必须按 Agentic RAG 循环作答，不要跳步。' +
    '结合对话历史和记忆里的用户背景，但制度/流程以本轮检索资料为准。' +
    `本轮意图：${plan.label}。`
  if (plan.allowRetrieve && plan.allowGraph) {
    const graphHint = plan.graphQueries.length ? plan.graphQueries.join(' / ') : '从问题抽出的短实体名'
    prompt +=
      `知识库建议检索词「${plan.query}」，图谱建议检索词「${graphHint}」。` +
      '第一步必须在同一次回复里并行调用 retrieve_knowledge 和 retrieve_graph，两个都要调：' +
      '不要先查库再决定是否查图，不要只调其中一个，也不要等一个返回再调另一个。' +
      'retrieve_graph 的 query 必须是短实体名（空格或 / 分隔），不要整句。' +
      '循环：① 并行检索；② 若知识库 eval.ok 则用文档 context 作答并标 [n]，图谱只看实体关系、不能当制度原文；' +
      '③ 若 insufficient，先 rewrite_query，再用新词再次 retrieve_knowledge（知识库最多两次）；图谱词变了才再调 retrieve_graph；' +
      '④ 两次后仍不足再考虑联网。eval.ok 后不要再检索、不要改写。不要第三次 retrieve_knowledge。' +
      '图谱为空不要编造关系。不要用记忆替代文档。'
  } else if (plan.allowRetrieve) {
    prompt +=
      `建议检索词「${plan.query}」，可改写成更准的 query。` +
      '循环：① retrieve_knowledge；② 若 eval.ok 则用 context 作答并标 [n]；' +
      '③ 若 insufficient，先 rewrite_query，再用返回的新词再次 retrieve_knowledge（知识库最多两次）；' +
      '④ 两次后仍不足再考虑联网。eval.ok 后不要再检索、不要改写。不要第三次 retrieve_knowledge。' +
      '不要用记忆替代文档。'
  } else {
    prompt += '不要调用 retrieve_knowledge 或 rewrite_query。'
  }
  if (!plan.allowGraph) {
    prompt += '不要调用 retrieve_graph。'
  }
  if (plan.intent === 'chitchat') {
    prompt += '这是闲聊，直接回应，不要调用任何工具。'
  }
  if (plan.intent === 'profile') {
    prompt += '这是个人偏好或身份问题，根据记忆回答，不要检索知识库。'
  }
  if (plan.intent === 'kb') {
    prompt += '两次检索后仍 insufficient：明确说知识库没有相关内容，禁止编造制度，不要联网。'
  }
  if (plan.intent === 'web') {
    prompt += '用 web_search 查公开信息，用标题+链接说明，不要编造。'
  }
  if (plan.intent === 'kb_then_web') {
    prompt += '先走完知识库循环；两次后仍 insufficient 再 web_search。联网结果用标题+链接说明，不要把网页写成内部制度。'
  }
  if (!plan.allowWeb) {
    prompt += '不要调用 web_search。'
  }
  prompt += '资料不够就明确说不知道。'
  return prompt
}

/** 命中写入 citations，并推 data-sources；context 给模型，excerpt 给前端。 */
function packRetrieveResult(
  hits: ChunkHit[], // 检索结果
  query: string, // 检索词
  persistSources: ChatSource[], // 持久化源
  writer: UIMessageStreamWriter<KhUIMessage>, // 写入器
  extra: Record<string, unknown> = {}, // 额外数据
) {
  const offset = persistSources.length // 持久化源的偏移量
  const sources = hits.map((hit, i) => ({
    index: offset + i + 1, // 源的索引
    documentId: hit.documentId, // 文档ID
    documentTitle: hit.documentTitle, // 文档标题
    heading: hit.heading, // 文档头部
    excerpt: excerpt(hit.content), // 文档摘录
    score: hit.score, // 文档得分
  }))
  persistSources.push(...sources) // 持久化源
  writer.write({
    type: 'data-sources',
    data: persistSources,
  })
  for (const src of sources) {
    writer.write({
      type: 'source-document',
      sourceId: src.documentId,
      mediaType: 'text/markdown',
      title: `[${src.index}] ${src.documentTitle}`,
    })
  }
  return {
    query,
    items: sources.map((src) => ({
      index: src.index,
      documentId: src.documentId,
      documentTitle: src.documentTitle,
      heading: src.heading,
      excerpt: src.excerpt,
    })),
    context: hits
      .map((hit, i) => {
        const src = sources[i]
        const heading = hit.heading ? ` / ${hit.heading}` : ''
        const snippet = hit.content.length > 800 ? `${hit.content.slice(0, 800)}...` : hit.content
        return `[${src.index}] ${hit.documentTitle}${heading}\n${snippet}`
      })
      .join('\n\n'),
    ...extra,
  }
}
