import { log } from '../diagnostics.ts'
import { AsyncLocalStorage } from 'node:async_hooks'

interface Ticket { signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void; abort: () => void; startedAt: number }

export class RollingLimiter {
  private starts: number[] = []
  private blockedUntil = 0
  private queue: Ticket[] = []
  private timer: ReturnType<typeof setTimeout> | undefined

  run<T>(signal: AbortSignal, waiting: () => void, start: () => PromiseLike<T>): Promise<T> {
    signal.throwIfAborted()
    return new Promise<T>((resolve, reject) => {
      const ticket: Ticket = { signal, startedAt: performance.now(), resolve: AsyncLocalStorage.bind(() => {
        log('debug', 'assistant.limiter', 'dispatched', { queued: this.queue.length, startsInWindow: this.starts.length, waitMs: performance.now() - ticket.startedAt })
        try { Promise.resolve(start()).then(resolve, reject) } catch (error) { reject(error) }
      }), reject, abort: () => {
        this.queue = this.queue.filter((entry) => entry !== ticket)
        log('info', 'assistant.limiter', 'queue_cancelled', { queued: this.queue.length, waitMs: performance.now() - ticket.startedAt, reason: signal.reason })
        reject(signal.reason)
        this.drain()
      } }
      signal.addEventListener('abort', ticket.abort, { once: true })
      this.queue.push(ticket)
      log('debug', 'assistant.limiter', 'queued', { queued: this.queue.length, startsInWindow: this.starts.length, delayMs: this.delay() })
      if (this.delay() > 0 || this.queue.length > 1) {
        try { waiting() } catch (error) {
          this.queue = this.queue.filter((entry) => entry !== ticket)
          signal.removeEventListener('abort', ticket.abort)
          reject(error)
          this.drain()
          return
        }
      }
      this.drain()
    })
  }

  defer(milliseconds: number): void {
    log('warn', 'assistant.limiter', 'provider_cooldown', { milliseconds, queued: this.queue.length })
    this.blockedUntil = Math.max(this.blockedUntil, performance.now() + milliseconds)
    this.drain()
  }

  private delay(): number {
    const now = performance.now()
    this.starts = this.starts.filter((time) => time > now - 60_000)
    return Math.max(0, this.blockedUntil - now, this.starts.length >= 35 ? this.starts[0] + 60_000 - now + 1 : 0)
  }

  private drain(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    while (this.queue.length) {
      const delay = this.delay()
      if (delay > 0) { this.timer = setTimeout(() => this.drain(), Math.min(delay, 60_000)); return }
      const ticket = this.queue.shift()!
      ticket.signal.removeEventListener('abort', ticket.abort)
      if (ticket.signal.aborted) { ticket.reject(ticket.signal.reason); continue }
      this.starts.push(performance.now())
      ticket.resolve()
    }
  }
}

export const inferenceLimiter = new RollingLimiter()
