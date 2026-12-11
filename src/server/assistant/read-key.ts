import { fingerprint } from './operations.ts'
import type { GeneratedQuery } from './types.ts'

// Lex quoted literals/identifiers separately: whitespace in a literal matters.
// Parameter names are normalized by first use, preserving their bound values.
export function readKey(query: GeneratedQuery): string {
  const parameters: unknown[] = [], names = new Map<string, number>()
  const tokens = query.cypher.match(/'(?:''|\\.|[^'\\])*'|"(?:""|\\.|[^"\\])*"|`(?:``|[^`])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*|\$[A-Za-z][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|[^\s]/g) ?? []
  const normalized = tokens.filter((token) => !token.startsWith('//') && !token.startsWith('/*')).map((token) => {
    if (!token.startsWith('$')) return token
    let position = names.get(token)
    if (position === undefined) { position = names.size; names.set(token, position); parameters.push(query.parameters[token.slice(1)]) }
    return `$p${position}`
  })
  return fingerprint({ tokens: normalized, parameters })
}
