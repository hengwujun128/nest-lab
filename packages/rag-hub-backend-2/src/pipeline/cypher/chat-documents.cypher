// 对话 RAG：这些实体来自哪些当前用户可见的文档（给前端/模型当来源，不当制度原文）
// 参数：$names, $unrestricted, $accessUserId, $accessTeamIds
MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e:KnowledgeEntity)
WHERE e.name IN $names
  AND ($unrestricted OR d.authorId = $accessUserId OR d.isPublic = true OR d.teamId IN $accessTeamIds)
RETURN DISTINCT d.id AS documentId, d.title AS title
LIMIT 8
