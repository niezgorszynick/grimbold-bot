const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const zlib = require('zlib');
const { db, createPlayer } = require('./helpers/tempDatabase');
const backstories = require('../backstories');
const renderAdminPage = require('../views/adminPage');

const DOC_A = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd';
const DRIVE = '1DrIvEfIlEiDaBcDeFgHiJkLmNoPqRsTuV';

function addCharacter(playerId, name, threadId = null) {
  return Number(db.prepare(`
    INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data, discord_thread_id)
    VALUES (?, ?, 'Elf', 'Wizard', 'Evoker', 3, 0, 'alive', 0, '{}', ?)
  `).run(playerId, name, threadId).lastInsertRowid);
}

// A zip with stored (uncompressed) entries: enough for a small .docx.
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8');
    const nameBuffer = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuffer.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuffer, data);
    centrals.push(central, nameBuffer);
    offset += 30 + nameBuffer.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

function docx(paragraphsXml) {
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphsXml}</w:body></w:document>`
  });
}

test('backstories in a message: Google Docs, Drive files, .docx and .pdf attachments', () => {
  const found = db.backstoriesInMessage({
    text: `Moja historia https://docs.google.com/document/d/${DOC_A}/edit and https://drive.google.com/file/d/${DRIVE}/view?usp=sharing`,
    attachments: [
      { id: '1', name: 'Historia.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', url: 'https://cdn/1' },
      { id: '2', name: 'backstory.PDF', contentType: null, url: 'https://cdn/2' },
      { id: '3', name: 'portrait.png', contentType: 'image/png', url: 'https://cdn/3' }
    ]
  });
  assert.deepEqual(found.map(entry => [entry.source, entry.key]), [
    ['gdoc', DOC_A], ['drive', `drive:${DRIVE}`], ['docx', 'att:1'], ['pdf', 'att:2']
  ]);
});

test('a .docx becomes safe formatted text', async () => {
  const buffer = docx('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Rozdział I</w:t></w:r></w:p><w:p><w:r><w:t>Urodziłam się &lt;script&gt; w Neverwinter.</w:t></w:r></w:p>');
  assert.equal(backstories.sniff(buffer), 'docx');
  assert.equal(backstories.sniff(Buffer.from('%PDF-1.7')), 'pdf');
  const { html, text } = await backstories.readDocx(buffer);
  assert.match(html, /<strong>Rozdział I<\/strong>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script/);
  assert.match(text, /Urodziłam się/);
});

test("a scan ties each backstory to the character whose thread it is in; only DMs and readers see them", async () => {
  assert.deepEqual(db.getBackstoryViewers(), ['280626176341442570'], 'the reader from the request, by default');

  const owner = createPlayer();
  db.prepare('UPDATE players SET discord_id = ? WHERE id = ?').run('discord-owner', owner);
  const reader = createPlayer();
  db.prepare('UPDATE players SET discord_id = ? WHERE id = ?').run('280626176341442570', reader);
  const stranger = createPlayer();
  const dm = createPlayer('admin');
  const elara = addCharacter(owner, 'Elara Moonwhisper', 'thread-elara');
  const brom = addCharacter(owner, 'Brom');

  const file = docx('<w:p><w:r><w:t>Elara grew up by the sea.</w:t></w:r></w:p>');
  const message = (id, content, extra = {}) => ({
    id, content, guildId: 'guild', createdAt: new Date('2026-11-01T10:00:00Z'),
    author: { id: 'discord-owner', username: 'owner', bot: false }, embeds: [], attachments: new Map(), ...extra
  });
  const attachment = { id: 'a1', name: 'Elara - historia.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: file.length, url: 'https://cdn.example/elara.docx' };
  const pages = {
    'thread-elara': [
      message('12', 'Nowa historia', { attachments: new Map([['a1', attachment]]) }),
      message('11', `Stara: https://docs.google.com/document/d/${DOC_A}/edit`),
      message('10', 'Grimbold notes a purchase', { author: { id: 'bot', bot: true } })
    ],
    'thread-brom': [message('20', 'Brom backstory', { attachments: new Map([['p1', { id: 'p1', name: 'brom.pdf', contentType: 'application/pdf', size: 10, url: 'https://cdn.example/brom.pdf' }]]) })],
    'thread-other': [message('30', 'A pdf nobody owns', { attachments: new Map([['p2', { id: 'p2', name: 'x.pdf', contentType: 'application/pdf', size: 10, url: 'https://cdn.example/x.pdf' }]]) })]
  };
  const thread = (id, name, ownerId) => ({
    id, name, ownerId, parentId: 'chars', guildId: 'guild', lastMessageId: pages[id][0].id,
    messages: { fetch: async ({ before } = {}) => new Map(before ? [] : pages[id].map(entry => [entry.id, entry])) }
  });
  const threads = new Map([
    ['thread-elara', thread('thread-elara', 'Elara', 'discord-owner')],
    ['thread-brom', thread('thread-brom', 'Brom Stonebeard — karta', 'discord-owner')],
    ['thread-other', thread('thread-other', 'Ogólne', 'someone')]
  ]);
  const channel = { id: 'chars', threads: { fetchActive: async () => ({ threads }), fetchArchived: async () => ({ threads: new Map(), hasMore: false }) } };
  backstories.setClientForTests({ isReady: () => true, channels: { fetch: async () => channel } });

  const result = await backstories.scanThreads({ all: true });
  assert.equal(result.found.length, 3, "the two in Elara's thread and Brom's pdf; none from a thread no character holds");
  assert.equal(db.prepare('SELECT discord_thread_id FROM characters WHERE id = ?').get(brom).discord_thread_id, 'thread-brom', "Brom's thread found by name and kept");
  const word = db.getBackstoryByKey('att:a1');
  assert.equal(word.character_id, elara);
  assert.equal(word.title, 'Elara - historia');
  assert.equal(db.getBackstoryByKey(DOC_A).character_id, elara);
  assert.equal(db.getBackstoryByKey('att:p2'), null);

  const again = await backstories.scanThreads();
  assert.equal(again.threads, 0, 'a poll skips threads with nothing new');

  db.saveBackstoryCopy(word.id, { ...await backstories.readDocx(file), buffer: file, format: 'docx', access: 'public' });
  assert.ok(db.backstoryFilePath(db.getBackstoryForBot(word.id)), 'the .docx is kept');

  const as = (id, role = 'player') => ({ id, discord_tag: `u${id}`, role });
  const root = { id: 0, discord_tag: 'Root DM', role: 'admin' };
  assert.equal(db.listBackstories(root).length, 3);
  assert.equal(db.listBackstories(as(dm, 'admin')).length, 3);
  assert.equal(db.listBackstories(as(reader)).length, 3, 'the reader sees them all');
  assert.equal(db.listBackstories(as(owner)).length, 0, "private: not even the character's player");
  assert.equal(db.getBackstory(word.id, as(stranger)), null);

  db.updateBackstory(word.id, { visibility: 'player' });
  assert.deepEqual(db.listBackstories(as(owner)).map(entry => entry.id), [word.id], 'shared with the player');
  assert.equal(db.listBackstories(as(stranger)).length, 0);
  db.updateBackstory(word.id, { visibility: 'everyone' });
  assert.equal(db.listBackstories(as(stranger)).length, 1);
  db.updateBackstory(word.id, { visibility: 'private' });

  // A newer backstory replaced the Google Doc: discarded, kept, restorable.
  const old = db.getBackstoryByKey(DOC_A);
  db.updateBackstory(old.id, { discarded: true, by: 'DM' });
  assert.deepEqual(db.listBackstories(root, { characterId: elara }).map(entry => entry.id), [word.id]);
  assert.equal(db.listBackstories(root, { characterId: elara, includeDiscarded: true }).length, 2);
  assert.equal(db.getBackstoryByKey(DOC_A).discarded_by, 'DM');

  for (const user of [root, as(reader)]) {
    const html = renderAdminPage({ session: { user }, query: { tab: 'chronicles', backstory: String(word.id), discarded: '1' } });
    assert.match(html, /📖 Backstories/);
    assert.match(html, /Elara grew up by the sea\./, 'the .docx read in the panel');
    assert.match(html, /Discarded/);
    assert.equal(/Manage this backstory/.test(html), user === root, 'only DMs manage');
    assert.equal(/tab=settings#backstory_viewers/.test(html), user === root, 'only the Root DM edits the readers (in Settings)');
    for (const [, code] of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(code));
  }
  const hidden = renderAdminPage({ session: { user: as(owner) }, query: { tab: 'chronicles', backstory: String(word.id) } });
  assert.doesNotMatch(hidden, /Backstories|Elara grew up/);
  assert.match(renderAdminPage({ session: { user: as(dm, 'admin') }, query: { tab: 'character-sheet', edit_char: String(elara) } }), /📖 Backstory/);
  assert.doesNotMatch(renderAdminPage({ session: { user: as(owner) }, query: { tab: 'character-sheet', edit_char: String(elara) } }), /📖 Backstory/);

  db.updateBackstory(old.id, { discarded: false });
  assert.equal(db.listBackstories(root, { characterId: elara }).length, 2, 'restored');
  db.deleteBackstory(word.id);
  assert.equal(db.getBackstoryByKey('att:a1'), null);

  assert.throws(() => db.setBackstoryViewers('not-an-id'), /Not a Discord ID/);
  assert.deepEqual(db.setBackstoryViewers('280626176341442570, 123456789012345678'), ['280626176341442570', '123456789012345678']);
});
