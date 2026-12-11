interface Ticket { signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void; abort: () => void }

export class RollingLimiter {
  private starts: number[] = []
  private blockedUntil = 0
  private queue: Ticket[] = []
  private timer: ReturnType<typeof setTimeout> | undefined

  run<T>(signal: AbortSignal, waiting: () => void, start: () => PromiseLike<T>): Promise<T> {
    signal.throwIfAborted()
    return new Promise<T>((resolve, reject) => {
      const ticket: Ticket = { signal, resolve: () => {
        try { Promise.resolve(start()).then(resolve, reject) } catch (error) { reject(error) }
      }, reject, abort: () => {
        this.queue = this.queue.filter((entry) => entry !== ticket)
        reject(signal.reason)
        this.drain()
      } }
      signal.addEventListener('abort', ticket.abort, { once: true })
      this.queue.push(ticket)
      if (this.delay() > 0 || this.queue.length > 1) waiting()
      this.drain()
    })
  }

  defer(milliseconds: number): void {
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
