import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { inferenceLimiter } from './rate-limiter.ts'
import { AssistantError, type Emit } from './types.ts'

const model = 'nvidia/nemotron-3.5-lightning-30b-a3b'
let client: OpenAI | undefined
function api(): OpenAI {
  if (!process.env.NVIDIA_NIM_API_KEY?.trim()) throw new AssistantError('Set NVIDIA_NIM_API_KEY in the backend .env file, then restart Gather.')
  client ??= new OpenAI({ apiKey: process.env.NVIDIA_NIM_API_KEY.trim(), baseURL: 'https://integrate.api.nvidia.com/v1', maxRetries: 0, timeout: 45_000 })
  return client
}
export function requireNvidia(): void { api() }

function retryAfter(error: OpenAI.APIError): number {
  const raw = error.headers?.get('retry-after')
  if (!raw) return 60_000
  const seconds = Number(raw)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now()
  return Number.isFinite(delay) ? Math.max(1000, delay) : 60_000
}

export class TurnInference {
  calls = 0
  private readonly signal: AbortSignal
  private readonly emit: Emit
  constructor(signal: AbortSignal, emit: Emit) { this.signal = signal; this.emit = emit }

  async request(messages: ChatCompletionMessageParam[], options: { json?: boolean; delta?: (text: string) => void } = {}): Promise<string> {
    this.signal.throwIfAborted()
    if (this.calls >= 3) throw new AssistantError('This turn reached its inference limit. Please ask a focused follow-up.')
    const sdk = api()
    try {
      const body = {
        model, messages, temperature: 0.2, max_tokens: options.delta ? 1000 : 1800,
        ...(options.json ? { response_format: { type: 'json_object' as const } } : {}),
        chat_template_kwargs: { enable_thinking: false }
      }
      const start = <T>(request: () => PromiseLike<T>): Promise<T> => inferenceLimiter.run(this.signal, () => this.emit({ type: 'status', message: 'Waiting for NVIDIA capacity…', queued: true }), () => {
        this.signal.throwIfAborted()
        if (this.calls >= 3) throw new AssistantError('This turn reached its inference limit.')
        this.calls++
        this.emit({ type: 'status', message: options.delta ? 'Writing an answer…' : 'Preparing event queries…', queued: false })
        return request()
      })
      if (!options.delta) {
        const response = await start(() => sdk.chat.completions.create({ ...body, stream: false }, { signal: this.signal }))
        const choice = response.choices[0]
        if (choice?.finish_reason === 'length') throw new AssistantError('NVIDIA returned an incomplete query plan. Please narrow the question.')
        return choice?.message.content ?? ''
      }
      let deadline = this.signal
      const stream = await start(() => {
        deadline = AbortSignal.any([this.signal, AbortSignal.timeout(60_000)])
        return sdk.chat.completions.create({ ...body, stream: true }, { signal: deadline })
      })
      let content = ''
      let inReasoning = false
      let pending = ''
      const flush = (final = false): void => {
        while (pending) {
          const tag = inReasoning ? '</think>' : '<think>'
          const at = pending.indexOf(tag)
          if (at >= 0) {
            if (!inReasoning && at) { const text = pending.slice(0, at); content += text; options.delta!(text) }
            pending = pending.slice(at + tag.length); inReasoning = !inReasoning
          } else {
            const take = final ? pending.length : Math.max(0, pending.length - tag.length + 1)
            if (!take) break
            const text = pending.slice(0, take); pending = pending.slice(take)
            if (!inReasoning) { content += text; options.delta!(text) }
          }
        }
      }
      let finished = false
      for await (const chunk of stream) {
        deadline.throwIfAborted()
        const choice = chunk.choices[0]
        if (choice?.delta.content) { pending += choice.delta.content; flush() }
        if (choice?.finish_reason) {
          if (choice.finish_reason !== 'stop') throw new AssistantError('The answer was interrupted. Please ask a more focused question.')
          finished = true
        }
      }
      flush(true)
      if (!finished || !content.trim()) throw new AssistantError('NVIDIA did not finish an answer. Please try again.')
      return content
    } catch (error) {
      if (this.signal.aborted) throw this.signal.reason
      if (error instanceof AssistantError) throw error
      if (error instanceof OpenAI.APIError) {
        if (error.status === 429) { inferenceLimiter.defer(retryAfter(error)); throw new AssistantError('NVIDIA is rate limited. Your next request will wait for capacity.') }
        if ([401, 403].includes(error.status ?? 0)) throw new AssistantError('NVIDIA rejected the credentials. Check NVIDIA_NIM_API_KEY on the server.')
        if ([400, 404, 422].includes(error.status ?? 0)) throw new AssistantError('NVIDIA rejected the request. Check model access and JSON streaming support, or ask a narrower question.')
      }
      throw new AssistantError('NVIDIA could not complete this request. It may have timed out; please try again.')
    }
  }
}
