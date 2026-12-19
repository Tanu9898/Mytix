import { wrapEmailLayout, escapeHtml } from "./layout.js";

export function renderPasswordChangedEmail({ name }) {
  const displayName = name || "there";
  const safeName = escapeHtml(displayName);
  const content = `
    <h1 style="color: #ffffff; font-size: 22px; font-weight: 700; margin-top: 0;">Your Password Was Changed</h1>
    <p>Hi ${safeName},</p>
    <p>This is a security confirmation that the password for your MYTIX account was recently updated.</p>
    <p style="color: #cbd5e1; font-size: 14px;">All previous active sessions have been signed out for your protection.</p>
    <p style="color: #94a3b8; font-size: 13px;">If you did not make this change, please reset your password immediately or contact our support team.</p>
  `;

  return {
    subject: "Security Notice: Your MYTIX Password Was Changed",
    html: wrapEmailLayout({
      title: "Password Changed",
      content,
      preheader: "Your MYTIX account password was recently updated."
    }),
    text: `Hi ${displayName},\n\nThis is a security confirmation that the password for your MYTIX account was recently updated.\n\nIf you did not make this change, please reset your password immediately or contact support@mytix.com.au.`
  };
}
