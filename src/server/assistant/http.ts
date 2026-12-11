import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AssistantEvent, AssistantRequest } from '../../shared/assistant.ts'
import type { GatherDatabase } from '../database.ts'
import { log } from '../diagnostics.ts'
import { AssistantError } from './types.ts'
import { AsyncLocalStorage } from 'node:async_hooks'

let activeTurns = 0
export async function assistantStream(request: IncomingMessage, response: ServerResponse, database: GatherDatabase, eventId: string, input: AssistantRequest): Promise<void> {
  if (response.destroyed || request.aborted) return
  if (activeTurns >= 8) {
    log('warn', 'assistant.http', 'busy', { activeTurns })
    response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '15', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify({ ok: false, error: { code: 'ASSISTANT_BUSY', message: 'The assistant is busy. Try again shortly.' } }))
    return
  }
  activeTurns++
  const controller = new AbortController()
  const signal = controller.signal
  const turnTimer = setTimeout(() => controller.abort(new AssistantError('The assistant turn exceeded its maximum duration of 300 seconds.', 'TURN_TIMEOUT')), 300_000)
  const cancel = AsyncLocalStorage.bind((): void => {
    if (!signal.aborted) {
      log('info', 'assistant.http', 'client_disconnected', { eventId })
      controller.abort(new DOMException('The client stopped the response.', 'AbortError'))
    }
  })
  response.on('close', cancel)
  request.on('aborted', cancel)
  let completed = false
  let calls = 0
  const emit = (event: AssistantEvent): void => {
    if (completed) return
    if (event.type === 'done') { completed = true; calls = event.calls }
    if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(event)}\n`)
  }
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const started = performance.now()
  log('info', 'assistant.http', 'stream_started', { activeTurns, eventId })
  try {
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' })
    response.flushHeaders()
    heartbeat = setInterval(() => { if (!response.destroyed && !response.writableEnded) response.write('\n') }, 15_000)
    const { runAssistant } = await import('./agent.ts')
    signal.throwIfAborted()
    await runAssistant(database, eventId, input, signal, emit)
  } catch (error) {
    log('error', 'assistant.http', 'stream_failed', { error, reason: signal.aborted ? signal.reason : undefined })
    const cancelled = signal.aborted && !(signal.reason instanceof AssistantError)
    if (!cancelled) emit({ type: 'error', message: signal.reason instanceof AssistantError ? signal.reason.message : 'The assistant backend failed. See server diagnostics for the specific configuration or transport error.' })
    emit({ type: 'done', cancelled, calls })
  } finally {
    clearTimeout(turnTimer)
    clearInterval(heartbeat)
    response.removeListener('close', cancel)
    request.removeListener('aborted', cancel)
    activeTurns--
    log('info', 'assistant.http', 'stream_closed', { durationMs: performance.now() - started, aborted: signal.aborted, activeTurns, calls })
    if (!response.destroyed && !response.writableEnded) response.end()
  }
}
