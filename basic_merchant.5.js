if (parent.caracAL) {
  parent.caracAL.load_scripts([
    "adventure-land-scripts-backup/merchant_upgrade.10.js",
    "adventure-land-scripts-backup/merchant_bank.17.js",
    "adventure-land-scripts-backup/merchant_craft.18.js",
    "adventure-land-scripts-backup/merchant_service.19.js",
    "adventure-land-scripts-backup/merchant_gathering.22.js",
    "adventure-land-scripts-backup/merchant_exchange.23.js",
    "adventure-land-scripts-backup/merchant_luring.24.js",
    "adventure-land-scripts-backup/merchant_witch.36.js",
    "adventure-land-scripts-backup/merchant_frenzinesss.100.js",
    "adventure-land-scripts-backup/merchant_scout.29.js",
    "adventure-land-scripts-backup/merchant_lucky_slot_finder.30.js",
    "adventure-land-scripts-backup/merchant_cavalry.35.js",
    "adventure-land-scripts-backup/merchant_grace.56.js",
  ]);
} else {
  load_code(10);
  load_code(17);
  load_code(18);
  load_code(19);
  load_code(22);
  load_code(23);
  load_code(24);
  load_code(36);
  load_code(100);
  load_code(29);
  load_code(30);
  load_code(35);
  load_code(56);
}

// Global Vars
/** Who may hold the duty lock; ERRAND covers every bounded trip */
const DUTY = {
  ERRAND: "errand",
  EVENT: "event",
  LURE: "lure",
  DRAG: "drag",
  CAVALRY: "cavalry",
  WITCH: "witch",
};
/** The merchant's one duty lock, `{ owner, since }`, null while free */
var duty = null;

// Set when an exchange fails with inventory_full; makes the emergency banking
// below run even if isInvFull() reads false. Read by merchant_exchange.23.js
// and merchant_frenzinesss.100.js, so it is declared here for all of them.
var invJammed = false;

/** How long the tick's emergency store waits after a pass that freed nothing */
const JAM_STORE_COOLDOWN = 60_000;

/** When the last emergency store pass came back empty-handed */
var jamStoreAt = 0;

const fishingLocation = { map: "main", x: -1367, y: -82 };
const miningLocation = { map: "tunnel", x: -279, y: -148 };

// Merrit parcel config
/** Extra px kept beyond Merrit's clearances */
const STAND_SPACING_MARGIN = 4;
/** Grid step when scanning for a free spot */
const STAND_SCAN_STEP = 8;
/** Server reasons that rule a spot out */
const MERRIT_SPOT_BLOCKERS = ["stand_close", "stand_front", "npc", "area"];
/** Time to walk home before the settle window */
const PARCEL_HOLD_LEAD = 60_000;
/** How long to stay parked past settle_ms before giving up on Merrit */
const PARCEL_HOLD_GRACE = 300_000;
/** How long a refused spot stays off the list */
const STAND_REJECT_MS = 600_000;
/** Wait between scans while no spot is free */
const STAND_RESCAN_MS = 5_000;
/** Any NPC's reach without a computer (server B.sell_dist), less a margin */
const NPC_REACH = 380;

// Merrit parcel state
/** Our claimed parcel spot */
let homeLocation = { map: "main", x: -116, y: 0 };
/** Spots the server refused, "x,y" -> when */
const rejectedStandSpots = new Map();
/** No spot scan before this */
let nextStandScanAt = 0;
/** When we parked on homeLocation, 0 while not */
let standParkedAt = 0;
/** Last merrit_status, with when and where it arrived */
let merritStatus = null;
/** When the parcel cooldown ends, 0 while unknown */
let parcelCooldownEndsAt = 0;

/** Merrit's market rules */
const MERRIT_MARKET = G.npcs.citizen22.market;
/** [x, y] of every NPC on main that never moves */
const FIXED_MAIN_NPCS = (G.maps.main.npcs ?? [])
  .filter((npc) => {
    const def = G.npcs[npc.id];
    return def && def.role !== "citizen" && !def.moving && !npc.loop;
  })
  .map((npc) => npc.position ?? npc.positions?.[0])
  .filter(Boolean);
/** Xyn's [x, y] on main */
const XYN_POSITION = G.maps.main.npcs.find(
  (npc) => npc.id === "exchange",
)?.position;

parent.socket?.on("merrit_status", (data) => {
  const reasons = data?.reasons ?? [];
  const now = Date.now();

  merritStatus = {
    reasons,
    at: now,
    x: character.real_x,
    y: character.real_y,
  };

  if (reasons.some((r) => r.code === "unavailable")) return;

  // Only a cooldown reason carries a parcel ETA. A missing one is not a zero
  // cooldown: any other status, "warming up" among them, would otherwise set
  // the hold to now and park the stand for a parcel that is not coming.
  const cooldown = reasons.find((r) => r.code === "cooldown");
  parcelCooldownEndsAt = cooldown ? now + cooldown.remaining_ms : 0;
});

parent.socket?.emit("interaction", { type: "merrit_info" });

/** @returns {boolean} whether the stand must stay parked for the next parcel */
function isAwaitingParcel() {
  if (!parcelCooldownEndsAt) return false;

  const { settle_ms } = MERRIT_MARKET;
  const now = Date.now();

  const holdStart = parcelCooldownEndsAt - settle_ms - PARCEL_HOLD_LEAD;
  if (now < holdStart) return false;

  const isParked =
    standParkedAt &&
    character.stand &&
    distanceToSpot(homeLocation) <= MERRIT_MARKET.anchor_tolerance;
  if (!isParked) return true;

  // Parked long enough and still nothing, so let this trip go
  const parkedFor = now - Math.max(standParkedAt, holdStart);
  return parkedFor <= settle_ms + PARCEL_HOLD_GRACE;
}

/** @returns {number} centre-to-centre px from us to spot */
const distanceToSpot = (spot) =>
  Math.hypot(character.real_x - spot.x, character.real_y - spot.y);

/** @returns {boolean} whether the bag networks us to NPCs: the server counts `computer` and `supercomputer` */
const haveAComputer = () =>
  locate_item("computer") !== -1 || locate_item("supercomputer") !== -1;

/** @returns {boolean} whether NPCs answer us where we stand: a computer works anywhere but the bank, which refuses every trade */
const canUseNpcsRemotely = () => haveAComputer() && !isInBank();

/**
 * @param {{x: number, y: number}} spot
 * @returns {boolean} whether another open stand rules this spot out
 */
function isSpotTaken(spot) {
  for (const id in parent.entities) {
    const entity = parent.entities[id];
    if (entity?.type !== "character" || !entity.stand) continue;
    if (entity.name === character.name) continue;

    const dx = Math.abs(spot.x - entity.real_x);
    const dy = Math.abs(spot.y - entity.real_y);

    if (
      Math.hypot(dx, dy) <=
      MERRIT_MARKET.stand_clearance + STAND_SPACING_MARGIN
    )
      return true;

    if (
      dx <= MERRIT_MARKET.front_width + STAND_SPACING_MARGIN &&
      dy <= MERRIT_MARKET.front_clearance + STAND_SPACING_MARGIN
    )
      return true;
  }

  return false;
}

/**
 * @param {{x: number, y: number}} spot
 * @returns {boolean} whether Merrit would visit a stand opened here
 */
function isSpotViable(spot) {
  const rejectedAt = rejectedStandSpots.get(`${spot.x},${spot.y}`);
  if (Date.now() - rejectedAt < STAND_REJECT_MS) return false;

  const inArea = MERRIT_MARKET.areas.some(
    ([x0, y0, x1, y1]) =>
      spot.x >= x0 && spot.x <= x1 && spot.y >= y0 && spot.y <= y1,
  );
  if (!inArea) return false;

  const nearNpc = FIXED_MAIN_NPCS.some(
    ([x, y]) =>
      Math.hypot(spot.x - x, spot.y - y) <=
      MERRIT_MARKET.npc_clearance + STAND_SPACING_MARGIN,
  );
  if (nearNpc) return false;

  try {
    if (!strategicSmartMove.isStandablePoint({ map: "main", ...spot }))
      return false;
  } catch (e) {}

  return !isSpotTaken(spot);
}

/** @returns {boolean} whether we already stand open on homeLocation */
function isHoldingHome() {
  const holding =
    character.map === homeLocation.map &&
    character.stand &&
    !character.moving &&
    distanceToSpot(homeLocation) <= MERRIT_MARKET.anchor_tolerance;

  if (!holding) standParkedAt = 0;
  else if (!standParkedAt) {
    standParkedAt = Date.now();
    parent.socket?.emit("interaction", { type: "merrit_info" });
  }

  return holding;
}

/** @returns {boolean} whether the server refused our spot since we parked */
function isHomeRefused() {
  if (!standParkedAt || !merritStatus || merritStatus.at < standParkedAt)
    return false;

  const anchor = MERRIT_MARKET.anchor_tolerance;
  const statusOffset = Math.hypot(
    merritStatus.x - homeLocation.x,
    merritStatus.y - homeLocation.y,
  );
  if (statusOffset > anchor) return false;

  return merritStatus.reasons.some((r) =>
    MERRIT_SPOT_BLOCKERS.includes(r.code),
  );
}

/**
 * @param {{x: number, y: number}} spot
 * @returns {boolean} whether Xyn exchanges from here without a computer
 */
function isInXynReach(spot) {
  if (!XYN_POSITION) return false;
  const [x, y] = XYN_POSITION;
  return Math.hypot(spot.x - x, spot.y - y) <= NPC_REACH;
}

/**
 * @param {{x: number, y: number}} spot
 * @returns {boolean} whether a spot is as good as it gets for us
 */
function isPreferredSpot(spot) {
  return haveAComputer() || isInXynReach(spot);
}

/** @returns {Object|undefined} the nearest viable spot, Xyn's reach first */
function findStandSpot() {
  let best;
  let bestRank = Infinity;

  for (const [x0, y0, x1, y1] of MERRIT_MARKET.areas) {
    for (let x = x0; x <= x1; x += STAND_SCAN_STEP) {
      for (let y = y0; y <= y1; y += STAND_SCAN_STEP) {
        const spot = { map: "main", x, y };
        // Any preferred spot outranks every other one
        const rank = distanceToSpot(spot) + (isPreferredSpot(spot) ? 0 : 1e6);
        if (rank >= bestRank || !isSpotViable(spot)) continue;

        best = spot;
        bestRank = rank;
      }
    }
  }

  return best;
}

/**
 * Keeps homeLocation on a spot Merrit will visit; one we already hold is ours.
 * @returns {Object} homeLocation
 */
function claimStandSpot() {
  if (character.map !== homeLocation.map) return homeLocation;

  if (isHoldingHome()) {
    if (!isHomeRefused()) return homeLocation;
    rejectedStandSpots.set(`${homeLocation.x},${homeLocation.y}`, Date.now());
  } else if (isSpotViable(homeLocation) && isPreferredSpot(homeLocation)) {
    return homeLocation;
  }

  if (Date.now() < nextStandScanAt) return homeLocation;

  // Nothing free keeps the old spot: the stand still sells, just no parcel
  const spot = findStandSpot();
  nextStandScanAt = Date.now() + STAND_RESCAN_MS;
  if (!spot) return homeLocation;

  if (spot.x !== homeLocation.x || spot.y !== homeLocation.y) {
    log(`Merrit spot moved to ${spot.x},${spot.y}`);
    homeLocation = spot;
  }

  return homeLocation;
}

async function moveHome() {
  const spot = claimStandSpot();

  if (
    distanceToSpot(spot) <= MERRIT_MARKET.anchor_tolerance ||
    smart.moving ||
    isAdvanceSmartMoving ||
    isOnDuty(DUTY.DRAG)
  )
    return;

  try {
    log("Moving back Town!");
    await advanceSmartMove(spot, {
      exact: true,
      useScare: !isLuring(),
    });

    if (locate_item("stand0") === -1 && !haveAComputer()) {
      await retrieveBankItem("stand0");
    }
  } catch (e) {
    if (e?.reason === "failed" && e.failed) {
      await town().catch(() => undefined);
    }
    console.warn("movehome error:", e);
  }
}

const MERCHANT_LOOPS = {
  gapMs: 100,
  upkeepGapMs: 750,
  timeoutMs: 300000,
  craftIdleMs: 5000,
};

/**
 * Runs walk under the errand duty, the one gate every loop's walk goes through,
 * so two loops never move the merchant at once.
 * @param {(lock: Object) => Promise} walk
 * @returns {Promise<boolean>} false when another walk or duty holds the merchant
 */
async function runErrand(walk) {
  if (smart.moving || isAdvanceSmartMoving) return false;
  const lock = takeDuty(DUTY.ERRAND);
  if (!lock) return false;
  try {
    await walk(lock);
    return true;
  } finally {
    releaseDuty(lock);
  }
}

/** Closes the stand the moment we move and reopens it once we stop */
async function merchantStand() {
  // At an event the stand stays open while orbiting, never on the way there
  const isTravelling = smart.moving || isAdvanceSmartMoving;
  if (
    character.moving &&
    character.stand &&
    (!isOnDuty(DUTY.EVENT) || isTravelling)
  ) {
    close_stand();
    await equipBatch(calculateMerchantEquipments());
  } else if (
    !character.moving &&
    !character.stand &&
    !smart.moving &&
    !isAdvanceSmartMoving &&
    !isOnDuty(DUTY.EVENT) &&
    !isOnDuty(DUTY.CAVALRY)
  )
    open_stand();
}

/** @returns {boolean} whether nothing is walking or holding the merchant */
function isMerchantIdle() {
  return (
    !character.moving && !smart.moving && !isAdvanceSmartMoving && !isOnDuty()
  );
}

/** Scare, heal request, gear and bag order */
async function merchantUpkeep() {
  if (!isLuring()) scareAwayMobs();

  if (isMerchantIdle()) await sortInv();

  if (
    character.hp < character.max_hp - 1000 &&
    (!get_entity(PRIEST) || distance(character, get_entity(PRIEST)) > 150)
  ) {
    requestPartyHeal();
  }

  if (!shouldGoChilling()) await equipBatch(calculateMerchantEquipments());
}

async function merchantImprove() {
  // Upgrading needs a slot for its scroll, so a jammed bag sells one copy first
  await freeBagSlotForWork();
  await Promise.allSettled([
    compoundInv(),
    upgradeInv().then((upgraded) => upgraded || probeLuckySlot()),
  ]);
}

function merchantDisposal() {
  return Promise.allSettled([
    exchangeSomething(),
    dismantleSomething(),
    !isInventorySorting() && !isInBank() && sellMarkedItems(),
  ]);
}

/** The bag and bank a craft pass last saw, and when it ran */
const craftWatch = { signature: "", ranAt: 0 };

/** Runs the craft table when the bag or bank changed, or craftIdleMs passed for the non-item gates */
function merchantCraft() {
  // character.bank is only set inside the bank; outside it the bank cannot change
  const signature = JSON.stringify([character.items, character.bank ?? null]);
  if (
    signature === craftWatch.signature &&
    Date.now() - craftWatch.ranAt < MERCHANT_LOOPS.craftIdleMs
  )
    return;
  craftWatch.signature = signature;
  craftWatch.ranAt = Date.now();

  return Promise.allSettled([
    craft("xbox", 1, homeLocation),
    craft("orba", 1, homeLocation),
    // craft("armorring", 1, homeLocation),
    // craft("resistancering", 1, homeLocation),
    // craft("froststaff", 1, { map: "main", x: -2, y: 295 }),
    craft("carrotsword", 1, { map: "main", x: -2, y: 295 }),
    craft("wingedboots", character.esize - 8, { map: "main", x: -2, y: 295 }),
    craft("pouchbow", character.esize - 8, { map: "main", x: -2, y: 295 }),
    craft("elixirdex1", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirdex2", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirint1", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirint2", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirstr1", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirstr2", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirvit1", 1, { map: "main", x: -2, y: 295 }),
    craft("elixirvit2", 1, { map: "main", x: -2, y: 295 }),
    craft("cloverstud", 1, { map: "main", x: -2, y: 295 }),
    craft("scribeorb", 1, { map: "main", x: -2, y: 295 }),
    craft("glacierseal", 1, { map: "main", x: -2, y: 295 }),
    // craft("firestaff", character.esize - 6, { map: "main", x: -2, y: 295 }),
    craft("firestars", character.esize - 6, { map: "main", x: -2, y: 295 }),
    craft("basketofeggs", 1, homeLocation),
    craft("lanternshield", 1, { map: "main", x: -2, y: 295 }),
  ]);
}

/** Respawn, events, gathering, the walk home and emergency banking, one step at a time */
async function merchantRoute() {
  if (character.rip) return respawnWhenReady();

  // Events outrank chilling
  const hasEventToJoin = !!getEventToJoin() && !isAwaitingParcel();

  const canGather = !hasEventToJoin && !isInvFull(GATHER_FREE_SLOTS);

  if (!hasEventToJoin) maybeOpenDungeon();

  if (canGather && !is_on_cooldown("mining")) goMining();
  else if (canGather && !is_on_cooldown("fishing")) goFishing();
  else if (
    !hasEventToJoin &&
    !character.c.mining &&
    !character.c.fishing &&
    !isOnDuty()
  )
    await moveHome();

  // Room of its own clears the jam, so a tight bank cannot strand exchanging
  if (invJammed && !isInvFull(6)) invJammed = false;

  // A tight bank makes the store a no-op, so don't hold the duty off an event
  // for it, and back off a whole minute after a pass that freed nothing rather
  // than forcing the trip again on the next tick
  if (
    (isInvFull() || invJammed) &&
    !isBankTight &&
    Date.now() - jamStoreAt > JAM_STORE_COOLDOWN
  )
    await runErrand(async () => {
      const freeBefore = character.esize;
      await bankStoreRoutine(true);
      if (character.esize <= freeBefore) jamStoreAt = Date.now();
      else invJammed = false;
    });
}

/**
 * Loops a chore that restarts gapMs after its pass ends, mid-walk too.
 * @param {() => Promise} cast
 * @param {number} [gapMs]
 */
function runChoreLoop(cast, gapMs = MERCHANT_LOOPS.gapMs) {
  runLoop({
    skill: cast.name,
    cast,
    floorMs: gapMs,
    timeoutMs: MERCHANT_LOOPS.timeoutMs,
    whileMoving: true,
    whileDead: cast === merchantRoute,
  });
}

/**
 * Loops a pass that returns its next delay in ms and checks walking and death itself.
 * @param {() => Promise<number|void>} cast
 * @param {Object} [options] - runLoop overrides
 */
function runSelfPacedLoop(cast, options = {}) {
  runLoop({
    skill: cast.name,
    cast,
    whileMoving: true,
    whileDead: true,
    timeoutMs: Infinity,
    ...options,
  });
}

/** Every merchant loop; started once Bean has set our home */
function startMerchantLoops() {
  runChoreLoop(merchantRoute);
  runChoreLoop(merchantStand);
  runChoreLoop(merchantUpkeep, MERCHANT_LOOPS.upkeepGapMs);
  runChoreLoop(merchantImprove);
  runChoreLoop(merchantDisposal);
  runChoreLoop(merchantCraft);

  runSelfPacedLoop(syncBankData);
  runSelfPacedLoop(bankLoop, {
    canUse: isBankRunDue,
    floorMs: BANK_IDLE_POLL_MS,
  });
  runSelfPacedLoop(lureMechaGnome);
  runSelfPacedLoop(dragEnt);
  runSelfPacedLoop(cavalryOneeyeLoop);
  runSelfPacedLoop(merchantAttackLoop, { nextDelayMs: getLoopInterval });
  runSelfPacedLoop(merchantScoutingLoop);
  runSelfPacedLoop(collectPartyLoot);
  runLoop({
    skill: "busyBubble",
    floorMs: 1500,
    canUse: () =>
      character.q?.upgrade ||
      character.q?.compound ||
      character.q?.exchange ||
      character.c?.fishing ||
      character.c?.mining,
    cast: async () => parent.socket.emit("property", { typing: true }),
  });
}

/**
 * @param {string} [owner] one of DUTY; omitted asks whether anyone holds it
 * @returns {boolean} whether the duty lock is held (by owner)
 */
function isOnDuty(owner) {
  if (!duty) return false;
  return owner === undefined || duty.owner === owner;
}

/** @returns {boolean} whether a lure, an ent drag or a cavalry run holds the duty */
function isLuring() {
  return (
    isOnDuty(DUTY.LURE) || isOnDuty(DUTY.DRAG) || isOnDuty(DUTY.CAVALRY)
  );
}

/**
 * @param {string} owner one of DUTY
 * @param {{overEvent?: boolean, overGather?: boolean}} [options] overEvent takes
 *   the lock from an event fight, overGather from a running gather
 * @returns {Object|null} the lock to hand back to releaseDuty, null when refused
 */
function takeDuty(owner, { overEvent = false, overGather = false } = {}) {
  if (duty && !(overEvent && duty.owner === DUTY.EVENT)) return null;
  if (!overGather && isGathering()) return null;

  duty = { owner, since: Date.now() };
  return duty;
}

/** Frees the duty only if lock still holds it */
function releaseDuty(lock) {
  if (lock && duty === lock) duty = null;
}

/** Tells the watchdog below that lock is still being used */
function renewDuty(lock) {
  if (lock && duty === lock) lock.since = Date.now();
}

const DUTY_STALE_MS = 300000;
const DUTY_WATCHDOG_INTERVAL = 30000;

setInterval(function () {
  if (duty && Date.now() - duty.since > DUTY_STALE_MS) duty = null;
}, DUTY_WATCHDOG_INTERVAL);

// --- Skills, each on its own runLoop (see startSkillLoops) ---

// Merchant's Luck lasts an hour; ours get topped up with half of it left
const MLUCK_REFRESH_MS = 1800000;
// A stranger we aimed at is passed over this long, whether the cast landed or not
const MLUCK_RETRY_MS = 1000;

/** character name -> when we last aimed an mluck at them */
const mluckAimedAt = {};

/**
 * @param {Object} entity - a character within mluck range
 * @returns {boolean} whether they still want our luck
 */
function wantsMluck(entity) {
  const buff = entity.s?.mluck;

  if (!buff) return true;

  // Already ours, so it is a top-up rather than a fresh cast
  if (isOwnedCharacter(entity.name) || buff.f === character.name)
    return buff.ms < MLUCK_REFRESH_MS;

  // Strong luck can't be overwritten, so it isn't worth an attempt
  if (buff.strong) return false;

  return Date.now() - (mluckAimedAt[entity.name] ?? 0) > MLUCK_RETRY_MS;
}

/** @returns {Object} the character most worth lucking, ours first */
function getMluckTarget() {
  const candidates = [character];

  for (const id in parent.entities) {
    const entity = parent.entities[id];
    if (entity?.type !== "character" || entity.npc || entity.rip) continue;
    if (!is_in_range(entity, "mluck")) continue;
    candidates.push(entity);
  }

  return candidates.filter(wantsMluck).sort((lhs, rhs) => {
    const lhsOurs = isOwnedCharacter(lhs.name);
    const rhsOurs = isOwnedCharacter(rhs.name);
    if (lhsOurs !== rhsOurs) return lhsOurs ? -1 : 1;

    return (lhs.s?.mluck?.ms ?? 0) - (rhs.s?.mluck?.ms ?? 0);
  })[0];
}

function startSkillLoops() {
  // runLoop always calls canUse right before cast, so canUse stashes what
  // it approved and cast reuses it instead of recomputing the scan.
  let pendingMluckTarget = null;

  runLoop({
    skill: "mluck",
    floorMs: 100,
    whileMoving: true,
    canUse: () => {
      if (character.mp < G.skills.mluck.mp) return false;
      pendingMluckTarget = getMluckTarget();
      return pendingMluckTarget != null;
    },
    cast: () => {
      mluckAimedAt[pendingMluckTarget.name] = Date.now();
      return use_skill("mluck", pendingMluckTarget);
    },
  });
}

function on_party_invite(name) {
  if (name === partyMems[0]) accept_party_invite(name);
} // called by the inviter's name

/**
 * Handler to buy from Ponty.
 * @type {{name: string, maxLevel?: number, minLevel?: number, property?: string}[]}
 * maxLevel/minLevel/property are optional filters — when omitted that check is skipped.
 * `property` matches the secondhands item's `p` field (e.g. "shiny", "glitched").
 */
const ITEM_NEEDED = [
  { name: "strring" },
  { name: "intring" },
  // { name: "dexring" },
  { name: "dexearring" },
  { name: "bataxe" },
  { name: "pinkie" },
  { name: "ololipop" },
  { name: "jacko" },
  { name: "gcape" },
  { name: "carrot" },
  { name: "brownenvelope" },
  { name: "harbringer" },
  // { name: "throwingstars", maxLevel: 0 },
  { name: "angelwings" },
  // { name: "smoke" },
  // { name: "gphelmet" },
  { name: "vitring", maxLevel: 3 },
  { name: "vitearring", maxLevel: 3 },
  // { name: "wbook0", maxLevel: 4 },
  { name: "embercore" },
  { name: "shield", maxLevel: 6 },
];

/** @returns {boolean} whether the secondhands entry satisfies the wanted item's filters */
function matchesWantedItem(item, wanted) {
  const level = item.level || 0;
  if (wanted.maxLevel !== undefined && level > wanted.maxLevel) return false;
  if (wanted.minLevel !== undefined && level < wanted.minLevel) return false;
  if (wanted.property !== undefined && item.p !== wanted.property) return false;
  return true;
}

function secondhandsHandler(events) {
  if (isInvFull(6) || isInBank()) return false;
  for (const item of events) {
    if (!item) continue;

    // Fails closed: an unreadable item is left alone rather than bought to be resold
    let wouldResell = true;
    try {
      wouldResell = shouldSellItem(item);
    } catch (e) {
      console.warn("secondhands sell check failed", item.name, e);
    }
    if (wouldResell) continue;

    const wanted = ITEM_NEEDED.find((w) => w.name === item.name);
    if (!wanted) continue;
    if (!matchesWantedItem(item, wanted)) continue;
    parent.socket.emit("sbuy", { rid: item.rid });
  }
}

// Clear handler when code is terminated
function on_destroy() {
  parent.socket.removeListener("secondhands", secondhandsHandler);
  clear_drawings(); // <-- Default in on_destroy
  clear_buttons(); // <-- Default in on_destroy
}

/** Bean sets our home before the merchant loops start; no loop respawns us yet */
async function settleHomeFirst() {
  while (character.rip || (await settleHome())) {
    respawnWhenReady();
    await sleep(1000);
  }
}

settleHomeFirst().finally(startMerchantLoops);
startSkillLoops();

// Register secondhands event handler
parent.socket.on("secondhands", secondhandsHandler);
parent.socket.on("player", updateBank);
setInterval(() => {
  // Send request for Ponty inventory
  parent.socket.emit("secondhands");
}, 12000);

// setInterval(() => {
//   const blade = itemsHighestLevel["blade"];
//   const quantity = blade?.quantity ?? 0; // # of blades at highest level
//   const level = blade?.level ?? 0; // that highest level
//   const count = blade?.count ?? 0; // total blades owned

//   const haveEnoughHighLevel = quantity > 1 && level > 8;
//   const haveEnoughTotal = count >= 60;

//   if (
//     !isInvFull(5) &&
//     (haveAComputer() || character.map === "main") &&
//     !(haveEnoughHighLevel || haveEnoughTotal)
//   ) {
//     buy("blade", character.esize - 7);
//   }
// }, 2000);
