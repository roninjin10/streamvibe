import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect, Fiber, Exit, Cause, Stream } from "effect";
import { batch } from "../dist/runtime.js";
import {
  ImportRows,
  takeFive,
  Interrupt,
  Atomic,
  Deadline,
} from "../dist/test/proofs.stream.js";
import { state as s, samples } from "../dist/test/instrument.js";
import { setTimeout as sleep } from "node:timers/promises";
async function stop(effect, ready) {
  const fiber = Effect.runFork(effect);
  for (let i = 0; !ready() && i < 500; i++) await sleep(2);
  assert.ok(ready());
  await Effect.runPromise(Fiber.interrupt(fiber));
  const exit = await Effect.runPromise(Fiber.await(fiber));
  assert.ok(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause));
}
test("200 asynchronous records, 4 workers, ordered successes, 20 quarantined after retry", async () => {
  const stats = await Effect.runPromise(ImportRows());
  console.log(stats, { measuredPeak: s.peak, attempts: s.attempts });
  assert.equal(s.active, 0);
  assert.ok(s.peak > 1 && s.peak <= 4);
  assert.equal(stats.peakInFlight, s.peak);
  assert.equal(stats.processed, 200);
  assert.equal(stats.succeeded, 180);
  assert.equal(stats.deadLettered, 20);
  assert.equal(s.attempts, 240);
  assert.deepEqual(
    s.good,
    Array.from({ length: 200 }, (_, i) => i).filter((i) => i % 10),
  );
  assert.deepEqual(
    s.bad.map((x) => x.item).sort((a, b) => a - b),
    Array.from({ length: 20 }, (_, i) => i * 10),
  );
  for (const x of s.bad) {
    assert.deepEqual(x.error, { _tag: "Invalid", id: x.item });
    assert.equal(x.attempt, 3);
    assert.equal(x.stage, "Validate");
    assert.ok(x.timestamp > 0);
  }
});
test("infinite producer, slow pull, break at five, LIFO release", async () => {
  await Effect.runPromise(takeFive());
  console.log({
    produced: s.produced,
    consumed: s.consumed,
    ahead: s.ahead,
    closed: s.closed,
  });
  assert.equal(s.consumed, 5);
  assert.equal(s.produced, 7);
  assert.ok(s.ahead <= 3);
  assert.deepEqual(samples, [2, 2, 2, 2, 2]);
  assert.equal(s.handles, 0);
  assert.deepEqual(s.closed, [2, 1]);
});
test("fiber interruption closes both file descriptors", async () => {
  s.consumed = s.produced = s.ahead = 0;
  await stop(Interrupt(), () => s.consumed >= 5);
  assert.ok(s.produced - s.consumed <= 2);
  assert.equal(s.handles, 0);
  assert.deepEqual(s.closed, [2, 1, 2, 1]);
});
test("interrupt after write begins waits for checkpoint", async () => {
  await stop(Atomic(), () => s.events.length === 1);
  assert.deepEqual(s.events, ["start", "finish"]);
  assert.equal(s.handles, 0);
});
test("per-attempt timeout routes to skip", async () => {
  const stats = await Effect.runPromise(Deadline());
  assert.equal(stats.skipped, 200);
  assert.equal(stats.succeeded, 0);
});

test("a sparse infinite feed flushes a partial concurrency window", async () => {
  const { LowTraffic } = await import("../dist/test/proofs.stream.js");
  s.good.length = 0;
  await stop(LowTraffic(), () => s.good.length === 1);
  assert.deepEqual(s.good, [42]);
});
test("a slow sink bounds admission across a parallel stage", async () => {
  const { UnderLoad } = await import("../dist/test/proofs.stream.js");
  s.consumed = s.produced = s.ahead = 0;
  await stop(UnderLoad(), () => s.consumed >= 100);
  console.log({ aheadIncludingCurrent: s.ahead });
  assert.ok(s.ahead <= 11);
  assert.equal(s.handles, 0);
});

test("each sink invocation owns a scope", async () => {
  const { ScopedSink } = await import("../dist/test/proofs.stream.js");
  const stats = await Effect.runPromise(ScopedSink());
  assert.equal(stats.succeeded, 1);
  assert.equal(s.closed.at(-1), 1);
  assert.equal(s.handles, 0);
});

test("a downstream defect closes the source and propagates", async () => {
  const { Crash } = await import("../dist/test/proofs.stream.js");
  const before = s.closed.length;
  const exit = await Effect.runPromiseExit(Crash());
  assert.ok(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
  assert.deepEqual(s.closed.slice(before), [2, 1]);
  assert.equal(s.handles, 0);
});

test("batch preserves order and weights across full and partial groups", async () => {
  const rows = [2, 3, 5, 7, 11].map((weight, value) => ({ value, weight }));
  for (let length = 0; length <= rows.length; length++) {
    const input = rows.slice(0, length);
    for (const size of [1, 2, 3, 6]) {
      const groups = await Effect.runPromise(
        Stream.runCollect(batch(Stream.fromIterable(input), size)),
      );
      const expected = [];
      for (let i = 0; i < length; i += size) {
        const group = input.slice(i, i + size);
        expected.push({
          value: group.map((row) => row.value),
          weight: group.reduce((sum, row) => sum + row.weight, 0),
        });
      }
      assert.deepEqual(Array.from(groups), expected);
    }
  }
});

test("composed batching preserves flattened order and aggregate weights", async () => {
  const rows = [2, 3, 5, 7, 11, 13, 17].map((weight, value) => ({
    value,
    weight,
  }));
  for (let length = 0; length <= rows.length; length++) {
    for (const firstSize of [1, 2, 3]) {
      for (const secondSize of [1, 2, 3]) {
        const input = rows.slice(0, length);
        const first = batch(Stream.fromIterable(input), firstSize);
        const composed = await Effect.runPromise(
          Stream.runCollect(batch(first, secondSize)),
        );
        const direct = await Effect.runPromise(
          Stream.runCollect(batch(Stream.fromIterable(input), firstSize * secondSize)),
        );
        assert.deepEqual(
          Array.from(composed, (group) => ({
            value: group.value.flat(),
            weight: group.weight,
          })),
          Array.from(direct),
        );
      }
    }
  }
});
