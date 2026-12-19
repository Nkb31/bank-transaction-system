require("dotenv").config({ override: true });
const { log } = require("./src/services/log");
const app = require("./src/app");
const connectToDB = require("./src/config/db");

async function startServer() {
  try {
    await connectToDB();
    require("./src/services/telemetry").start();
    const redis = require("./src/services/cache").start();
    require("./src/services/paymentStream").start(redis);
    require("./src/services/live").start();
    require("./src/services/mailQueue").start();
    require("./src/services/monitor").schedule();
    require("./src/services/schedules").start();
    const port = process.env.PORT || 3000;
    app.listen(port, () => log.info({ port }, "Listening"));
    if (process.env.BTS_ML_URL) {
      // Warm a sleeping inference instance without delaying API readiness.
      require("./src/services/infer")("health").then(result => {
        if (result?.version) log.info("Inference connection verified");
        else log.warn("Inference service unavailable at startup");
      });
    }
  } catch {
    process.exitCode = 1;
  }
}

startServer();
