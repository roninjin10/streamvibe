import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { lower } from "../src/compiler.mjs";

test("the documented .stream examples lower to VibeLang without diagnostics", () => {
  const examples = readdirSync("examples").filter(name => name.endsWith(".stream"));
  const guide = readFileSync("README.md", "utf8");
  for (const file of ["cdc-outbox.stream", "log-metrics.stream", "webhook-fanout.stream"]) {
    assert.ok(guide.includes(file), "missing README example " + file);
    assert.ok(examples.includes(file), "missing example file " + file);
  }
  for (const name of examples) {
    const fileName = "examples/" + name;
    const source = readFileSync(fileName, "utf8");
    const result = lower({ fileName, source });
    assert.deepEqual(result.diagnostics, [], fileName);
    assert.ok(result.code.trim(), fileName);
    assert.notEqual(result.code, source, fileName);
  }
});

test("Docs: A stage cannot use a batch size of zero. The compiler reports `SV1006`.", () => {
  const fileName = "examples/log-metrics.stream";
  const source = readFileSync(fileName, "utf8").replace("batch 50", "batch 0");
  const { diagnostics } = lower({ fileName, source });
  assert.ok(diagnostics.some(d => d.code === "SV1006" && d.line === 9),
    JSON.stringify(diagnostics));
});
