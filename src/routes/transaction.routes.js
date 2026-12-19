const { Router } = require("express");
const transactionController = require("../controller/transaction.controller");
const transactionRouter = Router();
const authMiddleware = require("../middleware/auth.middleware");
transactionRouter.get("/events", authMiddleware.authMiddleware, require("../services/live").subscribe);
const { reportFor } = require("../services/report");
transactionRouter.get("/analytics", authMiddleware.authMiddleware, async (req, res) => {
  const report = await reportFor(req.user._id);
  const last = report.months.at(-2);
  res.json({ ...report, recap: last.incoming || last.outgoing ? require("../services/copilot").recap(last) : null });
});

transactionRouter.get(
  "/",
  authMiddleware.authMiddleware,
  transactionController.getUserTransactions,
);
transactionRouter.post(
  "/",
  authMiddleware.authMiddleware,
  transactionController.createTransaction,
);
transactionRouter.post(
  "/deposit",
  authMiddleware.authMiddleware,
  transactionController.addFundsToAccount,
);
/**
 * - Create initial funds transaction from system user to new account
 */
transactionRouter.post(
  "/system/initial-funds",
  authMiddleware.authSystemUserMiddleware,
  transactionController.createInitialFundsTransaction,
);
module.exports = transactionRouter;
