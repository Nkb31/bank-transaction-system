const test = require("node:test");
const assert = require("node:assert/strict");
const { advance } = require("../src/services/monitor");

test("screening retries back off, reset on progress and stop after five consecutive failures", () => {
  let queue = { processed: 0, failures: 0, queuedAt: new Date(0) };
  const failed = { processed: 0, outcome: "offline", more: true };
  queue = advance(queue, failed, 0);
  assert.equal(+queue.due, 10000);
  queue = advance(queue, { processed: 25, outcome: "complete", more: true }, 0);
  assert.equal(queue.failures, 0);
  assert.equal(queue.status, "queued");
  for (let i = 0; i < 4; i++) queue = advance(queue, failed, 0);
  assert.equal(+queue.due, 80000);
  queue = advance(queue, failed, 0);
  assert.equal(queue.processed, 25);
  assert.equal(queue.active, false);
  assert.equal(queue.status, "failed");
});
