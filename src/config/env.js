import dotenv from 'dotenv';
import crypto from 'node:crypto';
import path from 'node:path';

dotenv.config();

const isProd = process.env.NODE_ENV === 'production';
let sessionSecret = process.env.SESSION_SECRET?.trim();
if (!sessionSecret) sessionSecret = crypto.randomBytes(32).toString('hex');

export const env = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  groqApiKey: process.env.GROQ_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash',
  geminiSearchModel: process.env.GEMINI_SEARCH_MODEL?.trim() || process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash',
  dbPath: path.resolve(process.env.DB_PATH || './data/riwo.db'),
  tursoDatabaseUrl: process.env.TURSO_DATABASE_URL?.trim() || '',
  tursoAuthToken: process.env.TURSO_AUTH_TOKEN?.trim() || '',
  uploadDir: path.resolve(process.env.UPLOAD_DIR || './uploads'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 10) * 1024 * 1024,
  authMode: (process.env.AUTH_MODE || 'owner').toLowerCase() === 'multiuser' ? 'multiuser' : 'owner',
  ownerName: process.env.OWNER_NAME?.trim() || 'Owner',
  ownerEmail: process.env.OWNER_EMAIL?.trim() || 'owner@riwo.local',
  ownerPin: process.env.OWNER_PIN?.trim() || '',
  adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() || '',
  sessionSecret,
  actionWebhookUrl: process.env.ACTION_WEBHOOK_URL?.trim() || '',
  cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '',
  cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN?.trim() || '',
  brevoApiKey: process.env.BREVO_API_KEY?.trim() || '',
  brevoSenderEmail: process.env.BREVO_SENDER_EMAIL?.trim() || '',
  brevoSenderName: process.env.BREVO_SENDER_NAME?.trim() || 'RIWO AI'
};
