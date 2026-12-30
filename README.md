# StreamVibe

[![CI](https://github.com/roninjin10/streamvibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/streamvibe/actions/workflows/ci.yml)

Write a streaming pipeline in a `.stream` module. Check its wiring, compile to VibeLang and import the resulting Effect from TypeScript. The compiler targets VibeLang **0.0.16** and Effect **4.2.1** with no experimental flags.

```ts
import { Effect } from "effect"

source Numbers -> number {
  for (let i = 0; i < 200; i++) yield i
}
stage Double (in: number) -> number ! never {
  concurrency 4
  run(n) {
    try Effect.sleep("1 millis")
    return n * 2
  }
}
export const results: number[] = []
sink Collect (in: number) { run(n) { results.push(n) } }
pipeline Example { from Numbers |> Double |> to Collect }
```

## Run the outbox

Use Node 26.15.1 and npm from the checkout root.

```sh
npm ci
node bin/streamvibe.mjs graph examples/cdc-outbox.stream
node bin/streamvibe.mjs check examples/*.stream
node bin/streamvibe.mjs run examples/cdc-outbox.stream
npm test
```

The example seeds 200 SQLite rows. It commits 180 valid rows in order and quarantines 20 invalid payloads. Its checkpoint reaches 200 even though the last row is invalid.

| Start here | What it demonstrates |
| --- | --- |
| [CDC outbox](examples/cdc-outbox.stream) | Effect Schema, retries, contiguous offsets and SQLite transactions |
| [Webhook fan-out](examples/webhook-fanout.stream) | Two tenants, HMAC validation, eight concurrent requests and per-attempt deadlines |
| [Log metrics](examples/log-metrics.stream) | NDJSON, groups of 50, anomaly filtering and a partial final group |

The examples use local fixtures by default. Set `STREAMVIBE_NDJSON` to a file path or `STREAMVIBE_WEBHOOK_URL` to a test server you control to exercise the I/O adapters. Webhook requests carry synthetic events and idempotency keys. Replace demo keys and in-memory stores before deployment.

## Compare the native graph command

This optional check runs from the StreamVibe checkout after `npm ci`.
On x86-64 Linux, use Bash, Git and Zig 0.17.1 to build the
[read-only CLI](https://github.com/roninjin10/streamvibe-cli-zig/tree/bf987af1587c9ff2bf0c20f71c1184b11d428858)
in a scratch directory. The first build downloads pinned dependencies.
Keep the existing JavaScript command on your path.

```sh
(
  set -eu
  trial=$(mktemp -d)
  trap 'rm -rf "$trial"' EXIT
  git clone -q https://github.com/roninjin10/streamvibe-cli-zig.git "$trial/cli"
  git -C "$trial/cli" checkout -q --detach bf987af1587c9ff2bf0c20f71c1184b11d428858
  (cd "$trial/cli" && zig build -Doptimize=ReleaseSafe)
  node test/compare-native.mjs "$trial/cli/zig-out/bin/streamvibe" examples/*.stream
)
```

Expect `Matched text and JSON for 3 pipelines in 3 files`. The check
compares `graph` and `graph --json` byte for byte. It fails on an empty
graph list, a nonzero exit, a diagnostic or a difference. To try your
own pipelines, replace the glob with trusted project files, each with at
least one pipeline. Use regular UTF-8 files of at most 1 MiB.

If a check fails, inspect the named file with the JavaScript command.
Keep using that command for type checking, builds and execution. The
subshell removes the trial binary on exit. No project settings change.

## Use from TypeScript

Run `npm run examples` to build the example modules. The compiler keeps paths under `dist/` and emits JS, declarations and maps back to the original source.

```ts
import { Effect } from "effect"
import { Outbox } from "./dist/examples/cdc-outbox.stream.js"

const report = await Effect.runPromise(Outbox())
```

For another ESM project, run `npm pack` in this checkout after `npm ci`. Copy the tarball into the other project's root and save the first example above as `numbers.stream`. From that directory, run

```sh
npm install --save-exact ./streamvibe-0.1.0.tgz effect@4.2.1
npx --no-install streamvibe run numbers.stream
```

Expect 200 successful records. See [the installation test](test/package.sh) for a packed CLI check using the outbox.

Read the [language and CLI guide](docs/language.md), [agent skill](SKILL.md), [systems evidence](docs/evidence/README.md) and [measured comparison](docs/evidence/comparison.md).

## Tested diagnostic

<!-- smithers:examples -->
- A stage cannot use a batch size of zero. The compiler reports `SV1006`. [Test](https://github.com/roninjin10/streamvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests aae8d5af9e95c25874901382b0f3915ac0d90a7b07abc8890c347b39b94953fd -->
<!-- /smithers:examples -->

[Refresh this example](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the test.
