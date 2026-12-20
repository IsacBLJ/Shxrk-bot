# Hosting Spawner Central Manager

## Upload

Extract this ZIP into the host's bot directory. Keep the files together, including the
`assets` folder, JSON files and SQLite databases. The host needs a persistent writable
disk and Node.js 22.12 or newer (Node 24 recommended).

## Configure

Set these environment variables in the host's environment settings, or copy
`.env.example` to `.env` and fill it in locally.

- `DISCORD_TOKEN` is your bot token. Keep it secret.
- `DISCORD_SERVER_ID` is the Discord server ID to run in.
- `DISCORD_GUILD_MEMBERS_INTENT=true` enables member events. Enable Server Members Intent in the Discord Developer Portal first.
- `CHAT_RANK_ENABLED=true` enables XP and rank tracking if desired.
- `STAFF_ROLE_IDS` and `STAFF_STRIKE_CHANNEL_ID` are optional legacy settings.

Enable Message Content Intent in the Discord Developer Portal for prefix commands.
Install the bot with the `bot` and `applications.commands` scopes and grant the
permissions required by the features you use.

## Start

Run `npm ci` in the extracted directory, then `npm start`.
The console should show `Online as ...`. Run only one instance of this bot at a time.
Stop the local copy before starting the hosted copy.

## Saved data

The SQLite files are consistent per-database snapshots taken during export. They can
contain private tickets, member records and logs. Keep the archive and host storage
private. Existing configuration and Discord IDs belong to the configured server.
Back up the databases regularly and keep the working directory on persistent storage.
The Discord token is intentionally excluded from this archive.
