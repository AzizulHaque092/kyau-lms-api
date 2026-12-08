import nodemailer from "nodemailer";
import { env } from "../config/env";

const transport = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: env.SMTP_PORT === 465,
  auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
});

export async function sendPasswordResetEmail(to: string, link: string) {
  await transport.sendMail({
    from: env.MAIL_FROM,
    to,
    subject: "Reset your KYAU LMS password",
    text: `Open this link to set a new password. It works once and expires in 30 minutes.\n\n${link}\n\nIf you didn't ask for this, ignore this email.`,
  });
}

