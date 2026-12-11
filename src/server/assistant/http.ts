import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AssistantEvent, AssistantRequest } from '../../shared/assistant.ts'
import type { GatherDatabase } from '../database.ts'

let activeTurns = 0
export async function assistantStream(request: IncomingMessage, response: ServerResponse, database: GatherDatabase, eventId: string, input: AssistantRequest): Promise<void> {
  if (response.destroyed || request.aborted) return
  if (activeTurns >= 8) {
    response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '15', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify({ ok: false, error: { code: 'ASSISTANT_BUSY', message: 'The assistant is busy. Try again shortly.' } }))
    return
  }
  activeTurns++
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)])
  const cancel = (): void => controller.abort()
  response.on('close', cancel)
  request.on('aborted', cancel)
  const emit = (event: AssistantEvent): void => { if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(event)}\n`) }
  let heartbeat: ReturnType<typeof setInterval> | undefined
  try {
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' })
    response.flushHeaders()
    heartbeat = setInterval(() => { if (!response.destroyed && !response.writableEnded) response.write('\n') }, 15_000)
    const { runAssistant } = await import('./agent.ts')
    await runAssistant(database, eventId, input, signal, emit)
  } catch {
    emit({ type: 'error', message: 'The assistant backend could not load. Install the required openai package and check the server configuration.' })
    emit({ type: 'done', cancelled: signal.aborted, calls: 0 })
  } finally {
    clearInterval(heartbeat)
    controller.abort()
    response.removeListener('close', cancel)
    request.removeListener('aborted', cancel)
    activeTurns--
    if (!response.destroyed && !response.writableEnded) response.end()
  }
}
