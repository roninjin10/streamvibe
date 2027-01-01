import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { lower, analyze } from "streamvibe/compiler";
const source = fs.readFileSync("test/smoke.stream", "utf8");
const parse = (source) => lower({ fileName: "sample.stream", source });
const cli = (...args) =>
  spawnSync(process.execPath, ["bin/streamvibe.mjs", ...args], {
    encoding: "utf8",
  });
test("each unsafe declaration gets its own diagnostic", () => {
  for (const [n, a, b] of [
    [1, "concurrency 4", "concurrency 0"],
    [1, "concurrency 4", "concurrency -2"],
    [1, "concurrency 4", "concurrency unbounded"],
    [2, "in: number", "in: string"],
    [3, "onError fail", "onError deadLetter"],
    [4, "|> Double", "|> Missing"],
    [4, "to Count", "to Other"],
    [4, "from Numbers", "from Else"],
    [4, "to Count", "to Count; dlq No"],
    [5, "pipeline Test", "source Numbers -> number { yield 0 }\npipeline Test"],
    [6, "retries 2", "retries -1"],
    [6, "retries 2", "batch 0"],
    [6, "retries 2", "batch -3"],
  ]) {
    const result = parse(source.replace(a, b));
    assert.ok(
      result.diagnostics.some((d) => d.code === "SV100" + n),
      JSON.stringify(result.diagnostics) + b,
    );
  }
});
test("wiring errors point to the failing use of each name", () => {
  const input = [
    "source Rows -> number { yield 1 }",
    "stage Format (in: number) -> string { onError deadLetter; run(n) { return String(n) } }",
    "sink Save (in: number) { run(n) {} }",
    "pipeline Write {",
    "  from Rows",
    "  |> Format",
    "  |> Format",
    "  |> to Save",
    "}",
  ].join("\r\n");
  assert.deepEqual(
    parse(input).diagnostics.map(({ code, line, column }) => [
      code, line, column,
    ]),
    [
      ["SV1003", 6, 6],
      ["SV1002", 7, 6],
      ["SV1003", 7, 6],
      ["SV1002", 8, 9],
    ],
  );
});
test("an incomplete route produces only a syntax error and no graph", () => {
  const { diagnostics, graphs } = analyze({
    source: "pipeline P { from Rows |> to }",
  });
  assert.deepEqual(diagnostics.map((d) => d.code), ["SV1000"]);
  assert.deepEqual(graphs, []);
});
test("graph locates unknown references in a multiline pipeline", (t) => {
  const dir = fs.mkdtempSync("graph-"),
    file = dir + "/bad.stream";
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(
    file,
    "pipeline P {\n  from Rows\n  |> Format\n  |> to Save\n  dlq Bad\n}",
  );
  const result = cli("graph", file);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.stderr.trimEnd().split("\n"), [
    file + "(2,8): SV1004 Unknown source Rows",
    file + "(3,6): SV1004 Unknown stage Format",
    file + "(4,9): SV1004 Unknown sink Save",
    file + "(5,7): SV1004 Unknown dlq Bad",
  ]);
});
test("contextual syntax and exact copied spans", () => {
  const ordinary =
    'const source = "stage Fake (in: string) {"; const pipeline = /}/;\n/*\nsource Fake -> number {\n*/\nconst x = `a ${{sink:1}.sink} }`;\nfunction stage(window:number){ return window }\n';
  assert.equal(parse(ordinary).code, ordinary);
  const original = ordinary + source.replaceAll("\n", "\r\n");
  const { segments, code, diagnostics } = parse(original);
  assert.deepEqual(diagnostics, []);
  assert.equal(code.split("\n").length, original.split("\n").length);
  function part(text, p) {
    return text
      .split("\n")
      [p.line - 1].slice(p.column - 1, p.column - 1 + p.length);
  }
  for (const s of segments)
    assert.equal(part(original, s.source), part(code, s.lowered));
  assert.match(code, /for concurrent\(4\)/);
  assert.match(code, /uninterruptible/);
  assert.equal(analyze({ source }).graphs[0].atomic, true);
});
test("check invokes vibe for incompatible edges and maps expression columns", () => {
  const dir = fs.mkdtempSync("negative-"),
    file = dir + "/bad.stream";
  try {
    fs.writeFileSync(
      file,
      source.replace("sink Count (in: number)", "sink Count (in: string)"),
    );
    let result = cli("check", file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SV1002/);
    assert.match(result.stderr, /bad\.stream\(8,\d+\).*TS2345/);
    const bad = source.replace("item*2", "item.missing");
    fs.writeFileSync(file, bad);
    result = cli("check", file);
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(
        "bad.stream(5," + (bad.split("\n")[4].indexOf("missing") + 1) + ")",
      ),
      result.stderr,
    );
    assert.match(result.stderr, /TS2339/);
    assert.deepEqual(fs.readdirSync(dir), ["bad.stream"]);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
test("regex literals and division do not hide declarations", () => {
  const graph =
    "source S -> number { yield 1 }\nsink K (in: number) { run(n) {} }\npipeline P { from S |> to K }\n";
  for (const prefix of [
    "const marker = /=\\{/;\n",
    "declare const optional: RegExp | undefined; const re = optional ?? /[{]/;\n",
    'const yes = true === /[{]/.test("{");\n',
    "let x = 8; x /= 2; ",
  ]) {
    const { diagnostics, graphs, code } = analyze({ source: prefix + graph });
    assert.ok(code.includes(prefix.trim()));
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(
      graphs.map((g) => g.name),
      ["P"],
    );
  }
});
test("signature comments leave generated punctuation and source lines intact", (t) => {
  const dir = fs.mkdtempSync("signature-"),
    file = dir + "/comments.stream";
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const input = source.replaceAll("in: number)", "in: number // units\n)");
  const { diagnostics, code } = parse(input);
  assert.deepEqual(diagnostics, []);
  assert.equal(code.split("\n").length, input.split("\n").length);
  fs.writeFileSync(file, input);
  const result = cli("check", file);
  assert.equal(result.status, 0, result.stderr);
});
test("wiring ignores trivia between tokens and preserves literal contents", () => {
  const graph = (input) =>
    parse(`source S -> { tag: 'a b' } { yield {tag:'a b'} }
sink K (in: ${input}) { run(item) {} }
pipeline P { from S |> to K }`);
  assert.deepEqual(graph("{tag: /* label */ 'a b'}").diagnostics, []);
  const { diagnostics } = graph("{tag:'ab'}");
  assert.deepEqual(diagnostics.map((d) => d.code), ["SV1002"]);
  assert.match(diagnostics[0].message, /'a b'.*'ab'/);
});
test("diagnostics use the column map of the reported file", () => {
  const dir = fs.mkdtempSync("negative-"),
    outer = dir + "/a.stream",
    // This path ends with the whole of the outer path.
    inner = dir + "/" + outer,
    bad = 'export const value: number = "text";\n';
  try {
    fs.mkdirSync(dir + "/" + dir);
    fs.writeFileSync(outer, "source S -> number { yield 1 }\n");
    fs.writeFileSync(inner, bad);
    for (const files of [
      [outer, inner],
      [inner, outer],
    ]) {
      const result = cli("check", ...files);
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr
          .replaceAll("\\", "/")
          .includes(inner + "(1," + (bad.indexOf("value") + 1) + ")"),
        result.stderr,
      );
      assert.match(result.stderr, /TS2322/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
test("graph prints ordered routes and exposes stage options in JSON", (t) => {
  const dir = fs.mkdtempSync("graph-"),
    file = dir + "/routes.stream";
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(
    file,
    [
      "source Rows -> number { yield 1 }",
      "stage Sum (in: number) -> number ! never {",
      '  batch 5; concurrency 2; retries 3; timeout "1 second"; onError deadLetter',
      "  run(rows) { return rows.reduce((a,b) => a+b, 0) }",
      "}",
      "sink Save (in: number) { atomic true; run(n) { void n } }",
      "sink Inspect (in: number) { run(n) { void n } }",
      "dlq Rejected (in: unknown) { void item }",
      "pipeline Summary { from Rows |> Sum |> to Save; dlq Rejected }",
      "pipeline Raw { from Rows |> to Inspect }",
    ].join("\n"),
  );
  const text = cli("graph", file);
  const { code } = parse(fs.readFileSync(file, "utf8"));
  assert.match(code, /__sv\.step\(__sv\.batch\(.*?,5\)/);
  assert.doesNotMatch(code, /"batch":/);
  assert.equal(text.status, 0, text.stderr);
  assert.equal(
    text.stdout.trimEnd(),
    "Summary: Rows -> Sum[2, deadLetter, batch 5] -> Save [atomic] | dlq Rejected\n" +
      "Raw: Rows -> Inspect",
  );
  const json = cli("graph", "--json", file);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), [
    {
      name: "Summary",
      from: "Rows",
      stages: [
        {
          name: "Sum",
          concurrency: 2,
          batch: 5,
          retries: 3,
          timeout: "1 second",
          onError: "deadLetter",
        },
      ],
      to: "Save",
      atomic: true,
      dlq: "Rejected",
    },
    { name: "Raw", from: "Rows", stages: [], to: "Inspect", atomic: false },
  ]);
  assert.deepEqual(fs.readdirSync(dir), ["routes.stream"]);
});
test("run emits one independent JSON report per pipeline in source order", (t) => {
  const dir = fs.mkdtempSync("run-"),
    file = dir + "/reports.stream";
  t.after(() => {
    fs.rmSync(dir, { recursive: true });
    fs.rmSync("dist/" + dir, { recursive: true, force: true });
  });
  fs.writeFileSync(
    file,
    [
      "source Pair -> number { yield 1; yield 2 }",
      "source Single -> number { yield 3 }",
      "sink Save (in: number) { run(n) { void n } }",
      "pipeline Two { from Pair |> to Save }",
      "pipeline One { from Single |> to Save }",
    ].join("\n"),
  );
  const result = cli("run", file);
  assert.equal(result.status, 0, result.stderr);
  const reports = result.stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    reports.map(({ pipeline, processed, succeeded, resourcesClosed }) => [
      pipeline,
      processed,
      succeeded,
      resourcesClosed,
    ]),
    [
      ["Two", 2, 2, true],
      ["One", 1, 1, true],
    ],
  );
});
test("run describes a typed failure that is not an Error", () => {
  const dir = fs.mkdtempSync("negative-"),
    file = dir + "/fail.stream";
  try {
    fs.writeFileSync(
      file,
      [
        'import { Effect } from "effect"',
        'export type Invalid = { _tag: "Invalid"; id: number }',
        "source One -> number { yield 7 }",
        "stage Reject (in: number) -> number ! Invalid {",
        '  run(id) { const err: Invalid = { _tag: "Invalid", id }; return try Effect.fail(err) }',
        "}",
        "sink Drop (in: number) { run(id) { void id } }",
        "pipeline Fails { from One |> Reject |> to Drop }",
        "",
      ].join("\n"),
    );
    const result = cli("run", file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid/);
    assert.match(result.stderr, /id: 7/);
    assert.doesNotMatch(result.stderr, /undefined/);
  } finally {
    fs.rmSync(dir, { recursive: true });
    fs.rmSync("dist/" + dir, { recursive: true, force: true });
  }
});
test("JS and declaration maps refer to the original module", () => {
  for (const ext of ["js", "d.ts"]) {
    const map = JSON.parse(
      fs.readFileSync("dist/test/smoke.stream." + ext + ".map"),
    );
    assert.equal(map.sourcesContent[0], source);
    assert.equal(map.sources[0], "../../test/smoke.stream");
    assert.ok(map.mappings.length);
  }
  assert.ok(fs.existsSync("dist/test/smoke.stream.d.vibe.ts"));
});

test("a bodyless sink reports exactly one braced declaration diagnostic", () => {
  assert.deepEqual(parse("sink Count").diagnostics, [
    {
      line: 1,
      column: 1,
      code: "SV1000",
      message: "Expected a braced sink declaration",
    },
  ]);
});

test("missing declaration bodies retain their kind and CRLF position", () => {
  for (const kind of ["source", "stage", "sink", "dlq", "pipeline"]) {
    for (const ending of [";", "", " {"]) {
      const input = "// header\r\n  " + kind + " Missing" + ending;
      assert.deepEqual(
        parse(input).diagnostics,
        [
          {
            line: 2,
            column: 3,
            code: "SV1000",
            message: "Expected a braced " + kind + " declaration",
          },
        ],
        input,
      );
    }
  }
});

test("repeated retries and sink batch policies report the offending key", () => {
  for (const [input, key] of [
    [
      "stage Retry (in: number) -> number { retries 1; retries 2; run(item) { return item } }",
      "retries",
    ],
    ["sink Count (in: number) { batch 2; run(item) {} }", "batch"],
  ]) {
    assert.deepEqual(
      parse(input).diagnostics,
      [
        {
          line: 1,
          column: input.lastIndexOf(key) + 1,
          code: "SV1000",
          message: "Unknown or repeated policy " + key,
        },
        {
          line: 1,
          column: 1,
          code: "SV1000",
          message: "Expected run(item) { ... }",
        },
      ],
      input,
    );
  }
});

test("inline record types and multiline signatures preserve source lines", () => {
  const src =
    "source Rows -> { id: number } { yield {id:1} }\nstage Read (in: {\n id:number\n}) -> number ! never { run(row){ return row.id } }";
  const m = parse(src);
  assert.deepEqual(m.diagnostics, []);
  assert.equal(m.code.split("\n").length, src.split("\n").length);
  assert.match(m.code, /Stream<\{ id: number \}/);
  assert.equal(
    parse("source instanceof Object").code,
    "source instanceof Object",
  );
});
test("only a signature delimiter separates the error type", () => {
  for (const clause of ["", " ! never"]) {
    const { code, diagnostics } = parse(
      `source S -> 'ok!'${clause} { yield 'ok!' }
stage Echo (in: 'ok!') -> 'ok!'${clause} { run(x) { return x } }
sink K (in: 'ok!') { run(x) {} }
pipeline P { from S |> Echo |> to K }`,
    );
    assert.deepEqual(diagnostics, []);
    assert.ok(
      code.includes(`__svStream.Stream<'ok!'${clause ? " , never" : ""} >`),
      code,
    );
    assert.ok(code.includes(`Echo(x: 'ok!'): 'ok!'${clause}`), code);
  }
});
