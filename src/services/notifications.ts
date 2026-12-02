import { Resend } from "resend";
import { AdminNotification, AdminUser } from "../models/index.js";
import { env } from "../config/env.js";

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

export async function notifyAdmins(input: {
  type: string;
  entityType: string;
  entityId: string;
  title: string;
  message: string;
  emailHtml?: string;
  emailText?: string;
}) {
  const { emailHtml, emailText, ...notificationInput } = input;
  const admins = await AdminUser.find({ status: "active" }).select("email");
  const channels = [{ channel: "dashboard", status: "sent", sentAt: new Date() }, {
    channel: "email",
    status: resend && env.RESEND_FROM_EMAIL && admins.length ? "pending" : "failed",
    errorCode: resend && env.RESEND_FROM_EMAIL && admins.length ? undefined : "EMAIL_NOT_CONFIGURED",
  }];
  const notification = await AdminNotification.create({ ...notificationInput, channels });

  if (resend && env.RESEND_FROM_EMAIL && admins.length) {
    const result = await resend.emails.send({
      from: env.RESEND_FROM_EMAIL,
      to: admins.map((admin) => admin.email),
      subject: input.title,
      html: emailHtml ?? `<p>${escapeHtml(input.message)}</p>`,
      text: emailText ?? input.message,
    });
    const error = result.error;
    await AdminNotification.updateOne({ _id: notification._id, "channels.channel": "email" }, {
      $set: error
        ? { "channels.$.status": "failed", "channels.$.errorCode": "RESEND_SEND_FAILED" }
        : { "channels.$.status": "sent", "channels.$.sentAt": new Date() },
    });
  }
  return notification;
}
