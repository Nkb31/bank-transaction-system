const userModel = require("../models/user.models");
const jwt = require("jsonwebtoken");
const emailService = require("../services/email.service");
const { Session, issue, step, codeHash, digest } = require("../services/identity");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const emailEnabled = process.env.EMAIL_ENABLED === "true";

function hashVerificationToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

async function userRegisterController(req, res) {
  const email = req.body.email?.trim().toLowerCase();
  const { username, password } = req.body;
  const isExists = await userModel.findOne({
    email: email,
  });
  if (isExists)
    return res.status(422).json({
      message: "User already exists",
      status: "Failed",
    });
  if (!emailEnabled) {
    const user = await userModel.create({ email, username, password, emailVerified: true });
    return issue(user, req, res);
  }
  const verificationToken = crypto.randomBytes(32).toString("hex");
  const user = await userModel.create({
    email,
    username,
    password,
    emailVerificationTokenHash: hashVerificationToken(verificationToken),
    emailVerificationTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });

  try {
    await emailService.sendVerificationEmail(user.email, user.username, verificationToken);
  } catch {
    await userModel.deleteOne({ _id: user._id });
    return res.status(503).json({ message: "We could not send the verification email. Please try again." });
  }

  return res.status(201).json({
    message: "Registration successful. Check your email to verify your account.",
    email: user.email,
  });
}
async function userLoginCOntroller(req, res) {
  const email = req.body.email?.trim().toLowerCase();
  const { password } = req.body;
  const user = await userModel.findOne({ email, systemUser: { $ne: true } }).select("+password");
  if (!user)
    return res.status(401).json({
      message: "Email or password is incorrect",
    });
  const isValidPassword = await user.comparePassword(password);
  if (!isValidPassword) {
    return res.status(401).json({
      message: "Email or password is incorrect",
    });
  }

  if (emailEnabled && !user.emailVerified) {
    return res.status(403).json({
      message: "Please verify your email address before signing in.",
    });
  }

  if (user.totpEnabled) {
    const nonce = crypto.randomBytes(32).toString("hex");
    await userModel.updateOne({ _id: user._id, totpEnabled: true, authVersion: user.authVersion },
      { $set: { factorChallenge: digest(nonce) } });
    const challenge = jwt.sign({ nonce, factor: user.id, version: user.authVersion ?? 0 },
      process.env.JWT_SECRET, { expiresIn: "5m" });
    return res.json({ requiresOtp: true, challenge, message: "Enter your authenticator code or a recovery code." });
  }
  if (!emailEnabled) return issue(user, req, res);

  const otp = createOtp();
  user.loginOtpHash = codeHash(otp);
  user.loginOtpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
  await user.save();
  try {
    await emailService.sendLoginOtpEmail(user.email, user.username, otp);
  } catch {
    return res.status(503).json({ message: "We could not send your login code. Please try again." });
  }
  return res.status(200).json({ requiresOtp: true, email: user.email, message: "A login code was sent to your email." });
}

async function verifyLoginOtpController(req, res) {
  const { challenge, email, otp } = req.body || {};
  const invalid = () => res.status(401).json({ message: "Invalid or expired code. Try a fresh code." });
  if (challenge) {
    let data;
    try { data = jwt.verify(challenge, process.env.JWT_SECRET, { algorithms: ["HS256"] }); }
    catch { return invalid(); }
    if (!data.factor || typeof data.nonce !== "string" || typeof otp !== "string") return invalid();
    const query = { _id: data.factor, factorChallenge: digest(data.nonce), authVersion: data.version, totpEnabled: true };
    const user = await userModel.findOne(query).select("+totpSecret");
    if (!user) return invalid();
    const counter = step(user.totpSecret, user.id, otp.trim());
    const hash = digest(otp.trim());
    const verified = counter !== null
      ? await userModel.findOneAndUpdate({ ...query, lastStep: { $lt: counter } }, { $unset: { factorChallenge: 1 }, $set: { lastStep: counter } })
      : await userModel.findOneAndUpdate({ ...query, recovery: hash }, { $unset: { factorChallenge: 1 }, $pull: { recovery: hash } });
    if (!verified) return invalid();
    return issue(verified, req, res, counter === null ? "Recovery code" : "Authenticator");
  }
  if (!emailEnabled) return res.status(400).json({ message: "Email OTP is disabled in demo mode." });
  if (typeof email !== "string" || typeof otp !== "string") return invalid();
  const user = await userModel.findOneAndUpdate({
    email: email.trim().toLowerCase(), systemUser: { $ne: true }, totpEnabled: { $ne: true },
    loginOtpHash: codeHash(otp.trim()), loginOtpExpiresAt: { $gt: new Date() },
  }, { $unset: { loginOtpHash: 1, loginOtpExpiresAt: 1 } });
  if (!user) return invalid();
  return issue(user, req, res, "Email code");
}

async function requestPasswordResetController(req, res) {
  if (!emailEnabled) return res.status(503).json({ message: "Email services are disabled in demo mode." });
  const email = req.body.email?.trim().toLowerCase();
  const user = await userModel.findOne({ email, systemUser: { $ne: true } });
  const response = { message: "If that account exists, a password reset code has been sent." };
  if (!user || !user.emailVerified) return res.status(200).json(response);

  const otp = createOtp();
  user.resetOtpHash = codeHash(otp);
  user.resetOtpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
  await user.save();
  try {
    await emailService.sendPasswordResetOtpEmail(user.email, user.username, otp);
  } catch {
    return res.status(503).json({ message: "We could not send the password reset code. Please try again." });
  }
  return res.status(200).json(response);
}

async function resetPasswordController(req, res) {
  const { email, otp, password } = req.body || {};
  if (typeof email !== "string" || typeof otp !== "string" || !/^\d{6}$/.test(otp) ||
      typeof password !== "string" || password.length < 6) {
    return res.status(400).json({ message: "Enter the six-digit reset code and a password of at least six characters." });
  }
  const hash = await bcrypt.hash(password, 10);
  const user = await userModel.findOneAndUpdate({
    email: email.trim().toLowerCase(), systemUser: { $ne: true }, emailVerified: true,
    resetOtpHash: codeHash(otp), resetOtpExpiresAt: { $gt: new Date() },
  }, {
    $set: { password: hash }, $inc: { authVersion: 1 },
    $unset: { resetOtpHash: 1, resetOtpExpiresAt: 1, loginOtpHash: 1, loginOtpExpiresAt: 1, pendingFactor: 1 },
  });
  if (!user) return res.status(400).json({ message: "Invalid or expired reset code." });
  await Session.updateMany({ user: user._id, revoked: null }, { $set: { revoked: new Date() } });
  return res.json({ message: "Password reset. You can now sign in." });
}

async function verifyEmailController(req, res) {
  const { token } = req.query;
  if (!token) {
    return res.status(400).json({ message: "Verification token is required" });
  }

  const user = await userModel
    .findOne({
      emailVerificationTokenHash: hashVerificationToken(token),
      emailVerificationTokenExpiresAt: { $gt: new Date() },
    })
    .select("+emailVerificationTokenHash +emailVerificationTokenExpiresAt");

  if (!user) {
    return res.status(400).json({ message: "This verification link is invalid or has expired." });
  }

  user.emailVerified = true;
  user.emailVerificationTokenHash = undefined;
  user.emailVerificationTokenExpiresAt = undefined;
  await user.save();

  return res.status(200).json({ message: "Email verified successfully. You can now sign in." });
}

async function resendVerificationEmailController(req, res) {
  const email = req.body.email?.trim().toLowerCase();
  const user = await userModel.findOne({ email, systemUser: { $ne: true } });

  if (!user || user.emailVerified) {
    return res.status(200).json({ message: "If that account exists and needs verification, a new email has been sent." });
  }

  const verificationToken = crypto.randomBytes(32).toString("hex");
  user.emailVerificationTokenHash = hashVerificationToken(verificationToken);
  user.emailVerificationTokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  try {
    await emailService.sendVerificationEmail(user.email, user.username, verificationToken);
    await user.save();
  } catch {
    return res.status(503).json({ message: "We could not send the verification email. Please try again." });
  }

  return res.status(200).json({ message: "If that account exists and needs verification, a new email has been sent." });
}
async function userLogoutController(req, res) {
  await Session.updateOne({ _id: req.sessionId, user: req.user._id }, { $set: { revoked: new Date() } });
  res.clearCookie("token");
  res.json({ message: "Signed out" });
}
module.exports = {
  userRegisterController,
  userLoginCOntroller,
  verifyLoginOtpController,
  requestPasswordResetController,
  resetPasswordController,
  verifyEmailController,
  resendVerificationEmailController,
  userLogoutController,
};
