import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { readNvidiaConfig } from '../config.ts'
import { log } from '../diagnostics.ts'
import { inferenceLimiter } from './rate-limiter.ts'
import { AssistantError, type Emit } from './types.ts'
import { fitContext, estimateTokens, modelContextProfile } from './model-context.ts'

let client: OpenAI | undefined
function api(): OpenAI {
  try {
    const { apiKey, baseURL } = readNvidiaConfig()
    client ??= new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 120_000 })
    return client
  } catch (error) {
    throw new AssistantError('NVIDIA configuration is invalid. Check NVIDIA_NIM_API_KEY, NVIDIA_MODEL and NVIDIA_BASE_URL on the server.', 'CONFIGURATION', { cause: error })
  }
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
    messages = fitContext(messages)
    const profile = modelContextProfile()
    log('debug', 'assistant.context', 'dispatch_budget', { ...profile, estimatedInputTokens: estimateTokens(messages) })
    if (this.calls >= 3) throw new AssistantError('This turn reached its inference limit.', 'CALL_LIMIT')
    const sdk = api()
    const deadline = new AbortController()
    const cancel = (): void => deadline.abort(this.signal.reason)
    this.signal.addEventListener('abort', cancel, { once: true })
    const timeout = (milliseconds: number, message: string, code: string) => setTimeout(() => deadline.abort(new AssistantError(message, code)), milliseconds)
    const queueTimer = timeout(60_000, 'Timed out waiting for NVIDIA rate-limit capacity.', 'QUEUE_TIMEOUT')
    let initialTimer: ReturnType<typeof setTimeout> | undefined
    let durationTimer: ReturnType<typeof setTimeout> | undefined
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const queuedAt = performance.now()
    let startedAt: number | undefined
    const summary: { content: string; reasoningPresent: boolean; finishReason: string | null; usage: unknown; chunks: number } = {
      content: '', reasoningPresent: false, finishReason: null, usage: null, chunks: 0
    }
    try {
      const body = {
        model: readNvidiaConfig().model, messages, temperature: 0.2, max_tokens: 16384,
        ...(options.json ? { response_format: { type: 'json_object' as const } } : {}),
        chat_template_kwargs: { enable_thinking: false }
      }
      const start = <T>(request: () => PromiseLike<T>): Promise<T> => inferenceLimiter.run(deadline.signal,
        () => this.emit({ type: 'status', message: 'Waiting for NVIDIA capacity…', queued: true }), () => {
          deadline.signal.throwIfAborted()
          clearTimeout(queueTimer)
          if (this.calls >= 3) throw new AssistantError('This turn reached its inference limit.', 'CALL_LIMIT')
          this.calls++
          startedAt = performance.now()
          const initialMs = options.delta ? 45_000 : 90_000
          initialTimer = timeout(initialMs, `NVIDIA did not return an initial response within ${initialMs / 1000} seconds.`, 'INITIAL_TIMEOUT')
          durationTimer = timeout(120_000, 'NVIDIA exceeded the maximum inference duration of 120 seconds.', 'INFERENCE_TIMEOUT')
          this.emit({ type: 'status', message: options.delta ? 'Writing an answer…' : 'Preparing event queries…', queued: false })
          log('info', 'assistant.nvidia', 'request_started', { call: this.calls, queueMs: startedAt - queuedAt, streaming: !!options.delta })
          log('debug', 'assistant.nvidia', 'outgoing_payload', { payload: { ...body, stream: !!options.delta, ...(options.delta ? { stream_options: { include_usage: true } } : {}) } })
          return request()
        })
      if (!options.delta) {
        const response = await start(async () => {
          const pending = sdk.chat.completions.create({ ...body, stream: false }, { signal: deadline.signal })
          const http = await pending.asResponse()
          clearTimeout(initialTimer)
          log('info', 'assistant.nvidia', 'response_headers', { status: http.status, call: this.calls, initialMs: performance.now() - (startedAt ?? queuedAt) })
          return await pending
        })
        deadline.signal.throwIfAborted()
        log('debug', 'assistant.nvidia', 'raw_response', { response })
        if (!Array.isArray(response.choices) || !response.choices[0]?.message || (response.choices[0].message.content != null && typeof response.choices[0].message.content !== 'string')) throw new AssistantError('NVIDIA returned a malformed completion response.', 'MALFORMED_RESPONSE')
        const choice = response.choices[0]
        summary.content = choice?.message.content ?? ''
        summary.reasoningPresent = Object.hasOwn(choice.message, 'reasoning_content')
        summary.finishReason = choice?.finish_reason ?? null
        summary.usage = response.usage
      } else {
        const { data: stream, response: http } = await start(() => sdk.chat.completions.create({ ...body, stream: true, stream_options: { include_usage: true } }, { signal: deadline.signal }).withResponse())
        clearTimeout(initialTimer)
        log('info', 'assistant.nvidia', 'stream_open', { status: http.status, call: this.calls, initialMs: performance.now() - (startedAt ?? queuedAt) })
        const resetIdle = (): void => {
          clearTimeout(idleTimer)
          idleTimer = timeout(30_000, 'NVIDIA streaming stalled for 30 seconds.', 'STREAM_TIMEOUT')
        }
        resetIdle()
        try {
          for await (const chunk of stream) {
            deadline.signal.throwIfAborted()
            resetIdle()
            summary.chunks++
            if (!Array.isArray(chunk.choices) || chunk.choices.some((choice) => !choice.delta || (choice.delta.content != null && typeof choice.delta.content !== 'string'))) throw new AssistantError('NVIDIA returned a malformed streaming chunk.', 'MALFORMED_RESPONSE')
            // Fragmented names/contacts could evade redaction. Log the raw
            // chunk structure now and the assembled, sanitized content below.
            log('debug', 'assistant.nvidia', 'stream_chunk', { chunk: { ...chunk, choices: chunk.choices.map((choice) => ({ ...choice, delta: { ...choice.delta, ...(choice.delta.content ? { content: '[assembled content logged at completion]' } : {}) } })) } })
            const choice = chunk.choices[0]
            if (choice?.delta.content) {
              if (summary.finishReason) throw new AssistantError('NVIDIA sent content after completion.', 'MALFORMED_RESPONSE')
              summary.content += choice.delta.content
              options.delta(choice.delta.content)
            }
            summary.reasoningPresent ||= !!choice?.delta && Object.hasOwn(choice.delta, 'reasoning_content')
            if (choice?.finish_reason) summary.finishReason = choice.finish_reason
            if (chunk.usage) summary.usage = chunk.usage
          }
        } finally {
          stream.controller.abort()
        }
      }
      deadline.signal.throwIfAborted()
      if (summary.finishReason === 'length') throw new AssistantError('NVIDIA truncated the output at its token limit. See server diagnostics.', 'OUTPUT_TRUNCATED')
      if (summary.finishReason !== 'stop') throw new AssistantError(`NVIDIA did not complete the response (finish reason: ${summary.finishReason ?? 'missing'}).`, 'INCOMPLETE_RESPONSE')
      if (!summary.content.trim()) throw new AssistantError('NVIDIA returned no final answer content. See server diagnostics for response fields.', 'EMPTY_CONTENT')
      return summary.content
    } catch (error) {
      log('error', 'assistant.nvidia', 'request_failed', { call: this.calls, error, status: error instanceof OpenAI.APIError ? error.status : undefined, providerError: error instanceof OpenAI.APIError ? error.error : undefined })
      if (this.signal.aborted) throw this.signal.reason
      if (deadline.signal.aborted) throw deadline.signal.reason
      if (error instanceof AssistantError) throw error
      if (error instanceof OpenAI.APIError) {
        if (error.status === 429) {
          const delayMs = retryAfter(error)
          inferenceLimiter.defer(delayMs)
          throw new AssistantError('NVIDIA returned HTTP 429. No automatic retry was made; later requests will respect Retry-After.', 'PROVIDER_RATE_LIMIT')
        }
        if ([401, 403].includes(error.status ?? 0)) throw new AssistantError('NVIDIA rejected the credentials or model access. Check the backend configuration.', 'PROVIDER_AUTH')
        if (error.status) throw new AssistantError(`NVIDIA returned HTTP ${error.status}. See server diagnostics for the provider error.`, 'PROVIDER_ERROR')
      }
      if (error instanceof OpenAI.APIConnectionTimeoutError) throw new AssistantError('The NVIDIA SDK request timed out.', 'SDK_TIMEOUT')
      if (error instanceof SyntaxError) throw new AssistantError('NVIDIA returned malformed JSON at the transport layer. See server diagnostics.', 'MALFORMED_RESPONSE')
      throw new AssistantError('The NVIDIA connection failed. See server diagnostics.', 'CONNECTION_ERROR', { cause: error })
    } finally {
      clearTimeout(queueTimer)
      clearTimeout(initialTimer)
      clearTimeout(durationTimer)
      clearTimeout(idleTimer)
      this.signal.removeEventListener('abort', cancel)
      log('info', 'assistant.nvidia', 'request_finished', { call: this.calls, durationMs: performance.now() - (startedAt ?? queuedAt), finishReason: summary.finishReason, reasoningPresent: summary.reasoningPresent, usage: summary.usage, chunks: summary.chunks, answerCharacters: summary.content.length })
      log('debug', 'assistant.nvidia', 'assembled_content', { content: summary.content })
    }
  }
}
