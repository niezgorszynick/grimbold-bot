// Custom items with mechanics: AC and magic bonuses, armor and shields,
// resistances, charges and spells, and properties that roll.
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, createPlayer } = require('./helpers/tempDatabase');
const rules = require('../rules');

const abilities = scores => Object.fromEntries(Object.entries({ str: 10, dex: 14, con: 14, int: 16, wis: 10, cha: 10, ...scores })
  .map(([key, score]) => [key, { score }]));
const player = createPlayer();
const makeCharacter = (name, sheetData, cls = 'Wizard', level = 5) => Number(db.prepare(`
  INSERT INTO characters (player_id, name, race, class, subclass, level, xp, status, gold_cp, sheet_data)
  VALUES (?, ?, 'Human', ?, '', ?, 0, 'alive', 0, ?)
`).run(player, name, cls, level, JSON.stringify(sheetData)).lastInsertRowid);
const sheetOf = id => JSON.parse(db.getCharacterById(id).sheet_data);
const classes = [{ className: 'Wizard', level: 5 }];

test('bonuses: AC, spell attack and DC, scores, resistances and immunities', () => {
  const bonuses = rules.validateItemBonuses([
    { target: 'ac', kind: 'bonus', value: 1 },
    { target: 'spellDc', kind: 'bonus', value: 2 },
    { target: 'spellAttack', kind: 'bonus', value: 1 },
    { target: 'score:str', kind: 'set', value: 19 },
    { target: 'score:con', kind: 'bonus', value: 2 },
    { target: 'damage:Fire', kind: 'resistance' },
    { target: 'condition:Charmed', kind: 'immunity' }
  ]);
  assert.deepEqual(bonuses.map(rules.describeItemBonus), ['+1 AC', '+2 to spell save DC', '+1 to spell attacks', 'Strength 19', '+2 to Constitution', 'Resistance to Fire damage', 'Immune to Charmed']);
  assert.throws(() => rules.validateItemBonuses([{ target: 'ac', kind: 'advantage' }]), /AC takes: bonus/);
  assert.throws(() => rules.validateItemBonuses([{ target: 'damage:Fire', kind: 'bonus', value: 2 }]), /resistance/);
  assert.throws(() => rules.validateItemBonuses([{ target: 'score:str', kind: 'set', value: 31 }]), /1 to 30/);

  const sheetData = { abilities: abilities({}), inventory: [{ name: 'Ring of Embers', quantity: 1, source: 'custom', bonuses }] };
  assert.equal(rules.effectiveAbilityScore(sheetData, 'str'), 19);
  assert.equal(rules.effectiveAbilityScore(sheetData, 'con'), 16);
  const combat = rules.calculateCombat({ classes, species: 'Human', sheetData });
  assert.equal(combat.armorClass.value, 13, '10 + DEX 2 + ring 1');
  assert.ok(combat.armorClass.parts.some(part => part.label === 'Ring of Embers' && part.value === 1));
  const wizard = rules.getSpellSources({ classes, species: 'Human', sheetData }).find(source => source.key === 'Wizard');
  assert.deepEqual([wizard.saveDc, wizard.attackBonus], [8 + 3 + 3 + 2, 3 + 3 + 1]);
  const defenses = rules.characterDefenses({ classes, species: 'Human', sheetData });
  assert.ok(defenses.some(entry => entry.kind === 'resistance' && entry.text === 'Fire' && entry.source === 'Ring of Embers'));
  assert.ok(defenses.some(entry => entry.kind === 'condition' && entry.text === 'Charmed'));

  // Put away: nothing applies.
  const away = { ...sheetData, inventory: [{ ...sheetData.inventory[0], bonusesActive: false }] };
  assert.equal(rules.effectiveAbilityScore(away, 'str'), 10);
  assert.equal(rules.calculateCombat({ classes, species: 'Human', sheetData: away }).armorClass.value, 12);
});

test('custom armor and shields set the Armor Class when worn', () => {
  const id = makeCharacter('Brakka', { abilities: abilities({ dex: 18, str: 12 }), armorTraining: ['Light armor', 'Medium armor', 'Heavy armor', 'Shields'], inventory: [{ name: 'Wyrmhide Coat', quantity: 1, source: 'custom' }, { name: 'Bone Buckler', quantity: 1, source: 'custom' }] }, 'Fighter', 3);
  const who = { id, player_id: player, is_admin: false };
  assert.throws(() => db.changeCharacterInventory({ ...who, action: 'setArmor', params: { index: 0, name: 'Wyrmhide Coat', armor: { type: 'robe' } } }), /light, medium or heavy/);
  let result = db.changeCharacterInventory({ ...who, action: 'setArmor', params: { index: 0, name: 'Wyrmhide Coat', armor: { type: 'medium', base: 15, strength: 13, stealthDisadvantage: true } } });
  assert.match(result.message, /put it on with Wear/);
  assert.equal(result.inventory.items[0].gear.stats, 'Medium armor · AC 15 + DEX (max 2) · Strength 13 · Stealth Disadvantage');
  db.changeCharacterInventory({ ...who, action: 'wear', params: { index: 0, name: 'Wyrmhide Coat', worn: true } });
  db.changeCharacterInventory({ ...who, action: 'setArmor', params: { index: 1, name: 'Bone Buckler', armor: { type: 'shield', base: 3 } } });
  result = db.changeCharacterInventory({ ...who, action: 'wear', params: { index: 1, name: 'Bone Buckler', worn: true } });
  const combat = rules.calculateCombat({ classes: [{ className: 'Fighter', level: 3 }], species: 'Human', sheetData: sheetOf(id) });
  assert.equal(combat.armorClass.value, 15 + 2 + 3);
  assert.ok(combat.armorClass.notes.some(note => /Strength 13/.test(note)));
  assert.ok(combat.armorClass.notes.some(note => /Stealth/.test(note)));
  assert.throws(() => db.changeCharacterInventory({ ...who, action: 'setWeapon', params: { index: 0, name: 'Wyrmhide Coat', weapon: { damage: '1d4', damageType: 'Slashing' } } }), /is armor/);
});

test('charges and spells: cast from the Spells tab, paid with charges or the spell\'s own uses', () => {
  const id = makeCharacter('Ilsa', { abilities: abilities({}), inventory: [{ name: 'Wand of Embers', quantity: 1, source: 'custom' }] });
  const who = { id, player_id: player, is_admin: false };
  assert.throws(() => db.changeCharacterInventory({ ...who, action: 'setSpells', params: { index: 0, name: 'Wand of Embers', spells: [{ name: 'Fireball', use: 'charges', cost: 3 }] } }), /charges first/);
  assert.throws(() => db.changeCharacterInventory({ ...who, action: 'setSpells', params: { index: 0, name: 'Wand of Embers', spells: [{ name: 'Not A Spell' }] } }), /not in the spell list/);
  assert.throws(() => db.changeCharacterInventory({ ...who, action: 'setSpells', params: { index: 0, name: 'Wand of Embers', spells: [{ name: 'Fireball', level: 2 }] } }), /from 3 to 9/);
  const result = db.changeCharacterInventory({
    ...who, action: 'setSpells', params: {
      index: 0, name: 'Wand of Embers', charges: { max: 7, recovery: 'dawn' },
      spells: [
        { name: 'Fireball', level: 4, use: 'charges', cost: 3, numbers: 'fixed', saveDc: 15, attackBonus: 7 },
        { name: 'Burning Hands', use: 'uses', uses: { max: 2, recovery: 'short' } },
        { name: 'Fire Bolt', use: 'atWill' }
      ]
    }
  });
  const wand = result.inventory.items[0];
  assert.match(wand.uid, /^[a-f0-9]{10}$/);
  assert.equal(wand.spells.length, 3);

  const sheet = sheetOf(id);
  const sources = rules.getSpellSources({ classes, species: 'Human', sheetData: sheet }).filter(source => source.kind === 'item');
  const own = sources.find(source => !source.fixedNumbers);
  const fixed = sources.find(source => source.fixedNumbers);
  assert.deepEqual([own.label, own.saveDc, own.attackBonus], ['Wand of Embers', 14, 6], "the character's numbers (INT)");
  assert.deepEqual([fixed.label, fixed.saveDc, fixed.attackBonus], ['Wand of Embers (DC 15, +7)', 15, 7]);
  assert.deepEqual(own.alwaysPrepared, ['Burning Hands', 'Fire Bolt']);

  const context = rules.deriveVitalsContext({ species: 'Human', sheetData: sheet, classRows: classes });
  const itemResources = context.resources.filter(resource => resource.item).map(resource => [resource.name, resource.max, resource.recovery]);
  assert.deepEqual(itemResources, [['Charges (Wand of Embers)', 7, 'long'], ['Burning Hands (Wand of Embers)', 2, 'short']]);

  // Fireball at level 4 for 3 charges; twice leaves 1, a third is refused.
  const cast = db.castCharacterSpell({ ...who, request: { source: fixed.key, spell: 'Fireball', free: true } });
  assert.equal(cast.slotLevel, 4);
  assert.equal(sheetOf(id).resourcesUsed[`itemCharges:${wand.uid}`], 3);
  db.castCharacterSpell({ ...who, request: { source: fixed.key, spell: 'Fireball', free: true } });
  assert.throws(() => db.castCharacterSpell({ ...who, request: { source: fixed.key, spell: 'Fireball', free: true } }), /only 1 left/);
  assert.throws(() => db.castCharacterSpell({ ...who, request: { source: fixed.key, spell: 'Fireball', slotLevel: 3 } }), /without a spell slot/);
  db.castCharacterSpell({ ...who, request: { source: own.key, spell: 'Burning Hands', free: true } });
  assert.equal(sheetOf(id).resourcesUsed[`itemSpell:${wand.spells[1].id}`], 1);
  db.castCharacterSpell({ ...who, request: { source: own.key, spell: 'Fire Bolt' } });

  // Taking the spells away forgets their uses and charges.
  db.changeCharacterInventory({ ...who, action: 'setSpells', params: { index: 0, name: 'Wand of Embers', charges: null, spells: [] } });
  const after = sheetOf(id);
  assert.ok(!Object.keys(after.resourcesUsed || {}).some(key => key.startsWith('item')));
  assert.equal(after.inventory[0].uid, undefined);
});

test('a property that rolls: an attack, a save DC and damage, on the sheet and in the dice', () => {
  const id = makeCharacter('Torvald', { abilities: abilities({ con: 16 }), inventory: [{ name: 'Dragon Mask', quantity: 1, source: 'custom' }] });
  const who = { id, player_id: player, is_admin: false };
  assert.throws(() => rules.validateItemProperties([{ name: 'Breath', roll: { damage: [{ dice: 'lots', type: 'Fire' }] } }]), /2d6/);
  assert.throws(() => rules.validateItemProperties([{ name: 'Breath', roll: { save: { mode: 'fixed', dc: 13 } } }]), /which saving throw/);
  const result = db.changeCharacterInventory({
    ...who, action: 'setProperties', params: {
      index: 0, name: 'Dragon Mask', properties: [
        { name: 'Fire Breath', text: '15-foot cone.', uses: { max: 1, recovery: 'short' }, roll: { save: { ability: 'dex', mode: 'own', from: 'con' }, damage: [{ dice: '2d6', type: 'Fire' }, { dice: '1d4', type: 'Poison' }] } },
        { name: 'Bite', roll: { attack: { mode: 'fixed', bonus: 5 }, damage: [{ dice: '1d6+2', type: 'Piercing' }], healing: null } }
      ]
    }
  });
  const [breath, bite] = result.inventory.items[0].properties;
  assert.equal(breath.rollText, 'DC 14 Dexterity save · 2d6 Fire + 1d4 Poison', '8 + PB 3 + CON 3');
  assert.equal(bite.rollText, 'Attack +5 · 1d6+2 Piercing');

  const ids = db.rollBreakdowns({ characterId: id, user: { id: player, role: 'player' } }).filter(option => option.id.startsWith('itemProp:'));
  assert.deepEqual(ids.map(option => [option.id.split(':')[2], option.formula]), [['damage', '2d6+1d4'], ['attack', '1d20+5'], ['damage', '1d6+2']]);
  const rolled = db.rollForCharacter({ characterId: id, user: { id: player, role: 'player' }, request: { roll: `itemProp:${breath.id}:damage` } });
  assert.ok(rolled.total >= 3 && rolled.total <= 16);
});
