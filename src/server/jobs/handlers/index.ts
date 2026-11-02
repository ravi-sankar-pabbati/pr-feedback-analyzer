import { registerDemoJob } from "./demo";
import { registerClassifyJob } from "./classify";
import { registerClusterJob } from "./cluster";
import { registerGenerateJob } from "./generate";
import { registerExtractJob } from "./extract";
import { registerFilterJob } from "./filter";
import { registerTaxonomyJob } from "./taxonomy";

/** Register every job handler. Later specs add their handlers here. */
export function registerAllHandlers(): void {
  registerDemoJob();
  registerExtractJob();
  registerFilterJob();
  registerTaxonomyJob();
  registerClassifyJob();
  registerClusterJob();
  registerGenerateJob();
}
