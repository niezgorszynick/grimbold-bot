const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');

process.env.ADVENTURE_CHANNEL_ID = 'chan-zlecenia';
process.env.PANEL_URL = 'https://panel.example/';
const threads = require('../adventureThreads');

const discordIdOf = playerId => db.prepare('SELECT discord_id FROM players WHERE id = ?').get(playerId).discord_id;
const userOf = (playerId, role = 'player') => ({ id: playerId, role });
function addCharacter(playerId, name, { status = 'alive', xp = 0 } = {}) {
  return Number(db.prepare(`
    INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, ?, 'Human', 'Fighter', 'Champion', 3, ?, ?, 0, '{}')
  `).run(playerId, name, xp, status).lastInsertRowid);
}
let threadCount = 0;
function fakeThread({ parentId = 'chan-zlecenia', name = 'Zlecenie: Wilki z Doliny', ownerId, createdTimestamp = Date.now() + 1000 } = {}) {
  threadCount += 1;
  const sent = [];
  const thread = { id: `thread-${threadCount}`, guildId: 'guild-1', parentId, name, ownerId, createdTimestamp, sent, send: async message => { sent.push(message); } };
  Object.assign(thread, { joinable: true, joined: false, join: async () => { thread.joined = true; } });
  return thread;
}

test('a new thread in the adventures channel opens an active adventure run by its starter', async () => {
  const dm = createPlayer();
  assert.equal(await threads.logAdventureThread(fakeThread({ parentId: 'other-channel', ownerId: discordIdOf(dm) })), null);

  const thread = fakeThread({ ownerId: discordIdOf(dm) });
  const adventure = await threads.logAdventureThread(thread);
  assert.equal(adventure.status, 'active');
  assert.equal(adventure.title, 'Zlecenie: Wilki z Doliny');
  assert.equal(adventure.dm_player_id, dm);
  assert.equal(adventure.discord_thread_id, thread.id);
  assert.equal(thread.joined, true, 'the bot joins the thread');
  assert.equal(thread.sent.length, 1);
  assert.match(thread.sent[0].content, /Grimbrandt/);
  assert.ok(thread.sent[0].content.includes(`<@${discordIdOf(dm)}>`), 'the DM is asked to list the company');
  assert.match(thread.sent[0].content, new RegExp(`https://panel\\.example/admin\\?tab=adventures&table=${adventure.id}`));

  // The same thread again (e.g. after a restart) does not open a second adventure.
  assert.equal((await threads.logAdventureThread(thread)).id, adventure.id);
  assert.equal(thread.sent.length, 1);

  // Renaming the thread renames the adventure.
  assert.equal(await threads.renameAdventureThread({ name: thread.name }, { ...thread, name: 'Wilki z Doliny (cz. 1)' }), true);
  assert.equal(db.getAdventureById(adventure.id).title, 'Wilki z Doliny (cz. 1)');

  // Threads from before the feature was switched on are left alone.
  assert.equal(await threads.logAdventureThread(fakeThread({ ownerId: discordIdOf(dm), createdTimestamp: 1000 })), null);

  // A thread started by someone without a panel account: no DM yet.
  const stranger = await threads.logAdventureThread(fakeThread({ ownerId: 'unknown-discord-user' }));
  assert.equal(stranger.dm_player_id, null);
  assert.ok(db.getActiveAdventures().some(row => row.id === adventure.id && row.thread_url === `https://discord.com/channels/guild-1/${thread.id}`));
  assert.ok(!db.getAllAdventures().some(row => row.id === adventure.id), 'running adventures are not in the history');
});

test('the DM builds the party; party players can look; others cannot', async () => {
  const dm = createPlayer();
  const alice = createPlayer();
  const outsider = createPlayer();
  const adventure = await threads.logAdventureThread(fakeThread({ ownerId: discordIdOf(dm) }));
  const hero = addCharacter(alice, 'Hero');
  const ghost = addCharacter(alice, 'Ghost', { status: 'dead' });

  const asDm = { adventureId: adventure.id, user: userOf(dm) };
  let table = db.getAdventureTable(asDm);
  assert.equal(table.canManage, true);
  assert.ok(table.candidates.some(row => row.id === hero));
  assert.ok(!table.candidates.some(row => row.id === ghost), 'only the living can join');

  table = db.setPartyMember({ ...asDm, characterId: hero, inParty: true });
  assert.deepEqual(table.party.map(member => member.name), ['Hero']);
  assert.ok(table.party[0].hp && table.party[0].saves && Array.isArray(table.party[0].spellSlots), 'detailed party cards');
  assert.throws(() => db.setPartyMember({ ...asDm, characterId: ghost, inParty: true }), /not among the living/);

  const asAlice = db.getAdventureTable({ adventureId: adventure.id, user: userOf(alice) });
  assert.equal(asAlice.canManage, false);
  assert.deepEqual(asAlice.candidates, []);
  assert.throws(() => db.setPartyMember({ adventureId: adventure.id, user: userOf(alice), characterId: hero, inParty: false }), /Forbidden/);
  assert.throws(() => db.getAdventureTable({ adventureId: adventure.id, user: userOf(outsider) }), /Forbidden/);
  assert.equal(db.getAdventureTable({ adventureId: adventure.id, user: userOf(outsider, 'admin') }).canManage, true);
  assert.deepEqual(db.getAdventuresForUser(userOf(alice)).map(row => row.id), [adventure.id]);
  assert.deepEqual(db.getAdventuresForUser(userOf(outsider)).map(row => row.id).includes(adventure.id), false);
});

test('finishing awards XP to the party and the DM reward; nothing before that', async () => {
  const dm = createPlayer();
  const bob = createPlayer();
  const dmHero = addCharacter(dm, 'DM Hero', { xp: 2 });
  const a = addCharacter(bob, 'A', { xp: 2 });
  const b = addCharacter(bob, 'B', { xp: 0 });
  const adventure = await threads.logAdventureThread(fakeThread({ ownerId: discordIdOf(dm) }));
  const asDm = { adventureId: adventure.id, user: userOf(dm) };
  const xpOf = id => db.getCharacterById(id).xp;

  assert.throws(() => db.finishAdventure({ ...asDm, xp: 1 }), /Add the characters/);
  db.setPartyMember({ ...asDm, characterId: a, inParty: true });
  db.setPartyMember({ ...asDm, characterId: b, inParty: true });
  assert.equal(xpOf(a), 2, 'no XP while the adventure runs');
  assert.throws(() => db.updateAdventure({ adventure_id: adventure.id, title: 'x', xp_awarded: 1, character_ids: [a], user: { id: 0, role: 'admin' } }), /still running/);
  assert.throws(() => db.finishAdventure({ ...asDm, xp: 1, dmCharacterId: a }), /DM's own characters/);
  assert.throws(() => db.finishAdventure({ ...asDm, xp: -1 }), /from 0 to 20/);
  assert.throws(() => db.finishAdventure({ ...asDm, xp: 21 }), /from 0 to 20/);

  const result = db.finishAdventure({ ...asDm, xp: 1, dmCharacterId: dmHero, notes: 'The wolves fled.', title: 'Wilki' });
  assert.deepEqual(result, { adventureId: adventure.id, party: 2, xp: 1, dmRewardXp: 1, dmReward: 'character', loot: { goldChanges: [], gifts: [], dmGold: { share: 20000, given: 0, banked: 20000 } } }, 'no loot given');
  assert.equal(xpOf(a), 3);
  assert.equal(db.getCharacterById(a).level, 4, 'reaching 3 XP is level 4');
  assert.equal(xpOf(b), 1);
  assert.equal(xpOf(dmHero), 3);
  const finished = db.getAdventureById(adventure.id);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.title, 'Wilki');
  assert.ok(db.getAllAdventures().some(row => row.id === adventure.id));
  assert.deepEqual(db.getAdventureParticipantIds(adventure.id).sort(), [a, b].sort());
  assert.throws(() => db.setPartyMember({ ...asDm, characterId: a, inParty: false }), /no longer running/);
  assert.deepEqual(db.getAdventureTable(asDm).party.map(member => member.id).sort(), [a, b].sort(), 'the finished table shows who took part');

  // Without a DM character the reward is banked with the DM: one DM point per XP.
  const next = await threads.logAdventureThread(fakeThread({ ownerId: discordIdOf(dm) }));
  db.setPartyMember({ adventureId: next.id, user: userOf(dm), characterId: b, inParty: true });
  const points = db.prepare('SELECT dm_points FROM players WHERE id = ?').get(dm).dm_points;
  db.finishAdventure({ adventureId: next.id, user: userOf(dm), xp: 2 });
  assert.equal(db.prepare('SELECT dm_points FROM players WHERE id = ?').get(dm).dm_points, points + 2);
  assert.equal(xpOf(b), 3);
});

test('a cancelled adventure awards nothing', async () => {
  const dm = createPlayer();
  const hero = addCharacter(createPlayer(), 'Lone', { xp: 1 });
  const adventure = await threads.logAdventureThread(fakeThread({ ownerId: discordIdOf(dm) }));
  db.setPartyMember({ adventureId: adventure.id, user: userOf(dm), characterId: hero, inParty: true });
  db.cancelAdventure({ adventureId: adventure.id, user: userOf(dm) });
  assert.equal(db.getAdventureById(adventure.id).status, 'cancelled');
  assert.equal(db.getCharacterById(hero).xp, 1);
  assert.ok(!db.getActiveAdventures().some(row => row.id === adventure.id));
  assert.ok(!db.getAllAdventures().some(row => row.id === adventure.id));
});

test('Grimbrandt speaks through a webhook and tags finished threads', async () => {
  const dm = createPlayer();
  const hero = addCharacter(createPlayer(), 'Brunhilda');
  const posts = [];
  const hook = { name: 'Grimbrandt', owner: { id: 'bot' }, send: async message => { posts.push(message); } };
  const parent = {
    id: 'chan-zlecenia',
    availableTags: [{ id: 'tag-open', name: 'Otwarte' }, { id: 'tag-closed', name: 'Zamknięte' }],
    fetchWebhooks: async () => [],
    createWebhook: async ({ name }) => { assert.equal(name, 'Grimbrandt'); return hook; }
  };
  const thread = fakeThread({ name: 'Klątwa Czarnej Wieży (5–6)', ownerId: discordIdOf(dm) });
  thread.parent = parent;
  thread.appliedTags = ['tag-open'];
  thread.setName = async name => { thread.name = name; };
  thread.setAppliedTags = async tags => { thread.appliedTags = tags; };
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async id => (id === thread.id ? thread : null) } });

  const adventure = await threads.logAdventureThread(thread);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].username, 'Grimbrandt');
  assert.equal(posts[0].threadId, thread.id);
  assert.equal(thread.sent.length, 0, 'not posted as the bot');

  // A DM tagging the thread by hand gets a reminder; the title stays clean.
  await threads.renameAdventureThread({ name: thread.name }, { ...thread, name: '[ZAMKNIĘTE] Klątwa Czarnej Wieży (5–6)' });
  assert.equal(db.getAdventureById(adventure.id).title, 'Klątwa Czarnej Wieży (5–6)');
  assert.match(posts[1].content, /Not in my book/);

  db.setPartyMember({ adventureId: adventure.id, user: userOf(dm), characterId: hero, inParty: true });
  db.finishAdventure({ adventureId: adventure.id, user: userOf(dm), xp: 2 });
  assert.equal(await threads.announceAdventureEnd(adventure.id), true);
  assert.equal(thread.name, '[ZAMKNIĘTE] Klątwa Czarnej Wieży (5–6)');
  assert.deepEqual(thread.appliedTags, ['tag-open', 'tag-closed']);
  assert.match(posts[2].content, /Brunhilda/);
  assert.match(posts[2].content, /2 XP/);

  // Tagged threads never open adventures; cancelled ones get [ANULOWANE].
  assert.equal(await threads.logAdventureThread(fakeThread({ name: '[ZAMKNIĘTE] Stare zlecenie', ownerId: discordIdOf(dm) })), null);
  const other = fakeThread({ name: 'Zlecenie bez chętnych', ownerId: discordIdOf(dm) });
  other.parent = parent;
  other.setName = async name => { other.name = name; };
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async () => other } });
  const cancelled = await threads.logAdventureThread(other);
  db.cancelAdventure({ adventureId: cancelled.id, user: userOf(dm) });
  await threads.announceAdventureEnd(cancelled.id);
  assert.equal(other.name, '[ANULOWANE] Zlecenie bez chętnych');
  threads.setClientForTests(null);
});

test('the DM speaks in the adventure thread as Grimbrandt or a Notable NPC', async () => {
  process.env.PANEL_URL = 'https://panel.example/';
  const dm = createPlayer();
  const outsider = createPlayer();
  const posts = [];
  const parent = { id: 'chan-zlecenia', fetchWebhooks: async () => [], createWebhook: async () => ({ name: 'Grimbrandt', avatar: 'a', send: async post => { posts.push(post); } }) };
  const thread = fakeThread({ ownerId: discordIdOf(dm) });
  thread.parent = parent;
  threads.setClientForTests({ user: { id: 'bot', displayAvatarURL: () => 'https://cdn.example/bot.png' }, channels: { fetch: async id => (id === thread.id ? thread : null) } });
  const adventure = await threads.logAdventureThread(thread, { announce: false });
  const say = (user, fields) => threads.sayInAdventureThread({ adventureId: adventure.id, user, ...fields });
  const vex = db.saveNpc({ name: 'Captain Vex' });
  const krzykacz = db.saveNpc({ name: 'Krzykacz Miejski' });
  db.prepare("UPDATE npcs SET portrait_file = 'npc-x-portrait-abc123.png' WHERE id = ?").run(krzykacz);

  const result = await say(userOf(dm), { npcId: vex, text: 'Raise the anchor!' });
  assert.deepEqual(result, { sent: true, as: 'Captain Vex', webhook: true });
  assert.equal(posts[0].username, 'Captain Vex');
  assert.equal(posts[0].threadId, thread.id);
  assert.equal(posts[0].content, 'Raise the anchor!');
  assert.equal(posts[0].avatarURL, 'https://cdn.example/bot.png', 'no portrait: the bot\'s picture');
  assert.deepEqual(posts[0].allowedMentions, { parse: ['users', 'roles'] }, 'no @everyone');

  await say(userOf(dm), { npcId: krzykacz, text: 'Słuchajcie!' });
  assert.equal(posts[1].avatarURL, 'https://panel.example/avatars/npc/npc-x-portrait-abc123.png', 'the portrait through its public address');
  assert.equal(db.getNpcPortraitByName('npc-x-portrait-abc123.png'), null, 'no file on disk: nothing served');
  assert.equal(db.getNpcPortraitByName(''), null);

  await say(userOf(outsider, 'admin'), { npcId: null, text: 'Ink!' });
  assert.equal(posts[2].username, 'Grimbrandt', 'no NPC: Grimbrandt');

  await assert.rejects(say(userOf(outsider), { npcId: vex, text: 'hi' }), /Forbidden/);
  await assert.rejects(say(userOf(dm), { npcId: 999999, text: 'hi' }), /NPC not found/);
  await assert.rejects(say(userOf(dm), { npcId: vex, text: '   ' }), /Write a message/);

  // Without a webhook the bot posts it, with the name on top.
  thread.parent = null;
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async () => thread } });
  assert.equal((await say(userOf(dm), { npcId: vex, text: 'Ahoy' })).webhook, false);
  assert.equal(thread.sent.at(-1).content, '**Captain Vex:** Ahoy');
  threads.setClientForTests(null);
});

test('a player speaks as their character in the party, in the thread or the speak channel', async () => {
  process.env.PANEL_URL = 'https://panel.example/';
  process.env.SPEAK_CHANNEL_ID = 'chan-tawerna';
  const dm = createPlayer();
  const alice = createPlayer();
  const bob = createPlayer();
  const posts = [];
  const hookOn = id => ({ id, fetchWebhooks: async () => [], createWebhook: async () => ({ name: 'Grimbrandt', avatar: 'a', send: async post => { posts.push({ on: id, ...post }); } }) });
  const thread = fakeThread({ ownerId: discordIdOf(dm) });
  thread.parent = hookOn('chan-zlecenia');
  const tavern = { ...hookOn('chan-tawerna'), name: 'tawerna', isThread: () => false };
  threads.setClientForTests({ user: { id: 'bot', displayAvatarURL: () => 'https://cdn.example/bot.png' }, channels: { fetch: async id => (id === thread.id ? thread : id === tavern.id ? tavern : null) } });
  const adventure = await threads.logAdventureThread(thread, { announce: false });
  const say = (user, fields) => threads.sayInAdventureThread({ adventureId: adventure.id, user, ...fields });
  const hero = addCharacter(alice, 'Thalia');
  const benched = addCharacter(alice, 'Ławka');
  const bobs = addCharacter(bob, 'Borin');
  db.prepare("UPDATE characters SET portrait_file = 'character-1-portrait.png' WHERE id = ?").run(hero);
  db.setPartyMember({ adventureId: adventure.id, user: userOf(dm), characterId: hero, inParty: true });
  db.setPartyMember({ adventureId: adventure.id, user: userOf(dm), characterId: bobs, inParty: true });

  assert.deepEqual(await say(userOf(alice), { characterId: hero, text: 'I draw my sword.' }), { sent: true, as: 'Thalia', webhook: true });
  assert.equal(posts[0].on, 'chan-zlecenia');
  assert.equal(posts[0].threadId, thread.id);
  assert.equal(posts[0].avatarURL, 'https://panel.example/avatars/character/character-1-portrait.png');
  assert.equal(db.getCharacterPortraitByName('character-1-portrait.png'), null, 'no file on disk: nothing served');

  await say(userOf(alice), { characterId: hero, target: 'channel', text: 'Another ale!' });
  assert.equal(posts[1].on, 'chan-tawerna');
  assert.equal(posts[1].threadId, undefined, 'a plain channel: no thread');
  assert.equal(posts[1].username, 'Thalia');
  assert.deepEqual(await threads.speakChannelInfo(), { id: 'chan-tawerna', name: 'tawerna' });

  // Only their own characters, only those in the party, and no NPCs.
  await assert.rejects(say(userOf(alice), { characterId: bobs, text: 'hi' }), /Forbidden/);
  await assert.rejects(say(userOf(alice), { characterId: benched, text: 'hi' }), /not in this adventure/);
  await assert.rejects(say(userOf(alice), { npcId: db.saveNpc({ name: 'Vex' }), text: 'hi' }), /Forbidden/);
  await assert.rejects(say(userOf(alice), { text: 'hi' }), /Forbidden/, 'not as Grimbrandt either');
  // The DM may speak for a party character.
  assert.equal((await say(userOf(dm), { characterId: bobs, target: 'channel', text: 'Borin nods.' })).as, 'Borin');

  // Once the adventure is over, players are done talking from the table.
  db.prepare("UPDATE adventures SET status = 'cancelled' WHERE id = ?").run(adventure.id);
  await assert.rejects(say(userOf(alice), { characterId: hero, text: 'hi' }), /no longer running/);
  delete process.env.SPEAK_CHANNEL_ID;
  threads.setClientForTests(null);
});

test('a character speaks from the sheet, with or without an adventure', async () => {
  process.env.SPEAK_CHANNEL_ID = 'chan-tawerna';
  const dm = createPlayer();
  const alice = createPlayer();
  const bob = createPlayer();
  const posts = [];
  const hookOn = id => ({ id, fetchWebhooks: async () => [], createWebhook: async () => ({ name: 'Grimbrandt', avatar: 'a', send: async post => { posts.push({ on: id, ...post }); } }) });
  const thread = fakeThread({ ownerId: discordIdOf(dm) });
  thread.parent = hookOn('chan-zlecenia');
  const tavern = { ...hookOn('chan-tawerna'), name: 'tawerna', isThread: () => false };
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async id => (id === thread.id ? thread : id === tavern.id ? tavern : null) } });
  const adventure = await threads.logAdventureThread(thread, { announce: false });
  const hero = addCharacter(alice, 'Idril');
  const fallen = addCharacter(alice, 'Gone', { status: 'dead' });

  let places = await threads.characterSpeakPlaces({ characterId: hero, user: userOf(alice) });
  assert.deepEqual(places.channel, { id: 'chan-tawerna', name: 'tawerna' });
  assert.deepEqual(places.adventures.find(row => row.id === adventure.id), { id: adventure.id, title: adventure.title, inParty: false }, 'every running adventure, party or not');
  await threads.sayAsCharacter({ characterId: hero, user: userOf(alice), adventureId: adventure.id, text: 'May I join?' });
  assert.equal(posts.at(-1).threadId, thread.id, 'not in the party: the sheet still speaks there');
  assert.deepEqual(await threads.sayAsCharacter({ characterId: hero, user: userOf(alice), text: 'Good evening.' }), { sent: true, as: 'Idril', webhook: true });
  assert.equal(posts.at(-1).on, 'chan-tawerna');

  db.setPartyMember({ adventureId: adventure.id, user: userOf(dm), characterId: hero, inParty: true });
  places = await threads.characterSpeakPlaces({ characterId: hero, user: userOf(alice) });
  assert.deepEqual([places.adventures[0].id, places.adventures[0].inParty], [adventure.id, true], 'the party\'s own adventures first');
  await threads.sayAsCharacter({ characterId: hero, user: userOf(alice), adventureId: adventure.id, text: 'Onward.' });
  assert.equal(posts.at(-1).threadId, thread.id);

  await assert.rejects(threads.sayAsCharacter({ characterId: hero, user: userOf(bob), text: 'hi' }), /Forbidden/);
  await assert.rejects(threads.characterSpeakPlaces({ characterId: hero, user: userOf(bob) }), /Forbidden/);
  await assert.rejects(threads.sayAsCharacter({ characterId: fallen, user: userOf(alice), text: 'hi' }), /living/);
  await assert.rejects(threads.sayAsCharacter({ characterId: hero, user: userOf(alice), text: ' ' }), /Write a message/);
  assert.equal((await threads.sayAsCharacter({ characterId: hero, user: userOf(bob, 'admin'), text: 'hi' })).as, 'Idril', 'admins too');
  delete process.env.SPEAK_CHANNEL_ID;
  threads.setClientForTests(null);
});

test('an adventure made in the panel is tied to an open thread later', async () => {
  const dm = createPlayer();
  const outsider = createPlayer();
  const linkedAlready = await (async () => {
    threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async () => null } });
    return threads.logAdventureThread(fakeThread({ ownerId: discordIdOf(dm) }), { announce: false });
  })();
  const open = fakeThread({ name: 'Manual one' });
  const elsewhere = fakeThread({ parentId: 'other-channel' });
  const all = new Map([[open.id, open], [linkedAlready.discord_thread_id, { id: linkedAlready.discord_thread_id, name: 'taken' }]]);
  const channel = { threads: { fetchActive: async () => ({ threads: all }) } };
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async id => (id === 'chan-zlecenia' ? channel : id === open.id ? open : id === elsewhere.id ? elsewhere : null) } });

  const adventureId = db.startAdventure({ title: 'Made by hand', dmPlayerId: dm });
  const asDm = { adventureId, user: userOf(dm) };
  assert.deepEqual((await threads.unlinkedAdventureThreads(asDm)).map(thread => thread.id), [open.id], 'linked threads are left out');
  await assert.rejects(threads.unlinkedAdventureThreads({ adventureId, user: userOf(outsider) }), /Forbidden/);
  await assert.rejects(threads.linkAdventureThread({ ...asDm, threadId: elsewhere.id }), /not a thread in the adventures channel/);
  await assert.rejects(threads.linkAdventureThread({ ...asDm, threadId: linkedAlready.discord_thread_id }), /not a thread|already belongs/);

  const result = await threads.linkAdventureThread({ ...asDm, threadId: open.id });
  assert.equal(result.threadUrl, `https://discord.com/channels/guild-1/${open.id}`);
  assert.equal(open.joined, true);
  assert.equal(db.getAdventureById(adventureId).discord_thread_id, open.id);
  await assert.rejects(threads.linkAdventureThread({ ...asDm, threadId: open.id }), /already has a Discord thread/);
  // From now on the thread renames the adventure, as with any other.
  assert.equal(await threads.renameAdventureThread({ name: 'Manual one' }, { ...open, name: 'Manual one, part 2' }), true);
  assert.equal(db.getAdventureById(adventureId).title, 'Manual one, part 2');
  threads.setClientForTests(null);
});

test('a DM adds a missing thread by its link or ID, however old', async () => {
  const dm = createPlayer();
  const other = createPlayer();
  const make = (id, options) => Object.assign(fakeThread({ ownerId: discordIdOf(dm), createdTimestamp: 1000, ...options }), { id });
  const byId = new Map([
    make('151202774278118200', { name: '[ZAMKNIĘTE] Old one' }), make('151202774278118201'), make('151202774278118202'),
    make('151202774278118203', { parentId: 'other-channel' })
  ].map(thread => [thread.id, thread]));
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async id => { if (!byId.has(id)) throw new Error('Unknown Channel'); return byId.get(id); } } });

  const old = byId.get('151202774278118200');
  assert.equal(await threads.logAdventureThread(old), null, 'not picked up by itself');
  const adventure = await threads.addAdventureThread({ thread: ` ${old.id} ` });
  assert.deepEqual([adventure.title, adventure.status, adventure.dm_player_id, adventure.discord_thread_id], ['Old one', 'active', dm, old.id]);
  assert.equal(old.joined, true);
  assert.equal(old.sent.length, 0, 'quiet unless asked');
  await assert.rejects(threads.addAdventureThread({ thread: old.id }), /already in the panel: "Old one"/);

  const linked = await threads.addAdventureThread({ thread: 'https://discord.com/channels/1413015368590426000/151202774278118201/151202774278118999', dmPlayerId: String(other), announce: true });
  assert.deepEqual([linked.discord_thread_id, linked.dm_player_id], ['151202774278118201', other], 'a message link works; a chosen DM wins');
  assert.equal(byId.get('151202774278118201').sent.length, 1);
  assert.equal((await threads.addAdventureThread({ thread: 'https://discord.com/channels/1413015368590426000/1413015368590426272/threads/151202774278118202' })).discord_thread_id, '151202774278118202');

  await assert.rejects(threads.addAdventureThread({ thread: '151202774278118203' }), /not a thread in the adventures channel/);
  await assert.rejects(threads.addAdventureThread({ thread: '151202774278118204' }), /cannot find that thread/);
  await assert.rejects(threads.addAdventureThread({ thread: 'wolves' }), /link or its ID/);
  threads.setClientForTests(null);
  await assert.rejects(threads.addAdventureThread({ thread: '151202774278118204' }), /not connected/);
});

test("an adventure's secrets are for its DM and the Root DM; other admins can take over", () => {
  const dm = createPlayer('admin');
  const otherDm = createPlayer('admin');
  const player = createPlayer();
  const adventureId = db.startAdventure({ title: 'Secret Crypt', dmPlayerId: dm });
  const hero = addCharacter(player, 'Seer');
  const asDm = { adventureId, user: userOf(dm, 'admin') };
  const asOther = { adventureId, user: userOf(otherDm, 'admin') };
  const asRoot = { adventureId, user: { id: 0, role: 'admin' } };
  db.setPartyMember({ ...asDm, characterId: hero, inParty: true });

  const lich = db.saveNpc({ name: 'Old Lich', hp_max: 40, armor_class: 17 });
  const guide = db.saveNpc({ name: 'Village Guide', hp_max: 10 });
  db.setAdventureNpc({ ...asDm, npcId: guide, inAdventure: true });
  db.setAdventureNpc({ ...asDm, npcId: lich, inAdventure: true, hidden: true });

  // The DM sees both, with stats; the hidden one is marked.
  let table = db.getAdventureTable(asDm);
  assert.equal(table.canSeeSecrets, true);
  assert.deepEqual(table.npcs.map(npc => [npc.name, npc.hidden, npc.stats.hpMax]).sort(), [['Old Lich', true, 40], ['Village Guide', false, 10]]);

  // The party sees the guide only, with a condition word and no numbers.
  table = db.getAdventureTable({ adventureId, user: userOf(player) });
  assert.deepEqual(table.npcs.map(npc => npc.name), ['Village Guide']);
  assert.equal(table.npcs[0].condition, 'Unhurt');
  assert.equal(table.npcs[0].stats, undefined);

  // Another admin runs the table but sees no stats, no hidden NPCs (just a count), and can't change HP.
  table = db.getAdventureTable(asOther);
  assert.equal(table.canManage, true);
  assert.equal(table.canSeeSecrets, false);
  assert.equal(table.canTakeOver, true);
  assert.equal(table.hiddenNpcs, 1);
  assert.deepEqual(table.npcs.map(npc => [npc.name, npc.stats]), [['Village Guide', undefined]]);
  assert.deepEqual(table.npcCandidates, []);
  assert.throws(() => db.changeNpcHp({ ...asOther, npcId: guide, action: 'damage', amount: 3 }), /Only this adventure's DM/);
  assert.throws(() => db.setAdventureNpcHidden({ ...asOther, npcId: lich, hidden: false }), /Only this adventure's DM/);

  // The Root DM sees everything without taking over.
  assert.equal(db.getAdventureTable(asRoot).npcs.length, 2);
  assert.throws(() => db.takeOverAdventure(asRoot), /Root DM already sees everything/);

  // Damage shows to the party as a condition.
  db.changeNpcHp({ ...asDm, npcId: guide, action: 'damage', amount: 6 });
  assert.equal(db.getAdventureTable({ adventureId, user: userOf(player) }).npcs[0].condition, 'Bloodied');

  // Revealed: the party sees the lich too.
  db.setAdventureNpcHidden({ ...asDm, npcId: lich, hidden: false });
  assert.equal(db.getAdventureTable({ adventureId, user: userOf(player) }).npcs.length, 2);

  // Taking over: recorded, and the secrets move to the new DM.
  table = db.takeOverAdventure(asOther);
  assert.equal(table.canSeeSecrets, true);
  assert.equal(table.dmChanges.length, 1);
  assert.equal(table.dmChanges[0].to, db.prepare('SELECT discord_tag FROM players WHERE id = ?').get(otherDm).discord_tag);
  assert.equal(db.getAdventureTable(asDm).canSeeSecrets, false, 'the old DM is now just another admin');
  assert.throws(() => db.takeOverAdventure(asOther), /already the DM/);
  assert.throws(() => db.takeOverAdventure({ adventureId, user: userOf(player) }), /Forbidden/);
});
