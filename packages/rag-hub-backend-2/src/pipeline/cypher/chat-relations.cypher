// 对话 RAG：只取本轮命中实体之间的边，不要扩到图上其它节点
// 参数：$names
MATCH (a:KnowledgeEntity)-[r:RELATED_TO]->(b:KnowledgeEntity)
WHERE a.name IN $names AND b.name IN $names
// 边上没写具体关系类型时，展示用「关联」
RETURN
  a.name AS source,
  coalesce(nullif(r.relation, 'RELATED_TO'), '关联') AS relation,
  b.name AS target