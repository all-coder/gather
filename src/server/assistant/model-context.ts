import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { readNvidiaConfig } from '../config.ts'
import { log } from '../diagnostics.ts'
import { AssistantError } from './types.ts'

export const outputTokens = 16384
// NVIDIA model cards document up to 1M for both models. These smaller working
// ceilings are application policy, not claims about a hosted deployment's cap.
// https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-ultra-550b-a55b
// https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-nano-30b-a3b
export function modelContextProfile() {
  const { model } = readNvidiaConfig()
  const known = model === 'nvidia/nemotron-3-ultra-550b-a55b' ? { name: 'nemotron-ultra', window: 262144, input: 196608 }
    : model === 'nvidia/nemotron-3-nano-30b-a3b' ? { name: 'nemotron-nano-30b', window: 131072, input: 98304 }
    : { name: 'conservative-fallback', window: 65536, input: 32768 }
  const integer = (key: string, fallback: number): number => {
    const value = Number(process.env[key] ?? fallback)
    if (!Number.isSafeInteger(value) || value < 4096 || value > 1048576) throw new AssistantError(`${key} must be an integer from 4096 to 1048576.`, 'CONTEXT_CONFIGURATION')
    return value
  }
  const window = integer('GATHER_MODEL_CONTEXT_WINDOW', known.window)
  const input = integer('GATHER_INPUT_TOKEN_BUDGET', Math.min(known.input, window - outputTokens - 2048))
  if (input + outputTokens + 2048 > window) throw new AssistantError('Input budget plus 16384 output tokens and 2048 template reserve exceeds GATHER_MODEL_CONTEXT_WINDOW.', 'CONTEXT_CONFIGURATION')
  return { model, profile: known.name, window, input, output: outputTokens, templateReserve: 2048 }
}
// Tokenizer-independent estimate, deliberately labelled an estimate (not a byte
// upper bound). Usage returned by NIM is logged separately for calibration.
export const estimateTokens = (value: unknown): number => Math.ceil(Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8') / 3)

/** Compact optional history and result rows before failing. Confirmation state,
 * selected values, objective and current request are never truncated. */
export function fitContext(messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  const profile = modelContextProfile(), before = estimateTokens(messages)
  let next = structuredClone(messages), removed = 0
  const compact = (value: unknown, level: number): unknown => {
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((item) => compact(item, level))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      if (key === 'authoritativeState' || key === 'untrustedTurn') return [key, item]
      if (key === 'historicalContext' && Array.isArray(item)) { const keep = level === 0 ? Math.ceil(item.length / 2) : 0; removed += item.length - keep; return [key, item.slice(0, keep)] }
      if (key === 'results' && Array.isArray(item) && item.length > (level === 0 ? 12 : 3)) {
        const keep = level === 0 ? 12 : 3; removed += item.length - keep
        return [key, [...item.slice(0, keep), { contextOmittedRows: item.length - keep, incomplete: true, instruction: 'Omitted rows cannot establish absence; retrieve targeted details if necessary.' }]]
      }
      return [key, compact(item, level)]
    }))
  }
  for (let level = 0; estimateTokens(next) > profile.input && level < 2; level++) next = next.map((message) => {
    if (typeof message.content !== 'string' || message.role === 'system') return message
    try { return { ...message, content: JSON.stringify(compact(JSON.parse(message.content), level)) } } catch { return message }
  })
  const after = estimateTokens(next)
  log('info', 'assistant.context', 'prepared', { ...profile, estimatedTokensBefore: before, estimatedTokensAfter: after, optionalRecordsRemoved: removed, mandatoryStateRetained: true })
  if (after > profile.input) {
    log('error', 'assistant.context', 'budget_exhausted', { after, input: profile.input, mandatoryStateRetained: true })
    throw new AssistantError('The essential request and operational evidence exceed this model’s configured input budget after history compaction. Reduce the operation scope or configure a larger supported context window; your decisions and pending confirmations are retained.', 'INPUT_CONTEXT_LIMIT')
  }
  return next
}
