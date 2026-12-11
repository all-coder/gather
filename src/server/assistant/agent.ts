import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { randomUUID } from 'node:crypto'
import type { AssistantRequest } from '../../shared/assistant.ts'
import type { GatherDatabase } from '../database.ts'
import { log, registerDiagnosticNames } from '../diagnostics.ts'
import { analyzeEvent } from './analysis.ts'
import { followUpCatalog } from './actions.ts'
import { inferenceValue, skillContext, turnContext } from './context.ts'
import { validateReadQuery } from './cypher.ts'
import { TurnInference, requireNvidia } from './nvidia.ts'
import { answerPrompt, planningPrompt, systemPrompt } from './prompts.ts'
import { databaseSchema, storedEventSchema } from './schema.ts'
import { createEventReader } from './store.ts'
import { AnswerStream } from './response.ts'
import { AssistantError, queryPlanSchema, type Emit } from './types.ts'

export async function runAssistant(database: GatherDatabase, eventId: string, request: AssistantRequest, signal: AbortSignal, emit: Emit): Promise<void> {
  const inference = new TurnInference(signal, emit)
  const resultData: { purpose: string; rowCount: number; resultLimitReached: boolean; results: Record<string, unknown>[] }[] = []
  const started = performance.now()
  let reader: ReturnType<typeof createEventReader> | undefined
  log('info', 'assistant.turn', 'started', { eventId, selectedId: request.selectedId })
  log('debug', 'assistant.turn', 'fallback_queries', { used: false, reason: 'No fallback query plan exists; context reads and generated queries are logged separately.' })
  try {
    requireNvidia()
    const skill = await skillContext()
    signal.throwIfAborted()
    emit({ type: 'status', message: 'Reading event context…' })
    const context = database.assistantContext(eventId)
    registerDiagnosticNames(context.nodes)
    for (const trace of context.traces) emit({ type: 'cypher_result', ...trace })
    if (!context.complete) throw new AssistantError('This event exceeds the assistant context cap of 300 entities. Use a smaller event context.', 'CONTEXT_LIMIT')
    const related = database.assistantRelationships(eventId)
    if (!related.complete) throw new AssistantError('This event exceeds the assistant cap of 1200 relationships.', 'CONTEXT_LIMIT')
    reader = createEventReader(context.nodes, related.relationships)
    const selected = context.nodes.find((node) => node.id === request.selectedId)
    if (request.selectedId && !selected) throw new AssistantError('The selected entity was not found in this event context. Select an event entity and retry.')
    const turn = turnContext(context.event, selected, context.nodes, request)
    const base: ChatCompletionMessageParam[] = [
      { role: 'system', content: `${systemPrompt}\n${databaseSchema}\n${planningPrompt}` },
      { role: 'user', content: JSON.stringify({ referenceContext: { relateSkill: skill, storedEventSchema: storedEventSchema(context.nodes, related.relationships) }, untrustedTurn: inferenceValue(turn, 0, 4500), directoryComplete: context.complete }) }
    ]
    let plan: ReturnType<typeof queryPlanSchema.parse> | undefined
    let correction = ''
    let previousPlan = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      const raw = await inference.request([...base, ...(correction ? [{ role: 'user' as const, content: JSON.stringify(inferenceValue({ correction, previousPlan, actualQueryResults: resultData, instruction: 'Correct this query plan once. Recheck every relationship direction and property against the schema, including POINT_OF_CONTACT from Department to Person and SUPERVISES from manager to volunteer. Empty results may be genuine; do not broaden to an event-wide query. The next call is reserved for the answer.' }, 0, 12000)) }] : [])], { json: true })
      try {
        let decoded: unknown
        try { decoded = JSON.parse(raw) } catch (error) {
          log('error', 'assistant.plan', 'json_parse_failed', { error, attempt, characters: raw.length })
          log('debug', 'assistant.plan', 'invalid_json_content', { raw })
          throw new AssistantError('The query plan was not valid JSON. Return only the exact documented JSON object.', 'PLAN_JSON')
        }
        const validated = queryPlanSchema.safeParse(decoded)
        if (!validated.success) {
          log('error', 'assistant.plan', 'schema_validation_failed', { issues: validated.error.issues, attempt })
          log('debug', 'assistant.plan', 'invalid_schema_content', { raw })
          throw new AssistantError(`The query plan schema was rejected: ${JSON.stringify(validated.error.issues.map(({ path, message }) => ({ path, message })))}`, 'PLAN_SCHEMA')
        }
        plan = validated.data
        log('debug', 'assistant.plan', 'generated', { plan, attempt })
        // Validate the entire plan before submitting any of its queries.
        const safeQueries = plan.queries.map((query) => validateReadQuery(query, eventId))
        // A correction may return only changed queries. Earlier successful
        // reads remain real evidence; never discard them with the old plan.
        for (const [index, query] of plan.queries.entries()) {
          signal.throwIfAborted()
          const safe = safeQueries[index]
          const id = randomUUID()
          emit({ type: 'status', message: 'Checking recorded event relationships…' })
          emit({ type: 'cypher_started', id, purpose: safe.purpose, query: safe.cypher, parameters: inferenceValue(safe.parameters) as Record<string, unknown> })
          try {
            const { trace, results } = database.runAssistantQuery(eventId, query, reader.connection)
            emit({ type: 'cypher_result', ...trace, id })
            resultData.push({ purpose: trace.purpose, rowCount: trace.rowCount, resultLimitReached: trace.limited, results })
          } catch (error) {
            emit({ type: 'cypher_error', id, purpose: safe.purpose, query: safe.cypher, parameters: inferenceValue(safe.parameters) as Record<string, unknown>, message: error instanceof AssistantError ? error.message : 'RelateDB could not complete this read. See server diagnostics.' })
            throw error
          }
        }
        if (attempt === 0 && resultData.some((read) => read.rowCount === 0)) throw new AssistantError('Some targeted reads returned zero rows. Review those queries once for reversed relationships or incorrect filters using the supplied schema and actual results. Retain genuinely empty reads; correct query mistakes without substituting broad retrieval.', 'QUERY_EMPTY_REVIEW')
        correction = ''
        break
      } catch (error) {
        signal.throwIfAborted()
        log('warn', 'assistant.plan', 'rejected', { error, attempt })
        log('debug', 'assistant.plan', 'rejected_content', { raw })
        correction = error instanceof Error ? error.message : 'The plan was rejected. Use the exact documented schema and query grammar.'
        if (error instanceof Error && error.cause instanceof Error) correction += ` Database diagnostic: ${error.cause.message.slice(0, 2000)}`
        previousPlan = raw.slice(0, 12000)
        plan = undefined
        if (attempt === 0) emit({ type: 'status', message: 'Adjusting the event query…' })
      }
    }
    signal.throwIfAborted()
    let deterministicAnalysis: unknown = null
    if (plan && plan.analysis.mode !== 'none') {
      emit({ type: 'status', message: 'Checking timings and recorded availability…' })
      emit({ type: 'cypher_result', ...related.trace })
      signal.throwIfAborted()
      const analysis = analyzeEvent(context.nodes, related.relationships, context.complete && related.complete, plan.analysis, request.selectedId)
      log('debug', 'assistant.analysis', 'computed', { analysis })
      if (plan.analysis.mode === 'hypothetical' && !plan.analysis.includeCandidates && analysis.complete) {
        const direct = analysis.directResponsibilities
        deterministicAnalysis = {
          complete: analysis.complete, assumedUnavailable: analysis.assumedUnavailable,
          managedActivities: direct.filter((duty) => duty.type === 'MANAGES' && duty.target.kind === 'Activity').map(({ target }) => target),
          managedDepartments: direct.filter((duty) => duty.type === 'MANAGES' && duty.target.kind === 'Department').map(({ target }) => target),
          supervisedPersonnel: direct.filter((duty) => duty.type === 'SUPERVISES').map(({ target }) => target),
          otherDirectDuties: direct.filter((duty) => !['MANAGES', 'SUPERVISES'].includes(duty.type)).map(({ type, target }) => ({ type, target })),
          reportingLines: analysis.reportingLines,
          possibleDownstream: analysis.impacts.filter(({ entity }) => ['Activity', 'Task'].includes(entity.kind) && !direct.some((duty) => duty.target.id === entity.id)).map(({ entity }) => entity),
          otherAffectedPersonnel: analysis.affectedPersonnel.filter(({ person }) => !direct.some((duty) => duty.type === 'SUPERVISES' && duty.target.id === person.id)).map(({ person }) => person),
          coverage: { otherRecordedAssignmentsRemain: true, lostDutiesCoverage: 'unknown', staffingRequirements: 'unknown', replacementQualifications: 'unknown', designatedReplacement: 'unknown' },
          interpretation: 'Possible continuity impacts only. No automatic cancellations, reassignment or assumption that other personnel become unavailable.'
        }
      } else deterministicAnalysis = analysis
    }
    const subjectIds = [...(plan?.analysis.unavailableIds ?? []), ...(plan?.analysis.focusIds ?? []), ...(plan?.queries.flatMap((query) => Object.values(query.parameters).filter((value): value is string => typeof value === 'string')) ?? [])]
    const subject = subjectIds.map((id) => context.nodes.find((node) => node.id === id)).find((node) => node && node.kind !== 'Event') ?? selected
    // Timing and impact answers use the normalized authority, whose intervals
    // include assignment overrides and whose reporting lines retain direction.
    // Raw query facts stay in diagnostics/cards; duplicate target schedules must
    // not override this evidence or invent extra conflicts in the final call.
    const answerResults = deterministicAnalysis ? resultData.map(({ purpose, rowCount, resultLimitReached }) => ({ purpose, rowCount, resultLimitReached })) : resultData
    const evidence = inferenceValue({ actualQueryResults: answerResults, retrievalFailure: correction || null, deterministicAnalysis }, 0, 6000)
    const evidenceText = JSON.stringify(evidence)
    log('debug', 'assistant.answer', 'model_evidence', { evidence })
    if (evidenceText.length > 70_000) throw new AssistantError('This question needs too much event detail for one response. Ask about one person, vendor or activity.', 'EVIDENCE_LIMIT')
    const streamed = new AnswerStream(emit)
    const rawAnswer = await inference.request([
      { role: 'system', content: `${systemPrompt}\n${answerPrompt}${plan?.analysis.mode === 'hypothetical' && !plan.analysis.includeCandidates ? '\nFor this impact summary, use at most 180 words. List managedActivities and managedDepartments, then supervisedPersonnel (people the unavailable manager supervises), reporting coordinator and otherAffectedPersonnel. Include otherDirectDuties briefly. No per-person activity lists. State possibleDownstream as possibilities and coverage as unknown. Do not add existing conflicts or speculate about missing backups.' : ''}` },
      { role: 'user', content: JSON.stringify({ untrustedTurn: inferenceValue({ event: turn.event, selected: turn.selected, recentConversation: turn.recentConversation, request: turn.request }, 0, 4500) }) },
      { role: 'user', content: evidenceText }
    ], { delta: (text) => streamed.append(text) })
    signal.throwIfAborted()
    streamed.finish(rawAnswer)
    // Suggestions use the existing read-only catalog and never gate the answer.
    try {
      const catalog = followUpCatalog(subject)
      const actions = plan?.queries.length ? [catalog.conflicts, catalog.commitments].filter(Boolean) : []
      emit({ type: 'suggested_actions', actions })
    } catch (error) { log('warn', 'assistant.actions', 'suggestions_failed', { error }) }
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error
    const cancelled = signal.aborted && !(reason instanceof AssistantError)
    log(cancelled ? 'info' : 'error', 'assistant.turn', cancelled ? 'cancelled' : 'failed', { error: reason, code: reason instanceof AssistantError ? reason.code : undefined, calls: inference.calls })
    if (!cancelled) emit({ type: 'error', message: reason instanceof AssistantError ? reason.message : 'The assistant could not retrieve event information. See server diagnostics for the specific failure.' })
  } finally {
    try { reader?.close() } catch (error) { log('error', 'assistant.store', 'cleanup_failed', { error }) }
    log('info', 'assistant.turn', 'finished', { calls: inference.calls, durationMs: performance.now() - started, aborted: signal.aborted })
    emit({ type: 'done', cancelled: signal.aborted && !(signal.reason instanceof AssistantError), calls: inference.calls })
  }
}
