import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { callCloudflareTextStream, callGroqStream } from './groqService.js';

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
  const textContent = buffer.toString('utf8').slice(0, 40000);
  return { text: `[Attached File | ID: ${attachment.id} | Name: ${attachment.original_name}]\n${textContent}` };
}

export async function generateWithTools({ model, contents, systemInstruction, functionDeclarations, thinkingLevel = 'MEDIUM', onTextDelta }) {
  const hasBinaryMedia = contents.some((t) => (t.parts || []).some((p) => p.inlineData));
  const preferCf = String(process.env.AI_PRIORITY || '').toLowerCase() === 'cloudflare';

  if (!hasBinaryMedia && env.groqApiKey) {
    try { return await callGroqStream({ systemInstruction, contents, functionDeclarations, onTextDelta }); } catch {}
  }

  if (!hasBinaryMedia && preferCf && env.cloudflareAccountId && env.cloudflareApiToken) {
    try { return await callCloudflareTextStream({ systemInstruction, contents, functionDeclarations, onTextDelta }); } catch {}
  }

  let lastErr = null;
  if (env.geminiApiKey) {
    const ai = getGeminiClient();
    const candidates = [...new Set([model, 'gemini-3.8-flash', 'gemini-3.5-flash-lite'].filter(Boolean))];

    for (const candidateModel of candidates) {
      let fullText = '';
      const allFunctionCalls = [];
      const collectedParts = [];
      const ac = new AbortController();
      const firstChunkTimer = setTimeout(() => ac.abort(new Error('Model timeout')), 9000);

      try {
        const config = { systemInstruction, abortSignal: ac.signal };
        if (Array.isArray(functionDeclarations) && functionDeclarations.length > 0) {
          config.tools = [{ functionDeclarations }];
        }
        if (candidateModel.includes('gemini-4') && ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'].includes(thinkingLevel)) {
          config.thinkingConfig = { thinkingLevel };
        }
        const stream = await ai.models.generateContentStream({ model: candidateModel, contents, config });
        let gotAnyChunk = false;
        for await (const chunk of stream) {
          if (!gotAnyChunk) { gotAnyChunk = true; clearTimeout(firstChunkTimer); }
          const parts = chunk.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            if (part.functionCall) allFunctionCalls.push(part.functionCall);
            collectedParts.push(part);
          }
          const delta = chunk.text || '';
          if (delta) { fullText += delta; if (typeof onTextDelta === 'function') onTextDelta(delta); }
        }
        clearTimeout(firstChunkTimer);
        return { text: fullText, functionCalls: allFunctionCalls, candidates: [{ content: { role: 'model', parts: collectedParts } }] };
      } catch (err) {
        clearTimeout(firstChunkTimer);
        lastErr = err;
        const msg = String(err?.message || '');
        const retryable = !fullText && allFunctionCalls.length === 0 && (
          err?.name === 'AbortError' || msg.includes('aborted') || msg.includes('timeout') ||
          msg.includes('503') || msg.includes('429') || msg.includes('UNAVAILABLE') ||
          msg.includes('high demand') || msg.includes('overloaded') || msg.includes('404')
        );
        if (!retryable) throw err;
      }
    }
  }

  if (!hasBinaryMedia && env.cloudflareAccountId && env.cloudflareApiToken) {
    return callCloudflareTextStream({ systemInstruction, contents, functionDeclarations, onTextDelta });
  }
  throw lastErr || new Error('سرورهای رایگان موقتاً شلوغ هستند، چند ثانیه بعد امتحان کنید.');
}

async function fetchFreeWebFallback(query) {
  const sources = [], snippets = [];
  const tasks = [
    fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.AbstractText) { snippets.push(d.AbstractText); if (d.AbstractURL) sources.push({ title: d.Heading || 'DuckDuckGo', url: d.AbstractURL }); }
        for (const item of (d?.RelatedTopics || []).slice(0, 3)) {
          if (item?.Text && item?.FirstURL) { snippets.push(item.Text); sources.push({ title: item.Text.slice(0, 60), url: item.FirstURL }); }
        }
      }).catch(() => {}),
    ...['fa', 'en'].map((lang) =>
      fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=2&utf8=1&format=json`, { signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          for (const item of d?.query?.search || []) {
            const clean = String(item.snippet || '').replace(/<[^>]+>/g, '');
            snippets.push(`${item.title}: ${clean}`);
            sources.push({ title: `${item.title} (Wikipedia)`, url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}` });
          }
        }).catch(() => {})
    ),
    fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=fa&gl=IR&ceid=IR:fa`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.text() : ''))
      .then((xml) => {
        const items = [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/g)].slice(0, 4);
        for (const m of items) {
          if (m[1] && m[2]) { snippets.push(`خبر (${m[3]?.trim() || ''}): ${m[1].trim()}`); sources.push({ title: m[1].trim().slice(0, 80), url: m[2].trim() }); }
        }
      }).catch(() => {})
  ];
  await Promise.all(tasks);
  const seen = new Set();
  return { ok: snippets.length > 0, query, summary: snippets.join('\n') || 'No live results found.', sources: sources.filter((s) => s.url && !seen.has(s.url) && seen.add(s.url)) };
}

export async function runGroundedWebSearch(query, model = env.geminiSearchModel) {
  if (env.geminiApiKey) {
    try {
      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model, contents: `Search the web and provide a factual summary with dates for: ${query}`, config: { tools: [{ googleSearch: {} }] }
      });
      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const seen = new Set(), sources = [];
      for (const chunk of rawChunks) {
        const uri = chunk?.web?.uri;
        if (uri && !seen.has(uri)) { seen.add(uri); sources.push({ title: chunk?.web?.title || uri, url: uri }); }
      }
      if (sources.length > 0 || response.text) return { ok: true, query, summary: response.text || '', sources };
    } catch {}
  }
  return fetchFreeWebFallback(query);
}
