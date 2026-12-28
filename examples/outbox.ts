import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { Effect, Schema } from "effect";
import type { DeadLetter } from "streamvibe";

export type Change = { id: number; body: string; started: number };
export type Event = { id: number; account: string; started: number };
export type Enriched = Event & { region: string };
export type BadRecord = { _tag: "BadRecord" };
export type Busy = { _tag: "Busy" };
const payload = Schema.decodeUnknownSync(
  Schema.Struct({ account: Schema.String }),
);
const db = new DatabaseSync(":memory:");
db.exec(
  "CREATE TABLE outbox(id INTEGER PRIMARY KEY, body TEXT); CREATE TABLE replica(id INTEGER PRIMARY KEY, account TEXT, region TEXT); CREATE TABLE offsets(id INTEGER); INSERT INTO offsets VALUES(0); CREATE TABLE rejects(id INTEGER PRIMARY KEY, letter TEXT)",
);
export const latency: number[] = [];
const attempts = new Set<number>();
export function seed(size = 200) {
  db.exec(
    "DELETE FROM replica; DELETE FROM rejects; DELETE FROM outbox; UPDATE offsets SET id=0",
  );
  attempts.clear();
  latency.length = 0;
  const insert = db.prepare("INSERT INTO outbox VALUES(?,?)");
  for (let i = 1; i <= size; i++)
    insert.run(i, i % 10 ? JSON.stringify({ account: "acct-" + i }) : "{}");
}
seed();
export function* changes(): Generator<Change, void> {
  for (const row of db
    .prepare(
      "SELECT * FROM outbox WHERE id > (SELECT id FROM offsets) ORDER BY id",
    )
    .iterate()) {
    yield {
      id: Number(row.id),
      body: String(row.body),
      started: performance.now(),
    };
  }
}
export const open = Effect.sync(changes);
export const close = (cursor: ReturnType<typeof changes>) =>
  Effect.sync(() => cursor.return());
export function parse(change: Change): Event {
  return {
    id: change.id,
    started: change.started,
    ...payload(JSON.parse(change.body)),
  };
}
export const decode = (change: Change) =>
  Effect.try({
    try: () => parse(change),
    catch: (): BadRecord => ({ _tag: "BadRecord" }),
  });
export async function lookup(event: Event): Promise<Enriched> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (event.id % 13 === 0 && !attempts.has(event.id)) {
    attempts.add(event.id);
    throw new Error("Busy");
  }
  return { ...event, region: event.id % 2 ? "east" : "west" };
}
export const enrich = (event: Event) =>
  Effect.tryPromise({
    try: () => lookup(event),
    catch: (): Busy => ({ _tag: "Busy" }),
  });
const insert = db.prepare("INSERT OR REPLACE INTO replica VALUES(?,?,?)");
// IDs in this example are dense. A rejected item can finish before an earlier
// in-flight success, so only advance through the contiguous settled prefix.
const advance = db.prepare(
  "UPDATE offsets SET id=id+1 WHERE EXISTS (SELECT 1 FROM rejects WHERE rejects.id=offsets.id+1) OR EXISTS (SELECT 1 FROM replica WHERE replica.id=offsets.id+1)",
);
function settle(operation: () => void) {
  db.exec("BEGIN");
  try {
    operation();
    while (advance.run().changes) {}
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function write(event: Enriched) {
  settle(() => insert.run(event.id, event.account, event.region));
  latency.push(performance.now() - event.started);
}
export const commit = (event: Enriched) => Effect.sync(() => write(event));
const quarantine = db.prepare("INSERT OR REPLACE INTO rejects VALUES(?,?)");
export function dead(letter: DeadLetter<unknown, unknown>) {
  settle(() =>
    quarantine.run((letter.item as Change).id, JSON.stringify(letter)),
  );
}
export const reject = (letter: DeadLetter<unknown, unknown>) =>
  Effect.sync(() => dead(letter));
export function totals() {
  return db
    .prepare(
      "SELECT (SELECT count(*) FROM replica) AS ok, (SELECT count(*) FROM rejects) AS bad, id AS offset FROM offsets",
    )
    .get();
}

// Counts and a contiguous offset can still hide a swapped account, region or
// rejection. Check the seeded data outside the timed part of each benchmark.
export function firstSeedMismatch() {
  return db
    .prepare(
      `SELECT o.id FROM outbox o
       LEFT JOIN replica r ON r.id = o.id
       LEFT JOIN rejects q ON q.id = o.id
       WHERE CASE WHEN o.id % 10 = 0 THEN
         r.id IS NOT NULL OR json_extract(q.letter, '$.item.id') IS NOT o.id
         OR json_extract(q.letter, '$.stage') IS NOT 'Decode'
         OR json_extract(q.letter, '$.error._tag') IS NOT 'BadRecord'
       ELSE
         q.id IS NOT NULL OR r.account IS NOT ('acct-' || o.id)
         OR r.region IS NOT (CASE WHEN o.id % 2 = 1 THEN 'east' ELSE 'west' END)
       END
       ORDER BY o.id LIMIT 1`,
    )
    .get()?.id;
}
