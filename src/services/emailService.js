import { env } from '../config/env.js';

export function isEmailConfigured() {
  return Boolean(env.brevoApiKey && env.brevoSenderEmail);
}

export async function sendPasswordResetEmail({ toEmail, toName, code }) {
  if (!isEmailConfigured()) {
    throw new Error('سرویس ایمیل روی سرور تنظیم نشده است.');
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': env.brevoApiKey,
      'content-type': 'application/json',
      accept: 'application/json'
    },
    body: JSON.stringify({
      sender: { name: env.brevoSenderName, email: env.brevoSenderEmail },
      to: [{ email: toEmail, name: toName || toEmail }],
      subject: 'کد بازیابی رمز عبور — RIWO AI',
      htmlContent: `
        <div dir="rtl" style="font-family:Tahoma,sans-serif;background:#0e0f13;color:#f5f2eb;padding:24px;border-radius:14px;border:1px solid #d4af37;">
          <h2 style="color:#f2d472;margin-top:0;">بازیابی رمز عبور RIWO AI</h2>
          <p>سلام ${toName || ''}، کد تایید ۶ رقمی شما برای تغییر رمز عبور:</p>
          <div style="font-size:28px;font-weight:bold;letter-spacing:6px;color:#f2d472;background:#15171e;padding:12px 20px;border-radius:10px;display:inline-block;margin:12px 0;">
            ${code}
          </div>
          <p style="color:#a29c8e;font-size:13px;">این کد تا ۱۵ دقیقه معتبر است. اگر شما این درخواست را نداده‌اید، این پیام را نادیده بگیرید.</p>
        </div>
      `
    })
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Email delivery failed (${res.status}): ${errBody}`);
  }
}
