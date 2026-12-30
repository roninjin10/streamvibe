import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze } from "streamvibe/compiler";

const graph = [
  "source Rows -> number { yield 1 }",
  "sink Save (in: number) { run(n) {} }",
  "pipeline Write { from Rows |> to Save }",
].join("\n");

function after(prefix) {
  const source = prefix + "\n" + graph;
  const result = analyze({ source });
  assert.deepEqual(result.diagnostics, [], prefix);
  assert.ok(result.code.startsWith(prefix + "\n"), prefix);
  const control = prefix.replace(/[^\r\n]/g, " ") + "\n" + graph;
  assert.equal(
    result.code.slice(prefix.length),
    analyze({ source: control }).code.slice(prefix.length),
    prefix,
  );
  assert.match(result.code, /export effect function\* Rows\(/, prefix);
  assert.deepEqual(
    result.graphs.map((g) => g.name),
    ["Write"],
    prefix,
  );
}

test("division after postfix assertions leaves later declarations visible", () => {
  after("function half(a?:number) { return a! / 2 } // half");
  after("function part(a?:number) { return a!! / 2 } // part");
  after("function part(a?:number) { return (a)! / 2 } // part");
});
test("keyword property names cannot start a regex after the property", () => {
  for (const property of ["in", "return", "typeof", "await", "default", "if"]) {
    after("function half(o) { return o." + property + " / 2 } // half");
    after("function half(o) { return o?." + property + " / 2 } // half");
  }
  after("function half(o) { return o.if(1) / 2 } // half");
});
test("a regex after a control header cannot unbalance declarations", () => {
  for (const line of [
    "if (enabled(x)) /{/.test(x);",
    "while (ok) /{/.test(s);",
    "for (const x of xs) /{/.test(x);",
    "async function f() { for await (const x of xs) /{/.test(x); }",
    "if (x) f(); else /{/.test(x);",
    "do /{/.test(x); while (x);",
    "export default /{/.test(s);",
  ])
    after(line);
});
test("prefix negation and ordinary calls keep their slash meanings", () => {
  after("function valid(x) { return !/{/.test(x) }");
  after("const x = !!/{/.test(s);");
  after("function half(f) { return f(true) / 2 } // half");
  after("function half(x) { return (x) / 2 } // half");
  after("function half(a) { return a++ / 2 } // half");
  after("function f(x) { x\n !/{/.test(x); }");
});
test("record types after type operators remain in the signature", () => {
  for (const type of [
    "readonly {id: string}[]",
    "keyof {id: string}",
    "ns.readonly",
    "(x: unknown) => x is { id: string }",
    "(x: unknown) => asserts x is { id: string }",
    "() => this is { data: { id: number } }",
    "(is: unknown) => is is { id: string }",
    "is",
    "ns.is",
    "() => is",
    "() => typeof is",
    "(x: unknown) => x is is",
    "T extends {tag: 1} ? {id: string} : {id: number}",
  ]) {
    const source = [
      "source Rows -> " + type + " { yield row }",
      "stage Id (in: " + type + ") -> " + type + " { run(x) { return x } }",
      "sink Save (in: " + type + ") { run(x) {} }",
      "pipeline Write { from Rows |> Id |> to Save }",
    ].join("\r\n");
    const result = analyze({ source });
    assert.deepEqual(result.diagnostics, [], type);
    assert.ok(
      result.code.includes("__svStream.Stream<" + type + " > { yield row }"),
    );
    assert.ok(result.code.includes("function Id(x: " + type + "): " + type));
    assert.equal(result.graphs[0].name, "Write");
  }
});
test("a contextual identifier can end a statement before a function declaration", () => {
  after("const input = cached ??\n  source\nfunction load() { return 1 }");
});

test("type keys compare tokens without merging token boundaries", () => {
  const source = [
    "source Rows -> keyof T {}",
    "stage Id (in: keyofT) -> keyof T { run(x) { return x } }",
    "sink Save (in: keyof /* type */ T) { run(x) {} }",
    "pipeline Write { from Rows |> Id |> to Save }",
  ].join("\n");
  const { diagnostics } = analyze({ source });
  assert.deepEqual(
    diagnostics.map((d) => d.message),
    ["Rows emits keyof T but Id expects keyofT"],
  );
});

test("a literal type cannot collide with a compound type ID", () => {
  const source = [
    "source Rows -> Array<string> {}",
    "sink Save (in: 0) { run(x) {} }",
    "pipeline Write { from Rows |> to Save }",
  ].join("\n");
  const { diagnostics } = analyze({ source });
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["SV1002"],
  );
});

test("of separates loop bindings but also works as an ordinary name", () => {
  for (const prefix of [
    "function half(of) { return of / 2 } // half",
    "function half(o) { return o.of / 2 } // half",
    "function half(o) { return o?.of / 2 } // half",
    "for (const x of of / 2) f(x); // half",
    "for (const x of o.of / 2) f(x); // half",
    "for (const of of /{/.exec(s)) f(of);",
    "for (const { x } of /{/.exec(s)) f(x);",
    "async function f() { for await (const x of /{/.exec(s)) g(x); }",
    "for (const x of /{/.exec(s)) f(x);",
  ]) {
    after(prefix);
  }
});

test("a regex after a block leaves the following declarations visible", () => {
  for (const prefix of [
    "{} /{id/.test(text);",
    "if (ok) { run(); } /{id/.test(text);",
    "switch (value) {} /{id/.test(text);",
    "try {} catch {} /{id/.test(text);",
    "function f() {} /{id/.test(text);",
    "const hits = [.../{id/.exec(text) ?? []];",
  ]) after(prefix);
});

test("a slash after a value still divides, including after a generic assertion", () => {
  for (const prefix of [
    "const n = {} / 2; // object",
    "const n = function() {} / 2; // expression",
    "function f(x) { return x as Unit<T> / 2 } // ratio",
    "function f(x) { return x as A<B<C>> / 2 } // nested",
    "const above = value > /{id/.test(text);",
  ]) after(prefix);
});
