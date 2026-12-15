import { env } from '../config/env.js';

export async function generateImage({ prompt, steps = 4 }) {
  if (!env.cloudflareAccountId || !env.cloudflareApiToken) {
    return {
      ok: false,
      error: 'سرویس ساخت تصویر هنوز روی سرور تنظیم نشده است (کلیدهای کلودفلر وارد نشده‌اند).'
    };
  }

  const cleanPrompt = String(prompt || '').trim().slice(0, 1800);
  if (!cleanPrompt) return { ok: false, error: 'Image prompt is empty.' };

  const safeSteps = Math.min(8, Math.max(1, Number(steps) || 4));
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.cloudflareAccountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.cloudflareApiToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ prompt: cleanPrompt, steps: safeSteps }),
    signal: AbortSignal.timeout(45000)
  });

  const data = await res.json().catch(() => null);
  const b64 = data?.result?.image;
  if (!res.ok || !b64) {
    const errMsg = data?.errors?.[0]?.message || `Cloudflare HTTP ${res.status}`;
    return { ok: false, error: `Image generation failed: ${errMsg}` };
  }

  return {
    ok: true,
    prompt: cleanPrompt,
    imageData: `data:image/jpeg;base64,${b64}`
  };
}
