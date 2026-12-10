const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { db, createPlayer } = require('./helpers/tempDatabase');
const postFiles = require('../postFiles');
const threads = require('../adventureThreads');
const voice = require('../npcVoice');
const { uploadsDir } = require('../db/connection');

const dm = createPlayer('admin');
const alice = createPlayer('player');
const bob = createPlayer('player');
const userOf = (id, role = 'player') => ({ id, role, discord_tag: `p${id}` });
const discordOf = id => db.prepare('SELECT discord_id FROM players WHERE id = ?').get(id).discord_id;

// Uploads a buffer in pieces, as the browser does → its id.
function upload(user, name, buffer, type = '') {
  const { fileId, pieceBytes } = postFiles.startPostFile({ user, name, size: buffer.length, type });
  for (let offset = 0; offset < buffer.length; offset += pieceBytes) {
    postFiles.addPostFilePiece({ user, fileId, offset, buffer: buffer.subarray(offset, offset + pieceBytes) });
  }
  return fileId;
}
const leftovers = () => (fs.existsSync(path.join(uploadsDir, 'post-files')) ? fs.readdirSync(path.join(uploadsDir, 'post-files')) : []);

test('files go up in pieces, checked for type, size and owner', () => {
  const big = Buffer.alloc(postFiles.PIECE_BYTES * 2 + 10, 7);
  const id = upload(userOf(alice), 'Map of the ../../Vault.png', big, 'image/png');
  const taken = postFiles.takeFiles(userOf(alice), [id]);
  assert.equal(taken.files[0].name, 'Vault.png', 'no folders in the name');
  assert.equal(taken.files[0].kind, 'image');
  assert.ok(taken.files[0].attachment.equals(big));
  taken.done();
  assert.throws(() => postFiles.takeFiles(userOf(alice), [id]), /gone/, 'deleted once sent');

  assert.throws(() => postFiles.startPostFile({ user: userOf(alice), name: 'run.exe', size: 10, type: 'application/x-msdownload' }), /only images, PDFs, text and audio/);
  assert.throws(() => postFiles.startPostFile({ user: userOf(alice), name: 'huge.png', size: postFiles.MAX_BYTES + 1, type: 'image/png' }), /over 10 MB/);
  assert.equal(postFiles.startPostFile({ user: userOf(alice), name: 'notes.md', size: 3, type: '' }).pieceBytes, postFiles.PIECE_BYTES, 'known by extension');

  const half = postFiles.startPostFile({ user: userOf(alice), name: 'song.mp3', size: 10, type: 'audio/mpeg' });
  postFiles.addPostFilePiece({ user: userOf(alice), fileId: half.fileId, offset: 0, buffer: Buffer.alloc(4) });
  assert.throws(() => postFiles.addPostFilePiece({ user: userOf(alice), fileId: half.fileId, offset: 0, buffer: Buffer.alloc(4) }), /out of step/);
  assert.throws(() => postFiles.takeFiles(userOf(alice), [half.fileId]), /did not finish/);
  assert.throws(() => postFiles.takeFiles(userOf(bob), [upload(userOf(alice), 'a.txt', Buffer.from('hi'))]), /gone/, 'another player cannot post my file');
  const five = Array.from({ length: 5 }, (_, index) => upload(userOf(alice), `${index}.txt`, Buffer.from('x')));
  assert.throws(() => postFiles.takeFiles(userOf(alice), five), /Up to 4/);
});

test('a character posts files (or only files) in the speak channel', async () => {
  process.env.SPEAK_CHANNEL_ID = 'chan-files';
  const posts = [];
  const hook = { name: 'Grimbrandt', send: async post => { posts.push(post); return { attachments: new Map((post.files || []).map((file, index) => [String(index), { url: `https://cdn.discord/x/${file.name}` }])) }; } };
  const tavern = { id: 'chan-files', name: 'tawerna', isThread: () => false, fetchWebhooks: async () => [hook], createWebhook: async () => hook };
  threads.setClientForTests({ user: { id: 'bot' }, channels: { fetch: async id => (id === tavern.id ? tavern : null) } });
  const hero = Number(db.prepare(`
    INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
    VALUES (?, 'Idril', 'Human', 'Fighter', 'Champion', 3, 0, 'alive', 0, '{}')
  `).run(alice).lastInsertRowid);

  const picture = upload(userOf(alice), 'idril.png', Buffer.from('png!'), 'image/png');
  const result = await threads.sayAsCharacter({ characterId: hero, user: userOf(alice), text: 'Look.', fileIds: [picture] });
  assert.deepEqual(result.files, ['https://cdn.discord/x/idril.png']);
  assert.equal(posts.at(-1).content, 'Look.');
  assert.deepEqual(posts.at(-1).files.map(file => [file.name, file.attachment.toString()]), [['idril.png', 'png!']]);

  await threads.sayAsCharacter({ characterId: hero, user: userOf(alice), text: '', fileIds: [upload(userOf(alice), 'lore.pdf', Buffer.from('%PDF'), 'application/pdf')] });
  assert.equal(posts.at(-1).content, undefined, 'only a file');
  await assert.rejects(threads.sayAsCharacter({ characterId: hero, user: userOf(alice), text: ' ' }), /Write a message/);
  await assert.rejects(threads.sayAsCharacter({ characterId: hero, user: userOf(bob), text: 'hi', fileIds: [upload(userOf(bob), 'b.txt', Buffer.from('b'))] }), /Forbidden/, 'checked before the files are touched');
  delete process.env.SPEAK_CHANNEL_ID;
  threads.setClientForTests(null);
});

test('an NPC\'s DM: the picture inside Grimbold\'s card, other files beside it, the links in the log', async () => {
  const npc = db.saveNpc({ name: 'Vexa', affiliation: '' });
  const sent = {};
  voice.setNpcVoiceClient({
    isReady: () => true,
    users: { fetch: async id => ({ send: async payload => { sent[id] = payload; return { id: 'm9', attachments: new Map(payload.files.map(file => [file.name, { url: `https://cdn.discord/dm/${file.name}` }])) }; } }) }
  });
  const fileIds = [upload(userOf(dm, 'admin'), 'letter.txt', Buffer.from('Dear…')), upload(userOf(dm, 'admin'), 'seal.webp', Buffer.from('img'), 'image/webp')];
  const { results } = await voice.sendNpcVoice({ npcId: npc, user: userOf(dm, 'admin'), target: 'dm', playerIds: [alice], text: '', fileIds });
  assert.equal(results[0].ok, true);
  const payload = sent[discordOf(alice)];
  assert.equal(payload.embeds[0].image.url, 'attachment://seal.webp');
  assert.equal(payload.embeds[0].description, undefined, 'no text: no description');
  assert.deepEqual(payload.files.map(file => file.name), ['letter.txt', 'seal.webp']);
  const logged = db.getNpcVoiceMessages(npc).pop();
  assert.equal(logged.text, 'https://cdn.discord/dm/letter.txt\nhttps://cdn.discord/dm/seal.webp');
  assert.throws(() => postFiles.takeFiles(userOf(dm, 'admin'), fileIds), /gone/, 'deleted once delivered');
});

test('the NPC\'s own bot sends the files as plain attachments', async () => {
  const voiceBot = require('../voiceBot');
  const sent = [];
  voiceBot.setVoiceBotClientForTests({ isReady: () => true, user: { id: 'vb', username: 'Voice' }, users: { fetch: async () => ({ send: async payload => { sent.push(payload); return { id: 'b2' }; } }) } });
  const npc = db.saveNpc({ name: 'Echo', affiliation: '' });
  await voice.manageVoiceBot({ npcId: npc, user: { id: 0, role: 'admin', discord_tag: 'Root DM' }, action: 'link' });
  const fileIds = [upload(userOf(dm, 'admin'), 'whisper.ogg', Buffer.from('ogg'), 'audio/ogg')];
  await voice.sendNpcVoice({ npcId: npc, user: userOf(dm, 'admin'), target: 'dm', playerIds: [alice], text: 'Listen.', fileIds });
  assert.deepEqual([sent[0].content, sent[0].embeds, sent[0].files.map(file => file.name)], ['Listen.', undefined, ['whisper.ogg']]);
  assert.equal(db.getNpcVoiceMessages(npc).pop().text, 'Listen.\n📎 whisper.ogg', 'no links back: the names');
  await voice.manageVoiceBot({ npcId: npc, user: { id: 0, role: 'admin', discord_tag: 'Root DM' }, action: 'unlink' });
  voiceBot.setVoiceBotClientForTests(null);
  assert.ok(leftovers().every(name => !name.startsWith(`${dm}-`)), 'nothing of the DM\'s left over');
});
