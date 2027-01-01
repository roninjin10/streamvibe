# Writing a .stream module

A module can contain ordinary VibeLang imports, types, functions and expressions. StreamVibe recognizes five declaration forms at top level. Start each on its own line or after a closing brace or semicolon. Names such as `stage`, `source` and `window` remain ordinary identifiers in expressions. Use simple identifiers for declaration and parameter names. Reserve the generated prefix `__sv`. Declare all graph nodes in the same module. Imports can supply adapters and shared types.

A slash after a property access or a postfix non-null assertion means division. A statement after a control header can start with a regular expression. For example, both `value! / 2` and `if (enabled) /{/.test(text)` leave the next pipeline declaration visible.

## Producer

```ts
source Changes -> db.Change {
  const cursor = try db.open
  defer try db.close(cursor)
  for (const change of cursor) yield change
}
```

The item type can include an inline record. In `source Pages -> readonly { id: string }[] { yield page }`, the first braces describe each record and the second enclose the producer. Use the same type tokens at the receiving stage or sink. Whitespace and comments between those tokens may differ.

This exports a cold `effect function*`. Optionally add `! ErrorType` after the item type. In `source Status -> 'ok!' ! ErrorType`, the first exclamation mark belongs to the string literal. The second introduces the error type. Acquire resources inside the producer so every run gets fresh state. The producer owns a Scope. Register cleanup immediately with `defer`. On exhaustion, downstream failure, break or interruption, registered finalizers run in LIFO order. Keep cleanup infallible. A sequential VIP-21 emitter can have one item buffered and one pending offer. Work you start outside this protocol, including a push-based client queue or an unbounded concurrent loop inside a source, needs its own admission limit.

## Transformation

```ts
stage Enrich (in: db.Event) -> db.Enriched ! db.Busy {
  concurrency 4
  retries 2
  timeout "5 seconds"
  onError deadLetter
  run(event) { return try db.enrich(event) }
}
```

Put policies before one final `run(parameter)` block. Separate them with whitespace or semicolons. Use ordinary Vibe effect code inside. The error annotation is optional. Output and input types across an edge must have the same sequence of tokens. The graph check ignores spaces and comments between tokens but distinguishes literals such as `'a b'` and `'ab'`. Use shared aliases for structural types. Vibe also checks assignability and the actual implementation.

| Policy | Default | Meaning |
| --- | --- | --- |
| concurrency N | 1 | Positive safe integer. Up to N jobs per ordered window. |
| batch M | absent | Group M input records into one array before scheduling. The input annotation names the element. One output per successful group. |
| timeout "5 seconds" | absent | Positive integer duration in milliseconds, seconds, minutes or hours. Singular units work too. |
| retries R | 0 | Nonnegative safe integer. At most R additional attempts per job. |
| onError | fail | fail, skip or deadLetter after attempts are exhausted. |

The compiler keeps `batch` in the graph and calls `batch(input, size)` before `step`. When upgrading direct TypeScript calls, move any `batch: size` option to the input as in `step(batch(input, size), run, options, stats, dispatch)`. Earlier versions silently ignored this option on `step`. The worker now receives an array when you pass a batched input.

A concurrent stage gathers up to N jobs, flushing a partial window 10 ms after its first job arrives. The generated VIP-19 loop runs the window with that bound. Successful results leave in input order after the window completes. One slow item can delay its peers. Explicit batches use count or end of input, so a sparse infinite source may hold an incomplete batch. At most N batches participate in a window, plus upstream grouping, in-progress work in other stages and producer lookahead. Size for bytes as well as item counts. The engine never collects the full source.

Every attempt has a fresh scope. Timeout and retry apply to the stage effect. A deadline initiates interruption, so cleanup and uninterruptible work may extend elapsed time. Use cancellation-aware I/O. A typed failure can be retried or quarantined. Defects, interruption, source failures and failed sink or DLQ writes propagate. Failed batches route as one array. Concurrent DLQ writes can complete out of order.

## Commit and quarantine

```ts
sink Checkpoint (in: db.Enriched) {
  atomic true
  run(event) { try db.commit(event) }
}
dlq Rejected (in: DeadLetter<unknown, unknown>) {
  try db.reject(item)
}
```

Import `DeadLetter` as a type from `streamvibe`. A direct DLQ body receives `item`, the entire letter. Alternatively write `run(letter) { ... }`. Letters contain stage name, original stage input, final typed error, one-based attempt number and Unix timestamp in milliseconds. Persist and redact appropriately.

The sink runs sequentially with a scope per call. Atomic defaults to false. With `atomic true` the body is enclosed in VIP-22 `uninterruptible`. Use `restore { ... }` inside it for preparatory work that can safely stop. Keep the final write short. Masking delays fiber cancellation only. Storage transactions, idempotency and recovery after process failure remain adapter responsibilities. The example SQLite adapter assumes dense, increasing IDs and advances only over settled rows.

## Composition and telemetry

```ts
pipeline Outbox {
  from Changes |> Decode |> Enrich |> to Checkpoint
  dlq Rejected
}
```

Stages and the DLQ clause are optional. Each declaration exports a function. Calling `Outbox()` builds a cold Effect. Its VIP-20 loop pulls the terminal stream and awaits each commit. On successful completion, `processed` counts source records, `succeeded` counts source records represented by successful sink calls, and `deadLettered` and `skipped` also count source records. `peakInFlight` is the highest active attempt-group count observed in any one stage, zero without stages. `durationMs` uses the Effect clock. `resourcesClosed` marks successful scoped consumption, including finalization. It cannot detect an adapter that silently leaks an unregistered handle. An interrupted or failed run exits through Effect without a success report.

## Diagnostics

The CLI lists StreamVibe diagnostics in source order within each file. In a pipeline, `SV1002` points to the stage or sink receiving the wrong type, `SV1003` to the stage that requires a DLQ, and `SV1004` to the unknown name. If you use a stage twice, the line and column identify the specific occurrence.

| Code | Correction |
| --- | --- |
| SV1000 | Check declaration syntax, policy names and durations. |
| SV1001 | Give concurrency a finite positive integer. |
| SV1002 | Align adjacent item types. Check also invokes Vibe on a graph with only type mismatches. |
| SV1003 | Supply a DLQ for every pipeline with a deadLetter stage. |
| SV1004 | Define the referenced name with the right role. |
| SV1005 | Choose a unique declaration name. |
| SV1006 | Check batch and retries bounds. |

## Toolchain

| Command | Result |
| --- | --- |
| `streamvibe lower file.stream` | Print VibeLang on stdout. |
| `streamvibe graph [--json] file.stream` | Inspect topology, bounds, policies and atomic markers. |
| `streamvibe check files...` | Run static checks and the pinned Vibe compiler with `--noEmit`. |
| `streamvibe build files...` | Emit under dist with the original relative paths. |
| `streamvibe run file.stream` | Build and execute all pipelines in declaration order. Print JSON per pipeline. |
| `streamvibe prompt` | Print the agent skill. |

Use project-relative paths in an ESM project. Build creates temporary sibling `.stream.vibe` files exclusively and removes them in a finally block. Do not build the same input concurrently. The generated project uses strict NodeNext and ES2023. Run the CLI from a writable project root. Native VIP-84 registration is a proposal. This frontend calls the stock compiler directly.

`import { lower } from "streamvibe/compiler"` exposes the pure VIP-84 contract. Pass `{ fileName, source }` and read `{ code, diagnostics, segments }`. Discard code on diagnostics. The scanner tracks strings, template chunks, comments and brace depth. Edits retain source lines. One-based UTF-16 segments identify copied spans for diagnostics and composition of JS and declaration maps. Generated glue falls back to column one on its declaration line. Import the resulting `.stream.js` in TypeScript. Both `.stream.d.ts` and `.stream.d.vibe.ts` are emitted.

## Tested diagnostic

<!-- smithers:examples -->
- A stage cannot use a batch size of zero. The compiler reports `SV1006`. [Test](https://github.com/roninjin10/streamvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests aae8d5af9e95c25874901382b0f3915ac0d90a7b07abc8890c347b39b94953fd -->
<!-- /smithers:examples -->
