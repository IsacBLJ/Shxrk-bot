import { MessageFlags, SlashCommandBuilder } from 'discord.js';

export const calcCommand = new SlashCommandBuilder().setName('calc')
  .setDescription('Calculate a math expression.')
  .addStringOption(o => o.setName('expression').setDescription('For example 204 x 16.8M or sqrt(144)').setRequired(true).setMaxLength(200));

export function calculate(expression) {
  const input = String(expression).replace(/×/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/π/g, 'pi').replace(/\*\*/g, '^');
  if (input.length > 200) throw new Error('Expression is too long.');
  const scales = { k: 1e3, m: 1e6, b: 1e9, t: 1e12, qa: 1e15, qi: 1e18 };
  const tokens = [];
  const parentheses = [];
  let rest = input.trim();
  const fail = () => { throw new Error('Invalid expression. Try 204 x 16.8M, (5 + 3) / 2, or sqrt(144).'); };
  while (rest) {
    const space = rest.match(/^\s+/);
    if (space) { rest = rest.slice(space[0].length); continue; }
    const numberPattern = parentheses.includes(true)
      ? /^\$?((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(qa|qi|[kmbt])?(?=$|[^a-zA-Z]|[xX](?=\s|\d|\.|\(|\$))/i
      : /^\$?((?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(qa|qi|[kmbt])?(?=$|[^a-zA-Z]|[xX](?=\s|\d|\.|\(|\$))/i;
    const number = rest.match(numberPattern);
    if (number) {
      tokens.push({ number: Number(number[1].replaceAll(',', '')) * (scales[number[2]?.toLowerCase()] ?? 1) });
      rest = rest.slice(number[0].length); continue;
    }
    const multiply = rest.match(/^[xX](?=\s|\d|\.|\(|\$|$)/);
    if (multiply) { tokens.push('*'); rest = rest.slice(1); continue; }
    const word = rest.match(/^[a-zA-Z]+/);
    if (word) { tokens.push(word[0].toLowerCase()); rest = rest.slice(word[0].length); continue; }
    if ('()+-*/^%!,.'.includes(rest[0])) {
      if (rest[0] === '(') parentheses.push(typeof tokens.at(-1) === 'string' && /^[a-z]+$/.test(tokens.at(-1)) && !['pi', 'e', 'mod'].includes(tokens.at(-1)));
      if (rest[0] === ')') parentheses.pop();
      tokens.push(rest[0]); rest = rest.slice(1); continue;
    }
    fail();
  }
  let pos = 0;
  const functions = {
    sqrt: [1, Math.sqrt], cbrt: [1, Math.cbrt], abs: [1, Math.abs], round: [1, Math.round],
    floor: [1, Math.floor], ceil: [1, Math.ceil], sin: [1, Math.sin], cos: [1, Math.cos],
    tan: [1, Math.tan], asin: [1, Math.asin], acos: [1, Math.acos], atan: [1, Math.atan],
    log: [1, Math.log10], ln: [1, Math.log], exp: [1, Math.exp], pow: [2, Math.pow],
    min: [0, Math.min], max: [0, Math.max],
  };
  function primary() {
    const token = tokens[pos++];
    if (token === '(') {
      const value = sum();
      if (tokens[pos++] !== ')') fail();
      return value;
    }
    if (typeof token === 'object' && token !== null) return token.number;
    if (token === 'pi') return Math.PI;
    if (token === 'e') return Math.E;
    if (Object.hasOwn(functions, token)) {
      if (tokens[pos++] !== '(') fail();
      const args = [];
      if (tokens[pos] !== ')') {
        args.push(sum());
        while (tokens[pos] === ',') { pos++; args.push(sum()); }
      }
      if (tokens[pos++] !== ')') fail();
      const [count, fn] = functions[token];
      if (count ? args.length !== count : !args.length) fail();
      return fn(...args);
    }
    return fail();
  }
  function postfix() {
    let value = primary();
    while (tokens[pos] === '%' || tokens[pos] === '!') {
      const op = tokens[pos++];
      if (op === '%') value /= 100;
      else {
        if (!Number.isInteger(value) || value < 0 || value > 170) throw new Error('Factorial requires an integer from 0 to 170.');
        let result = 1;
        for (let n = 2; n <= value; n++) result *= n;
        value = result;
      }
    }
    return value;
  }
  function power() {
    const value = postfix();
    return tokens[pos] === '^' ? (pos++, value ** unary()) : value;
  }
  function unary() {
    if (tokens[pos] === '+') { pos++; return unary(); }
    if (tokens[pos] === '-') { pos++; return -unary(); }
    return power();
  }
  function product() {
    let value = unary();
    while (['*', '/', 'mod'].includes(tokens[pos]) || tokens[pos] === '(' || tokens[pos] === 'pi' || tokens[pos] === 'e') {
      const op = ['*', '/', 'mod'].includes(tokens[pos]) ? tokens[pos++] : '*', right = unary();
      if (op === '/' && right === 0) throw new Error('Cannot divide by zero.');
      if (op === 'mod' && right === 0) throw new Error('Cannot divide by zero.');
      value = op === '*' ? value * right : op === 'mod' ? value % right : value / right;
    }
    return value;
  }
  function sum() {
    let value = product();
    while (tokens[pos] === '+' || tokens[pos] === '-') {
      const op = tokens[pos++], right = product();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }
  const result = sum();
  if (pos !== tokens.length) fail();
  if (!Number.isFinite(result)) throw new Error('The result is outside the supported number range.');
  return result;
}

export async function handleCalcInteraction(i) {
  if (!i.isChatInputCommand() || i.commandName !== 'calc') return false;
  const expression = i.options.getString('expression', true);
  try {
    const result = calculate(expression);
    const formatted = formatCalcResult(result);
    await i.reply({ content: '`' + expression.replaceAll('`', '') + ' = ' + formatted + '`',
      flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  } catch (error) {
    await i.reply({ content: error.message, flags: MessageFlags.Ephemeral });
  }
  return true;
}

export function formatCalcResult(result) {
  const rounded = Number(result.toPrecision(15));
  const full = rounded.toLocaleString('en-US', { maximumSignificantDigits: 15 });
  const scale = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']].find(([n]) => Math.abs(rounded) >= n);
  return scale ? full + ' (' + Number((rounded / scale[0]).toPrecision(12)) + scale[1] + ')' : full;
}
