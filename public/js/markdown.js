function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function sanitizeUrl(url) {
  try { const p = new URL(url); return (p.protocol === 'http:' || p.protocol === 'https:') ? p.href : null; }
  catch { return null; }
}
export function renderMarkdown(rawText) {
  const escaped = escapeHtml(rawText || '');
  const codeBlocks = [];
  let text = escaped.replace(/```(\w*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code class="lang-${lang}">${code}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });
  text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const safe = sanitizeUrl(url.replace(/&amp;/g, '&'));
    return safe ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>');
  const out = [];
  let inList = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('@@CODEBLOCK_')) { if (inList) { out.push('</ul>'); inList = false; } out.push(trimmed); continue; }
    if (/^###\s+/.test(trimmed)) { if (inList) { out.push('</ul>'); inList = false; } out.push(`<h3>${trimmed.replace(/^###\s+/, '')}</h3>`); }
    else if (/^##\s+/.test(trimmed)) { if (inList) { out.push('</ul>'); inList = false; } out.push(`<h2>${trimmed.replace(/^##\s+/, '')}</h2>`); }
    else if (/^#\s+/.test(trimmed)) { if (inList) { out.push('</ul>'); inList = false; } out.push(`<h1>${trimmed.replace(/^#\s+/, '')}</h1>`); }
    else if (/^[-*]\s+/.test(trimmed)) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${trimmed.replace(/^[-*]\s+/, '')}</li>`); }
    else if (trimmed === '') { if (inList) { out.push('</ul>'); inList = false; } }
    else { if (inList) { out.push('</ul>'); inList = false; } out.push(`<p>${trimmed}</p>`); }
  }
  if (inList) out.push('</ul>');
  let html = out.join('\n');
  codeBlocks.forEach((b, i) => { html = html.replace(`@@CODEBLOCK_${i}@@`, b); });
  return html;
}
