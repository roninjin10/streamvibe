import { Effect } from "effect";
import type { step, Telemetry } from "streamvibe";
import { Outbox } from "../dist/examples/cdc-outbox.stream.js";
const run: Effect.Effect<Telemetry, unknown, never> = Outbox();
void run;

const options: Parameters<typeof step>[2] = {
  name: "Double",
  concurrency: 1,
  retries: 0,
  onError: "fail",
  // @ts-expect-error Call batch(input, size) before step.
  batch: 2,
};
void options;
