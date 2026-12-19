import { EmailProvider } from "./email.interface.js";
import { logger } from "../../lib/logger.js";
import { AppError } from "../../utils/errors.js";
import { NonRetryableJobError } from "../../utils/jobErrors.js";

function sanitizeFromAddress(value) {
  return (value || "tickets@mytix.example.com").trim().replace(/^["']|["']$/g, "");
}

export class ResendEmailProvider extends EmailProvider {
  constructor() {
    super();
    this.apiKey = process.env.RESEND_API_KEY;
    this.defaultFrom = sanitizeFromAddress(process.env.EMAIL_FROM);
  }

  async sendEmail({ to, subject, html, text, from }) {
    const sender = sanitizeFromAddress(from || process.env.EMAIL_FROM || this.defaultFrom);
    const apiKey = this.apiKey || process.env.RESEND_API_KEY;

    if (!apiKey || apiKey.includes("placeholder")) {
      logger.warn("Resend API key is not configured, skipping actual email delivery", {
        subject
      });
      return { id: `simulated-${Date.now()}`, success: true };
    }

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: sender,
          to: Array.isArray(to) ? to : [to],
          subject,
          html,
          text
        })
      });

      const data = await response.json();

      if (!response.ok) {
        logger.error("Resend API returned error", {
          status: response.status,
          error: data
        });
        // 400 / 401 / 403 / 422 are permanent config or validation errors; 429 & 5xx are transient.
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          throw new NonRetryableJobError(
            `Permanent email delivery error (${response.status}): ${data.message || "Unknown error"}`,
            "EMAIL_VALIDATION_FAILED"
          );
        }
        throw new AppError("EMAIL_DELIVERY_FAILED", 502, `Email sending failed: ${data.message || "Unknown error"}`);
      }

      logger.info("Email dispatched successfully via Resend", {
        subject,
        messageId: data.id
      });

      return { id: data.id, success: true };
    } catch (err) {
      if (err instanceof AppError || err instanceof NonRetryableJobError) throw err;
      logger.error("Network error delivering email via Resend", { error: err.message });
      throw new AppError("EMAIL_DELIVERY_ERROR", 502, `Failed to communicate with email service: ${err.message}`);
    }
  }
}
