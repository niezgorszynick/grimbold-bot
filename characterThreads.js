// characterThreads.js — Grimbold's notes in each character's thread in the
// character channel (🧝┆soh-postaci): purchases, purse changes, gifts and reservations.
//
// A character's thread is the one stored on the character (an admin can set
// it on the Players tab). Otherwise Grimbold looks for a thread whose name has
// the character's name, then for the player's only thread there, and stores
// what he finds. Without a thread (or without the bot) nothing is posted.

'use strict';

const db = require('./db');
const { formatCp } = require('./currency');

// Discord's Embed Links permission (1 << 14).
const EMBED_LINKS = 16384n;

// 🧝┆soh-postaci — override with CHARACTER_THREADS_CHANNEL_ID.
const DEFAULT_CHANNEL_ID = '1505600851039752414';

let client = null;

function channelId() {
  return process.env.CHARACTER_THREADS_CHANNEL_ID || DEFAULT_CHANNEL_ID;
}

// "Qual'danis Éversong" → "qualdanis eversong"
function normalize(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
}

// threads: [{ id, name, ownerId }]. Returns the best thread for the character, or null.
function chooseThread(threads, { name, playerDiscordId }) {
  const full = normalize(name);
  if (!full) return null;
  const first = full.split(' ')[0];
  const byName = threads.filter(thread => normalize(thread.name).includes(full));
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return byName.find(thread => thread.ownerId === playerDiscordId) || null;
  const owned = threads.filter(thread => playerDiscordId && thread.ownerId === playerDiscordId);
  if (owned.length === 1) return owned[0];
  // Several threads of the same player: the one with the character's first name.
  const byFirstName = owned.filter(thread => first.length >= 3 && normalize(thread.name).split(' ').includes(first));
  return byFirstName.length === 1 ? byFirstName[0] : null;
}

async function channelThreads() {
  const channel = await client.channels.fetch(channelId()).catch(() => null);
  if (!channel || !channel.threads) return [];
  const active = await channel.threads.fetchActive().catch(() => null);
  const archived = await channel.threads.fetchArchived({ limit: 100 }).catch(() => null);
  const all = new Map();
  for (const list of [active, archived]) {
    if (list && list.threads) list.threads.forEach(thread => all.set(thread.id, thread));
  }
  return [...all.values()];
}

// The Discord thread of a character, found and remembered if needed.
async function threadForCharacter(characterId) {
  const character = db.prepare(`
    SELECT c.id, c.name, c.discord_thread_id, p.discord_id
    FROM characters c JOIN players p ON p.id = c.player_id WHERE c.id = ?
  `).get(Number(characterId));
  if (!character) return null;
  if (character.discord_thread_id) {
    const stored = await client.channels.fetch(character.discord_thread_id).catch(() => null);
    if (stored && typeof stored.send === 'function') return stored;
  }
  const threads = await channelThreads();
  const thread = chooseThread(threads.map(entry => ({ id: entry.id, name: entry.name, ownerId: entry.ownerId, entry })), {
    name: character.name, playerDiscordId: character.discord_id
  });
  if (!thread) {
    console.warn(`No thread found for ${character.name} in channel ${channelId()}; set it on the Players tab.`);
    return null;
  }
  db.prepare('UPDATE characters SET discord_thread_id = ? WHERE id = ?').run(thread.id, character.id);
  return thread.entry;
}

// Embeds need the Embed Links permission; without it Discord drops them and
// refuses the (then empty) message, so Grimbold writes plain text instead.
function canEmbed(thread) {
  if (!client || !client.user || typeof thread.permissionsFor !== 'function') return true;
  const permissions = thread.permissionsFor(client.user);
  return !permissions || permissions.has(EMBED_LINKS);
}

// Returns { ok, reason, thread } — reason says why nothing was posted.
async function postToCharacterThread(characterId, message) {
  if (!client || (typeof client.isReady === 'function' && !client.isReady())) {
    console.warn(`Discord bot is not connected; no note posted for character ${characterId}.`);
    return { ok: false, reason: 'The Discord bot is not connected.' };
  }
  try {
    const thread = await threadForCharacter(characterId);
    if (!thread) return { ok: false, reason: 'No Discord thread found for this character: set it on the Players tab.' };
    const { text, ...payload } = message;
    const body = canEmbed(thread) || !text ? payload : { content: text };
    const sent = await thread.send({ ...body, allowedMentions: { parse: [] } });
    return { ok: true, thread: thread.name, threadId: thread.id, messageId: (sent && sent.id) || null };
  } catch (error) {
    console.warn(`Could not post to the thread of character ${characterId}: ${error.message}`);
    return { ok: false, reason: `Discord refused the message: ${error.message}` };
  }
}

const isConnected = () => Boolean(client && (typeof client.isReady !== 'function' || client.isReady()));

// Rewrites one of Grimbold's notes (level-ups). { ok, reason }: a note someone
// deleted is not posted again.
async function editInCharacterThread(threadId, messageId, message) {
  try {
    const thread = await client.channels.fetch(threadId);
    const { text, ...payload } = message;
    await thread.messages.edit(messageId, { ...(canEmbed(thread) || !text ? payload : { content: text }), allowedMentions: { parse: [] } });
    return { ok: true };
  } catch (error) {
    console.warn(`Could not edit a note in thread ${threadId}: ${error.message}`);
    return { ok: false, reason: `Discord refused the edit: ${error.message}` };
  }
}

// threads: [{ id, name, ownerId, createdAt, archived }]. Those no other
// character holds, for the DM to choose from: the likeliest first (the one
// Grimbold would pick, then the player's own), then the newest.
function untetheredThreads(threads, { takenIds = [], name, playerDiscordId, ownerTags = {} } = {}) {
  const taken = new Set(takenIds.map(String));
  const free = threads.filter(thread => !taken.has(String(thread.id)));
  const suggested = chooseThread(free, { name, playerDiscordId });
  const rank = thread => (suggested && thread.id === suggested.id ? 0 : playerDiscordId && thread.ownerId === playerDiscordId ? 1 : 2);
  return free
    .map(thread => ({
      id: String(thread.id),
      name: thread.name,
      owner: ownerTags[thread.ownerId] || null,
      createdAt: thread.createdAt || null,
      archived: Boolean(thread.archived),
      suggested: rank(thread) === 0,
      rank: rank(thread)
    }))
    .sort((a, b) => a.rank - b.rank || String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .map(({ rank: _rank, ...thread }) => thread);
}

// The character channel's threads not tied to another character (the
// character's own thread stays in the list, marked current).
async function untetheredThreadsForCharacter(characterId) {
  if (!client || (typeof client.isReady === 'function' && !client.isReady())) throw new Error('The Discord bot is not connected right now.');
  const character = db.prepare(`
    SELECT c.id, c.name, c.discord_thread_id, p.discord_id
    FROM characters c JOIN players p ON p.id = c.player_id WHERE c.id = ?
  `).get(Number(characterId));
  if (!character) throw new Error('Character not found.');
  const threads = (await channelThreads()).map(thread => ({
    id: thread.id,
    name: thread.name,
    ownerId: thread.ownerId,
    archived: Boolean(thread.archived),
    createdAt: thread.createdTimestamp ? new Date(thread.createdTimestamp).toISOString() : null
  }));
  const takenIds = db.prepare('SELECT discord_thread_id FROM characters WHERE discord_thread_id IS NOT NULL AND id != ?')
    .all(character.id).map(row => row.discord_thread_id);
  const ownerTags = Object.fromEntries(db.prepare('SELECT discord_id, discord_tag FROM players WHERE discord_id IS NOT NULL')
    .all().map(row => [row.discord_id, row.discord_tag]));
  return untetheredThreads(threads, { takenIds, name: character.name, playerDiscordId: character.discord_id, ownerTags })
    .map(thread => ({ ...thread, current: thread.id === character.discord_thread_id }));
}

// ─── Grimbold's notes ───────────────────────────────────────────────────────

function purchaseMessage(result, buyerTag) {
  const quantity = result.quantity > 1 ? ` ×${result.quantity}` : '';
  const giftFor = result.gift ? ` as a gift for **${result.gift.to.name}**` : '';
  const each = result.quantity > 1 ? ` (${formatCp(result.finalUnitPriceCp)} each)` : '';
  const deposit = result.depositUsedCp ? `, ${formatCp(result.depositUsedCp)} of it the deposit paid before` : '';
  const roll = result.discountPercent < 0
    ? ` — ${Math.abs(result.discountPercent)}% off for the weekly roll`
    : result.discountPercent > 0 ? ` — ${result.discountPercent}% surcharge for the weekly roll` : '';
  return {
    text: `🪙 *Grimbold notes a purchase for ${result.character.name}:* **${result.item.name}**${quantity}${giftFor} for **${formatCp(result.totalCostCp)}**${each}${roll}${deposit}. Purse left: **${formatCp(result.character.gold_cp)}**.`,
    embeds: [{
      title: '🪙 Grimbold notes a purchase',
      color: 0xd4af37,
      description: `*Grimbold licks his thumb and turns the ledger to ${result.character.name}'s page.*`,
      fields: [
        { name: 'Item', value: `**${result.item.name}**${quantity}${result.gift ? ` 🎁 for ${result.gift.to.name}` : ''}`, inline: true },
        { name: 'Cost', value: `**${formatCp(result.totalCostCp)}**${each}${roll}${deposit}`, inline: true },
        { name: 'Purse left', value: `**${formatCp(result.character.gold_cp)}**`, inline: true }
      ],
      footer: { text: buyerTag ? `Bought by ${buyerTag}` : "Grimbold's Emporium" },
      timestamp: new Date().toISOString()
    }]
  };
}

function goldChangeMessage(change) {
  const difference = change.new_cp - change.old_cp;
  const who = change.changed_by_admin
    ? `the DM${change.changed_by_tag ? ` (${change.changed_by_tag})` : ''}`
    : change.changed_by_tag || 'the player';
  const sign = difference > 0 ? '+' : '−';
  return {
    text: `${difference > 0 ? '💰' : '💸'} *Grimbold amends ${change.character_name}'s page:* ${formatCp(change.old_cp)} → **${formatCp(change.new_cp)}** (${sign}${formatCp(Math.abs(difference))}). Reason: ${change.reason || 'none given'}. Changed by ${who}.`,
    embeds: [{
      title: difference > 0 ? '💰 Purse grows' : '💸 Purse shrinks',
      color: difference > 0 ? 0x23a55a : 0xf0b232,
      description: `*Grimbold peers over his spectacles and amends ${change.character_name}'s page.*`,
      fields: [
        { name: 'Before', value: formatCp(change.old_cp), inline: true },
        { name: 'Now', value: `**${formatCp(change.new_cp)}**`, inline: true },
        { name: 'Change', value: `${difference > 0 ? '+' : '−'}${formatCp(Math.abs(difference))}`, inline: true },
        { name: 'Reason', value: change.reason || '*none given*', inline: false }
      ],
      footer: { text: `Changed by ${who}` },
      timestamp: new Date().toISOString()
    }]
  };
}

// A gift, as Grimbold writes it in the giver's thread and in the recipient's.
function giftMessages(gift) {
  const what = `**${gift.item}**${gift.quantity > 1 ? ` ×${gift.quantity}` : ''}`;
  const bought = gift.kind === 'shop' ? ` (bought at the counter for ${formatCp(gift.costCp)})` : '';
  const note = gift.note ? ` With a note: “${gift.note}”` : '';
  const embed = (title, description) => ({
    title,
    color: 0xe91e63,
    description,
    fields: [
      { name: 'Gift', value: `${what}${bought}`, inline: false },
      { name: 'From', value: gift.from.name, inline: true },
      { name: 'To', value: gift.to.name, inline: true },
      ...(gift.note ? [{ name: 'Note', value: gift.note.slice(0, 1000), inline: false }] : [])
    ],
    footer: { text: gift.givenBy ? `Given by ${gift.givenBy}` : "Grimbold's Emporium" },
    timestamp: new Date().toISOString()
  });
  if (gift.kind === 'loot') {
    const loot = embed('🎒 Loot from an adventure', `*Grimbold notes the spoils of **${gift.from.name}** on ${gift.to.name}'s page.*`);
    loot.fields[0].name = 'Loot';
    loot.fields[1].name = 'Adventure';
    return { recipient: { text: `🎒 *Grimbold notes ${gift.to.name}'s share of the spoils from **${gift.from.name}**:* ${what}.`, embeds: [loot] } };
  }
  return {
    giver: {
      text: `🎁 *Grimbold notes a gift from ${gift.from.name}:* ${what} for **${gift.to.name}**${bought}.${note}`,
      embeds: [embed('🎁 A gift given', `*Grimbold wraps the parcel in brown paper and makes a careful note on ${gift.from.name}'s page.*`)]
    },
    recipient: {
      text: `🎁 *Grimbold hands ${gift.to.name} a parcel from ${gift.from.name}:* ${what}${bought}.${note}`,
      embeds: [embed('🎁 A gift arrives', `*Grimbold slides a wrapped parcel across the counter to ${gift.to.name}. "From ${gift.from.name}," he says.*`)]
    }
  };
}

// Grimbold's note in both threads (a shop gift's buyer already has the receipt).
function announceGift(gift) {
  if (!gift) return Promise.resolve({ ok: false, reason: 'No gift.' });
  const messages = giftMessages(gift);
  const posts = [postToCharacterThread(gift.to.id, messages.recipient)];
  if (gift.kind !== 'shop' && gift.from.id) posts.unshift(postToCharacterThread(gift.from.id, messages.giver));
  return Promise.all(posts)
    .then(results => {
      const failed = results.find(result => !result.ok);
      return failed || { ok: true };
    })
    .catch(error => ({ ok: false, reason: error.message }));
}

// A reservation at the counter: made, refunded (someone else bought the last
// one, or the item left the shelf), run out, or given up.
function reservationMessage(kind, reservation) {
  const deposit = formatCp(reservation.depositCp);
  const lines = {
    reserved: [`🔖 *Grimbold ties a tag on **${reservation.item}** for ${reservation.character}.*`,
      `Deposit: **${deposit}**, taken off the price when it's bought. Held through the next ${reservation.restocksLeft} restock${reservation.restocksLeft === 1 ? '' : 's'}.`],
    refunded: [`🔖 *Grimbold slides ${reservation.character}'s deposit back across the counter.*`,
      `**${reservation.item}** is gone from the shelf; the **${deposit}** deposit is returned.`],
    expired: [`🔖 *Grimbold snips the tag off **${reservation.item}**.*`,
      `${reservation.character}'s reservation ran out; the **${deposit}** deposit stays in his till.`],
    cancelled: [`🔖 *Grimbold shrugs and snips the tag off **${reservation.item}**.*`,
      `${reservation.character} gave up the reservation; the **${deposit}** deposit stays in his till.`]
  }[kind];
  return {
    text: lines.join(' '),
    embeds: [{ title: '🔖 A reservation at Grimbold\'s', color: kind === 'refunded' ? 0x23a55a : 0xd4af37, description: lines.join('\n'), timestamp: new Date().toISOString() }]
  };
}

function announceReservation(kind, reservation) {
  if (!reservation) return Promise.resolve({ ok: false, reason: 'No reservation.' });
  return postToCharacterThread(reservation.characterId, reservationMessage(kind, reservation))
    .catch(error => ({ ok: false, reason: error.message }));
}

// Never throws, and a slow Discord never holds up a purchase: callers may
// wait for the result (to show it) or ignore it.
function announcePurchase(result, { buyerTag } = {}) {
  return postToCharacterThread(result.character.id, purchaseMessage(result, buyerTag))
    .catch(error => ({ ok: false, reason: error.message }));
}

// Gear sold back to Grimbold (sold: from the inventory's sell action).
function saleMessage(sold, sellerTag) {
  const each = sold.quantity > 1 ? ` (${formatCp(sold.unitCp)} each)` : '';
  const rate = sold.fullValue
    ? ' — full value for treasure'
    : sold.dmPrice ? (sold.share ? ` — ${Math.round(sold.share * 100)}% of its value` : ' — the price the DM set')
    : ` — ${Math.round(sold.share * 1000) / 10}% of the price${sold.roll !== null && sold.roll !== undefined ? ` (weekly roll ${sold.roll})` : ''}`;
  return {
    text: `🪙 *Grimbold buys from ${sold.characterName}:* **${sold.item}** for **${formatCp(sold.totalCp)}**${each}${rate}. Purse now: **${formatCp(sold.purseCp)}**.`,
    embeds: [{
      title: '🪙 Grimbold buys some gear',
      color: 0xd4af37,
      description: `*Grimbold turns the ${sold.quantity > 1 ? 'pieces' : 'piece'} over in his hands, grunts, and counts out the coins for ${sold.characterName}.*`,
      fields: [
        { name: 'Sold', value: `**${sold.item}**`, inline: true },
        { name: 'Paid', value: `**${formatCp(sold.totalCp)}**${each}${rate}`, inline: true },
        { name: 'Purse now', value: `**${formatCp(sold.purseCp)}**`, inline: true }
      ],
      footer: { text: sellerTag ? `Sold by ${sellerTag}` : "Grimbold's Emporium" },
      timestamp: new Date().toISOString()
    }]
  };
}

function announceSale(sold, { sellerTag } = {}) {
  if (!sold) return Promise.resolve({ ok: false, reason: 'Nothing sold.' });
  return postToCharacterThread(sold.characterId, saleMessage(sold, sellerTag))
    .catch(error => ({ ok: false, reason: error.message }));
}

function announceGoldChange(change) {
  if (!change) return Promise.resolve({ ok: false, reason: 'Nothing changed.' });
  return postToCharacterThread(change.character_id, goldChangeMessage(change))
    .catch(error => ({ ok: false, reason: error.message }));
}

// Waits at most `ms` for an announcement; after that the panel moves on and
// the note still goes out in the background.
function withinTime(promise, ms = 4000) {
  return Promise.race([promise, new Promise(resolve => setTimeout(() => resolve({ ok: null, reason: 'Discord is slow; the note will follow.' }), ms))]);
}

function setCharacterThreadsClient(discordClient) {
  client = discordClient;
}

module.exports = {
  setCharacterThreadsClient,
  characterChannelId: channelId,
  chooseThread,
  untetheredThreads,
  untetheredThreadsForCharacter,
  postToCharacterThread,
  editInCharacterThread,
  isConnected,
  announcePurchase,
  announceGoldChange,
  announceSale,
  saleMessage,
  announceGift,
  giftMessages,
  announceReservation,
  reservationMessage,
  withinTime,
  purchaseMessage,
  goldChangeMessage
};
