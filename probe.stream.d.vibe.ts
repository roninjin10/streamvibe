import { Effect, Stream } from "effect";
export declare function Source(): Stream.Stream<number>;
export declare function main(): Effect.Effect<{
    processed: number;
    succeeded: number;
    deadLettered: number;
    skipped: number;
    peakInFlight: number;
    durationMs: number;
    resourcesClosed: boolean;
}, import("effect/Cause").TimeoutError, never>;
