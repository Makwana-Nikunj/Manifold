export function calculatePercentiles(values) {
    if (values.length === 0) {
        return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0 };
    }
    const sorted = [...values].sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const getPercentile = (p) => {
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
export function computePairedOverhead(direct, gateway) {
    const count = Math.min(direct.length, gateway.length);
    const overheads = [];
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
export class MemoryTracker {
    samples = [];
    intervalId = null;
    start(intervalMs = 1000) {
        this.samples = [];
        this.sample();
        this.intervalId = setInterval(() => this.sample(), intervalMs);
    }
    sample() {
        const mem = process.memoryUsage();
        this.samples.push({
            timestamp: Date.now(),
            rssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
            heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
        });
    }
    stop() {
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
        const hasMonotonicGrowth = rssValues.length > 5 &&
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
//# sourceMappingURL=metrics.js.map