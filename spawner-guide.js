import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorBuilder,
  SlashCommandBuilder, StringSelectMenuBuilder, TextDisplayBuilder } from 'discord.js';

export const spawnerGuideCommand = new SlashCommandBuilder().setName('spawnerguide')
  .setDescription('Explain the spawner market, commands, stock, tickets and tax.');

const pages = [
  ['Overview', `## Spawner guide
The Spawner Central panel shows the current Buy and Sell prices and available team stock.

**Buy** means you pay for spawners. **Sell** means the server pays you. Choose a type and quantity, then enter your Minecraft IGN.

Choose **Trusted (Slow)** for a trusted trader ticket or **Spawner team (Fast)** for a team ticket. The customer and the appropriate team handle the in-game exchange.

Use the buttons or page menu below to explore each part of the system.`],
  ['Trading', `## Trading and tickets
**/buy spawner** · Start a buy ticket for the selected spawner.
**/sell spawner** · Start a sell ticket for the selected spawner.
You can also use Buy or Sell on the public price panel.

Spawner Team members can claim team tickets. The claimer can unclaim, and bot admins can force unclaim or close. Use **Mark Complete** to confirm the trade and have the customer submit a star rating with a reason. Customers can cancel their trade.

The **Blacklist** control applies the configured blacklist role after confirmation. Members with that role cannot open new spawner tickets.

**!oi** · A manager can request a status update in a claimed Spawner Team ticket. It is unavailable in Trusted tickets.
**/setign ign** · Save your Minecraft IGN for spawner staff displays.

**/market close category reason** · Managers close tickets in one market category.
**/market wipe reason** · Managers close all market tickets. Customers receive the closure reason.`],
  ['Prices', `## Prices and history
**/spawner buy type price** · Set the public Buy price per spawner.
**/spawner sell type price** · Set the public Sell price per spawner.
**/spawnerprice set type side amount** · Another way to update a price.

**!sp** · Open the price-change guide.
**!sp buy type amount** · Set the Buy price.
**!sp sell type amount** · Set the Sell price.
**@bot type webuy amount** · Set the public Sell price, since the server buys from the member.
**@bot type wesell amount** · Set the public Buy price.

Use amounts like ` + '`15m`, `1.5b`' + ` or ` + '`25k`' + `. The Sell price cannot exceed Buy. Changes refresh the price panel and are logged.

**/pricehistory type [side]** · Review recorded price changes. The price panel chart also lets you switch type, time range and Buy/Sell or All.`],
  ['Stock', `## Stock and availability
**/stockboard** · Post the team stock board in the current channel.
**/stockcheck** · Send a stock check to Spawner Team and Trusted members now. This starts a new check and resets its next scheduled time.
**/stockforce set amount type [member]** · Spawner managers and bot admins can select a member to replace that member’s count. Leave member blank to adjust the team total while keeping individual reports.
**/stockforce check member** · Send a stock check DM to up to five selected Spawner Team or Trusted members. The daily schedule stays unchanged.
**/stockremove amount type** · Spawner managers and bot admins can subtract stock from a type. The total stops at zero and the panels refresh.

The bot sends stock checks by DM every **24 hours**. Each member enters their own quantities and submits them. Leave unused types blank. Saved stock updates the public price panel and stock boards.

After a completed trade, the team member may be prompted to enter the remaining stock for that type. Keep it accurate so customers see the correct availability.`],
  ['Tax', `## Tax and payments
Completed Spawner Team tickets add tax to the staff member’s balance using the ticket quantity.

**0–63** · No tax
**64–255** · 25k per spawner
**256–1,727** · 50k per spawner
**1,728+** · 62.5k per spawner
The rate applies to the whole ticket. Sell trade totals also show the separate 2% trade deduction where applicable.

**/taxboard** · Post outstanding tax balances.
**I paid** · Submit a payment screenshot from the board. The owner reviews it in the configured tax-proof channel. Acceptance reduces the balance and sends a DM. Denial sends a DM for another review.

**/forcetax member amount action** · Managers add or remove a tax amount.
**/taxhistory [member]** · View tax history.
**/taxremind [all] [members]** · Preview and confirm reminders for members who owe tax.`],
  ['Traders', `## Trader records
**/tradehistory [member]** · View completed trade records. Defaults to yourself. Spawner staff can view other members.
**/traderprofile [member]** · Show completed trades and outstanding tax. Viewing another member requires manager access.
**/toptraders** · Show the trader leaderboard.
**/spawnercalc type how-many sell-or-buy** · Calculate the total for a trade, including the sell tax when applicable.

Use the ticket’s completion and rating controls to record the trade and customer feedback.`],
  ['Settings', `## Configuration
**/configurespawner** · Open the marketplace settings panel.

Edit or add spawners, set prices and minimum quantities, choose buttons or dropdowns, hide types, and post the public price panel. The minimum is checked when opening a trade.

**Spawner roles** · Set the manager, primary Spawner Team, Trusted and blacklist roles. Managers control prices and market actions. The blacklist role blocks new spawner tickets.
**Ticket categories** · Choose separate categories for Trusted Buy/Sell and Spawner Team Buy/Sell.
**/configurelogs → Spawner** · Set trade logs, price-change logs and the private tax-proof review channel.
**/paneladd** · Bot admins can post the saved Spawner Prices or Stockboard panel in the current channel.

**/spawnerhide type** · Hide a spawner and close its linked tickets. Review the impact before using it.
**/spawnerrules** · Post the Spawner Team rules and guidelines.`],
];

const commandPages = [
  ['Trading', `## Spawner commands · Trading
**/buy spawner** · Open a buy ticket.
**/sell spawner** · Open a sell ticket.
**/spawnercalc type how-many sell-or-buy** · Calculate a trade total.
**/tradehistory [member]** · View completed trades.
**/traderprofile [member]** · View a trader’s record and tax.
**/toptraders** · Show the trader leaderboard.
**/setign ign** · Save your staff Minecraft IGN.
**!oi** · Request a status update in a claimed Spawner Team ticket.`],
  ['Prices', `## Spawner commands · Prices
**/spawner buy type price** · Set the panel’s Buy price.
**/spawner sell type price** · Set the panel’s Sell price.
**/spawnerprice set type side amount** · Set either price.
**/pricehistory type [side]** · View recorded price changes.
**!sp** · Show price command help.
**!sp buy type amount** · Set the panel’s Buy price.
**!sp sell type amount** · Set the panel’s Sell price.
**@bot type webuy amount** · Set the panel’s Sell price.
**@bot type wesell amount** · Set the panel’s Buy price.
Use amounts like 15m or 1.5b. Price changes require the configured manager role or bot admin access.`],
  ['Stock and tax', `## Spawner commands · Stock and tax
**/spawner stockpanel** · Post the live stock and price controls in this channel. Panels are sorted by lifetime ticket openings, most requested last.
**/stockboard** · Post the team stock board.
**/stockcheck** · Send a stock check now.
**/taxboard** · Post outstanding tax balances.
**/taxhistory [member]** · View tax history.
**/forcetax member amount action** · Add or remove tax.
**/taxremind** · Preview tax reminders for selected members or everyone owing tax.
Use the stock check to update quantities and **I paid** on the tax board to submit proof.`],
  ['Management', `## Spawner commands · Management
**/configurespawner** · Configure roles, prices, minimums, layouts and ticket categories.
**/spawnerhide type** · Hide a type and close its linked tickets.
**/market close category reason** · Close tickets in one market category.
**/market wipe reason** · Close all market tickets.
**/spawnerrules** · Post the team rules.
**/spawnerguide** · Explain the full spawner system.
**/spawner cmds** · Open this command list.
**/configurelogs** · Configure spawner log channels under Spawner.
Management commands require the configured roles or bot admin access.`],
];

export function spawnerGuidePanel(page = 0, commands = false) {
  const sections = commands ? commandPages : pages;
  const prefix = commands ? 'spawner-cmds' : 'spawner-guide';
  page = Math.max(0, Math.min(Number(page) || 0, sections.length - 1));
  const [name, content] = sections[page];
  const row = (...items) => new ActionRowBuilder().addComponents(items);
  const button = (n, label, disabled) => new ButtonBuilder().setCustomId(`${prefix}:page:${n}`)
    .setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
  const panel = new ContainerBuilder().setAccentColor(0xd4af37)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1))
    .addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId(prefix + ':select')
      .setPlaceholder('Choose a section').addOptions(sections.map(([label], index) => ({
        label, value: String(index), default: index === page,
      })))))
    .addActionRowComponents(row(button(page - 1, 'Previous', page === 0),
      button(page, `${name} · ${page + 1}/${sections.length}`, true), button(page + 1, 'Next', page === sections.length - 1)));
  return { flags: MessageFlags.IsComponentsV2, components: [panel], allowedMentions: { parse: [] } };
}

export async function handleSpawnerGuide(i) {
  if (i.isChatInputCommand() && i.commandName === 'spawner' && i.options.getSubcommand(false) === 'cmds') {
    await i.reply(spawnerGuidePanel(0, true)); return true;
  }
  if (i.isChatInputCommand() && i.commandName === 'spawnerguide') {
    await i.reply(spawnerGuidePanel());
    return true;
  }
  const commands = i.customId?.startsWith('spawner-cmds:');
  if (!commands && !i.customId?.startsWith('spawner-guide:')) return false;
  const raw = i.isStringSelectMenu() ? i.values[0] : i.isButton() ? i.customId.split(':')[2] : null;
  const page = Number(raw);
  if (raw === null || !Number.isInteger(page) || page < 0 || page >= (commands ? commandPages : pages).length) return true;
  await i.update(spawnerGuidePanel(page, commands));
  return true;
}
