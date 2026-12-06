# Outbox comparison

Cloudflare Sandbox, four vCPUs, Node v24.22.2, Effect 4.2.0, VibeLang 0.0.16. Reproduce with `npm ci && npm run bench`. [Per-run observations](samples.json).

Implementation | LOC | Tokens | Input rows/s | p50 ms | p95 ms
---|---:|---:|---:|---:|---:
[StreamVibe](../../examples/cdc-outbox.stream) | 28 | 217 | 8672 | 0.483 | 0.903
[Raw Effect Stream](../../bench/effect.ts) | 53 | 326 | 22029 | 0.126 | 0.229
[Node streams](../../bench/node.ts) | 72 | 431 | 26891 | 0.147 | 0.320

Each implementation reads the same in-memory SQLite outbox, decodes with Effect Schema, quarantines invalid payloads, enriches in ordered groups of up to four with two retries, and commits a replica row and checkpoint in one transaction. Every run asserts 3,600 commits, 400 rejects and final offset 4,000. The checkpoint advances through contiguous successful or quarantined IDs.

One warm-up and five measured passes per implementation, rotating execution order. Each column reports the median of five runs. Throughput includes failures and excludes database seeding, startup and compilation. Per-success latency starts at cursor read and ends after SQLite commit, including queue time. The shared [adapter](../../examples/outbox.ts) uses setImmediate for lookup and injects transient failures. These figures describe local scheduling and SQLite overhead, not a remote database or network.

Counts cover the linked pipeline files, including imports and blank lines, using gpt-tokenizer o200k_base. All share the same adapter. The raw baselines implement the workload without StreamVibe telemetry or its static checks. Node writes synchronously and has no Effect fiber cancellation model. The smaller source trades runtime overhead for explicit policies and checked wiring.
