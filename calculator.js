import { MessageFlags, SlashCommandBuilder } from 'discord.js';

export const calcCommand = new SlashCommandBuilder().setName('calc')
  .setDescription('Calculate a math expression.')
  .addStringOption(o => o.setName('expression').setDescription('For example 2 x 2 + 5').setRequired(true).setMaxLength(200));

export function calculate(expression) {
  const input = String(expression).replace(/[xX×]/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  if (input.length > 200) throw new Error('Expression is too long.');
  const tokens = input.match(/(?:\d+(?:\.\d*)?|\.\d+)|[()+\-*/^]|\s+|./g)?.filter(t => !/^\s+$/.test(t)) ?? [];
  let pos = 0;
  const fail = () => { throw new Error('Invalid expression. Try 2 x 2 or (5 + 3) / 2.'); };
  function primary() {
    const token = tokens[pos++];
    if (token === '(') {
      const value = sum();
      if (tokens[pos++] !== ')') fail();
      return value;
    }
    if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) return fail();
    return Number(token);
  }
  function power() {
    const value = primary();
    return tokens[pos] === '^' ? (pos++, value ** unary()) : value;
  }
  function unary() {
    if (tokens[pos] === '+') { pos++; return unary(); }
    if (tokens[pos] === '-') { pos++; return -unary(); }
    return power();
  }
  function product() {
    let value = unary();
    while (tokens[pos] === '*' || tokens[pos] === '/') {
      const op = tokens[pos++], right = unary();
      if (op === '/' && right === 0) throw new Error('Cannot divide by zero.');
      value = op === '*' ? value * right : value / right;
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
    const formatted = Number(result.toPrecision(14)).toString();
    await i.reply({ content: '`' + expression.replaceAll('`', '') + ' = ' + formatted + '`',
      flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  } catch (error) {
    await i.reply({ content: error.message, flags: MessageFlags.Ephemeral });
  }
  return true;
}
