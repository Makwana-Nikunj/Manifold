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
export declare function calculatePercentiles(values: number[]): LatencyStats;
export interface PairedComparison {
    directStats: LatencyStats;
    gatewayStats: LatencyStats;
    overheadStats: LatencyStats;
}
export declare function computePairedOverhead(direct: number[], gateway: number[]): PairedComparison;
export interface MemorySample {
    timestamp: number;
    rssMb: number;
    heapUsedMb: number;
}
export declare class MemoryTracker {
    private samples;
    private intervalId;
    start(intervalMs?: number): void;
    sample(): void;
    stop(): {
        initialRssMb: number;
        peakRssMb: number;
        finalRssMb: number;
        hasMonotonicGrowth: boolean;
        samples: MemorySample[];
    };
}
//# sourceMappingURL=metrics.d.ts.map