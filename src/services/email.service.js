const { log } = require("./log");
const nodemailer = require("nodemailer");
const emailEnabled = process.env.EMAIL_ENABLED === "true";

const resendKey = process.env.RESEND_API_KEY;
const transporter = emailEnabled && !resendKey && nodemailer.createTransport(
  process.env.EMAIL_PASS
    ? {
        service: "gmail",
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS,
        },
      }
    : {
        service: "gmail",
        auth: {
          type: "OAuth2",
          user: process.env.EMAIL_USER,
          clientId: process.env.CLIENT_ID,
          clientSecret: process.env.CLIENT_SECRET,
          refreshToken: process.env.REFRESH_TOKEN,
        },
      },
);

// Verify the connection configuration
if (transporter) transporter.verify((error, success) => {
  if (error) {
    log.error("Email connection failed");
  } else {
    log.info("Email ready");
  }
});

// Function to send email
const sendEmail = async (to, subject, text, html, { required = false } = {}) => {
  if (!emailEnabled) return;
  try {
    if (!process.env.EMAIL_USER) throw new Error("Missing sender");
    const from = `BTS <${process.env.EMAIL_USER}>`;
    if (resendKey) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { Authorization: "Bearer " + resendKey, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, text }),
      });
      if (!response.ok) throw new Error("Mail provider rejected delivery");
      const result = await response.json();
      if (!result?.id) throw new Error("Missing delivery confirmation");
      return result;
    }
    return await transporter.sendMail({ from, to, subject, text, html });
  } catch (error) {
    log.error("Email delivery failed");
    if (required) throw error;
  }
};

async function sendVerificationEmail(userEmail, name, verificationToken) {
  const frontendUrl = process.env.FRONTEND_URL?.split(",").map(origin => origin.trim()).find(Boolean)
    || "http://localhost:5173";
  const verificationUrl = `${frontendUrl.replace(/\/$/, "")}/verify-email?token=${encodeURIComponent(verificationToken)}`;
  const subject = "Verify your Bank Transaction System email";
  const text = `Hello ${name},\n\nVerify your email address by opening this link:\n${verificationUrl}\n\nThis link expires in 24 hours.`;
  const html = `<p>Hello ${name},</p><p>Verify your email address by clicking the button below.</p><p><a href="${verificationUrl}">Verify email address</a></p><p>This link expires in 24 hours.</p>`;

  await sendEmail(userEmail, subject, text, html, { required: true });
}

async function sendLoginOtpEmail(userEmail, name, otp) {
  const subject = "Your Bank Transaction System login code";
  const text = `Hello ${name},\n\nYour login verification code is ${otp}. It expires in 10 minutes.`;
  const html = `<p>Hello ${name},</p><p>Your login verification code is:</p><h2>${otp}</h2><p>This code expires in 10 minutes.</p>`;
  await sendEmail(userEmail, subject, text, html, { required: true });
}

async function sendPasswordResetOtpEmail(userEmail, name, otp) {
  const subject = "Your password reset code";
  const text = `Hello ${name},\n\nYour password reset code is ${otp}. It expires in 10 minutes.`;
  const html = `<p>Hello ${name},</p><p>Your password reset code is:</p><h2>${otp}</h2><p>This code expires in 10 minutes.</p>`;
  await sendEmail(userEmail, subject, text, html, { required: true });
}

async function sendRegistrationEmail(userEmail, name) {
  const subject = "Welcome to Backend Ledger!";
  const text = `Hello ${name},\n\nThank you for registering at Backend Ledger. We're excited to have you on board!\n\nBest regards,\nThe Backend Ledger Team`;
  const html = `<p>Hello ${name},</p><p>Thank you for registering at Backend Ledger. We're excited to have you on board!</p><p>Best regards,<br>The Backend Ledger Team</p>`;

  await sendEmail(userEmail, subject, text, html);
}

async function sendTransactionEmail(userEmail, name, amount, toAccount) {
  const text = `Your transfer of INR ${amount.toFixed(2)} to the account ending ${String(toAccount).slice(-8)} was successful.`;
  await sendEmail(userEmail, "BTS transfer completed", text, undefined, { required: true });
}

async function sendTransactionFailureEmail(userEmail, name, amount, toAccount) {
  const subject = "Transaction Failed";
  const text = `Hello ${name},\n\nWe regret to inform you that your transaction of $${amount} to account ${toAccount} has failed. Please try again later.\n\nBest regards,\nThe Backend Ledger Team`;
  const html = `<p>Hello ${name},</p><p>We regret to inform you that your transaction of $${amount} to account ${toAccount} has failed. Please try again later.</p><p>Best regards,<br>The Backend Ledger Team</p>`;

  await sendEmail(userEmail, subject, text, html);
}

module.exports = {
  sendRegistrationEmail,
  sendVerificationEmail,
  sendLoginOtpEmail,
  sendPasswordResetOtpEmail,
  sendTransactionEmail,
  sendTransactionFailureEmail,
};
