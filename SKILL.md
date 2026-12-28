---
name: streamvibe
description: Write, check and run .stream pipelines on VibeLang 0.0.16 and Effect 4. Use for bounded ETL, CDC checkpoints, webhook delivery and quarantine.
---

# StreamVibe

Use Node 26.15.1 in an ESM project. From this checkout run `npm ci` and use `node bin/streamvibe.mjs`. In an installed project use `npx streamvibe`. Read [the language guide](docs/language.md).

1. Start with [CDC](examples/cdc-outbox.stream), [webhooks](examples/webhook-fanout.stream) or [NDJSON](examples/log-metrics.stream). Copy the matching TypeScript adapter alongside the module. Keep platform I/O in the adapter.
2. Name the wire types and reuse the same type spelling at adjacent edges. Declare a single sequential source. Put `defer` immediately after acquisition. Use `try` for effects and `yield` for records.
3. Begin with concurrency 1. Size the bound to the downstream connection budget. A batch changes the argument to an array and one failure affects the entire array. Retry only idempotent work. A timeout covers one attempt. Make HTTP requests observe their AbortSignal.
4. Map expected errors to tagged failures. Pair `onError deadLetter` with a pipeline `dlq`. Persist a replay key and redact credentials before storing a letter. Treat defects and failed DLQ writes as fatal.
5. Put the checkpoint and record in one storage transaction under `atomic true`. Keep cancellable preparation in `restore { ... }` before the write. Advance only through contiguous durable outcomes.
6. Run `streamvibe graph --json file.stream`, then `streamvibe check file.stream`. Resolve SV1001–SV1006 and all Vibe diagnostics. Use `lower` to inspect generated code. Edit the original module.
7. Build with `streamvibe build file.stream`. Import the pipeline function from `./dist/file.stream.js` and compose its Effect. `run` executes every pipeline, so check the destination before invoking it. Verify interruption, replay and DLQ failure with targeted tests. In the repository run `npm test`.

## Tested diagnostic

<!-- smithers:examples -->
- A stage cannot use a batch size of zero. The compiler reports `SV1006`. [Test](https://github.com/roninjin10/streamvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests aae8d5af9e95c25874901382b0f3915ac0d90a7b07abc8890c347b39b94953fd -->
<!-- /smithers:examples -->
