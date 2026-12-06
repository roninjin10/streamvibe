import { createHmac, timingSafeEqual } from "node:crypto";
import { Effect, Schema } from "effect";
import type { DeadLetter } from "streamvibe";
export type Envelope = { tenant: string; body: string; signature: Buffer };
export type Payload = { tenant: string; id: number };
export type Invalid = { _tag: "Invalid" };
export type Unavailable = { _tag: "Unavailable" };
const keys = new Map([
  ["blue", "demo-blue"],
  ["red", "demo-red"],
]);
function sign(tenant: string, body: string) {
  const key = keys.get(tenant);
  if (!key) throw Error("unknown tenant");
  return createHmac("sha256", key).update(body).digest();
}
export const events = Array.from({ length: 80 }, (_, id) => {
  const tenant = id % 2 ? "blue" : "red",
    body = JSON.stringify({ id });
  return { tenant, body, signature: sign(tenant, id % 10 ? body : "tampered") };
});
const parse = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.Number }));
export const verify = (e: Envelope) =>
  Effect.try({
    try: () => {
      if (!timingSafeEqual(sign(e.tenant, e.body), e.signature))
        throw Error("signature");
      return { ...parse(JSON.parse(e.body)), tenant: e.tenant };
    },
    catch: (): Invalid => ({ _tag: "Invalid" }),
  });
export const post = (event: Payload) =>
  Effect.tryPromise({
    try: async (signal) => {
      const base = process.env.STREAMVIBE_WEBHOOK_URL;
      if (base) {
        const response = await fetch(new URL("/" + event.tenant, base), {
          method: "POST",
          body: JSON.stringify(event),
          headers: {
            "content-type": "application/json",
            "idempotency-key": event.tenant + "-" + event.id,
          },
          signal,
        });
        await response.body?.cancel();
        if (!response.ok) throw Error(String(response.status));
      } else {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (event.id % 19 === 0) throw Error("offline");
      }
      return event.id;
    },
    catch: (): Unavailable => ({ _tag: "Unavailable" }),
  });
export const acknowledgments = new Set<number>();
export const queue: DeadLetter<unknown, unknown>[] = [];
export const ack = (id: number) =>
  Effect.sync(() => {
    acknowledgments.add(id);
  });
export const enqueue = (letter: DeadLetter<unknown, unknown>) =>
  Effect.sync(() => {
    queue.push(letter);
  });
