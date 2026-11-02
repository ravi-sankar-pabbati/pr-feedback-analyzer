import type { JsonRequest, JsonResult, LlmProvider } from "../types";

/**
 * Scripted LLM for tests. The responder sees the request and the comment ids found in the prompt and returns the data
 * to "generate" (or throws). Usage is fixed so cost/budget tests are predictable.
 */
export class FakeLlm implements LlmProvider {
  requests: JsonRequest<unknown>[] = [];
  constructor(
    private responder: (req: JsonRequest<unknown>, ids: number[]) => unknown,
    private usage = { inputTokens: 20_000, outputTokens: 8_000, thinkingTokens: 6_000 },
  ) {}
  async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    this.requests.push(req as JsonRequest<unknown>);
    const ids = [...req.prompt.matchAll(/\[id=(\d+)\]/g)].map((m) => Number(m[1]));
    const data = req.schema.parse(this.responder(req as JsonRequest<unknown>, ids));
    return { data, usage: this.usage, model: req.model, attempts: 1 };
  }
  async embed(): Promise<never> {
    throw new Error("not used");
  }
}
