import express from "express";
import path from "path";
import crypto from "crypto";
import nodemailer from "nodemailer";
import { createServer as createViteServer } from "vite";

interface OtpRecord {
  hash: string;
  salt: string;
  expiresAt: number;
  attempts: number;
  lastSentAt: number;
  sendCountWindowStart: number;
  sendCount: number;
}

interface VerifiedTokenRecord {
  email: string;
  expiresAt: number;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RESEND_COOLDOWN_MS = 30 * 1000; // 30 seconds
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_SENDS_PER_WINDOW = 6;
const MAX_VERIFY_ATTEMPTS = 5;

// Ephemeral in-memory fallback secret when OTP_TOKEN_SECRET is unset
const OTP_SIGNING_SECRET =
  process.env.OTP_TOKEN_SECRET || crypto.randomBytes(32).toString("hex");

const otpStore = new Map<string, OtpRecord>();
const validVerificationTokens = new Map<string, VerifiedTokenRecord>();

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !EMAIL_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function cleanupExpiredRecords() {
  const now = Date.now();
  for (const [key, rec] of otpStore.entries()) {
    if (now > rec.expiresAt && now - rec.sendCountWindowStart > RATE_WINDOW_MS) {
      otpStore.delete(key);
    }
  }
  for (const [jti, tok] of validVerificationTokens.entries()) {
    if (now > tok.expiresAt) {
      validVerificationTokens.delete(jti);
    }
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildOtpEmailContent(email: string, otp: string) {
  const safeEmail = escapeHtml(email);
  const safeOtp = escapeHtml(otp);
  const subject = `${otp} is your Gigly verification code`;
  const text = `Welcome to Gigly!\n\nYour email verification code is: ${otp}\n\nThis code expires in 10 minutes. Your account will not be created until you enter this code.\n\nIf you did not request this code, you can safely ignore this email.`;
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #FFFCF5; border: 3px solid #000000; border-radius: 20px;">
      <div style="font-size: 24px; font-weight: 900; color: #000000; margin-bottom: 12px;">Gigly <span style="display:inline-block;width:10px;height:10px;background:#FFC629;border:2px solid #000;border-radius:999px;"></span></div>
      <h2 style="margin: 0 0 8px; font-size: 20px; color: #000000;">Verify your email address</h2>
      <p style="margin: 0 0 18px; font-size: 14px; color: #4A4A4A; line-height: 1.5;">
        Use the 6-digit verification code below to finish creating your Gigly account for <strong>${safeEmail}</strong>:
      </p>
      <div style="background: #FFC629; border: 2.5px solid #000000; border-radius: 14px; padding: 16px; text-align: center; font-size: 32px; font-weight: 900; letter-spacing: 8px; color: #000000; margin-bottom: 18px;">
        ${safeOtp}
      </div>
      <p style="margin: 0; font-size: 12px; color: #6E6E6E; line-height: 1.5;">
        This code expires in 10 minutes. If you didn't request this, you can safely ignore this email.
      </p>
    </div>
  `;
  return { subject, text, html };
}

async function sendOtpEmail(
  toEmail: string,
  otp: string
): Promise<{ mode: "email" | "preview"; previewCode?: string }> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim();

  const { subject, text, html } = buildOtpEmailContent(toEmail, otp);

  if (resendKey) {
    const fromAddr = process.env.EMAIL_FROM?.trim() || "Gigly <onboarding@resend.dev>";
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromAddr,
        to: [toEmail],
        subject,
        text,
        html,
      }),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new Error(`Email provider error (${resp.status}): ${errBody || "Failed to send"}`);
    }
    return { mode: "email" };
  }

  if (smtpHost && smtpUser && smtpPass) {
    const port = Number(process.env.SMTP_PORT) || 587;
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port,
      secure: port === 465,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });
    const fromAddr = process.env.EMAIL_FROM?.trim() || smtpUser;
    await transporter.sendMail({
      from: fromAddr,
      to: toEmail,
      subject,
      text,
      html,
    });
    return { mode: "email" };
  }

  // No external email provider configured yet
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "EMAIL_NOT_CONFIGURED"
    );
  }

  // In non-production preview without SMTP/Resend secrets, return preview code for testing
  return { mode: "preview", previewCode: otp };
}

function signVerificationToken(email: string, jti: string, expiresAt: number): string {
  const payload = `${email}|signup|${jti}|${expiresAt}`;
  const sig = crypto
    .createHmac("sha256", OTP_SIGNING_SECRET)
    .update(payload)
    .digest("hex");
  return Buffer.from(`${payload}|${sig}`, "utf8").toString("base64url");
}

function verifySignedToken(token: string, expectedEmail: string): { valid: boolean; jti?: string } {
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 5) return { valid: false };
    const [email, purpose, jti, expStr, sigHex] = parts;
    if (purpose !== "signup" || email !== expectedEmail) return { valid: false };

    const expiresAt = Number(expStr);
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
      return { valid: false };
    }

    const payload = `${email}|${purpose}|${jti}|${expStr}`;
    const expectedSig = crypto
      .createHmac("sha256", OTP_SIGNING_SECRET)
      .update(payload)
      .digest();
    const providedSig = Buffer.from(sigHex, "hex");
    if (providedSig.length !== expectedSig.length) return { valid: false };
    if (!crypto.timingSafeEqual(providedSig, expectedSig)) return { valid: false };

    const stored = validVerificationTokens.get(jti);
    if (!stored || stored.email !== expectedEmail || Date.now() > stored.expiresAt) {
      return { valid: false };
    }

    return { valid: true, jti };
  } catch {
    return { valid: false };
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "64kb" }));

  // API routes FIRST
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // Send 6-digit email OTP before creating account
  app.post("/api/auth/send-otp", async (req, res) => {
    cleanupExpiredRecords();
    const cleanEmail = normalizeEmail(req.body?.email);
    if (!cleanEmail) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }

    const now = Date.now();
    const existing = otpStore.get(cleanEmail);

    if (existing) {
      const elapsedSinceLast = now - existing.lastSentAt;
      if (elapsedSinceLast < RESEND_COOLDOWN_MS) {
        const waitSec = Math.ceil((RESEND_COOLDOWN_MS - elapsedSinceLast) / 1000);
        return res.status(429).json({
          error: `Please wait ${waitSec}s before requesting another verification code.`,
          retryAfterSeconds: waitSec,
        });
      }

      const inSameWindow = now - existing.sendCountWindowStart < RATE_WINDOW_MS;
      if (inSameWindow && existing.sendCount >= MAX_SENDS_PER_WINDOW) {
        return res.status(429).json({
          error: "Too many OTP requests for this email. Please try again in 15 minutes.",
        });
      }
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(otp, salt, 32).toString("hex");

    const inSameWindow = existing && now - existing.sendCountWindowStart < RATE_WINDOW_MS;
    const newRecord: OtpRecord = {
      hash,
      salt,
      expiresAt: now + OTP_TTL_MS,
      attempts: 0,
      lastSentAt: now,
      sendCountWindowStart: inSameWindow ? existing.sendCountWindowStart : now,
      sendCount: inSameWindow ? existing.sendCount + 1 : 1,
    };
    otpStore.set(cleanEmail, newRecord);

    try {
      const delivery = await sendOtpEmail(cleanEmail, otp);
      return res.json({
        sent: true,
        deliveryMode: delivery.mode,
        ...(delivery.previewCode ? { previewCode: delivery.previewCode } : {}),
        expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
        cooldownSeconds: Math.floor(RESEND_COOLDOWN_MS / 1000),
      });
    } catch (err: any) {
      otpStore.delete(cleanEmail);
      if (err?.message === "EMAIL_NOT_CONFIGURED") {
        return res.status(503).json({
          error:
            "Email delivery is not configured on the server. Add RESEND_API_KEY or SMTP settings in Secrets.",
        });
      }
      console.error("Failed to send OTP email:", err?.message || err);
      return res.status(502).json({
        error: "Unable to send verification email right now. Please try again.",
      });
    }
  });

  // Verify 6-digit email OTP and issue single-use signup verification token
  app.post("/api/auth/verify-otp", (req, res) => {
    cleanupExpiredRecords();
    const cleanEmail = normalizeEmail(req.body?.email);
    const rawOtp = typeof req.body?.otp === "string" ? req.body.otp.trim() : "";

    if (!cleanEmail) {
      return res.status(400).json({ error: "Invalid email address." });
    }
    if (!/^\d{6}$/.test(rawOtp)) {
      return res.status(400).json({ error: "Please enter the 6-digit numeric verification code." });
    }

    const record = otpStore.get(cleanEmail);
    if (!record) {
      return res.status(400).json({
        error: "No active verification code found. Please request a new code.",
      });
    }

    if (Date.now() > record.expiresAt) {
      otpStore.delete(cleanEmail);
      return res.status(400).json({
        error: "Your verification code has expired. Please request a new code.",
      });
    }

    if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
      otpStore.delete(cleanEmail);
      return res.status(429).json({
        error: "Too many incorrect attempts. Please request a new verification code.",
      });
    }

    const candidateHash = crypto.scryptSync(rawOtp, record.salt, 32);
    const storedHash = Buffer.from(record.hash, "hex");
    const isMatch =
      candidateHash.length === storedHash.length &&
      crypto.timingSafeEqual(candidateHash, storedHash);

    if (!isMatch) {
      record.attempts += 1;
      const remaining = MAX_VERIFY_ATTEMPTS - record.attempts;
      if (remaining <= 0) {
        otpStore.delete(cleanEmail);
        return res.status(429).json({
          error: "Too many incorrect attempts. Please request a new verification code.",
        });
      }
      return res.status(400).json({
        error: `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`,
      });
    }

    // OTP verified! Consume OTP immediately so it cannot be reused
    otpStore.delete(cleanEmail);

    const jti = crypto.randomBytes(16).toString("hex");
    const expiresAt = Date.now() + OTP_TTL_MS;
    validVerificationTokens.set(jti, { email: cleanEmail, expiresAt });
    const verificationToken = signVerificationToken(cleanEmail, jti, expiresAt);

    return res.json({
      verified: true,
      verificationToken,
    });
  });

  // Consume single-use verification token immediately before account creation
  app.post("/api/auth/consume-signup-token", (req, res) => {
    cleanupExpiredRecords();
    const cleanEmail = normalizeEmail(req.body?.email);
    const token = typeof req.body?.verificationToken === "string" ? req.body.verificationToken.trim() : "";

    if (!cleanEmail || !token) {
      return res.status(403).json({
        error: "Mandatory email OTP verification is required before creating an account.",
      });
    }

    const check = verifySignedToken(token, cleanEmail);
    if (!check.valid || !check.jti) {
      return res.status(403).json({
        error: "Email verification expired or invalid. Please verify your email OTP again.",
      });
    }

    validVerificationTokens.delete(check.jti);
    return res.json({ valid: true, email: cleanEmail });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      plugins: [
        {
          name: "disable-hmr-client-ws",
          enforce: "post",
          transform(code, id) {
            if (id.endsWith("/vite/dist/client/client.mjs") || id.endsWith("\\vite\\dist\\client\\client.mjs")) {
              return {
                code: code.replace(
                  "transport.connect(createHMRHandler(handleMessage));",
                  "/* HMR WebSocket disabled in middleware mode */"
                ),
                map: null,
              };
            }
          },
        },
      ],
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
