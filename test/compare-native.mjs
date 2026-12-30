// Run both installed commands on trusted project files, without loading the
// generated program. The comparison is opt-in and never changes PATH.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const reference = fileURLToPath(
  new URL("../bin/streamvibe.mjs", import.meta.url),
);

function output(exe, args) {
  const result = spawnSync(exe, args, {
    env: {},
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(`${exe} exited with ${result.signal ?? result.status}`);
  if (result.stderr.length) throw Error(`${exe} wrote to stderr`);
  return result.stdout;
}

export function compareGraphs(native, files, run = output) {
  if (!native || !isAbsolute(native) || !files.length)
    throw Error(
      "Usage: node test/compare-native.mjs /path/to/streamvibe file.stream ...",
    );
  if (run === output && realpathSync(native) === realpathSync(reference))
    throw Error("Choose the compiled native binary");
  let pipelines = 0;
  for (const file of files) {
    for (const mode of [["graph"], ["graph", "--json"]]) {
      const args = [...mode, file];
      const expected = run(process.execPath, [reference, ...args]);
      const actual = run(native, args);
      if (!expected.equals(actual))
        throw Error(`${mode.join(" ")} output differs for ${file}`);
      if (mode.includes("--json")) {
        const graphs = JSON.parse(expected.toString("utf8"));
        if (!Array.isArray(graphs) || !graphs.length)
          throw Error(`No pipelines found in ${file}`);
        pipelines += graphs.length;
      }
    }
  }
  return { files: files.length, pipelines };
}

if (import.meta.main) {
  try {
    const [native, ...files] = process.argv.slice(2);
    const result = compareGraphs(native, files);
    const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
    console.log(
      `Matched text and JSON for ${count(result.pipelines, "pipeline")} in ${count(result.files, "file")}`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
