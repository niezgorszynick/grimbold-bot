// rules/gearSales.js — Selling mundane gear back to Grimbold (2024 PHB: gear
// sells for half its price).
//
// The offer is half the catalog price, moved by the owner's weekly d20 (the
// same roll that sets their buying discount, mirrored): nat 20 → 60%,
// 17–19 → 57.5%, 14–16 → 55%, 11–13 → 52.5%, 2–10 → 50%, nat 1 → 45%. Even
// the best buying price (80%) stays above the best selling price, so buying
// to resell never pays. Gems, art and trade goods the DM handed out keep
// their full value (the PHB rule for treasure).
//
// A player sells only gear that was paid for or given: bought in the shop,
// a gift, starting equipment, or added by the DM. Items a player put on their
// own list (or whose count they raised) cost nothing, so only the DM can sell
// those for them, unless the DM lets the player sell it (sellable: true on the
// row, e.g. starting gear after a rebuild).
//
// Custom items and magic items have no price of their own: a DM sets one on
// the item (dmPrice: { valueCp, sellCp }). Grimbold then pays 90% of the value,
// or exactly sellCp when the DM typed a sell price; the weekly roll doesn't
// move it. Nothing without a DM's price sells this way, so buying magic items
// cheaply (down to 80%) and reselling them at 90% isn't possible.

'use strict';

const { parseGpToCp } = require('../currency');

const SELL_SHARE = 0.5;
// What Grimbold pays for an item a DM put a value on.
const PRICED_SHARE = 0.9;
const MAX_PRICE_CP = 100000000; // 1,000,000 gp
const PAID_SOURCES = ['shop', 'gift', 'class', 'background'];
const FULL_VALUE_CATEGORY = /\b(trade goods?|gems?|gemstones?|jewel(?:ry|s)?|art objects?)\b/i;

// fromCatalog: its stats came with it from the catalog, which has a price for it.
const isCustom = row => row.source === 'custom' || (!row.fromCatalog && Boolean(row.weapon)) || (!row.fromCatalog && Array.isArray(row.bonuses) && row.bonuses.length > 0);

// Paid for or given (not added by the player themselves).
function isPaidFor(row) {
  if (!row) return false;
  // A DM's price is the permission, until the player raises the count.
  if (row.dmPrice) return Boolean(row.sellable) || !row.unsellable;
  if (isCustom(row)) return false;
  if (row.sellable) return true;
  if (row.unsellable) return false;
  return PAID_SOURCES.includes(row.source) || (row.source === 'catalog' && row.addedBy === 'dm');
}

const samePrice = (a, b) => JSON.stringify(a.dmPrice || null) === JSON.stringify(b.dmPrice || null);
// Two rows stack only when both are paid for, or neither is, at the same DM's price.
const sameSaleStatus = (a, b) => isPaidFor(a) === isPaidFor(b) && samePrice(a, b);

// A DM's price from the form: { value, sell } in gp (sell empty: 90% of the
// value) → { valueCp, sellCp | null }.
function validateDmPrice({ value, sell } = {}) {
  const valueCp = parseGpToCp(value);
  const sellCp = sell === undefined || sell === null || String(sell).trim() === '' ? null : parseGpToCp(sell);
  if (valueCp < 1 || sellCp === 0) throw new Error('A price must be more than 0. Clear the price to take the item off sale.');
  if (valueCp > MAX_PRICE_CP || sellCp > MAX_PRICE_CP) throw new Error('A price can be 1,000,000 gp at most.');
  return { valueCp, sellCp };
}

// What Grimbold pays for one item at a DM's price.
function dmPriceOffer({ valueCp, sellCp }) {
  return { unitCp: sellCp || Math.max(1, Math.round(valueCp * PRICED_SHARE)), share: sellCp ? null : PRICED_SHARE, fullValue: false, dmPrice: true };
}

// discountPercent: the weekly roll's buying discount (−20 … +10), 0 without a roll.
const sellShare = (discountPercent = 0) => SELL_SHARE * (1 - (Number(discountPercent) || 0) / 100);

// What Grimbold offers for one of an equipment row: { unitCp, share, fullValue }
// or { unitCp: 0, reason } when he won't buy it. catalogRow: the mundane
// catalog row of that name (or null). isAdmin: the DM sells for a player.
function gearOffer(row, { catalogRow = null, discountPercent = 0, isAdmin = false } = {}) {
  if (row.dmPrice) return isAdmin || isPaidFor(row) ? dmPriceOffer(row.dmPrice) : { unitCp: 0, reason: 'Its count was raised by hand, so Grimbold only buys it through the DM.' };
  if (isCustom(row)) return { unitCp: 0, reason: 'Custom items have no shop price until a DM sets one.' };
  if (!catalogRow || !(catalogRow.base_price_cp > 0)) return { unitCp: 0, reason: "Grimbold doesn't trade in this (it isn't in his catalog)." };
  if (!isAdmin && !isPaidFor(row)) return { unitCp: 0, reason: 'Added to the list by hand, so Grimbold only buys it through the DM.' };
  const fullValue = FULL_VALUE_CATEGORY.test(catalogRow.category || '') && row.source === 'catalog' && row.addedBy === 'dm';
  const share = fullValue ? 1 : sellShare(discountPercent);
  // Whole-number maths: 57.5% of 15 gp is 863 cp, not 862.
  const unitCp = fullValue ? catalogRow.base_price_cp : Math.round(catalogRow.base_price_cp * (100 - (Number(discountPercent) || 0)) / 200);
  return { unitCp: Math.max(1, unitCp), share, fullValue };
}

// Why the player can't sell it themselves, when a DM could let them: null otherwise.
function playerSaleBlock(row, catalogRow) {
  if (row && row.dmPrice) return isPaidFor(row) ? null : 'Its count was raised by hand, so Grimbold only buys it through the DM.';
  if (!row || isCustom(row) || !catalogRow || !(catalogRow.base_price_cp > 0) || isPaidFor(row)) return null;
  return 'Added to the list by hand, so Grimbold only buys it through the DM.';
}

// Whether a DM may put a price on an equipment row (gear with a shop price keeps it).
const canPrice = (row, catalogRow) => Boolean(row.dmPrice) || isCustom(row) || !catalogRow || !(catalogRow.base_price_cp > 0);

module.exports = { SELL_SHARE, PRICED_SHARE, samePrice, validateDmPrice, dmPriceOffer, canPriceGear: canPrice, isPaidFor, sameSaleStatus, sellShare, gearOffer, playerSaleBlock };
