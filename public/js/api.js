export function getApiBase() {
  const saved = localStorage.getItem('riwo_api_base');
  if (saved) return saved.replace(/\/+$/, '');
  if (location.hostname === 'localhost' && !location.port) return 'https://riwo-ai.onrender.com';
  return '';
}
export function setApiBase(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem('riwo_api_base', clean);
  else localStorage.removeItem('riwo_api_base');
}
export const apiUrl = (path) => `${getApiBase()}${path}`;
export function saveAuthToken(token) { if (token) localStorage.setItem('riwo_token', token); }
export function clearAuthToken() { localStorage.removeItem('riwo_token'); }

export async function apiFetch(url, options = {}) {
  const isFormData = options.body instanceof FormData;
  const token = localStorage.getItem('riwo_token');
  const headers = isFormData ? { ...(options.headers || {}) } : { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(apiUrl(url), { credentials: 'include', ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function streamChat({ conversationId, message, attachmentIds = [], onEvent }) {
  const token = localStorage.getItem('riwo_token');
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(apiUrl('/api/chat/stream'), {
    method: 'POST', credentials: 'include', headers,
    body: JSON.stringify({ conversationId, message, attachmentIds })
  });
  if (!res.ok || !res.body) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Stream failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx;
    while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
      const rawBlock = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      let eventName = 'message', dataStr = '';
      for (const line of rawBlock.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (dataStr) {
        try { onEvent(eventName, JSON.parse(dataStr)); } catch { onEvent(eventName, { raw: dataStr }); }
      }
    }
  }
}
