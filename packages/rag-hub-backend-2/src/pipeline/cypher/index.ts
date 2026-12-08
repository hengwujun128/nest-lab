import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 依赖 nest-cli.json 的 assets 配置把 .cypher 复制到 dist，否则运行时找不到文件 */
function load(name: string): string {
  return readFileSync(join(__dirname, `${name}.cypher`), 'utf8')
}

export const CYPHER = {
  chatEntities: load('chat-entities'),
  chatRelations: load('chat-relations'),
  chatDocuments: load('chat-documents'),
} as const
