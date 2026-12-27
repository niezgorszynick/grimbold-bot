const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { db, createPlayer } = require('./helpers/tempDatabase');
const renderAdminPage = require('../views/adminPage');

const root = { id: 0, role: 'admin' };
const board = () => db.getStoryBoard({ user: root });
const quest = id => board().quests.find(entry => entry.id === id);

test('the board starts with the Drow and Moander, for DMs only', () => {
  assert.deepEqual(board().threads.map(thread => thread.name), ['Drow', 'Moander']);
  assert.deepEqual(board().quests, []);
  const player = { id: createPlayer(), discord_tag: 'p', role: 'player' };
  assert.throws(() => db.getStoryBoard({ user: player }), /Only DMs/);
  assert.throws(() => db.saveStoryThread({ user: player, name: 'X' }), /Only DMs/);
  const page = user => renderAdminPage({ session: { user }, query: { tab: 'story-threads' } });
  assert.match(page({ ...root, discord_tag: 'Root DM' }), /id="story-threads"/);
  assert.doesNotMatch(page(player), /story-threads/);
});

test('a quest touches other storylines, and moves between lanes, stages and places', () => {
  const [drow, moander] = board().threads;
  const add = title => db.saveStoryQuest({ user: root, threadId: drow.id, touches: [moander.id, drow.id], title, stage: 'idea' });
  const [a, b] = [add('A'), add('B')];
  assert.deepEqual(quest(a).touches, [moander.id], 'its own storyline is not one it touches');
  db.moveStoryQuest({ user: root, id: b, threadId: drow.id, stage: 'idea', beforeId: a });
  assert.deepEqual(board().quests.map(entry => entry.title), ['B', 'A']);
  db.moveStoryQuest({ user: root, id: a, threadId: moander.id, stage: 'planned' });
  assert.deepEqual([quest(a).threadId, quest(a).stage, quest(a).touches], [moander.id, 'planned', []]);
  assert.throws(() => db.deleteStoryThread({ user: root, id: drow.id }), /still has quests/);
  assert.throws(() => db.saveStoryQuest({ user: root, threadId: drow.id, title: ' ', stage: 'idea' }), /title is needed/);
  assert.throws(() => db.saveStoryQuest({ user: root, threadId: drow.id, title: 'C', stage: 'soon' }), /where the quest stands/);
  [a, b].forEach(id => db.deleteStoryQuest({ user: root, id }));
});

test('a quest linked to an adventure follows it', () => {
  const [drow] = board().threads;
  const { id: adventureId } = db.createAdventureFromThread({ threadId: 'story-1', title: 'Skullport', ownerDiscordId: null }).adventure;
  const id = db.saveStoryQuest({ user: root, threadId: drow.id, adventureId, stage: 'idea' });
  assert.deepEqual([quest(id).title, quest(id).stage, quest(id).stageLocked], ['Skullport', 'running', true]);
  assert.throws(() => db.moveStoryQuest({ user: root, id, threadId: drow.id, stage: 'planned' }), /follows its adventure/);
  assert.throws(() => db.saveStoryQuest({ user: root, threadId: drow.id, adventureId }), /already on the board/);
  db.prepare("UPDATE adventures SET status = 'completed' WHERE id = ?").run(adventureId);
  assert.equal(quest(id).stage, 'played');
  db.prepare('DELETE FROM adventures WHERE id = ?').run(adventureId);
  assert.deepEqual([quest(id).adventure, quest(id).stageLocked], [null, false], 'the quest stays when the adventure is deleted');
});

test('over HTTP: players are refused, and an edit made on an old version too', async () => {
  const player = createPlayer();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { user: { id: Number(req.get('x-user')), ...(req.get('x-user') === '0' ? { role: 'admin', username: 'root' } : {}) } }; next(); });
  app.use('/api', require('../webShopApi'));
  const server = app.listen(0);
  const call = (user, path, body) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'x-user': String(user), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
  });
  try {
    assert.equal((await call(player, '/story-threads')).status, 403);
    assert.equal((await call(player, '/story-quests', { title: 'X' })).status, 403);
    const { threads: [drow] } = await (await call(0, '/story-threads')).json();
    const saved = await call(0, `/story-threads/${drow.id}`, { ...drow, canon: 'The Matron lives.' });
    assert.equal((await saved.json()).threads[0].canon, 'The Matron lives.');
    const stale = await call(0, `/story-threads/${drow.id}`, { ...drow, canon: 'The Matron is dead.' });
    assert.equal(stale.status, 400);
    assert.match((await stale.json()).error, /while you were editing/);
    assert.equal((await call(0, '/story-quests/999/delete', {})).status, 404);
  } finally {
    server.close();
  }
});
