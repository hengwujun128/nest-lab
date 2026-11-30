# 故障排查

本仓库开发与运行中的常见问题与处理方式。

---

## Elasticsearch：`media_type_header_exception`

### 现象

应用启动或写入向量索引时报错：

```text
ES 索引创建失败：media_type_header_exception
  Caused by:
    status_exception: Accept version must be either version 8 or 7, but found 9.
    Accept=application/vnd.elasticsearch+json; compatible-with=9
  Root causes:
    media_type_header_exception: Invalid media-type value on headers [Accept, Content-Type]
```

### 原因

**`@elastic/elasticsearch` 客户端主版本与 ES 服务端主版本不一致。**

| 组件 | 本项目版本 |
|------|------------|
| ES 服务端（Docker） | **8.17.0**（见 `packages/rag-hub-backend-2/docker-compose.yml`） |
| `@elastic/elasticsearch` 客户端 | 须为 **8.x**（catalog 登记在 `pnpm-workspace.yaml`） |

v9 客户端会在请求头携带 `compatible-with=9`，而 ES 8 只接受 7 或 8，因此连接/建索引失败。

### 处理

1. 确认 `pnpm-workspace.yaml` catalog 中为：

   ```yaml
   '@elastic/elasticsearch': ^8.17.0
   ```

2. 根目录执行 `pnpm install`，重启应用。

3. 启动日志应出现：

   ```text
   VectorIndex ES 已连接：http://localhost:9200, status=...
   ES 索引创建成功：index=kh_chunk, dims=1024
   ```

### 原则

- **客户端主版本 = 服务端主版本**（8 对 8，9 对 9）。
- 升级 ES Docker 镜像时，同步升级 catalog 中的 `@elastic/elasticsearch`。
- IK 分词插件版本须与 ES 镜像主版本一致（见 `packages/rag-hub-backend-2/elasticsearch/Dockerfile`）。

### 相关文件

- `packages/rag-hub-backend-2/src/pipeline/vector-index.service.ts` — ES 客户端初始化与索引创建
- `packages/rag-hub-backend-2/docker-compose.yml` — ES / Kibana 服务定义
- `pnpm-workspace.yaml` — 客户端版本 catalog

---

## Agent 流式对话：同一次工具调用出现两张卡片

### 现象

流式对话（`/ai/chat/stream`）的过程条里，一次 `retrieve_knowledge` 出现两张「知识库」卡片：第一张无检索词、显示「未检索到相关资料」，第二张带检索词；`rewrite_query` 同样出现两张「已改写检索词」卡片。后端日志显示实际只检索 / 改写了一次。

### 原因

**不是大模型输出变化，是 `@ai-sdk/langchain` 与 `ai` 新版本按 step 维护工具生命周期，而 `streamMode: ['messages', 'tools']` 会让同一次调用分别在两个 step 被发出。**

| 组件 | 本项目版本 |
|------|------------|
| `@ai-sdk/langchain`（后端） | 3.0.138 |
| `ai`（后端 / 前端） | 7.0.138 / 7.0.93 |

链路：

1. `tools` 模式：`on_tool_start` / `on_tool_end` 归属模型节点所在 step，适配层发出 `tool-input-start → tool-input-available → tool-output-available`，并把该 `toolCallId` 标记为已完成。
2. `messages` 模式：工具产出的 `ToolMessage` 带的 `langgraph_step` 是**下一步**（tools 节点）。适配层先发 `finish-step / start-step`，重置本步的去重集合。
3. 适配层判断 ToolMessage（`dist/index.js` 的 `isToolMessageType` 分支）：本步未发过、也不是「未完成的延迟输出」，于是**再发一次 `tool-input-start`**。
4. 前端 `ai` 处理 `tool-input-start` 时用 `getCurrentStepParts()` 只在当前 step 找同 id 的 part，找不到就新建 → 第二张卡。

适配层 CHANGELOG 中相关变更：

- `3.0.57`：Preserve LangGraph subgraph namespaces and step lifecycles…（引入按 step 的状态）
- `3.0.67`：Preserve tool input lifecycles when LangGraph steps reuse a provider tool call ID.

旧版本用全局 `emittedToolCalls` 去重，所以网上不少示例用 `['messages', 'tools']` 没问题。

复现时 UI 事件序列（同一 `toolCallId` 两次 `tool-input-start`）：

```text
start-step
tool-input-start      call_b850…  retrieve_knowledge      ← tools 模式
tool-input-available  call_b850…  {"query":"加班餐补报销流程"}
tool-output-available call_b850…  {lc:1, type:"constructor", …ToolMessage}
finish-step
start-step
tool-input-start      call_b850…  retrieve_knowledge      ← messages 模式的 ToolMessage
tool-output-available call_b850…  "{\"query\":…,\"items\":[]}"
```

### 处理

`packages/rag-hub-backend-2/src/ai/ai-stream.service.ts` 中 `agent.stream` 只保留 `messages`：

```ts
{ streamMode: ['messages'] }
```

`tool_call` 分片会产出 `tool-input-start / delta`（前端显示「正在检索」），`ToolMessage` 产出 `tool-output-available`，同一张卡片完成状态切换。

代价：失去 `tools` 模式的 `on_tool_event` 中间进度（适配层转成 `preliminary` 输出）。本项目工具一次性返回，过程状态走 `writer.write` 的 `data-status` / `data-eval`，不受影响。

### 备选方案（不推荐）

- 降级 `@ai-sdk/langchain` 到 3.0.57 之前，需同时降前后端 `ai`。
- 前端按 `toolCallId` 合并卡片：治标，后端仍多发一份事件。

### 原则

- 升级 `@ai-sdk/langchain` / `ai` 后，回归检查一次「检索 → 改写 → 再检索」的过程条有无重复卡片。
- 不要同时开两个会产出同一工具事件的 stream mode，除非确认适配层会去重。

### 相关文件

- `packages/rag-hub-backend-2/src/ai/ai-stream.service.ts` — `agent.stream` 的 `streamMode`
- `knowledge-hub-frontend/src/components/ChatMessageParts.tsx` — 过程条卡片渲染（`RetrieveToolCard` / `RewriteToolCard`）
