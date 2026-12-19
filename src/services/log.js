const pino = require("pino");
const { randomUUID } = require("node:crypto");
const log = pino({ level: process.env.LOG_LEVEL || (process.env.NODE_TEST_CONTEXT ? "silent" : "info"), base: undefined });

function requests(req, res, next) {
  const start = performance.now();
  const requestId = randomUUID();
  res.set("X-Request-Id", requestId);
  req.log = log.child({ requestId });
  res.once("finish", () => {
    // Log route templates only. Never include raw URLs, tokens, bodies or account IDs.
    req.log.info({ method: req.method, route: req.route?.path || "unmatched",
      area: req.area, status: res.statusCode, durationMs: Math.round(performance.now() - start) }, "request");
  });
  next();
}

function errors(error, req, res, next) {
  req.log.error({ type: error.name }, "request failed");
  if (res.headersSent) return next(error);
  const code = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  res.status(code).json({ message: code === 500 ? "Something went wrong." : "Invalid request." });
}
module.exports = { log, requests, errors };
