// 对话 RAG：短词对 name/aliases 做相等、前缀、后缀（不用 CONTAINS，避免「发票」命中长标题）
// 参数：$kws, $limit, $unrestricted, $accessUserId, $accessTeamIds
MATCH (e:KnowledgeEntity)
WHERE any(kw IN $kws WHERE
  toLower(e.name) = toLower(kw)
  // 《差旅管理办法》去书名号后，可用「差旅」做前缀
  OR toLower(replace(replace(e.name, '《', ''), '》', '')) STARTS WITH toLower(kw)
  OR toLower(e.name) ENDS WITH toLower(kw)
  // 抽取时写入的别名，规则与 name 相同
  OR any(a IN coalesce(e.aliases, []) WHERE
    toLower(toString(a)) = toLower(kw)
    OR toLower(toString(a)) STARTS WITH toLower(kw)
    OR toLower(toString(a)) ENDS WITH toLower(kw)
  )
)
// 非超管：实体必须出现在当前用户可见文档的分块里
AND (
  $unrestricted OR EXISTS {
    MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(:DocumentChunk)-[:MENTIONS]->(e)
    WHERE d.authorId = $accessUserId OR d.isPublic = true OR d.teamId IN $accessTeamIds
  }
)
RETURN e.name AS name, e.type AS type, e.description AS description
// 全名相等优先，其次前后缀，最后靠别名命中的；同档取更短的名字
ORDER BY
  CASE
    WHEN any(kw IN $kws WHERE toLower(e.name) = toLower(kw)) THEN 0
    WHEN any(kw IN $kws WHERE toLower(e.name) STARTS WITH toLower(kw)
      OR toLower(e.name) ENDS WITH toLower(kw)) THEN 1
    ELSE 2
  END,
  size(e.name)
LIMIT $limit
