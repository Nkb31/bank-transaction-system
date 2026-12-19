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
  } catch {
    process.exitCode = 1;
  }
}

startServer();
