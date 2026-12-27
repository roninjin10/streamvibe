# Systems evidence

Reproduce on Node 26.15.1 with `npm ci && npm test`. The test command compiles every example and fixture with the pinned Vibe binary, typechecks an ordinary TS consumer, then runs Node tests. Run `bash test/package.sh` to pack and install into a fresh ESM project.

Observed in a four-vCPU Cloudflare Sandbox on Node 24.22.2 with VibeLang 0.0.16 and Effect 4.2.0.

| Probe | Observation |
| --- | --- |
| Independent counter around asynchronous work | 200 inputs, peak 4 at concurrency 4, 0 active after completion |
| Typed poison records | 180 ordered successes and 20 unique Invalid letters, 240 total attempts, all exhausted at attempt 3 |
| Infinite producer | 5 consumed, 7 produced. Exactly 2 ahead at each slow pause. A sample before the consumer callback can include the currently delivered item too. |
| Slow sink behind a four-way stage | 100 or more consumed before interruption, observed maximum 6 admitted including current delivery |
| Source cleanup | Two real /dev/null file descriptors, closed 2 then 1. Zero remained on break and fiber interruption. |
| Masked commit | Interruption requested between start and finish. Finish recorded before interrupted Exit. |
| Timeout | 200 slow jobs routed to skip after a deadline and retry |
| Sparse producer | A single item followed by Effect.never reached the sink without waiting for a full window |
| HTTP | Loopback server received 72 distinct keys, one persistent 503 retried twice. 71 acknowledged and 9 letters including 8 invalid signatures. |
| SQLite | 180 replica rows, 20 rejects, offset 200, zero items on replay |
| NDJSON | 10,003 lines, 9,000 skipped and 1,003 represented in 21 alerts including the final partial batch |

See the [compiled fixtures](../../test/proofs.stream), [instrumentation](../../test/instrument.ts), [systems assertions](../../test/systems.test.mjs), [integration tests](../../test/examples.test.mjs) and [compiler tests](../../test/compiler.test.mjs). Negative tests assert SV1001 through SV1006, a real TS2345 edge failure and a TS2339 at the exact copied expression column. These are executable checks of specific workloads. They do not prove exactly-once external delivery or crash recovery.

[Throughput, latency and token comparison](comparison.md) includes raw implementations, measurements and methodology.
