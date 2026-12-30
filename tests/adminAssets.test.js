// Every script, style and image a panel page or script asks for is really
// served by the panel's own route: a page with a missing script looks fine but
// its buttons do nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
require('./helpers/tempDatabase');
const adminRouter = require('../server');

const root = path.join(__dirname, '..');
const sources = [
  ...fs.readdirSync(root).filter(name => name.endsWith('.js')).map(name => path.join(root, name)),
  ...['views', 'views/tabs', 'public'].flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(name => name.endsWith('.js')).map(name => path.join(root, dir, name)))
];
const wanted = new Set(sources.flatMap(file => [...fs.readFileSync(file, 'utf8').matchAll(/\/admin\/assets\/([\w-]+\.\w+)/g)].map(match => match[1])));

test('every asset the panel uses is served, and nothing outside public/', async () => {
  assert.ok(wanted.has('catalog.js') && wanted.has('shop-filter.js') && wanted.size > 30);
  const app = express();
  app.use((req, res, next) => { req.session = { user: { id: 0, discord_tag: 'admin', role: 'admin' } }; next(); });
  app.use('/admin', adminRouter);
  const server = await new Promise(resolve => { const listening = app.listen(0, () => resolve(listening)); });
  const status = async file => (await fetch(`http://127.0.0.1:${server.address().port}/admin/assets/${file}`)).status;
  try {
    for (const file of wanted) assert.equal(await status(file), 200, `${file} is served`);
    for (const file of ['server.js', '..%2Fserver.js', '..%2Fdata.sqlite', 'news', 'constructor']) assert.equal(await status(file), 404, `${file} is not`);
  } finally {
    server.close();
  }
});
