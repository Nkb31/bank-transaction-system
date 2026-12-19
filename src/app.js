const express = require("express");
const cookieParser = require("cookie-parser");

const app = express();
const { requests, errors } = require("./services/log");
const { rateLimit } = require("express-rate-limit");
app.disable("x-powered-by");
if (process.env.BTS_TRUST_PROXY === "1") app.set("trust proxy", 1);
app.use(requests);
function limit(max, windowMs = 60000) {
  return rateLimit({ windowMs, limit: max, standardHeaders: "draft-7", legacyHeaders: false,
    message: { message: "Too many requests. Please try again later." } });
}
const cors = require("cors");

const allowedOrigins = (process.env.FRONTEND_URL || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: allowedOrigins.length
    ? (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(null, false);
      }
    : true,
}));
app.use("/api", (req, res, next) => {
  const area = req.path.split("/")[1];
  req.area = ["auth","accounts","transactions","insights","reviews","plans"].includes(area) ? area : "other";
  res.set("Cache-Control", "no-store");
  next();
}, require("./services/telemetry").request, limit(300));
app.use("/api/auth", limit(40, 15 * 60000));
app.use("/api/auth/login/verify-otp", limit(8, 10 * 60000));
app.use("/api/auth/password-reset/confirm", limit(8, 10 * 60000));
app.use(["/api/security/setup", "/api/security/factor"], limit(10, 600000));
app.use("/api/insights", limit(30));
app.use("/api/reviews/network", limit(15));
app.use("/api/reviews/stream", limit(60));
app.use(["/api/reviews/lab", "/api/reviews/activity"], limit(30));
app.use("/api/plans/statement", limit(12));
app.use(express.json({ limit: "32kb" }));
app.use(cookieParser());

/**
 * - Routes required
 */
const authRouter = require("./routes/auth.routes");
const accountRouter = require("./routes/account.routes");
const transactionRoutes = require("./routes/transaction.routes");

/**
 * - Use Routes
 */

app.get("/", (req, res) => {
  res.send("Ledger Service is up and running");
});

app.use("/api/auth", authRouter);
app.use("/api/accounts", accountRouter);
app.use("/api/transactions", transactionRoutes);

app.use("/api/insights", require("./routes/insights.routes"));

app.use("/api/reviews", require("./routes/reviews.routes"));

app.use("/api/plans", require("./routes/plans.routes"));

app.use("/api/security", require("./routes/security.routes"));
app.use("/api/banking", require("./routes/banking.routes"));
app.use(errors);
module.exports = app;
