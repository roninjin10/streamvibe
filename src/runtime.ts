import { Effect, Stream, type Duration } from "effect";

export interface DeadLetter<A, E> {
  stage: string;
  item: A;
  error: E;
  attempt: number;
  timestamp: number;
}
export function stats() {
  return {
    processed: 0,
    succeeded: 0,
    deadLettered: 0,
    skipped: 0,
    peakInFlight: 0,
    durationMs: 0,
    resourcesClosed: false,
  };
}
export type Telemetry = ReturnType<typeof stats>;
export type Row<A> = { value: A; weight: number };
export function start<A, E, R>(source: Stream.Stream<A, E, R>, s: Telemetry) {
  return Stream.map(source, (value) => {
    s.processed++;
    return { value, weight: 1 };
  });
}
export const begin = Effect.sync(stats);
type Options = {
  name: string;
  concurrency: number;
  batch?: number;
  timeout?: Duration.Input;
  retries: number;
  onError: "fail" | "skip" | "deadLetter";
};
type Dispatch = <E, R>(
  jobs: Effect.Effect<void, E, R>[],
) => Effect.Effect<void, E, R>;
export function step<A, B, E, R, F, S, D = never, Q = never>(
  input: Stream.Stream<Row<A>, E, R>,
  run: (item: NoInfer<A>) => Effect.Effect<B, F, S>,
  options: Options,
  s: Telemetry,
  dispatch: Dispatch,
  dlq?: (letter: DeadLetter<unknown, unknown>) => Effect.Effect<unknown, D, Q>,
) {
  const groups: Stream.Stream<readonly Row<A>[], E, R> =
    options.concurrency === 1
      ? Stream.grouped(input, 1)
      : Stream.groupedWithin(input, options.concurrency, "10 millis");
  return Stream.flattenIterable(
    Stream.mapEffect(groups, (rows) =>
      Effect.gen(function* () {
        const out = new Array<Row<B> | undefined>(rows.length);
        let active = 0;
        const jobs = rows.map(({ value, weight }, index) =>
          Effect.gen(function* () {
            s.peakInFlight = Math.max(s.peakInFlight, ++active);
            let attempt = 0;
            const work = Effect.suspend(() => {
              attempt++;
              const task = Effect.scoped(run(value));
              return options.timeout
                ? Effect.timeout(task, options.timeout)
                : task;
            });
            const result = yield* Effect.result(
              options.retries
                ? Effect.retry(work, { times: options.retries })
                : work,
            );
            active--;
            if (result._tag === "Success")
              out[index] = { value: result.success, weight };
            else if (options.onError === "skip") s.skipped += weight;
            else if (options.onError === "deadLetter" && dlq) {
              yield* Effect.scoped(
                dlq({
                  stage: options.name,
                  item: value,
                  error: result.failure,
                  attempt,
                  timestamp: Date.now(),
                }),
              );
              s.deadLettered += weight;
            } else return yield* Effect.fail(result.failure);
          }),
        );
        if (options.concurrency === 1) yield* jobs[0];
        else yield* dispatch(jobs);
        return out.filter((x) => x !== undefined);
      }),
    ),
  );
}
export function batch<A, E, R>(
  input: Stream.Stream<Row<A>, E, R>,
  size: number,
) {
  return Stream.map(Stream.grouped(input, size), (rows) => ({
    value: rows.map((x) => x.value),
    weight: rows.reduce((n, x) => n + x.weight, 0),
  }));
}
