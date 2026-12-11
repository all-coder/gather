import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { randomUUID } from 'node:crypto'
import type { AssistantQuery, AssistantRequest, SuggestedAction } from '../../shared/assistant.ts'
import type { GatherDatabase } from '../database.ts'
import { analyzeEvent } from './analysis.ts'
import { followUpCatalog } from './actions.ts'
import { inferenceValue, skillContext, turnContext } from './context.ts'
import { validateReadQuery } from './cypher.ts'
import { TurnInference, requireNvidia } from './nvidia.ts'
import { answerPrompt, planningPrompt, systemPrompt } from './prompts.ts'
import { databaseSchema } from './schema.ts'
import { AnswerStream } from './response.ts'
import { AssistantError, queryPlanSchema, type Emit } from './types.ts'

export async function runAssistant(database: GatherDatabase, eventId: string, request: AssistantRequest, signal: AbortSignal, emit: Emit): Promise<void> {
  const inference = new TurnInference(signal, emit)
  const resultData: unknown[] = []
  try {
    requireNvidia()
    const skill = await skillContext()
    signal.throwIfAborted()
    emit({ type: 'status', message: 'Reading event context…' })
    const context = database.assistantContext(eventId)
    for (const trace of context.traces) emit({ type: 'cypher_result', ...trace })
    const related = database.assistantRelationships(eventId)
    emit({ type: 'cypher_result', ...related.trace })
    if (!context.complete || !related.complete) throw new AssistantError('This event exceeds the assistant analysis cap (300 entities / 1200 relationships). Use a smaller event context.')
    const selected = context.nodes.find((node) => node.id === request.selectedId)
    if (request.selectedId && !selected) throw new AssistantError('The selected entity was not found in this event context. Select an event entity and retry.')
    const turn = turnContext(context.event, selected, context.nodes, request)
    const base: ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify({ referenceContext: { relateSkill: skill, databaseSchema }, untrustedTurn: inferenceValue(turn, 0, 4500), directoryComplete: context.complete }) }
    ]
    let plan: ReturnType<typeof queryPlanSchema.parse> | undefined
    let correction = ''
    let previousPlan = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      const raw = await inference.request([...base, { role: 'user', content: planningPrompt }, ...(correction ? [{ role: 'user' as const, content: JSON.stringify(inferenceValue({ correction, previousPlan, instruction: 'Correct the plan once. The next call is reserved for the answer.' }, 0, 12000)) }] : [])], { json: true })
      try {
        plan = queryPlanSchema.parse(JSON.parse(raw))
        for (const query of plan.queries) validateReadQuery(query, eventId)
        for (const query of plan.queries) {
          signal.throwIfAborted()
          const safe = validateReadQuery(query, eventId)
          const id = randomUUID()
          emit({ type: 'status', message: 'Checking recorded event relationships…' })
          emit({ type: 'cypher_started', id, purpose: safe.purpose, query: safe.cypher, parameters: inferenceValue(safe.parameters) as Record<string, unknown> })
          let trace: AssistantQuery
          try { trace = database.runAssistantQuery(eventId, query) }
          catch (error) {
            emit({ type: 'cypher_error', id, purpose: safe.purpose, query: safe.cypher, parameters: inferenceValue(safe.parameters) as Record<string, unknown>, message: 'RelateDB could not validate or complete this read. No modifying statement was submitted.' })
            throw error
          }
          emit({ type: 'cypher_result', ...trace, id })
          resultData.push({ purpose: trace.purpose, rowCount: trace.rowCount, resultLimitReached: trace.limited, previewTruncated: trace.previewTruncated, results: trace.results })
        }
        correction = ''
        break
      } catch (error) {
        signal.throwIfAborted()
        correction = error instanceof AssistantError ? error.message : 'The query structure, syntax or execution was rejected. Use only the documented subset and parameters.'
        previousPlan = raw.slice(0, 12000)
        plan = undefined
        if (attempt === 0) emit({ type: 'status', message: 'Adjusting the event query…' })
      }
    }
    signal.throwIfAborted()
    let deterministicAnalysis: unknown = null
    if (plan && plan.analysis.mode !== 'none') {
      emit({ type: 'status', message: 'Checking timings and recorded availability…' })
      deterministicAnalysis = analyzeEvent(context.nodes, related.relationships, context.complete && related.complete, plan.analysis, request.selectedId)
    }
    const subjectIds = [...(plan?.analysis.unavailableIds ?? []), ...(plan?.analysis.focusIds ?? []), ...(plan?.queries.flatMap((query) => Object.values(query.parameters).filter((value): value is string => typeof value === 'string')) ?? [])]
    const subject = subjectIds.map((id) => context.nodes.find((node) => node.id === id)).find((node) => node && node.kind !== 'Event') ?? selected
    const catalog = followUpCatalog(subject)
    const streamed = new AnswerStream(emit)
    const evidence = inferenceValue({ actualQueryResults: resultData, retrievalFailure: correction || null, deterministicAnalysis, followUpCatalog: catalog })
    const evidenceText = JSON.stringify(evidence)
    if (evidenceText.length > 70_000) throw new AssistantError('This question needs too much event detail for one response. Ask about one person, vendor or activity.')
    const rawAnswer = await inference.request([...base, { role: 'user', content: answerPrompt }, { role: 'user', content: evidenceText }], { json: true, delta: (text) => streamed.append(text) })
    const output = streamed.finish(rawAnswer)
    let actions: SuggestedAction[] = [...new Set(output.actions)].filter((id) => Object.hasOwn(catalog, id)).map((id) => catalog[id]).slice(0, 3)
    if (!actions.length && plan && plan.queries.length) actions = [catalog.conflicts, catalog.commitments].filter(Boolean)
    emit({ type: 'suggested_actions', actions })
  } catch (error) {
    if (!signal.aborted) emit({ type: 'error', message: error instanceof AssistantError ? error.message : 'The assistant could not retrieve safe event information. Check the backend configuration and narrow the question.' })
  } finally {
    emit({ type: 'done', cancelled: signal.aborted, calls: inference.calls })
  }
}
