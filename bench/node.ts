import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as db from "../examples/outbox.js";

async function enrich(item: db.Event) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.lookup(item);
    } catch {
      if (attempt === 3) {
        db.dead({
          item,
          error: { _tag: "Busy" },
          attempt,
          stage: "Enrich",
          timestamp: Date.now(),
        });
        return;
      }
    }
  }
}

export async function run() {
  const decode = new Transform({
    objectMode: true,
    highWaterMark: 1,
    transform(item: db.Change, _encoding, next) {
      try {
        this.push(db.parse(item));
      } catch {
        db.dead({
          item,
          error: { _tag: "BadRecord" },
          attempt: 1,
          stage: "Decode",
          timestamp: Date.now(),
        });
      }
      next();
    },
  });
  async function* ordered(source: AsyncIterable<db.Event>) {
    let pending: Promise<db.Enriched | undefined>[] = [];
    for await (const item of source) {
      pending.push(enrich(item));
      if (pending.length === 4) {
        for (const row of await Promise.all(pending)) if (row) yield row;
        pending = [];
      }
    }
    for (const row of await Promise.all(pending)) if (row) yield row;
  }
  const sink = new Writable({
    objectMode: true,
    highWaterMark: 1,
    write(row: db.Enriched, _encoding, next) {
      try {
        db.write(row);
        next();
      } catch (error) {
        next(error as Error);
      }
    },
  });
  await pipeline(
    Readable.from(db.changes(), { highWaterMark: 1 }),
    decode,
    ordered,
    sink,
  );
}
