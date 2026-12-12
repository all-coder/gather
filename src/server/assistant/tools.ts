import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { structuredOutputSchema, type StructuredOutput } from '../../shared/agent.ts'
import { allNodes, localTime, type Dataset, type PlanNode } from '../../shared/schema.ts'
import { CommittedVerificationError, type GatherDatabase } from '../database.ts'
import { analyzeEvent, availability, overlaps, period } from './analysis.ts'
import { eventState, fingerprint, graphUpdate, mutationQuerySchema, previewChanges } from './operations.ts'
import { rememberOutput, type AgentState } from './state.ts'
import { AssistantError, generatedQuerySchema, maxReadQueries, type Emit } from './types.ts'
import { log } from '../diagnostics.ts'
import { DATASET, MODEL } from '../../../data/seed.ts'

const ids = z.array(z.string().min(1).max(200)).max(60)
export const agentToolSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('query_graph'), query: generatedQuerySchema }),
  z.object({ tool: z.literal('find_availability'), candidateIds: ids.default([]), startAt: localTime.optional(), endAt: localTime.optional(), durationMinutes: z.number().int().min(5).max(1440).optional(), excludeActivityId: z.string().optional() }),
  z.object({ tool: z.literal('check_conflicts'), focusIds: ids.default([]), unavailableIds: ids.default([]), includeCandidates: z.boolean().default(true) }),
  z.object({ tool: z.literal('propose_changes'), queries: z.array(mutationQuerySchema).max(40).default([]), transfers: z.array(z.object({ relationshipId: z.string().min(1).max(200), sourceId: z.string().min(1).max(200).optional(), targetId: z.string().min(1).max(200).optional(), responsibility: z.string().max(1000).optional() })).max(40).default([]), newEvent: z.boolean().default(false) }).strict(),
  z.object({ tool: z.literal('request_input'), output: structuredOutputSchema }),
  z.object({ tool: z.literal('focus_graph'), nodeId: z.string().min(1).max(200), eventId: z.string().optional() }),
  z.object({ tool: z.literal('draft_email'), recipientIds: ids.min(1), subject: z.string().min(1).max(240), body: z.string().min(1).max(16000) })
])
export type AgentTool = z.infer<typeof agentToolSchema>
const timingToolContracts = `find_availability: {tool:"find_availability",candidateIds:[],startAt?,endAt?,durationMinutes?,excludeActivityId?}. IDs must be actual Person/Vendor/Resource IDs. Calculates explicit availability and recorded conflicts. Missing operating hours remain missing; ask for them in the final response. Use a duration for time-slot generation, and excludeActivityId when rescheduling.
check_conflicts: {tool:"check_conflicts",focusIds:[],unavailableIds:[],includeCandidates:true}. Calculates actual assignments, downstream impact and candidate timing. Use the actual subject ID after resolving ambiguity.`
export const retrievalToolContracts = `Only these planning tools are available:
${timingToolContracts}
When the request needs time-slot choices, include find_availability with durationMinutes and a supplied/recorded operating window. Return separate query entries for independent reads. For structured availability retrieve p.payload or p.availabilitySlotsJson; p.availabilitySlots is NOT a native property. Do not calculate free slots by excluding unrelated parallel events.
queries are READ ONLY. Each entry is ONE native statement, never several statements separated by semicolons or consecutive RETURN clauses. Put separate reads in separate queries array entries. CREATE, SET, MERGE, DELETE and REMOVE are NEVER retrieval. When the user asks to create/update, retrieve only existing endpoints and constraints; proposal generation happens in the next phase. JSON must include queries, tools and analysis.`
export const inputToolContract = `request_input: {tool:"request_input",output:{type:"input"|"selection",id:"new interaction ID",title:"one immediate decision",status:"pending",...}}.
For input use fields:[{key,label,kind:"text"|"email"|"date"|"datetime-local"|"number",required:boolean,value?}]. For selection use multiple:boolean,options:[{label,value,description?,entityId?}]. Entity options require the actual ID as value and entityId. Time-slot values must exactly match successful find_availability values. Ask only essential missing information for the immediate decision. Optional staffing may be delegated explicitly. No arbitrary HTML/code.`
export const readToolContracts = `query_graph: {tool:"query_graph",query:{purpose,cypher,parameters}}; targeted native read, at most ${maxReadQueries} per phase.
${timingToolContracts}
Return read-tool calls in the shared message/tools response envelope. Preserve exact interval provenance and disclose missing availability or operating hours.`
export const toolContracts = `Available agent tools (return JSON objects with these exact fields):
query_graph: {tool,query:{purpose,cypher,parameters}}; dynamic native read, maximum ${maxReadQueries} reads per phase.
find_availability: {tool,candidateIds:[],startAt?,endAt?,durationMinutes?,excludeActivityId?}; deterministic half-open conflicts and explicit availability, or duration-based slots inside a supplied/recorded operating window. Missing operating hours require input; use actual event dates. candidateIds can include Person/Vendor/Resource. Exclude a rescheduled activity from its existing commitments.
check_conflicts: {tool,focusIds:[],unavailableIds:[],includeCandidates:true}; deterministic schedules, affected responsibilities and manager candidates. Unknown availability is not available.
propose_changes: for existing relationship reassignments use {tool,transfers:[{relationshipId,sourceId?,targetId?,responsibility?}],queries:[],newEvent:false}. Use exact current IDs; the backend preserves all relationship properties and retains existing shared links. For other writes use {tool,queries:[{purpose,cypher,parameters}],transfers:[],newEvent:false}. Return ONE complete proposal. Use storedEventSchema.supportedWriteEndpoints and writeRoleRules as mandatory mutation schema. Tasks require PERFORMS, never MANAGES. Backend validates the resulting graph, stores an exact server proposal and emits a confirmation. This NEVER commits. For a new event set newEvent:true and use authoritativeState.reservedNewEventId for id/eventId of the Event and eventId of EVERY new entity/relationship. The reservedNewEventId is ONLY for creating an entirely new event. For every existing-event query/mutation use authoritativeState.eventId, never the reserved ID. The new-event projection is initially empty, so CREATE its root. Existing-event operations retain the root.
${inputToolContract}
Non-decision request_input outputs may also use table:{columns:string[],rows:string[][]} or suggested_actions:{actions:[{label,prompt}]}, alongside the base id/title/status fields.
focus_graph: {tool,nodeId,eventId?}; existing validated entity only.
draft_email: {tool,recipientIds:[],subject,body}; produces editable draft only, recipients/addresses resolved from actual records. One call per personalized draft. No sending.
mutate_graph is backend-only: explicit confirmation of a stored proposal executes it transactionally. Never call it or claim a proposal was executed.
For native writes CREATE nodes with labels :GatherPlan:Kind and scalar properties id,eventId,kind,name,status,description,revision,dataset,model plus supported schema fields. dataset/model must match provided scope. MATCH existing nodes by parameterized id BEFORE creating relationships; CREATE patterns create every unbound endpoint again, so NEVER put an existing entity in an unbound CREATE pattern. A relationship has ONE type (:ASSIGNED_TO), never :GatherPlan:ASSIGNED_TO. For availability use availabilitySlotsJson = a parameter containing JSON [{startAt,endAt,status}]; do not SET nested maps as native properties. Native semantic fields are authoritative; never edit payload. Event also requires shortName,startDate,endDate,referenceAt,attendeeTarget. A new Activity requires startAt/endAt; Person requires personType. New IDs must be stable synthetic UUID-style values, unique across events. Relationships require a supported type and properties id,eventId,source,target,type,label,dataset,model and optional responsibility/startAt/endAt. Exact endpoints must agree. Use parameters for ALL values, including property maps and JSON strings. Generic native syntax: MATCH (existing:GatherPlan {id:$existingId}) CREATE (fresh:GatherPlan:Person) SET fresh=$properties CREATE (existing)-[r:SUPERVISES]->(fresh) SET r=$relationshipProperties. MATCH binds existing endpoints; CREATE introduces only new entities. These are syntax capabilities, not a required workflow. Graph properties cannot store nested maps. SET/REMOVE native fields; DELETE old relationship before CREATE reassignment. To reschedule review/update explicit assignment periods as well as activity schedule. Never expand scope to unrelated entities.
Use the EXACT storedEventSchema.scope.dataset and .model values on every new node and relationship. They are storage identifiers, never an event name or version guess. Use a distinct storedEventSchema.newRecordIds value for every new record. Preserve the eventId and existing IDs. Do not invent equipment requirements or description facts that the user has not supplied; delegate unresolved details with clear warnings.
An atomic proposal supports at most 40 statements and 80 changed records. Prefer batching exact relationship-ID deletions with WHERE r.id IN $ids; group same-type additions using UNWIND $records AS item, MATCH actual endpoints, CREATE the relationship, SET its properties from item. Keep already-existing source/type/target triples unchanged. These are generic native capabilities, not fixed operations.
For changing existing relationship endpoints, prefer the COMPACT form: {tool:"propose_changes",queries:[],transfers:[{relationshipId:"actual relationship id",sourceId?:"new existing source id",targetId?:"new existing target id",responsibility?:"updated responsibility"}],newEvent:false}. Each transfer changes at least one endpoint. The backend preserves type, dates and other properties, removes the old link, and retains an already-existing destination link without duplicating it. The same native preview, conflict validation and confirmation apply. Use queries only for other changes; do not duplicate transfers in queries. This handles ANY supported relationship, with no named workflow. When sufficient decisions exist, return this tool immediately instead of another prose-only plan or preliminary confirmation request.
You may combine tools dynamically from the user's intent. No fixed workflow. Full schema, deterministic tool evidence and actual reads are authoritative. Do not invent contact information, availability or eligibility. Conflicting new assignments are rejected. Unknown availability must be clearly disclosed and confirmed; ask for it when required to promise conflict-free staffing.`

interface ToolContext { database: GatherDatabase; state: AgentState; data: Dataset; emit: Emit; query: (query: z.infer<typeof generatedQuerySchema>) => unknown; evidence: unknown[]; decisionId?: string }

function transferQueries(data: Dataset, transfers: Extract<AgentTool, { tool: 'propose_changes' }>['transfers']) {
  if (!transfers.length) return []
  const selected = new Set(transfers.map((transfer) => transfer.relationshipId))
  if (selected.size !== transfers.length) throw new AssistantError('Transfer each relationship at most once.', 'DUPLICATE_TRANSFER')
  const nodes = new Set(allNodes(data).map((node) => node.id))
  const queries: z.infer<typeof mutationQuerySchema>[] = [{ purpose: 'Remove relationships selected for transfer', cypher: 'MATCH ()-[r]->() WHERE r.id IN $ids DELETE r', parameters: { ids: [...selected] } }]
  for (const transfer of transfers) {
    const old = data.relationships.find((edge) => edge.id === transfer.relationshipId)
    if (!old) throw new AssistantError(`Unknown relationship ${transfer.relationshipId}. Use its exact current ID.`, 'INVALID_REFERENCE')
    const source = transfer.sourceId ?? old.source, target = transfer.targetId ?? old.target
    if (!nodes.has(source) || !nodes.has(target) || source === old.source && target === old.target) throw new AssistantError('A transfer requires changed, existing event endpoints. Use dynamic queries for other modifications.', 'INVALID_TRANSFER')
    const existing = data.relationships.find((edge) => !selected.has(edge.id) && edge.source === source && edge.target === target && edge.type === old.type)
    if (existing) {
      log('info', 'assistant.operations', 'shared_relationship_retained', { removedRelationshipId: old.id, retainedRelationshipId: existing.id })
      if (transfer.responsibility !== undefined && transfer.responsibility !== existing.responsibility) queries.push({ purpose: 'Update retained relationship responsibility', cypher: 'MATCH ()-[r {id:$id}]->() SET r.responsibility=$responsibility', parameters: { id: existing.id, responsibility: transfer.responsibility } })
      continue
    }
    const properties = { ...old, id: randomUUID(), source, target, ...(transfer.responsibility !== undefined ? { responsibility: transfer.responsibility } : {}), dataset: DATASET, model: MODEL }
    queries.push({ purpose: `Transfer ${old.type} responsibility`, cypher: `MATCH (a:GatherPlan {id:$source}), (b:GatherPlan {id:$target}) CREATE (a)-[r:${old.type}]->(b) SET r=$properties`, parameters: { source, target, properties } })
  }
  return queries
}
const emitOutput = (ctx: ToolContext, output: StructuredOutput): StructuredOutput => {
  const decision = ['selection', 'input', 'confirmation'].includes(output.type)
  if (decision && ctx.decisionId) {
    log('info', 'assistant.interactions', 'additional_decision_deferred', { type: output.type, currentInteractionId: ctx.decisionId })
    return ctx.state.outputs.get(ctx.decisionId)!
  }
  const semantic = (value: StructuredOutput): string => fingerprint({ ...value, id: '', sessionId: '', expiresAt: 0, status: 'pending' })
  const existing = [...ctx.state.outputs.values()].find((value) => value.status === 'pending' && semantic(value) === semantic(output))
  if (existing) { if (decision) ctx.decisionId = existing.id; return existing }
  if (decision) for (const previous of ctx.state.outputs.values()) if (previous.status === 'pending' && ['selection', 'input', 'confirmation'].includes(previous.type)) {
    previous.status = 'stale'
    if (previous.type === 'confirmation') { const operation = ctx.state.operations.get(previous.operationId); if (operation?.status === 'pending') operation.status = 'cancelled' }
    ctx.emit({ type: 'interaction_status', id: previous.id, status: 'stale' })
  }
  const saved = rememberOutput(ctx.state, structuredOutputSchema.parse(output))
  if (decision) ctx.decisionId = saved.id
  ctx.emit({ type: 'structured_output', output: saved })
  return saved
}
function availabilityResult(data: Dataset, tool: Extract<AgentTool, { tool: 'find_availability' }>) {
  const nodes = allNodes(data), event = data.events[0]
  const requiredIds = tool.excludeActivityId ? data.relationships.flatMap((edge) => edge.target === tool.excludeActivityId && ['MANAGES', 'ASSIGNED_TO', 'SERVES'].includes(edge.type) ? [edge.source] : edge.source === tool.excludeActivityId && edge.type === 'REQUIRES' ? [edge.target] : []) : []
  const requestedIds = [...new Set([...tool.candidateIds, ...requiredIds])]
  const candidates = nodes.filter((n) => ['Person', 'Vendor', 'Resource'].includes(n.kind) && requestedIds.includes(n.id))
  if (tool.candidateIds.some((id) => !candidates.some((n) => n.id === id))) throw new AssistantError('Availability candidates must be actual personnel, vendors or resources.', 'INVALID_REFERENCE')
  const startAt = tool.startAt ?? event?.startAt, endAt = tool.endAt ?? event?.endAt
  if (!startAt || !endAt) return { missing: ['Event-local operating window startAt/endAt'], candidates: candidates.map(({ id, name, availabilitySlots }) => ({ id, name, availabilitySlots })), slots: [] }
  if (endAt <= startAt || startAt.slice(0,10) < event.startDate || endAt.slice(0,10) > event.endDate) throw new AssistantError('Availability interval must be inside the event dates.', 'INVALID_INTERVAL')
  const check = (node: PlanNode, slot: { startAt: string; endAt: string }) => {
    const commitments = data.relationships.filter((r) => r.source === node.id && ['MANAGES', 'ASSIGNED_TO', 'PERFORMS', 'SERVES'].includes(r.type) && r.target !== tool.excludeActivityId).map((r) => ({ relationshipId: r.id, target: nodes.find((n) => n.id === r.target)!, interval: period(nodes.find((n) => n.id === r.target)!, r) }))
    const resources = node.kind === 'Resource' ? data.relationships.filter((r) => r.target === node.id && r.type === 'REQUIRES' && r.source !== tool.excludeActivityId).map((r) => ({ relationshipId: r.id, target: nodes.find((n) => n.id === r.source)!, interval: period(nodes.find((n) => n.id === r.source)!) })) : []
    const duties = [...commitments, ...resources].filter((duty) => duty.target && !['complete', 'resolved', 'fulfilled', 'archived'].includes(duty.target.status))
    const conflicts = duties.filter((duty) => duty.interval && overlaps(duty.interval, slot)).map(({ relationshipId, target, interval }) => ({ relationshipId, targetId: target.id, name: target.name, interval }))
    const state = availability(node, slot), untimed = duties.filter((duty) => !duty.interval).map((duty) => duty.relationshipId)
    return { id: node.id, name: node.name, personType: node.personType, availability: state, conflicts, untimedDuties: untimed, confirmedAvailable: state === 'available' && !conflicts.length && !untimed.length }
  }
  const slots: { value: string; startAt: string; endAt: string; confirmedAvailableIds: string[]; unknownIds: string[]; unavailableIds: string[]; conflicts: { id: string; targetId: string; name: string }[]; untimedIds: string[] }[] = []
  if (tool.durationMinutes) {
    const until = Date.parse(`${endAt}Z`), duration = tool.durationMinutes * 60_000
    for (let at = Date.parse(`${startAt}Z`); at + duration <= until && slots.length < 80; at += 15 * 60_000) {
      const slot = { startAt: new Date(at).toISOString().slice(0,16), endAt: new Date(at + duration).toISOString().slice(0,16) }
      const checked = candidates.map((n) => check(n, slot))
      slots.push({ ...slot, value: `${slot.startAt}/${slot.endAt}`, confirmedAvailableIds: checked.filter((c) => c.confirmedAvailable).map((c) => c.id), unknownIds: checked.filter((c) => c.availability === 'unknown').map((c) => c.id), unavailableIds: checked.filter((c) => c.availability === 'unavailable').map((c) => c.id), conflicts: checked.flatMap((c) => c.conflicts.map((conflict) => ({ id: c.id, targetId: conflict.targetId, name: conflict.name }))), untimedIds: checked.filter((c) => c.untimedDuties.length).map((c) => c.id) })
    }
  }
  slots.sort((a, b) => a.conflicts.length + a.unavailableIds.length - b.conflicts.length - b.unavailableIds.length || b.confirmedAvailableIds.length - a.confirmedAvailableIds.length || a.startAt.localeCompare(b.startAt))
  log('info', 'assistant.scheduling', 'evaluated', { checkedEntities: candidates.length, slots: slots.length, conflictingSlots: slots.filter((slot) => slot.conflicts.length || slot.unavailableIds.length).length })
  return { interval: { startAt, endAt }, checkedEntityIds: candidates.map((node) => node.id), candidates: candidates.map((n) => check(n, { startAt, endAt })), slots, stepMinutes: 15, slotsLimited: !!tool.durationMinutes && Date.parse(`${startAt}Z`) + 80 * 15 * 60_000 + tool.durationMinutes * 60_000 <= Date.parse(`${endAt}Z`), note: `${!candidates.length ? 'No personnel/resources checked: windows only, availability UNKNOWN. ' : ''}Candidate windows do not imply venue/resource capacity. Availability unknown and untimed duties are not confirmed free. Parallel unrelated activities do not block a slot.` }
}
export function executeTool(ctx: ToolContext, input: unknown): unknown {
  const tool = agentToolSchema.parse(input)
  log('info', 'assistant.tools', 'started', { tool: tool.tool, conversationId: ctx.state.conversationId })
  log('debug', 'assistant.tools', 'arguments', { tool })
  let result: unknown
  switch (tool.tool) {
    case 'query_graph': result = ctx.query(tool.query); break
    case 'find_availability': {
      const available = availabilityResult(ctx.data, tool)
      if (tool.excludeActivityId) ctx.state.scheduleScope = tool.excludeActivityId
      result = available
      break
    }
    case 'check_conflicts': {
      const analysis = analyzeEvent(allNodes(ctx.data), ctx.data.relationships, true, { mode: tool.unavailableIds.length ? 'hypothetical' : 'schedule', focusIds: tool.focusIds, unavailableIds: tool.unavailableIds, includeCandidates: tool.includeCandidates }, null)
      if (analysis.complete && tool.unavailableIds.length) ctx.state.assumedUnavailableIds = [...tool.unavailableIds]
      result = analysis; break
    }
    case 'request_input': {
      if (!['selection', 'input', 'table', 'message', 'suggested_actions'].includes(tool.output.type)) throw new AssistantError('Use dedicated backend tools for confirmations, results, graph focus and drafts.', 'OUTPUT_PERMISSION')
      if (tool.output.type === 'input') for (const field of tool.output.fields) if (field.value) {
        const supplied = ctx.state.userProvided.some((text) => text.includes(field.value!)) || ctx.state.facts.some((fact) => Object.values(fact.values).flat().includes(field.value!))
        const focused = allNodes(ctx.data).filter((node) => node.kind === 'Event' || ctx.state.focusedIds.includes(node.id))
        const recorded = focused.some((node) => String(node[field.key as keyof PlanNode] ?? '') === field.value)
        if (!supplied && !recorded) { delete field.value; log('info', 'assistant.interactions', 'unsupported_input_default_removed', { field: field.key }) }
      }
      const title = tool.output.title.toLowerCase()
      const targets = allNodes(ctx.data).filter((node) => ['Activity','Task'].includes(node.kind) && (title.includes(node.name.toLowerCase()) || title.includes(node.name.split(':')[0].toLowerCase())))
      const target = targets.length === 1 ? targets[0] : undefined
      const replacingManager = allNodes(ctx.data).some((node) => node.kind === 'Person' && node.personType === 'manager' && ctx.state.assumedUnavailableIds?.includes(node.id))
      const requiredRole = /manager/.test(title) || /replacement/.test(title) && replacingManager ? 'manager' : /volunteer/.test(title) ? 'volunteer' : undefined
      let filteredChoices = 0
      if (tool.output.type === 'selection') for (const option of [...tool.output.options]) {
        if (option.entityId && allNodes(ctx.data).some((node) => node.id === option.entityId)) option.value = option.entityId
        if (!option.entityId) {
          const aliases = allNodes(ctx.data).filter((node) => (option.value.endsWith(`-${node.id}`) || option.value.endsWith(`:${node.id}`)) && option.label.toLowerCase().includes(node.name.toLowerCase()))
          if (aliases.length === 1) { option.value = aliases[0].id; option.entityId = aliases[0].id; log('info', 'assistant.interactions', 'entity_alias_normalized', { entityId: option.entityId }) }
        }
        if (option.entityId && !allNodes(ctx.data).some((n) => n.id === option.entityId)) throw new AssistantError('A selection referenced an unknown entity.', 'INVALID_REFERENCE')
        const actual = allNodes(ctx.data).find((node) => node.id === (option.entityId ?? option.value))
        if (actual) {
          option.entityId = actual.id
          option.label = actual.name
          const linked = ctx.data.relationships.filter((edge) => edge.source === actual.id || edge.target === actual.id).map((edge) => `${edge.type}: ${allNodes(ctx.data).find((node) => node.id === (edge.source === actual.id ? edge.target : edge.source))?.name}`).slice(0,8)
          if (requiredRole && (actual.kind !== 'Person' || actual.personType !== requiredRole || ctx.state.assumedUnavailableIds?.includes(actual.id))) {
            tool.output.options.splice(tool.output.options.indexOf(option), 1)
            filteredChoices++
            log('info', 'assistant.scheduling', 'ineligible_choice_filtered', { entityId: actual.id, requiredRole })
            continue
          }
          const selectedSlot = [...ctx.state.facts].reverse().map((fact) => fact.values.selected).flatMap((value) => Array.isArray(value) ? value : value ? [value] : []).find((value) => /^\d{4}-.*\/\d{4}-/.test(value))
          const analyzed = ctx.evidence.flatMap((item) => {
            const entry = item as { tool?: string; result?: { candidates?: { target: { id: string }; slot: { startAt: string; endAt: string } | null }[] } }
            return entry.tool === 'check_conflicts' ? entry.result?.candidates ?? [] : []
          }).find((entry) => entry.target.id === target?.id)?.slot
          const targetSlot = analyzed ?? (target ? period(target) : null)
          const slotFact = selectedSlot ?? (targetSlot ? `${targetSlot.startAt}/${targetSlot.endAt}` : undefined)
          let suitability = ['Person','Vendor','Resource'].includes(actual.kind) ? 'Availability unknown; select a time window to check.' : ''
          if (slotFact && ['Person', 'Vendor', 'Resource'].includes(actual.kind)) {
            const [startAt, endAt] = slotFact.split('/')
            const checked = availabilityResult(ctx.data, { tool: 'find_availability', candidateIds: [actual.id], startAt, endAt, excludeActivityId: target?.id ?? ctx.state.scheduleScope }).candidates.find((candidate) => candidate.id === actual.id)
            if (checked && 'conflicts' in checked) {
              if (checked.conflicts.length || checked.availability === 'unavailable') {
                tool.output.options.splice(tool.output.options.indexOf(option), 1)
                filteredChoices++
                log('info', 'assistant.scheduling', 'conflicting_choice_filtered', { entityId: actual.id, targetId: target?.id, conflictingTargetIds: checked.conflicts.map((conflict) => conflict.targetId), availability: checked.availability })
                continue
              }
              suitability = checked.confirmedAvailable ? 'Confirmed availability.' : 'No recorded scheduling conflicts; availability or untimed duties unknown.'
            }
          }
          option.description = [actual.role, suitability, ...linked.slice(0,2)].filter(Boolean).join(' · ').slice(0,1200)
        } else {
          const slot = ctx.evidence.flatMap((item) => {
            const record = item as { tool?: string; result?: { slots?: { value: string; unknownIds: string[]; unavailableIds: string[]; conflicts: unknown[]; untimedIds: string[] }[] } }
            return record.tool === 'find_availability' ? record.result?.slots ?? [] : []
          }).find((candidate) => candidate.value === option.value)
          if (slot) {
            option.description = `${slot.conflicts.length ? `${slot.conflicts.length} recorded conflicts; requires resolution. ` : 'No recorded conflicts among checked entities. '}${slot.unavailableIds.length ? `${slot.unavailableIds.length} unavailable; requires resolution. ` : ''}${slot.unknownIds.length || slot.untimedIds.length ? 'Availability or untimed duties unknown.' : 'Check personnel and resources before assignment.'}`
          } else {
            const conceptual = /^[a-z][a-z_ -]{0,60}$/i.test(option.value) && !/\d{1,2}:\d{2}|\d\s*(?:AM|PM)\b|\d{4}-\d{2}-\d{2}/i.test(option.label) && !allNodes(ctx.data).some((node) => node.name === option.label)
            if (!conceptual) throw new AssistantError('Use exact IDs for entity choices and exact successful find_availability values for time slots. Short semantic values are allowed for conceptual decisions. Failed tool arguments are not evidence.', 'INVALID_SELECTION')
          }
        }
      }
      if (tool.output.type === 'selection' && !tool.output.options.length) throw new AssistantError('No eligible conflict-free choice remains in this selection. Explain the conflicts/unknowns and offer another recorded candidate, an alternative window or a request for missing availability; do not force an assignment.', 'NO_SUITABLE_OPTION')
      if (filteredChoices) tool.output.notice = `${filteredChoices} choices excluded because of recorded conflicts or incompatible roles. Availability and qualifications remain unconfirmed unless explicitly recorded.`
      result = emitOutput(ctx, { ...tool.output, status: 'pending', submittedValues: undefined }); break
    }
    case 'propose_changes': {
      if (ctx.decisionId) throw new AssistantError('Resolve the one pending decision before generating a mutation proposal.', 'SEQUENTIAL_DECISION')
      if (tool.newEvent && tool.transfers.length) throw new AssistantError('Transfers apply to existing-event relationships.', 'EVENT_SCOPE')
      const queries = [...tool.queries, ...transferQueries(ctx.data, tool.transfers)]
      if (!queries.length || queries.length > 60) throw new AssistantError('A proposal requires one to sixty expanded statements, within the 80-record change limit.', 'MUTATION_LIMIT')
      log('debug', 'assistant.operations', 'expanded_proposal_queries', { queries })
      const before = eventState(ctx.data, ctx.state.eventId)
      const preview = previewChanges(before, ctx.state.eventId, queries, tool.newEvent ? ctx.state.newEventId : undefined)
      // Superseded proposals can never execute after a new decision.
      for (const op of ctx.state.operations.values()) if (op.status === 'pending') op.status = 'cancelled'
      for (const output of ctx.state.outputs.values()) if (output.type === 'confirmation' && output.status === 'pending') { output.status = 'stale'; ctx.emit({ type: 'interaction_status', id: output.id, status: 'stale' }) }
      const id = randomUUID(), targetId = tool.newEvent ? ctx.state.newEventId : ctx.state.eventId
      if (ctx.state.operations.size >= 40) { const handled = [...ctx.state.operations].find(([, op]) => op.status !== 'pending'); if (handled) ctx.state.operations.delete(handled[0]); else throw new AssistantError('Resolve pending operations first.', 'STATE_LIMIT') }
      ctx.state.operations.set(id, { id, eventId: targetId, before: tool.newEvent ? { events: [], nodes: [], relationships: [] } : before, after: preview.after, queries: structuredClone(queries), newEventId: tool.newEvent ? targetId : undefined, status: 'pending', expiresAt: Date.now() + 30 * 60_000, summary: preview.summary, warnings: preview.warnings })
      result = emitOutput(ctx, { type: 'confirmation', id, title: 'Review proposed changes', status: 'pending', operationId: id, summary: preview.summary, warnings: preview.warnings, queries })
      break
    }
    case 'focus_graph': {
      const targetEvent = tool.eventId ?? ctx.state.eventId
      const snapshot = targetEvent === ctx.state.eventId ? ctx.data : ctx.database.getSnapshot(targetEvent).data
      if (!allNodes(snapshot).some((n) => n.eventId === targetEvent && n.id === tool.nodeId)) throw new AssistantError('The graph target does not exist in that event.', 'INVALID_REFERENCE')
      if (targetEvent !== ctx.state.eventId && !ctx.state.completed.some((op) => op.eventId === targetEvent)) throw new AssistantError('Graph focus is outside this conversation.', 'EVENT_SCOPE')
      result = emitOutput(ctx, { type: 'graph_focus', id: randomUUID(), title: 'View in graph', status: 'pending', eventId: targetEvent, nodeId: tool.nodeId }); break
    }
    case 'draft_email': {
      const recipients = tool.recipientIds.map((id) => allNodes(ctx.data).find((n) => n.id === id))
      if (recipients.some((n) => !n || !['Person', 'Vendor'].includes(n.kind))) throw new AssistantError('Email recipients must be actual personnel or vendors.', 'INVALID_REFERENCE')
      const to = recipients.flatMap((n) => n?.email ? [n.email] : [])
      // Never let prose embed an invented address either.
      const mentioned = `${tool.subject}\n${tool.body}`.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi) ?? []
      if (mentioned.some((email) => !allNodes(ctx.data).some((n) => n.email === email))) throw new AssistantError('Email draft contains an unrecorded contact address.', 'INVALID_REFERENCE')
      result = emitOutput(ctx, { type: 'email_draft', id: randomUUID(), title: `Draft for ${recipients.map((n) => n!.name).join(', ')}`.slice(0,240), status: 'pending', recipientIds: tool.recipientIds, to, subject: tool.subject, body: tool.body }); break
    }
  }
  ctx.evidence.push({ tool: tool.tool, result })
  log('debug', 'assistant.tools', 'completed', { tool: tool.tool, result })
  return result
}

export function confirmOperation(database: GatherDatabase, state: AgentState, output: StructuredOutput, action: 'confirm' | 'cancel', emit: Emit): void {
  if (output.type !== 'confirmation') throw new AssistantError('No proposal to confirm.', 'INVALID_INTERACTION')
  const op = state.operations.get(output.operationId)
  if (!op || op.status !== 'pending' || op.expiresAt < Date.now()) { output.status = 'stale'; emit({ type: 'interaction_status', id: output.id, status: 'stale' }); throw new AssistantError('This proposal expired or was already handled. Request a fresh proposal.', 'STALE_OPERATION') }
  if (action === 'cancel') { op.status = 'cancelled'; output.status = 'cancelled'; emit({ type: 'interaction_status', id: output.id, status: 'cancelled' }); emit({ type: 'text_delta', text: 'Cancelled the proposed changes.' }); return }
  op.status = 'executing'
  try {
    const verified = database.commitAgentChanges(op.eventId, op.before, op.after, () => {
      const checked = previewChanges(op.before, state.eventId, op.queries, op.newEventId)
      if (fingerprint(checked.after) !== fingerprint(op.after) || fingerprint(checked.warnings) !== fingerprint(op.warnings)) throw new AssistantError('Proposal validation changed. Request a fresh proposal.', 'STALE_OPERATION')
    })
    op.status = 'confirmed'; output.status = 'confirmed'
    state.scheduleScope = undefined
    state.objectiveCompleted = true
    for (const trace of verified.traces) emit({ type: 'cypher_result', ...trace })
    emit({ type: 'interaction_status', id: output.id, status: 'confirmed' })
    const update = graphUpdate(verified.diff, op.eventId, state.sessionId, op.id)
    emit(update)
    const result = rememberOutput(state, { type: 'action_result', id: randomUUID(), title: 'Changes committed and verified', status: 'confirmed', operationId: op.id, success: true, summary: op.summary })
    emit({ type: 'structured_output', output: result })
    emit({ type: 'structured_output', output: rememberOutput(state, { type: 'graph_focus', id: randomUUID(), title: 'View changes in graph', status: 'pending', eventId: op.eventId, nodeId: update.focusNodeId ?? op.eventId }) })
    emit({ type: 'text_delta', text: `Committed and verified ${op.summary.length} changes.${op.warnings.length ? ' Availability and timing limitations remain as listed in the approved proposal.' : ''}` })
    state.completed.push({ operationId: op.id, eventId: op.eventId, summary: op.summary, affectedIds: update.affectedNodeIds, warnings: op.warnings })
    state.retrieval.refresh(`committed:${op.id}`)
    state.retrieval.add('action', JSON.stringify(state.completed.at(-1)))
    state.turns.push({ role: 'assistant', content: `Completed and verified: ${op.summary.join('; ')}`.slice(0,16000) })
    log('info', 'assistant.operations', 'confirmed', { operationId: op.id, graphUpdate: update })
  } catch (error) {
    op.status = 'failed'; output.status = 'failed'
    emit({ type: 'interaction_status', id: output.id, status: 'failed' })
    const uncertain = error instanceof CommittedVerificationError
    emit({ type: 'structured_output', output: rememberOutput(state, { type: 'action_result', id: randomUUID(), title: uncertain ? 'Commit completed; verification needs recovery' : 'Changes were not committed', status: 'failed', operationId: op.id, success: false, summary: [error instanceof Error ? error.message : 'Transaction failed.'] }) })
    if (uncertain) emit({ type: 'structured_output', output: rememberOutput(state, { type: 'graph_focus', id: randomUUID(), title: 'Refresh committed graph', status: 'pending', eventId: op.eventId, nodeId: op.eventId }) })
    for (const query of op.queries) emit({ type: 'cypher_error', id: randomUUID(), purpose: query.purpose, query: query.cypher, parameters: query.parameters, message: uncertain ? 'Commit completed; post-commit verification failed. Do not repeat this operation.' : 'Proposal rejected or transaction rolled back. This generated proposal was not committed.', mode: 'write', state: 'failed' })
    throw error
  }
}
