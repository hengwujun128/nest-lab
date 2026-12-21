# MinerU 接入与 RAG 文档入库

基于 V20 工作区源码及本地配置整理。图中展示成功路径。上传接口返回草稿，发布后才异步构建索引。本文未调用云端服务或验证实际入库。

![上传、解析、草稿存储和发布后的三路索引](./mineru-ingestion-flow.png)

## 工作区改动

- [上传控制器](../src/document/document.controller.ts)将单文件限制从 50 MB 提至 200 MB。[文档模块](../src/document/document.module.ts)注册并导出 MineruParser。
- [格式路由](../src/document/parser/file-parser.service.ts)将 PDF、DOCX、PPTX、XLSX 从原本的本地解析切换到 MinerU，新增 DOC、PPT、XLS 和 PNG、JPG、JPEG、JP2、WEBP、GIF、BMP 入口。扩展名通过校验后仍需远端解析成功。TXT、MD 继续本地读取。远端失败时没有自动回退。
- [MinerU 适配器](../src/document/parser/mineru.parser.ts)负责调用、轮询、解压和图片转存。JSZip 改为 pnpm catalog 管理，锁文件解析为 3.10.2。工作区还新增 curl.md 和三份 PDF 样本。
- 聊天、流式聊天和查询改写移除了检索片段的 800、800、180 字符截断。这会增加长片段的提示词开销，不改变入库时的分片大小。

## 接入步骤

1. 在仓库根目录执行 `pnpm install --frozen-lockfile`。在后端进程环境或本地 .env 中注入 `MINERU_API_TOKEN`，重启后端。令牌只放在服务端。当前检查的后端 .env 和 .env.example 均未列出该变量。
2. 确认文件允许发送到外部服务。默认 `MINERU_API_BASE=https://mineru.net`，服务会把原文件 PUT 到接口返回的地址。替换地址时，目标服务需兼容下面的 v4 接口及 ZIP 结构。
3. 配置 RustFS 的端点、凭据、桶和可访问的公开地址。关闭 RustFS 时跳过原件保存，但 ZIP 中若有匹配正文引用的图片，解析会失败。确认 MongoDB、PostgreSQL 可写。发布前再检查 RabbitMQ、嵌入服务、Elasticsearch 与 Neo4j。
4. 使用有权限的账号向 `POST /documents/upload/parse` 提交 multipart 表单，文件字段名为 `file`。先用 TXT 验证本地路径，再用可外发的非敏感 PDF 验证云端路径。

### 一次云端解析的请求顺序

| 阶段 | 实现 |
| --- | --- |
| 申请地址 | `POST /api/v4/file-urls/batch`，Bearer 令牌鉴权。每次传一个文件名和随机 data_id，取 batch_id、file_urls[0] |
| 上传 | PUT 原始字节到签名地址，不手动设置 Content-Type。上传后自动解析 |
| 等待 | `GET /api/v4/extract-results/batch/{batch_id}`。默认每 3 秒轮询，轮询期限 600 秒。failed 直接报错，done 读取 full_zip_url |
| 解压 | 下载 ZIP，JSZip 查找 full.md。将正文引用的图片上传至 RustFS 的 document-images 前缀，替换相对路径，清理 Markdown |

默认模型为 vlm，语言为 ch，表格和公式开关开启。代码按图片扩展名设置 is_ocr，扫描 PDF 传 false，实际识别效果需单独验收。上传和下载各有 120 秒超时，600 秒只覆盖轮询阶段。客户端和网关需要容纳整个同步请求。

## 数据落点与验收

1. [创建草稿](../src/document/document.service.ts)在解析完成后按配置保存原件至 RustFS 的 documents 前缀，先写 MongoDB 正文，再写 PostgreSQL 元数据，用 contentId 关联。后者失败会尝试删除刚写的正文。接口返回 documentId、fileUrl、最多 200 字符预览和草稿状态。当前创建参数没有持久化 fileUrl，后续若要下载原件需补充关联。
2. 调用 `PUT /documents/:id/publish`。当前 DOCUMENT_REQUIRE_APPROVAL=true，先进入待审。由审核人调用 `POST /documents/reviews/tasks/:taskId/approve` 后发布。免审配置下直接发布。
3. [生产者](../src/mq/document-pipeline.publisher.ts)并行投递三路消息。[消费者](../src/mq/document-pipeline.consumer.ts)调用[编排服务](../src/pipeline/pipeline.orchestrator.ts)，按 ID 回读元数据和正文。用同一文档 ID 分别核验以下结果。

| 任务 | 处理与验收 |
| --- | --- |
| 向量 | 删除旧块，按 Markdown 标题、段落等递归切分，继承标题。当前目标 512 tokens，重叠 64，使用 o200k_base 估算。当前本地模型 text-embedding-v4，每批最多 10 条。检查 Elasticsearch 的 kh_chunk 中分片文本和 1024 维向量 |
| 全文 | 检查 Elasticsearch 的 kh_document 中标题、正文和元数据，使用正文特有词验证命中 |
| 图谱 | [图谱服务](../src/pipeline/graph-build.service.ts)独立分片，逐块抽取实体与关系。检查 Neo4j 的文档节点和抽取结果 |

发布状态不会因消息投递失败而回滚。向量重建先删旧块，若嵌入失败可能暂时查不到该文档。验收时应分别检查三路消费日志和实际存储结果。
