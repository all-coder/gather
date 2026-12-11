import { readFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AssistantRequest } from '../../shared/assistant.ts'
import type { EventRecord, PlanNode, Relationship } from '../../shared/schema.ts'
import { AssistantError } from './types.ts'

const base = fileURLToPath(new URL('../../../', import.meta.url))
export const projectRoot = basename(base) === 'dist' ? dirname(base) : base
let cachedSkill: Promise<string> | undefined
export function skillContext(): Promise<string> {
  cachedSkill ??= readFile(resolve(projectRoot, 'skills/SKILL.md'), 'utf8').then((text) => {
    if (!text.trim() || text.length > 100_000) throw new Error('Invalid skill file')
    return text
  }).catch(() => {
    cachedSkill = undefined
    throw new AssistantError('Assistant configuration error: skills/SKILL.md is missing, unreadable or invalid at the Gather project root.')
  })
  return cachedSkill
}

export function inferenceText(text: string, limit = 4000): string {
  const clean = text.replace(/\b(?:nvapi-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+)\b/g, '[credential omitted]')
  return clean.length > limit ? `${clean.slice(0, limit)}… [truncated]` : clean
}
const identityFields = new Set(['id', 'source', 'target', 'contextId', 'eventId', 'selectedId', 'relationshipId', 'targetId'])
export function inferenceValue(value: unknown, depth = 0, textLimit = 1500): unknown {
  if (depth > 10) return '[depth limited]'
  if (typeof value === 'string') {
    return inferenceText(value, textLimit)
  }
  if (Array.isArray(value)) return value.map((item) => inferenceValue(item, depth + 1, textLimit))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/secret|token|password|api.?key/i.test(key))
    .map(([key, item]) => {
      const identity = identityFields.has(key) || key.endsWith('Id') || key.endsWith('Ids')
      const safeId = (id: string): string => id.replace(/\b(?:nvapi-|sk-)[A-Za-z0-9_-]+\b/g, '[credential omitted]')
      return [key, /email|phone|contact/i.test(key) && typeof item === 'string' ? safeId(item).slice(0, 500) : identity && typeof item === 'string' ? safeId(item) : identity && Array.isArray(item) && item.every((id) => typeof id === 'string') ? item.map(safeId) : inferenceValue(item, depth + 1, textLimit)]
    }))
  return typeof value === 'bigint' ? value.toString() : value
}
export function assistantResult(row: Record<string, unknown>, textLimit = 1500): Record<string, unknown> {
  const decode = (value: unknown, depth = 0): unknown => {
    if (depth > 10) return '[depth limited]'
    if (typeof value === 'string' && value.trimStart().startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(value)
        if (parsed && typeof parsed === 'object' && 'id' in parsed && 'eventId' in parsed && ('kind' in parsed || ('source' in parsed && 'target' in parsed && 'type' in parsed))) return parsed
      } catch {
        // preserve non-payload strings
      }
    }
    if (Array.isArray(value)) return value.map((item) => decode(item, depth + 1))
    if (value && typeof value === 'object') {
      const native = value as { kind?: string; properties?: Record<string, unknown> }
      if (['node', 'relationship'].includes(native.kind ?? '') && native.properties && typeof native.properties.payload === 'string') {
        const { payload, dataset: _dataset, model: _model, availabilitySlotsJson, ...fields } = native.properties
        const original = decode(payload, depth + 1)
        return { ...(original && typeof original === 'object' ? original : {}), ...fields,
          ...(typeof availabilitySlotsJson === 'string' ? { availabilitySlots: JSON.parse(availabilitySlotsJson) } : {}) }
      }
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item, depth + 1)]))
    }
    return value
  }
  const decoded = decode(row)
  return inferenceValue(decoded, 0, textLimit) as Record<string, unknown>
}
export function turnContext(event: EventRecord, selected: PlanNode | undefined, directory: PlanNode[], request: AssistantRequest) {
  return {
    event: { id: event.id, name: event.name, startDate: event.startDate, endDate: event.endDate, referenceAt: event.referenceAt },
    selected: selected ? { id: selected.id, kind: selected.kind, name: selected.name } : null,
    directory: directory.map(({ id, kind, name, personType, role }) => ({ id, kind, name, personType, role })),
    request: inferenceText(request.prompt)
  }
}
/** Compact authoritative operational facts from the same captured graph, not
 * historical query dumps. Explicit assignment periods retain precedence.
 */
export function operationalFacts(nodes: PlanNode[], edges: Relationship[]) {
  return {
    entities: nodes.map(({ id, name, kind, personType, role, status, startAt, endAt, dueAt, availabilitySlots, capacity, services, requirements }) => ({ id, name, kind, personType, role, status, startAt, endAt, dueAt, availabilitySlots, capacity, services, requirements })),
    relationships: edges.map(({ id, source, target, type, startAt, endAt, dueAt, responsibility }) => ({ id, source, target, type, startAt, endAt, dueAt, responsibility })),
    rules: 'These are actual current records. Use exact directed relationships and explicit assignment times. Untimed duties and missing availability prevent confirmed-free claims. Coordinators cannot acquire MANAGES or SUPERVISES roles without a separately approved role change. Existing assignments already shared with a replacement must not be duplicated.'
  }
}
