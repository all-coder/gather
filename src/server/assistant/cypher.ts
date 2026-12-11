import { DATASET, MODEL } from '../../../data/seed.ts'
import { relationshipTypes } from '../../shared/schema.ts'
import { AssistantError, generatedQuerySchema, type GeneratedQuery } from './types.ts'

const properties = new Set(['id', 'eventId', 'dataset', 'model', 'kind', 'payload', 'revision'])
const reserved = new Set('MATCH WHERE RETURN DISTINCT ORDER BY ASC DESC LIMIT AND OR NOT IN IS NULL CONTAINS STARTS ENDS WITH'.split(' '))
const scope = 'dataset: $dataset, model: $model, eventId: $eventId'
export interface SafeQuery { cypher: string; parameters: GeneratedQuery['parameters']; purpose: string; limit: number }

class ReadParser {
  private tokens: string[] = []
  private position = 0
  private aliases = new Map<string, 'node' | 'edge'>()
  private used = new Set<string>()
  private parameters: GeneratedQuery['parameters']
  private hops = 0
  private anchored = false
  constructor(source: string, parameters: GeneratedQuery['parameters']) {
    this.parameters = parameters
    let offset = 0
    const lexer = /\s+|\$[A-Za-z][A-Za-z0-9_]{0,39}|[A-Za-z][A-Za-z0-9_]{0,39}|\d+|->|<-|<>|<=|>=|[()[\]{},.:=<>-]/gy
    while (offset < source.length) {
      lexer.lastIndex = offset
      const token = lexer.exec(source)?.[0]
      if (!token) this.fail()
      offset += token.length
      if (token.trim()) this.tokens.push(token)
    }
    if (this.tokens.length > 650) this.fail()
  }
  private fail(): never { throw new AssistantError('Query rejected: use the supported, connected, parameterized read-only MATCH grammar.') }
  private peek(): string | undefined { return this.tokens[this.position] }
  private take(): string { return this.tokens[this.position++] ?? this.fail() }
  private accept(value: string): boolean { if (this.peek()?.toUpperCase() !== value.toUpperCase()) return false; this.position++; return true }
  private expect(value: string): void { if (!this.accept(value)) this.fail() }
  private identifier(): string {
    const token = this.take()
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(token) || reserved.has(token.toUpperCase())) this.fail()
    return token
  }
  private parameter(): string {
    const token = this.take()
    if (!/^\$[A-Za-z][A-Za-z0-9_]{0,39}$/.test(token) || !Object.hasOwn(this.parameters, token.slice(1))) this.fail()
    this.used.add(token.slice(1))
    return token
  }
  private pattern(edge: boolean): string {
    this.expect(edge ? '[' : '(')
    const alias = this.identifier()
    if (this.aliases.has(alias)) this.fail()
    this.aliases.set(alias, edge ? 'edge' : 'node')
    this.expect(':')
    const label = this.identifier()
    if (edge ? !relationshipTypes.some((type) => type === label) : label !== 'GatherPlan') this.fail()
    const extra: string[] = []
    const seen = new Set<string>()
    if (this.accept('{')) {
      do {
        const key = this.identifier()
        if (!properties.has(key) || key === 'payload' || seen.has(key) || (edge && ['kind', 'revision'].includes(key))) this.fail()
        seen.add(key)
        this.expect(':')
        const value = this.parameter()
        if (['dataset', 'model', 'eventId'].includes(key)) { if (value !== `$${key}`) this.fail() }
        else {
          extra.push(`${key}: ${value}`)
          if (!edge && this.aliases.size === 1 && key === 'id' && typeof this.parameters[value.slice(1)] === 'string' && this.parameters[value.slice(1)]) this.anchored = true
        }
      } while (this.accept(','))
      this.expect('}')
    }
    this.expect(edge ? ']' : ')')
    return `${edge ? '[' : '('}${alias}:${label} {${[scope, ...extra].join(', ')}}${edge ? ']' : ')'}`
  }
  private property(): string {
    const alias = this.identifier()
    const type = this.aliases.get(alias)
    if (!type) this.fail()
    this.expect('.')
    const field = this.identifier()
    if (!properties.has(field) || (type === 'edge' && ['kind', 'revision'].includes(field))) this.fail()
    return `${alias}.${field}`
  }
  private predicate(depth = 0): string {
    if (depth > 6) this.fail()
    if (this.accept('(')) { const inner = this.expression(depth + 1); this.expect(')'); return `(${inner})` }
    const left = this.property()
    if (this.accept('IS')) { const negated = this.accept('NOT'); this.expect('NULL'); return `${left} IS ${negated ? 'NOT ' : ''}NULL` }
    const operator = this.take().toUpperCase()
    if (!['=', '<>', '<', '>', '<=', '>=', 'IN', 'CONTAINS', 'STARTS', 'ENDS'].includes(operator)) this.fail()
    if (['STARTS', 'ENDS'].includes(operator)) this.expect('WITH')
    const right = this.parameter()
    const value = this.parameters[right.slice(1)]
    if (operator === 'IN' ? !Array.isArray(value) : Array.isArray(value)) this.fail()
    if (['CONTAINS', 'STARTS', 'ENDS'].includes(operator) && typeof value !== 'string') this.fail()
    return `${left} ${operator}${['STARTS', 'ENDS'].includes(operator) ? ' WITH' : ''} ${right}`
  }
  private expression(depth = 0): string {
    let value = this.predicate(depth)
    while (['AND', 'OR'].includes(this.peek()?.toUpperCase() ?? '')) { const op = this.take().toUpperCase(); value += ` ${op} ${this.predicate(depth)}` }
    return value
  }
  parse(): { cypher: string; limit: number } {
    this.expect('MATCH')
    let pattern = this.pattern(false)
    while (this.peek() === '-' || this.peek() === '<-') {
      if (++this.hops > 3) this.fail()
      const backwards = this.take() === '<-'
      const relation = this.pattern(true)
      const ending = this.take()
      if (backwards ? ending !== '-' : !['-', '->'].includes(ending)) this.fail()
      pattern += `${backwards ? '<-' : '-'}${relation}${ending}${this.pattern(false)}`
    }
    const where = this.accept('WHERE') ? ` WHERE ${this.expression()}` : ''
    if (this.hops > 1 && !this.anchored) throw new AssistantError('Multi-hop reads require an id parameter in the first node pattern.')
    this.expect('RETURN')
    const distinct = this.accept('DISTINCT')
    const projections: string[] = []
    const names = new Set<string>()
    do {
      if (projections.length >= 8) this.fail()
      const property = this.property()
      this.expect('AS')
      const name = this.identifier()
      if (names.has(name)) this.fail()
      names.add(name)
      projections.push(`${property} AS ${name}`)
    } while (this.accept(','))
    let order = ''
    if (this.accept('ORDER')) {
      this.expect('BY')
      const fields: string[] = []
      do {
        if (fields.length >= 3) this.fail()
        const field = this.identifier()
        if (!names.has(field)) this.fail()
        const direction = this.accept('DESC') ? ' DESC' : this.accept('ASC') ? ' ASC' : ''
        fields.push(`${field}${direction}`)
      } while (this.accept(','))
      order = ` ORDER BY ${fields.join(', ')}`
    }
    this.expect('LIMIT')
    const raw = this.take()
    const limit = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isInteger(limit) || limit < 1 || limit > 60 || this.position !== this.tokens.length) this.fail()
    const bound = Object.keys(this.parameters)
    if (bound.some((key) => !['dataset', 'model', 'eventId'].includes(key) && !this.used.has(key))) this.fail()
    return { cypher: `MATCH ${pattern}${where} RETURN ${distinct ? 'DISTINCT ' : ''}${projections.join(', ')}${order} LIMIT ${limit}`, limit }
  }
}

export function validateReadQuery(input: GeneratedQuery, eventId: string): SafeQuery {
  const parsed = generatedQuerySchema.parse(input)
  const fixed = { dataset: DATASET, model: MODEL, eventId }
  for (const [key, value] of Object.entries(fixed)) if (Object.hasOwn(parsed.parameters, key) && parsed.parameters[key] !== value) throw new AssistantError('Query rejected: event scope cannot be overridden.')
  const parameters = { ...parsed.parameters, ...fixed }
  const result = new ReadParser(parsed.cypher, parameters).parse()
  return { ...result, parameters, purpose: parsed.purpose }
}
