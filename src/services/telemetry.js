const { Registry, Histogram, Gauge, collectDefaultMetrics } = require("prom-client");
const { trace, context, propagation, SpanKind, SpanStatusCode } = require("@opentelemetry/api");
const registry = new Registry();
const duration = new Histogram({
  name: "bts_duration_seconds", help: "Request duration by bounded operation and outcome",
  labelNames: ["operation", "outcome"], registers: [registry],
  buckets: [.005, .02, .05, .1, .25, .5, 1, 2, 5, 10],
});
const queue = new Gauge({ name: "bts_payment_events", help: "Unfinished event count",
  labelNames: ["status"], registers: [registry] });
const tracer = trace.getTracer("bts");
let provider;

function start() {
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const { NodeTracerProvider, BatchSpanProcessor } = require("@opentelemetry/sdk-trace-node");
    const { OTLPTraceExporter } = require("@opentelemetry/exporter-trace-otlp-http");
    provider = new NodeTracerProvider({ spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())] });
    provider.register();
  }
  if (!process.env.BTS_METRICS_HOST) return;
  collectDefaultMetrics({ register: registry });
  const server = require("node:http").createServer(async (req, res) => {
    if (req.url !== "/metrics" || req.method !== "GET") return res.writeHead(404).end();
    try {
      const { Event } = require("./paymentEvents");
      const states = ["pending", "published", "running", "retry", "failed"];
      const groups = await Event.aggregate([
        { $match: { status: { $in: states } } }, { $group: { _id: "$status", n: { $sum: 1 } } },
      ]).option({ maxTimeMS: 2000 });
      for (const status of states) queue.set({ status }, groups.find(g => g._id === status)?.n ?? 0);
      res.setHeader("Content-Type", registry.contentType);
      res.end(await registry.metrics());
    } catch { res.writeHead(503).end(); }
  });
  server.listen(9464, process.env.BTS_METRICS_HOST);
  return server;
}

function observe(operation, kind, action) {
  return tracer.startActiveSpan(operation, { kind }, span => {
    const start = performance.now();
    let done = false;
    return action(outcome => {
      if (done) return;
      done = true;
      duration.observe({ operation, outcome }, (performance.now() - start) / 1000);
      if (outcome === "error") span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    });
  });
}

function request(req, res, next) {
  observe("api." + req.area, SpanKind.SERVER, finish => {
    res.once("close", () => finish(!res.writableFinished || res.statusCode >= 500 ? "error"
      : res.statusCode >= 400 ? "rejected" : "ok"));
    next();
  });
}

function inference(path, execute) {
  return observe("ml." + path, SpanKind.CLIENT, async finish => {
    const headers = { "Content-Type": "application/json" };
    propagation.inject(context.active(), headers);
    let result;
    try {
      result = await execute(headers);
      return result;
    } finally { finish(result == null ? "error" : "ok"); }
  });
}

module.exports = { start, request, inference, registry, flush: () => provider?.forceFlush() };
