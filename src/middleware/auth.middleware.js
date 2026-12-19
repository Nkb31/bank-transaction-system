const User = require("../models/user.models");
const jwt = require("jsonwebtoken");
const { Session } = require("../services/identity");

function authenticate(system) {
  return async (req, res, next) => {
    const token = req.headers.authorization?.split(" ")[1] || req.cookies?.token;
    let decoded;
    try { decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] }); }
    catch { return res.status(401).json({ message: "Please sign in again." }); }
    if (!decoded.sid || !decoded.userID) return res.sendStatus(401);
    const [user, session] = await Promise.all([
      User.findById(decoded.userID).select("+systemUser"),
      Session.exists({ _id: decoded.sid, user: decoded.userID, revoked: null, expires: { $gt: new Date() } }),
    ]);
    if (!user || !session || (user.authVersion ?? 0) !== decoded.version) return res.sendStatus(401);
    if (Boolean(user.systemUser) !== system) return res.sendStatus(403);
    req.user = user;
    req.sessionId = decoded.sid;
    req.sessionExpiry = decoded.exp * 1000;
    next();
  };
}

module.exports = { authMiddleware: authenticate(false), authSystemUserMiddleware: authenticate(true) };
