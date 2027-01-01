import { test } from "node:test";
import assert from "node:assert/strict";
import { Cause, Effect, Exit, Stream } from "effect";
import { batch, start, stats, step } from "../dist/runtime.js";

const dispatch = (jobs) =>
  Effect.all(jobs, { concurrency: "unbounded", discard: true });
const groups = [[0, 1], [2, 3], [4]];

// A number means success on that attempt. Otherwise retries run out and
// the queue either accepts or rejects the batch. Only the prefix through
// the first rejection is observable by a sequential worker.
function model(plan, retries) {
  const rejected = plan.indexOf("reject");
  const prefix = rejected < 0 ? plan : plan.slice(0, rejected + 1);
  const attempts = prefix.map((outcome) =>
    typeof outcome === "number" ? outcome : retries + 1,
  );
  const delivered = [];
  const letters = [];
  let deadLettered = 0;
  for (const [i, outcome] of prefix.entries()) {
    const item = groups[i];
    if (typeof outcome === "number") {
      delivered.push({ value: item[0], weight: item.length });
    } else {
      letters.push({
        stage: "Store",
        item,
        error: { id: item[0], attempt: retries + 1 },
        attempt: retries + 1,
      });
      if (outcome === "accept") deadLettered += item.length;
    }
  }
  return {
    attempts,
    delivered,
    letters,
    deadLettered,
    failure: rejected < 0 ? null : { rejected: groups[rejected][0] },
  };
}

async function observe(plan, retries) {
  const s = stats();
  const attempts = [];
  const delivered = [];
  const letters = [];
  const input = batch(start(Stream.fromIterable([0, 1, 2, 3, 4]), s), 2);
  const output = step(
    input,
    ([id]) =>
      Effect.suspend(() => {
        const i = id / 2;
        const attempt = (attempts[i] ?? 0) + 1;
        attempts[i] = attempt;
        return attempt === plan[i]
          ? Effect.succeed(id)
          : Effect.fail({ id, attempt });
      }),
    { name: "Store", concurrency: 1, retries, onError: "deadLetter" },
    s,
    dispatch,
    ({ timestamp, ...letter }) =>
      Effect.suspend(() => {
        letters.push(letter);
        const id = letter.item[0];
        return plan[id / 2] === "reject"
          ? Effect.fail({ rejected: id })
          : Effect.void;
      }),
  );
  const result = await Effect.runPromise(
    Effect.result(
      Stream.runForEach(output, (row) =>
        Effect.sync(() => delivered.push(row)),
      ),
    ),
  );
  assert.equal(s.skipped, 0);
  return {
    attempts,
    delivered,
    letters,
    deadLettered: s.deadLettered,
    failure: result._tag === "Failure" ? result.failure : null,
  };
}

test("only acknowledged dead letters count and a rejected write ends the route", async () => {
  // All 3^3 + 4^3 + 5^3 = 216 plans, including rejection of a partial batch.
  for (const retries of [0, 1, 2]) {
    const outcomes = Array.from({ length: retries + 1 }, (_, i) => i + 1);
    outcomes.push("accept", "reject");
    for (const first of outcomes)
      for (const second of outcomes)
        for (const last of outcomes) {
          const plan = [first, second, last];
          assert.deepEqual(
            await observe(plan, retries),
            model(plan, retries),
            JSON.stringify({ plan, retries }),
          );
        }
  }
});

test("a defect in a queue write closes its scope and bypasses stage retries", async () => {
  const s = stats();
  const events = [];
  const defect = new Error("queue unavailable");
  const output = step(
    start(Stream.make(1, 2), s),
    (id) =>
      Effect.gen(function* () {
        events.push(["run", id]);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => events.push("close worker")),
        );
        return yield* Effect.fail("invalid");
      }),
    { name: "Check", concurrency: 1, retries: 1, onError: "deadLetter" },
    s,
    dispatch,
    ({ item }) =>
      Effect.gen(function* () {
        events.push(["write", item]);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => events.push("close queue")),
        );
        return yield* Effect.die(defect);
      }),
  );
  const exit = await Effect.runPromiseExit(Stream.runDrain(output));
  assert.ok(Exit.isFailure(exit));
  assert.equal(Cause.findDefect(exit.cause).success, defect);
  assert.deepEqual(events, [
    ["run", 1],
    "close worker",
    ["run", 1],
    "close worker",
    ["write", 1],
    "close queue",
  ]);
  assert.equal(s.deadLettered, 0);
});
