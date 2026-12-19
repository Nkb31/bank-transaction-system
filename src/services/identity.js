const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const OTP = require("otpauth");
const User = require("../models/user.models");

const Session = mongoose.model("loginSession", new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  device: String, method: String, expires: Date, revoked: Date,
  purge: { type: Date, expires: 0 },
}, { timestamps: true }));

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const codeHash = value => crypto.createHmac("sha256", process.env.JWT_SECRET).update(value).digest("hex");
const factorKey = () => crypto.hkdfSync("sha256", process.env.BTS_TOTP_KEY || process.env.JWT_SECRET,
  "bts", "authenticator", 32);

function encrypt(secret, id) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", factorKey(), iv);
  cipher.setAAD(Buffer.from(String(id)));
  const bytes = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64");
}

function authenticator(secret, email) {
  return new OTP.TOTP({ issuer: "BTS", label: email, secret: OTP.Secret.fromBase32(secret) });
}

function step(secret, id, token) {
  if (!/^\d{6}$/.test(token)) return null;
  const bytes = Buffer.from(secret, "base64");
  const cipher = crypto.createDecipheriv("aes-256-gcm", factorKey(), bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(String(id)));
  cipher.setAuthTag(bytes.subarray(12,28));
  const plain = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
  const now = Date.now();
  const delta = authenticator(plain, "BTS").validate({ token, timestamp: now, window: 1 });
  return delta === null ? null : Math.floor(now / 30000) + delta;
}

async function issue(user, req, res, method = "Password") {
  const session = await Session.create({ user: user._id, device: (req.get("user-agent") || "Unknown").slice(0,200),
    method, expires: new Date(Date.now() + 3*86400000), purge: new Date(Date.now() + 30*86400000) });
  const token = jwt.sign({ userID: user._id, sid: session.id, version: user.authVersion ?? 0 },
    process.env.JWT_SECRET, { expiresIn: "3d" });
  return res.json({ user: { _id: user._id, email: user.email, username: user.username }, token });
}

async function requirePassword(req, res, next) {
  const user = await User.findById(req.user._id).select("+password");
  if (!user || typeof req.body?.password !== "string" || !await user.comparePassword(req.body.password))
    return res.status(403).json({ message: "Current password required." });
  next();
}

module.exports = { Session, issue, requirePassword, step, encrypt, authenticator, codeHash, digest };
