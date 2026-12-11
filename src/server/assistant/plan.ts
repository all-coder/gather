import type { queryPlanSchema } from './types.ts'
import { AssistantError } from './types.ts'
import type { z } from 'zod'
import type { relevantFacts } from './relevant-facts.ts'

export function validatePlanEvidence(plan: z.infer<typeof queryPlanSchema>, facts: ReturnType<typeof relevantFacts>, evidence: unknown): void {
  if (plan.queries.length || plan.tools.length || plan.analysis.mode !== 'none') return
  const retrieval = plan.retrieval
  if (!retrieval || retrieval.mode === 'required') throw new AssistantError('The plan retrieves no evidence. Generate targeted reads/checks for every requested database detail, or explicitly justify reuse/unnecessary retrieval using the documented retrieval contract. Identity alone is insufficient.', 'PLAN_EVIDENCE')
  if (retrieval.mode === 'unnecessary') return
  const records = evidenceRecords(evidence)
  const nodes = new Set([...facts.entities.map((node) => node.id), ...records.map((record) => record.id)]), edges = new Set([...facts.relationships.map((edge) => edge.id), ...records.filter((record) => typeof record.source === 'string' && typeof record.target === 'string').map((record) => record.id)])
  if (!retrieval.nodeIds.length || retrieval.nodeIds.some((id) => !nodes.has(id)) || retrieval.relationshipIds.some((id) => !edges.has(id))) throw new AssistantError('Context reuse must cite records actually present in currentOperationalFacts, covering all requested details. Retrieve omitted fields or relationships with targeted queries.', 'PLAN_EVIDENCE')
  if (!retrieval.fields.length || retrieval.fields.some(({ nodeId, properties }) => !retrieval.nodeIds.includes(nodeId) || properties.some((property) => !covered(nodeId, property, facts, records)))) throw new AssistantError('Context reuse requires fields:[{nodeId,properties:[...]}] citing properties in currentOperationalFacts or successful reads from this turn. Omitted properties cannot establish absence; retrieve them.', 'PLAN_EVIDENCE')
}

function evidenceRecords(evidence: unknown): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit)
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (typeof record.id === 'string') records.push(record)
      // Native scalar projections retain qualified column names (p.id).
      const groups = new Map<string, Record<string, unknown>>()
      for (const [key, item] of Object.entries(record)) {
        const match = /^(\w+)\.(\w+)$/.exec(key)
        if (match) { const group = groups.get(match[1]) ?? {}; group[match[2]] = item; groups.set(match[1], group) }
      }
      for (const group of groups.values()) if (typeof group.id === 'string') records.push(group)
      Object.values(record).forEach(visit)
    }
  }
  visit(evidence)
  return records
}

function covered(nodeId: string, property: string, facts: ReturnType<typeof relevantFacts>, records: Record<string, unknown>[]): boolean {
  const current = facts.entities.find((node) => node.id === nodeId)
  if (current && current[property as keyof typeof current] !== undefined) return true
  return records.some((record) => record.id === nodeId && (Object.hasOwn(record, property) || typeof record.kind === 'string' && typeof record.description === 'string' && typeof record.revision === 'number'))
}

/** Validate declared property needs against supplied facts and actual results.
 * A complete decoded record also establishes which optional fields are absent.
 */
export function validateRetrievedCoverage(plan: z.infer<typeof queryPlanSchema>, evidence: unknown, facts: ReturnType<typeof relevantFacts>): void {
  if (plan.retrieval?.mode !== 'required' || !plan.retrieval.fields.length) return
  const records = evidenceRecords(evidence)
  const missing = plan.retrieval.fields.flatMap(({ nodeId, properties }) => properties.filter((property) => !covered(nodeId, property, facts, records)).map((property) => `${nodeId}.${property}`))
  if (missing.length) throw new AssistantError(`Required properties were not retrieved: ${missing.join(', ')}. Preserve every requested category; retrieve full records/payloads or explicit properties including IDs. Context omissions cannot establish missing database data.`, 'PLAN_COVERAGE')
}
