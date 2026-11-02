import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "../db";
import { ApiError } from "../errors";
import { getPublicSettings, getSetting } from "../settings";
import { costUsd, type ModelPrice } from "./pricing";
import type { LlmUsage } from "./types";

export function priceOverrides(db: Db = getDb()): Record<string, ModelPrice> {
  const raw = getSetting("llm.prices", db);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, ModelPrice>;
  } catch {
    return {};
  }
}

/** Record one LLM request and return its estimated cost in USD. */
export function recordCall(
  db: Db,
  call: { projectId: number | null; purpose: string; model: string; promptVersion?: string; usage: Pick<LlmUsage, "inputTokens" | "outputTokens"> },
): number {
  const cost = costUsd(call.model, call.usage, priceOverrides(db));
  db.insert(schema.llmCalls)
    .values({
      projectId: call.projectId,
      purpose: call.purpose,
      model: call.model,
      promptVersion: call.promptVersion ?? null,
      inputTokens: call.usage.inputTokens,
      outputTokens: call.usage.outputTokens,
      costUsd: cost,
    })
    .run();
  return cost;
}

export function spentUsd(db: Db, projectId: number): number {
  return db.select({ s: sql<number>`COALESCE(SUM(cost_usd), 0)` }).from(schema.llmCalls).where(eq(schema.llmCalls.projectId, projectId)).get()?.s ?? 0;
}

export interface BudgetStatus {
  capUsd: number;
  spentUsd: number;
  estimateUsd: number;
  remainingUsd: number;
  withinBudget: boolean;
}

export function budgetStatus(db: Db, projectId: number, estimateUsd: number): BudgetStatus {
  const capUsd = getPublicSettings(db).budgetCapUsd;
  const spent = spentUsd(db, projectId);
  const remaining = Math.max(0, capUsd - spent);
  return { capUsd, spentUsd: spent, estimateUsd, remainingUsd: remaining, withinBudget: spent + estimateUsd <= capUsd };
}

/** Refuse to start (or continue) work that would push a project's LLM spend over the configured cap. */
export function assertWithinBudget(db: Db, projectId: number, estimateUsd: number): BudgetStatus {
  const status = budgetStatus(db, projectId, estimateUsd);
  if (!status.withinBudget) {
    throw new ApiError(
      "budget_exceeded",
      `This would cost about $${estimateUsd.toFixed(2)}, but only $${status.remainingUsd.toFixed(2)} of the $${status.capUsd.toFixed(2)} budget is left. Raise the cap in Settings to continue.`,
      402,
    );
  }
  return status;
}
