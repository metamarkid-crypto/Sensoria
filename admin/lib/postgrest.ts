/**
 * Sanitize user-provided search text before interpolating into PostgREST `.or()`
 * filter expressions (comma, parens, asterisks, quotes can alter filter AST).
 */
export function sanitizePostgrestSearch(raw: string, maxLen = 80): string {
  return raw
    .trim()
    .slice(0, maxLen)
    .replace(/[,()\\*"]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
