export type SyntaxKind = 'keyword' | 'parameter' | 'string' | 'comment' | 'text'
export interface SyntaxToken { text: string; kind: SyntaxKind }
const keywords = new Set('MATCH OPTIONAL WHERE RETURN DISTINCT AND OR NOT IN AS SET CREATE MERGE ON WITH DELETE DETACH REMOVE UNWIND ORDER BY SKIP LIMIT UNION ALL CALL YIELD CASE WHEN THEN ELSE END ASC DESC IS NULL TRUE FALSE'.split(' '))
const clauses = new Set('MATCH OPTIONAL WHERE RETURN WITH UNWIND ORDER SKIP LIMIT SET CREATE MERGE DELETE DETACH REMOVE UNION CALL ON'.split(' '))
const lexemes = /'(?:\\.|''|[^'\\])*'|"(?:\\.|""|[^"\\])*"|`(?:``|[^`])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\/|\$[a-zA-Z_][\w]*|[a-zA-Z_][\w]*|\s+|[^\s]/g

export function cypherTokens(statement: string): SyntaxToken[] {
  return (statement.match(lexemes) ?? []).map((text) => ({
    text, kind: text.startsWith('//') || text.startsWith('/*') ? 'comment' :
      text.startsWith('$') ? 'parameter' : /^["'`]/.test(text) ? 'string' : keywords.has(text.toUpperCase()) ? 'keyword' : 'text'
  }))
}

export function formatCypher(statement: string): string {
  let formatted = ''
  let depth = 0
  const words: string[] = []
  for (const token of cypherTokens(statement)) {
    const word = token.text.toUpperCase()
    const previous = words.at(-1)
    const compound = (word === 'MATCH' && previous === 'OPTIONAL') || (word === 'DELETE' && previous === 'DETACH') ||
      (word === 'CREATE' && previous === 'ON') || (word === 'SET' && previous === 'CREATE' && words.at(-2) === 'ON')
    if (!depth && token.kind === 'keyword' && clauses.has(word) && !compound && formatted.trim()) formatted = `${formatted.trimEnd()}\n`
    formatted += token.text
    if (token.kind === 'comment' && token.text.startsWith('//')) formatted += '\n'
    if (token.kind === 'text') {
      if ('([{'.includes(token.text)) depth++
      if (')]}'.includes(token.text)) depth = Math.max(0, depth - 1)
    }
    if (token.text.trim()) words.push(word)
  }
  return formatted.trim()
}

export function decodedResult(value: unknown, depth = 0): unknown {
  if (depth >= 8) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length > 256_000 || !/^[\[{]/.test(trimmed)) return value
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === 'object') return decodedResult(parsed, depth + 1)
    } catch {
      // keep non-json strings intact
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item) => decodedResult(item, depth + 1))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodedResult(item, depth + 1)]))
  return value
}

export function jsonText(value: unknown): string { return JSON.stringify(value, null, 2) ?? 'undefined' }
export function resultSummary(value: unknown): string {
  if (Array.isArray(value)) return `${value.length} items`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.name === 'string') return `${record.name}${typeof record.kind === 'string' ? ` · ${record.kind}` : ''}`
    if (record.payload !== undefined) return resultSummary(record.payload)
    return Object.keys(record).slice(0, 4).join(' · ') || 'Empty record'
  }
  return String(value).slice(0, 120)
}
