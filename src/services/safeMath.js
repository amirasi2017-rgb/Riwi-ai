const CONSTANTS = { pi: Math.PI, e: Math.E };
const FUNCTIONS = {
  sqrt: (x) => Math.sqrt(x),
  abs: (x) => Math.abs(x),
  round: (x) => Math.round(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  log: (x) => Math.log10(x),
  ln: (x) => Math.log(x),
  min: (...args) => Math.min(...args),
  max: (...args) => Math.max(...args),
  pow: (a, b) => Math.pow(a, b)
};

function tokenize(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let numStr = '', dots = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === '.') dots++;
        if (dots > 1) throw new Error(`Invalid number near "${numStr}."`);
        numStr += expr[i++];
      }
      if (numStr === '.') throw new Error('Unexpected "."');
      tokens.push({ type: 'NUMBER', value: Number(numStr) });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i])) ident += expr[i++];
      tokens.push({ type: 'IDENT', value: ident.toLowerCase() });
      continue;
    }
    if ('+-*/%^(),'.includes(ch)) { tokens.push({ type: 'OP', value: ch }); i++; continue; }
    throw new Error(`Unsupported character "${ch}"`);
  }
  return tokens;
}

export function evaluateMathExpression(expression) {
  if (typeof expression !== 'string' || !expression.trim()) throw new Error('Expression must be non-empty');
  if (expression.length > 500) throw new Error('Expression is too long');

  const tokens = tokenize(expression);
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++] || null;

  function parseExpression() {
    let left = parseTerm();
    while (peek()?.type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (peek()?.type === 'OP' && ['*', '/', '%'].includes(peek().value)) {
      const op = consume().value;
      const right = parsePower();
      if (op === '*') left *= right;
      else if (op === '/') { if (right === 0) throw new Error('Division by zero'); left /= right; }
      else { if (right === 0) throw new Error('Modulo by zero'); left %= right; }
    }
    return left;
  }

  function parsePower() {
    let base = parseUnary();
    if (peek()?.type === 'OP' && peek().value === '^') {
      consume();
      base = Math.pow(base, parsePower());
    }
    return base;
  }

  function parseUnary() {
    if (peek()?.type === 'OP' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error('Unexpected end of expression');
    if (tok.type === 'NUMBER') { consume(); return tok.value; }
    if (tok.type === 'IDENT') {
      consume();
      if (peek()?.type === 'OP' && peek().value === '(') {
        consume();
        const args = [];
        if (!(peek()?.type === 'OP' && peek().value === ')')) {
          args.push(parseExpression());
          while (peek()?.type === 'OP' && peek().value === ',') { consume(); args.push(parseExpression()); }
        }
        if (!(peek()?.type === 'OP' && peek().value === ')')) throw new Error(`Missing ")" for "${tok.value}"`);
        consume();
        const fn = FUNCTIONS[tok.value];
        if (!fn) throw new Error(`Unknown function "${tok.value}"`);
        if (args.length === 0) throw new Error(`Function "${tok.value}" needs arguments`);
        return fn(...args);
      }
      if (Object.hasOwn(CONSTANTS, tok.value)) return CONSTANTS[tok.value];
      throw new Error(`Unknown identifier "${tok.value}"`);
    }
    if (tok.type === 'OP' && tok.value === '(') {
      consume();
      const val = parseExpression();
      if (!(peek()?.type === 'OP' && peek().value === ')')) throw new Error('Missing ")"');
      consume();
      return val;
    }
    throw new Error(`Unexpected token "${tok.value}"`);
  }

  const result = parseExpression();
  if (pos < tokens.length) throw new Error(`Unexpected token "${tokens[pos].value}"`);
  if (!Number.isFinite(result)) throw new Error('Result is not finite');
  return result;
}
