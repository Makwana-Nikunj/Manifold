/**
 * Cost Calculator (§6.5, Task 11.1).
 * Calculates actual and pre-flight upper-bound costs based on model pricing records.
 * Invariant: Never fabricates numbers. null means unknown; 0 means known free.
 */

export type CostBasis = 'actual' | 'estimate' | 'unknown';

export interface CostResult {
  amount: number | null;
  currency: string;
  basis: CostBasis;
}

export interface ModelPricingInfo {
  priceInputPerMtok?: number | null;
  priceOutputPerMtok?: number | null;
  priceCurrency?: string | null;
  maxOutputTokens?: number | null;
}

/**
 * Calculates actual cost based on provider-reported tokens and known prices.
 * Per §6.5:
 * Actual cost = prompt tokens * price_input + completion tokens * price_output.
 * If either price is null, returns amount: null and basis: 'unknown'.
 * If both prices are known numbers (including 0), returns computed amount and basis: 'actual'.
 */
export function calculateActualCost(
  pricing: ModelPricingInfo | null | undefined,
  tokensIn: number | null | undefined,
  tokensOut: number | null | undefined,
): CostResult {
  const currency = pricing?.priceCurrency || 'USD';

  if (!pricing) {
    return { amount: null, currency, basis: 'unknown' };
  }

  const { priceInputPerMtok, priceOutputPerMtok } = pricing;

  // If either price is unknown (null or undefined), actual cost is unknown
  if (priceInputPerMtok == null || priceOutputPerMtok == null) {
    return { amount: null, currency, basis: 'unknown' };
  }

  const inTokens = Math.max(0, tokensIn ?? 0);
  const outTokens = Math.max(0, tokensOut ?? 0);

  const costIn = (inTokens * priceInputPerMtok) / 1_000_000;
  const costOut = (outTokens * priceOutputPerMtok) / 1_000_000;
  const total = costIn + costOut;

  // Round to 8 decimal places to avoid floating point precision artifacts
  const rounded = Math.round(total * 1e8) / 1e8;

  return {
    amount: rounded,
    currency,
    basis: 'actual',
  };
}

/**
 * Calculates pre-flight upper-bound cost estimate.
 * Per §6.5:
 * Pre-flight upper bound = (estimated input tokens * price_input) + (effective max_tokens * price_output).
 * Where effective max_tokens is the request's max_tokens or model's max_output_tokens.
 * If either price or the output bound is unknown, returns amount: null and basis: 'unknown'.
 */
export function calculatePreFlightEstimate(
  pricing: ModelPricingInfo | null | undefined,
  estimatedInputTokens: number,
  requestMaxTokens?: number | null,
): CostResult {
  const currency = pricing?.priceCurrency || 'USD';

  if (!pricing) {
    return { amount: null, currency, basis: 'unknown' };
  }

  const { priceInputPerMtok, priceOutputPerMtok, maxOutputTokens } = pricing;

  if (priceInputPerMtok == null || priceOutputPerMtok == null) {
    return { amount: null, currency, basis: 'unknown' };
  }

  // Determine effective max output tokens
  let effectiveMaxTokens: number | null = null;
  if (typeof requestMaxTokens === 'number' && requestMaxTokens > 0) {
    effectiveMaxTokens = requestMaxTokens;
  } else if (typeof maxOutputTokens === 'number' && maxOutputTokens > 0) {
    effectiveMaxTokens = maxOutputTokens;
  }

  if (effectiveMaxTokens == null) {
    // If output bound is unknown, pre-flight bound is unknown
    return { amount: null, currency, basis: 'unknown' };
  }

  const inTokens = Math.max(0, estimatedInputTokens);
  const costIn = (inTokens * priceInputPerMtok) / 1_000_000;
  const costOut = (effectiveMaxTokens * priceOutputPerMtok) / 1_000_000;
  const total = costIn + costOut;

  const rounded = Math.round(total * 1e8) / 1e8;

  return {
    amount: rounded,
    currency,
    basis: 'estimate',
  };
}
