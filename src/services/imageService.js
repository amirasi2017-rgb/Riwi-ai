import { env } from '../config/env.js';

const BLOCKED_PATTERNS = [
  /\b(nsfw|porn|pornography|porno|nude|nudity|naked|hentai|erotic|erotica|xxx|sexually explicit|intercourse|genitalia|fetish|bdsm|topless|bottomless|stripper|onlyfans|child sexual|underage|gore|beheading)\b/i,
  /(سکس|پورن|پورنو|شهوانی|برهنه|لخت|آلت تناسلی|رابطه جنسی|محتوای بزرگسالان)/
];

export function isPromptSafe(prompt) {
  const text = String(prompt || '').trim();
  if (!text) return false;
  return !BLOCKED_PATTERNS.some((re) => re.test(text));
}

export async function generateImage({ prompt, steps = 6 }) {
  const cleanPrompt = String(prompt || '').trim().slice(0, 1800);
  if (!cleanPrompt) return { ok: false, error: 'متن توصیف تصویر خالی است.' };

  if (!isPromptSafe(cleanPrompt)) {
    return {
      ok: false,
      blocked: true,
      error: 'این درخواست به دلیل قوانین ایمنی محتوا مسدود شد و امکان ساخت آن وجود ندارد.'
    };
  }

  if (!env.cloudflareAccountId || !env.cloudflareApiToken) {
    return {
      ok: false,
      error: 'سرویس ساخت تصویر هنوز روی سرور تنظیم نشده است (کلیدهای کلودفلر وارد نشده‌اند).'
    };
  }

  const safeSteps = Math.min(8, Math.max(1, Number(steps) || 6));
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
