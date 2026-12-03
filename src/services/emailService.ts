import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";

export class EmailNotConfiguredError extends Error {
  constructor() {
    super("Email delivery is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS and SMTP_FROM.");
    this.name = "EmailNotConfiguredError";
  }
}

let transporter: Transporter | undefined;

function getTransporter(): Transporter {
  if (transporter) return transporter;
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (!host || !user || !pass || !process.env.SMTP_FROM?.trim()) {
    throw new EmailNotConfiguredError();
  }
  const port = Number(process.env.SMTP_PORT?.trim() || "465");
  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });
  return transporter;
}

export function appBaseUrl(): string {
  return (process.env.APP_BASE_URL?.trim() || "http://localhost:8080").replace(/\/+$/, "");
}

export async function sendPasswordResetEmail(
  to: string,
  token: string,
  expiresInMinutes: number
): Promise<void> {
  const link = `${appBaseUrl()}/?reset=${encodeURIComponent(token)}`;
  await getTransporter().sendMail({
    from: process.env.SMTP_FROM!.trim(),
    to,
    subject: "Reset your CLIPFLOW password",
    text:
      `We received a request to reset your CLIPFLOW password.\n\n` +
      `Open this link to choose a new password (valid for ${expiresInMinutes} minutes):\n${link}\n\n` +
      `If you did not request this, you can ignore this email.`,
    html:
      `<p>We received a request to reset your CLIPFLOW password.</p>` +
      `<p><a href="${link}">Choose a new password</a> (valid for ${expiresInMinutes} minutes).</p>` +
      `<p>If you did not request this, you can ignore this email.</p>`,
  });
}
