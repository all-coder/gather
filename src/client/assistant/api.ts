import { assistantEventSchema } from '../../shared/assistant'
import type { AssistantEvent, AssistantRequest } from '../../shared/assistant'

export async function streamAssistant(eventId: string, input: AssistantRequest, signal: AbortSignal, receive: (event: AssistantEvent) => void): Promise<void> {
  const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/assistant`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(input), signal
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null
    throw new Error(body?.error?.message ?? 'The assistant could not reach Gather. Check the server and try again.')
  }
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) throw new Error('The server did not return an assistant stream.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let done = false
  const line = (value: string): void => {
    if (!value.trim()) return
    const event = assistantEventSchema.parse(JSON.parse(value))
    if (done) throw new Error('Unexpected assistant event after completion.')
    if (event.type === 'done') done = true
    receive(event)
  }
  try {
    for (;;) {
      const chunk = await reader.read()
      buffer += decoder.decode(chunk.value, { stream: !chunk.done })
      if (buffer.length > 1_000_000) throw new Error('The assistant response is too large.')
      let at: number
      while ((at = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, at)); buffer = buffer.slice(at + 1) }
      if (chunk.done) break
    }
    if (buffer.trim()) line(buffer)
    if (!done) throw new Error('The assistant connection ended before the response finished.')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
