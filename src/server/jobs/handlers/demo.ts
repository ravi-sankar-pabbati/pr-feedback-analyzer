import { registerJob } from "../registry";

/**
 * Demo job used to exercise the job system from the dev page and in tests.
 * payload: { steps, stepMs, rateLimitAtStep?, rateLimitSeconds?, failAtStep? }
 */
export function registerDemoJob(): void {
  registerJob("demo", async (ctx) => {
    const steps = Number(ctx.payload.steps ?? 20);
    const stepMs = Number(ctx.payload.stepMs ?? 500);
    const rateLimitAt = ctx.payload.rateLimitAtStep as number | undefined;
    const failAt = ctx.payload.failAtStep as number | undefined;

    let step = Number(ctx.checkpoint?.step ?? 0);
    const waited = Boolean(ctx.checkpoint?.waited);
    ctx.reportProgress(step, steps);

    while (step < steps) {
      if (rateLimitAt === step && !waited) {
        const seconds = Number(ctx.payload.rateLimitSeconds ?? 10);
        ctx.pauseUntil(new Date(Date.now() + seconds * 1000), "Simulated rate limit reached.", { step, waited: true });
      }
      if (failAt === step) {
        ctx.recordFailure(`step ${step}`, new Error("simulated item failure"));
      } else if (stepMs > 0) {
        await new Promise((r) => setTimeout(r, stepMs));
      }
      step += 1;
      ctx.reportProgress(step, steps);
      ctx.commit({ step, waited });
    }
    ctx.log("info", `Demo job completed ${steps} steps.`);
  });
}
