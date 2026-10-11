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
export interface ProfileFResult {
    attemptCount: number;
    successCount: number;
    latencyStats: LatencyStats;
}
export interface ProfileGResult {
    attemptCount: number;
    successCount: number;
    latencyStats: LatencyStats;
}
export interface ProfileHResult {
    attemptCount: number;
    successCount: number;
    latencyStats: LatencyStats;
}
export interface ProfileIResult {
    attemptCount: number;
    successCount: number;
    latencyStats: LatencyStats;
    distribution: Record<string, number>;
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
/**
 * Profile F: 3-Way Parallel Comparison
 * Multi-call strategy via run endpoint POST /gateway/v1/combos/:name/run
 */
export declare function runProfileF(config: BenchConfig, count?: number): Promise<ProfileFResult>;
/**
 * Profile G: Synthesis Orchestrator
 * Multi-candidate fan-out with randomized anonymized labels and synthesizer step
 */
export declare function runProfileG(config: BenchConfig, count?: number): Promise<ProfileGResult>;
/**
 * Profile H: 3-Stage Pipeline
 * Sequential pipeline with input templating and repair handling
 */
export declare function runProfileH(config: BenchConfig, count?: number): Promise<ProfileHResult>;
/**
 * Profile I: Weighted Load Balancing across Multiple Accounts
 * Single-result routing verifying target selection and smooth distribution
 */
export declare function runProfileI(config: BenchConfig, count?: number, concurrency?: number): Promise<ProfileIResult>;
//# sourceMappingURL=profiles.d.ts.map