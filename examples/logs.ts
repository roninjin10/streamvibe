import { Effect } from "effect";
import { openSync, readSync, closeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
export type Metric = { count: number; errors: number };
export type Malformed = { _tag: "Malformed" };
export type Normal = { _tag: "Normal" };
function* lines(): Generator<string, void> {
  const file = process.env.STREAMVIBE_NDJSON;
  if (!file) {
    for (let i = 0; i < 10003; i++)
      yield JSON.stringify({ status: i % 500 < 12 ? 500 : 200 });
    return;
  }
  const fd = openSync(file, "r"),
    buf = Buffer.alloc(16384),
    decoder = new StringDecoder();
  try {
    let tail = "",
      n;
    while ((n = readSync(fd, buf)) > 0) {
      const chunks = (tail + decoder.write(buf.subarray(0, n))).split("\n");
      tail = chunks.pop()!;
      yield* chunks;
    }
    tail += decoder.end();
    if (tail) yield tail;
  } finally {
    closeSync(fd);
  }
}
export const open = Effect.sync(lines);
export const close = (reader: ReturnType<typeof lines>) =>
  Effect.sync(() => reader.return());
export const aggregate = (batch: string[]) =>
  Effect.try({
    try: () => ({
      count: batch.length,
      errors: batch.filter((x) => JSON.parse(x).status >= 500).length,
    }),
    catch: (): Malformed => ({ _tag: "Malformed" }),
  });
export const anomaly = (m: Metric) =>
  m.errors / m.count > 0.1
    ? Effect.succeed(m)
    : Effect.fail<Normal>({ _tag: "Normal" });
export const alerts: Metric[] = [];
export const record = (m: Metric) =>
  Effect.sync(() => {
    alerts.push(m);
  });
