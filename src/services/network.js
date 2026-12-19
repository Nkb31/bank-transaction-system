const { createHmac } = require("node:crypto");
const Transaction = require("../models/transaction.model");
const Account = require("../models/account.model");
const Review = require("../models/review.model");
const infer = require("./infer");
const day = 86400000;

// Local modularity optimization on undirected edges weighted by frequency.
function communities(nodes) {
  const group = new Map(), volume = new Map();
  let total = 0;
  for (const n of nodes.values()) {
    group.set(n.id, n.id);
    volume.set(n.id, n.count);
    total += n.count;
  }
  for (let pass = 0; pass < 15; pass++) {
    let moved = false;
    for (const n of nodes.values()) {
      const old = group.get(n.id);
      volume.set(old, volume.get(old) - n.count);
      const weights = new Map([[old, 0]]);
      for (const [peer, count] of n.links) {
        const label = group.get(peer);
        weights.set(label, (weights.get(label) || 0) + count);
      }
      const gain = label => total * weights.get(label) - n.count * volume.get(label);
      let best = old;
      for (const label of weights.keys()) if (gain(label) > gain(best)) best = label;
      group.set(n.id, best);
      volume.set(best, volume.get(best) + n.count);
      if (best !== old) moved = true;
    }
    if (!moved) break;
  }
  const numbers = new Map();
  for (const [id, label] of group) {
    if (!numbers.has(label)) numbers.set(label, numbers.size + 1);
    group.set(id, numbers.get(label));
  }
  return group;
}

// Trace earlier transfers backwards from each return. Input is newest first.
function circulation(edges) {
  const incoming = new Map();
  for (const e of edges) {
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e);
  }
  const cycles = [];
  const similar = (...values) => Math.min(...values) >= 0.9 * Math.max(...values);
  let checks = 0;
  for (const end of edges) {
    for (const mid of incoming.get(end.from) || []) {
      if (++checks > 200000) return { cycles, partial: true };
      if (end.time - mid.time > day) break;
      if (mid.time >= end.time || !similar(mid.amount, end.amount)) continue;
      if (mid.from === end.to) cycles.push([mid.id, end.id]);
      else {
        for (const first of incoming.get(mid.from) || []) {
          if (++checks > 200000) return { cycles, partial: true };
          if (end.time - first.time > day) break;
          if (first.from === end.to && first.time < mid.time && similar(first.amount, mid.amount, end.amount)) {
            cycles.push([first.id, mid.id, end.id]);
            break;
          }
        }
      }
      if (cycles.length >= 50) return { cycles, partial: true };
    }
  }
  return { cycles, partial: false };
}

async function analyze(input, predict = infer) {
  const edges = [...input].sort((a,b) => b.time - a.time).map((row, id) => ({ ...row, id }));
  const nodes = new Map();
  function add(id, peer, direction, edge) {
    if (!nodes.has(id)) nodes.set(id, { id, sent: 0, received: 0, count: 0, alerts: 0, loops: 0,
      links: new Map(), sources: new Set(), destinations: new Set() });
    const n = nodes.get(id);
    n.links.set(peer, (n.links.get(peer) || 0) + 1);
    n.count++;
    n[direction] += edge.amount;
    if (!Number.isSafeInteger(n[direction])) throw new RangeError("Network amount exceeds safe range");
    n[direction === "sent" ? "destinations" : "sources"].add(peer);
    if (["OPEN", "SUSPICIOUS"].includes(edge.status)) n.alerts++;
  }
  for (const e of edges) {
    add(e.from, e.to, "sent", e);
    add(e.to, e.from, "received", e);
  }
  const groups = communities(nodes);
  const { cycles, partial } = circulation(edges);
  for (const cycle of cycles) for (const id of cycle) nodes.get(edges[id].from).loops++;
  const vectors = [];
  const accounts = [...nodes.values()].map(({ links, sources, destinations, ...n }) => {
    const mutual = [...sources].filter(id => destinations.has(id)).length;
    const linked = [...links.keys()].filter(id => nodes.get(id).alerts > 0).length;
    vectors.push([links.size, n.count, sources.size, destinations.size, mutual, n.loops]);
    return { ...n, group: groups.get(n.id), peers: links.size, linked, mutual };
  });
  let model = "limited";
  if (accounts.length >= 20) {
    const neighborhood = accounts.map(({ id, peers }) => {
      const degrees = [...nodes.get(id).links.keys()].map(key => nodes.get(key).links.size);
      return [Math.round(degrees.reduce((a, b) => a + b, 0) / peers), Math.max(...degrees)];
    });
    const result = await predict("network", { vectors, neighborhood });
    const scores = result?.scores;
    if (Array.isArray(scores) && scores.length === accounts.length &&
        scores.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      accounts.forEach((node, i) => { node.score = scores[i]; });
      model = "available";
    } else model = "offline";
  }
  accounts.sort((a,b) => b.loops - a.loops || b.alerts - a.alerts ||
    (b.score ?? 0) - (a.score ?? 0) || b.peers - a.peers);
  return { accounts, edges, cycles, partial, model };
}

async function network(days, now = new Date()) {
  const start = new Date(+now - days * day);
  const rows = await Transaction.find({ status: "COMPLETED", transactionType: "TRANSFER",
    createdAt: { $gte: start, $lte: now } }).sort({ createdAt: -1, _id: -1 })
    .select("fromAccount toAccount createdAt amount amountPaise").limit(1001).lean();
  const truncated = rows.length > 1000;
  if (truncated) rows.pop();
  const ids = rows.flatMap(r => [r.fromAccount, r.toAccount]);
  const [accounts, reviews] = await Promise.all([
    Account.find({ _id: { $in: ids }, currency: "INR" }).select("user").lean(),
    Review.find({ _id: { $in: rows.map(r => r._id) } }).select("status").lean(),
  ]);
  const owners = new Map(accounts.map(a => [String(a._id), String(a.user)]));
  const statuses = new Map(reviews.map(r => [String(r._id), r.status]));
  const alias = id => createHmac("sha256", process.env.JWT_SECRET).update("network:" + id).digest("hex").slice(0, 12);
  const edges = [];
  for (const row of rows) {
    const from = String(row.fromAccount), to = String(row.toAccount);
    if (!owners.has(from) || !owners.has(to) || owners.get(from) === owners.get(to)) continue;
    const amount = row.amountPaise ?? Math.round(row.amount * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0) continue;
    edges.push({ from: alias(from), to: alias(to), amount, time: +row.createdAt,
      ref: String(row._id).slice(-8), status: statuses.get(String(row._id)) ?? "WAITING" });
  }
  return { ...await analyze(edges), start, now, truncated };
}

module.exports = { analyze, network };
