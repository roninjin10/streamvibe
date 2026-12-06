import { Effect } from "effect";
import type { Telemetry } from "streamvibe";
import { Outbox } from "../dist/examples/cdc-outbox.stream.js";
const run: Effect.Effect<Telemetry, unknown, never> = Outbox();
void run;
