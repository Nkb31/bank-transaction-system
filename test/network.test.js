const test = require("node:test");
const assert = require("node:assert/strict");
const { analyze } = require("../src/services/network");

const edge = (from, to, time, amount = 100, status = "NORMAL") => ({ from, to, time, amount, status });

test("ordered loops preserve actual transfer evidence and include the 90% boundary", async () => {
  const graph = await analyze([edge("b","c",2,95), edge("c","a",3,90), edge("a","b",1),
    edge("d","e",4), edge("e","d",5)]);
  assert.deepEqual(graph.cycles.map(c => c.map(id => graph.edges[id].time)), [[4,5],[1,2,3]]);
  assert.ok(graph.accounts.every(n => n.loops === 1));
  const groups = Object.fromEntries(graph.accounts.map(n => [n.id,n.group]));
  assert.equal(groups.a, groups.c);
  assert.equal(groups.d, groups.e);
  assert.notEqual(groups.a, groups.d);
});

test("time ties, stale transfers, wrong ordering and unmatched amounts are excluded", async () => {
  for (const rows of [
    [edge("a","b",1), edge("b","a",1)],
    [edge("a","b",1), edge("b","a",86400002)],
    [edge("a","b",1), edge("b","a",2,89)],
    [edge("a","b",1), edge("b","c",3), edge("c","a",2)],
  ]) assert.equal((await analyze(rows)).cycles.length, 0);
});

test("only counts reach inference and linked alerts stay distinct from personal alerts", async () => {
  const rows = Array.from({length:19}, (_,i) => edge("hub",String(i),i,5000,i ? "CLEARED" : "OPEN"));
  const graph = await analyze(rows, async (path, { vectors, neighborhood }) => {
    assert.deepEqual(neighborhood[0], [1, 1]);
    assert.deepEqual(neighborhood[1], [19, 19]);
    assert.equal(path, "network");
    assert.deepEqual(vectors[0], [19,19,0,19,0,0]);
    return { scores: vectors.map(v => v[0] === 19 ? .8 : .4) };
  });
  const leaf = graph.accounts.find(n => n.id === "2");
  assert.equal(leaf.alerts, 0);
  assert.equal(leaf.linked, 1);
  assert.equal(leaf.score, .4);
  assert.equal(graph.accounts.find(n => n.id === "hub").score, .8);
  for (const response of [null, { scores: [2] }]) {
    const offline = await analyze(rows, async () => response);
    assert.equal(offline.model, "offline");
    assert.equal(offline.edges.length, 19);
    assert.ok(offline.accounts.every(n => n.score === undefined));
  }
});
