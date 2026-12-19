const router = require("express").Router();
const crypto = require("node:crypto");
const QR = require("qrcode");
const OTP = require("otpauth");
const { isObjectIdOrHexString } = require("mongoose");
const User = require("../models/user.models");
const { Session, requirePassword, encrypt, authenticator, step, digest } = require("../services/identity");

router.use(require("../middleware/auth.middleware").authMiddleware);
router.get("/", async (req, res) => {
  const sessions = await Session.find({ user: req.user._id })
    .sort({ createdAt: -1 }).limit(100).select("device method expires revoked createdAt").lean();
  res.json({ userId: req.user.id, sessions, current: req.sessionId, enabled: req.user.totpEnabled });
});

router.delete("/:id", async (req, res) => {
  if (!isObjectIdOrHexString(req.params.id)) return res.sendStatus(400);
  const result = await Session.updateOne({ user: req.user._id, _id: req.params.id, revoked: null },
    { $set: { revoked: new Date() } });
  res.sendStatus(result.modifiedCount ? 204 : 404);
});

router.post("/setup", requirePassword, async (req, res) => {
  if (req.user.totpEnabled) return res.sendStatus(409);
  const secret = new OTP.Secret({ size: 20 }).base32;
  const qr = await QR.toDataURL(authenticator(secret, req.user.email).toString());
  await User.updateOne({ _id: req.user._id, totpEnabled: { $ne: true } },
    { $set: { pendingFactor: encrypt(secret, req.user.id), factorExpiry: new Date(Date.now() + 600000) } });
  res.json({ qr, secret });
});

router.post("/factor", requirePassword, async (req, res) => {
  const user = await User.findById(req.user._id).select("+totpSecret +pendingFactor +factorExpiry +recovery");
  const { enable, otp } = req.body;
  if (typeof enable !== "boolean" || typeof otp !== "string" || enable === user.totpEnabled)
    return res.sendStatus(400);
  const secret = enable ? user.pendingFactor : user.totpSecret;
  if (!secret || (enable && !(user.factorExpiry > new Date())))
    return res.status(400).json({ message: "Start authenticator setup again." });
  const counter = step(secret, user.id, otp.trim());
  const recovery = !enable && user.recovery.includes(digest(otp.trim()));
  if (counter === null && !recovery) return res.status(400).json({ message: "Invalid code." });
  const codes = enable ? Array.from({ length: 8 }, () => crypto.randomBytes(8).toString("hex")) : [];
  const filter = enable ? { pendingFactor: secret, totpEnabled: { $ne: true } }
    : { totpSecret: secret, ...(recovery ? { recovery: digest(otp.trim()) } : { lastStep: { $lt: counter } }) };
  const result = await User.updateOne({ _id: user._id, ...filter }, {
    $inc: { authVersion: 1 },
    $set: { totpEnabled: enable, recovery: codes.map(digest), ...(enable && { totpSecret: secret, lastStep: counter }) },
    $unset: { pendingFactor: 1, factorExpiry: 1, loginOtpHash: 1, loginOtpExpiresAt: 1,
      ...(!enable && { totpSecret: 1, lastStep: 1 }) },
  });
  if (!result.modifiedCount) return res.status(409).json({ message: "Try a new code." });
  await Session.updateMany({ user: user._id, revoked: null }, { $set: { revoked: new Date() } });
  res.json({ codes });
});

module.exports = router;
