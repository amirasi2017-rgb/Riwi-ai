export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(field.trim()); field = ''; }
      else if (ch === '\n') { row.push(field.trim()); if (row.some((c) => c !== '')) rows.push(row); row = []; field = ''; }
      else field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  if (rows.length < 2) throw new Error('CSV needs a header and at least one row');

  const headers = rows[0].map((h, idx) => h || `column_${idx + 1}`);
  const records = rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = coerceValue(r[idx] ?? ''); });
    return obj;
  });
  return { headers, records };
}

function coerceValue(raw) {
  if (raw === '') return null;
  const num = Number(raw);
  if (!Number.isNaN(num) && raw.trim() !== '') return num;
  if (raw.toLowerCase() === 'true') return true;
  if (raw.toLowerCase() === 'false') return false;
  return raw;
}

export function parseStructuredInput(rawText, format = 'auto') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('Input data is empty');
  const detected = format === 'auto' ? (trimmed.startsWith('[') || trimmed.startsWith('{') ? 'json' : 'csv') : format;
  if (detected === 'json') {
    const parsed = JSON.parse(trimmed);
    const records = Array.isArray(parsed) ? parsed : [parsed];
    if (records.length === 0) throw new Error('JSON array is empty');
    const headerSet = new Set();
    records.forEach((rec) => { if (rec && typeof rec === 'object' && !Array.isArray(rec)) Object.keys(rec).forEach((k) => headerSet.add(k)); });
    return { format: 'json', headers: [...headerSet], records };
  }
  const { headers, records } = parseCsv(trimmed);
  return { format: 'csv', headers, records };
}

export function analyzeDataset({ rawText, format = 'auto', operation = 'summary', column = '', groupBy = '', limit = 10 }) {
  const { format: detectedFormat, headers, records } = parseStructuredInput(rawText, format);

  if (operation === 'summary') {
    const columnStats = {};
    for (const col of headers) {
      const values = records.map((r) => r[col]).filter((v) => v !== null && v !== undefined && v !== '');
      const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (nums.length > 0 && nums.length >= values.length * 0.6) {
        const sorted = [...nums].sort((a, b) => a - b);
        const sum = nums.reduce((acc, n) => acc + n, 0);
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
        columnStats[col] = {
          type: 'numeric', count: nums.length, sum: Number(sum.toFixed(4)),
          mean: Number((sum / nums.length).toFixed(4)), median: Number(median.toFixed(4)),
          min: sorted[0], max: sorted[sorted.length - 1]
        };
      } else {
        const unique = new Set(values.map(String));
        columnStats[col] = { type: 'categorical', nonEmptyCount: values.length, uniqueCount: unique.size, sampleValues: [...unique].slice(0, 5) };
      }
    }
    return { ok: true, format: detectedFormat, rowCount: records.length, columns: headers, columnStats, preview: records.slice(0, 5) };
  }

  if (operation === 'aggregate') {
    if (!groupBy || !headers.includes(groupBy)) throw new Error(`Valid "groupBy" required: ${headers.join(', ')}`);
    const groups = new Map();
    for (const rec of records) {
      const key = String(rec[groupBy] ?? '(empty)');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(rec);
    }
    const rows = [];
    for (const [key, items] of groups.entries()) {
      const entry = { [groupBy]: key, count: items.length };
      if (column && headers.includes(column)) {
        const nums = items.map((r) => Number(r[column])).filter((n) => Number.isFinite(n));
        if (nums.length > 0) {
          const sum = nums.reduce((a, b) => a + b, 0);
          entry[`${column}_sum`] = Number(sum.toFixed(4));
          entry[`${column}_avg`] = Number((sum / nums.length).toFixed(4));
          entry[`${column}_min`] = Math.min(...nums);
          entry[`${column}_max`] = Math.max(...nums);
        }
      }
      rows.push(entry);
    }
    rows.sort((a, b) => b.count - a.count);
    return { ok: true, operation: 'aggregate', groupBy, metricColumn: column || null, groups: rows.slice(0, Math.min(Number(limit) || 20, 50)) };
  }

  if (operation === 'sort_top') {
    if (!column || !headers.includes(column)) throw new Error(`Valid "column" required: ${headers.join(', ')}`);
    const sorted = [...records].sort((a, b) => {
      const va = Number(a[column]), vb = Number(b[column]);
      if (Number.isFinite(va) && Number.isFinite(vb)) return vb - va;
      return String(b[column] ?? '').localeCompare(String(a[column] ?? ''));
    });
    return { ok: true, operation: 'sort_top', column, rows: sorted.slice(0, Math.min(Number(limit) || 10, 50)) };
  }

  throw new Error(`Unsupported operation "${operation}"`);
}
