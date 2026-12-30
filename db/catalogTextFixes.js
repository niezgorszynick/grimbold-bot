// db/catalogTextFixes.js — Right descriptions for catalog items whose original
// import carried another item's text (Acid's on a Rod, a Bell, a Club…) or a
// chatbot's refusal. Used by migration 71 and scripts/check-catalog.js.
// Written in our own words: the repository is public.

'use strict';

// Texts that belong to another item, as LIKE patterns.
const ACID = '%throwing this vial at a creature%Acid damage%';
const REFUSAL = "%I'm still learning and can't help with that%";

// { name, wrong: pattern the current text must match, description }
const CATALOG_TEXT_FIXES = [
  { name: 'Rod', wrong: ACID, description: 'An Arcane Focus: a rod bejeweled or carved to channel arcane magic. A Sorcerer, Warlock, or Wizard can use it as a Spellcasting Focus.' },
  { name: 'Staff (also a Quarterstaff)', wrong: '%very rare staff%', description: 'An Arcane Focus: a staff bejeweled or carved to channel arcane magic. A Sorcerer, Warlock, or Wizard can use it as a Spellcasting Focus, and it also works as a Quarterstaff.' },
  { name: 'Barrel', wrong: ACID, description: 'A Barrel holds up to 40 gallons of liquid or 4 cubic feet of dry goods.' },
  { name: 'Bell', wrong: ACID, description: 'As a Utilize action, you can ring this Bell, making a sound that can be heard up to 60 feet away.' },
  { name: 'Book', wrong: ACID, description: 'A Book holds fiction or nonfiction. Consulting an accurate nonfiction Book about its topic gives you a +5 bonus to Intelligence (Arcana, History, Nature, or Religion) checks you make about that topic.' },
  { name: 'Bottle, Glass', wrong: ACID, description: 'A Glass Bottle holds up to 1 1/2 pints of liquid.' },
  { name: 'Caltrops', wrong: REFUSAL, description: 'As a Utilize action, you can scatter Caltrops from their bag over a 5-foot-square area within 5 feet of yourself. A creature that enters the area for the first time on a turn must succeed on a DC 15 Dexterity saving throw or take 1 Piercing damage and have its Speed reduced to 0 until the start of its next turn. Picking the Caltrops up again takes 10 minutes.' },
  { name: "Climber's Kit", wrong: REFUSAL, description: "This kit holds boot tips, gloves, pitons, and a harness. As a Utilize action, you can anchor yourself with it. While anchored, you can't fall more than 25 feet from the anchor point, and you can't move more than 25 feet from it without undoing the anchor as a Bonus Action." },
  { name: 'Clothes, Fine', wrong: ACID, description: 'Fine Clothes are made of expensive fabrics and decorated with skilled detail work. Some events and places admit only people dressed in them.' },
  { name: 'Flask', wrong: ACID, description: 'A Flask holds up to 1 pint of liquid.' },
  { name: 'Holy Water', wrong: REFUSAL, description: "When you take the Attack action, you can replace one of your attacks with throwing this flask at a creature you can see within 20 feet. The target must succeed on a Dexterity saving throw (DC 8 plus your Dexterity modifier and Proficiency Bonus) or take 2d8 Radiant damage if it is a Fiend or an Undead." },
  { name: 'Jug', wrong: ACID, description: 'A Jug holds up to 1 gallon of liquid.' },
  { name: 'Oil', wrong: ACID, description: 'A flask of Oil has three uses. Dousing a target: when you take the Attack action, you can replace one of your attacks with throwing the flask at a creature or object within 20 feet; it must succeed on a Dexterity saving throw (DC 8 plus your Dexterity modifier and Proficiency Bonus) or be covered in oil, and it takes an extra 5 Fire damage if it takes Fire damage before the oil dries (1 minute). Dousing a space: as a Utilize action, you can pour the flask over a level 5-foot-square area within 5 feet of yourself; if lit, it burns until the end of the turn 2 rounds later and deals 5 Fire damage to a creature that enters the area or ends its turn there (once per turn). Fuel: one flask keeps a Lamp or Lantern burning for 6 hours in all.' },
  { name: 'Paper', wrong: ACID, description: 'One sheet of Paper has room for about 250 handwritten words.' },
  { name: 'Pouch', wrong: ACID, description: 'A Pouch holds up to 6 pounds of gear within 1/5 of a cubic foot.' },
  { name: 'Robe', wrong: '%detach one of its patches%', description: 'A Robe marks a vocation or a ceremony. Some events and places admit only people wearing a Robe of certain colors or with certain symbols.' },
  { name: 'Spikes, Iron', wrong: REFUSAL, description: 'Iron Spikes come in bundles of ten. As a Utilize action, you can use a blunt object, such as a Light Hammer, to drive a spike into wood, earth, or a similar material, to jam a door shut or to have something to tie a Rope or Chain to.' },
  { name: 'Vial', wrong: ACID, description: 'A Vial holds up to 4 ounces of liquid.' },
  { name: 'Bread (loaf)', wrong: ACID, description: 'A fresh loaf of bread, the staple of any simple meal.' },
  { name: 'Level 3', wrong: '%scribe a Level 3 Spell Scroll%', description: 'As a Service, you can hire a spellcaster to cast a level 3 spell for you. You must also provide any Material components that the spell consumes or that have a specified gold value.' },
  { name: 'Dice', wrong: ACID, description: 'A Gaming Set. As a Utilize action, you can use it to discern whether someone is cheating (DC 10) or to try to win the game (DC 20), with a Wisdom check. If you have proficiency with Dice, you add your Proficiency Bonus.' },
  { name: 'Viol', wrong: ACID, description: 'A Musical Instrument. As a Utilize action, you can play a known tune (DC 10) or improvise a song (DC 15), with a Charisma check. If you have proficiency with the Viol, you add your Proficiency Bonus, and a Bard can use it as a Spellcasting Focus.' },
  { name: 'Club', wrong: ACID, description: 'This Simple Melee weapon deals 1d4 Bludgeoning damage and has the Light property. If you have the Weapon Mastery feature, its Slow property reduces the Speed of a creature you hit and damage by 10 feet until the start of your next turn.' },
  { name: 'Lance', wrong: ACID, description: 'This Martial Melee weapon deals 1d10 Piercing damage and has the Heavy, Reach, and Two-Handed properties; while mounted, you can wield it in one hand. If you have the Weapon Mastery feature, its Topple property forces a creature you hit to succeed on a Constitution saving throw or fall Prone.' },
  { name: 'Pike', wrong: ACID, description: 'This Martial Melee weapon deals 1d10 Piercing damage and has the Heavy, Reach, and Two-Handed properties. If you have the Weapon Mastery feature, its Push property lets you push a Large or smaller creature you hit up to 10 feet straight away from you.' }
];

// Corrects the Master Catalog and the shop shelf, only where the wrong text is
// still there (a DM's own correction stays). Returns how many rows changed.
function fixCatalogTexts(db) {
  let changed = 0;
  for (const table of ['catalog', 'items']) {
    const update = db.prepare(`UPDATE ${table} SET description = @description WHERE name = @name COLLATE NOCASE AND description LIKE @wrong`);
    for (const fix of CATALOG_TEXT_FIXES) changed += update.run(fix).changes;
  }
  return changed;
}

module.exports = { CATALOG_TEXT_FIXES, fixCatalogTexts };
