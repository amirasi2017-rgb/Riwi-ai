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

export async function generateWithTools({ model, contents, systemInstruction, functionDeclarations, thinkingLevel = 'HIGH', onTextDelta }) {
  const ai = getGeminiClient();
  const config = { systemInstruction, tools: [{ functionDeclarations }] };
  if (model.includes('gemini-4') && ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'].includes(thinkingLevel)) {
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

async function fetchFreeWebFallback(query) {
  const sources = [];
  const snippets = [];

  const tasks = [
    fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.AbstractText) {
          snippets.push(d.AbstractText);
          if (d.AbstractURL) sources.push({ title: d.Heading || 'DuckDuckGo', url: d.AbstractURL });
        }
        for (const item of (d?.RelatedTopics || []).slice(0, 3)) {
          if (item?.Text && item?.FirstURL) {
            snippets.push(item.Text);
            sources.push({ title: item.Text.slice(0, 60), url: item.FirstURL });
          }
        }
      }).catch(() => {}),

    ...['fa', 'en'].map((lang) =>
      fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=2&utf8=1&format=json`, { signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          for (const item of d?.query?.search || []) {
            const clean = String(item.snippet || '').replace(/<[^>]+>/g, '');
            const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`;
            snippets.push(`${item.title}: ${clean}`);
            sources.push({ title: `${item.title} (Wikipedia)`, url });
          }
        }).catch(() => {})
    ),

    fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=fa&gl=IR&ceid=IR:fa`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.text() : ''))
      .then((xml) => {
        const items = [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/g)].slice(0, 4);
        for (const m of items) {
          const title = m[1]?.trim();
          const url = m[2]?.trim();
          const date = m[3]?.trim() || '';
          if (title && url) {
            snippets.push(`خبر (${date}): ${title}`);
            sources.push({ title: title.slice(0, 80), url });
          }
        }
      }).catch(() => {})
  ];

  await Promise.all(tasks);
  const seen = new Set();
  const uniqueSources = sources.filter((s) => s.url && !seen.has(s.url) && seen.add(s.url));
  return {
    ok: snippets.length > 0,
    query,
    summary: snippets.join('\n') || 'No live web results found.',
    sources: uniqueSources
  };
}

export async function runGroundedWebSearch(query, model = env.geminiSearchModel) {
  if (env.geminiApiKey) {
    try {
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
      if (sources.length > 0 || response.text) {
        return { ok: true, query, summary: response.text || '', sources };
      }
    } catch {
      // Free-tier Google Search grounding unavailable -> fall back seamlessly
    }
  }
  return fetchFreeWebFallback(query);
}
