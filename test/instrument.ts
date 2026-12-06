import { Effect } from "effect";
import { openSync, closeSync } from "node:fs";
import type { DeadLetter } from "streamvibe";
export type Invalid = { _tag: "Invalid"; id: number };
export const state = {
  active: 0,
  peak: 0,
  attempts: 0,
  handles: 0,
  closed: [] as number[],
  produced: 0,
  consumed: 0,
  ahead: 0,
  events: [] as string[],
  good: [] as number[],
  bad: [] as DeadLetter<unknown, unknown>[],
};
export const validate = (n: number) =>
  Effect.gen(function* () {
    state.peak = Math.max(state.peak, ++state.active);
    state.attempts++;
    yield* Effect.sleep((4 - (n % 4) + " millis") as `${number} millis`);
    state.active--;
    if (n % 10 === 0)
      return yield* Effect.fail<Invalid>({ _tag: "Invalid", id: n });
    return n;
  });
export const open = (id: number) =>
  Effect.sync(() => {
    const fd = openSync("/dev/null", "r");
    state.handles++;
    return { id, fd };
  });
export const close = ({ id, fd }: { id: number; fd: number }) =>
  Effect.sync(() => {
    closeSync(fd);
    state.handles--;
    state.closed.push(id);
  });
export const produce = Effect.sync(() => {
  state.produced++;
  state.ahead = Math.max(state.ahead, state.produced - state.consumed);
});
export const consume = Effect.sync(() => {
  state.consumed++;
});
export const start = Effect.sync(() => {
  state.events.push("start");
});
export const finish = Effect.sync(() => {
  state.events.push("finish");
});
export const store = (n: number) =>
  Effect.sync(() => {
    state.good.push(n);
  });
export const reject = (item: DeadLetter<unknown, unknown>) =>
  Effect.sync(() => {
    state.bad.push(item);
  });
export const sample = Effect.sync(() => {
  samples.push(state.produced - state.consumed);
});
export const samples: number[] = [];
