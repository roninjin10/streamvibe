#!/usr/bin/env node
import fs from "node:fs";
import { dirname, resolve, relative, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { spawnSync } from "node:child_process";
import { decode, encode } from "@jridgewell/sourcemap-codec";
import { analyze } from "../src/compiler.mjs";
import { Effect } from "effect";
const read = (p) => fs.readFileSync(p, "utf8");
const usage =
  "streamvibe lower|graph [--json]|run file.stream | check|build files... | prompt";
const [cmd, ...args] = process.argv.slice(2);
function column(m, l, c) {
  const seg = m?.segments.find(
    ({ lowered: x }) =>
      x.line === l && x.column <= c && c < x.column + x.length,
  );
  return seg ? seg.source.column + c - seg.lowered.column : 1;
}
function maps(m) {
  const base = join("dist", m.file);
  for (const ext of [".js", ".d.ts"]) {
    const path = base + ext + ".map",
      map = JSON.parse(read(path));
    const lines = decode(map.mappings);
    for (const line of lines)
      for (const seg of line)
        if (seg.length > 1) seg[3] = column(m, seg[2] + 1, seg[3] + 1) - 1;
    map.mappings = encode(lines);
    map.sources = [relative(dirname(path), m.file)];
    map.sourcesContent = [m.source];
    fs.writeFileSync(path, JSON.stringify(map));
  }
  fs.copyFileSync(base + ".d.ts", base + ".d.vibe.ts");
}
function compile(mods, emit) {
  const dir = fs.mkdtempSync(".streamvibe-"),
    config = join(dir, "tsconfig.json"),
    created = [];
  try {
    for (const m of mods) {
      const path = m.file + ".vibe";
      fs.writeFileSync(path, m.code, { flag: "wx" });
      created.push(path);
    }
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          strict: true,
          types: ["node"],
          typeRoots: [
            dirname(
              dirname(
                fileURLToPath(import.meta.resolve("@types/node/package.json")),
              ),
            ),
            resolve("node_modules/@types"),
          ],
          skipLibCheck: true,
          rootDir: resolve("."),
          outDir: resolve("dist"),
          declaration: true,
          declarationMap: true,
          sourceMap: true,
          noEmitOnError: true,
        },
        files: created.map((f) => resolve(f)),
        vibe: { sidecarDir: "types" },
      }),
    );
    const vibe = join(
      dirname(fileURLToPath(import.meta.resolve("vibelang/package.json"))),
      "bin/vibelang",
    );
    const result = spawnSync(
      vibe,
      ["-p", config, "--pretty", "false", ...(emit ? [] : ["--noEmit"])],
      { encoding: "utf8" },
    );
    if (result.error) throw result.error;
    const modulesByPath = new Map(mods.map((m) => [resolve(m.file), m]));
    const output = (result.stdout + result.stderr).replace(
      /([^\n]+?\.stream)\.vibe\((\d+),(\d+)\)/g,
      (_, p, l, c) =>
        p + "(" + l + "," + column(modulesByPath.get(resolve(p)), +l, +c) + ")",
    );
    if (result.status !== 0) throw Error(output.trim() || "vibe failed");
    if (output) process.stderr.write(output);
    if (emit) mods.forEach(maps);
  } finally {
    for (const path of created) fs.unlinkSync(path);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
async function main() {
  if (cmd === "prompt")
    return process.stdout.write(read(new URL("../SKILL.md", import.meta.url)));
  if (!cmd || ["help", "--help"].includes(cmd)) return console.log(usage);
  const json = cmd === "graph" && args.includes("--json");
  const files = json ? args.filter((x) => x !== "--json") : args;
  if (
    !["graph", "lower", "check", "build", "run"].includes(cmd) ||
    !files.length ||
    (!["check", "build"].includes(cmd) && files.length !== 1)
  )
    throw Error(usage);
  const mods = files.map((path) => {
    const file = relative(".", resolve(path));
    if (!file.endsWith(".stream") || file.startsWith("../"))
      throw Error("Expected .stream file inside project");
    const source = read(file);
    return { file, source, ...analyze({ source, fileName: file }) };
  });
  const errors = mods.flatMap(({ file, diagnostics }) =>
    diagnostics
      .toSorted((a, b) => a.line - b.line || a.column - b.column)
      .map(
        ({ line, column, code, message }) =>
          `${file}(${line},${column}): ${code} ${message}`,
      ),
  );
  if (errors.length) {
    if (
      cmd === "check" &&
      mods.every((m) => m.diagnostics.every((d) => d.code === "SV1002"))
    ) {
      try {
        compile(mods, false);
      } catch (e) {
        errors.push(e.message);
      }
    }
    throw Error(errors.join("\n"));
  }
  const m = mods[0];
  if (cmd === "lower") return process.stdout.write(m.code);
  if (cmd === "graph") {
    if (json) return console.log(JSON.stringify(m.graphs, null, 2));
    for (const g of m.graphs)
      console.log(
        g.name +
          ": " +
          [
            g.from,
            ...g.stages.map(
              (s) =>
                s.name +
                "[" +
                s.concurrency +
                ", " +
                s.onError +
                (s.batch ? ", batch " + s.batch : "") +
                "]",
            ),
            g.to + (g.atomic ? " [atomic]" : ""),
          ].join(" -> ") +
          (g.dlq ? " | dlq " + g.dlq : ""),
      );
    return;
  }
  compile(mods, cmd !== "check");
  if (cmd === "run") {
    if (!m.graphs.length) throw Error("No pipeline declared");
    const module = await import(pathToFileURL(resolve("dist", m.file + ".js")));
    for (const g of m.graphs)
      console.log(
        JSON.stringify({
          pipeline: g.name,
          ...(await Effect.runPromise(module[g.name]())),
        }),
      );
  }
}
main().catch((e) => {
  console.error(e instanceof Error && e.message ? e.message : inspect(e));
  process.exitCode = 1;
});
