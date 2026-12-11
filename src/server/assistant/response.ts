import { log } from '../diagnostics.ts'
import { AssistantError, type Emit } from './types.ts'

export function validAnswerText(answer: string): boolean {
  return !answer.startsWith('{') &&
    !/<\/?(?:think|analysis|reasoning)\b|\[\/?(?:analysis|think|reasoning)\]|<\|(?:channel|im_start|im_end)/i.test(answer) &&
    !/(?:^|\n)\s*(?:analysis|reasoning|thinking|internal (?:analysis|plan)|plan)\s*:/i.test(answer) &&
    !/^(?:let me (?:think|analy[sz]e|plan)|let's think|the user (?:asks|wants)|(?:we|I) (?:need to|should|must|will) (?:analy[sz]e|query|retrieve|reason|think|plan|generate))/i.test(answer)
}

export class AnswerStream {
  private raw = ''
  private readonly emit: Emit
  constructor(emit: Emit) { this.emit = emit }
  append(chunk: string): void {
    this.raw += chunk
    if (this.raw.length > 20_000) throw new AssistantError('NVIDIA exceeded the answer size limit.', 'ANSWER_TOO_LARGE')
  }
  finish(raw: string): string {
    // Publish only after completion: truncation or analysis markers must not
    // leave malformed JSON or partial internal text in conversation history.
    const answer = raw.trim()
    const invalid = !answer || raw !== this.raw || !validAnswerText(answer)
    if (invalid) {
      log('error', 'assistant.answer', 'invalid_plain_text', { characters: answer.length })
      log('debug', 'assistant.answer', 'rejected_content', { answer })
      throw new AssistantError('NVIDIA returned an invalid final answer; no answer text was displayed. See server diagnostics.', 'INVALID_ANSWER')
    }
    log('debug', 'assistant.answer', 'validated', { answer })
    this.emit({ type: 'text_delta', text: answer })
    return answer
  }
}
