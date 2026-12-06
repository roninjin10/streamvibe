import { Stream, Effect } from "effect";
import * as db from "../examples/outbox.js";

function decode(item: db.Change) {
  return Effect.gen(function* () {
    const result = yield* Effect.result(db.decode(item));
    if (result._tag === "Success") return [result.success];
    yield* db.reject({
      item,
      stage: "Decode",
      error: result.failure,
      attempt: 1,
      timestamp: Date.now(),
    });
    return [];
  });
}
function enrich(item: db.Event) {
  return Effect.gen(function* () {
    const result = yield* Effect.result(
      Effect.retry(db.enrich(item), { times: 2 }),
    );
    if (result._tag === "Success") return [result.success];
    yield* db.reject({
      item,
      stage: "Enrich",
      error: result.failure,
      attempt: 3,
      timestamp: Date.now(),
    });
    return [];
  });
}
export async function run() {
  await Effect.runPromise(
    Effect.acquireUseRelease(
      db.open,
      (cursor) =>
        Stream.fromIterable(cursor, { chunkSize: 1 }).pipe(
          Stream.mapEffect(decode),
          Stream.flattenIterable,
          Stream.grouped(4),
          Stream.mapEffect((rows) =>
            Effect.forEach(rows, enrich, { concurrency: 4 }),
          ),
          Stream.flattenIterable,
          Stream.flattenIterable,
          Stream.runForEach((row) => Effect.uninterruptible(db.commit(row))),
        ),
      db.close,
    ),
  );
}
