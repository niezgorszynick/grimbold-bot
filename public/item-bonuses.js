// public/item-bonuses.js — The fields for one custom bonus on an item: what it
// applies to, and what it does there. Used by the character sheet
// (character-inventory.js) and the Master Catalog's form (catalog.js). The
// server checks the same pairs (rules/itemBonuses.js).
//
// window.itemBonusFields(targets, start) → { element, value() }. targets:
// rules.itemBonusTargets(); start: a saved { target, kind, value }, or nothing.

'use strict';

(function () {
  const ABILITY_NAME = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
  const KIND_LABELS = { bonus: 'Bonus', advantage: 'Advantage', disadvantage: 'Disadvantage', set: 'Becomes', resistance: 'Resistance', immunity: 'Immunity', vulnerability: 'Vulnerability' };
  function kindsFor(target) {
    const type = target.split(':')[0];
    if (['ac', 'spellAttack', 'spellDc', 'spellHealing', 'beastAttack', 'beastDamage'].includes(target)) return ['bonus'];
    if (type === 'score') return ['bonus', 'set'];
    if (type === 'damage') return ['resistance', 'immunity', 'vulnerability'];
    if (type === 'condition') return ['immunity'];
    return ['bonus', 'advantage', 'disadvantage'];
  }

  window.itemBonusFields = function (targets, start) {
    const { skills = [], abilities = [], damageTypes = [], conditions = [] } = targets || {};
    const target = document.createElement('select');
    target.setAttribute('aria-label', 'Applies to');
    const group = (label, entries) => {
      const node = document.createElement('optgroup');
      node.label = label;
      entries.forEach(([value, text]) => node.append(new Option(text, value)));
      target.append(node);
    };
    group('Skills', skills.map(skill => ['skill:' + skill, skill + ' checks']));
    group('Ability checks', abilities.map(ability => ['check:' + ability, ABILITY_NAME[ability] + ' checks']));
    group('Saving throws', abilities.map(ability => ['save:' + ability, ABILITY_NAME[ability] + ' saves']));
    group('Other rolls', [['checks', 'All ability checks'], ['saves', 'All saving throws'], ['initiative', 'Initiative']]);
    group('Armor Class and spells', [['ac', 'Armor Class'], ['spellAttack', 'Spell attacks'], ['spellDc', 'Spell save DC'], ['spellHealing', 'Healing spells']]);
    group('Wild Shape (only in beast form)', [['beastAttack', 'Beast form attack rolls'], ['beastDamage', 'Beast form attack damage']]);
    group('Ability scores', abilities.map(ability => ['score:' + ability, ABILITY_NAME[ability] + ' score']));
    group('Damage', damageTypes.map(type => ['damage:' + type, type + ' damage']));
    group('Conditions', conditions.map(condition => ['condition:' + condition, condition]));

    const kind = document.createElement('select');
    kind.setAttribute('aria-label', 'Effect');
    const amount = document.createElement('input');
    amount.className = 'inventory-qty';
    amount.setAttribute('aria-label', 'Bonus amount');
    amount.type = 'number';
    amount.value = '1';

    // "Becomes" a score: 1–30 (Gauntlets of Ogre Power: 19); bonuses -10…10;
    // healing spells take dice too.
    const sync = () => {
      const dice = target.value === 'spellHealing';
      const set = kind.value === 'set';
      amount.hidden = !['bonus', 'set'].includes(kind.value);
      if (dice && amount.type !== 'text') {
        amount.type = 'text';
        amount.value = '1d4';
      } else if (!dice && amount.type !== 'number') {
        amount.type = 'number';
        amount.value = '1';
      }
      amount.title = dice ? 'Dice such as 1d4 or 1d4+1, or a number' : '';
      if (dice) { amount.maxLength = 8; return; }
      amount.removeAttribute('maxlength');
      amount.min = set ? '1' : '-10';
      amount.max = set ? '30' : '10';
      if (set && Number(amount.value) < 3) amount.value = '19';
      if (!set && Number(amount.value) > 10) amount.value = '1';
    };
    const syncKinds = () => {
      const kept = kind.value;
      kind.replaceChildren(...kindsFor(target.value).map(value => new Option(KIND_LABELS[value], value)));
      if ([...kind.options].some(option => option.value === kept)) kind.value = kept;
      sync();
    };
    target.addEventListener('change', syncKinds);
    kind.addEventListener('change', sync);
    if (start) target.value = start.target;
    syncKinds();
    if (start) {
      kind.value = start.kind;
      sync();
      if (start.value !== undefined) amount.value = start.value;
    }

    const element = document.createElement('div');
    element.className = 'vitals-actions item-bonus-fields';
    element.append(target, kind, amount);
    return {
      element,
      value: () => ({ target: target.value, kind: kind.value, value: amount.type === 'text' ? amount.value.trim() : Number(amount.value) || 0 })
    };
  };
})();
