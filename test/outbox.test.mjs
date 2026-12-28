import assert from "node:assert/strict";
import { test } from "node:test";
import * as db from "../dist/examples/outbox.js";

function populate(corrupt) {
  db.seed(20);
  for (const item of db.changes()) {
    if (item.id % 10 === 0) {
      db.dead({
        item,
        stage: corrupt === "stage" && item.id === 10 ? "Enrich" : "Decode",
        error: { _tag: "BadRecord" },
        attempt: 1,
        timestamp: Date.now(),
      });
    } else {
      const event = db.parse(item);
      db.write({
        ...event,
        account: corrupt === "account" && item.id === 7 ? "acct-8" : event.account,
        region: corrupt === "region" && item.id === 4 ? "east" : item.id % 2 ? "east" : "west",
      });
    }
  }
  assert.deepEqual({ ...db.totals() }, { ok: 18, bad: 2, offset: 20 });
}

test("outbox content matches all seeded IDs", () => {
  populate();
  assert.equal(db.firstSeedMismatch(), undefined);
});

for (const [field, id] of [["account", 7], ["region", 4], ["stage", 10]]) {
  test("find incorrect " + field + " despite correct counts and offset", () => {
    populate(field);
    assert.equal(db.firstSeedMismatch(), id);
  });
}
