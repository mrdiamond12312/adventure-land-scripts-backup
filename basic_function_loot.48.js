// basic_function part: respawn and harakiri, potion stock, chests and midas looting

//// RESPAWN
/** Ms past the server's cant_respawn wait before the retry */
const RESPAWN_RETRY_PAD_MS = 300;
const RESPAWN_DEATH_CHECKS = 5;
/** Ms a respawn waits for the server's reply before it is sent again */
const RESPAWN_REPLY_TIMEOUT_MS = 5000;
/** Seconds a harakiri is watched for the server's rip, and how long another one is held back */
const HARAKIRI_DEATH_CHECKS = 30;

/** A respawn in flight or waiting out the cooldown */
let isRespawnPending = false;
/** When the last harakiri went out, 0 once its death has arrived */
let harakiriSentAt = 0;

/**
 * Respawns; on cant_respawn retries once its `ms` has passed, and resends
 * a respawn the server left unanswered for RESPAWN_REPLY_TIMEOUT_MS.
 * Safe to call every tick: it no-ops while one is pending or once alive.
 */
async function respawnWhenReady() {
  if (isRespawnPending || !character.rip) return;

  isRespawnPending = true;
  const retryMs = await withTimeout(
    respawn().then(
      () => 0,
      (e) => e?.ms ?? 0,
    ),
    RESPAWN_REPLY_TIMEOUT_MS,
  );
  const isUnanswered = retryMs === undefined;
  if (retryMs) await sleep(retryMs + RESPAWN_RETRY_PAD_MS);
  isRespawnPending = false;

  if (retryMs || isUnanswered) return respawnWhenReady();
}

function handle_death() {
  respawnWhenReady();
}

function respawnOnceDead(checksLeft = RESPAWN_DEATH_CHECKS) {
  if (character.rip) {
    harakiriSentAt = 0;
    return respawnWhenReady();
  }
  if (checksLeft > 1) setTimeout(() => respawnOnceDead(checksLeft - 1), 1000);
}

/** One harakiri until its death arrives or HARAKIRI_DEATH_CHECKS runs out */
function commitHarakiri() {
  if (Date.now() - harakiriSentAt < HARAKIRI_DEATH_CHECKS * 1000) return;

  harakiriSentAt = Date.now();
  parent.socket.emit("harakiri");
  respawnOnceDead(HARAKIRI_DEATH_CHECKS);
}

// Potions every character keeps stocked; fighters name one of these in their
// buy_potions cm, the merchant refuses anything else
const DESIRED_POTIONS = ["mpot1", "hpot1"];

// Merchant's own potions: restock to POTION_STACK once it is nearly out
const POTION_STACK = 20;
const POTION_REFILL_AT = 2;

// Fighters ask the merchant for a refill below this
const POTION_REQUEST_AT = 200;

const LOOTING_LIMIT = 15;
var isLooting = false;
/** chest id → its drop data, mtype and drop time; stored so a reconnect can still open it */
var chestSources = {};
/**
 * @param {string} [name]
 * @returns {string} where that character stores its chestSources on this realm
 */
const chestStoreKey = (name = character.name) =>
  `chestSources:${name}:${server.region}${server.id}`;
/** How long a drop may take to show in parent.chests and in the other characters' stores */
const CHEST_SETTLE_MS = 5000;
const CHEST_OPEN_CAP = 1000;
const CHEST_SOURCE_RANGE = 40;
/** Older than this the server opens a chest at goldm 1, so anyone may take it */
const CHEST_EXPIRED_MS = 8 * 60 * 1000;
/** Age at which the Midas user stops waiting for a fuller pile */
const CHEST_STALE_MS = 7 * 60 * 1000;

/** Farthest a chest pays the opener's goldm; past 400 the server opens it dry */
const CHEST_OPEN_REACH = 390;

const MIDAS_GEAR = {
  helmet: "wcap",
  chest: "wattire",
  pants: "wbreeches",
  shoes: "wshoes",
  gloves: "handofmidas",
  amulet: "spookyamulet",
  booster: "goldbooster",
  cape: "horsecapeg",
};

/** "drop" handler: a monster chest lands where its still-listed monster died */
function tagChestSource(data) {
  for (const id in chestSources)
    if (!parent.chests[id] && Date.now() - chestSources[id].at > CHEST_SETTLE_MS)
      delete chestSources[id];

  let source;
  let best = CHEST_SOURCE_RANGE;
  for (const mob of Object.values(parent.entities)) {
    if (mob.type !== "monster") continue;
    const dist = simple_distance(mob, data);
    if (dist <= best) {
      best = dist;
      source = mob;
    }
  }
  const { x, y, map, chest, items } = data;
  chestSources[data.id] = { x, y, map, chest, items, mtype: source?.mtype, at: Date.now() };
  set(chestStoreKey(), chestSources);
}

/** The server keeps a chest until opened; a gone one answers chest_opened {gone} */
function restoreChests() {
  Object.assign(chestSources, get(chestStoreKey()));
  for (const [id, chest] of Object.entries(chestSources))
    if (!parent.chests[id]) parent.add_chest({ ...chest, id });
}

function chestLootingLimit(chest) {
  const hp = G.monsters[chestSources[chest.id]?.mtype]?.hp;
  return hp ? LOOTING_LIMIT * Math.max(5000 / hp, 1) : LOOTING_LIMIT;
}

function isMidasLootDue(chests) {
  return (
    chests.length >= midasLootingThreshold(chests) ||
    chests.some((chest) => isChestOlderThan(chest, CHEST_STALE_MS))
  );
}

/** Each chest counts toward its own monster's limit */
function midasLootingThreshold(chests) {
  if (!chests.length) return LOOTING_LIMIT;
  const weight = chests.reduce(
    (sum, chest) => sum + 1 / chestLootingLimit(chest),
    0,
  );
  return chests.length / weight;
}

/**
 * @param {object} chest
 * @param {object} [opener]
 * @returns {boolean} whether opening it pays the opener's goldm
 */
function isChestInMidasReach(chest, opener = character) {
  return simple_distance(chest, opener) <= CHEST_OPEN_REACH;
}

/** Out of party, the server refuses a chest whose items do not fit */
function canOpenChest(chest) {
  return character.party || character.esize > 0 || !chest.items;
}

/** @returns {object[]} chests whose opening pays our goldm */
function midasChestsInReach() {
  return Object.values(parent.chests).filter(
    (chest) => canOpenChest(chest) && isChestInMidasReach(chest),
  );
}

/**
 * @param {string[]} names
 * @returns {boolean} whether one of them is in our map instance, by its published info
 */
function isAnyInMyInstance(names) {
  return names.some((name) => {
    const info = getCharacterInfo(name);
    return (
      info &&
      !info.rip &&
      info.server === getCurrentServer() &&
      info.in === character.in &&
      Date.now() - info.at < 5 * CHARACTER_STATUS_HEARTBEAT_MS
    );
  });
}

/** @returns {boolean} whether any monster targets us */
function isMonsterTargetingUs() {
  return Object.values(parent.entities).some(
    (mob) => mob.type === "monster" && mob.target === character.name,
  );
}

/** @returns {boolean} whether to wear MIDAS_GEAR */
function wantsMidasGear() {
  if (!MIDAS_CHARACTER.includes(character.name) || character.cave) return false;
  const chests = midasChestsInReach();
  return isOnTrip() ? chests.length > 0 : isMidasLootDue(chests);
}

/**
 * MIDAS_GEAR slots not worn yet whose item is carried.
 * @returns {string[]}
 */
function midasSlotsPending() {
  return Object.entries(MIDAS_GEAR)
    .filter(([slot, name]) => {
      if (slot === "booster") {
        const booster = findInvBooster();
        return booster && booster !== name;
      }
      return (
        character.slots[slot]?.name !== name && findMaxLevelItem(name) >= 0
      );
    })
    .map(([slot]) => slot);
}

/**
 * @param {object[]} chests
 * @returns {Promise<void>}
 */
async function openChests(chests) {
  if (isLooting || !chests.length) return;

  isLooting = true;

  try {
    await withTimeout(
      Promise.allSettled(
        chests
          .slice(0, CHEST_OPEN_CAP)
          .map((chest) => parent.open_chest(chest.id)),
      ),
      2500,
    );
  } finally {
    isLooting = false;
  }
}

/** @returns {boolean} whether the chest dropped longer than `ms` ago */
function isChestOlderThan(chest, ms) {
  return Date.now() - chestSources[chest.id]?.at > ms;
}

/** The server refuses every open in a bank or while invisible */
function canLootHere() {
  const { invis, ethereal } = character.s;
  return !G.maps[character.map].mount && !invis && !ethereal;
}

/** How far cave_open_chest reaches */
const CAVE_LOOT_RANGE = 400;

/**
 * Takes every cave chest in reach.
 * @param {object[]} chests
 * @returns {Promise<void>}
 */
async function lootCaveChests(chests) {
  if (isLooting || character.rip || character.cave.paused) return;

  const reachable = chests.filter(
    (chest) =>
      chest.map === character.map &&
      distance(chest, character) <= CAVE_LOOT_RANGE,
  );
  return openChests(reachable);
}

/**
 * Opens the chests none of the Midas users has on its list: it was not there for the drop.
 * @param {string[]} midasUsers
 * @returns {Promise<void>}
 */
async function lootUnlistedChests(midasUsers) {
  const settled = Object.values(parent.chests).filter(
    (chest) => canOpenChest(chest) && isChestOlderThan(chest, CHEST_SETTLE_MS),
  );
  if (!settled.length) return;

  const listed = Object.assign(
    {},
    ...midasUsers.map((name) => get(chestStoreKey(name))),
  );
  return openChests(settled.filter((chest) => !listed[chest.id]));
}

/**
 * Opens chests, the Midas user's in reach in MIDAS_GEAR.
 * @param {boolean} [forced] - the chests are being left behind
 */
async function midasLooting(forced = false) {
  let chests = Object.values(parent.chests);

  // A cave chest pays the shared purse at face value, so no gear changes it
  if (character.cave) return lootCaveChests(chests);
  if (!canLootHere()) return;

  await openChests(
    chests.filter(
      (chest) =>
        canOpenChest(chest) && isChestOlderThan(chest, CHEST_EXPIRED_MS),
    ),
  );
  chests = Object.values(parent.chests);

  const isMidasUser = MIDAS_CHARACTER.includes(character.name);
  const partiedMidasUsers = MIDAS_CHARACTER.filter((name) =>
    parent.party_list?.includes(name),
  );
  if (isMerchant() && isAnyInMyInstance(partyMems)) return;
  if (!isMerchant() && !isMidasUser) {
    const midasUsersHere = partiedMidasUsers.filter((name) =>
      isAnyInMyInstance([name]),
    );
    if (midasUsersHere.length) return lootUnlistedChests(midasUsersHere);
  }
  chests = chests.filter(canOpenChest);

  // Early exit: do NOT touch isLooting here
  if (
    (isLooting && !forced) ||
    !chests.length ||
    // Only the midas swap spends penalty_cd; opening a chest costs nothing
    (character.s.penalty_cd && isMidasUser && !forced)
  )
    return;

  let shouldReset = false;
  const promises = [];

  const bestLooterCharacter = bestLooter();
  const partyMidasUsers = [...getAlliedNames()]
    .map((id) => get_player(id))
    .filter((player) => player && MIDAS_CHARACTER.includes(player.name));

  const isTravelling =
    (smart.moving || isAdvanceSmartMoving) && !smartmoveDebug;

  try {
    if (isMidasUser) {
      const inReach = chests.filter((chest) => isChestInMidasReach(chest));
      const isDue =
        forced ||
        (isTravelling ? inReach.length > 0 : isMidasLootDue(inReach));
      if (!isDue) return;
      if (!forced && !isTravelling && midasSlotsPending().length) return;

      isLooting = true;
      shouldReset = true;

      if (inReach.length && midasSlotsPending().length) {
        const canWearMidas =
          !character.c.town && (forced || !isMonsterTargetingUs());
        if (canWearMidas) {
          await withTimeout(
            equipBatch(
              { ...MIDAS_GEAR },
              { preventPenaltizeNextAttack: false, preventKeySnatch: false },
            ),
            500,
          );
          if (!forced && midasSlotsPending().length) return;
        }
      }

      const toOpen = forced
        ? [...inReach, ...chests.filter((chest) => !inReach.includes(chest))]
        : inReach;
      for (const chest of toOpen.slice(0, CHEST_OPEN_CAP))
        promises.push(parent.open_chest(chest.id));
    } else if (partyMidasUsers.length) {
      if (forced || isTravelling) {
        isLooting = true;
        shouldReset = true;

        for (const chest of chests.slice(0, CHEST_OPEN_CAP)) {
          if (
            partyMidasUsers.every(
              (player) => !isChestInMidasReach(chest, player),
            )
          ) {
            promises.push(parent.open_chest(chest.id));
          }
        }
      }
    } else if (
      (bestLooterCharacter?.name === character.name || !bestLooterCharacter) &&
      chests.length
    ) {
      isLooting = true;
      shouldReset = true;
      promises.push(loot());
    }

    if (!shouldReset) return;

    await withTimeout(Promise.allSettled(promises), 2500);
  } finally {
    if (shouldReset) isLooting = false;
  }
}

/**
 * As a trip sets off, a Midas user forces a Midas loot of the chests it would
 * leave behind, without holding the trip up. Skipped with a mob on us: the
 * set swaps out our armour.
 * @param {string|Object} destination - what advanceSmartMove was handed
 */
function lootBeforeTrip(destination) {
  if (!MIDAS_CHARACTER.includes(character.name) || character.cave) return;

  const isLeavingReach =
    typeof destination !== "object" ||
    (!!destination.map && destination.map !== character.map) ||
    simple_distance(character, destination) > CHEST_OPEN_REACH;
  if (
    !isLeavingReach ||
    !midasChestsInReach().length ||
    isMonsterTargetingUs()
  )
    return;

  midasLooting(true).catch((e) => console.warn(e));
}

function suicide() {
  if (
    !character.rip &&
    character.hp + (projectileManager?.getIncomingNumber(character.name) ?? 0) <
      Math.max(0.15 * character.max_hp, 3500) &&
    (avgDmgTaken(character) > character.hp ||
      character.ping > 600 ||
      character.s.burned)
  ) {
    commitHarakiri();
    game_log("Harakiri");
  }
}
