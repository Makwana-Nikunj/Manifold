export interface LatencyStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
}

export function calculatePercentiles(values: number[]): LatencyStats {
  if (values.length === 0) {
    return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0 };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);

  const getPercentile = (p: number): number => {
    const idx = Math.min(Math.floor((p / 100) * n), n - 1);
    return sorted[idx] ?? 0;
  };

  return {
    count: n,
    min: sorted[0] ?? 0,
    max: sorted[n - 1] ?? 0,
    mean: Number((sum / n).toFixed(2)),
    p50: getPercentile(50),
    p90: getPercentile(90),
    p95: getPercentile(95),
    p99: getPercentile(99),
  };
}

export interface PairedComparison {
  directStats: LatencyStats;
  gatewayStats: LatencyStats;
  overheadStats: LatencyStats;
}

export function computePairedOverhead(direct: number[], gateway: number[]): PairedComparison {
  const count = Math.min(direct.length, gateway.length);
  const overheads: number[] = [];
  for (let i = 0; i < count; i++) {
    const d = direct[i] ?? 0;
    const g = gateway[i] ?? 0;
    overheads.push(Math.max(0, g - d));
  }

  return {
    directStats: calculatePercentiles(direct),
    gatewayStats: calculatePercentiles(gateway),
    overheadStats: calculatePercentiles(overheads),
  };
}

export interface MemorySample {
  timestamp: number;
  rssMb: number;
  heapUsedMb: number;
}

export class MemoryTracker {
  private samples: MemorySample[] = [];
  private intervalId: NodeJS.Timeout | null = null;

  start(intervalMs = 1000): void {
    this.samples = [];
    this.sample();
    this.intervalId = setInterval(() => this.sample(), intervalMs);
  }

  sample(): void {
    const mem = process.memoryUsage();
    this.samples.push({
      timestamp: Date.now(),
      rssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
      heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
    });
  }

  stop(): {
    initialRssMb: number;
    peakRssMb: number;
    finalRssMb: number;
    hasMonotonicGrowth: boolean;
    samples: MemorySample[];
  } {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.sample();

    const rssValues = this.samples.map((s) => s.rssMb);
    const initialRssMb = rssValues[0] ?? 0;
    const finalRssMb = rssValues[rssValues.length - 1] ?? 0;
    const peakRssMb = Math.max(...rssValues, 0);

    // Monotonic growth check: if every 3 consecutive samples strictly increases and final is > 1.5x initial
    let monotonicCount = 0;
    for (let i = 1; i < rssValues.length; i++) {
      if ((rssValues[i] ?? 0) > (rssValues[i - 1] ?? 0)) {
        monotonicCount++;
      }
    }
    const hasMonotonicGrowth =
      rssValues.length > 5 &&
      monotonicCount / rssValues.length > 0.85 &&
      finalRssMb > initialRssMb * 1.5;

    return {
      initialRssMb,
      peakRssMb,
      finalRssMb,
      hasMonotonicGrowth,
      samples: this.samples,
    };
  }
}
