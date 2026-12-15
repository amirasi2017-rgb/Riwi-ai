import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

let cachedClient = null;

export function getGeminiClient() {
  if (!env.geminiApiKey) throw new Error('GEMINI_API_KEY is not configured.');
  if (!cachedClient) cachedClient = new GoogleGenAI({ apiKey: env.geminiApiKey });
  return cachedClient;
}

export async function attachmentToGeminiPart(attachment) {
  const filePath = path.join(env.uploadDir, attachment.stored_name);
  const buffer = await fs.readFile(filePath);
  if (attachment.mime_type.startsWith('image/') || attachment.mime_type === 'application/pdf') {
    return { inlineData: { mimeType: attachment.mime_type, data: buffer.toString('base64') } };
  }
  const textContent = buffer.toString('utf8').slice(0, 60000);
  return { text: `[Attached File | ID: ${attachment.id} | Name: ${attachment.original_name}]\n${textContent}` };
}

export async function generateWithTools({ model, contents, systemInstruction, functionDeclarations, thinkingLevel = 'MEDIUM', onTextDelta }) {
  const ai = getGeminiClient();
  const config = { systemInstruction, tools: [{ functionDeclarations }] };
  if (model.includes('gemini-4') && ['LOW', 'MEDIUM', 'HIGH'].includes(thinkingLevel)) {
    config.thinkingConfig = { thinkingLevel };
  }

  const stream = await ai.models.generateContentStream({ model, contents, config });
  let fullText = '';
  const allFunctionCalls = [];
  const collectedParts = [];

  for await (const chunk of stream) {
    const parts = chunk.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.functionCall) allFunctionCalls.push(part.functionCall);
      collectedParts.push(part);
    }
    const delta = chunk.text || '';
    if (delta) {
      fullText += delta;
      if (typeof onTextDelta === 'function') onTextDelta(delta);
    }
  }

  return {
    text: fullText,
    functionCalls: allFunctionCalls,
    candidates: [{ content: { role: 'model', parts: collectedParts } }]
  };
}

export async function runGroundedWebSearch(query, model = env.geminiSearchModel) {
  if (!env.geminiApiKey) return { ok: false, error: 'GEMINI_API_KEY missing.', sources: [] };
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model,
    contents: `Search the web and provide an accurate, factual summary with dates for: ${query}`,
    config: { tools: [{ googleSearch: {} }] }
  });
  const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const seen = new Set();
  const sources = [];
  for (const chunk of rawChunks) {
    const uri = chunk?.web?.uri;
    const title = chunk?.web?.title || uri;
    if (uri && !seen.has(uri)) { seen.add(uri); sources.push({ title, url: uri }); }
  }
  return { ok: true, query, summary: response.text || '', sources };
}
