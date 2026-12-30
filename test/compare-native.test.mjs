import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { compareGraphs } from "./compare-native.mjs";

const native = resolve("zig-out/bin/streamvibe");
const files = ["a file.stream", "b.stream"];

function reply(args) {
  return Buffer.from(
    args.includes("--json") ? '[{"name":"Demo"}]\n' : "Demo\n",
  );
}

test("compare both graph formats for every input, keeping paths intact", () => {
  const calls = [];
  const result = compareGraphs(native, files, (exe, args) => {
    if (exe === native) calls.push(args);
    return reply(args);
  });
  assert.deepEqual(result, { files: 2, pipelines: 2 });
  assert.deepEqual(calls, [
    ["graph", files[0]],
    ["graph", "--json", files[0]],
    ["graph", files[1]],
    ["graph", "--json", files[1]],
  ]);
});

test("a one-byte difference in either format fails the comparison", () => {
  for (const json of [true, false]) {
    assert.throws(
      () =>
        compareGraphs(native, files, (exe, args) => {
          const bytes = reply(args);
          const change =
            exe === native &&
            args.at(-1) === files[1] &&
            args.includes("--json") === json;
          return change ? bytes.subarray(0, -1) : bytes;
        }),
      json
        ? /graph --json output differs for b.stream/
        : /graph output differs for b.stream/,
    );
  }
});

test("no comparison succeeds without input or with two empty graph lists", () => {
  assert.throws(() => compareGraphs("streamvibe", files), /Usage/);
  assert.throws(() => compareGraphs(native, []), /Usage/);
  assert.throws(
    () =>
      compareGraphs(native, files, (_, args) =>
        Buffer.from(args.includes("--json") ? "[]\n" : ""),
      ),
    /No pipelines/,
  );
});
