// Approximate USD pricing per 1,000,000 tokens (configurable per deployment).
// Always keep pricing in config so you can update rates without touching gateway logic.
export const MODEL_PRICING_PER_1M = {
  'gpt-4o': { input: 2.5, output: 10.0, tier: 'primary' },
  'gpt-4o-mini': { input: 0.15, output: 0.6, tier: 'fallback' },
  'gemini-2.5-pro': { input: 1.25, output: 10.0, tier: 'primary' },
  'gemini-2.5-flash': { input: 0.15, output: 0.6, tier: 'fallback' },
  'claude-sonnet': { input: 3.0, output: 15.0, tier: 'primary' },
  'claude-haiku': { input: 0.8, output: 4.0, tier: 'fallback' },
};

export const FALLBACK_MODEL_MAP = {
  'gpt-4o': 'gpt-4o-mini',
  'gemini-2.5-pro': 'gemini-2.5-flash',
  'claude-sonnet': 'claude-haiku',
};

/**
 * Rough char-to-token estimate (~4 chars per token for English text).
 * Used BEFORE calling the LLM so we can reserve budget safely.
 */
export function estimateTokens(text = '') {
  const str = typeof text === 'string' ? text : JSON.stringify(text);
  if (!str) return 0;
  return Math.max(1, Math.ceil(str.length / 4));
}

/**
 * Computes USD cost from token counts using configured model rates.
 */
export function calculateCostUsd(model, inputTokens, outputTokens) {
  const pricing = MODEL_PRICING_PER_1M[model];
  if (!pricing) {
    throw new Error(`Unknown model pricing for: ${model}`);
  }
  const inputCost = (inputTokens / 1_000_000) * pricing.input;
  const outputCost = (outputTokens / 1_000_000) * pricing.output;
  return Number((inputCost + outputCost).toFixed(6));
}
