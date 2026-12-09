// scripts/check-command-permissions.js — Why can't players see a command?
// Reads (changes nothing) what Discord has set for Grimbold's commands in the
// server: the per-command permission overrides from Server Settings →
// Integrations → Grimbold, and whether roles may "Use Application Commands"
// in the art channel. Usage on the server: node scripts/check-command-permissions.js ["Tag art"]

require('dotenv').config();
const { REST, Routes } = require('discord.js');

const NAME = process.argv[2] || 'Tag art';
const ART_CHANNEL = process.env.ART_CHANNEL_ID || '1505852703845384314';
const USE_APP_COMMANDS = 1n << 31n;
const VIEW_CHANNEL = 1n << 10n;
const KIND = { 1: 'role', 2: 'user', 3: 'channel' };

(async () => {
  const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;
  if (!DISCORD_TOKEN || !CLIENT_ID || !GUILD_ID) throw new Error('DISCORD_TOKEN, CLIENT_ID and GUILD_ID must be set (.env).');
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const [commands, roles, overrides] = await Promise.all([
    rest.get(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)),
    rest.get(Routes.guildRoles(GUILD_ID)),
    rest.get(Routes.guildApplicationCommandsPermissions(CLIENT_ID, GUILD_ID)).catch(() => [])
  ]);
  const roleName = id => (id === GUILD_ID ? '@everyone' : (roles.find(role => role.id === id) || {}).name || id);
  const target = (permission) => {
    if (permission.type === 3 && permission.id === String(BigInt(GUILD_ID) - 1n)) return 'all channels';
    if (permission.type === 1) return `role ${roleName(permission.id)}`;
    return `${KIND[permission.type]} ${permission.id}`;
  };

  const command = commands.find(entry => entry.name === NAME);
  console.log(command
    ? `"${NAME}" is registered (id ${command.id}); default_member_permissions: ${command.default_member_permissions ?? 'none (everyone)'}.`
    : `"${NAME}" is NOT registered in this server: run node deploy-commands.js.`);

  // Overrides on the whole app (id = CLIENT_ID) apply to every command without its own.
  for (const [label, id] of [['Whole app (every command)', CLIENT_ID], [`"${NAME}"`, command && command.id]]) {
    const entry = overrides.find(item => item.id === id);
    console.log(`\n${label} overrides (Server Settings → Integrations → Grimbold):`);
    if (!entry || !entry.permissions.length) console.log('  none');
    else entry.permissions.forEach(permission => console.log(`  ${permission.permission ? 'ALLOW' : 'DENY '} ${target(permission)}`));
  }

  // The art channel's overwrites: Use Application Commands, and who can see it at all.
  const channel = await rest.get(Routes.channel(ART_CHANNEL));
  console.log(`\nArt channel #${channel.name} (${ART_CHANNEL}) overwrites:`);
  const everyoneRole = roles.find(role => role.id === GUILD_ID);
  console.log(`  @everyone server-wide: Use Application Commands ${BigInt(everyoneRole.permissions) & USE_APP_COMMANDS ? 'allowed' : 'NOT allowed'}`);
  const read = (bits, flag) => (BigInt(bits) & flag ? true : false);
  for (const overwrite of channel.permission_overwrites || []) {
    const who = overwrite.type === 0 ? `role ${roleName(overwrite.id)}` : `member ${overwrite.id}`;
    const notes = [];
    if (read(overwrite.deny, USE_APP_COMMANDS)) notes.push('DENY Use Application Commands');
    if (read(overwrite.allow, USE_APP_COMMANDS)) notes.push('allow Use Application Commands');
    if (read(overwrite.deny, VIEW_CHANNEL)) notes.push('deny View Channel');
    if (notes.length) console.log(`  ${who}: ${notes.join(', ')}`);
  }
  if (channel.parent_id) console.log(`  (it also follows its category ${channel.parent_id} unless synced off)`);
})().catch(error => {
  console.error('Check failed:', error.message);
  process.exit(1);
});
