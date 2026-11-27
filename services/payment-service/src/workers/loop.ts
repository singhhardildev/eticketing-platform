import type { FastifyBaseLogger } from 'fastify';

/**
 * Runs `tick` every `intervalMs`, or immediately after `kick()`. Never overlaps itself, survives errors,
 * and `stop()` waits for the tick in progress so shutdown never cuts a transaction in half.
 */
export class WorkerLoop {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private kicked = false;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly tick: () => Promise<void>,
    private readonly log: FastifyBaseLogger,
  ) {}

  start(): void {
    this.schedule(0);
  }

  kick(): void {
    if (this.stopped) return;
    if (this.running) {
      this.kicked = true;
      return;
    }
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.runOnce().finally(() => {
        this.running = null;
        const again = this.kicked;
        this.kicked = false;
        this.schedule(again ? 0 : this.intervalMs);
      });
    }, delay);
  }

  private async runOnce(): Promise<void> {
    try {
      await this.tick();
    } catch (err) {
      this.log.error({ err, worker: this.name }, 'worker tick failed');
    }
  }
}
