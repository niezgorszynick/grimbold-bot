// public/adventure-table.js — The live table of a running adventure: one card
// per party member (HP, AC, slots, saves, ...), refreshed every few seconds so
// changes players make on their sheets show up. The adventure's DM (and
// admins) put the party together and finish the adventure here.

(function () {
  const root = document.getElementById('adventure-table');
  if (!root) return;
  const adventureId = Number(root.dataset.adventureId);
  const viewerIsAdmin = root.dataset.isAdmin === 'true';
  // Changes arrive at once over /live; this poll is only a safety net.
  const REFRESH_MS = 60000;
  const ABILITIES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else if (key === 'onclick') node.addEventListener('click', value);
      else node.setAttribute(key, value === true ? '' : value);
    });
    [].concat(children || []).forEach(child => {
      if (child === null || child === undefined || child === false) return;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    });
    return node;
  }
  const signed = n => (n === null || n === undefined ? '—' : (n >= 0 ? '+' : '') + n);
  const button = (text, onclick, className = 'btn btn-small', extra = {}) => el('button', Object.assign({ type: 'button', className, text, onclick }, extra));

  let data = null;
  let message = '';
  let isError = false;
  let updatedAt = null;
  let finishing = false;
  let live = false;

  async function api(path, body) {
    const response = await fetch('/api/adventures/' + adventureId + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load the adventure.');
    return result;
  }

  async function load() {
    try {
      data = await api('/table');
      updatedAt = new Date();
      if (isError && /load/.test(message)) message = '';
    } catch (error) {
      if (!data) {
        root.replaceChildren(el('p', { className: 'alert red', text: error.message === 'Forbidden.' ? 'Only the DM, admins and players in the party can see this adventure.' : error.message }));
        return;
      }
      message = 'Could not refresh: ' + error.message;
      isError = true;
    }
    render();
  }

  async function act(path, body, success) {
    try {
      const result = await api(path, body);
      // A whole table, not the finish's reply (its party is a number).
      if (result && Array.isArray(result.party)) data = result;
      message = typeof success === 'function' ? success(result) : (success || '');
      isError = false;
      return result;
    } catch (error) {
      message = error.message;
      isError = true;
      return null;
    } finally {
      render();
    }
  }

  // ─── One party member ──────────────────────────────────────────────────────
  function hpBlock(hp) {
    if (!hp) return el('p', { className: 'muted small', text: 'Hit Points unknown' });
    const ratio = hp.max ? Math.max(0, Math.min(1, hp.current / hp.max)) : 0;
    const state = hp.current === 0 ? 'down' : ratio <= 0.5 ? 'hurt' : 'ok';
    const tags = [];
    if (hp.temp) tags.push(el('span', { className: 'tag', text: '+' + hp.temp + ' temp' }));
    if (hp.current === 0) {
      tags.push(el('span', { className: 'tag red', text: hp.stable ? 'Stable' : 'Down' }));
      if (!hp.stable && hp.deathSaves) {
        tags.push(el('span', { className: 'muted small', text: 'Death saves ✔' + hp.deathSaves.successes + ' ✖' + hp.deathSaves.failures }));
      }
    }
    return el('div', { className: 'party-hp' }, [
      el('div', { className: 'party-hp-numbers' }, [
        el('span', { className: 'roster-hp roster-hp-' + state + ' party-hp-current', text: String(hp.current) }),
        el('span', { className: 'muted', text: ' / ' + hp.max + ' HP' }), ' ', ...tags
      ]),
      el('div', { className: 'vitals-bar' }, el('span', { style: 'width:' + Math.round(ratio * 100) + '%; background:' + (state === 'ok' ? '#23a55a' : state === 'hurt' ? '#f0b232' : '#f23f43') }))
    ]);
  }

  // roll: a roll id (public/dice.js), clickable for those who run the adventure
  // and, on their own character's card, for its player (rollingFor: that card).
  let rollingFor = null;
  const canRollFor = () => data.canManage || Boolean(rollingFor && rollingFor.playerId === data.viewerId);
  function stat(label, value, title, roll) {
    const rollable = roll && canRollFor();
    return el('div', { className: 'party-stat' + (rollable ? ' is-rollable' : ''), title: rollable ? title + ' — click to roll' : title, 'data-roll': rollable ? roll : null },
      [el('span', { text: label }), el('strong', { text: value === null || value === undefined ? '—' : String(value) })]);
  }
  const rollIf = (roll, text, title) => (canRollFor()
    ? el('button', { type: 'button', className: 'roll-link', 'data-roll': roll, title, text })
    : document.createTextNode(text));

  function slotsLine(member) {
    const parts = member.spellSlots.map(slot => {
      const left = slot.total - slot.spent;
      return el('span', { className: 'party-slot' + (left === 0 ? ' is-empty' : ''), title: 'Level ' + slot.level + ': ' + left + ' of ' + slot.total + ' left' }, [
        el('small', { text: 'L' + slot.level + ' ' }), '●'.repeat(left) + '○'.repeat(slot.spent)
      ]);
    });
    if (member.pact) {
      const left = member.pact.count - member.pact.spent;
      parts.push(el('span', { className: 'party-slot' + (left === 0 ? ' is-empty' : ''), title: 'Pact Magic, level ' + member.pact.slotLevel + ' slots' }, [
        el('small', { text: 'Pact L' + member.pact.slotLevel + ' ' }), '●'.repeat(left) + '○'.repeat(member.pact.spent)
      ]));
    }
    return parts.length ? el('div', { className: 'party-line' }, [el('span', { className: 'party-label', text: 'Slots' }), ...parts]) : null;
  }

  // DM: damage, healing and temporary HP for a party member, through the same
  // route as the character sheet (so the sheet shows it too).
  const HP_EVENTS = {
    droppedToZero: 'drops to 0 HP: unconscious and dying.',
    instantDeath: 'dies outright from massive damage.',
    dead: 'has died.',
    revived: 'is back on their feet.',
    wildShapeEnded: 'is back in their true form.',
    starryFormEnded: 'leaves their Starry Form.'
  };
  async function changeHp(member, action, params) {
    try {
      const response = await fetch('/api/characters/' + member.id + '/vitals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ action }, params))
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not change Hit Points.');
      const parts = action === 'inspiration'
        ? [member.name + (params.on ? ' gains Heroic Inspiration.' : ' no longer has Heroic Inspiration.')]
        : action === 'revertWildShape' || action === 'dismissStarryForm'
          ? []
          : [member.name + ' ' + { damage: 'takes ' + params.amount + ' damage', heal: 'heals ' + params.amount + ' HP', tempHp: 'gains ' + params.amount + ' temporary HP' }[action] +
          ': ' + result.vitals.hpCurrent + ' / ' + result.vitals.hpMax + ' HP.'];
      (result.events || []).forEach(event => { if (HP_EVENTS[event]) parts.push(member.name + ' ' + HP_EVENTS[event]); });
      if (result.concentration) {
        parts.push(result.concentration.ended
          ? 'Concentration on ' + result.concentration.spell + ' ended.'
          : 'Concentration save for ' + result.concentration.spell + ': DC ' + result.concentration.dc + (' (waiting on the character sheet).'));
      }
      message = parts.join(' ');
      isError = false;
    } catch (error) {
      message = member.name + ': ' + error.message;
      isError = true;
    }
    await load();
  }

  function hpActions(member) {
    const amount = el('input', { type: 'number', min: '1', max: '10000', inputmode: 'numeric', placeholder: 'HP', 'aria-label': 'Amount for ' + member.name });
    const read = () => {
      const value = Number(amount.value);
      if (Number.isInteger(value) && value > 0) return value;
      message = 'Enter a positive whole number for ' + member.name + ' first.';
      isError = true;
      render();
      return null;
    };
    amount.addEventListener('keydown', event => {
      if (event.key === 'Enter') { const value = read(); if (value !== null) changeHp(member, 'damage', { amount: value }); }
    });
    return el('div', { className: 'party-hp-actions' }, [
      amount,
      button('Damage', () => { const value = read(); if (value !== null) changeHp(member, 'damage', { amount: value }); }, 'btn btn-small btn-red'),
      button('Heal', () => { const value = read(); if (value !== null) changeHp(member, 'heal', { amount: value }); }, 'btn btn-small btn-green'),
      button('Temp HP', () => { const value = read(); if (value !== null) changeHp(member, 'tempHp', { amount: value }); }),
      // The DM awards Heroic Inspiration (or takes it back).
      button(member.heroicInspiration ? '★ Inspired' : '☆ Inspire', () => changeHp(member, 'inspiration', { on: !member.heroicInspiration }),
        'btn btn-small' + (member.heroicInspiration ? ' btn-gold' : ''), { title: member.heroicInspiration ? 'Take Heroic Inspiration back' : 'Give Heroic Inspiration' })
    ]);
  }

  // Resistances (and immunities), creature type and senses, in one short line.
  // A conditional one shows its condition, faded unless it's on now.
  function defensesLine(defenses) {
    const shown = (defenses || []).filter(item => ['type', 'resistance', 'immunity', 'vulnerability', 'condition', 'sense'].includes(item.kind));
    if (!shown.length) return null;
    const prefix = { type: '', resistance: 'Resist ', immunity: 'Immune ', vulnerability: 'Vulnerable ', condition: 'Immune ', sense: '' };
    return el('p', { className: 'small party-defenses', title: 'Defenses' }, ['🛡 ', ...shown.flatMap((item, index) => [
      index ? ' · ' : '',
      el('span', {
        className: item.when && !item.active ? 'muted' : null,
        title: item.source + (item.when ? ' — ' + item.when : ''),
        text: prefix[item.kind] + item.text + (item.when ? ' (' + item.when + ')' : '')
      })
    ])]);
  }

  // compact: the party shows one line per member (compactView 'party'); a
  // member opened from their line gets the full card.
  function memberCard(member, compact = false) {
    rollingFor = member;
    try {
      return compact && !expandedMembers.has(member.id) ? memberLine(member) : memberCardFor(member, compact);
    } finally {
      rollingFor = null;
    }
  }

  // One line: initiative, name, HP, AC, a waiting Concentration save, and the
  // DM's damage and healing. The name opens the full card.
  function memberLine(member) {
    const fighter = runningCombatants().find(combatant => combatant.characterId === member.id);
    const hp = member.hp;
    const ratio = hp && hp.max ? Math.max(0, Math.min(1, hp.current / hp.max)) : 0;
    const state = !hp ? 'ok' : hp.current === 0 ? 'down' : ratio <= 0.5 ? 'hurt' : 'ok';
    const initiative = fighter && secretsOpen()
      ? partyInitiativeInput(fighter)
      : canRollFor()
        ? el('button', { type: 'button', className: 'roll-link encounter-row-init', 'data-roll': 'initiative', title: 'Roll initiative (' + signed(member.initiative) + ')', text: fighter && fighter.initiative !== null && fighter.initiative !== undefined ? String(fighter.initiative) : '🎲 ' + signed(member.initiative) })
        : el('span', { className: 'encounter-row-init muted', text: fighter && fighter.initiative !== null && fighter.initiative !== undefined ? String(fighter.initiative) : signed(member.initiative) });
    return el('article', {
      className: 'encounter-row party-row' + (hp && hp.current === 0 ? ' is-down' : '') + (fighter ? ' in-encounter' : ''),
      'data-roll-character': canRollFor() ? String(member.id) : null
    }, [
      initiative,
      el('button', {
        type: 'button', className: 'encounter-row-name', title: 'Open the full card',
        onclick: () => { expandedMembers.add(member.id); render(); }
      }, ['▸ ', el('strong', { text: member.name }), el('span', { className: 'muted small', text: ' ' + member.player })]),
      hp ? el('span', { className: 'encounter-row-hp', title: hp.current + ' / ' + hp.max + ' HP' + (hp.temp ? ' (+' + hp.temp + ' temp)' : '') }, [
        el('span', { className: 'roster-hp roster-hp-' + state, text: String(hp.current) }),
        el('span', { className: 'muted small', text: '/' + hp.max + (hp.temp ? ' +' + hp.temp : '') }),
        el('span', { className: 'vitals-bar' }, el('span', { style: 'width:' + Math.round(ratio * 100) + '%; background:' + (state === 'ok' ? '#23a55a' : state === 'hurt' ? '#f0b232' : '#f23f43') }))
      ]) : el('span', { className: 'muted small', text: 'HP ?' }),
      el('span', { className: 'encounter-row-ac', title: 'Armor Class', text: 'AC ' + (member.armorClass ?? '—') }),
      member.status !== 'alive' ? el('span', { className: 'tag red', text: 'Dead' }) : null,
      member.concentrationSave ? el('span', { className: 'tag red' }, [
        '⚠ Conc. DC ' + member.concentrationSave + ' ',
        canRollFor() ? el('button', { type: 'button', className: 'roll-link', 'data-roll': 'concentration', title: 'Roll the Constitution save', text: '🎲' }) : null
      ]) : member.concentration ? el('span', { className: 'tag gold', title: 'Concentrating', text: '◎ ' + member.concentration }) : null,
      trackerTags({ characterId: member.id }),
      data.canManage && data.adventure.status === 'active' && hp && member.status === 'alive' ? hpActions(member) : null
    ]);
  }

  // A party member's familiar, under them: HP, AC, initiative (rolled from the
  // owner's dice: its own row in the fight), and the DM's HP buttons.
  async function changeFamiliar(member, payload, success) {
    try {
      const response = await fetch('/api/characters/' + member.id + '/familiar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not change the familiar.');
      const familiar = result.familiar;
      message = (result.events || []).includes('vanished')
        ? familiar.name + ' drops to 0 HP and disappears.'
        : success + (familiar.hp ? ' ' + familiar.name + ': ' + familiar.hp.current + ' / ' + familiar.hp.max + ' HP.' : '');
      isError = false;
    } catch (error) {
      message = member.name + "'s familiar: " + error.message;
      isError = true;
    }
    await load();
  }

  function familiarLine(member) {
    const familiar = member.familiar;
    if (!familiar) return null;
    const hp = familiar.hp;
    const here = familiar.status === 'active';
    const fighter = runningCombatants().find(combatant => combatant.companionId === familiar.id);
    const running = runningEncounter();
    const manage = data.canManage && data.adventure.status === 'active';
    let actions = null;
    if (manage && here) {
      const amount = el('input', { type: 'number', min: '1', max: '1000', inputmode: 'numeric', placeholder: 'HP', 'aria-label': 'Amount for ' + familiar.name });
      const change = action => {
        const value = Number(amount.value);
        if (!Number.isInteger(value) || value <= 0) { message = 'Enter a positive whole number for ' + familiar.name + ' first.'; isError = true; render(); return; }
        changeFamiliar(member, { action, amount: value }, familiar.name + ' ' + { damage: 'takes ' + value + ' damage.', heal: 'heals ' + value + ' HP.', tempHp: 'gains ' + value + ' temporary HP.' }[action]);
      };
      amount.addEventListener('keydown', event => { if (event.key === 'Enter') change('damage'); });
      actions = el('div', { className: 'party-hp-actions' }, [
        amount,
        button('Damage', () => change('damage'), 'btn btn-small btn-red'),
        button('Heal', () => change('heal'), 'btn btn-small btn-green'),
        button('Temp HP', () => change('tempHp'))
      ]);
    }
    return el('div', { className: 'party-familiar' + (fighter ? ' in-encounter' : '') }, [
      el('div', {}, [
        el('strong', { text: '🐾 ' + familiar.name }),
        el('span', { className: 'muted small', text: ' ' + (familiar.name !== familiar.form ? familiar.form + ', ' : '') + familiar.creatureType + (familiar.isSteed ? ' steed' : ' familiar') }),
        here ? null : el('span', { className: 'tag', text: 'dismissed' })
      ]),
      here ? el('div', { className: 'party-stats' }, [
        stat('HP', hp.current + '/' + hp.max + (hp.temp ? ' +' + hp.temp : ''), 'Hit Points'),
        stat('AC', familiar.armorClass, 'Armor Class'),
        stat('Init', fighter && fighter.initiative !== null && fighter.initiative !== undefined ? String(fighter.initiative) : signed(familiar.initiative), familiar.isSteed ? "Shares its rider's initiative" : 'Its own initiative (rolling it puts it in the fight)', familiar.isSteed ? undefined : 'familiar:initiative'),
        stat('Speed', familiar.speed.split(',')[0]),
        stat('PP', familiar.passivePerception, 'Passive Perception')
      ]) : null,
      actions,
      manage && here && running && !fighter && secretsOpen()
        ? button('⚔ Add ' + familiar.name + ' to the fight', () => act('/encounters/' + running.id + '/add', { familiarOf: member.id }, familiar.name + ' joins ' + running.name + '.'), 'btn btn-small btn-red')
        : null
    ]);
  }

  function memberCardFor(member, compact = false) {
    const classes = member.classes.map(row => row.className + ' ' + row.level + (row.subclassName ? ' (' + row.subclassName + ')' : '')).join(' / ');
    const flags = [];
    if (member.status !== 'alive') flags.push(el('span', { className: 'tag red', text: 'Dead' }));
    if (member.concentration) flags.push(el('span', { className: 'tag gold', text: 'Concentrating: ' + member.concentration }));
    // A Concentration save waiting after damage: rollable here (the card carries data-roll-character).
    if (member.concentrationSave) {
      flags.push(el('span', { className: 'tag red' }, [
        '⚠ Concentration save DC ' + member.concentrationSave + ' ',
        canRollFor() ? el('button', { type: 'button', className: 'roll-link', 'data-roll': 'concentration', title: 'Roll the Constitution save', text: '🎲 Roll' }) : null
      ]));
    }
    if (member.exhaustion) flags.push(el('span', { className: 'tag red', text: 'Exhaustion ' + member.exhaustion }));
    if (member.heroicInspiration) flags.push(el('span', { className: 'tag gold', text: '★ Heroic Inspiration' }));
    if (member.starryForm) {
      flags.push(el('span', { className: 'tag gold' }, [
        '✨ Starry Form: ' + member.starryForm,
        data.canManage && data.adventure.status === 'active'
          ? button('End', () => changeHp(member, 'dismissStarryForm', {}), 'link-button small', { title: 'End the Starry Form (e.g. Incapacitated)' })
          : null
      ]));
    }
    if (member.cosmicOmen) {
      flags.push(el('span', { className: 'tag', title: 'Reaction: roll 1d6 and ' + (member.cosmicOmen === 'weal' ? 'add it to' : 'subtract it from') + ' a D20 Test of a creature within 30 ft.' }, [
        'Cosmic Omen: ' + (member.cosmicOmen === 'weal' ? 'Weal (+1d6)' : 'Woe (−1d6)') + ' ',
        rollIf('omen:d6', '🎲', 'Roll the omen d6')
      ]));
    }
    if (member.wildShape) {
      flags.push(el('span', { className: 'tag green' }, [
        '🐾 Wild Shape: ' + member.wildShape.name,
        data.canManage && data.adventure.status === 'active'
          ? button('Revert', () => changeHp(member, 'revertWildShape', {}), 'link-button small', { title: 'End the Wild Shape (e.g. Incapacitated)' })
          : null
      ]));
    }
    const remove = data.canManage && data.adventure.status === 'active'
      ? button('✕', () => {
        if (window.confirm('Take ' + member.name + ' out of the party?')) act('/party', { characterId: member.id, inParty: false }, member.name + ' left the party.');
      }, 'btn btn-small btn-secondary party-remove', { title: 'Remove from party', 'aria-label': 'Remove ' + member.name + ' from the party' })
      : null;
    const nameNode = viewerIsAdmin
      ? el('a', { className: 'roster-name', href: '/admin?tab=character-sheet&edit_char=' + member.id, target: '_blank', rel: 'noopener', text: member.name })
      : el('strong', { text: member.name });
    const casting = member.spellcasting.map(source => source.label + ' DC ' + source.saveDc + ' · ' + signed(source.attackBonus));
    // In the running fight: outlined like the creatures; the DM sets their initiative here.
    const fighter = runningCombatants().find(combatant => combatant.characterId === member.id);
    return el('article', { className: 'party-card' + (member.hp && member.hp.current === 0 ? ' is-down' : '') + (fighter ? ' in-encounter' : ''), 'data-roll-character': canRollFor() ? String(member.id) : null }, [
      el('header', { className: 'party-card-header' }, [
        fighter && secretsOpen() ? partyInitiativeInput(fighter) : null,
        fighter && !secretsOpen() ? el('span', { className: 'tag red', title: 'In the fight', text: '⚔' }) : null,
        member.portraitUrl ? el('img', { className: 'party-portrait', src: member.portraitUrl, alt: '', loading: 'lazy' }) : null,
        el('div', { className: 'party-card-title' }, [nameNode, el('div', { className: 'muted small', text: member.player + ' · ' + (member.species || '') + ' · ' + classes })]),
        compact ? button('▴', () => { expandedMembers.delete(member.id); render(); }, 'btn btn-small btn-secondary', { title: 'Back to one line', 'aria-label': 'Fold ' + member.name }) : null,
        remove
      ]),
      fightActions(member, fighter),
      hpBlock(member.hp),
      data.canManage && data.adventure.status === 'active' && member.hp && member.status === 'alive' ? hpActions(member) : null,
      defensesLine(member.defenses),
      el('div', { className: 'party-stats' }, [
        stat('AC', member.armorClass, 'Armor Class'),
        stat('Init', signed(member.initiative), 'Initiative', 'initiative'),
        stat('Speed', member.speed),
        stat('PP', member.passivePerception, 'Passive Perception', 'skill:Perception'),
        stat('Prof', signed(member.proficiencyBonus), 'Proficiency Bonus')
      ]),
      flags.length ? el('div', { className: 'party-flags' }, flags) : null,
      familiarLine(member),
      member.pet ? el('div', { className: 'party-familiar party-pet', title: member.pet.description || null }, [
        el('strong', { text: '🐾 ' + member.pet.name }),
        el('span', { className: 'muted small', text: (member.pet.creature && member.pet.creature !== member.pet.name ? ' ' + member.pet.creature + ',' : '') + ' pet' }),
        member.pet.description ? el('div', { className: 'muted small', text: member.pet.description }) : null
      ]) : null,
      member.saves ? el('div', { className: 'party-line' }, [
        el('span', { className: 'party-label', text: 'Saves' }),
        ...ABILITIES.map(ability => el('span', { className: 'party-save' }, [el('small', { text: ability.toUpperCase() + ' ' }), rollIf('save:' + ability, signed(member.saves[ability]), ability.toUpperCase() + ' save')]))
      ]) : null,
      casting.length ? el('div', { className: 'party-line' }, [el('span', { className: 'party-label', text: 'Spells' }), casting.join(' / ')]) : null,
      slotsLine(member),
      member.resources && member.resources.length ? el('div', { className: 'party-line' }, [
        el('span', { className: 'party-label', text: 'Features' }),
        member.resources.map(resource => resource.name + ' ' + resource.left + '/' + resource.max).join(' · ')
      ]) : null,
      trackerBlock({ characterId: member.id }, member.name),
      member.hitDice.length ? el('div', { className: 'party-line' }, [
        el('span', { className: 'party-label', text: 'Hit Dice' }),
        member.hitDice.map(dice => (dice.total - dice.spent) + '/' + dice.total + ' ' + dice.die).join(', ')
      ]) : null,
      member.attacks.length ? el('div', { className: 'party-line party-attacks' }, [
        el('span', { className: 'party-label', text: 'Attacks' }),
        el('span', {}, member.attacks.map(attack => el('span', { className: 'party-attack' }, [
          el('strong', { text: attack.name }), ' ', rollIf((attack.roll || 'attack:' + attack.index) + ':hit', attack.attackBonus, 'Roll to hit'), ', ',
          rollIf((attack.roll || 'attack:' + attack.index) + ':damage', attack.damage, 'Roll damage')
        ])))
      ]) : null
    ]);
  }

  // ─── Tracked resources (the DM's own notes) ────────────────────────────────
  // Per party member, NPC or monster in a fight: a name, a short comment and, if it counts
  // something, how many are left. The adventure's DM and the Root DM only.
  // trackerForm: the open add/edit form { key, trackerId?, name, comment, current, max },
  // kept here so a reload keeps what was typed.
  let trackerForm = null;
  const trackerKey = target => (target.characterId ? 'c:' + target.characterId : target.combatantId ? 'm:' + target.combatantId : 'n:' + target.npcId);
  const trackersOf = target => (data.trackers || []).filter(tracker => (target.characterId ? tracker.characterId === target.characterId
    : target.combatantId ? tracker.combatantId === target.combatantId : tracker.npcId === target.npcId));
  // A creature in the fight: a monster's own trackers, an NPC's the NPC's.
  const combatantTarget = combatant => (combatant.kind === 'npc' && combatant.npcId ? { npcId: combatant.npcId } : combatant.kind === 'monster' ? { combatantId: combatant.id } : null);
  const trackerCount = tracker => (tracker.current === null && tracker.max === null ? null : (tracker.current ?? 0) + (tracker.max !== null ? '/' + tracker.max : ''));

  function trackerFormNode(target, label) {
    const form = trackerForm;
    const field = (prop, attrs) => {
      const input = el('input', Object.assign({ value: form[prop] === null || form[prop] === undefined ? '' : String(form[prop]) }, attrs));
      input.addEventListener('input', () => { form[prop] = input.value; });
      return input;
    };
    const name = field('name', { type: 'text', maxlength: '60', placeholder: 'Resource, e.g. Legendary Resistance', 'aria-label': 'Resource name for ' + label, className: 'tracker-name-input' });
    const current = field('current', { type: 'number', min: '0', max: '999', inputmode: 'numeric', placeholder: 'Left', 'aria-label': 'How many are left', className: 'tracker-count-input', title: 'How many are left (empty: no count)' });
    const max = field('max', { type: 'number', min: '0', max: '999', inputmode: 'numeric', placeholder: 'Max', 'aria-label': 'Out of how many', className: 'tracker-count-input', title: 'Out of how many (empty: no maximum)' });
    const comment = field('comment', { type: 'text', maxlength: '200', placeholder: 'Short comment (optional)', 'aria-label': 'Comment', className: 'tracker-comment-input' });
    const cancel = () => { trackerForm = null; render(); };
    const node = el('form', { className: 'tracker-form' }, [
      name, el('span', { className: 'tracker-form-count' }, [current, el('span', { className: 'muted', text: '/' }), max]), comment,
      el('span', { className: 'tracker-form-buttons' }, [
        el('button', { type: 'submit', className: 'btn btn-small', text: form.trackerId ? 'Save' : 'Track' }),
        button('Cancel', cancel, 'btn btn-small btn-secondary')
      ])
    ]);
    node.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); });
    node.addEventListener('submit', async event => {
      event.preventDefault();
      if (!String(form.name || '').trim()) { message = 'Give the resource a name first.'; isError = true; render(); return; }
      const body = { name: form.name, comment: form.comment, current: form.current, max: form.max };
      const result = form.trackerId
        ? await act('/trackers/' + form.trackerId, body, 'Saved ' + form.name.trim() + ' for ' + label + '.')
        : await act('/trackers', Object.assign(body, target), 'Tracking ' + form.name.trim() + ' for ' + label + '.');
      if (result && trackerForm === form) { trackerForm = null; render(); }
    });
    if (form.focus) {
      form.focus = false;
      setTimeout(() => name.focus(), 0);
    }
    return node;
  }

  function trackerRow(tracker, target, label) {
    const manage = secretsOpen();
    const count = trackerCount(tracker);
    const step = by => act('/trackers/' + tracker.id, { step: by }, result => {
      const after = (result.trackers || []).find(row => row.id === tracker.id);
      return after ? label + ': ' + after.name + ' ' + trackerCount(after) + '.' : '';
    });
    return el('li', { className: 'tracker' }, [
      el('strong', { text: tracker.name }),
      count !== null ? el('span', { className: 'tracker-count' }, [
        manage ? button('−', () => step(-1), 'btn btn-small btn-secondary', { title: 'One fewer', 'aria-label': 'One fewer ' + tracker.name, disabled: tracker.current === 0 }) : null,
        el('span', { className: 'tag' + (tracker.current === 0 ? ' red' : ''), text: count }),
        manage ? button('+', () => step(1), 'btn btn-small btn-secondary', { title: 'One more', 'aria-label': 'One more ' + tracker.name, disabled: tracker.max !== null && tracker.current >= tracker.max }) : null
      ]) : null,
      tracker.comment ? el('span', { className: 'muted small tracker-comment', text: tracker.comment }) : null,
      manage ? el('span', { className: 'tracker-actions' }, [
        button('✎', () => {
          trackerForm = { key: trackerKey(target), trackerId: tracker.id, name: tracker.name, comment: tracker.comment, current: tracker.current, max: tracker.max, focus: true };
          render();
        }, 'link-button small', { title: 'Edit', 'aria-label': 'Edit ' + tracker.name }),
        button('✕', () => {
          if (window.confirm('Stop tracking ' + tracker.name + ' for ' + label + '?')) act('/trackers/' + tracker.id + '/delete', {}, 'Stopped tracking ' + tracker.name + ' for ' + label + '.');
        }, 'link-button small', { title: 'Stop tracking', 'aria-label': 'Stop tracking ' + tracker.name })
      ]) : null
    ]);
  }

  // target: { characterId }, { npcId } or { combatantId }; label: whose they are.
  function trackerBlock(target, label) {
    if (!target || !data.canSeeSecrets) return null;
    const manage = secretsOpen();
    const list = trackersOf(target);
    if (!list.length && !manage) return null;
    const key = trackerKey(target);
    const formHere = manage && trackerForm && trackerForm.key === key;
    return el('div', { className: 'party-trackers' }, [
      el('div', { className: 'party-trackers-head' }, [
        el('span', { className: 'party-label', text: '📌 Tracked' }),
        el('span', { className: 'muted small', title: "Only this adventure's DM and the Root DM see these", text: 'DM only' }),
        manage && !formHere ? button('+ Track', () => {
          trackerForm = { key, name: '', comment: '', current: '', max: '', focus: true };
          render();
        }, 'link-button small', { title: 'Track a resource for ' + label }) : null
      ]),
      list.length ? el('ul', { className: 'tracker-list' }, list.map(tracker => (formHere && trackerForm.trackerId === tracker.id
        ? el('li', {}, trackerFormNode(target, label))
        : trackerRow(tracker, target, label)))) : null,
      formHere && !trackerForm.trackerId ? trackerFormNode(target, label) : null
    ]);
  }

  // On one-line rows: just the names and counts (the full card edits them).
  function trackerTags(target) {
    if (!target || !data.canSeeSecrets) return null;
    const list = trackersOf(target);
    if (!list.length) return null;
    return el('span', { className: 'tracker-tags' }, list.map(tracker => el('span', {
      className: 'tag' + (tracker.current === 0 ? ' red' : ''),
      title: tracker.name + (tracker.comment ? ': ' + tracker.comment : '') + ' (DM only)',
      text: '📌 ' + tracker.name + (trackerCount(tracker) !== null ? ' ' + trackerCount(tracker) : '')
    })));
  }

  // ─── Managing the adventure ────────────────────────────────────────────────
  function partyPicker() {
    const select = el('select', { 'aria-label': 'Character to add to the party' });
    select.add(new Option('Add a character to the party…', ''));
    const byPlayer = new Map();
    data.candidates.forEach(candidate => {
      if (!byPlayer.has(candidate.player)) byPlayer.set(candidate.player, []);
      byPlayer.get(candidate.player).push(candidate);
    });
    byPlayer.forEach((characters, player) => {
      const group = el('optgroup', { label: player });
      characters.forEach(candidate => group.append(new Option(candidate.name + ' (Lvl ' + candidate.level + ' ' + candidate.class + ')', String(candidate.id))));
      select.append(group);
    });
    select.addEventListener('change', () => {
      if (!select.value) return;
      const chosen = data.candidates.find(candidate => String(candidate.id) === select.value);
      act('/party', { characterId: Number(select.value), inParty: true }, (chosen ? chosen.name : 'Character') + ' joined the party.');
    });
    return select;
  }

  // ─── Notable NPCs on the table ─────────────────────────────────────────────
  function npcPicker() {
    const select = el('select', { 'aria-label': 'NPC to add to the adventure' });
    select.add(new Option('Add a notable NPC…', ''));
    data.npcCandidates.forEach(npc => select.add(new Option(npc.name + (npc.affiliation ? ' (' + npc.affiliation + ')' : '') + (npc.reservedBy ? ' 🔒 reserved by ' + npc.reservedBy : ''), String(npc.id))));
    select.addEventListener('change', () => {
      if (!select.value) return;
      const chosen = data.npcCandidates.find(npc => String(npc.id) === select.value);
      // Reserved: the owning DM has long-term plans for this NPC.
      if (chosen && chosen.reservedBy && !window.confirm(chosen.name + ' is reserved by ' + chosen.reservedBy + ', who has long-term plans for them. Check with them first. Add ' + chosen.name + ' anyway?')) {
        select.value = '';
        return;
      }
      act('/npcs', { npcId: Number(select.value), inAdventure: true, hidden: addHidden }, (chosen ? chosen.name : 'NPC') + (addHidden ? ' joined the table, hidden from the party.' : ' joined the table.'));
    });
    return select;
  }

  async function changeNpcHp(npc, action, amount) {
    try {
      const result = await api('/npcs/' + npc.id + '/hp', { action, amount });
      const verb = { damage: 'takes ' + amount + ' damage', heal: 'heals ' + amount + ' HP', tempHp: 'gains ' + amount + ' temporary HP' }[action];
      message = npc.name + ' ' + verb + ': ' + result.npc.hpCurrent + ' / ' + result.npc.hpMax + ' HP.' + (result.npc.hpCurrent === 0 ? ' ' + npc.name + ' is down.' : '');
      isError = false;
    } catch (error) {
      message = npc.name + ': ' + error.message;
      isError = true;
    }
    await load();
  }

  // NPC stats, HP and hidden NPCs: the adventure's DM (and the Root DM) only.
  const secretsOpen = () => data.canSeeSecrets && data.adventure.status === 'active';
  let addHidden = false;

  function npcCard(npc) {
    const manage = secretsOpen();
    const stats = npc.stats;
    const hp = stats && Number.isInteger(stats.hpMax)
      ? { current: Number.isInteger(stats.hpCurrent) ? stats.hpCurrent : stats.hpMax, max: stats.hpMax, temp: stats.hpTemp }
      : null;
    let actions = null;
    if (manage && hp) {
      const amount = el('input', { type: 'number', min: '1', max: '10000', inputmode: 'numeric', placeholder: 'HP', 'aria-label': 'Amount for ' + npc.name });
      const read = () => {
        const value = Number(amount.value);
        if (Number.isInteger(value) && value > 0) return value;
        message = 'Enter a positive whole number for ' + npc.name + ' first.';
        isError = true;
        render();
        return null;
      };
      amount.addEventListener('keydown', event => { if (event.key === 'Enter') { const value = read(); if (value !== null) changeNpcHp(npc, 'damage', value); } });
      actions = el('div', { className: 'party-hp-actions' }, [
        amount,
        button('Damage', () => { const value = read(); if (value !== null) changeNpcHp(npc, 'damage', value); }, 'btn btn-small btn-red'),
        button('Heal', () => { const value = read(); if (value !== null) changeNpcHp(npc, 'heal', value); }, 'btn btn-small btn-green'),
        button('Temp HP', () => { const value = read(); if (value !== null) changeNpcHp(npc, 'tempHp', value); })
      ]);
    }
    const remove = manage
      ? button('✕', () => {
        if (window.confirm('Take ' + npc.name + ' off the table? They stay in the NPC list.')) act('/npcs', { npcId: npc.id, inAdventure: false }, npc.name + ' left the table.');
      }, 'btn btn-small btn-secondary party-remove', { title: 'Remove from the adventure', 'aria-label': 'Remove ' + npc.name + ' from the adventure' })
      : null;
    const abilities = stats ? ABILITIES.filter(ability => stats.abilities[ability]) : [];
    return el('article', { className: 'party-card npc-table-card' + (hp && hp.current === 0 ? ' is-down' : '') + (npc.hidden ? ' is-hidden' : '') + (npc.condition === 'Down' ? ' is-down' : '') }, [
      el('header', { className: 'party-card-header' }, [
        npc.portraitUrl ? el('img', { className: 'npc-portrait npc-portrait-small', src: npc.portraitUrl, alt: '', loading: 'lazy' }) : null,
        el('div', { className: 'npc-table-name' }, [
          el('a', { className: 'roster-name', href: '/admin?tab=npcs#npc-' + npc.id, target: '_blank', rel: 'noopener', text: npc.name }),
          el('div', { className: 'muted small', text: ['NPC', npc.affiliation].filter(Boolean).join(' · ') })
        ]),
        remove
      ]),
      manage ? el('div', { className: 'npc-visibility' }, [
        npc.hidden ? el('span', { className: 'tag gold', text: 'Hidden from the party' }) : el('span', { className: 'muted small', text: 'Visible to the party' }),
        button(npc.hidden ? 'Reveal' : 'Hide', () => act('/npcs/' + npc.id + '/hidden', { hidden: !npc.hidden }, npc.name + (npc.hidden ? ' is now visible to the party.' : ' is hidden from the party.')), 'btn btn-small btn-secondary')
      ]) : null,
      !stats && npc.condition ? el('div', { className: 'party-line' }, [el('span', { className: 'party-label', text: 'Condition' }), el('span', { className: 'npc-condition npc-condition-' + npc.condition.toLowerCase(), text: npc.condition })]) : null,
      stats ? hpBlock(hp) : (npc.description ? el('p', { className: 'muted small npc-table-description', text: npc.description }) : null),
      actions,
      stats ? el('div', { className: 'party-stats' }, [
        stat('AC', stats.armorClass ?? '—', 'Armor Class'),
        stats.speed ? stat('Speed', stats.speed) : null
      ].filter(Boolean)) : null,
      stats && stats.baseMonster ? el('div', { className: 'party-line' }, [
        el('span', { className: 'party-label', text: 'Statblock' }),
        stats.baseMonster.found
          ? el('a', { href: '/admin?tab=monsters&monster=' + encodeURIComponent(stats.baseMonster.name), target: '_blank', rel: 'noopener', text: stats.baseMonster.name + ' (CR ' + stats.baseMonster.crText + ')' })
          : stats.baseMonster.name
      ]) : null,
      abilities.length ? el('div', { className: 'party-line' }, [
        el('span', { className: 'party-label', text: 'Scores' }),
        abilities.map(ability => ability.toUpperCase() + ' ' + stats.abilities[ability].score + ' (' + signed(stats.abilities[ability].modifier) + ')').join(' · ')
      ]) : null,
      npc.personality ? el('div', { className: 'party-line' }, [el('span', { className: 'party-label', text: 'Personality' }), npc.personality]) : null,
      trackerBlock({ npcId: npc.id }, npc.name)
    ]);
  }

  function npcSection() {
    const manage = secretsOpen();
    const hiddenNote = data.hiddenNpcs ? el('p', { className: 'muted small', text: data.hiddenNpcs + ' NPC' + (data.hiddenNpcs === 1 ? ' is' : 's are') + " hidden by this adventure's DM." }) : null;
    if (!data.npcs.length && !(manage && data.npcCandidates.length)) return hiddenNote;
    const hiddenBox = el('input', { type: 'checkbox' });
    hiddenBox.checked = addHidden;
    hiddenBox.addEventListener('change', () => { addHidden = hiddenBox.checked; });
    return el('section', { className: 'adventure-npcs' }, [
      el('div', { className: 'sheet-section-heading' }, [el('h3', { text: 'Notable NPCs' }), manage && data.npcCandidates.length ? el('span', { className: 'npc-add' }, [npcPicker(), el('label', { className: 'muted small', title: 'Prepare the NPC without the party seeing it; reveal it later.' }, [hiddenBox, ' add hidden'])]) : null]),
      hiddenNote,
      data.npcs.length ? arrangeable('npcs', data.npcs, npc => npc.id, npcCard, 'party-grid') : el('p', { className: 'muted small', text: 'No NPCs at the table.' })
    ]);
  }

  // ─── Encounters ────────────────────────────────────────────────────────────
  // The DM plans them (monsters × count and NPCs against the party's XP
  // budget), runs one, and tracks it here: initiative, HP and statblock dice
  // (rolled through the dice bar, for the DM's eyes only). The party sees the
  // running fight's creatures in turn order with a word for their state.
  const thousands = n => Number(n || 0).toLocaleString('en-US');
  const openStatblocks = new Set();
  // Many creatures (or party members): one line each, a click opens the full card.
  // Per list: 'auto' (lines from COMPACT_FROM) | 'on' | 'off', remembered per browser.
  const COMPACT_FROM = 5;
  const VIEW_KEYS = { creatures: 'grimbold.encounterCompact', party: 'grimbold.partyCompact' };
  const viewChoices = Object.fromEntries(Object.entries(VIEW_KEYS).map(([list, key]) => {
    try { return [list, localStorage.getItem(key) || 'auto']; } catch { return [list, 'auto']; }
  }));
  const expandedCards = new Set();
  // Party members opened from their line (ids apart from the creatures').
  const expandedMembers = new Set();
  // The "+ Add to the fight" form stays open while the table reloads.
  let reinforcementsOpen = false;
  const compactView = (count, list = 'creatures') => viewChoices[list] === 'on' || (viewChoices[list] === 'auto' && count >= COMPACT_FROM);
  function setCompact(choice, list = 'creatures') {
    viewChoices[list] = choice;
    try { localStorage.setItem(VIEW_KEYS[list], choice); } catch { /* private window */ }
    render();
  }
  // "View: Auto / ☰ Lines / ▦ Cards" for one list; what: "creature" or "party member".
  function viewToggle(list, what) {
    return el('div', { className: 'encounter-view-toggle small' }, [
      el('span', { className: 'muted', text: 'View: ' }),
      ...[['auto', 'Auto'], ['on', '☰ Lines'], ['off', '▦ Cards']].map(([value, text]) => button(text, () => setCompact(value, list),
        'btn btn-small ' + (viewChoices[list] === value ? '' : 'btn-secondary'),
        { title: value === 'auto' ? 'Lines from ' + COMPACT_FROM + ' ' + what + 's, cards below that' : value === 'on' ? 'One line per ' + what + '; click a name for the card' : 'A full card for every ' + what }))
    ]);
  }
  let monsterList = null;
  let monsterListLoading = false;
  const DIFFICULTY_TAGS = { None: 'tag', Low: 'tag green', Moderate: 'tag gold', High: 'tag red', 'Beyond High': 'tag red' };

  // The catalog for the "add a monster" boxes, loaded once.
  function monsterDatalist() {
    let list = document.getElementById('encounter-monster-list');
    if (!list) {
      list = el('datalist', { id: 'encounter-monster-list' });
      document.body.append(list);
    }
    if (!monsterList && !monsterListLoading) {
      monsterListLoading = true;
      api('/monsters').then(result => {
        monsterList = result.monsters;
        list.replaceChildren(...monsterList.map(monster => el('option', { value: monster.name, text: monster.name + ' · CR ' + monster.crText + ' · ' + thousands(monster.xp) + ' XP · ' + monster.typeText })));
      }).catch(error => {
        monsterListLoading = false;
        message = 'Monster list: ' + error.message;
        isError = true;
        render();
      });
    }
    return list;
  }

  function difficultyTag(encounter) {
    if (!encounter.difficulty) return el('span', { className: 'muted small', text: thousands(encounter.xp) + ' XP (add the party for a budget)' });
    const without = encounter.npcsWithoutXp;
    return el('span', {}, [
      el('span', { className: DIFFICULTY_TAGS[encounter.difficulty] || 'tag', text: encounter.difficulty }),
      el('span', { className: 'muted small', text: ' ' + thousands(encounter.xp) + ' XP' + (without ? ' (+' + without + ' NPC' + (without === 1 ? '' : 's') + ' without a statblock)' : '') })
    ]);
  }

  // Add monsters (a catalog name × count) or a Notable NPC.

  // ─── The adventure's own statblocks (homebrew) ────────────────────────────
  // A draft of plain fields; traits and actions one per paragraph,
  // "Name. What it does." Attack, damage and save lines get dice like the book's.
  const BLANK_DRAFT = {
    name: '', size: 'Medium', type: 'Monstrosity', alignment: 'Unaligned', armorClass: 12, armorNote: '', hitPoints: 10, hitDice: '3d8',
    speed: '30 ft.', initiative: '', str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, saves: '', skills: '', vulnerabilities: '',
    resistances: '', immunities: '', senses: 'Passive Perception 10', languages: '', cr: '1/4',
    traits: '', actions: '', bonusActions: '', reactions: '', legendaryActions: '', legendaryIntro: '', lore: ''
  };
  const ENTRY_HINT = 'One per paragraph (blank line between):\nRotting Beak. Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage.\nSweet Mist (Recharge 5–6). Wisdom Saving Throw: DC 11, … Failure: …';

  // options: { statblockId (to edit) | draft (new), basedOn, title, onSaved(result) }
  async function openStatblockEditor(options) {
    let draft = options.draft;
    let basedOn = options.basedOn || null;
    if (options.statblockId) {
      try {
        const found = await api('/statblocks/' + options.statblockId);
        draft = found.statblock.draft;
        basedOn = found.statblock.basedOn;
      } catch (error) {
        message = error.message;
        isError = true;
        render();
        return;
      }
    }
    draft = Object.assign({}, BLANK_DRAFT, draft || {});
    const fields = {};
    const input = (key, attrs = {}) => {
      const node = el(attrs.rows ? 'textarea' : 'input', Object.assign({ type: attrs.rows ? null : (attrs.type || 'text'), 'aria-label': attrs.label || key }, attrs, { label: null }));
      node.value = draft[key] ?? '';
      fields[key] = node;
      return node;
    };
    const labelled = (text, node, wide) => el('label', { className: 'statblock-editor-field' + (wide ? ' is-wide' : '') }, [el('span', { text }), node]);
    const status = el('p', { className: 'sheet-message', role: 'status' });
    const close = () => modal.remove();
    const save = button(options.statblockId ? 'Save statblock' : 'Save', async () => {
      const values = Object.fromEntries(Object.entries(fields).map(([key, node]) => [key, node.value]));
      save.disabled = true;
      status.classList.remove('is-error');
      status.textContent = 'Saving…';
      try {
        const result = await api(options.statblockId ? '/statblocks/' + options.statblockId : '/statblocks', { draft: values, basedOn });
        data = result;
        close();
        if (options.onSaved) await options.onSaved(result);
        else { message = (values.name || 'The statblock') + ' saved.'; isError = false; render(); }
      } catch (error) {
        status.classList.add('is-error');
        status.textContent = error.message;
        save.disabled = false;
      }
    }, 'btn btn-green');
    const card = el('div', { className: 'card shop-modal-card statblock-editor' }, [
      el('h3', { text: options.title || (options.statblockId ? 'Edit statblock' : 'New homebrew creature') }),
      el('p', { className: 'muted small', text: (basedOn ? 'A copy of ' + basedOn + ' for this adventure only: the catalog keeps the original. ' : 'This adventure only. ') + 'Creatures already in encounters follow your changes (unhurt ones get the new HP).' }),
      el('div', { className: 'statblock-editor-grid' }, [
        labelled('Name', input('name', { maxlength: '100', required: true }), true),
        labelled('Size', input('size', { maxlength: '40', list: 'statblock-sizes' })),
        labelled('Type', input('type', { maxlength: '60', placeholder: 'Undead (Moander)' })),
        labelled('Alignment', input('alignment', { maxlength: '60' })),
        labelled('CR', input('cr', { maxlength: '5', placeholder: '1/2' })),
        labelled('AC', input('armorClass', { type: 'number', min: '0', max: '40' })),
        labelled('AC note', input('armorNote', { maxlength: '80', placeholder: 'natural armor' })),
        labelled('HP', input('hitPoints', { type: 'number', min: '1', max: '5000' })),
        labelled('HP dice', input('hitDice', { maxlength: '40', placeholder: '6d8 + 18' })),
        labelled('Speed', input('speed', { maxlength: '80' })),
        labelled('Initiative', input('initiative', { type: 'number', min: '-10', max: '30', placeholder: 'DEX' })),
        ...['str', 'dex', 'con', 'int', 'wis', 'cha'].map(ability => labelled(ability.toUpperCase(), input(ability, { type: 'number', min: '1', max: '30' }))),
        labelled('Saves', input('saves', { maxlength: '200', placeholder: 'Con +5, Wis +2 (others: the modifier)' }), true),
        labelled('Skills', input('skills', { maxlength: '200', placeholder: 'Perception +4, Stealth +6' }), true),
        labelled('Vulnerabilities', input('vulnerabilities', { maxlength: '200' })),
        labelled('Resistances', input('resistances', { maxlength: '200' })),
        labelled('Immunities', input('immunities', { maxlength: '200', placeholder: 'Poison; Poisoned' })),
        labelled('Senses', input('senses', { maxlength: '200' }), true),
        labelled('Languages', input('languages', { maxlength: '200' }), true)
      ]),
      el('datalist', { id: 'statblock-sizes' }, ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'].map(size => el('option', { value: size }))),
      ...[['traits', 'Traits'], ['actions', 'Actions'], ['bonusActions', 'Bonus Actions'], ['reactions', 'Reactions'], ['legendaryActions', 'Legendary Actions']]
        .map(([key, title]) => labelled(title, input(key, { rows: key === 'actions' ? '7' : '3', maxlength: '8000', placeholder: ENTRY_HINT }), true)),
      labelled('Legendary intro', input('legendaryIntro', { maxlength: '600', placeholder: 'Legendary Action Uses: 3. Immediately after another creature’s turn…' }), true),
      labelled('Notes / lore', input('lore', { rows: '2', maxlength: '4000' }), true),
      status,
      el('div', { className: 'vitals-actions' }, [save, button('Cancel', close, 'btn btn-secondary')])
    ]);
    const modal = el('div', { className: 'shop-modal statblock-editor-modal', role: 'dialog', 'aria-modal': 'true' }, card);
    modal.addEventListener('click', event => { if (event.target === modal && window.confirm('Close without saving?')) close(); });
    document.body.append(modal);
    fields.name.focus();
  }

  // A creature's statblock, made the adventure's own (or its homebrew opened to edit).
  async function customizeCreature(combatant, encounter) {
    if (combatant.homebrewId) { openStatblockEditor({ statblockId: combatant.homebrewId }); return; }
    const kind = combatant.monster;
    const same = encounter.combatants.filter(other => other.kind === 'monster' && other.monster === kind && !other.homebrewId).length;
    if (!window.confirm('Change ' + kind + "'s statblock for this adventure? The catalog keeps the original; this makes a copy you can edit.")) return;
    const all = same > 1 && window.confirm('Use the changed statblock for all ' + same + ' ' + kind + ' in ' + encounter.name + '? (Cancel: only ' + combatant.label + '.)');
    try {
      const result = await api('/combatants/' + combatant.id + '/customize', { all });
      data = result;
      render();
      openStatblockEditor({ statblockId: result.statblockId, title: 'Change ' + kind + ' for this adventure' });
    } catch (error) {
      message = error.message;
      isError = true;
      render();
    }
  }
  const statblockButton = (combatant, encounter) => (combatant.kind === 'monster'
    ? button('📜', () => customizeCreature(combatant, encounter), 'link-button small', {
      title: combatant.homebrewId ? 'Edit this homebrew statblock' : "Change this creature's statblock (for this adventure only)",
      'aria-label': 'Statblock of ' + combatant.label
    })
    : null);

  // Add the adventure's homebrew (or a new one, or a changed catalog monster) to an encounter.
  function homebrewControls(encounter, nameInput, countInput) {
    const homebrew = (data.encounters && data.encounters.homebrew) || [];
    const many = () => Number(countInput.value) || 1;
    const addTo = async statblockId => {
      try {
        data = await api('/encounters/' + encounter.id + '/add', { statblockId, count: many() });
        const added = ((data.encounters && data.encounters.homebrew) || []).find(entry => entry.id === statblockId);
        message = many() + ' × ' + (added ? added.name : 'creature') + ' added to ' + encounter.name + '.';
        isError = false;
      } catch (error) {
        message = error.message;
        isError = true;
      }
      render();
    };
    const select = el('select', { 'aria-label': 'Homebrew creature to add' }, [
      el('option', { value: '', text: '+ Homebrew…' }),
      ...homebrew.map(entry => el('option', { value: String(entry.id), text: entry.name + ' (CR ' + entry.crText + ')' })),
      el('option', { value: 'new', text: '+ New homebrew creature…' })
    ]);
    select.addEventListener('change', () => {
      const value = select.value;
      select.value = '';
      if (value === 'new') openStatblockEditor({ draft: {}, onSaved: result => addTo(result.statblockId) });
      else if (value) addTo(Number(value));
    });
    const customize = button('✎ Customize', async () => {
      const monster = nameInput.value.trim();
      if (!monster) { message = 'Type the catalog monster to change first (e.g. Black Bear).'; isError = true; render(); return; }
      try {
        const result = await api('/statblocks/copy', { monster });
        data = result;
        render();
        openStatblockEditor({ statblockId: result.statblockId, title: 'Change ' + monster + ' for this adventure', onSaved: saved => addTo(saved.statblockId) });
      } catch (error) {
        message = error.message;
        isError = true;
        render();
      }
    }, 'btn btn-small btn-secondary', { title: 'Copy this catalog monster, change it, then add it (the catalog keeps the original)' });
    return [customize, select];
  }

  // The adventure's homebrew, in the planner.
  function homebrewList() {
    const homebrew = (data.encounters && data.encounters.homebrew) || [];
    if (!homebrew.length) return null;
    return el('details', { className: 'encounter-homebrew' }, [
      el('summary', { className: 'small', text: '📜 This adventure’s homebrew statblocks (' + homebrew.length + ')' }),
      el('ul', {}, homebrew.map(entry => el('li', {}, [
        el('strong', { text: entry.name }),
        el('span', { className: 'muted small', text: ' CR ' + entry.crText + ' · ' + (entry.hitPoints ?? '?') + ' HP · AC ' + (entry.armorClass ?? '?') + (entry.basedOn ? ' · from ' + entry.basedOn : '') + (entry.uses ? ' · in ' + entry.uses + ' fight slot' + (entry.uses === 1 ? '' : 's') : '') }),
        ' ', button('Edit', () => openStatblockEditor({ statblockId: entry.id }), 'link-button small'),
        entry.uses ? null : button('Delete', () => {
          if (window.confirm('Delete ' + entry.name + '?')) act('/statblocks/' + entry.id + '/delete', {}, entry.name + ' deleted.');
        }, 'link-button small')
      ])))
    ]);
  }

  function addControls(encounter) {
    monsterDatalist();
    const name = el('input', { type: 'text', list: 'encounter-monster-list', placeholder: 'Monster, e.g. Goblin Warrior', 'aria-label': 'Monster to add', className: 'encounter-monster-input' });
    const count = el('input', { type: 'number', min: '1', max: '20', value: '1', className: 'inventory-qty', 'aria-label': 'How many' });
    const add = () => {
      if (!name.value.trim()) { message = 'Type a monster name first.'; isError = true; render(); return; }
      const many = Number(count.value) || 1;
      act('/encounters/' + encounter.id + '/add', { monster: name.value.trim(), count: many }, many + ' × ' + name.value.trim() + ' added to ' + encounter.name + '.');
    };
    name.addEventListener('keydown', event => { if (event.key === 'Enter') add(); });
    const inEncounter = new Set(encounter.combatants.filter(combatant => combatant.npcId).map(combatant => combatant.npcId));
    const npcs = [...(data.npcs || []), ...(data.npcCandidates || [])]
      .filter((npc, index, all) => all.findIndex(other => other.id === npc.id) === index && !inEncounter.has(npc.id));
    const npcSelect = el('select', { 'aria-label': 'NPC to add to the encounter' }, [
      el('option', { value: '', text: '+ Notable NPC…' }),
      ...npcs.map(npc => el('option', { value: String(npc.id), text: npc.name }))
    ]);
    npcSelect.addEventListener('change', () => {
      if (!npcSelect.value) return;
      const chosen = npcs.find(npc => String(npc.id) === npcSelect.value);
      act('/encounters/' + encounter.id + '/add', { npcId: Number(npcSelect.value) }, (chosen ? chosen.name : 'The NPC') + ' joins ' + encounter.name + '.');
    });
    const inFight = new Set(encounter.combatants.filter(combatant => combatant.characterId).map(combatant => combatant.characterId));
    const members = (data.party || []).filter(member => !inFight.has(member.id) && member.status === 'alive');
    const partySelect = el('select', { 'aria-label': 'Party member to add to the encounter' }, [
      el('option', { value: '', text: '+ Party member…' }),
      members.length > 1 ? el('option', { value: 'all', text: 'The whole party (' + members.length + ')' }) : null,
      ...members.map(member => el('option', { value: String(member.id), text: member.name }))
    ]);
    partySelect.addEventListener('change', () => {
      if (!partySelect.value) return;
      const all = partySelect.value === 'all';
      const chosen = members.find(member => String(member.id) === partySelect.value);
      act('/encounters/' + encounter.id + '/add', all ? { party: true } : { characterId: Number(partySelect.value) },
        (all ? 'The party joins ' : (chosen ? chosen.name : 'The character') + ' joins ') + encounter.name + '.');
    });
    return el('div', { className: 'table-filter encounter-add' }, [name, el('label', { className: 'small' }, ['× ', count]), button('Add', add, 'btn btn-small'), ...homebrewControls(encounter, name, count), npcs.length ? npcSelect : null, members.length ? partySelect : null]);
  }

  // Rename a creature (e.g. to match its token in Owlbear) or change its AC and HP.
  const editingCombatants = new Set();
  function editButton(combatant) {
    return button('✎', () => {
      if (editingCombatants.has(combatant.id)) editingCombatants.delete(combatant.id); else editingCombatants.add(combatant.id);
      render();
    }, 'link-button small', { title: 'Rename ' + combatant.label + ' or change its AC and HP', 'aria-label': 'Edit ' + combatant.label });
  }
  function combatantEditor(combatant) {
    if (!editingCombatants.has(combatant.id)) return null;
    const name = el('input', { type: 'text', maxlength: '100', value: combatant.customName || '', placeholder: combatant.defaultLabel, 'aria-label': 'Name' });
    const number = (value, min, max, label) => el('input', { type: 'number', min, max, value: value ?? '', className: 'inventory-qty', 'aria-label': label });
    const ac = number(combatant.armorClass, '0', '40', 'AC');
    const hpMax = number(combatant.hpMax, '1', '5000', 'Max HP');
    const hpCurrent = number(combatant.hpCurrent, '0', '5000', 'Current HP');
    const save = () => act('/combatants/' + combatant.id, {
      name: name.value, armorClass: ac.value, hpMax: hpMax.value || undefined, hpCurrent: hpCurrent.value
    }, result => {
      editingCombatants.delete(combatant.id);
      const after = result.encounters.list.flatMap(item => item.combatants).find(item => item.id === combatant.id);
      return (after ? after.label : combatant.label) + ' updated.';
    });
    [name, ac, hpMax, hpCurrent].forEach(input => input.addEventListener('keydown', event => { if (event.key === 'Enter') save(); }));
    return el('div', { className: 'combatant-editor' }, [
      el('label', {}, ['Name ', name]),
      el('label', {}, ['AC ', ac]),
      el('label', {}, ['HP ', hpCurrent, ' / ', hpMax]),
      el('span', { className: 'vitals-actions' }, [
        button('Save', save, 'btn btn-small btn-green'),
        button('Cancel', () => { editingCombatants.delete(combatant.id); render(); }, 'btn btn-small btn-secondary')
      ]),
      el('p', { className: 'muted small', text: combatant.kind === 'npc'
        ? 'An empty name goes back to the NPC\'s. AC and HP are the NPC\'s own, so they change on the NPC too.'
        : 'An empty name goes back to "' + combatant.defaultLabel + '", an empty AC to the statblock\'s. Use the token\'s name in Owlbear to match it.' })
    ]);
  }

  function plannedCard(encounter) {
    const notes = el('textarea', { rows: '2', maxlength: '2000', placeholder: 'Notes: terrain, tactics, treasure…', 'aria-label': 'Notes for ' + encounter.name });
    notes.value = encounter.notes || '';
    notes.addEventListener('change', () => act('/encounters/' + encounter.id, { notes: notes.value }, 'Notes saved.'));
    const rows = encounter.combatants.map(combatant => el('li', {}, [
      el('strong', { text: combatant.label }),
      el('span', {
        className: 'muted small',
        text: ' ' + [
          combatant.crText ? 'CR ' + combatant.crText : (combatant.kind === 'npc' ? 'NPC' : combatant.kind === 'pc' ? 'party' : null),
          Number.isInteger(combatant.hpMax) ? (encounter.status === 'paused' ? combatant.hpCurrent + ' / ' : '') + combatant.hpMax + ' HP' : null,
          combatant.armorClass ? 'AC ' + combatant.armorClass : null,
          encounter.status === 'paused' && combatant.initiative !== null ? 'initiative ' + combatant.initiative : null
        ].filter(Boolean).join(' · ')
      }),
      ' ', combatant.kind === 'pc' ? null : editButton(combatant),
      ' ', statblockButton(combatant, encounter),
      combatant.homebrewId ? el('span', { className: 'tag', text: 'homebrew' }) : null,
      ' ', button('✕', () => act('/combatants/' + combatant.id + '/remove', {}, combatant.label + ' removed.'), 'link-button small', { title: 'Remove ' + combatant.label, 'aria-label': 'Remove ' + combatant.label }),
      combatant.customName ? el('span', { className: 'muted small', text: ' (' + combatant.defaultLabel + ')' }) : null,
      combatantEditor(combatant)
    ]));
    const count = encounter.combatants.length;
    const paused = encounter.status === 'paused';
    const startButton = paused
      ? button('▶ Resume encounter', () => act('/encounters/' + encounter.id + '/resume', {}, encounter.name + ' is back on.'), 'btn btn-small btn-green')
      : button('▶ Run encounter', () => {
        if (window.confirm('Run "' + encounter.name + '"? The party will see who is in the fight (not their numbers), and its NPCs join the table.')) {
          act('/encounters/' + encounter.id + '/run', {}, encounter.name + ' has begun. Roll initiative!');
        }
      }, 'btn btn-small btn-green');
    return el('details', { className: 'sheet-card encounter-card' + (paused ? ' is-paused' : ''), open: count === 0 || openPlans.has(encounter.id) ? true : null, 'data-encounter': String(encounter.id) }, [
      el('summary', {}, [
        paused ? el('span', { className: 'tag gold', text: '⏸ Paused' }) : null, paused ? ' ' : null,
        el('strong', { text: encounter.name }), ' ', difficultyTag(encounter), el('span', { className: 'muted small', text: ' · ' + count + ' creature' + (count === 1 ? '' : 's') })
      ]),
      rows.length ? el('ul', { className: 'encounter-roster' }, rows) : el('p', { className: 'muted small', text: 'Nothing here yet: add monsters or NPCs below.' }),
      addControls(encounter),
      notes,
      el('div', { className: 'vitals-actions' }, [
        startButton,
        paused ? button('End encounter', () => { if (window.confirm('End "' + encounter.name + '" for good?')) act('/encounters/' + encounter.id + '/end', {}, encounter.name + ' is over.'); }, 'btn btn-small btn-gold') : null,
        button('Rename', () => {
          const name = window.prompt('Encounter name', encounter.name);
          if (name && name.trim()) act('/encounters/' + encounter.id, { name }, 'Renamed.');
        }, 'btn btn-small btn-secondary'),
        button('Delete', () => { if (window.confirm('Delete "' + encounter.name + '"?')) act('/encounters/' + encounter.id + '/delete', {}, encounter.name + ' deleted.'); }, 'btn btn-small btn-red')
      ])
    ]);
  }

  // A statblock with its dice: the dice bar rolls them (Shift: advantage, Ctrl: disadvantage).
  function statblockNode(monster) {
    const rolls = new Map((monster.rolls || []).map(roll => [roll.id, roll]));
    const rollButton = (id, text) => (rolls.has(id)
      ? el('button', { type: 'button', className: 'roll-link', 'data-creature-roll': id, title: rolls.get(id).label + ' (' + rolls.get(id).formula + ')', text })
      : document.createTextNode(text));
    const mod = score => Math.floor((score - 10) / 2);
    const entryRolls = (section, index) => (monster.rolls || []).filter(roll => roll.id.startsWith(section + ':' + index + ':')).map(roll => el('button', {
      type: 'button', className: 'btn btn-small encounter-roll', 'data-creature-roll': roll.id, title: roll.label,
      text: '🎲 ' + (roll.kind === 'attack' ? 'Hit ' + (roll.formula.replace('1d20', '') || '+0') : roll.formula + ' ' + ((roll.label.match(/\(([^)]+)\)$/) || [])[1] || ''))
    }));
    const sections = [['traits', 'Traits'], ['actions', 'Actions'], ['bonusActions', 'Bonus Actions'], ['reactions', 'Reactions'], ['legendaryActions', 'Legendary Actions']];
    const lines = [['Vulnerabilities', monster.vulnerabilities], ['Resistances', monster.resistances], ['Immunities', monster.immunities], ['Senses', monster.senses], ['Languages', monster.languages]]
      .filter(([, value]) => value).map(([label, value]) => el('div', {}, [el('strong', { text: label + ' ' }), value]));
    const skills = Object.entries(monster.skills || {});
    return el('div', { className: 'statblock encounter-statblock' }, [
      el('div', { className: 'muted small' }, [el('em', { text: monster.typeLine }), ' · CR ' + monster.crText + ' · ', rollButton('initiative', 'Initiative ' + signed(monster.initiative ?? mod(monster.abilities.dex || 10)))]),
      el('div', { className: 'statblock-lines' }, [
        el('div', {}, [el('strong', { text: 'Speed ' }), monster.speed]),
        el('div', { className: 'encounter-abilities' }, ABILITIES.filter(ability => monster.abilities[ability]).map(ability => el('span', {}, [
          el('small', { text: ability.toUpperCase() + ' ' }),
          rollButton('check:' + ability, monster.abilities[ability] + ' (' + signed(mod(monster.abilities[ability])) + ')'),
          el('small', { text: ' save ' }),
          rollButton('save:' + ability, signed(monster.saves[ability] ?? mod(monster.abilities[ability])))
        ]))),
        skills.length ? el('div', {}, [el('strong', { text: 'Skills ' }), ...skills.flatMap(([skill, bonus], index) => [index ? ', ' : '', rollButton('skill:' + skill, skill + ' ' + signed(bonus))])]) : null,
        ...lines
      ]),
      ...sections.flatMap(([key, title]) => ((monster[key] || []).length ? [
        el('h4', { className: 'statblock-section', text: title }),
        key === 'legendaryActions' && monster.legendaryIntro ? el('p', { className: 'statblock-entry', text: monster.legendaryIntro }) : null,
        ...monster[key].map((entry, index) => el('p', { className: 'statblock-entry' + (entry.sub ? ' is-sub' : '') }, [
          el('strong', {}, el('em', { text: entry.name + '. ' })), entry.text, ' ', ...entryRolls(key, index)
        ]))
      ] : []))
    ]);
  }

  // The running fight's combatants as this viewer sees them ([] when none).
  function runningEncounter() {
    const encounters = (data && data.encounters) || {};
    return (secretsOpen() ? (encounters.list || []).find(item => item.status === 'running') : encounters.running) || null;
  }
  function runningCombatants() {
    const running = runningEncounter();
    return running ? running.combatants : [];
  }

  // Joining or leaving the running fight from a party member's card. The
  // player joins by rolling initiative (the dice bar sends it to Owlbear too);
  // the DM adds them and they roll when ready.
  function fightActions(member, fighter) {
    const running = runningEncounter();
    if (!running || data.adventure.status !== 'active' || member.status !== 'alive') return null;
    const mine = member.playerId === data.viewerId;
    if (!fighter) {
      if (secretsOpen()) {
        return el('div', { className: 'fight-actions' }, [button('⚔ Join the fight', () => act('/encounters/' + running.id + '/add', { characterId: member.id }, member.name + ' joins ' + running.name + '.'), 'btn btn-small btn-red')]);
      }
      if (mine) {
        return el('div', { className: 'fight-actions' }, [el('button', { type: 'button', className: 'btn btn-small btn-red', 'data-roll': 'initiative', title: 'Rolls your initiative: you join the turn order (and Owlbear\'s tracker)', text: '⚔ Join the fight (roll initiative)' })]);
      }
      return null;
    }
    if (mine && !secretsOpen()) {
      return el('div', { className: 'fight-actions' }, [button('Leave the fight', () => {
        if (window.confirm('Take ' + member.name + ' out of the fight? Rolling initiative again brings them back.')) act('/fight/leave', { characterId: member.id }, member.name + ' left the fight.');
      }, 'btn btn-small btn-secondary')]);
    }
    return null;
  }

  // A party member's initiative box on their own card (empty until they roll).
  function partyInitiativeInput(combatant) {
    const initiative = el('input', {
      type: 'number', min: '-10', max: '50', value: combatant.initiative ?? '', placeholder: '—', className: 'encounter-initiative',
      'aria-label': 'Initiative of ' + combatant.label,
      title: combatant.initiative === null ? 'Waiting for their initiative roll (or type it in)' : 'Initiative (their roll; type to change)'
    });
    initiative.addEventListener('change', () => act('/combatants/' + combatant.id + '/initiative', { initiative: initiative.value }, ''));
    const leave = button('leave fight', () => {
      if (window.confirm('Take ' + combatant.label + ' out of the fight? They stay in the party.')) act('/combatants/' + combatant.id + '/remove', {}, combatant.label + ' left the fight.');
    }, 'link-button small', { title: 'Take out of the fight (they stay in the party)', 'aria-label': 'Take ' + combatant.label + ' out of the fight' });
    return el('span', { className: 'party-initiative' }, [initiative, leave]);
  }

  // Everyone in the fight, in order: "22 Hool 1 · 15 Quor · — Viera".
  function turnOrder(encounter) {
    return el('ol', { className: 'turn-order' }, encounter.combatants.map(combatant => el('li', {
      className: (combatant.kind === 'pc' ? 'is-pc' : '') + (combatant.hpCurrent === 0 ? ' is-down' : '')
    }, [el('span', { className: 'turn-order-init', text: combatant.initiative ?? '—' }), combatant.label])));
  }

  // compact: the fight shows one line per creature (compactView); this one is
  // a full card only if opened.
  function combatantCard(combatant, compact = false) {
    const statblock = combatant.monster ? (data.encounters.statblocks || {})[combatant.monster] : null;
    const hp = Number.isInteger(combatant.hpMax) ? { current: combatant.hpCurrent, max: combatant.hpMax, temp: combatant.hpTemp } : null;
    const initiative = el('input', {
      type: 'number', min: '-10', max: '50', value: combatant.initiative ?? '', placeholder: '—', className: 'encounter-initiative',
      'aria-label': 'Initiative of ' + combatant.label, title: 'Initiative (' + signed(combatant.initiativeBonus) + '); empty to clear'
    });
    initiative.addEventListener('change', () => act('/combatants/' + combatant.id + '/initiative', { initiative: initiative.value }, ''));
    let actions = null;
    if (hp) {
      const amount = el('input', { type: 'number', min: '1', max: '10000', inputmode: 'numeric', placeholder: 'HP', 'aria-label': 'Amount for ' + combatant.label });
      const change = action => {
        const value = Number(amount.value);
        if (!Number.isInteger(value) || value <= 0) { message = 'Enter a positive whole number for ' + combatant.label + ' first.'; isError = true; render(); return; }
        act('/combatants/' + combatant.id + '/hp', { action, amount: value }, result => {
          const after = result.encounters.list.flatMap(item => item.combatants).find(item => item.id === combatant.id);
          const verb = { damage: 'takes ' + value + ' damage', heal: 'heals ' + value + ' HP', tempHp: 'gains ' + value + ' temporary HP' }[action];
          return combatant.label + ' ' + verb + (after ? ': ' + after.hpCurrent + ' / ' + after.hpMax + ' HP.' + (after.hpCurrent === 0 ? ' ' + combatant.label + ' is down.' : '') : '.');
        });
      };
      amount.addEventListener('keydown', event => { if (event.key === 'Enter') change('damage'); });
      actions = el('div', { className: 'party-hp-actions' }, [
        amount,
        button('Damage', () => change('damage'), 'btn btn-small btn-red'),
        button('Heal', () => change('heal'), 'btn btn-small btn-green'),
        button('Temp HP', () => change('tempHp'))
      ]);
    }
    if (compact && !expandedCards.has(combatant.id)) {
      const ratio = hp && hp.max ? Math.max(0, Math.min(1, hp.current / hp.max)) : 0;
      const state = !hp ? 'ok' : hp.current === 0 ? 'down' : ratio <= 0.5 ? 'hurt' : 'ok';
      return el('article', { className: 'encounter-row' + (hp && hp.current === 0 ? ' is-down' : ''), 'data-roll-combatant': String(combatant.id) }, [
        initiative,
        el('button', {
          type: 'button', className: 'encounter-row-name', title: 'Open the full card (statblock, dice, edit)',
          onclick: () => { expandedCards.add(combatant.id); render(); }
        }, ['▸ ', el('strong', { text: combatant.label })]),
        hp ? el('span', { className: 'encounter-row-hp', title: hp.current + ' / ' + hp.max + ' HP' + (hp.temp ? ' (+' + hp.temp + ' temp)' : '') }, [
          el('span', { className: 'roster-hp roster-hp-' + state, text: String(hp.current) }),
          el('span', { className: 'muted small', text: '/' + hp.max + (hp.temp ? ' +' + hp.temp : '') }),
          el('span', { className: 'vitals-bar' }, el('span', { style: 'width:' + Math.round(ratio * 100) + '%; background:' + (state === 'ok' ? '#23a55a' : state === 'hurt' ? '#f0b232' : '#f23f43') }))
        ]) : el('span', { className: 'muted small', text: 'HP ?' }),
        el('span', { className: 'encounter-row-ac', title: 'Armor Class', text: 'AC ' + (combatant.armorClass ?? '—') }),
        trackerTags(combatantTarget(combatant)),
        actions,
        button('✕', () => { if (window.confirm('Take ' + combatant.label + ' out of the fight?')) act('/combatants/' + combatant.id + '/remove', {}, combatant.label + ' left the fight.'); },
          'btn btn-small btn-secondary', { title: 'Remove from the encounter', 'aria-label': 'Remove ' + combatant.label })
      ]);
    }
    let statblockPart;
    if (statblock) {
      statblockPart = el('details', { className: 'encounter-statblock-toggle', open: openStatblocks.has(combatant.id) ? true : null }, [el('summary', { text: 'Statblock & dice' }), statblockNode(statblock)]);
      // Open statblocks stay open when the table reloads.
      statblockPart.addEventListener('toggle', () => { if (statblockPart.open) openStatblocks.add(combatant.id); else openStatblocks.delete(combatant.id); });
    } else {
      statblockPart = el('p', { className: 'muted small', text: combatant.kind === 'npc' ? 'No statblock: base the NPC on one on the Notable NPCs tab.' : 'This monster is not in the list on this server.' });
    }
    const sub = [
      combatant.kind === 'npc' ? 'NPC' : null,
      combatant.kind === 'npc' && combatant.monster ? combatant.monster : null,
      combatant.crText ? 'CR ' + combatant.crText : null
    ].filter(Boolean).join(' · ');
    return el('article', { className: 'party-card encounter-combatant' + (hp && hp.current === 0 ? ' is-down' : ''), 'data-roll-combatant': String(combatant.id) }, [
      el('header', { className: 'party-card-header' }, [
        initiative,
        el('div', { className: 'party-card-title' }, [
          el('strong', { text: combatant.label }), ' ', editButton(combatant), ' ', statblockButton(combatant, runningEncounter()),
          sub || combatant.customName ? el('div', { className: 'muted small', text: [combatant.customName ? combatant.defaultLabel : null, sub].filter(Boolean).join(' · ') }) : null
        ]),
        compact ? button('▴', () => { expandedCards.delete(combatant.id); render(); }, 'btn btn-small btn-secondary', { title: 'Back to one line', 'aria-label': 'Fold ' + combatant.label }) : null,
        button('✕', () => { if (window.confirm('Take ' + combatant.label + ' out of the fight?')) act('/combatants/' + combatant.id + '/remove', {}, combatant.label + ' left the fight.'); },
          'btn btn-small btn-secondary party-remove', { title: 'Remove from the encounter', 'aria-label': 'Remove ' + combatant.label })
      ]),
      combatantEditor(combatant),
      hpBlock(hp),
      actions,
      el('div', { className: 'party-stats' }, [
        stat('AC', combatant.armorClass ?? '—', 'Armor Class'),
        statblock ? stat('Speed', statblock.speed.split(',')[0]) : null
      ].filter(Boolean)),
      trackerBlock(combatantTarget(combatant), combatant.label),
      statblockPart
    ]);
  }

  // The fight that is on: the DM's working view, or the party's.
  function runningSection() {
    const encounters = data.encounters || {};
    if (secretsOpen()) {
      const encounter = (encounters.list || []).find(item => item.status === 'running');
      if (!encounter) return null;
      return el('section', { className: 'encounter-running' }, [
        el('div', { className: 'sheet-section-heading' }, [
          el('h3', {}, ['⚔ ' + encounter.name + ' ', difficultyTag(encounter)]),
          el('span', { className: 'vitals-actions' }, [
            button('🎲 Roll initiative', () => act('/encounters/' + encounter.id + '/initiative', {}, 'Initiative rolled for every creature that had none.'), 'btn btn-small',
              { title: 'Rolls for each creature without an initiative; type a number in to set one yourself.' }),
            button('⏸ Pause', () => act('/encounters/' + encounter.id + '/pause', {}, encounter.name + ' is paused: HP and initiative are kept. Resume it from Encounters below.'), 'btn btn-small btn-secondary',
              { title: 'Keep it as it is for later; the party stops seeing it.' }),
            button('End encounter', () => { if (window.confirm('End "' + encounter.name + '"?')) act('/encounters/' + encounter.id + '/end', {}, encounter.name + ' is over.'); }, 'btn btn-small btn-gold')
          ])
        ]),
        encounter.notes ? el('p', { className: 'muted small', text: encounter.notes }) : null,
        el('p', { className: 'muted small', text: 'In initiative order. Players\' initiative rolls land here (and in Owlbear) on their own; "Roll initiative" rolls for the monsters and NPCs. Monster rolls show in the dice bar for you only (Shift-click: advantage, Ctrl-click: disadvantage). The party sees the names and how hurt they look.' }),
        turnOrder(encounter),
        (() => {
          const creatures = encounter.combatants.filter(combatant => combatant.kind !== 'pc');
          const compact = compactView(creatures.length);
          const toggle = viewToggle('creatures', 'creature');
          // Adding mid-fight: right here, not at the bottom (also: "+ Add selected tokens" in Owlbear).
          const add = el('details', { className: 'encounter-reinforcements', open: reinforcementsOpen ? true : null }, [
            el('summary', { className: 'btn btn-small btn-green', text: '+ Add to the fight' }), addControls(encounter)
          ]);
          add.addEventListener('toggle', () => { reinforcementsOpen = add.open; });
          return el('div', {}, [
            el('div', { className: 'encounter-fight-tools' }, [toggle, add]),
            arrangeable('creatures', creatures, combatant => combatant.id, combatant => combatantCard(combatant, compact), compact ? 'encounter-rows' : 'party-grid')
          ]);
        })(),
        encounter.combatants.some(combatant => combatant.kind === 'pc')
          ? el('p', { className: 'muted small', text: 'Party members in the fight are outlined in red below, with their initiative on their card.' })
          : null,
      ]);
    }
    const running = encounters.running;
    if (!running) return null;
    return el('section', { className: 'encounter-running' }, [
      el('h3', { text: '⚔ ' + running.name }),
      el('ol', { className: 'encounter-order' }, running.combatants.map(combatant => el('li', { className: (combatant.condition === 'Down' ? 'is-down' : '') + (combatant.kind === 'pc' ? ' is-pc' : '') }, [
        el('strong', { text: combatant.label }), ' ',
        combatant.condition ? el('span', { className: 'npc-condition npc-condition-' + combatant.condition.toLowerCase(), text: combatant.condition }) : null
      ]))),
      (data.party || []).some(member => member.playerId === data.viewerId)
        ? el('p', { className: 'muted small', text: 'Roll initiative with the Init box on your character\'s card (or on your sheet): it goes into the turn order and Owlbear.' })
        : null
    ]);
  }

  // Planned encounters that stay open when the table reloads.
  const openPlans = new Set();
  function encounterPlanner() {
    const encounters = data.encounters || {};
    if (!secretsOpen()) {
      const prepared = encounters.prepared || 0;
      return prepared ? el('p', { className: 'muted small', text: prepared + ' encounter' + (prepared === 1 ? ' is' : 's are') + " prepared by this adventure's DM." }) : null;
    }
    const budget = encounters.budget || { low: 0, moderate: 0, high: 0 };
    const levels = encounters.partyLevels || [];
    const name = el('input', { type: 'text', maxlength: '100', placeholder: 'New encounter, e.g. Ambush at the ford', 'aria-label': 'New encounter name' });
    const create = () => { if (name.value.trim()) act('/encounters', { name: name.value }, 'Encounter "' + name.value.trim() + '" created.'); };
    name.addEventListener('keydown', event => { if (event.key === 'Enter') create(); });
    const planned = (encounters.list || []).filter(item => item.status === 'paused' || item.status === 'planned');
    const done = (encounters.list || []).filter(item => item.status === 'done');
    const section = el('section', { className: 'adventure-encounters' }, [
      el('div', { className: 'sheet-section-heading' }, [el('h3', { text: 'Encounters' }), el('span', { className: 'muted small', text: 'Only you (and the Root DM) see these until you run one.' })]),
      el('p', { className: 'small' }, levels.length
        ? ['XP budget for the party (level' + (levels.length === 1 ? ' ' : 's ') + levels.join(', ') + '): ',
          el('span', { className: 'tag green', text: 'Low ' + thousands(budget.low) }), ' ',
          el('span', { className: 'tag gold', text: 'Moderate ' + thousands(budget.moderate) }), ' ',
          el('span', { className: 'tag red', text: 'High ' + thousands(budget.high) })]
        : [el('span', { className: 'muted', text: 'Add the party to see the XP budget.' })]),
      el('div', { className: 'table-filter' }, [name, button('Create', create, 'btn btn-small btn-green')]),
      homebrewList(),
      ...planned.map(plannedCard),
      done.length ? el('details', { className: 'encounter-done' }, [
        el('summary', { className: 'small', text: done.length + ' finished encounter' + (done.length === 1 ? '' : 's') }),
        el('ul', {}, done.map(item => el('li', {}, [item.name + ' · ' + thousands(item.xp) + ' XP ', button('Delete', () => act('/encounters/' + item.id + '/delete', {}, item.name + ' deleted.'), 'link-button small')])))
      ]) : null
    ]);
    section.querySelectorAll('.encounter-card').forEach(card => card.addEventListener('toggle', () => {
      const id = Number(card.dataset.encounter);
      if (card.open) openPlans.add(id); else openPlans.delete(id);
    }));
    return section;
  }

  // ─── Skill challenges (rules/skillChallenges.js) ───────────────────────────
  const CHALLENGE_SKILLS = ['Acrobatics', 'Animal Handling', 'Arcana', 'Athletics', 'Deception', 'History', 'Insight', 'Intimidation',
    'Investigation', 'Medicine', 'Nature', 'Perception', 'Performance', 'Persuasion', 'Religion', 'Sleight of Hand', 'Stealth', 'Survival'];
  const CHALLENGE_OUTCOMES = {
    clean: 'Complete success, no cost', minor: 'Success with a minor cost', serious: 'Success with a serious cost',
    grave: 'The goal reached at a grave cost', failed: 'Failed', stopped: 'Stopped before the end'
  };
  const DC_PRESETS = [['Easy', 10], ['Moderate', 15], ['Hard', 20], ['Very Hard', 25]];

  // ●●○○○○ successes, ✕✕○ failures.
  function challengeTally(view) {
    if (view.successes === null) return el('p', { className: 'muted small', text: 'The DM keeps the tally to themselves.' });
    const pips = (filled, total, on, off, className) => el('span', { className: 'challenge-pips ' + className, 'aria-label': filled + ' of ' + total },
      Array.from({ length: total }, (_, i) => el('span', { text: i < filled ? on : off })));
    return el('div', { className: 'challenge-tally' }, [
      el('span', { className: 'small' }, ['Successes ', pips(view.successes, view.successesNeeded, '●', '○', 'is-success'), ' ' + view.successes + ' / ' + view.successesNeeded]),
      el('span', { className: 'small' }, ['Failures ', pips(view.failures, view.failuresAllowed, '✕', '○', 'is-failure'), ' ' + view.failures + ' / ' + view.failuresAllowed])
    ]);
  }

  function challengeLog(view, dm) {
    if (!view.attempts.length) return el('p', { className: 'muted small', text: 'No turns yet.' });
    return el('ol', { className: 'challenge-log' }, view.attempts.map(attempt => {
      const result = attempt.success === 1 ? el('span', { className: 'tag green', text: '✓' }) : attempt.success === 0 ? el('span', { className: 'tag red', text: '✗' }) : null;
      const what = attempt.kind === 'help' ? 'helps with ' + attempt.skill + ' (Advantage for the next roll)'
        : attempt.kind === 'feature' ? '✨ ' + attempt.detail
          : attempt.skill + ': ' + attempt.total + (attempt.mode && attempt.mode !== 'normal' ? ' (' + attempt.mode + ')' : '') + (dm ? ' vs DC ' + attempt.dc : '');
      return el('li', { className: attempt.voided ? 'is-voided' : null }, [
        el('span', { className: 'muted small', text: 'R' + attempt.round + ' ' }),
        el('strong', { text: attempt.character + ' ' }), what, ' ', result,
        dm && !attempt.voided && attempt.kind === 'check'
          ? button('+5 DC', () => act('/challenges/' + view.id + '/attempts/' + attempt.id, { ruling: 'raise' }, 'DC raised to ' + (attempt.dc + 5) + ' for that roll.'), 'link-button small', { title: 'A stretch of the skill: this roll needed 5 more' })
          : null,
        dm && !attempt.voided
          ? button('Void', () => act('/challenges/' + view.id + '/attempts/' + attempt.id, { ruling: 'void' }, 'That turn no longer counts.'), 'link-button small', { title: "Doesn't count; the skill is free again" })
          : null
      ]);
    }));
  }

  // A turn for one character: a skill, Normal / Advantage / Disadvantage, Roll or Help.
  function challengeTurnControls(view, participant, dm) {
    const skills = participant.allowedSkills.length ? participant.allowedSkills : [];
    if (!skills.length && !dm) return el('p', { className: 'muted small', text: 'No skill left this round.' });
    const skill = el('select', { 'aria-label': 'Skill for ' + participant.name }, [el('option', { value: '', text: '-- Skill --' }),
      ...(dm ? CHALLENGE_SKILLS : skills).map(name => el('option', { value: name, text: name + (dm && !skills.includes(name) ? ' (used)' : '') }))]);
    const mode = el('select', { 'aria-label': 'Roll mode' }, [['normal', 'Normal'], ['advantage', 'Advantage'], ['disadvantage', 'Disadvantage']].map(([value, label]) => el('option', { value, text: label })));
    const send = action => {
      if (!skill.value) { message = 'Choose a skill first.'; isError = true; render(); return; }
      const override = dm && !skills.includes(skill.value);
      if (override && !window.confirm(participant.name + ' already used ' + skill.value + ' (or it was used this round). Allow it anyway?')) return;
      act('/challenges/' + view.id + '/turn', { characterId: participant.characterId, action, skill: skill.value, mode: mode.value, override },
        result => (result && result.lastRoll
          ? participant.name + ' — ' + skill.value + ' ' + result.lastRoll.total + (result.challenges.running && result.challenges.running.successes === null ? '.' : result.lastRoll.success ? ': success.' : ': failure.')
          : participant.name + ' helps: the next roll has Advantage.'));
    };
    const feature = dm && !participant.usedFeature
      ? (() => {
        const what = el('input', { type: 'text', maxlength: '200', placeholder: 'Spell, feature or item (e.g. Fly)', 'aria-label': 'Spell, feature or item' });
        return el('span', { className: 'challenge-feature' }, [what, button('✨ Counts as a success', () => {
          if (!what.value.trim()) { message = 'Say which spell, feature or item it was.'; isError = true; render(); return; }
          act('/challenges/' + view.id + '/turn', { characterId: participant.characterId, action: 'feature', what: what.value }, participant.name + "'s " + what.value.trim() + ' counts as a success.');
        }, 'btn btn-small btn-secondary', { title: 'Once per character per challenge: one success, no roll' })]);
      })()
      : null;
    return el('div', { className: 'challenge-turn' }, [
      skill, mode,
      button('🎲 Roll', () => send('check'), 'btn btn-small btn-green'),
      button('🤝 Help', () => send('help'), 'btn btn-small btn-secondary', { title: 'Instead of rolling: the next roller gets Advantage (this skill counts as used)' }),
      feature
    ]);
  }

  function challengeEndForm(view) {
    const ending = view.ending || { suggested: 'stopped', choices: Object.keys(CHALLENGE_OUTCOMES) };
    const outcome = el('select', { 'aria-label': 'How it ended' }, ending.choices.map(key => {
      const option = el('option', { value: key, text: CHALLENGE_OUTCOMES[key] });
      option.selected = key === ending.suggested;
      return option;
    }));
    const note = el('textarea', { rows: '2', maxlength: '2000', placeholder: 'What happened (the party sees it)', 'aria-label': 'What happened' });
    const post = el('input', { type: 'checkbox', checked: Boolean(data.adventure.threadUrl) || null });
    return el('details', { className: 'challenge-end', open: view.finishedBy ? true : null }, [
      el('summary', { className: 'small', text: view.finishedBy === 'failures'
        ? '⚠ The failures are used up: decide how it ends'
        : view.finishedBy === 'successes' ? '✓ The successes are in: end it' : 'End the skill challenge…' }),
      el('div', { className: 'wm-form' }, [
        outcome, note,
        el('label', { className: 'small' }, [post, " Post it in the adventure's Discord thread (Grimbrandt)"]),
        button('End it', () => act('/challenges/' + view.id + '/end', { outcome: outcome.value, note: note.value, post: post.checked },
          result => view.name + ' is over: ' + CHALLENGE_OUTCOMES[outcome.value] + '.' + (result && result.posted ? ' Posted in the thread.' : result && result.posted === false ? ' (Discord not reached.)' : '')), 'btn btn-small btn-gold')
      ])
    ]);
  }

  function challengeRunningSection() {
    const challenges = data.challenges || {};
    const view = challenges.running;
    if (!view) return null;
    const dm = secretsOpen();
    const mine = view.participants.filter(participant => participant.mine);
    const current = view.participants.find(participant => participant.turn);
    const notIn = dm ? data.party.filter(member => !view.participants.some(participant => participant.characterId === member.id)) : [];
    return el('section', { className: 'challenge-running' }, [
      el('div', { className: 'sheet-section-heading' }, [
        el('h3', { text: '🎯 ' + view.name }),
        dm ? el('span', { className: 'vitals-actions' }, [
          el('span', { className: 'tag gold', text: 'DC ' + view.dc }),
          button('⏭ Skip turn', () => act('/challenges/' + view.id + '/skip', {}, 'Turn skipped.'), 'btn btn-small btn-secondary'),
          button('⏸ Pause', () => act('/challenges/' + view.id + '/pause', {}, view.name + ' is paused. Resume it from Skill challenges below.'), 'btn btn-small btn-secondary')
        ]) : null
      ]),
      view.situation ? el('p', { className: 'small', text: view.situation }) : null,
      challengeTally(view),
      el('p', { className: 'small' }, [el('strong', { text: 'Round ' + view.round + '. ' }),
        ...(current ? ["It's ", el('strong', { text: current.name }), "'s turn."] : ['No one is taking part.']),
        view.helpBy ? ' 🤝 ' + view.helpBy + ' helped: the next roll has Advantage.' : '']),
      el('ol', { className: 'challenge-order' }, view.participants.map(participant => el('li', { className: participant.turn ? 'is-turn' : null }, [
        el('div', { className: 'challenge-row' }, [
          el('strong', { text: participant.name }),
          dm ? (() => {
            const input = el('input', { type: 'number', min: '-10', max: '50', value: participant.initiative ?? '', className: 'inventory-qty', placeholder: 'Init', 'aria-label': 'Initiative of ' + participant.name });
            input.addEventListener('change', () => act('/challenges/' + view.id + '/initiative', { characterId: participant.characterId, initiative: input.value }, 'Initiative set.'));
            return input;
          })() : el('span', { className: 'muted small', text: participant.initiative === null ? ' (no initiative yet)' : ' · ' + participant.initiative }),
          participant.usedSkills.length ? el('span', { className: 'muted small', text: ' used: ' + participant.usedSkills.join(', ') }) : null,
          participant.usedFeature ? el('span', { className: 'muted small', text: ' · ✨ used' }) : null,
          dm ? button('×', () => { if (window.confirm('Take ' + participant.name + ' out of the challenge?')) act('/challenges/' + view.id + '/participants', { characterId: participant.characterId, join: false }, participant.name + ' left the challenge.'); }, 'link-button small', { title: 'Take out of the challenge' }) : null
        ]),
        // On a character's turn: their player, or the DM for them.
        !view.finishedBy && participant.turn && (dm || participant.mine) ? challengeTurnControls(view, participant, dm) : null
      ]))),
      !dm && mine.length && !mine.some(participant => participant.turn) && !view.finishedBy
        ? el('p', { className: 'muted small', text: 'Roll initiative on your card to set your place in the order. On your turn, pick a skill and say how it helps.' })
        : null,
      dm && notIn.length ? (() => {
        const pick = el('select', { 'aria-label': 'Add to the challenge' }, [el('option', { value: '', text: '+ Add a party member…' }), ...notIn.map(member => el('option', { value: String(member.id), text: member.name }))]);
        pick.addEventListener('change', () => { if (pick.value) act('/challenges/' + view.id + '/participants', { characterId: Number(pick.value), join: true }, 'Added to the challenge.'); });
        return el('div', { className: 'table-filter' }, [pick]);
      })() : null,
      el('h5', { text: 'Turns' }),
      challengeLog(view, dm),
      dm ? challengeEndForm(view) : null
    ]);
  }

  // The DM's settings form (new, or a planned / paused challenge).
  function challengeSettingsForm(view, onSave) {
    const current = view || { name: '', situation: '', successesNeededSet: 6, failuresAllowedSet: 3, dc: 15, skills: [], showTally: true };
    const name = el('input', { type: 'text', maxlength: '100', value: current.name, placeholder: 'e.g. Escape the gnolls by river', 'aria-label': 'Name' });
    const situation = el('textarea', { rows: '2', maxlength: '2000', placeholder: 'The situation (the party sees it)', 'aria-label': 'Situation' });
    situation.value = current.situation || '';
    const successes = el('select', { 'aria-label': 'Successes needed' }, [[6, '6 — standard'], [9, '9 — hard'], [12, '12 — very hard']].map(([value, label]) => {
      const option = el('option', { value: String(value), text: label }); option.selected = value === current.successesNeededSet; return option;
    }));
    if (![6, 9, 12].includes(current.successesNeededSet)) successes.append(Object.assign(el('option', { value: String(current.successesNeededSet), text: String(current.successesNeededSet) }), { selected: true }));
    const failures = el('input', { type: 'number', min: '1', max: '10', value: String(current.failuresAllowedSet), className: 'inventory-qty', 'aria-label': 'Failures allowed' });
    const dc = el('input', { type: 'number', min: '1', max: '40', value: String(current.dc), className: 'inventory-qty', 'aria-label': 'DC (hidden)' });
    const presets = el('span', { className: 'challenge-presets' }, DC_PRESETS.map(([label, value]) => button(label + ' ' + value, () => { dc.value = String(value); }, 'challenge-chip', { title: 'Set the DC to ' + value })));
    const skillBoxes = CHALLENGE_SKILLS.map(skill => ({ skill, input: el('input', { type: 'checkbox', checked: current.skills.includes(skill) || null }) }));
    const tally = el('input', { type: 'checkbox', checked: current.showTally || null });
    return el('div', { className: 'wm-form challenge-form' }, [
      name, situation,
      el('div', { className: 'challenge-settings' }, [
        el('label', {}, [el('span', { text: 'Successes needed' }), successes]),
        el('label', {}, [el('span', { text: 'Failures allowed' }), failures]),
        el('div', { className: 'challenge-dc' }, [el('label', {}, [el('span', { text: 'DC (hidden from players)' }), dc]), presets])
      ]),
      el('details', {}, [el('summary', { className: 'small', text: 'Fitting skills (for your reference)' }),
        el('div', { className: 'challenge-skill-grid' }, skillBoxes.map(box => el('label', { className: 'small' }, [box.input, ' ' + box.skill])))]),
      el('label', { className: 'small' }, [tally, ' Players see the tally (successes and failures)']),
      button(view ? 'Save' : 'Create skill challenge', () => onSave({
        name: name.value, situation: situation.value, successesNeeded: Number(successes.value), failuresAllowed: Number(failures.value),
        dc: Number(dc.value), skills: skillBoxes.filter(box => box.input.checked).map(box => box.skill), showTally: tally.checked
      }), 'btn btn-small btn-green')
    ]);
  }

  function challengePlanner() {
    const challenges = data.challenges || {};
    const finished = challenges.finished || [];
    if (!secretsOpen()) {
      const prepared = challenges.prepared || 0;
      return finished.length || prepared ? el('section', { className: 'adventure-challenges' }, [
        prepared ? el('p', { className: 'muted small', text: prepared + ' skill challenge' + (prepared === 1 ? ' is' : 's are') + " prepared by this adventure's DM." }) : null,
        finished.length ? el('details', {}, [el('summary', { className: 'small', text: '🎯 ' + finished.length + ' skill challenge' + (finished.length === 1 ? '' : 's') + ' so far' }),
          el('ul', {}, finished.map(item => el('li', { className: 'small' }, [el('strong', { text: item.name }), ' — ' + (item.outcomeText || ''), item.note ? el('p', { className: 'muted small', text: item.note }) : null])))]) : null
      ]) : null;
    }
    if (data.adventure.status !== 'active' && !finished.length) return null;
    const waiting = (challenges.list || []).filter(item => item.status === 'planned' || item.status === 'paused');
    return el('section', { className: 'adventure-challenges' }, [
      el('div', { className: 'sheet-section-heading' }, [el('h3', { text: '🎯 Skill challenges' }), el('span', { className: 'muted small', text: 'Only you (and the Root DM) see these until you run one.' })]),
      el('p', { className: 'muted small', text: 'Successes before failures: characters take turns in initiative order, each skill once per character and once per round. You judge each turn: a roll counts at once, "+5 DC" makes it a stretch, "Void" takes it back.' }),
      data.adventure.status === 'active' ? el('details', { className: 'challenge-new' }, [el('summary', { className: 'small', text: '+ New skill challenge' }),
        challengeSettingsForm(null, settings => act('/challenges', settings, 'Skill challenge "' + settings.name.trim() + '" created.'))]) : null,
      ...waiting.map(item => el('details', { className: 'challenge-card' }, [
        el('summary', {}, [el('strong', { text: item.name }), el('span', { className: 'muted small', text: ' · ' + item.successesNeededSet + ' successes · ' + item.failuresAllowedSet + ' failures · DC ' + item.dc + (item.status === 'paused' ? ' · paused (' + item.successes + ' / ' + item.failures + ')' : '') })]),
        el('div', { className: 'vitals-actions' }, [
          item.status === 'paused'
            ? button('▶ Resume', () => act('/challenges/' + item.id + '/resume', {}, item.name + ' resumes.'), 'btn btn-small btn-green')
            : button('▶ Run', () => act('/challenges/' + item.id + '/run', {}, item.name + ' begins: the party sees it now.'), 'btn btn-small btn-green', { title: 'The party joins; they roll initiative for the turn order' }),
          item.status === 'paused' ? challengeEndForm(item) : null,
          item.status === 'planned' ? button('Delete', () => { if (window.confirm('Delete "' + item.name + '"?')) act('/challenges/' + item.id + '/delete', {}, item.name + ' deleted.'); }, 'btn btn-small btn-red') : null
        ]),
        challengeSettingsForm(item, settings => act('/challenges/' + item.id, settings, item.name + ' saved.'))
      ])),
      finished.length ? el('details', {}, [el('summary', { className: 'small', text: finished.length + ' finished' }),
        el('ul', {}, finished.map(item => el('li', { className: 'small' }, [el('strong', { text: item.name }), ' — ' + (item.outcomeText || ''),
          button('Delete', () => act('/challenges/' + item.id + '/delete', {}, item.name + ' deleted.'), 'link-button small')])))]) : null
    ]);
  }

  // ─── Sessions (also /schedule in the Discord thread; each side shows the other's) ───
  let scheduleOpen = false;
  function sessionInputs(values) {
    const date = el('input', { type: 'date', value: values.date || '', 'aria-label': 'Date' });
    const time = el('input', { type: 'time', step: '900', value: values.time || '20:00', 'aria-label': 'Start (Polish time)' });
    const hours = el('input', { type: 'number', min: '0.5', max: '12', step: '0.5', value: String(values.hours || 4), className: 'inventory-qty', 'aria-label': 'Hours' });
    return { date, time, hours, nodes: [date, time, el('label', { className: 'small' }, [hours, ' h'])] };
  }
  function sessionMessage(result, done) {
    const note = result.note || {};
    return done + (note.posted ? ' Announced in the Discord thread.' : ' (Discord not reached: announce it yourself.)') +
      (note.eventProblem ? ' Server event: ' + note.eventProblem + '.' : '') +
      (note.clashes && note.clashes.length ? ' ⚠️ You are also in ' + note.clashes.join(', ') + ' then.' : '');
  }
  // Booking while a session is already coming up asks first: move it (one
  // calendar entry, one server event) or add another session on purpose.
  function askMoveOrAdd(box, sessions, onMove, onAdd) {
    box.replaceChildren(
      el('span', { text: (sessions.length === 1 ? 'A session is already coming up' : sessions.length + ' sessions are already coming up') + '. Move one to this time, or add another session?' }),
      ...sessions.slice(0, 4).map(session => button('Move ' + session.text, () => onMove(session.id))),
      button('Add another session', onAdd, 'btn btn-small btn-secondary'),
      button('Back', () => { box.hidden = true; }, 'btn btn-small btn-secondary'));
    box.hidden = false;
  }
  function scheduleSection() {
    const schedule = data.schedule || {};
    if (!data.canManage || data.adventure.status !== 'active') return null;
    const sessions = schedule.sessions || [];
    const book = sessionInputs({});
    const rows = sessions.map(session => {
      const inputs = sessionInputs(session);
      return el('li', {}, [
        el('strong', { text: session.text }), ' ',
        el('span', { className: 'schedule-move' }, [...inputs.nodes,
          button('Move', () => act('/sessions/' + session.id, { date: inputs.date.value, time: inputs.time.value, hours: inputs.hours.value }, result => sessionMessage(result, 'Session moved.')), 'btn btn-small'),
          button('Cancel', () => {
            if (window.confirm('Cancel the session on ' + session.text + '? Everyone in it is told in the thread.')) act('/sessions/' + session.id + '/cancel', {}, result => sessionMessage(result, 'Session cancelled.'));
          }, 'btn btn-small btn-red')])
      ]);
    });
    const choice = el('div', { className: 'table-filter schedule-choice small' });
    choice.hidden = true;
    const bookValues = () => ({ date: book.date.value, time: book.time.value, hours: book.hours.value });
    const bookNew = () => act('/sessions', bookValues(), result => sessionMessage(result, 'Session booked.'));
    return el('details', { className: 'sheet-card schedule-panel', open: scheduleOpen || null, ontoggle: null }, [
      el('summary', { text: '📅 Sessions' + (sessions.length ? ' (' + sessions.length + ' coming)' : '') }),
      el('p', { className: 'muted small', text: "Polish time. Changes here are announced in the adventure's Discord thread and move its server event; /schedule there shows up here." }),
      sessions.length ? el('ul', { className: 'schedule-list' }, rows) : el('p', { className: 'muted small', text: 'No session booked yet.' }),
      el('div', { className: 'table-filter' }, [el('span', { className: 'small', text: 'Book a session:' }), ...book.nodes,
        button('Book', () => {
          if (!sessions.length) return bookNew();
          return askMoveOrAdd(choice, sessions, id => act('/sessions/' + id, bookValues(), result => sessionMessage(result, 'Session moved.')), bookNew);
        }, 'btn btn-small btn-green')]),
      choice
    ]);
  }

  // Zero XP is allowed; Grimbrandt only checks it was meant.
  const ZERO_XP_QUESTION = 'Grimbrandt pauses, quill in the air. Zero XP for this one?\n\nIt is not his place to judge, only to remember.';

  // The finish form's values, kept here: a live refresh rebuilds the form.
  let finishDraft = null;
  function startFinishing() {
    finishDraft = {
      xp: String(data.adventure.xp ?? 1), title: data.adventure.title, notes: data.adventure.notes || '', reward: '',
      each: '', dm: '200', gold: {}, dmGold: {}, items: [], add: { kind: 'catalog', name: '', variant: '', quantity: '1', description: '', characterId: '' }
    };
    finishing = true;
    loadLootLists();
    render();
  }

  // The catalog and the magic items, for the item picker (loaded once).
  let lootLists = null;
  async function loadLootLists() {
    if (lootLists) return;
    lootLists = { catalog: [], magic: [] };
    try {
      const [catalog, magic] = await Promise.all([
        fetch('/api/catalog/sheet-items').then(response => response.json()),
        fetch('/api/rules/magic-items').then(response => response.json())
      ]);
      lootLists = { catalog: catalog.items || [], magic: magic.items || [] };
    } catch (error) {
      lootLists = null;
      message = 'Could not load the item lists: ' + error.message;
      isError = true;
    }
    render();
  }

  // Gold typed as gp ("12.5") → copper; null if it isn't an amount.
  const gpToCp = value => {
    const text = String(value ?? '').trim().replace(',', '.');
    if (!text) return 0;
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
    return Math.round(Number(text) * 100);
  };
  // 1250 → "12 gp 5 sp" (as currency.js formatCp writes it).
  const cpText = cp => {
    const parts = [[Math.floor(cp / 100), 'gp'], [Math.floor((cp % 100) / 10), 'sp'], [cp % 10, 'cp']]
      .filter(([amount]) => amount).map(([amount, coin]) => amount.toLocaleString('en-US') + ' ' + coin);
    return parts.join(' ') || '0 gp';
  };

  function lootSection(draft) {
    const party = data.party;
    const nameOf = id => (party.find(member => member.id === id) || {}).name || '?';
    const gpInput = (value, label, onInput) => {
      const input = el('input', { type: 'text', inputmode: 'decimal', value, placeholder: '0', className: 'inventory-qty loot-gp', 'aria-label': label });
      input.addEventListener('input', () => { input.classList.remove('is-default'); onInput(input.value); input.classList.toggle('is-invalid', gpToCp(input.value) === null); });
      if (gpToCp(value) === null) input.classList.add('is-invalid');
      return input;
    };

    // Gold for each party member: the base amount, or their own.
    const memberInputs = party.map(member => {
      const own = Object.prototype.hasOwnProperty.call(draft.gold, member.id);
      const input = gpInput(own ? draft.gold[member.id] : draft.each, 'Gold for ' + member.name, value => { draft.gold[member.id] = value; update(); });
      if (!own) input.classList.add('is-default');
      return { member, input };
    });
    const each = gpInput(draft.each, 'Gold for each party member (gp)', value => {
      draft.each = value;
      memberInputs.forEach(row => {
        if (!Object.prototype.hasOwnProperty.call(draft.gold, row.member.id)) row.input.value = value;
      });
      update();
    });

    // The DM's gold: 200 gp unless changed, split across their characters; the rest is banked.
    const dmLinked = Boolean(data.adventure.dmPlayerId);
    const dmInputs = (data.dmCharacters || []).map(character => ({
      character,
      input: gpInput(draft.dmGold[character.id] || '', 'DM gold for ' + character.name, value => { draft.dmGold[character.id] = value; update(); })
    }));
    const dmTotal = gpInput(draft.dm, 'Gold for the DM (gp)', value => { draft.dm = value; update(); });
    const bankLine = el('p', { className: 'small muted' });
    function update() {
      const shareCp = gpToCp(draft.dm) || 0;
      const given = Object.values(draft.dmGold).reduce((sum, value) => sum + (gpToCp(value) || 0), 0);
      const left = shareCp - given;
      bankLine.textContent = !dmLinked ? 'No gold for the DM: the DM is not linked to a player.' : left < 0
        ? '⚠ That is ' + cpText(-left) + ' more than the DM\'s gold.'
        : left ? cpText(left) + ' goes to ' + (data.adventure.dm || 'the DM') + "'s DM gold bank, to hand out later." : 'Nothing left for the bank.';
      bankLine.classList.toggle('is-error', left < 0);
    }
    update();

    // Items: what is planned, and a row to add one.
    const add = draft.add;
    const listId = 'loot-items-' + add.kind;
    const options = add.kind === 'catalog' ? (lootLists ? lootLists.catalog : []).filter(item => !item.magic).map(item => item.name)
      : add.kind === 'magic' ? (lootLists ? lootLists.magic : []).map(item => item.name) : [];
    const magicMatch = add.kind === 'magic' && lootLists ? lootLists.magic.find(item => item.name.toLowerCase() === add.name.trim().toLowerCase()) : null;
    const kind = el('select', { 'aria-label': 'Kind of item' }, [['catalog', 'Catalog'], ['magic', 'Magic item'], ['custom', 'Custom']].map(([value, text]) => el('option', { value, text, selected: add.kind === value || null })));
    kind.addEventListener('change', () => { add.kind = kind.value; add.name = ''; add.variant = ''; render(); });
    const name = el('input', { type: 'text', list: options.length ? listId : null, value: add.name, placeholder: add.kind === 'custom' ? 'Item name' : (lootLists ? 'Search…' : 'Loading the list…'), 'aria-label': 'Item' });
    name.addEventListener('input', () => { add.name = name.value; });
    name.addEventListener('change', () => { add.name = name.value; render(); });
    const variant = magicMatch && magicMatch.variants.length
      ? el('select', { 'aria-label': 'Variant' }, [el('option', { value: '', text: 'Which one?' }), ...magicMatch.variants.map(entry => el('option', { value: entry.label, text: entry.label, selected: add.variant === entry.label || null }))])
      : null;
    if (variant) variant.addEventListener('change', () => { add.variant = variant.value; });
    const quantity = el('input', { type: 'number', min: '1', max: '999', value: add.quantity, className: 'inventory-qty', 'aria-label': 'Quantity' });
    quantity.addEventListener('input', () => { add.quantity = quantity.value; });
    const recipient = el('select', { 'aria-label': 'For' }, [el('option', { value: '', text: 'For…' }), ...party.map(member => el('option', { value: String(member.id), text: member.name, selected: add.characterId === String(member.id) || null }))]);
    recipient.addEventListener('change', () => { add.characterId = recipient.value; });
    const description = add.kind === 'custom' ? el('input', { type: 'text', maxlength: '2000', value: add.description, placeholder: 'Description (optional)', 'aria-label': 'Description' }) : null;
    if (description) description.addEventListener('input', () => { add.description = description.value; });
    const addButton = button('Add', () => {
      const itemName = add.name.trim();
      const fail = text => { message = text; isError = true; render(); };
      if (!itemName) return fail('Choose an item.');
      if (!add.characterId) return fail('Choose who gets ' + itemName + '.');
      const count = Number(add.quantity);
      if (!Number.isInteger(count) || count < 1 || count > 999) return fail('Quantity: 1 to 999.');
      const item = { kind: add.kind, characterId: Number(add.characterId), quantity: count, label: itemName };
      if (add.kind === 'catalog') {
        const row = (lootLists ? lootLists.catalog : []).find(entry => entry.name.toLowerCase() === itemName.toLowerCase());
        if (!row) return fail(itemName + ' is not in the catalog. Pick it from the list, or make it a custom item.');
        Object.assign(item, { catalogId: row.id, label: row.name });
      } else if (add.kind === 'magic') {
        if (!magicMatch) return fail(itemName + ' is not a magic item from the list.');
        if (magicMatch.variants.length && !add.variant) return fail('Choose which ' + magicMatch.name + '.');
        Object.assign(item, { name: magicMatch.name, variant: add.variant || null, label: magicMatch.name + (add.variant ? ' (' + add.variant + ')' : '') });
      } else {
        Object.assign(item, { name: itemName, description: add.description.trim() });
      }
      draft.items.push(item);
      Object.assign(add, { name: '', variant: '', quantity: '1', description: '' });
      message = '';
      render();
    }, 'btn btn-small btn-green');

    return el('div', { className: 'adventure-loot' }, [
      el('h5', { text: '💰 Loot' }),
      el('div', { className: 'table-filter' }, [el('label', { className: 'table-filter-level' }, ['Gold each (gp) ', each])]),
      party.length ? el('div', { className: 'loot-members' }, memberInputs.map(row => el('label', { className: 'small' }, [row.member.name + ' ', row.input]))) : null,
      dmLinked ? el('div', { className: 'table-filter' }, [
        el('label', { className: 'table-filter-level' }, ['Gold for the DM (gp) ', dmTotal]),
        el('span', { className: 'small muted', text: '200 gp per adventure. Change it if this one should give more or less.' })
      ]) : null,
      dmLinked && dmInputs.length ? el('div', { className: 'loot-members' }, [
        el('span', { className: 'small muted', text: 'Give it to:' }),
        ...dmInputs.map(row => el('label', { className: 'small' }, [row.character.name + ' ', row.input]))
      ]) : null,
      bankLine,
      draft.items.length ? el('ul', { className: 'loot-items' }, draft.items.map((item, index) => el('li', { className: 'small' }, [
        (item.kind === 'magic' ? '✨ ' : item.kind === 'custom' ? '✎ ' : '🎒 ') + (item.quantity > 1 ? item.quantity + ' × ' : '') + item.label + ' → ' + nameOf(item.characterId) + ' ',
        button('✕', () => { draft.items.splice(index, 1); render(); }, 'btn btn-small btn-secondary', { 'aria-label': 'Remove ' + item.label })
      ]))) : null,
      el('div', { className: 'table-filter' }, [
        el('span', { className: 'small', text: 'Item:' }), kind, name, variant, quantity, recipient, description, addButton,
        options.length ? el('datalist', { id: listId }, options.map(value => el('option', { value }))) : null
      ])
    ]);
  }

  function finishForm() {
    const draft = finishDraft;
    const xp = el('input', { type: 'number', min: '0', max: '20', value: draft.xp, className: 'inventory-qty', 'aria-label': 'XP for each party member' });
    // The DM gets the same XP as the party: to a character, or banked as DM points.
    const reward = el('select', { 'aria-label': 'DM reward' });
    const rewardLabels = () => {
      // The adventure's XP, at least 1 (db/adventures.js dmRewardFor).
      const amount = Math.max(1, Number(xp.value) || 0);
      const options = [...reward.options];
      options[0].text = data.adventure.dm ? 'Bank ' + amount + ' DM point' + (amount === 1 ? '' : 's') + ' with ' + data.adventure.dm : 'No DM reward (DM not linked to a player)';
      data.dmCharacters.forEach((character, index) => {
        options[index + 1].text = '+' + amount + ' XP to ' + character.name + ' (Lvl ' + character.level + ', ' + character.xp + ' XP)';
      });
    };
    reward.add(new Option('', ''));
    data.dmCharacters.forEach(character => reward.add(new Option('', String(character.id), false, draft.reward === String(character.id))));
    rewardLabels();
    xp.addEventListener('input', () => { draft.xp = xp.value; rewardLabels(); });
    reward.addEventListener('change', () => { draft.reward = reward.value; });
    const title = el('input', { type: 'text', maxlength: '200', value: draft.title, 'aria-label': 'Adventure title' });
    title.addEventListener('input', () => { draft.title = title.value; });
    const notes = el('textarea', { rows: '3', maxlength: '4000', placeholder: 'What happened? (shown in the adventure history)', 'aria-label': 'Session notes' });
    notes.value = draft.notes;
    notes.addEventListener('input', () => { draft.notes = notes.value; });
    const finish = button('Finish adventure & give rewards', async () => {
      const count = data.party.length;
      const partyIds = data.party.map(member => member.id);
      const fail = text => { message = text; isError = true; render(); };
      const each = gpToCp(draft.each);
      if (each === null) return fail('Gold each: an amount in gp, like 25 or 12.5.');
      const dm = String(draft.dm).trim() ? gpToCp(draft.dm) : null;
      if (data.adventure.dmPlayerId && dm === null) return fail('Gold for the DM: an amount in gp, like 200 (or 0 for none).');
      const characters = {};
      for (const [id, value] of Object.entries(draft.gold)) {
        if (!partyIds.includes(Number(id))) continue;
        const cp = gpToCp(value);
        if (cp === null) return fail('Gold for ' + (data.party.find(member => member.id === Number(id)) || {}).name + ': an amount in gp.');
        characters[id] = cp;
      }
      const dmGold = [];
      for (const [id, value] of Object.entries(draft.dmGold)) {
        const cp = gpToCp(value);
        if (cp === null) return fail("The DM's gold: an amount in gp.");
        if (cp && (data.dmCharacters || []).some(character => character.id === Number(id))) dmGold.push({ characterId: Number(id), cp });
      }
      const items = draft.items.filter(item => partyIds.includes(item.characterId));
      const goldOf = id => (Object.prototype.hasOwnProperty.call(characters, id) ? characters[id] : each);
      const partyGold = partyIds.reduce((sum, id) => sum + goldOf(id), 0);
      if (Number(draft.xp) === 0 && !window.confirm(ZERO_XP_QUESTION)) return;
      const lines = ['Finish "' + draft.title + '"? ' + count + ' character' + (count === 1 ? '' : 's') + ' get ' + draft.xp + ' XP each.'];
      if (partyGold) lines.push('Gold: ' + cpText(partyGold) + ' for the party.');
      if (data.adventure.dmPlayerId) lines.push('Gold for the DM' + (data.adventure.dm ? ' (' + data.adventure.dm + ')' : '') + ': ' + cpText(dm) + '.');
      if (items.length) lines.push(items.length + ' item' + (items.length === 1 ? '' : 's') + ' handed out.');
      if (partyGold || items.length || dm) lines.push('Gold and items stay given, even if the adventure is edited later.');
      if (!window.confirm(lines.join('\n'))) return;
      const result = await act('/finish', {
        xp: Number(draft.xp), dmCharacterId: draft.reward ? Number(draft.reward) : null, notes: draft.notes, title: draft.title,
        loot: { gold: { each, dm, characters }, dmGold, items: items.map(({ label, ...item }) => item) }
      }, res => 'Adventure finished: ' + res.party + ' character(s) got ' + res.xp + ' XP' +
        (res.loot && res.loot.gold ? ', ' + res.loot.gold + ' purse(s) filled' : '') +
        (res.loot && res.loot.items ? ', ' + res.loot.items + ' item(s) given' : '') +
        (res.loot && res.loot.dmGold && res.loot.dmGold.banked ? '; ' + cpText(res.loot.dmGold.banked) + ' banked as DM gold' : '') + '.');
      if (result) {
        finishing = false;
        finishDraft = null;
        load();
      }
    }, 'btn btn-green');
    return el('div', { className: 'spell-picker adventure-finish' }, [
      el('h4', { text: 'Finish the adventure' }),
      el('div', { className: 'table-filter' }, [
        el('label', { className: 'table-filter-level' }, ['Title ', title]),
        el('label', { className: 'table-filter-level' }, ['XP each ', xp]),
        reward
      ]),
      lootSection(draft),
      notes,
      el('div', { className: 'vitals-actions' }, [finish, button('Not yet', () => { finishing = false; render(); }, 'btn btn-small btn-secondary')])
    ]);
  }

  // An adventure made in the panel: pick one of the open threads to tie it to.
  let threadPicker = null;
  function threadSection() {
    if (threadPicker) return threadPicker;
    const select = el('select', { 'aria-label': 'Discord thread' }, [el('option', { value: '', text: 'Loading open threads…' })]);
    const status = el('small', { className: 'muted', role: 'status' });
    const link = button('Link thread', async () => {
      if (!select.value) { status.textContent = 'Choose a thread first.'; return; }
      link.disabled = true;
      try {
        await api('/thread', { threadId: select.value });
        threadPicker = null;
        message = 'Linked to the Discord thread.';
        isError = false;
        load();
      } catch (error) {
        status.textContent = error.message;
        link.disabled = false;
      }
    }, 'btn btn-small btn-gold');
    threadPicker = el('div', { className: 'table-filter thread-link' }, [
      el('span', { className: 'muted small', text: 'No Discord thread yet:' }), select, link, status
    ]);
    api('/threads').then(result => {
      select.replaceChildren(el('option', { value: '', text: result.threads.length ? 'Choose an open thread…' : 'No open threads without an adventure' }),
        ...result.threads.map(thread => el('option', { value: thread.id, text: thread.name + (thread.createdAt ? ' (' + thread.createdAt.slice(0, 10) + ')' : '') })));
    }).catch(error => {
      select.replaceChildren(el('option', { value: '', text: 'Could not load threads' }));
      status.textContent = error.message;
    });
    return threadPicker;
  }

  // Speaking in Discord from the table: the DM as Grimbrandt or a Notable NPC,
  // a player as their own character in the party; in the adventure's thread or
  // the speak channel. Built once, so a reload does not wipe a half-written
  // message; the last speaker and place are remembered per adventure.
  let speakBox = null;
  const remember = (key, value) => { try { if (value === undefined) return localStorage.getItem(key) || ''; localStorage.setItem(key, value); } catch (error) { /* private window */ } return ''; };
  const ownCharacters = () => (data.party || []).filter(member => member.playerId === data.viewerId);
  function speakSection() {
    const mine = ownCharacters();
    const active = data.adventure.status === 'active';
    if (!data.canManage && !(active && mine.length)) return null;
    if (!speakBox) {
      const speaker = el('select', { 'aria-label': 'Speak as' });
      const place = el('select', { 'aria-label': 'Send to' });
      const text = window.DiscordEditor.create({ placeholder: 'What do they say? Format it with the buttons, or type Markdown as in Discord.' });
      const status = el('small', { className: 'muted', role: 'status' });
      const files = window.PostFiles.attach(text);
      const send = button('Send', async () => {
        if (text.isEmpty() && !files.hasFiles()) { status.textContent = 'Write a message first.'; return; }
        if (!place.value) { status.textContent = 'Choose where to send it.'; return; }
        send.disabled = true;
        status.textContent = 'Sending…';
        const [kind, id] = speaker.value.split(':');
        try {
          const fileIds = files.hasFiles() ? await files.upload(percent => { status.textContent = 'Uploading… ' + percent + '%'; }) : [];
          if (fileIds.length) status.textContent = 'Sending…';
          const result = await api('/message', {
            npcId: kind === 'npc' ? Number(id) : null,
            characterId: kind === 'char' ? Number(id) : null,
            target: place.value,
            text: text.markdown(),
            fileIds
          });
          remember('speak-npc-' + adventureId, speaker.value);
          remember('speak-place-' + adventureId, place.value);
          text.clear();
          files.clear();
          status.textContent = 'Sent as ' + result.as + (result.webhook ? '.' : ' (by the bot: it needs the Manage Webhooks permission to use the name itself).');
        } catch (error) {
          status.textContent = error.message;
        } finally {
          send.disabled = false;
        }
      }, 'btn btn-small btn-gold');
      text.onSubmit(() => send.click());
      speakBox = el('details', { className: 'sheet-card speak-box' }, [
        el('summary', { text: '💬 Speak in Discord' }),
        el('div', { className: 'table-filter' }, [
          el('label', { className: 'table-filter-level' }, ['Speak as ', speaker]),
          el('label', { className: 'table-filter-level' }, ['Send to ', place])
        ]),
        text.node,
        files.node,
        el('div', { className: 'vitals-actions' }, [send, status])
      ]);
      speakBox.speaker = speaker;
      speakBox.place = place;
      speakBox.channelName = null;
      fetch('/api/speak-channel').then(response => response.json()).then(channel => {
        speakBox.channelName = channel && channel.name ? '#' + channel.name : null;
        fillPlaces();
      }).catch(() => {});
    }
    // The adventure thread (when it has one) and the speak channel.
    function fillPlaces() {
      const select = speakBox.place;
      const chosen = select.options.length ? select.value : remember('speak-place-' + adventureId);
      select.replaceChildren(...[
        data.adventure.threadUrl ? el('option', { value: 'thread', text: 'The adventure thread' }) : null,
        el('option', { value: 'channel', text: speakBox.channelName || 'The roleplay channel' })
      ].filter(Boolean));
      select.value = [...select.options].some(entry => entry.value === chosen) ? chosen : select.options[0].value;
    }
    fillPlaces();
    // Your characters, then (the DM) Grimbrandt, the NPCs at the table, the
    // other Notable NPCs and the rest of the party. The choice survives reloads (remembered per adventure).
    const select = speakBox.speaker;
    let chosen = select.options.length ? select.value : remember('speak-npc-' + adventureId);
    if (/^\d+$/.test(chosen)) chosen = 'npc:' + chosen; // saved before characters could speak
    const option = (kind, entry) => el('option', { value: kind + ':' + entry.id, text: entry.name });
    const atTable = data.canManage ? data.npcs || [] : [];
    const others = data.canManage ? (data.npcCandidates || []).filter(npc => !atTable.some(entry => entry.id === npc.id)) : [];
    const party = data.canManage ? (data.party || []).filter(member => member.playerId !== data.viewerId) : [];
    select.replaceChildren(...[
      mine.length ? el('optgroup', { label: 'Your characters' }, mine.map(member => option('char', member))) : null,
      data.canManage ? el('option', { value: '', text: 'Grimbrandt (the chronicler)' }) : null,
      atTable.length ? el('optgroup', { label: 'At the table' }, atTable.map(npc => option('npc', npc))) : null,
      others.length ? el('optgroup', { label: 'Other Notable NPCs' }, others.map(npc => option('npc', npc))) : null,
      party.length ? el('optgroup', { label: 'The party' }, party.map(member => option('char', member))) : null
    ].filter(Boolean));
    select.value = [...select.options].some(entry => entry.value === chosen) ? chosen : select.options[0].value;
    return speakBox;
  }

  // The party's latest rolls (made on their sheets or here by the DM).
  function rollLog() {
    // The party's rolls and the monsters' (all for the DM, revealed ones for the party), newest first.
    const rolls = [...(data.rolls || []), ...(data.encounterRolls || [])]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || (b.id || 0) - (a.id || 0))
      .slice(0, 30);
    if (!rolls.length) return el('p', { className: 'muted small', text: 'No rolls yet. Rolls made on the party\'s character sheets show up here.' });
    return el('section', { className: 'sheet-card roll-log' }, [
      el('h4', { text: 'Latest rolls' }),
      el('ol', {}, rolls.map(roll => el('li', { className: [roll.natural === 20 ? 'nat20' : roll.natural === 1 ? 'nat1' : '', roll.kind === 'monster' ? 'is-monster' : ''].join(' ').trim() || null }, [
        el('span', { className: 'roll-log-total', text: roll.total === null ? '🔒' : String(roll.total) }),
        el('strong', { text: (roll.kind === 'monster' ? '⚔ ' : '') + roll.character }), ' — ' + roll.label,
        roll.mode && roll.mode !== 'normal' ? el('span', { className: 'muted small', text: ' (' + roll.mode + ')' }) : null,
        roll.private ? el('span', { className: 'tag gold', text: 'GM only' }) : null,
        roll.kind === 'monster' && !roll.revealed ? el('span', { className: 'tag gold', text: '🔒 hidden' }) : null,
        roll.kind === 'monster' && !roll.revealed && secretsOpen()
          ? button('Reveal', () => act('/encounter-rolls/' + roll.id + '/reveal', {}, roll.character + ': ' + roll.label + ' is shown to the party.'), 'link-button small', { title: 'Show this roll to the party' })
          : null,
        roll.kind === 'monster' && roll.revealed && secretsOpen() ? el('span', { className: 'muted small', text: ' (shown)' }) : null,
        el('span', { className: 'muted small', text: ' ' + (roll.text || '').replace(/~~(\d+)~~/g, '($1)') + ' · ' + String(roll.createdAt || '').slice(11, 16) })
      ])))
    ]);
  }

  // ─── Cards you can move ───────────────────────────────────────────────────
  // Party, NPC and creature cards keep the order you drag them into (by their
  // ⠿ handle), per adventure and per browser. Pointer events, so it works with
  // a mouse and on a touch screen. While a card is being dragged the table
  // doesn't redraw (a live update waits until it's dropped).
  const orderKey = list => 'grimbold.order.' + adventureId + '.' + list;
  function savedOrder(list) {
    try { return JSON.parse(localStorage.getItem(orderKey(list)) || '[]'); } catch { return []; }
  }
  function saveOrder(list, keys) {
    try {
      if (keys) localStorage.setItem(orderKey(list), JSON.stringify(keys));
      else localStorage.removeItem(orderKey(list));
    } catch { /* private window: the order is just not kept */ }
  }
  let dragging = null;
  let renderWaiting = false;

  // items: the list; keyOf(item): its id; build(item): its card element.
  // Returns the container (className) with the cards in the saved order.
  function arrangeable(list, items, keyOf, build, className) {
    const saved = savedOrder(list).map(String);
    const position = item => { const index = saved.indexOf(String(keyOf(item))); return index < 0 ? Infinity : index; };
    const ordered = items.map((item, index) => ({ item, index }))
      .sort((a, b) => position(a.item) - position(b.item) || a.index - b.index).map(entry => entry.item);
    const container = el('div', { className: className + ' arrangeable' });
    ordered.forEach(item => {
      const card = build(item);
      card.dataset.orderKey = String(keyOf(item));
      card.classList.add('is-arrangeable');
      const handle = el('span', { className: 'drag-handle', title: 'Drag to move this card', 'aria-hidden': 'true', text: '⠿' });
      handle.addEventListener('pointerdown', event => startDrag(event, list, container, card));
      card.prepend(handle);
      container.append(card);
    });
    const wrap = el('div', { className: 'arrangeable-wrap' }, [container]);
    if (saved.length && items.length > 1) {
      wrap.append(el('p', { className: 'arrange-reset' }, [button('↺ Original order', () => { saveOrder(list, null); render(); }, 'link-button small', { title: 'Forget the order you dragged the cards into' })]));
    }
    return wrap;
  }

  // The card moves in the page as you drag. Moving it drops any pointer
  // capture, so the drag listens on the whole window, not on the handle.
  function startDrag(event, list, container, card) {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    dragging = { list, container, card };
    card.classList.add('is-dragging');
    document.body.classList.add('is-arranging');
    let lastY = event.clientY;
    const move = moveEvent => {
      lastY = moveEvent.clientY;
      const under = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
      const target = under && under.closest('[data-order-key]');
      if (!target || target === card || target.parentElement !== container) return;
      const box = target.getBoundingClientRect();
      // Rows (lines) go by height; a grid by the side of the card you're over.
      const wide = box.width > container.getBoundingClientRect().width * 0.8;
      const after = wide ? moveEvent.clientY > box.top + box.height / 2 : moveEvent.clientX > box.left + box.width / 2;
      const next = after ? target.nextSibling : target;
      if (next !== card && card.nextSibling !== next) container.insertBefore(card, next);
    };
    // Near the top or bottom of the window, the page scrolls along.
    const scroller = setInterval(() => {
      if (lastY < 60) window.scrollBy(0, -12);
      else if (lastY > window.innerHeight - 60) window.scrollBy(0, 12);
    }, 30);
    const end = () => {
      clearInterval(scroller);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      card.classList.remove('is-dragging');
      document.body.classList.remove('is-arranging');
      saveOrder(list, [...container.children].map(child => child.dataset.orderKey).filter(Boolean));
      dragging = null;
      render();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
  }

  function render() {
    if (!data) return;
    if (dragging) { renderWaiting = true; return; }
    renderWaiting = false;
    // The dice bar's "Monsters: hidden / shown": for the DM while a fight is on.
    if (window.grimboldDiceMonsterToggle) window.grimboldDiceMonsterToggle(secretsOpen() && Boolean(runningEncounter()));
    const adventure = data.adventure;
    const active = adventure.status === 'active';
    const statusTag = active
      ? el('span', { className: 'tag green', text: 'Running' })
      : el('span', { className: 'tag' + (adventure.status === 'cancelled' ? ' red' : ''), text: adventure.status === 'cancelled' ? 'Cancelled' : 'Finished' });
    const controls = [];
    if (data.canTakeOver) {
      controls.push(button('Take over as DM', async () => {
        if (!window.confirm('Become the DM of "' + adventure.title + '"? You will see its NPC stats and hidden NPCs, and ' + (adventure.dm || 'everyone') + ' will see that you took over.')) return;
        await act('/takeover', {}, 'You are now the DM of this adventure.');
      }, 'btn btn-small btn-secondary', { title: "Only the adventure's DM sees its NPC stats and hidden NPCs." }));
    }
    if (data.canManage && active) {
      if (data.candidates.length) controls.push(partyPicker());
      controls.push(button('Finish adventure…', () => (finishDraft ? (finishing = true, render()) : startFinishing()), 'btn btn-small btn-gold'));
      controls.push(button('Cancel adventure', async () => {
        if (!window.confirm('Cancel "' + adventure.title + '"? Nobody gets XP for it.')) return;
        const result = await act('/cancel', {}, 'Adventure cancelled.');
        if (result) load();
      }, 'btn btn-small btn-red'));
    }
    root.replaceChildren(...[
      el('header', { className: 'adventure-table-header' }, [
        el('div', {}, [
          el('h2', {}, [adventure.title, ' ', statusTag]),
          el('p', { className: 'muted small' }, [
            'DM: ' + (adventure.dm || 'not linked to a player') + ' · started ' + String(adventure.startedAt || '').slice(0, 16),
            adventure.threadUrl ? ' · ' : null,
            adventure.threadUrl ? el('a', { href: adventure.threadUrl, target: '_blank', rel: 'noopener', text: 'Discord thread ↗' }) : null
          ]),
          data.schedule && data.schedule.nextSession
            ? el('p', { className: 'adventure-next-session' }, ['📅 Next session: ', el('strong', { text: data.schedule.nextSession.text }), el('span', { className: 'muted small', text: ' (Polish time)' })])
            : data.schedule && data.schedule.openPoll
              ? el('p', { className: 'adventure-next-session muted small', text: '📅 Poll open in the Discord thread: ' + data.schedule.openPoll.options.map(option => option.letter + ' ' + option.text + ' (' + option.yes + '✅)').join(' · ') })
              : (active && data.canManage ? el('p', { className: 'muted small', text: '📅 No session set: use /schedule propose in the Discord thread.' }) : null),
          (data.dmChanges || []).length ? el('p', { className: 'muted small' }, data.dmChanges.map(change => 'Taken over by ' + change.to + (change.from ? ' from ' + change.from : '') + ' on ' + String(change.at).slice(0, 10) + '. ')) : null
        ]),
        el('div', { className: 'muted small adventure-refresh' }, [
          active ? (live ? '● Live' : 'Reconnecting… (checks every ' + (REFRESH_MS / 1000) + ' s)') : '',
          updatedAt ? ' · ' + updatedAt.toLocaleTimeString() : '',
          ' ', button('Refresh', load, 'btn btn-small btn-secondary')
        ])
      ]),
      controls.length ? el('div', { className: 'table-filter' }, controls) : null,
      finishing && finishDraft && data.canManage && active ? finishForm() : null,
      data.canManage && !adventure.threadUrl ? threadSection() : null,
      speakSection(),
      message ? el('p', { className: 'sheet-message' + (isError ? ' is-error' : ''), role: 'status', text: message }) : null,
      (() => { const section = scheduleSection(); if (section) section.addEventListener('toggle', () => { scheduleOpen = section.open; }); return section; })(),
      runningSection(),
      challengeRunningSection(),
      data.party.length
        ? (() => {
          const compact = compactView(data.party.length, 'party');
          return el('div', {}, [
            data.party.length > 1 ? viewToggle('party', 'party member') : null,
            arrangeable('party', data.party, member => member.id, member => memberCard(member, compact), compact ? 'encounter-rows' : 'party-grid')
          ]);
        })()
        : el('p', { className: 'muted', text: data.canManage && active ? 'No one in the party yet: add the characters taking part above.' : 'No characters in this adventure.' }),
      npcSection(),
      encounterPlanner(),
      challengePlanner(),
      !active && adventure.notes ? el('div', { className: 'card' }, [el('h4', { text: 'Notes' }), el('p', { text: adventure.notes })]) : null,
      rollLog()
    ].filter(Boolean));
  }

  // A roll made here shows in the log straight away (a monster's too, for the DM).
  document.addEventListener('grimbold-roll', () => load());
  document.addEventListener('grimbold-monster-roll', () => load());
  load();
  // Not while the DM is typing (e.g. a damage amount): a reload rebuilds the
  // cards, so it waits until they leave the field.
  const typing = () => root.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
  let reloadTimer = null;
  let reloadWaiting = false;
  function reloadSoon() {
    if (typing()) { reloadWaiting = true; return; }
    clearTimeout(reloadTimer);
    // Several changes at once (a long rest, a level-up) make one reload.
    reloadTimer = setTimeout(load, 250);
  }
  root.addEventListener('focusout', () => {
    setTimeout(() => { if (reloadWaiting && !typing()) { reloadWaiting = false; load(); } }, 0);
  });

  // Live updates: the server says when a party member, the party or the adventure changes.
  if (window.EventSource) {
    const source = new EventSource('/api/adventures/' + adventureId + '/live');
    source.onopen = () => { live = true; render(); };
    source.onerror = () => { live = false; render(); };
    source.onmessage = () => reloadSoon();
  }
  // Safety net while the adventure runs and the page is visible.
  setInterval(() => {
    if (document.visibilityState === 'visible' && data && data.adventure.status === 'active') reloadSoon();
  }, REFRESH_MS);
})();
