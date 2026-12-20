# Control Bot

A Discord bot with a `/ping` slash command that replies with `Pong!`. The command lives in `index.js`.

## Set up the Discord app

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. On the **Bot** page, generate or reset the bot token. Keep it private. Leave **Interactions Endpoint URL** blank so the bot receives commands through its Discord connection.
3. On the **Installation** page, enable **Guild Install** and choose the Discord-provided install link. Add the `bot` and `applications.commands` scopes under **Guild Install**. The bot needs **Manage Channels** to create and close ticket channels. It also needs **View Channel**, **Send Messages**, **Embed Links**, and **Attach Files** where you post panels. **Manage Expressions** is needed only when uploading the custom ticket emojis.
4. Open the install link and add the bot to a server you manage. For quick slash command updates, enable **Developer Mode** in Discord under **User Settings → Advanced**, then right-click the server icon and choose **Copy Server ID**.

## Run in PowerShell

Use Node.js 22.12 or newer. From this folder, run:

```powershell
npm install
Copy-Item .env.example .env
```

Open `.env` locally and fill in your bot token and test server ID. Keep the token private. Run `node --env-file-if-exists=.env upload-ticket-emojis.mjs` once to add the ticket icons and `node --env-file-if-exists=.env configure-ticket-categories.mjs` to create the ticket destinations, then run `npm start`. When the terminal says **Online as**, type `/ping` in your test server. Press **Ctrl+C** to stop the bot.

## Ping roles

Create four roles named **Announcement Ping**, **Giveaway Ping**, **Quickdrop Ping**, and **Spawner Prices**. Give the bot **Manage Roles** and place its role above those four roles. In the panel channel, the bot needs **View Channel**, **Send Messages**, **Embed Links**, **Add Reactions**, and **Read Message History**.

Use `/pingroles` in that channel to post the green panel. Members can add a reaction to get the matching role and remove their reaction to give it up.

Run `/setping` in the panel channel and choose a server role and emoji. It adds the role to the existing panel or changes its emoji if the role is already listed. Use the optional `message_id` to target a particular panel. To clear an old emoji from the message, the bot needs **Manage Messages** in that channel. Members keep any roles they already received when an emoji changes.

Run `/editping` in the same channel to select a role already on the panel and replace its emoji. If you already reacted before the bot processed the role, remove your reaction and add it again after the update.

## Staff applications

Run `/applicationpanel` in the channel where you want the panel to appear. Set `review_channel` to the private staff channel that should receive completed applications.

## Multi leaderboard

Manage Server members can run `/multileaderboard` in the configured rank commands channel to post a public leaderboard. Members can move between pages with the Left and Right buttons. The Filter button opens a private dropdown where the member can switch between level, message, voice time, lifetime points, monthly points, and weekly points rankings.

## Support tickets

Run `/ticketpanel` in the channel where members should open tickets and choose a `support_role`. The six dropdown choices each route to their own Discord category; the destinations are stored in `ticket-categories.json`. Members choose Support, Claim Giveaway, Sponsor Giveaway, Report Member, Report Staff, or Advertisement from the dropdown. The category names use standard emoji characters; the dropdown uses the matching custom ticket emoji. The bot needs **Manage Channels** to create private ticket channels and **Attach Files** in the panel channel for the banner. It gives access to the ticket opener, support role, and itself. Members can have one open ticket at a time.

The **Close ticket** button hides the channel from the opener and keeps the conversation available to the support team. It does not delete the channel or its messages. The one-time emoji upload script needs **Manage Expressions** on the bot.
