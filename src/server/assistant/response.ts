import { z } from 'zod'
import { AssistantError, type Emit } from './types.ts'

export const answerSchema = z.object({ answer: z.string().min(1).max(6000), actions: z.array(z.string().max(40)).max(3) }).strict()
export class AnswerStream {
  private raw = ''
  private sent = ''
  private readonly emit: Emit
  constructor(emit: Emit) { this.emit = emit }
  append(chunk: string): void {
    this.raw += chunk
    const prefix = /^\s*\{\s*"answer"\s*:\s*"/.exec(this.raw)
    if (!prefix) return
    const start = prefix[0].length
    let end = start
    while (end < this.raw.length) {
      const char = this.raw[end]
      if (char === '"') break
      if (char === '\\') {
        const next = this.raw[end + 1]
        if (!next) break
        if (next === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(this.raw.slice(end + 2, end + 6))) break
          end += 6
        } else if ('"\\/bfnrt'.includes(next)) end += 2
        else return
      } else {
        if (char.charCodeAt(0) < 32) return
        end++
      }
    }
    let text: unknown
    try { text = JSON.parse(`"${this.raw.slice(start, end)}"`) } catch { return }
    if (typeof text === 'string') this.publish(text)
  }
  finish(raw: string): z.infer<typeof answerSchema> {
    let value: unknown
    try { value = JSON.parse(raw) } catch { throw new AssistantError('NVIDIA returned an incomplete answer format. Please try again.') }
    const parsed = answerSchema.safeParse(value)
    if (!parsed.success) throw new AssistantError('NVIDIA returned an incomplete answer format. Please try again.')
    this.publish(parsed.data.answer)
    return parsed.data
  }
  private publish(text: string): void {
    if (!text.startsWith(this.sent)) throw new AssistantError('The streamed answer changed unexpectedly. Please retry.')
    const delta = text.slice(this.sent.length)
    if (delta) this.emit({ type: 'text_delta', text: delta })
    this.sent = text
  }
}
