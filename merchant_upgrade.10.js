if (parent.caracAL) {
  parent.caracAL.load_scripts([
    "adventure-land-scripts-backup/basic_function.7.js",
  ]);
} else {
  load_code(7);
}

const KEEP_THRESHOLD = {
  firestars: 6,
  harbringer: 6,
  oozingterror: 6,
  pouchbow: 4,
  daggerofthedead: 6,
  bowofthedead: 4,
  froststaff: 4,
  frankypants: 6,
  gphelmet: 4,
  ololipop: 6,
  glolipop: 6,
  fallen: 16,

  //xmas
  wbookhs: 6,
  mshield: 5,
  supermittens: 6,

  // crypt
  cearrings: 6,
  cring: 6,
  vdagger: 6,
  vattire: 6,
  vhammer: 6,

  // new stuffs!
  cloverstud: 6,
  handofmidas: 7,

  fury: 8,
  starkillers: 8,
  northstar: 5,
  orboftemporal: 6,
  t2quiver: 16,

  helmet: 3,
  pants: 3,
  gloves: 3,
  shoes: 3,
  chest: 3,
  cape: 4,
  weapon: 2,
  orb: 3,
  shield: 2,
  source: 2,
  staff: 3,
  earring: 4,
  ring: 4,
  amulet: 2,
  belt: 2,
};

/** Highest level a compound may reach */
const COMPOUND_MAX_LEVEL = { lostearring: 2 };

const itemsHighestLevel = {};

/** Bag slots a pull leaves free */
const RETRIEVE_FREE_SLOTS = 8;

/** Bag slots a pull may fill */
const RETRIEVE_MAX_SLOTS = 12;

/** Bag slots a pull may use when the bag is too tight for the full reserve */
const RETRIEVE_MIN_SLOTS = 3;

/** Bag slots a pull holds back for the scrolls its items burn */
const RETRIEVE_SCROLL_SLOTS = 2;

/** How long an item that made no progress is skipped */
const RETRIEVE_BACKOFF_MS = 10 * 60_000;

/** How long a pull gets before its progress is judged */
const RETRIEVE_SETTLE_MS = 60_000;

/** How long a pulled item takes to regain its priority */
const RETRIEVE_STALE_MS = 60 * 60_000;

/** Skipped items, name -> until when */
const retrieveBackoff = {};

/** Pulled items, name -> when */
const retrieveHistory = {};

/** The last pull and each item's bag levels right after it */
var lastRetrievePull = { at: 0, signatures: {} };

// ---------------------------------------------------------------------------
// Upgrade/Compound Helpers
// ---------------------------------------------------------------------------

/**
 * An item's line in itemsHighestLevel. Titled (.p) upgradeables are tracked apart;
 * a titled compoundable joins the plain line, since a compound inherits the title.
 * @param {{ name: string, p?: string }} item
 * @returns {string} name, or name#p
 */
function getItemKey(item) {
  return item.p && !G.items[item.name]?.compound
    ? `${item.name}#${item.p}`
    : item.name;
}

/** @returns {string} the item name behind a getItemKey key */
function getKeyName(itemKey) {
  return itemKey.split("#")[0];
}

/** @returns {boolean} whether an item belongs to a getItemKey key */
function matchesItemKey(item, itemKey) {
  return !!item && getItemKey(item) === itemKey;
}

/**
 * Unlocked bag slots of one line at one level, split by title.
 * @param {string} itemKey - see getItemKey
 * @param {number} level
 * @returns {{ plain: number[], titled: number[] }}
 */
function getBagCopiesAtLevel(itemKey, level) {
  const copies = { plain: [], titled: [] };
  character.items.forEach((item, index) => {
    if (!item || item.l) return;
    if (!matchesItemKey(item, itemKey) || (item.level ?? 0) !== level) return;
    (item.p ? copies.titled : copies.plain).push(index);
  });
  return copies;
}

/**
 * Copies that fit into compound sets holding at most one titled copy each.
 * @param {number} plain
 * @param {number} titled
 * @returns {number} a third of it, rounded down, is the set count
 */
function countCompoundableCopies(plain, titled) {
  return plain + Math.min(titled, Math.floor(plain / 2));
}

/**
 * @param {object} item - a compoundable bag item
 * @param {number} index - its bag slot
 * @returns {boolean} whether the bag holds a set this copy can go into
 */
function hasBagCompoundSet(item, index) {
  const { plain, titled } = getBagCopiesAtLevel(
    getItemKey(item),
    item.level ?? 0,
  );
  if (!item.p) return countCompoundableCopies(plain.length, titled.length) >= 3;

  const rank = titled.indexOf(index);
  return rank !== -1 && rank < Math.floor(plain.length / 2);
}

/**
 * @param {string} itemKey - see getItemKey
 * @param {number} level
 * @returns {number} bag and bank copies of the line at `level` or above
 */
function countKeyAtOrAbove(itemKey, level) {
  return [
    ...character.items,
    ...getItemBankSlots(getKeyName(itemKey), true, true),
  ].filter(
    (item) => matchesItemKey(item, itemKey) && (item.level ?? 0) >= level,
  ).length;
}

/**
 * @param {string} itemKey - see getItemKey
 * @param {number} level
 * @returns {boolean} whether the line can risk a copy at `level` on an upgrade
 */
function canSpareUpgrade(itemKey, level) {
  return countKeyAtOrAbove(itemKey, level) > getKeepThreshold(itemKey);
}

/**
 * @param {string} itemKey - see getItemKey
 * @param {number} level
 * @returns {boolean} whether the line can spend a set at `level` on a compound
 */
function canSpareCompound(itemKey, level) {
  return countKeyAtOrAbove(itemKey, level) >= getKeepThreshold(itemKey) + 3;
}

/**
 * Returns the keep threshold for an item line, falling back to its type.
 * @param {string} itemKey - see getItemKey
 * @returns {number}
 */
function getKeepThreshold(itemKey) {
  return (
    KEEP_THRESHOLD[getKeyName(itemKey)] ??
    KEEP_THRESHOLD[itemsHighestLevel[itemKey]?.type] ??
    2
  );
}

/**
 * Ensures a scroll of the given type is in the inventory.
 * Retrieves from bank first, then buys if unavailable.
 * @param {string} scrollType - e.g. "scroll0", "cscroll2"
 * @param {number} itemGrade
 * @returns {Promise<number>} inventory slot of the scroll, or -1 on failure
 */
async function ensureScroll(scrollType, itemGrade) {
  const isStashed = getItemBankSlots(scrollType, true).length > 0;

  if (isStashed && !character.c.fishing && !character.c.mining) {
    await retrieveBankItem(scrollType, 0, { travel: false });
  }

  let scrollSlot = locate_item(scrollType);
  if (scrollSlot !== -1) return scrollSlot;

  // The bank refuses a buy; a stashed stack is fetched above on the next try
  if (isInBank()) return -1;

  if (itemGrade >= 2 && character.gold < IGNORE_RARE_GOLD_THRESHOLD) return -1;

  // A new stack needs a slot of its own, and the bag is what runs out first
  if (isInvFull(0)) {
    console.log(`no slot to buy ${scrollType}`);
    return -1;
  }

  try {
    await buy(scrollType, 1);
  } catch (e) {
    console.warn(`Failed buying ${scrollType}`, e);
    return -1;
  }

  return locate_item(scrollType);
}

/**
 * Retrieves an offeringp from the bank if needed and available.
 * @param {boolean} isRareItem
 * @returns {Promise<void>}
 */
async function ensureOffering(isRareItem) {
  if (
    isRareItem &&
    locate_item("offeringp") === -1 &&
    getItemBankSlots("offeringp", true).length > 0 &&
    !smart.moving
  ) {
    await retrieveBankItem("offeringp", 0, { travel: false });
  }
}

/**
 * Activates mass production skills if available.
 * @param {boolean} [pp=false] - also try massproductionpp
 */
function activateMassProduction(pp = false) {
  if (
    pp &&
    character.mp > G.skills.massproductionpp.mp + GATHER.mpReserve &&
    !is_on_cooldown("massproductionpp") &&
    !character.s.massproductionpp
  ) {
    if (character.mp < 1000 && locate_item("mpot1") === -1) buy("mpot1", 1);
    use_skill("massproductionpp");
  }
  if (
    character.mp > G.skills.massproduction.mp + GATHER.mpReserve &&
    !is_on_cooldown("massproduction") &&
    !character.s.massproduction
  ) {
    use_skill("massproduction");
  }
}

/**
 * Returns the offeringp slot to use during upgrade/compound, or undefined.
 * @param {boolean} isRareItem
 * @returns {number | undefined}
 */
function getOfferingSlot(isRareItem) {
  const slot = locate_item("offeringp");
  return isRareItem && slot !== -1 ? slot : undefined;
}

// ---------------------------------------------------------------------------
// Item Level Tracking
// ---------------------------------------------------------------------------

/**
 * Scans inventory + bank cache to build itemsHighestLevel map.
 * Call after visiting all bank floors so bankCache is fully populated.
 */
function retrieveMaxItemsLevel() {
  if (!Object.keys(BANK_FLOORS).includes(character.map)) return;

  for (const key in itemsHighestLevel) delete itemsHighestLevel[key];
  updateBank();

  const processItem = (item) => {
    if (!item || item.q) return;
    if (IGNORE.includes(item.name) && !isCraftTargeted(item.name)) return;

    const key = getItemKey(item);
    const existing = itemsHighestLevel[key];
    if (!existing) {
      itemsHighestLevel[key] = {
        level: item.level,
        quantity: 1,
        count: 1,
        ...item_info(item),
      };
      return;
    }

    if (item.level > existing.level) {
      existing.level = item.level;
      existing.quantity = 1;
    } else if (item.level === existing.level) {
      existing.quantity++;
    }
    existing.count++;
  };

  character.items.forEach(processItem);
  forEachBankSlot(processItem);
}

/**
 * Groups items by level.
 * @param {Array} items
 * @returns {Object<number, Array>}
 */
function groupItemsByLevel(items) {
  return items.reduce((acc, item) => {
    if (item.l) return acc; // skip locked items
    (acc[item.level ?? 0] = acc[item.level ?? 0] ?? []).push(item);
    return acc;
  }, {});
}

/**
 * The smallest pull that completes the most new sets, more titled copies on a tie.
 * Whole sets only: a short pull can never compound and gets stashed back.
 * @param {{ plain: number, titled: number }} bag - copies already in the bag
 * @param {{ plain: number, titled: number }} bank - copies available to pull
 * @param {number} room - bag slots the pull may fill
 * @returns {{ plain: number, titled: number } | undefined}
 */
function pickCompoundPull(bag, bank, room) {
  const setsOf = (plain, titled) =>
    Math.floor(
      countCompoundableCopies(bag.plain + plain, bag.titled + titled) / 3,
    );

  let best;
  let bestSets = setsOf(0, 0);

  for (let plain = 0; plain <= Math.min(bank.plain, room); plain++) {
    for (
      let titled = 0;
      titled <= Math.min(bank.titled, room - plain);
      titled++
    ) {
      const sets = setsOf(plain, titled);
      const size = plain + titled;
      const isBetter =
        sets > bestSets ||
        (best &&
          sets === bestSets &&
          (size < best.plain + best.titled ||
            (size === best.plain + best.titled && titled > best.titled)));
      if (!isBetter) continue;

      best = { plain, titled };
      bestSets = sets;
    }
  }

  return best;
}

/**
 * Returns the copies needed to complete sets of 3, counting what the bag holds.
 * @param {Array} items
 * @param {number} inventoryEmptySlots
 * @returns {Array}
 */
function filterCompoundableSets(items, inventoryEmptySlots) {
  const byLevel = groupItemsByLevel(items);
  const result = [];
  let room = inventoryEmptySlots;

  for (const level in byLevel) {
    const group = byLevel[level];
    const plain = group.filter((item) => !item.p);
    const titled = group.filter((item) => item.p);
    const inBag = getBagCopiesAtLevel(getItemKey(group[0]), Number(level));

    const pull = pickCompoundPull(
      { plain: inBag.plain.length, titled: inBag.titled.length },
      { plain: plain.length, titled: titled.length },
      room,
    );
    if (!pull) continue;

    result.push(...plain.slice(0, pull.plain), ...titled.slice(0, pull.titled));
    room -= pull.plain + pull.titled;
  }

  return result;
}

/**
 * Bank slots worth pulling for one item line
 * @param {string} itemId - a craft target's name, or a getItemKey key
 * @param {boolean} isTargeted - a pending craft wants it at a level
 * @param {number} inventoryEmptySlots
 * @returns {Array<object>}
 */
function selectRetrievableItems(itemId, isTargeted, inventoryEmptySlots) {
  const name = getKeyName(itemId);
  const items = getItemBankSlots(name, true, isTargeted).filter(
    (item) => !item.l && (isTargeted || matchesItemKey(item, itemId)),
  );

  // Copies a craft reserves come first and skip the compound set filter
  const reserved = isTargeted
    ? selectReservedPull(items, name, inventoryEmptySlots)
    : [];
  const budget = inventoryEmptySlots - reserved.length;

  let pool;
  if (isTargeted) {
    // Climb fodder: anything below the deepest level a craft wants
    const targetLevel = getCraftTargetLevel(name);
    pool = items.filter(
      (item) => !reserved.includes(item) && (item.level ?? 0) < targetLevel,
    );
  } else {
    // Clamped: a pile under its threshold keeps everything, and a bare
    // slice(0, negative) would count from the end and pull the low copies anyway
    const keep = getKeepThreshold(itemId);
    const cap = COMPOUND_MAX_LEVEL[name] ?? Infinity;
    pool = items
      .slice(0, Math.max(0, items.length - keep))
      .filter((item) => (item.level ?? 0) < cap);
  }

  const workable = item_info({ name }).compound
    ? filterCompoundableSets(pool, budget)
    : pool.slice(0, budget);

  return [...reserved, ...workable];
}

/**
 * Bank copies at each reserved craft level that the bag still lacks.
 * @param {Array<Object>} bankItems - the item's unlocked bank slots
 * @param {string} name
 * @param {number} budget - bag slots the pull may fill
 * @returns {Array<Object>}
 */
function selectReservedPull(bankItems, name, budget) {
  const reservations = Object.entries(craftLevelTargets[name] ?? {});
  const picked = [];

  for (const [levelKey, quantity] of reservations) {
    const level = +levelKey;
    let missing = quantity - countInventoryAtLevel(name, level);

    for (const item of bankItems) {
      if (missing <= 0 || picked.length >= budget) break;
      if ((item.level ?? 0) !== level) continue;

      picked.push(item);
      missing -= item.q ?? 1;
    }
  }

  return picked;
}

/**
 * Levels of an item line's unlocked bag copies.
 * @param {string} itemKey - see getItemKey
 * @returns {string}
 */
function getBagLevelSignature(itemKey) {
  return character.items
    .filter((item) => item && !item.l && matchesItemKey(item, itemKey))
    .map((item) => item.level ?? 0)
    .sort((lhs, rhs) => lhs - rhs)
    .join(",");
}

/**
 * Backs off the last pull's items whose bag copies never changed.
 * @returns {Set<string>} item keys the last pull brought out
 */
function settleLastRetrieve() {
  const names = new Set(Object.keys(lastRetrievePull.signatures));
  if (Date.now() - lastRetrievePull.at < RETRIEVE_SETTLE_MS) return names;

  for (const [name, signature] of Object.entries(lastRetrievePull.signatures)) {
    if (getBagLevelSignature(name) === signature)
      retrieveBackoff[name] = Date.now() + RETRIEVE_BACKOFF_MS;
  }

  lastRetrievePull = { at: 0, signatures: {} };
  return names;
}

/**
 * x3 if never pulled, else x1 after a pull recovering to x2.
 * @param {string} itemId
 * @returns {number}
 */
function getRetrieveFreshness(itemId) {
  const pulledAt = retrieveHistory[itemId];
  if (pulledAt === undefined) return 3;
  return 1 + Math.min(1, (Date.now() - pulledAt) / RETRIEVE_STALE_MS);
}

/**
 * How urgent a pull is: bank slots freed for compounds, copies for upgrades.
 * @param {string} itemId
 * @param {number} itemCount - retrievable copies
 * @returns {number}
 */
function scoreRetrieveCandidate(itemId, itemCount) {
  const base = item_info({ name: getKeyName(itemId) })?.compound
    ? (itemCount / 3) * 2 * (isBankFull ? 10 : 1)
    : itemCount;
  return base * getRetrieveFreshness(itemId);
}

/**
 * Pulls the most urgent items to upgrade/compound, craft targets first.
 * @returns {Promise<boolean>} whether the bank had anything worth pulling
 */
async function retrievedBankItemToUpgrade() {
  const usable = character.esize - RETRIEVE_SCROLL_SLOTS;
  const spare = usable - RETRIEVE_FREE_SLOTS;
  let budget = Math.min(
    spare > 0 ? spare : Math.min(usable - 1, RETRIEVE_MIN_SLOTS),
    RETRIEVE_MAX_SLOTS,
  );

  if (budget <= 0) {
    if (isBankFull) console.log("bank full and bag too full to compound");
    return false;
  }

  const picked = [];
  const pickedIds = new Set();

  const take = (id, isTargeted) => {
    const items = selectRetrievableItems(id, isTargeted, budget);
    if (!items.length) return;

    budget -= items.length;
    picked.push(...items);
    pickedIds.add(id);
  };

  // Crafting materials will outrank normal updates/compounds.
  for (const id of Object.keys(craftLevelTargets)) {
    if (budget <= 0) break;
    take(id, true);
  }

  // A running failstack's fodder comes next
  const fodder = selectFailstackPull(budget);
  budget -= fodder.length;
  picked.push(...fodder);

  const targetedIds = new Set(pickedIds);
  const now = Date.now();

  const candidates = Object.keys(itemsHighestLevel)
    .filter(
      (id) =>
        !pickedIds.has(id) &&
        item_info({ name: getKeyName(id) }) &&
        !((retrieveBackoff[id] ?? 0) > now),
    )
    .map((id) => ({
      id,
      score: scoreRetrieveCandidate(
        id,
        selectRetrievableItems(id, false, Infinity).length,
      ),
    }))
    .filter(({ score }) => score > 0)
    .sort(
      (lhs, rhs) =>
        rhs.score - lhs.score ||
        itemsHighestLevel[rhs.id].count - itemsHighestLevel[lhs.id].count,
    );

  for (const { id } of candidates) {
    if (budget <= 0) break;
    take(id, false);
  }

  const primling = selectPrimlingPull();
  if (!picked.length && !primling) return false;

  // The scrolls they burn come along in the same visit
  const scrollNames = new Set(
    picked.map(
      (item) =>
        `${item_info(item).compound ? "cscroll" : "scroll"}${item_grade(item)}`,
    ),
  );
  const scrollSlots = [...scrollNames]
    .filter((name) => locate_item(name) === -1)
    .map((name) => getItemBankSlots(name, true)[0])
    .filter(Boolean)
    .slice(0, Math.max(0, character.esize - picked.length));

  await retrieveAll([
    ...picked,
    ...scrollSlots,
    ...(primling ? [primling] : []),
  ]);

  const signatures = {};
  for (const id of pickedIds) {
    if (targetedIds.has(id)) continue;
    signatures[id] = getBagLevelSignature(id);
    retrieveHistory[id] = Date.now();
  }
  lastRetrievePull = { at: Date.now(), signatures };
  return true;
}

// ---------------------------------------------------------------------------
// Compound
// ---------------------------------------------------------------------------

/**
 * Three unlocked inventory slots holding the same item line at the same level.
 * At most one titled copy per set, so each title carries over to its own result.
 * compound() takes arbitrary slots, so they need not sit side by side.
 * @param {string} itemKey - see getItemKey
 * @param {number} level
 * @returns {number[] | undefined}
 */
function findCompoundSet(itemKey, level) {
  const { plain, titled } = getBagCopiesAtLevel(itemKey, level);
  const slots = [...titled.slice(0, 1), ...plain].slice(0, 3);
  return slots.length === 3 ? slots : undefined;
}

/** Attempts to compound the first valid set of 3 identical items in inventory. */
async function compoundInv() {
  if (character.q.compound || character.q.exchange) return;
  if (!lockInventory("mutate")) return;

  try {
    return await findAndCompound();
  } finally {
    unlockInventory("mutate");
  }
}

/** @returns {Promise<unknown>} compoundInv's body, run while it holds the sort hold-off */
async function findAndCompound() {
  for (let i = 0; i < character.items.length; i++) {
    const item = character.items[i];
    if (!item || item.l) continue;

    const itemName = item.name;
    const itemLevel = item.level ?? 0;
    const targeted = isCraftTargeted(itemName);
    if (!targeted && IGNORE.includes(itemName)) continue;

    const itemInfo = item_info(item);
    if (!itemInfo.compound) continue;
    if (itemLevel >= (COMPOUND_MAX_LEVEL[itemName] ?? Infinity)) continue;

    // A compound lands at level + 1, so stop one short of the deepest target
    if (targeted && itemLevel >= getCraftTargetLevel(itemName)) continue;

    // Don't eat the copies another recipe wants at this exact level
    if (countSpareAtLevel(itemName, itemLevel) < 3) continue;

    const itemKey = getItemKey(item);
    const compoundSlots = findCompoundSet(itemKey, itemLevel);
    if (!compoundSlots) continue;

    const itemGrade = item_grade(item);
    const isRareItem =
      !targeted &&
      item.level >=
        (itemInfo.grades[0] > 0
          ? itemInfo.grades[0]
          : itemGrade >= 2
          ? 0
          : itemInfo.grades[0] + 2);
    const havePrimlingInBank = getItemBankSlots("offeringp", true).length > 0;

    if (!targeted && !canSpareCompound(itemKey, itemLevel)) continue;

    const scrollSlot = await ensureScroll(`cscroll${itemGrade}`, itemGrade);
    if (scrollSlot === -1) {
      break;
    }

    const isListed = isGraceCompound(item, targeted);
    const wantsPrimling = isRareItem || isListed;
    await ensureOffering(wantsPrimling);
    // Scrolls and offerings come out of the bank, but it refuses the compound
    if (isInBank()) break;

    const offeringSlot = getOfferingSlot(wantsPrimling);
    const offeringReady =
      !havePrimlingInBank || !wantsPrimling || offeringSlot !== undefined;
    if (!offeringReady) {
      requestPrimling();
      continue;
    }
    if (
      isListed &&
      offeringSlot !== undefined &&
      (await shouldHoldCompound(compoundSlots, scrollSlot, offeringSlot))
    )
      continue;
    activateMassProduction();

    return compound(...compoundSlots, scrollSlot, offeringSlot).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Upgrade
// ---------------------------------------------------------------------------

/** @returns {number} bag slot of an item line's highest copy, or -1 */
function findMaxLevelBagSlot(itemKey) {
  let best = -1;
  character.items.forEach((item, index) => {
    if (!matchesItemKey(item, itemKey)) return;
    if (best === -1 || (item.level ?? 0) > (character.items[best].level ?? 0))
      best = index;
  });
  return best;
}

/**
 * Attempts to upgrade the lowest level upgradeable item in inventory.
 * @returns {Promise<boolean|undefined>} true once an upgrade was sent
 */
async function upgradeInv() {
  if (character.q.upgrade || character.q.exchange) return;
  if (!lockInventory("mutate")) return;

  try {
    return await findAndUpgrade();
  } finally {
    unlockInventory("mutate");
  }
}

/** @returns {Promise<boolean|undefined>} upgradeInv's body, run while it holds the sort hold-off */
async function findAndUpgrade() {
  // Find the lowest level upgradeable candidate, skipping disqualified items
  let itemIndex = -1;
  let lowestLevel = Infinity;
  let selectedGrade;
  let selectedHighestLevel;
  let selectedTargeted = false;

  for (let i = 0; i < character.items.length; i++) {
    const item = character.items[i];
    if (!item || item.l) continue;

    const itemLevel = item.level ?? 0;
    const targeted = isCraftTargeted(item.name);
    if (!targeted && IGNORE.includes(item.name)) continue;
    if (!item_info(item).upgrade) continue;
    if (targeted && itemLevel >= getCraftTargetLevel(item.name)) continue;
    if (isHeldFailstackFodder(item, i)) continue;

    // Don't eat the copy another recipe wants at this exact level
    if (countSpareAtLevel(item.name, itemLevel) < 1) continue;

    // Once a pending craft is in play nothing else is worth a scroll
    if (selectedTargeted && !targeted) continue;

    const itemGrade = item_grade(item);
    const itemKey = getItemKey(item);
    const highestLevel = itemsHighestLevel[itemKey];

    if (!targeted && !canSpareUpgrade(itemKey, itemLevel)) continue;

    if ((targeted && !selectedTargeted) || item.level < lowestLevel) {
      lowestLevel = item.level;
      itemIndex = i;
      selectedGrade = itemGrade;
      selectedHighestLevel = highestLevel;
      selectedTargeted = targeted;
    }
  }

  if (itemIndex === -1) return sellStaleFodder();

  const item = character.items[itemIndex];
  const itemName = item.name;
  const itemKey = getItemKey(item);
  // Neither a targeted climb nor vendor gear is worth planning: a break just
  // costs another base item, re-bought for a few hundred gold
  const isRareItem =
    !selectedTargeted &&
    !BUYABLE.includes(itemName) &&
    (item.level >= 6 ||
      (item.level >= 4 && selectedGrade >= 1) ||
      selectedGrade >= 2);
  // The planner picks primling, failstack or plain by gold per success
  const isPlanned =
    isGraceUpgrade(item, selectedTargeted) ||
    (isRareItem && !!getBaseUpgradeChance(itemName, (item.level ?? 0) + 1));

  let scrollSlot;
  let offeringSlot;
  if (isPlanned) {
    const step = await planGraceStep(itemIndex);
    if (step.scrollSlot === undefined) return step.sent;
    ({ scrollSlot, offeringSlot } = step);
  } else {
    scrollSlot = await ensureScroll(`scroll${selectedGrade}`, selectedGrade);
    if (scrollSlot === -1) return;
    // Scrolls come out of the bank, but it refuses the upgrade
    if (isInBank()) return;
  }

  const production = getLeakSafeProduction(item);
  if (production) activateMassProduction(production === "pp");

  await upgradeInLuckySlot(itemIndex, scrollSlot, offeringSlot)
    .then(async (e) => {
      if (!e?.success) return;
      noteUpgradeSuccess(e.level);

      if (e.level > (selectedHighestLevel?.level ?? 0)) {
        itemsHighestLevel[itemKey] = {
          level: e.level,
          quantity: 1,
          ...item_info({ name: itemName }),
        };
      }

      if (
        !selectedTargeted &&
        e.level >= (selectedHighestLevel?.level ?? 0) - 1
      ) {
        storeToBankFloor(findMaxLevelBagSlot(itemKey));
      }
    })
    .catch(() => {});
  return true;
}
