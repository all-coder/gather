import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { randomUUID } from 'node:crypto'
import type { AssistantRequest } from '../../shared/assistant.ts'
import type { GatherDatabase } from '../database.ts'
import { log, registerDiagnosticNames } from '../diagnostics.ts'
import { analyzeEvent } from './analysis.ts'
import { followUpCatalog } from './actions.ts'
import { inferenceValue, skillContext, turnContext, operationalFacts } from './context.ts'
import { validateReadQuery } from './cypher.ts'
import { TurnInference, requireNvidia } from './nvidia.ts'
import { groundingPrompt, planningPrompt, systemPrompt, answerPrompt } from './prompts.ts'
import { databaseSchema, storedEventSchema } from './schema.ts'
import { classifyRead, createEventReader } from './store.ts'
import { AnswerStream } from './response.ts'
import { AssistantError, maxReadQueries, queryPlanSchema, type Emit } from './types.ts'
import { allNodes, type Dataset } from '../../shared/schema.ts'
import { agentState, acceptInteraction, stateContext } from './state.ts'
import { agentToolSchema, executeTool, confirmOperation, toolContracts, retrievalToolContracts, readToolContracts } from './tools.ts'
import { fingerprint } from './operations.ts'
import { readKey } from './read-key.ts'
import { relevantFacts } from './relevant-facts.ts'
import { estimateTokens } from './model-context.ts'
import { parseEnvelope } from './envelope.ts'
import { validatePlanEvidence, validateRetrievedCoverage } from './plan.ts'

export async function runAssistant(database: GatherDatabase, eventId: string, request: AssistantRequest, signal: AbortSignal, emit: Emit): Promise<void> {
  const inference = new TurnInference(signal, emit)
  const resultData: { purpose: string; rowCount: number; resultLimitReached: boolean; results: Record<string, unknown>[] }[] = []
  const started = performance.now()
  const state = agentState(database.sessionId, eventId, request.conversationId)
  if (state.busy) { emit({ type: 'error', message: 'This conversation already has an active turn.' }); emit({ type: 'done', cancelled: false, calls: 0 }); return }
  state.busy = true
  const toolEvidence: unknown[] = []
  let savedAnswer = ''
  let continuationNeeded = false
  let reader: ReturnType<typeof createEventReader> | undefined
  log('info', 'assistant.turn', 'started', { eventId, selectedId: request.selectedId, conversationId: state.conversationId, sessionId: state.sessionId })
  log('debug', 'assistant.turn', 'fallback_queries', { used: false, reason: 'No fallback query plan exists; context reads and generated queries are logged separately.' })
  try {
    emit({ type: 'agent_session', sessionId: database.sessionId })
    for (const output of state.outputs.values()) if (output.status !== 'pending') emit({ type: 'interaction_status', id: output.id, status: output.status, values: output.submittedValues })
    if (request.interaction) {
      const output = acceptInteraction(state, request.interaction)
      if (request.interaction.action !== 'submit') {
        signal.throwIfAborted()
        confirmOperation(database, state, output, request.interaction.action, emit)
        return
      }
      emit({ type: 'interaction_status', id: output.id, status: 'submitted', values: output.submittedValues })
    }
    if (!state.objective) state.objective = request.history.find((entry) => entry.role === 'user')?.content ?? request.prompt
    if (state.objectiveCompleted) { state.objective = request.prompt; state.objectiveCompleted = false }
    if (request.selectedId && !state.focusedIds.includes(request.selectedId)) state.focusedIds.push(request.selectedId)
    if (!state.userProvided.includes(request.prompt)) state.userProvided.push(request.prompt)
    if (!state.turns.length && request.history.length) {
      state.turns.push(...request.history.map(({ role, content }) => ({ role, content })))
      for (const entry of request.history) if (entry.role === 'user' && !state.userProvided.includes(entry.content)) state.userProvided.push(entry.content)
    }
    state.turns.push({ role: 'user', content: request.prompt })
    state.turns = state.turns.slice(-160)
    requireNvidia()
    const skill = await skillContext()
    signal.throwIfAborted()
    emit({ type: 'status', message: 'Reading event context…' })
    const context = database.assistantContext(eventId)
    registerDiagnosticNames(context.nodes)
    for (const trace of context.traces) emit({ type: 'cypher_result', ...trace })
    if (!context.complete) throw new AssistantError('This event exceeds the assistant context cap of 300 entities. Use a smaller event context.', 'CONTEXT_LIMIT')
    const related = database.assistantRelationships(eventId)
    emit({ type: 'cypher_result', ...related.trace })
    if (!related.complete) throw new AssistantError('This event exceeds the assistant cap of 1200 relationships.', 'CONTEXT_LIMIT')
    const data: Dataset = { events: [context.event], nodes: context.nodes.filter((node) => node.kind !== 'Event'), relationships: related.relationships }
    reader = createEventReader(allNodes(data), related.relationships)
    state.retrieval.refresh(fingerprint(data))
    for (const entry of state.turns) state.retrieval.add('message', `${entry.role}: ${entry.content}`, context.nodes)
    const readCache = new Map<string, Record<string, unknown>[]>()
    const runRead = (query: Parameters<typeof database.runAssistantQuery>[1]) => {
      signal.throwIfAborted()
      const safe = validateReadQuery(query, eventId), key = readKey(safe)
      const cached = readCache.get(key)
      if (cached) { log('info', 'assistant.database', 'equivalent_read_reused', { key, purpose: safe.purpose, rows: cached.length }); return cached }
      const id = randomUUID()
      emit({ type: 'cypher_started', id, purpose: safe.purpose, query: safe.cypher, parameters: inferenceValue(safe.parameters) as Record<string, unknown> })
      try {
        const { trace, results } = database.runAssistantQuery(eventId, query, reader!.connection)
        emit({ type: 'cypher_result', ...trace, id })
        readCache.set(key, results)
        resultData.push({ purpose: trace.purpose, rowCount: trace.rowCount, resultLimitReached: trace.limited, results })
        const summary = { purpose: trace.purpose, rowCount: trace.rowCount, incomplete: trace.limited || results.length > 8, results: results.slice(0,8) }
        state.retrieval.add('query', JSON.stringify(summary), context.nodes)
        return results
      } catch (error) {
        emit({ type: 'cypher_error', id, purpose: safe.purpose, query: safe.cypher, parameters: inferenceValue(safe.parameters) as Record<string, unknown>, message: error instanceof AssistantError ? error.message : 'RelateDB could not complete this read. See server diagnostics.' })
        throw error
      }
    }
    const toolContext = { database, state, data, emit, evidence: toolEvidence, query: (query: Parameters<typeof database.runAssistantQuery>[1]) => {
      return runRead(query)
    } }
    const selected = context.nodes.find((node) => node.id === request.selectedId)
    if (request.selectedId && !selected) throw new AssistantError('The selected entity was not found in this event context. Select an event entity and retry.')
    const turn = turnContext(context.event, selected, context.nodes, request)
    const { metrics: retrievalMetrics, ...conversationContext } = state.retrieval.select(state, request.prompt, context.nodes, request.selectedId)
    const currentOperationalFacts = relevantFacts(data, state, {})
    const base: ChatCompletionMessageParam[] = [
      { role: 'system', content: `${groundingPrompt}\n${databaseSchema}\n${planningPrompt}\n${retrievalToolContracts}` },
      { role: 'user', content: JSON.stringify({ referenceContext: { relateSkill: skill, storedEventSchema: storedEventSchema(allNodes(data), related.relationships) }, authoritativeState: stateContext(state), currentOperationalFacts, backendConversation: conversationContext, untrustedTurn: inferenceValue(turn, 0, 4500), directoryComplete: context.complete }) }
    ]
    const legacyConversation = state.turns.slice(-24).map((entry) => ({ ...entry, content: entry.content.slice(0, entry.role === 'user' ? 4000 : 2400) }))
    const compareContext = (stage: string, messages: ChatCompletionMessageParam[]): void => {
      const legacy = messages.map((message) => {
        if (message.role === 'system') return stage === 'answer' ? { ...message, content: `${message.content}\n${databaseSchema}` } : message
        if (typeof message.content !== 'string') return message
        try {
          const payload = JSON.parse(message.content) as Record<string, unknown>
          if (stage === 'planning') delete payload.currentOperationalFacts
          if ('backendConversation' in payload) payload.backendConversation = legacyConversation
          if ('actualOperationalFacts' in payload) payload.actualOperationalFacts = operationalFacts(allNodes(data), data.relationships)
          return { ...message, content: JSON.stringify(payload) }
        } catch { return message }
      })
      log('info', 'assistant.context', 'local_comparison', { stage, previousEstimatedInputTokens: estimateTokens(legacy), selectedEstimatedInputTokens: estimateTokens(messages), historyMessagesConsidered: state.turns.length, queryResultsConsidered: resultData.length, ...retrievalMetrics, earlierSelectionsRetained: state.facts.length, completedChangesRetained: state.completed.length, mandatoryStateRetained: true })
    }
    compareContext('planning', base)
    let plan: ReturnType<typeof queryPlanSchema.parse> | undefined
    let correction = ''
    let previousPlan = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      const raw = await inference.request([...base, ...(correction ? [{ role: 'user' as const, content: JSON.stringify(inferenceValue({ correction, previousPlan, actualQueryResults: resultData, instruction: 'Correct this query plan once. Preserve ALL requested entity categories and properties; if over the query budget, combine related reads rather than dropping a requested category. Recheck every relationship direction, bound variable and property against the schema. Empty results may be genuine; do not broaden to an event-wide query. The next call is reserved for the answer.' }, 0, 12000)) }] : [])], { json: true })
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
        validatePlanEvidence(plan, currentOperationalFacts, { resultData, toolEvidence, eventRecord: context.event, directory: turn.directory })
        // Validate the entire plan before submitting any of its queries.
        const queryFailures: string[] = []
        reader.connection.setStatementTimeout(5000)
        for (const query of plan.queries) {
          signal.throwIfAborted()
          try {
            const safe = validateReadQuery(query, eventId)
            classifyRead(reader.connection, safe.cypher, safe.parameters)
          } catch (error) {
            const diagnostic = error instanceof Error ? error.message : 'Native read validation failed'
            queryFailures.push(`${query.purpose}: ${diagnostic}`)
            log('warn', 'assistant.plan', 'query_preflight_rejected', { query, error })
            emit({ type: 'cypher_error', id: randomUUID(), purpose: query.purpose, query: query.cypher, parameters: query.parameters, message: `Read rejected before execution: ${diagnostic}` })
          }
        }
        if (queryFailures.length) throw new AssistantError(`Correct all rejected reads together: ${queryFailures.join('\n')}`, 'PLAN_QUERY')
        // A correction may return only changed queries. Earlier successful
        // reads remain real evidence; never discard them with the old plan.
        for (const query of plan.queries) {
          emit({ type: 'status', message: 'Checking recorded event relationships…' })
          runRead(query)
        }
        for (const input of plan.tools) {
          const tool = agentToolSchema.parse(input)
          if (!['find_availability', 'check_conflicts'].includes(tool.tool)) throw new AssistantError('Planning tools are retrieval-only; request interactions and proposals in the final phase.', 'TOOL_PHASE')
          executeTool(toolContext, tool)
        }
        validateRetrievedCoverage(plan, { resultData, toolEvidence, eventRecord: context.event, directory: turn.directory }, currentOperationalFacts)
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
    if (!plan) throw new AssistantError(`Query planning failed after its bounded correction. No answer was inferred from missing evidence. ${correction.slice(0,1500)}`, 'PLAN_FAILED')
    // A submitted decision continues the retained operation even when its short
    // label looks like an information request to the planning model.
    if (request.interaction?.action === 'submit') plan.responseMode = 'operation'
    let deterministicAnalysis: unknown = null
    if (plan && plan.analysis.mode !== 'none') {
      emit({ type: 'status', message: 'Checking timings and recorded availability…' })
      signal.throwIfAborted()
      const analysis = analyzeEvent(context.nodes, related.relationships, context.complete && related.complete, plan.analysis, request.selectedId)
      if (analysis.complete && plan.analysis.mode === 'hypothetical') state.assumedUnavailableIds = [...plan.analysis.unavailableIds]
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
    // Preserve all non-timing query facts as well. Timing analysis must not
    // erase retrieved responsibilities, contacts or relationship properties.
    const hasToolAnalysis = toolEvidence.some((item) => (item as { tool?: string }).tool === 'check_conflicts')
    const evidence = inferenceValue({ actualQueryResults: resultData, retrieval: plan.retrieval, retrievalFailure: correction || null, deterministicAnalysis: hasToolAnalysis ? null : deterministicAnalysis, toolEvidence }, 0, 6000)
    const evidenceText = JSON.stringify(evidence)
    log('debug', 'assistant.answer', 'model_evidence', { evidence })
    const responseInstructions = `Return ONLY JSON {"message":"concise conversational Markdown", "tools":[]}.
For information retrieval, return a complete concise Markdown answer with tools:[]; no interactive component is required. Include every requested person, responsibility, timing and available contact when asked; completeness takes precedence over the usual 180-word target. Distinguish absent stored fields from facts not retrieved. For a pending operational question or proposal keep message under 90 words. Do not repeat options or details shown in selection/confirmation/draft components. Never state that proposed changes completed. Use a neutral direct answer rather than describing internal query plans. Action planning may use actualOperationalFacts alongside query results; deterministic timing remains authoritative. If a tool fails, do not describe that proposal as ready. Return only valid tool contracts, no arbitrary components.
The tools array contains the documented tool contracts, at most 12 calls. For action requests use request_input when information/choices are missing, propose_changes when decisions are sufficient, draft_email for drafts, focus_graph for navigation. You may use query_graph/find_availability/check_conflicts now only if further evidence is essential; a follow-up turn may be needed to reason from new results. Never claim writes executed. A confirmation card is generated exclusively by propose_changes. Do not return another query plan or arbitrary components. Respect existing selections and completed changes. Use deterministic tool results for time slot options. Include delegation choices for optional assignments. If retrieving additional evidence, ask the user to continue without claiming a proposal is ready.`
    const information = plan.responseMode === 'information'
    const responsePrompt = information
      ? `${groundingPrompt}\n${answerPrompt}\n${readToolContracts}\nReturn ONLY JSON {"message":"complete concise Markdown answer","tools":[]}. Tools are optional. Complete all requested details; completeness takes precedence over the usual length target. Use additional reads only for actual evidence gaps. Never infer database absence from omitted properties. When retrieval.mode is unnecessary, respond conversationally without asserting database facts.`
      : plan.responseMode === 'interactive'
        ? `${systemPrompt}\n${toolContracts}\nReturn ONLY JSON {"message":"one brief sentence","tools":[one immediate request_input OR propose_changes call]}. Present ONLY the immediate necessary decision using actual evidence; if all essential choices are supplied, propose the complete change using the exact dynamic Cypher contract above. Use successful deterministic slot values for time choices. Never offer speculative slots or available managers. Do not enumerate future decisions.`
        : `${systemPrompt}\n${toolContracts}\n${responseInstructions}`
    const messages: ChatCompletionMessageParam[] = [
      { role: 'system', content: responsePrompt },
      { role: 'user', content: JSON.stringify({ untrustedTurn: { ...turn, directory: undefined }, backendConversation: conversationContext, authoritativeState: stateContext(state), eventRecord: context.event, actualOperationalFacts: information ? plan.retrieval?.mode === 'reuse' ? { ...currentOperationalFacts, reusedIdentities: turn.directory.filter((node) => plan!.retrieval!.nodeIds.includes(node.id)) } : undefined : relevantFacts(data, state, { resultData, toolEvidence, deterministicAnalysis }), storedEventSchema: storedEventSchema(allNodes(data), data.relationships) }) },
      { role: 'user', content: evidenceText }
    ]
    compareContext('answer', messages)
    let responseRaw = await inference.request(messages, { json: true })
    const seenResponses = new Set<string>()
    for (;;) {
      if (seenResponses.has(responseRaw)) { emit({ type: 'error', message: 'The model repeated the same rejected response. No further correction was attempted.' }); break }
      seenResponses.add(responseRaw)
      let failure = ''
      let reviewRetrievedData = false
      let decoded: ReturnType<typeof parseEnvelope> | undefined
      try { decoded = parseEnvelope(responseRaw); log('debug', 'assistant.response', 'parsed', { decoded }) }
      catch (error) { failure = `Response envelope could not be decoded: ${error instanceof Error ? error.message : 'invalid JSON object'}`; log('warn', 'assistant.response', 'validation_failed', { error, calls: inference.calls }) }
      if (decoded) {
        for (const rejection of decoded.rejected) {
          log('warn', 'assistant.response', 'component_rejected', rejection)
          const rejectedInput = rejection.input as { tool?: string } | null
          if (rejection.required || !information && rejectedInput?.tool === 'request_input') failure += `${rejection.diagnostic} `
        }
        for (const input of decoded.deferred) log('info', 'assistant.response', 'decision_deferred', { input, reason: 'Only the immediate decision is presented; later decisions are regenerated from retained selections.' })
        let contentFailure = decoded.contentFailure
        if (!decoded.message.trim() && !decoded.tools.length) contentFailure ||= 'Return conversational content or a valid immediate tool component.'
        if (!information && /\b(?:(?:I've|I have|we have|successfully) (?:created|updated|reassigned|assigned|committed)|(?:has|have|is|are) (?:now |been )?(?:reassigned|assigned|updated|transferred|committed))/i.test(decoded.message)) contentFailure = 'This inference turn has not committed changes. Describe selected or proposed changes as awaiting explicit confirmation.'
        if (!contentFailure) savedAnswer = decoded.message
        else { savedAnswer = ''; log('warn', 'assistant.response', 'content_rejected', { diagnostic: contentFailure, message: decoded.message }) }
        let readTools = 0
        const proposalsBefore = new Set(state.operations.keys())
        const outputsBefore = state.outputs.size
        const proposalCount = decoded.tools.filter((tool) => tool.tool === 'propose_changes').length
        for (const input of decoded.tools) {
          signal.throwIfAborted()
          try {
            const tool = agentToolSchema.parse(input)
            if (tool.tool === 'propose_changes' && failure) continue
            if (tool.tool === 'query_graph' && ++readTools > maxReadQueries) throw new AssistantError(`At most ${maxReadQueries} generated reads per phase.`, 'QUERY_LIMIT')
            executeTool(toolContext, tool)
            if (['query_graph', 'check_conflicts', 'find_availability'].includes(tool.tool)) reviewRetrievedData = true
          } catch (error) {
            const diagnostic = error instanceof Error ? error.message : 'Tool validation failed'
            if (['propose_changes', 'query_graph', 'find_availability', 'check_conflicts'].includes(input.tool) || !information && input.tool === 'request_input') failure += `${diagnostic} `
            log('warn', 'assistant.tools', 'rejected', { error, input })
            toolEvidence.push({ failedTool: input, diagnostic })
            const rejected = agentToolSchema.safeParse(input)
            if (rejected.success && rejected.data.tool === 'propose_changes') for (const query of rejected.data.queries) emit({ type: 'cypher_error', id: randomUUID(), purpose: query.purpose, query: query.cypher, parameters: query.parameters, message: `Proposed write was rejected and was not committed: ${diagnostic}`, mode: 'write', state: 'rejected' })
          }
        }
        if (contentFailure && state.outputs.size === outputsBefore && !reviewRetrievedData) failure += `Content validation: ${contentFailure} `
        if (!failure && plan.responseMode === 'interactive' && !reviewRetrievedData && ![...state.outputs.values()].some((output) => output.status === 'pending' && ['input','selection','confirmation'].includes(output.type))) {
          // A prose-only operational question is still usable. Present its first
          // question as one text input; subsequent decisions follow retained state.
          const question = decoded.message.match(/(?:^|[.!?\n])\s*([^.!?\n]*\?)/)?.[1]?.replace(/^[\s\d.*#)-]+/, '').trim().slice(0,240)
          if (question && !contentFailure) {
            executeTool(toolContext, { tool: 'request_input', output: { type: 'input', id: randomUUID(), title: question, status: 'pending', fields: [{ key: 'response', label: 'Your answer', kind: 'text', required: true }] } })
            savedAnswer = question
          } else failure += 'No actionable decision or proposal exists. Call propose_changes for the decided scope, or request_input for an essential missing decision. '
        }
        if (!failure && request.interaction?.action === 'submit' && !reviewRetrievedData && state.outputs.size === outputsBefore) failure += 'A retained selection is not a database change. Generate its validated propose_changes confirmation, or request essential missing input. Leave undecided responsibilities pending. '
        const pending = [...state.operations.values()].some((operation) => operation.status === 'pending')
        if (!information && !pending && /\bproposal\s+(?:is\s+)?ready|\bready for (?:your )?confirmation|\breply\s+[*"\\]*confirm\b/i.test(savedAnswer)) {
          savedAnswer = ''
          failure += 'No reviewable proposal exists. Call propose_changes with one complete atomic proposal; prose cannot create a confirmation. '
        }
        if (failure) for (const [id, op] of state.operations) if (!proposalsBefore.has(id) && op.status === 'pending') {
          op.status = 'failed'
          for (const output of state.outputs.values()) if (output.type === 'confirmation' && output.operationId === id) { output.status = 'failed'; emit({ type: 'interaction_status', id: output.id, status: 'failed' }) }
        }
        reviewRetrievedData &&= !failure && proposalCount === 0 && state.outputs.size === outputsBefore
        if (failure) savedAnswer = ''
        if (failure && inference.calls >= 3) emit({ type: 'error', message: `Response content or required tools failed validation; no rejected mutation was committed. ${failure.slice(0,1500)}` })
      }
      if (failure && !decoded && inference.calls >= 3) emit({ type: 'error', message: failure.slice(0,1500) })
      if (reviewRetrievedData && inference.calls < 3) {
        savedAnswer = ''
        const recentEvidence = toolEvidence.slice(-4).map((item) => {
          const text = JSON.stringify(item)
          return text.length <= 12000 ? item : { resultPreview: text.slice(0,12000), truncated: true, note: 'Preview is incomplete; actualOperationalFacts remains authoritative. A partial result cannot establish absence.' }
        })
        emit({ type: 'status', message: 'Reviewing retrieved operational data…' })
        responseRaw = await inference.request([...messages, { role: 'user', content: JSON.stringify({ additionalToolResults: recentEvidence, authoritativeState: stateContext(state), instruction: 'The requested retrieval tools have now run. Answer factual questions directly, or present the next necessary operational decision or one complete proposal. Return the same message/tools contract. This is the final inference request for this turn.' }) }], { json: true })
        continue
      }
      if (reviewRetrievedData && inference.calls >= 3) {
        continuationNeeded = true
        savedAnswer = 'The supporting records are checked. Continue with the retained choices to review the next decision or proposed changes.'
      }
      if (!failure || inference.calls >= 3) break
      log('info', 'assistant.response', 'correction_requested', { failure, calls: inference.calls, remainingCalls: 3 - inference.calls })
      responseRaw = await inference.request([...messages, { role: 'system', content: `Correction contracts for required agent tools:\n${information ? readToolContracts : toolContracts}` }, { role: 'user', content: JSON.stringify({ validationFailure: failure.slice(0,8000), previousResponse: responseRaw.slice(0,48000), authoritativeState: stateContext(state), instruction: information ? 'Correct the identified content or read tools once using the exact diagnostics and retained actual evidence. Return a grounded answer in the shared message/tools envelope. Interactive components and mutation proposals are not required for factual answers.' : 'Correct the identified content or required tools once using the exact diagnostics and retained actual evidence. Return one COMPLETE atomic mutation proposal if a proposal failed; no partial proposal remains valid. propose_changes uses queries:[{purpose,cypher,parameters}] and/or transfers, NEVER proposal/operations/create_node objects. Retain successful non-mutating outputs. Return the same message/tools contract and never claim a failed proposal committed.' }) }], { json: true })
    }
    if (savedAnswer.trim()) {
      const streamed = new AnswerStream(emit)
      streamed.append(savedAnswer); streamed.finish(savedAnswer)
      state.turns.push({ role: 'assistant', content: savedAnswer })
      state.retrieval.add('message', `assistant: ${savedAnswer}`, context.nodes)
    }
    // Suggestions use the existing read-only catalog and never gate the answer.
    try {
      const catalog = followUpCatalog(subject)
      const pending = [...state.outputs.values()].some((output) => output.status === 'pending' && ['input', 'selection', 'confirmation'].includes(output.type))
      const actions = continuationNeeded ? [{ label: 'Continue this operation', prompt: 'Continue with the verified records and our retained decisions. Present the next necessary decision or a complete proposal for review and confirmation.' }] : savedAnswer && !pending && state.completed.length && plan?.queries.length ? [catalog.conflicts, catalog.commitments].filter(Boolean) : []
      emit({ type: 'suggested_actions', actions })
    } catch (error) { log('warn', 'assistant.actions', 'suggestions_failed', { error }) }
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error
    const cancelled = signal.aborted && !(reason instanceof AssistantError)
    log(cancelled ? 'info' : 'error', 'assistant.turn', cancelled ? 'cancelled' : 'failed', { error: reason, code: reason instanceof AssistantError ? reason.code : undefined, calls: inference.calls })
    if (!cancelled) emit({ type: 'error', message: reason instanceof AssistantError ? reason.message : 'The assistant could not retrieve event information. See server diagnostics for the specific failure.' })
  } finally {
    try { reader?.close() } catch (error) { log('error', 'assistant.store', 'cleanup_failed', { error }) }
    state.busy = false
    log('info', 'assistant.turn', 'finished', { calls: inference.calls, durationMs: performance.now() - started, aborted: signal.aborted })
    emit({ type: 'done', cancelled: signal.aborted && !(signal.reason instanceof AssistantError), calls: inference.calls })
  }
}
