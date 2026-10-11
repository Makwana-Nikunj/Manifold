import { type LatencyStats, type PairedComparison } from './metrics.js';
export interface BenchConfig {
    gatewayUrl: string;
    gatewayKey: string;
    directUrl: string;
    directKey?: string;
}
export interface ProfileAResult {
    concurrency: number;
    pairedComparison: PairedComparison;
}
export interface ProfileBResult {
    ttftPairedComparison: PairedComparison;
    totalDurationStats: LatencyStats;
}
export interface ProfileCResult {
    latencyStats: LatencyStats;
}
export interface ProfileDResult {
    concurrency32: {
        admitted: number;
        rejected429: number;
    };
    concurrency64: {
        admitted: number;
        rejected429: number;
    };
}
export interface ProfileEResult {
    attemptCount: number;
    successCount: number;
    fallbackLatencyStats: LatencyStats;
}
/**
 * Profile A: Small Chat (paired runs direct vs gateway)
 * Non-stream, 100 ms delay, 100-token reply
 */
export declare function runProfileA(config: BenchConfig, concurrencies?: number[], requestsPerBatch?: number): Promise<ProfileAResult[]>;
/**
 * Profile B: Streaming Soak (measures TTFT overhead and duration)
 * Streaming, first event at 200 ms, multiple tokens, usage in final chunk
 */
export declare function runProfileB(config: BenchConfig, totalStreams?: number, concurrency?: number): Promise<ProfileBResult>;
/**
 * Profile C: Large Prompt (~256 KB body)
 */
export declare function runProfileC(config: BenchConfig, iterations?: number, concurrency?: number): Promise<ProfileCResult>;
/**
 * Profile D: Limit Behavior (concurrency 32 and 64)
 */
export declare function runProfileD(config: BenchConfig): Promise<ProfileDResult>;
/**
 * Profile E: Fallback under Rate Limiting
 */
export declare function runProfileE(config: BenchConfig, count?: number): Promise<ProfileEResult>;
//# sourceMappingURL=profiles.d.ts.map