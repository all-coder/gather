import { AsyncLocalStorage } from 'node:async_hooks'

type Level = 'debug' | 'info' | 'warn' | 'error'
interface Context { requestId: string; names: Map<string, string> }
const context = new AsyncLocalStorage<Context>()
const levels: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const privateField = /email|phone|contact|address|birth|password|secret|authorization|cookie|api.?key|access.?token|refresh.?token/i

export function withDiagnostics<T>(requestId: string, work: () => T): T {
  return context.run({ requestId, names: new Map() }, work)
}

// Apply the same record-name substitutions to results, prompts and final prose.
export function registerDiagnosticNames(value: unknown): void {
  const names = context.getStore()?.names
  if (!names) return
  const visit = (item: unknown, depth = 0): void => {
    if (depth > 16) return
    if (typeof item === 'string' && /^\s*(?:\{|\[)/.test(item)) {
      try { visit(JSON.parse(item), depth + 1) } catch { /* ordinary text */ }
    } else if (Array.isArray(item)) item.forEach((entry) => visit(entry, depth + 1))
    else if (item && typeof item === 'object') {
      for (const [key, entry] of Object.entries(item)) {
        if (/name$/i.test(key) && typeof entry === 'string' && entry.trim()) {
          if (!names.has(entry)) names.set(entry, `[name ${names.size + 1}]`)
          if ('kind' in item && item.kind === 'Person') {
            for (const part of entry.split(/\s+/).filter((part) => part.length >= 3)) {
              if (!names.has(part)) names.set(part, `[name ${names.size + 1}]`)
            }
          }
        } else visit(entry, depth + 1)
      }
    }
  }
  visit(value)
}

function cleanText(value: string): string {
  let text = value
  for (const [key, secret] of Object.entries(process.env)) {
    if (/key|secret|token|password|credential/i.test(key) && secret && secret.length >= 4) text = text.split(secret).join('[secret omitted]')
  }
  const identifiers: string[] = []
  // UUID correlations are not phone numbers. Preserve them through contact
  // redaction, including when embedded in a serialized payload or stack.
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (id) => { identifiers.push(id); return `__CORRELATION_${identifiers.length - 1}__` })
  text = text.replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?\b/g, (date) => { identifiers.push(date); return `__CORRELATION_${identifiers.length - 1}__` })
  text = text.replace(/\b(?:nvapi-|sk-)[A-Za-z0-9_-]+\b/g, '[credential omitted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [omitted]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email omitted]')
    .replace(/\+?\d[\d ()-]{7,}\d/g, (match) => /^\d{4}-\d{2}-\d{2}$/.test(match) ? match : '[phone omitted]')
  for (const [name, replacement] of [...(context.getStore()?.names ?? [])].sort((a, b) => b[0].length - a[0].length)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), () => replacement)
  }
  return text.replace(/__CORRELATION_(\d+)__/g, (_match, index: string) => identifiers[Number(index)] ?? '[identifier omitted]')
}

function sanitized(value: unknown, depth = 0): unknown {
  if (depth > 24) return '[depth limited]'
  if (value instanceof Error) return { name: value.name, message: cleanText(value.message), code: 'code' in value ? sanitized(value.code, depth + 1) : undefined, issues: 'issues' in value ? sanitized(value.issues, depth + 1) : undefined, stack: value.stack ? cleanText(value.stack) : undefined, cause: sanitized(value.cause, depth + 1) }
  if (typeof value === 'string') {
    if (/^\s*(?:\{|\[)/.test(value)) {
      try { return JSON.stringify(sanitized(JSON.parse(value), depth + 1)) } catch { /* incomplete JSON is text */ }
    }
    return cleanText(value)
  }
  if (Array.isArray(value)) return value.map((entry) => sanitized(entry, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
    privateField.test(key) || (typeof entry === 'string' && /^(reasoning|analysis|thinking)(?:_content)?$/.test(key)) ? '[omitted]' : sanitized(entry, depth + 1)
  ]))
  return typeof value === 'bigint' ? value.toString() : value
}

export function log(level: Level, component: string, event: string, details: Record<string, unknown> = {}): void {
  const configured = process.env.GATHER_LOG_LEVEL ?? 'info'
  if (levels[level] < (levels[configured as Level] ?? levels.info)) return
  registerDiagnosticNames(details)
  const record = { timestamp: new Date().toISOString(), level, component, requestId: context.getStore()?.requestId ?? 'server', event, details: sanitized(details) }
  const line = JSON.stringify(record)
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.info(line)
}
