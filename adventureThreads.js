// adventureThreads.js — Discord threads in the adventures channel become
// active adventures in the panel (see db/activeAdventures.js). Grimbrandt,
// Grimbold's nosey brother and keeper of the family chronicle, speaks for
// this part through a webhook: he greets new adventures, records how they
// ended, and tags finished threads [ZAMKNIĘTE] (cancelled ones [ANULOWANE]).

'use strict';

const fs = require('fs');
const path = require('path');
const db = require('./db');
const { formatCp } = require('./currency');

// ❗┆zlecenia — override with ADVENTURE_CHANNEL_ID.
const DEFAULT_CHANNEL_ID = '1413015368590426272';
const SINCE_KEY = 'adventure_threads_since';
const PERSONA = 'Grimbrandt';
const CLOSED_TAG = '[ZAMKNIĘTE]';
const CANCELLED_TAG = '[ANULOWANE]';
const STATUS_TAG = /^\s*\[(zamkni[eę]te|anulowane)\]\s*/i;
const THREAD_NAME_LIMIT = 100;

let client = null;
const webhooks = new Map();

function channelId() {
  return process.env.ADVENTURE_CHANNEL_ID || DEFAULT_CHANNEL_ID;
}

function panelLink(adventureId) {
  const base = String(process.env.PANEL_URL || '').replace(/\/+$/, '');
  return base ? `${base}/admin?tab=adventures&table=${adventureId}` : null;
}

// "[ZAMKNIĘTE] Wilki z Doliny" → "Wilki z Doliny" (the panel keeps clean titles).
function stripStatusTag(name) {
  return String(name || '').replace(STATUS_TAG, '').trim();
}

const pick = lines => lines[Math.floor(Math.random() * lines.length)];

// ─── Grimbrandt's lines ─────────────────────────────────────────────────────

function openingMessage(adventure, thread) {
  const title = `**${adventure.title}**`;
  const dm = thread.ownerId ? `<@${thread.ownerId}>` : 'whoever is leading this';
  const link = panelLink(adventure.id);
  const greeting = pick([
    `*A wiry dwarf with ink-stained fingers squeezes past the others, quill already scratching.* Grimbrandt — Grimbold's brother, keeper of the family chronicle. ${title}, is it? Where to? Who's paying, and how much? I want every detail!`,
    `*Grimbrandt slams a ledger twice the size of his brother's on the table.* A new job! ${title}! Tell me everything — the client, the danger, the rumours. Especially the rumours.`,
    `*Grimbrandt appears at your elbow as if he'd been there all along.* Did someone say ${title}? Grimbold sells you the rope; I write down what you hanged yourselves with. Who's going, then?`
  ]);
  const ask = link
    ? `${dm}, write your company into my book, so no hero goes unrecorded: ${link}`
    : `${dm}, mind you tell me who's going — no hero goes unrecorded in my book.`;
  return `${greeting}\n${ask}`;
}

// The party's gold from the adventure, as a line after the XP ("" if none).
function lootLine(adventure) {
  const rows = db.prepare(`
    SELECT c.name, r.gold_cp FROM adventure_rewards r JOIN characters c ON c.id = r.character_id WHERE r.adventure_id = ? ORDER BY r.id
  `).all(adventure.id);
  if (!rows.some(row => row.gold_cp > 0)) return '';
  const same = rows.every(row => row.gold_cp === rows[0].gold_cp);
  const coin = same ? `**${formatCp(rows[0].gold_cp)}** each` : rows.map(row => `${row.name} **${formatCp(row.gold_cp)}**`).join(', ');
  const dm = Number(adventure.dm_gold_cp) > 0 ? ", and the DM's own set aside" : '';
  return `\n💰 *He counts the coin onto the table:* ${coin}${dm}.`;
}

function finishedMessage(adventure, party) {
  return finishedXpMessage(adventure, party) + lootLine(adventure);
}

function finishedXpMessage(adventure, party) {
  const names = party.map(member => member.name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || 'nobody';
  if (Number(adventure.xp_awarded) === 0) {
    return pick([
      `*Grimbrandt writes a small, neat zero.* **${adventure.title}** is done. ${list}: no XP this time, but the stories go in the book all the same.`,
      `*Grimbrandt blows on the ink.* **${adventure.title}**, closed. Not every road pays in experience. Sit down, ${list}, have an ale. That one's on me.`
    ]);
  }
  return pick([
    `*Grimbrandt licks his quill and turns a fresh page.* So **${adventure.title}** is done! ${list} — ${adventure.xp_awarded} XP each, written in ink, can't be undone. Now: which of you will tell me what *really* happened in there? I've heard things.`,
    `*Grimbrandt blows on the wet ink.* **${adventure.title}**, closed. Into the chronicle go ${list}, ${adventure.xp_awarded} XP apiece. Don't think you're leaving before I hear about the scars.`,
    `*Grimbrandt peers over his spectacles at ${list}.* Back in one piece — mostly? **${adventure.title}** is recorded, ${adventure.xp_awarded} XP each. Sit. Talk. Who screamed first?`
  ]);
}

function cancelledMessage(adventure) {
  return pick([
    `*Grimbrandt sighs and draws a neat line through a page.* No **${adventure.title}** after all? A pity. I'll keep the ink dry for next time.`,
    `*Grimbrandt crosses out a page, muttering.* Cancelled! And I'd sharpened a new quill for **${adventure.title}**. Someone had better owe me a story.`
  ]);
}

function closedTooEarlyMessage(adventure) {
  const link = panelLink(adventure.id);
  return `*Grimbrandt taps the ledger.* Closed, you say? Not in my book it isn't. Finish **${adventure.title}** there, so the heroes get their due${link ? `: ${link}` : '.'}`;
}

// ─── Posting as Grimbrandt ──────────────────────────────────────────────────

// Grimbrandt's picture: assets/grimbrandt.png (or .jpg / .webp) in the project,
// uploaded to Discord once with the webhook; GRIMBRANDT_AVATAR_URL (a public
// image address) overrides it.
function avatarFile() {
  const dir = path.join(__dirname, 'assets');
  return ['grimbrandt.png', 'grimbrandt.jpg', 'grimbrandt.jpeg', 'grimbrandt.webp']
    .map(file => path.join(dir, file)).find(file => fs.existsSync(file)) || null;
}

// Grimbrandt speaks through a webhook on the adventures channel, so he has
// his own name and picture. Without the Manage Webhooks permission the bot
// posts the same words itself.
async function webhookFor(parent) {
  if (!parent || typeof parent.fetchWebhooks !== 'function') return null;
  if (webhooks.has(parent.id)) return webhooks.get(parent.id);
  const avatar = process.env.GRIMBRANDT_AVATAR_URL || avatarFile() || undefined;
  const existing = (await parent.fetchWebhooks()).find(hook => hook.name === PERSONA && (!client || !hook.owner || hook.owner.id === client.user.id));
  let hook = existing;
  if (!hook) {
    hook = await parent.createWebhook({ name: PERSONA, avatar, reason: 'Grimbrandt keeps the adventure chronicle' });
  } else if (!hook.avatar && avatar && typeof hook.edit === 'function') {
    // A picture added after the webhook was made.
    hook = await hook.edit({ avatar, reason: "Grimbrandt's portrait" }).catch(() => hook);
  }
  webhooks.set(parent.id, hook);
  return hook;
}

async function postAsGrimbrandt(thread, content) {
  try {
    const hook = await webhookFor(thread.parent);
    if (hook) {
      await hook.send({ content, threadId: thread.id, username: PERSONA, avatarURL: process.env.GRIMBRANDT_AVATAR_URL || undefined });
      return true;
    }
  } catch (error) {
    console.warn(`Grimbrandt could not use a webhook (${error.message}); posting as the bot.`);
  }
  if (typeof thread.send === 'function') {
    await thread.send({ content }).catch(error => console.warn(`Could not post in thread ${thread.id}: ${error.message}`));
    return true;
  }
  return false;
}

// ─── Speaking in Discord (adventure table, character sheet) ─────────────────

const SPEAKER_LIMIT = 80;
const MESSAGE_LIMIT = 2000;
// The other place the table can speak in (in-character talk outside the
// adventure thread) — override with SPEAK_CHANNEL_ID.
const DEFAULT_SPEAK_CHANNEL_ID = '1420801859865808970';

function speakChannelId() {
  return process.env.SPEAK_CHANNEL_ID || DEFAULT_SPEAK_CHANNEL_ID;
}

// Discord refuses webhook names containing these.
const webhookName = name => String(name).trim().slice(0, SPEAKER_LIMIT).replace(/discord/gi, 'Disc0rd').replace(/clyde/gi, 'Clyd3');
const panelBase = () => String(process.env.PANEL_URL || '').replace(/\/+$/, '');
const botAvatar = () => (client && client.user && typeof client.user.displayAvatarURL === 'function' ? client.user.displayAvatarURL() : undefined);

// A character's name and portrait for a webhook post.
function characterSpeaker(character) {
  const portrait = panelBase() && character.portrait_file ? `${panelBase()}/avatars/character/${encodeURIComponent(character.portrait_file)}` : null;
  return { name: webhookName(character.name), avatarURL: portrait || botAvatar() };
}

// Who speaks: Grimbrandt (nothing chosen), one of the Notable NPCs (the DM),
// or a character in the party (its player, or the DM). anyAdventure (the
// character sheet): the character need not be in the party. Portraits go
// through their public addresses (see index.js, /avatars/...).
function speakerFor({ adventure, user, npcId, characterId, anyAdventure = false }) {
  const manage = db.canManageAdventure(adventure, user);
  if (characterId) {
    const character = db.prepare('SELECT id, name, player_id, portrait_file FROM characters WHERE id = ?').get(Number(characterId));
    if (!character) throw new Error('Character not found.');
    const inParty = db.prepare('SELECT 1 FROM adventure_party WHERE adventure_id = ? AND character_id = ?').get(adventure.id, character.id);
    if (!inParty && !anyAdventure) throw new Error('That character is not in this adventure.');
    if (!manage && character.player_id !== Number(user && user.id)) throw new Error('Forbidden.');
    return characterSpeaker(character);
  }
  if (!manage) throw new Error('Forbidden.');
  if (!npcId) return { name: PERSONA, avatarURL: process.env.GRIMBRANDT_AVATAR_URL || undefined };
  const npc = db.prepare('SELECT id, name, portrait_file, private, owner_player_id FROM npcs WHERE id = ?').get(Number(npcId));
  if (!npc || !db.canSeeNpc(npc, user)) throw new Error('NPC not found.');
  return npcSpeaker(npc);
}

// An NPC's public portrait address (Discord fetches it), or null.
const npcPortraitUrl = npc => (panelBase() && npc.portrait_file ? `${panelBase()}/avatars/npc/${encodeURIComponent(npc.portrait_file)}` : null);
const npcSpeaker = npc => ({ name: webhookName(npc.name), avatarURL: npcPortraitUrl(npc) || botAvatar() });

// The speak channel's name for the table ("#tawerna"), or null if the bot
// can't see it.
async function speakChannelInfo() {
  if (!client) return { id: speakChannelId(), name: null };
  const channel = await client.channels.fetch(speakChannelId()).catch(() => null);
  return { id: speakChannelId(), name: channel && channel.name ? channel.name : null };
}

// From the adventure table: { adventureId, user, npcId, characterId, target,
// text, fileIds } (fileIds: files attached, postFiles.js). target 'thread' (the adventure's thread, the default) or 'channel'
// (the speak channel). The message goes out under the speaker's name and
// portrait (a webhook on the channel); without one, the bot posts it with the
// name on top.
async function sayInAdventureThread({ adventureId, user, npcId, characterId, target, text, fileIds, anyAdventure = false }) {
  const adventure = db.getAdventureById(Number(adventureId));
  if (!adventure) throw new Error('Adventure not found.');
  const toChannel = target === 'channel';
  const { name: speaker, avatarURL } = speakerFor({ adventure, user, npcId, characterId, anyAdventure });
  if (!db.canManageAdventure(adventure, user) && adventure.status !== 'active') throw new Error('This adventure is no longer running.');
  if (!toChannel && !adventure.discord_thread_id) throw new Error('This adventure has no Discord thread.');
  const content = checkMessage(text, fileIds);
  return postWithFiles(user, fileIds, { placeId: toChannel ? speakChannelId() : adventure.discord_thread_id, toChannel, speaker, avatarURL, content });
}

// A post may be only files.
function checkMessage(text, fileIds) {
  const content = String(text || '').trim();
  if (!content && ![].concat(fileIds || []).length) throw new Error('Write a message first.');
  if (content.length > MESSAGE_LIMIT) throw new Error(`Discord messages can be ${MESSAGE_LIMIT} characters at most.`);
  return content;
}

// Posts under the speaker's name and portrait (a webhook on the channel);
// without one, the bot posts it with the name on top. toChannel: the speak
// channel (a plain channel, or a thread), otherwise an adventure thread.
// files: [{ attachment, name }]. Returns { sent, as, webhook, message }.
async function postInDiscord({ placeId, toChannel, speaker, avatarURL, content, files = [] }) {
  if (!client) throw new Error('The bot is not connected to Discord right now.');
  const place = await client.channels.fetch(placeId).catch(() => null);
  if (!place) throw new Error(toChannel ? 'The channel could not be found (does the bot see it?).' : 'The Discord thread could not be found (deleted?).');
  const isThread = toChannel ? Boolean(typeof place.isThread === 'function' ? place.isThread() : place.parent && place.parentId) : true;
  if (isThread && place.archived && typeof place.setArchived === 'function') await place.setArchived(false).catch(() => {});

  const allowedMentions = { parse: ['users', 'roles'] };
  try {
    const hook = await webhookFor(isThread ? place.parent : place);
    if (hook) {
      const message = await hook.send({ ...(content ? { content } : {}), ...(files.length ? { files } : {}), ...(isThread ? { threadId: place.id } : {}), username: speaker, avatarURL, allowedMentions });
      return { sent: true, as: speaker, webhook: true, message };
    }
  } catch (error) {
    console.warn(`Could not speak through a webhook (${error.message}); posting as the bot.`);
  }
  if (typeof place.send !== 'function') throw new Error('Could not post there.');
  const message = await place.send({ content: `**${speaker}:** ${content}`.trim().slice(0, MESSAGE_LIMIT), ...(files.length ? { files } : {}), allowedMentions });
  return { sent: true, as: speaker, webhook: false, message };
}

// postInDiscord with the user's attached files (postFiles.js), deleted once
// posted. The answer leaves out the Discord message, except links (fileLinks).
async function postWithFiles(user, fileIds, post) {
  const postFiles = require('./postFiles');
  const taken = postFiles.takeFiles(user, fileIds);
  const { message, ...result } = await postInDiscord({ ...post, files: postFiles.forDiscord(taken.files) });
  taken.done();
  return taken.files.length ? { ...result, files: postFiles.fileLinks(message, taken.files) } : result;
}

// From the character sheet: its player (or an admin) speaks as a living
// character, with or without an adventure.
function speakingCharacter(characterId, user) {
  const character = db.prepare('SELECT id, name, player_id, status, portrait_file FROM characters WHERE id = ?').get(Number(characterId));
  if (!character) throw new Error('Character not found.');
  const isAdmin = Boolean(user && user.role === 'admin');
  if (!isAdmin && character.player_id !== Number(user && user.id)) throw new Error('Forbidden.');
  if (character.status !== 'alive') throw new Error('Only living characters can speak.');
  return character;
}

// Where the sheet can speak: the speak channel, and the threads of all
// running adventures, those the character is in first (inParty).
async function characterSpeakPlaces({ characterId, user }) {
  const character = speakingCharacter(characterId, user);
  const adventures = db.prepare(`
    SELECT a.id, a.title,
      EXISTS (SELECT 1 FROM adventure_party ap WHERE ap.adventure_id = a.id AND ap.character_id = ?) AS inParty
    FROM adventures a
    WHERE a.status = 'active' AND a.discord_thread_id IS NOT NULL
    ORDER BY inParty DESC, a.created_at DESC, a.id DESC
  `).all(character.id).map(row => ({ ...row, inParty: Boolean(row.inParty) }));
  return { channel: await speakChannelInfo(), adventures };
}

// { characterId, user, adventureId, text, fileIds }: without an adventure, to the speak channel.
async function sayAsCharacter({ characterId, user, adventureId, text, fileIds }) {
  const character = speakingCharacter(characterId, user);
  if (adventureId) return sayInAdventureThread({ adventureId, user, characterId: character.id, target: 'thread', text, fileIds, anyAdventure: true });
  const content = checkMessage(text, fileIds);
  const { name: speaker, avatarURL } = characterSpeaker(character);
  return postWithFiles(user, fileIds, { placeId: speakChannelId(), toChannel: true, speaker, avatarURL, content });
}

// ─── NPC voices (npcVoice.js) ───────────────────────────────────────────────

// Where a DM can speak as an NPC: the speak channel, and the threads of the
// running adventures they run.
async function npcSpeakPlaces(user) {
  const adventures = db.prepare(`
    SELECT * FROM adventures WHERE status = 'active' AND discord_thread_id IS NOT NULL ORDER BY created_at DESC, id DESC
  `).all().filter(adventure => db.canManageAdventure(adventure, user)).map(adventure => ({ id: adventure.id, title: adventure.title }));
  return { channel: await speakChannelInfo(), adventures };
}

// { npcId, user, adventureId, text, fileIds }: without an adventure, to the speak channel.
async function sayAsNpc({ npcId, user, adventureId, text, fileIds }) {
  if (adventureId) return sayInAdventureThread({ adventureId, user, npcId, target: 'thread', text, fileIds });
  if (!(user && user.role === 'admin')) throw new Error('Forbidden.');
  const npc = db.prepare('SELECT id, name, portrait_file, private, owner_player_id FROM npcs WHERE id = ?').get(Number(npcId));
  if (!npc || !db.canSeeNpc(npc, user)) throw new Error('NPC not found.');
  const content = checkMessage(text, fileIds);
  const { name: speaker, avatarURL } = npcSpeaker(npc);
  return postWithFiles(user, fileIds, { placeId: speakChannelId(), toChannel: true, speaker, avatarURL, content });
}

const botIdentity = () => ({
  name: client && client.user ? (client.user.globalName || client.user.username) : 'Grimbold',
  avatarURL: botAvatar() || null
});

// ─── Linking an adventure made in the panel ─────────────────────────────────

// Open threads in the adventures channel that no adventure has yet, newest first.
async function unlinkedAdventureThreads({ adventureId, user }) {
  const adventure = db.getAdventureById(Number(adventureId));
  if (!adventure) throw new Error('Adventure not found.');
  if (!db.canManageAdventure(adventure, user)) throw new Error('Forbidden.');
  if (!client) throw new Error('The bot is not connected to Discord right now.');
  const channel = await client.channels.fetch(channelId()).catch(() => null);
  if (!channel || !channel.threads) throw new Error('The adventures channel could not be found.');
  const { threads } = await channel.threads.fetchActive();
  const linked = new Set(db.prepare('SELECT discord_thread_id FROM adventures WHERE discord_thread_id IS NOT NULL').all().map(row => row.discord_thread_id));
  return [...threads.values()]
    .filter(thread => !linked.has(thread.id))
    .sort((a, b) => (b.createdTimestamp || 0) - (a.createdTimestamp || 0))
    .map(thread => ({ id: thread.id, name: thread.name, createdAt: thread.createdTimestamp ? new Date(thread.createdTimestamp).toISOString() : null }));
}

// Ties the adventure to the thread; the bot joins it so renames come through.
async function linkAdventureThread({ adventureId, user, threadId }) {
  if (!client) throw new Error('The bot is not connected to Discord right now.');
  const thread = await client.channels.fetch(String(threadId || '')).catch(() => null);
  if (!thread || thread.parentId !== channelId()) throw new Error('That is not a thread in the adventures channel.');
  const result = db.linkAdventureToThread({ adventureId, user, threadId: thread.id, guildId: thread.guildId });
  if (thread.joinable && !thread.joined && typeof thread.join === 'function') {
    await thread.join().catch(error => console.warn(`Could not join thread ${thread.id}: ${error.message}`));
  }
  return result;
}

// ─── Threads → adventures ───────────────────────────────────────────────────

// Threads from before this feature was switched on are left alone, so old
// adventures (already recorded by hand) are not opened again.
function trackingSince() {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(SINCE_KEY);
  if (row) return Number(row.value);
  const now = Date.now();
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run(SINCE_KEY, String(now));
  return now;
}

// thread: a discord.js ThreadChannel (or anything with the same fields).
async function logAdventureThread(thread, { announce = true } = {}) {
  if (!thread || thread.parentId !== channelId()) return null;
  if (thread.createdTimestamp && thread.createdTimestamp < trackingSince()) return null;
  if (STATUS_TAG.test(thread.name || '')) return null;
  const { adventure, created } = db.createAdventureFromThread({
    threadId: thread.id,
    guildId: thread.guildId,
    title: stripStatusTag(thread.name),
    ownerDiscordId: thread.ownerId
  });
  if (!created) return adventure;
  await welcomeThread(thread, adventure, announce);
  return adventure;
}

async function welcomeThread(thread, adventure, announce) {
  console.log(`📜 Adventure #${adventure.id} "${adventure.title}" opened from a Discord thread.`);
  // Join the thread, so the bot follows it (renames, archiving) like a member.
  if (thread.joinable && !thread.joined && typeof thread.join === 'function') {
    await thread.join().catch(error => console.warn(`Could not join thread ${thread.id}: ${error.message}`));
  }
  if (announce) await postAsGrimbrandt(thread, openingMessage(adventure, thread));
}

// The thread's ID from what a DM pastes: the ID itself, or a link to the
// thread or to a message in it (…/channels/server/thread[/message]).
function threadIdFrom(text) {
  const value = String(text || '').trim();
  const link = value.match(/^https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/\d+\/(\d+)(?:\/(?:threads\/)?(\d+))?/i);
  if (link) return /\/threads\//.test(value) ? link[2] : link[1];
  return /^\d{15,22}$/.test(value) ? value : null;
}

// A thread the bot didn't pick up by itself (older than the feature, archived,
// tagged as closed), added by a DM. Same result as an automatic one.
async function addAdventureThread({ thread: pasted, dmPlayerId, announce = false }) {
  const threadId = threadIdFrom(pasted);
  if (!threadId) throw new Error('Paste the thread\'s link or its ID (right-click the thread in Discord → Copy Link).');
  if (!client) throw new Error('The bot is not connected to Discord right now.');
  const taken = db.prepare('SELECT title, status FROM adventures WHERE discord_thread_id = ?').get(threadId);
  if (taken) throw new Error(`That thread is already in the panel: "${taken.title}" (${taken.status}).`);
  const thread = await client.channels.fetch(threadId).catch(() => null);
  if (!thread) throw new Error('Grimbold cannot find that thread. Check the link, and that he can see the thread.');
  if (thread.parentId !== channelId()) throw new Error('That is not a thread in the adventures channel.');
  const { adventure, created } = db.createAdventureFromThread({
    threadId: thread.id,
    guildId: thread.guildId,
    title: stripStatusTag(thread.name),
    ownerDiscordId: thread.ownerId,
    dmPlayerId
  });
  if (created) await welcomeThread(thread, adventure, announce);
  return adventure;
}

// Renaming the thread renames a running adventure; adding [ZAMKNIĘTE] by hand
// gets a reminder to finish it in the panel instead.
async function renameAdventureThread(oldThread, newThread) {
  if (!newThread || newThread.parentId !== channelId()) return false;
  if (oldThread && oldThread.name === newThread.name) return false;
  const renamed = db.renameAdventureForThread(newThread.id, stripStatusTag(newThread.name));
  const wasTagged = oldThread && STATUS_TAG.test(oldThread.name || '');
  if (renamed && STATUS_TAG.test(newThread.name || '') && !wasTagged) {
    const adventure = db.prepare('SELECT * FROM adventures WHERE discord_thread_id = ?').get(newThread.id);
    if (adventure) await postAsGrimbrandt(newThread, closedTooEarlyMessage(adventure));
  }
  return renamed;
}

// A finished skill challenge, in Grimbrandt's words. challenge: the row.
function skillChallengeMessage(challenge, attempts) {
  const outcome = {
    clean: 'Not a scratch on them.',
    minor: 'It cost them a little.',
    serious: 'It cost them dearly.',
    grave: 'They got there. The price was grave.',
    failed: 'It did not go their way.',
    stopped: 'They left it unfinished.'
  }[challenge.outcome] || '';
  const live = attempts.filter(attempt => !attempt.voided);
  const who = [...new Set(live.map(attempt => attempt.character_name).filter(Boolean))];
  const list = who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}` : who[0] || 'The party';
  const note = challenge.outcome_note ? `\n> ${challenge.outcome_note.replace(/\n+/g, '\n> ')}` : '';
  return `*Grimbrandt notes it down.* **${challenge.name}**: ${list}. ${outcome}${note}`.slice(0, MESSAGE_LIMIT);
}

// Posts a finished skill challenge in the adventure's thread. Returns whether it went out.
async function announceSkillChallenge(adventureId, challengeId) {
  const adventure = db.getAdventureById(Number(adventureId));
  if (!client || !adventure || !adventure.discord_thread_id) return false;
  const challenge = db.prepare('SELECT * FROM skill_challenges WHERE id = ? AND adventure_id = ?').get(Number(challengeId), adventure.id);
  if (!challenge || challenge.status !== 'done') return false;
  const thread = await client.channels.fetch(adventure.discord_thread_id).catch(() => null);
  if (!thread) return false;
  const attempts = db.prepare('SELECT * FROM skill_challenge_attempts WHERE challenge_id = ? ORDER BY id').all(challenge.id);
  return postAsGrimbrandt(thread, skillChallengeMessage(challenge, attempts));
}

// Called by the panel when an adventure is finished or cancelled: tags the
// thread and lets Grimbrandt have his say. Errors only get logged.
async function announceAdventureEnd(adventureId) {
  if (!client) return false;
  const adventure = db.getAdventureById(adventureId);
  if (!adventure || !adventure.discord_thread_id || adventure.status === 'active') return false;
  const thread = await client.channels.fetch(adventure.discord_thread_id).catch(() => null);
  if (!thread || typeof thread.setName !== 'function') return false;
  const finished = adventure.status === 'completed';
  if (thread.archived && typeof thread.setArchived === 'function') await thread.setArchived(false).catch(() => {});

  const tag = finished ? CLOSED_TAG : CANCELLED_TAG;
  const name = `${tag} ${stripStatusTag(thread.name)}`.slice(0, THREAD_NAME_LIMIT);
  await thread.setName(name, finished ? 'Adventure finished in the panel' : 'Adventure cancelled in the panel')
    .catch(error => console.warn(`Could not rename thread ${thread.id}: ${error.message}`));
  // Forum channels: also apply a matching "Zamknięte" / "Anulowane" tag if there is one.
  const forumTags = thread.parent && Array.isArray(thread.parent.availableTags) ? thread.parent.availableTags : [];
  const forumTag = forumTags.find(entry => (finished ? /zamkni/i : /anulow/i).test(entry.name));
  if (forumTag && typeof thread.setAppliedTags === 'function' && !(thread.appliedTags || []).includes(forumTag.id)) {
    await thread.setAppliedTags([...(thread.appliedTags || []), forumTag.id].slice(0, 5)).catch(() => {});
  }

  const party = finished
    ? db.prepare(`SELECT c.name FROM adventure_rewards r JOIN characters c ON c.id = r.character_id WHERE r.adventure_id = ? ORDER BY r.id`).all(adventure.id)
    : [];
  await postAsGrimbrandt(thread, finished ? finishedMessage(adventure, party) : cancelledMessage(adventure));
  return true;
}

// Threads opened while the bot was offline.
async function catchUpAdventureThreads() {
  trackingSince();
  const channel = await client.channels.fetch(channelId()).catch(() => null);
  if (!channel || !channel.threads) {
    console.warn(`Adventure channel ${channelId()} not found or has no threads; adventures will not be opened from Discord.`);
    return 0;
  }
  const { threads } = await channel.threads.fetchActive();
  let opened = 0;
  for (const thread of threads.values()) {
    const before = db.prepare('SELECT id FROM adventures WHERE discord_thread_id = ?').get(thread.id);
    const adventure = await logAdventureThread(thread);
    if (adventure && !before) opened += 1;
  }
  return opened;
}

function registerAdventureThreads(discordClient) {
  client = discordClient;
  client.on('threadCreate', (thread, newlyCreated) => {
    if (!newlyCreated) return;
    logAdventureThread(thread).catch(error => console.error('[ERROR] Opening an adventure from a thread:', error));
  });
  client.on('threadUpdate', (oldThread, newThread) => {
    renameAdventureThread(oldThread, newThread).catch(error => console.error('[ERROR] Renaming an adventure from a thread:', error));
  });
  client.once('clientReady', () => {
    catchUpAdventureThreads()
      .then(opened => { if (opened) console.log(`📜 Opened ${opened} adventure(s) from threads started while offline.`); })
      .catch(error => console.error('[ERROR] Catching up adventure threads:', error));
  });
}

// For tests: a stand-in for the Discord client.
function setClientForTests(fake) {
  client = fake;
  webhooks.clear();
}

module.exports = {
  announceSkillChallenge,
  skillChallengeMessage,
  registerAdventureThreads,
  logAdventureThread,
  renameAdventureThread,
  announceAdventureEnd,
  catchUpAdventureThreads,
  sayInAdventureThread,
  speakChannelInfo,
  characterSpeakPlaces,
  sayAsCharacter,
  npcSpeakPlaces,
  sayAsNpc,
  npcPortraitUrl,
  botIdentity,
  unlinkedAdventureThreads,
  linkAdventureThread,
  addAdventureThread,
  stripStatusTag,
  channelId,
  setClientForTests
};
