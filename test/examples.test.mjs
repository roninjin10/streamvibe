import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyze } from "streamvibe/compiler";
import { createServer } from "node:http";
import { Effect } from "effect";
import { Outbox } from "../dist/examples/cdc-outbox.stream.js";
import { totals } from "../dist/examples/outbox.js";
import { Fanout } from "../dist/examples/webhook-fanout.stream.js";
import { queue } from "../dist/examples/hooks.js";
import { Monitor } from "../dist/examples/log-metrics.stream.js";
import { alerts } from "../dist/examples/logs.js";
test("SQLite checkpoint and idempotent replay", async () => {
  const s = await Effect.runPromise(Outbox());
  assert.equal(s.deadLettered, 20);
  assert.deepEqual({ ...totals() }, { ok: 180, bad: 20, offset: 200 });
  assert.equal((await Effect.runPromise(Outbox())).processed, 0);
  assert.equal(totals().bad, 20);
});
test("loopback delivery validates signatures and retries failed HTTP requests", async () => {
  const source = readFileSync("examples/webhook-fanout.stream", "utf8");
  const [fanout] = analyze({ source }).graphs;
  const delivery = fanout.stages.find((stage) => stage.name === "Deliver");
  assert.equal(delivery.concurrency, 8);
  const calls = new Map();
  const server = createServer((req, res) => {
    const key = req.headers["idempotency-key"];
    calls.set(key, (calls.get(key) ?? 0) + 1);
    req.resume();
    res.writeHead(key.endsWith("-19") ? 503 : 204);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.STREAMVIBE_WEBHOOK_URL =
    "http://127.0.0.1:" + server.address().port;
  try {
    const s = await Effect.runPromise(Fanout());
    // A window can flush after 10 ms before it reaches the configured limit.
    assert.ok(s.peakInFlight > 1 && s.peakInFlight <= delivery.concurrency);
    assert.equal(calls.size, 72);
    assert.equal(calls.get("blue-19"), 3);
    assert.equal(s.succeeded, 71);
    assert.equal(queue.length, 9);
  } finally {
    delete process.env.STREAMVIBE_WEBHOOK_URL;
    server.closeAllConnections();
    server.close();
  }
});
test("batch accounting includes the final partial window", async () => {
  const s = await Effect.runPromise(Monitor());
  assert.equal(s.processed, 10003);
  assert.equal(s.succeeded, 1003);
  assert.equal(s.skipped, 9000);
  assert.equal(alerts.length, 21);
  assert.equal(alerts.at(-1).count, 3);
});
