import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect, Stream } from "effect";
import { batch, start, stats, step } from "../dist/runtime.js";

const baseSeed = Number(process.env.CHUNK_SEED ?? 20261227);
const cases = Number(process.env.CHUNK_CASES ?? 30);
assert.ok(Number.isSafeInteger(baseSeed), "CHUNK_SEED must be an integer");
assert.ok(Number.isSafeInteger(cases) && cases > 0, "CHUNK_CASES must be positive");

// mulberry32: returns an integer in [min, max].
function generator(seed) {
  let state = seed >>> 0;
  return (min, max) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return min + (((t ^ (t >>> 14)) >>> 0) % (max - min + 1));
  };
}
function cut(items, nextSize) {
  const chunks = [];
  for (let i = 0; i < items.length; ) {
    const size = nextSize();
    chunks.push(items.slice(i, i + size));
    i += size;
  }
  return chunks;
}
// Every layout carries the same items; only the upstream chunk edges move.
function layouts(items, edge, int) {
  let turn = 0;
  return {
    whole: [items],
    singles: cut(items, () => 1),
    straddling: cut(items, () => (turn++ % 2 ? edge + 1 : Math.max(1, edge - 1))),
    ragged: cut(items, () => int(1, 7)),
  };
}
// The ragged layout also stalls past the 10 ms window to force a partial flush.
const feed = (chunks, layout) =>
  Stream.flatMap(Stream.fromIterable(chunks.entries()), ([index, chunk]) => {
    const items = Stream.fromIterable(chunk);
    return layout === "ragged" && index === 1
      ? Stream.unwrap(Effect.as(Effect.sleep("15 millis"), items))
      : items;
  });
const dispatch = (jobs) =>
  Effect.all(jobs, { concurrency: "unbounded", discard: true });
const keyOf = (item) => Array.isArray(item) ? item[0] : item;

// Fails the first failures[key] attempts; later items in a window finish sooner.
function worker(failures) {
  const seen = { attempts: new Map(), active: 0, peak: 0 };
  const run = (item) =>
    Effect.gen(function* () {
      const id = keyOf(item);
      const attempt = (seen.attempts.get(id) ?? 0) + 1;
      seen.attempts.set(id, attempt);
      seen.peak = Math.max(seen.peak, ++seen.active);
      for (let n = 3 - (id % 4); n > 0; n--) yield* Effect.yieldNow;
      seen.active--;
      if (attempt <= failures[id]) return yield* Effect.fail({ id, attempt });
      return item;
    });
  return { seen, run };
}
async function explore(makePlan, check) {
  for (let i = 0; i < cases; i++) {
    const seed = baseSeed + i;
    const int = generator(seed);
    const plan = makePlan(int);
    const ids = Array.from({ length: plan.length }, (_, id) => id);
    const shapes = layouts(ids, plan.size ?? plan.concurrency, int);
    for (const [layout, chunks] of Object.entries(shapes)) {
      try {
        await check(plan, ids, feed(chunks, layout));
      } catch (cause) {
        const replay = `CHUNK_SEED=${seed} CHUNK_CASES=1 node --test test/chunking.test.mjs`;
        const sizes = chunks.map((chunk) => chunk.length);
        const detail = JSON.stringify({ layout, sizes, plan }, (_, value) =>
          value === Infinity ? "Infinity" : value,
        );
        throw new Error(`replay: ${replay}\n${detail}`, { cause });
      }
    }
  }
}

test("chunk edges never change batches, retries, routing or weights", { timeout: 60_000 }, async () => {
  const makePlan = (int) => {
    const length = int(0, 40);
    const failures = () =>
      Array.from({ length }, () => [0, 0, 0, 1, 2, 3][int(0, 5)]);
    return {
      length,
      size: int(1, 6),
      outerSize: int(1, 4),
      concurrency: [int(1, 5), int(1, 5)],
      retries: int(0, 2),
      failures: [failures(), failures()],
    };
  };
  await explore(makePlan, async (plan, ids, source) => {
    const { size, outerSize, concurrency, retries, failures } = plan;
    const [first, second] = failures.map(worker);
    const s = stats();
    const letters = [];
    const kept = step(start(source, s), first.run,
      { name: "First", concurrency: concurrency[0], retries, onError: "skip" }, s, dispatch);
    const routed = step(batch(kept, size), second.run,
      { name: "Second", concurrency: concurrency[1], retries, onError: "deadLetter" }, s, dispatch,
      (letter) => Effect.sync(() => letters.push(letter)));
    const actual = await Effect.runPromise(Stream.runCollect(batch(routed, outerSize)));

    // The reference uses plain arrays and knows nothing about chunks or windows.
    const survivors = ids.filter((id) => failures[0][id] <= retries);
    const groups = cut(survivors, () => size);
    const recovers = (group) => failures[1][group[0]] <= retries;
    const bad = groups.filter((group) => !recovers(group));
    const tries = (keys, budget) =>
      new Map(keys.map((id) => [id, Math.min(budget[id], retries) + 1]));

    assert.deepEqual(
      Array.from(actual),
      cut(groups.filter(recovers), () => outerSize).map((value) => ({
        value,
        weight: value.flat().length,
      })),
    );
    assert.deepEqual(first.seen.attempts, tries(ids, failures[0]));
    assert.deepEqual(second.seen.attempts, tries(groups.map(keyOf), failures[1]));
    // Letters inside one window arrive in completion order.
    assert.deepEqual(
      letters
        .map(({ timestamp, ...letter }) => letter)
        .sort((a, b) => keyOf(a.item) - keyOf(b.item)),
      bad.map((item) => ({
        stage: "Second",
        item,
        error: { id: item[0], attempt: retries + 1 },
        attempt: retries + 1,
      })),
    );
    assert.equal(s.processed, ids.length);
    assert.equal(s.skipped, ids.length - survivors.length);
    assert.equal(s.deadLettered, bad.flat().length);
    assert.ok(first.seen.peak <= concurrency[0], "first stage exceeded its limit");
    assert.ok(second.seen.peak <= concurrency[1], "second stage exceeded its limit");
    assert.ok(s.peakInFlight <= Math.max(...concurrency), "telemetry exceeded the limit");
  });
});

test("a terminal failure delivers only whole windows before it", { timeout: 60_000 }, async () => {
  const makePlan = (int) => {
    const length = int(5, 35);
    const retries = int(0, 2);
    const failAt = int(0, length - 1);
    const failures = Array.from({ length }, () => int(0, retries));
    failures[failAt] = Infinity;
    return { length, retries, failAt, failures, concurrency: int(1, 5) };
  };
  await explore(makePlan, async (plan, ids, source) => {
    const { concurrency, retries, failAt, failures } = plan;
    const { seen, run } = worker(failures);
    const s = stats();
    const letters = [];
    const delivered = [];
    const output = step(start(source, s), run,
      { name: "Fatal", concurrency, retries, onError: "fail" }, s, dispatch,
      (letter) => Effect.sync(() => letters.push(letter)));
    const result = await Effect.runPromise(
      Effect.result(
        Stream.runForEach(output, (row) => Effect.sync(() => delivered.push(row.value))),
      ),
    );

    assert.equal(result._tag, "Failure");
    assert.deepEqual(result.failure, { id: failAt, attempt: retries + 1 });
    assert.deepEqual(delivered, ids.slice(0, delivered.length));
    // Timing may shrink a window, so its start is bounded rather than fixed.
    assert.ok(
      delivered.length <= failAt && delivered.length > failAt - concurrency,
      `delivered ${delivered.length} rows before failure at ${failAt}`,
    );
    assert.ok(
      seen.attempts.size <= delivered.length + concurrency,
      "work started beyond the failing window",
    );
    assert.deepEqual(letters, []);
    assert.equal(s.skipped + s.deadLettered, 0);
  });
});

test("timed-out attempts release their resources before retry and dead letter", { timeout: 5000 }, async () => {
  const events = [];
  const telemetry = stats();
  const work = () => Effect.gen(function* () {
    events.push("start");
    yield* Effect.addFinalizer(() => Effect.sync(() => events.push("close")));
    return yield* Effect.never;
  });
  const output = step(
    start(Stream.make(7), telemetry),
    work,
    { name: "Timed", concurrency: 1, retries: 1, timeout: "10 millis", onError: "deadLetter" },
    telemetry,
    dispatch,
    ({ item, attempt, error }) => Effect.sync(() => events.push([item, attempt, error._tag])),
  );
  assert.deepEqual(Array.from(await Effect.runPromise(Stream.runCollect(output))), []);
  assert.deepEqual(events, ["start", "close", "start", "close", [7, 2, "TimeoutError"]]);
  assert.equal(telemetry.deadLettered, 1);
});
