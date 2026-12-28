import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { Effect } from "effect";
import { Outbox } from "../dist/examples/cdc-outbox.stream.js";
import * as db from "../dist/examples/outbox.js";
import { run as node } from "../dist/bench/node.js";
import { run as effect } from "../dist/bench/effect.js";
import assert from "node:assert/strict";
const n = 4000;
const cases = [
  [
    "StreamVibe",
    "examples/cdc-outbox.stream",
    () => Effect.runPromise(Outbox()),
  ],
  ["Raw Effect Stream", "bench/effect.ts", effect],
  ["Node streams", "bench/node.ts", node],
];
const samples = cases.map(() => []);
for (let round = -1; round < 5; round++) {
  for (let j = 0; j < 3; j++) {
    const i = (j + round + 3) % 3;
    db.seed(n);
    const start = performance.now();
    await cases[i][2]();
    const elapsed = performance.now() - start;
    assert.deepEqual({ ...db.totals() }, { ok: 3600, bad: 400, offset: 4000 });
    assert.equal(db.latency.length, 3600);
    assert.equal(db.firstSeedMismatch(), undefined, cases[i][0] + " outbox row");
    if (round >= 0)
      samples[i].push({
        elapsed,
        rate: (n * 1000) / elapsed,
        p50: q(db.latency, 0.5),
        p95: q(db.latency, 0.95),
      });
  }
}
function q(xs, p) {
  return xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
}
const rows = cases.map(([name, path], i) => {
  const src = readFileSync(path, "utf8");
  const median = (k) =>
    q(
      samples[i].map((x) => x[k]),
      0.5,
    );
  return [
    "[" + name + "](../../" + path + ")",
    src.trimEnd().split("\n").length,
    encode(src).length,
    Math.round(median("rate")),
    median("p50").toFixed(3),
    median("p95").toFixed(3),
  ].join(" | ");
});
mkdirSync("docs/evidence", { recursive: true });
writeFileSync(
  "docs/evidence/samples.json",
  JSON.stringify(
    {
      node: process.version,
      n,
      samples: Object.fromEntries(cases.map(([name], i) => [name, samples[i]])),
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  "docs/evidence/comparison.md",
  [
    "# Outbox comparison",
    "",
    "Cloudflare Sandbox, four vCPUs, Node " +
      process.version +
      ", Effect 4.2.1, VibeLang 0.0.16. Reproduce with `npm ci && npm run bench`. [Per-run observations](samples.json).",
    "",
    "Implementation | LOC | Tokens | Input rows/s | p50 ms | p95 ms",
    "---|---:|---:|---:|---:|---:",
    ...rows,
    "",
    "Each implementation reads the same in-memory SQLite outbox, decodes with Effect Schema, quarantines invalid payloads, enriches in ordered groups of up to four with two retries, and commits a replica row and checkpoint in one transaction. Every run asserts 3,600 commits, 400 rejects and final offset 4,000. The checkpoint advances through contiguous successful or quarantined IDs.",
    "",
    "One warm-up and five measured passes per implementation, rotating execution order. Each column reports the median of five runs. Throughput includes failures and excludes database seeding, startup and compilation. Per-success latency starts at cursor read and ends after SQLite commit, including queue time. The shared [adapter](../../examples/outbox.ts) uses setImmediate for lookup and injects transient failures. These figures describe local scheduling and SQLite overhead, not a remote database or network.",
    "",
    "Counts cover the linked pipeline files, including imports and blank lines, using gpt-tokenizer o200k_base. All share the same adapter. The raw baselines implement the workload without StreamVibe telemetry or its static checks. Node writes synchronously and has no Effect fiber cancellation model. The smaller source trades runtime overhead for explicit policies and checked wiring.",
    "",
  ].join("\n"),
);
console.log(rows);
