const { spawnSync } = require("node:child_process");
if (!process.env.MONGOD_BIN) throw new Error("Set MONGOD_BIN to a local mongod executable first");
const run = spawnSync(process.execPath, ["--test", "test/posting.test.js"], {
  stdio: "inherit", env: { ...process.env, EMAIL_ENABLED: "false", TEST_ML: "false", BTS_LOAD_TEST: "true" },
});
process.exitCode = run.status ?? 1;
