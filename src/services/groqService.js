import { env } from '../config/env.js';

function toJsonSchema(node) {
  if (!node || typeof node !== 'object') return node;
  const out = { ...node };
  if (typeof out.type === 'string') out.type = out.type.toLowerCase();
  if (out.properties) {
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, toJsonSchema(v)]));
  }
  if (out.items) out.items = toJsonSchema(out.items);
  return out;
}

function toOpenAiMessages(systemInstruction, contents) {
  const messages = [];
  if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });

  const pendingCallIds = {};
  let callCounter = 0;

  for (const turn of contents) {
    const parts = turn.parts || [];
    if (turn.role === 'model') {
      const text = parts.filter((p) => p.text).map((p) => p.text).join('\n').trim();
      const calls = parts.filter((p) => p.functionCall).map((p) => {
        const id = p.functionCall.id || `call_${++callCounter}`;
        const name = p.functionCall.name;
        if (!pendingCallIds[name]) pendingCallIds[name] = [];
        pendingCallIds[name].push(id);
        return { id, type: 'function', function: { name, arguments: JSON.stringify(p.functionCall.args || {}) } };
      });
      if (text || calls.length > 0) {
        const msg = { role: 'assistant', content: text || '' };
        if (calls.length > 0) msg.tool_calls = calls;
        messages.push(msg);
      }
    } else {
      const toolResps = parts.filter((p) => p.functionResponse);
      for (const p of toolResps) {
        const name = p.functionResponse.name;
        const callId = pendingCallIds[name]?.shift() || `call_${++callCounter}`;
        messages.push({ role: 'tool', tool_call_id: callId, name, content: JSON.stringify(p.functionResponse.response ?? {}) });
      }
      const text = parts.filter((p) => p.text).map((p) => p.text).join('\n').trim();
      if (text) messages.push({ role: 'user', content: text });
    }
  }
  return messages;
}

async function callOpenAiCompatStream({ url, apiKey, models, systemInstruction, contents, functionDeclarations, onTextDelta }) {
  const messages = toOpenAiMessages(systemInstruction, contents);
  const tools = (functionDeclarations || []).map((d) => ({
    type: 'function',
    function: { name: d.name, description: d.description || '', parameters: toJsonSchema(d.parameters || { type: 'object', properties: {} }) }
  }));

  let lastErr = null;
  for (const m of models) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('Provider timeout')), 15000);
    try {
      const body = { model: m, messages, stream: true };
      if (tools.length > 0) body.tools = tools;

      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ac.signal
      });
      if (!res.ok || !res.body) {
        const errTxt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
      }

      clearTimeout(timer);
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '', fullText = '';
      const toolCallsMap = new Map();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          let parsed;
          try { parsed = JSON.parse(payload); } catch { continue; }
          const delta = parsed.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.content) {
            fullText += delta.content;
            if (typeof onTextDelta === 'function') onTextDelta(delta.content);
          }
          for (const tc of delta.tool_calls || []) {
            const idx = tc.index ?? 0;
            const prev = toolCallsMap.get(idx) || { id: tc.id || '', name: '', arguments: '' };
            if (tc.id) prev.id = tc.id;
            if (tc.function?.name) prev.name += tc.function.name;
            if (tc.function?.arguments) prev.arguments += tc.function.arguments;
            toolCallsMap.set(idx, prev);
          }
        }
      }

      const functionCalls = [];
      const collectedParts = [];
      if (fullText) collectedParts.push({ text: fullText });
      for (const tc of toolCallsMap.values()) {
        let args = {};
        try { args = tc.arguments ? JSON.parse(tc.arguments) : {}; } catch {}
        const fnCall = { id: tc.id, name: tc.name, args };
        functionCalls.push(fnCall);
        collectedParts.push({ functionCall: fnCall });
      }
      return { text: fullText, functionCalls, candidates: [{ content: { role: 'model', parts: collectedParts } }] };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr || new Error('OpenAI-compatible provider failed');
}

export async function callGroqStream(opts) {
  if (!env.groqApiKey) throw new Error('GROQ_API_KEY not configured');
  return callOpenAiCompatStream({
    url: 'https://api.groq.com/openai/v1/chat/completions',
    apiKey: env.groqApiKey,
    models: ['openai/gpt-oss-120b', 'llama-3.1-8b-instant'],
    ...opts
  });
}

export async function callCloudflareTextStream(opts) {
  if (!env.cloudflareAccountId || !env.cloudflareApiToken) {
    throw new Error('Cloudflare credentials not configured');
  }
  return callOpenAiCompatStream({
    url: `https://api.cloudflare.com/client/v4/accounts/${env.cloudflareAccountId}/ai/v1/chat/completions`,
    apiKey: env.cloudflareApiToken,
    models: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/zai-org/glm-4.7-flash', '@cf/meta/llama-3.1-8b-instruct-fast'],
    ...opts
  });
}
