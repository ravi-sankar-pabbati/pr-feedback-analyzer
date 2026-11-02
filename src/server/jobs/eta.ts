/** Exponential moving average of item throughput, used for the ETA shown in the UI. */
export class EtaEstimator {
  private lastAt: number | null = null;
  private lastCurrent = 0;
  private rate: number | null = null; // items per millisecond

  constructor(private readonly alpha = 0.3) {}

  /** Record progress at time `atMs`. */
  sample(current: number, atMs: number): void {
    if (this.lastAt !== null && atMs > this.lastAt && current > this.lastCurrent) {
      const instant = (current - this.lastCurrent) / (atMs - this.lastAt);
      this.rate = this.rate === null ? instant : this.alpha * instant + (1 - this.alpha) * this.rate;
    }
    if (this.lastAt === null || current !== this.lastCurrent) {
      this.lastAt = atMs;
      this.lastCurrent = current;
    }
  }

  itemsPerSecond(): number | null {
    return this.rate === null ? null : this.rate * 1000;
  }

  /** Seconds remaining, or null if unknown. */
  etaSeconds(current: number, total: number): number | null {
    if (this.rate === null || this.rate <= 0 || total <= 0 || current >= total) return null;
    return Math.round((total - current) / this.rate / 1000);
  }
}
