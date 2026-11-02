import type { LlmUsage } from "./types";

export interface ModelPrice {
  /** USD per million input tokens. */
  inputPerM: number;
  /** USD per million output tokens (including thinking tokens). */
  outputPerM: number;
}

/**
 * Approximate list prices, used for cost ESTIMATES and budget caps only. Verify against Google's current pricing and
 * override per model in Settings (`llmPrices`) if they differ. Unknown models fall back to the Pro price (conservative).
 */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  "gemini-2.5-pro": { inputPerM: 1.25, outputPerM: 10 },
  "gemini-2.5-flash": { inputPerM: 0.3, outputPerM: 2.5 },
  "gemini-2.5-flash-lite": { inputPerM: 0.1, outputPerM: 0.4 },
  "gemini-embedding-001": { inputPerM: 0.15, outputPerM: 0 },
  "text-embedding-005": { inputPerM: 0.025, outputPerM: 0 },
};

const FALLBACK: ModelPrice = DEFAULT_PRICES["gemini-2.5-pro"];

export function priceFor(model: string, overrides: Record<string, ModelPrice> = {}): { price: ModelPrice; known: boolean } {
  const table = { ...DEFAULT_PRICES, ...overrides };
  if (table[model]) return { price: table[model], known: true };
  // Longest matching prefix, so "gemini-2.5-pro-preview-06-05" prices like "gemini-2.5-pro".
  const prefix = Object.keys(table)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? { price: table[prefix], known: true } : { price: FALLBACK, known: false };
}

export function costUsd(model: string, usage: Pick<LlmUsage, "inputTokens" | "outputTokens">, overrides?: Record<string, ModelPrice>): number {
  const { price } = priceFor(model, overrides);
  return (usage.inputTokens * price.inputPerM + usage.outputTokens * price.outputPerM) / 1_000_000;
}

/** Rough token count for English text and code (about 3.2 characters per token, calibrated on a real Gemini run). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.2);
}
