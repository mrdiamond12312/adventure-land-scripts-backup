// Merchant Frenzinessss!
// Get him to join in events & chickens!

// Hold the shot while he's below this hp
const EVENT_RETREAT_HP_RATIO = 0.8;

// Or with our priest nearby
const EVENT_COVERED_RETREAT_HP_RATIO = 0.4;

// Orbit radius
const EVENT_RANGE_RATE = 0.85;

// Close the gap if target too far
const EVENT_APPROACH_MULTIPLIER = 1.4;

// Smartmoving to other mobs if the current one have hp higher than the lowest one
const EVENT_SWITCH_MARGIN = 0.001;

// Sniping mobs
const SNIPE_MAX_PREDICTED_HP = 200;
/** Mtypes shot at any hp once inside dartgun reach */
const SNIPE_ALWAYS_MTYPES = ["grinch"];

var lastPartyHealRequest = 0;

// The event this loop is currently committed to, for the switch margin above
var currentEventName = undefined;

/**
 * Polled by hitAndRun (basic_function.7.js) before it moves us. The orbit radius
 * is `character.range * rangeRate`, so kiting while the broom is still in hand
 * would have the merchant hold a melee-length orbit around a boss.
 * @returns {boolean}
 */
function shouldMerchantKite() {
  if (!isOnDuty(DUTY.EVENT)) return false;
  if (character.slots.mainhand?.name !== ATTACK_WEAPON) return false;

  // Whatever we're shooting is about to die anyway — orbiting it just walks us
  // out of position for the boss
  const target = get_target();
  if (
    target &&
    target.mtype !== currentEventName &&
    getPredictedHp(target) < SNIPE_MAX_PREDICTED_HP
  )
    return false;

  return true;
}

/** @returns {boolean} whether someone other than us is holding the boss' aggro */
function isEventTanked(eventName) {
  const eventInfo = server.status[eventName];
  if (!eventInfo) return false;

  const instance = get_nearest_monster({ type: eventName });
  const aggroHolder = instance?.target ?? eventInfo.target;

  return !!aggroHolder && aggroHolder !== character.name;
}

/** @returns {boolean} whether somebody other than us is holding this mob */
function isSomeoneElsesTarget(target) {
  return !!target?.target && target.target !== character.name;
}

/**
 * Generic gate every boss if they are aggroed
 */
function isSafeToHit(target) {
  if (!target || target.rip || target.dead) return false;
  // Untargeted or on us: our hit is what aggroes it, or it is already coming
  return isSomeoneElsesTarget(target);
}

/**
 * Boss table.
 * `shouldJoin` whether to join the boss,
 * `strategy` travels and returns the entity to hit,
 * `shouldAttack` is the only gate before we shoot — tanked bosses use `isSafeToHit`,
 * the harmless ones only check their own quirk.
 * `rangeRate` overrides EVENT_RANGE_RATE for the orbit.
 * @type {Object<string, {rangeRate?: number, shouldJoin: () => boolean, shouldAttack: (target?: Object) => boolean, strategy: () => Promise<Object|undefined>}>}
 */
const BOSS_CONFIGS = {
  crabxx: {
    shouldJoin: () => isEventTanked("crabxx") && !!server.status.crabxx?.live,
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let { crabxxInstance } = getCrabsForCrabxx();

      if (!crabxxInstance) {
        await advanceSmartMove(server.status.crabxx);
        ({ crabxxInstance } = getCrabsForCrabxx());
      }

      return crabxxInstance;
    },
  },
  snowman: {
    shouldJoin: () => server.status.snowman?.live,
    shouldAttack: (target) => !!target && !target.s?.fullguardx,
    strategy: async () => {
      let snowmanInstance = get_nearest_monster({ type: "snowman" });
      if (!snowmanInstance) {
        await advanceSmartMove(server.status.snowman);
        snowmanInstance = get_nearest_monster({ type: "snowman" });
      }
      return snowmanInstance;
    },
  },
  dragold: {
    shouldJoin: () => isEventTanked("dragold"),
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let dragoldInstance = get_nearest_monster({ type: "dragold" });
      if (!dragoldInstance) {
        await advanceSmartMove(server.status.dragold);
        dragoldInstance = get_nearest_monster({ type: "dragold" });
      }
      return dragoldInstance;
    },
  },
  mrpumpkin: {
    shouldJoin: () => isEventTanked("mrpumpkin"),
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let pumpkinInstance = get_nearest_monster({ type: "mrpumpkin" });
      if (!pumpkinInstance) {
        await advanceSmartMove(server.status.mrpumpkin);
        pumpkinInstance = get_nearest_monster({ type: "mrpumpkin" });
      }
      return pumpkinInstance;
    },
  },
  mrgreen: {
    shouldJoin: () => isEventTanked("mrgreen"),
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let greenInstance = get_nearest_monster({ type: "mrgreen" });
      if (!greenInstance) {
        await advanceSmartMove(server.status.mrgreen);
        greenInstance = get_nearest_monster({ type: "mrgreen" });
      }
      return greenInstance;
    },
  },
  horseman: {
    shouldJoin: () => isAtHomeServer() && isEventTanked("horseman"),
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let horsemanInstance = get_nearest_monster({ type: "horseman" });
      if (!horsemanInstance) {
        await advanceSmartMove(server.status.horseman);
        horsemanInstance = get_nearest_monster({ type: "horseman" });
      }
      return horsemanInstance;
    },
  },
  franky: {
    rangeRate: 0.5,
    shouldJoin: () => isEventTanked("franky"),
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let frankyInstance = get_nearest_monster({ type: "franky" });
      if (!frankyInstance) {
        await advanceSmartMove(server.status.franky);
        frankyInstance = get_nearest_monster({ type: "franky" });
      }
      return frankyInstance;
    },
  },
  icegolem: {
    shouldJoin: () => isEventTanked("icegolem"),
    shouldAttack: isSafeToHit,
    strategy: async () => {
      let icegolemInstance = get_nearest_monster({ type: "icegolem" });
      if (!icegolemInstance) {
        await advanceSmartMove(server.status.icegolem);
        icegolemInstance = get_nearest_monster({ type: "icegolem" });
      }
      return icegolemInstance;
    },
  },
  rudolph: {
    shouldJoin: () => !!server.status.rudolph?.live,
    shouldAttack: (target) => !!target,
    strategy: async () => {
      let reindeer = get_nearest_monster({ type: "rudolph" });
      if (!reindeer) {
        await advanceSmartMove(server.status.rudolph);
        reindeer = get_nearest_monster({ type: "rudolph" });
      }
      return reindeer;
    },
  },
  wabbit: {
    shouldJoin: () => !!server.status.wabbit?.live && !!server.status.wabbit?.x,
    shouldAttack: (target) => !!target,
    strategy: async () => {
      let wabbitInstance = get_nearest_monster({ type: "wabbit" });
      if (!wabbitInstance) {
        await advanceSmartMove(server.status.wabbit);
        wabbitInstance = get_nearest_monster({ type: "wabbit" });
      }
      return wabbitInstance;
    },
  },
  pinkgoo: {
    shouldJoin: () =>
      !!server.status.pinkgoo?.live && !!server.status.pinkgoo?.x,
    shouldAttack: (target) => !!target,
    strategy: async () => {
      let pinkgooInstance = get_nearest_monster({ type: "pinkgoo" });
      if (!pinkgooInstance) {
        await advanceSmartMove(server.status.pinkgoo);
        pinkgooInstance = get_nearest_monster({ type: "pinkgoo" });
      }
      return pinkgooInstance;
    },
  },
};

/**
 * Remaining hp share of a live event boss
 * @returns {number} 0..1, defaulting to 1 (full) when the event reports no hp
 */
function getEventHpRatio(eventName) {
  const eventInfo = server.status[eventName];
  const instance = get_nearest_monster({ type: eventName });
  const source = instance ?? eventInfo;

  if (!source?.hp) return 1;

  const maxHp = source.max_hp ?? G.monsters[eventName]?.hp;
  if (!maxHp) return 1;

  return source.hp / maxHp;
}

/** @returns {boolean} whether the event is still running */
function isEventStillLive(eventName) {
  return (
    !!server.status[eventName]?.live ||
    !!get_nearest_monster({ type: eventName })
  );
}

/**
 * Which live event to go to.Lowest %HP one if concurrently occurs
 * @returns {string|undefined}
 */
function getEventToJoin() {
  const joinable = Object.keys(BOSS_CONFIGS).filter((eventName) => {
    try {
      return BOSS_CONFIGS[eventName].shouldJoin();
    } catch (e) {
      console.warn(`shouldJoin(${eventName}) failed:`, e);
      return false;
    }
  });

  // A boss we already committed to keeps its slot while it lives: `shouldJoin`
  // reads its momentary aggro, which drops every time it switches target
  if (
    currentEventName &&
    !joinable.includes(currentEventName) &&
    isEventStillLive(currentEventName)
  ) {
    joinable.push(currentEventName);
  }

  const best = joinable
    .sort((lhs, rhs) => getEventHpRatio(lhs) - getEventHpRatio(rhs))
    .shift();

  if (!best || !joinable.includes(currentEventName)) return best;

  const isWorthSwitching =
    getEventHpRatio(best) <
    getEventHpRatio(currentEventName) - EVENT_SWITCH_MARGIN;

  return isWorthSwitching ? best : currentEventName;
}

/**
 * Blockers that stop us *starting* a fight.
 * @returns {boolean}
 */
function isMerchantBusy() {
  return (
    // The startup bank trip comes first — everything downstream reads its cache
    !hasVisitedBank ||
    (isOnDuty() && !isOnDuty(DUTY.EVENT)) ||
    mustAbandonFight()
  );
}

/**
 * Dont fight while urgent task
 * @returns {boolean}
 */
function mustAbandonFight() {
  return character.rip || isInvFull(3) || invJammed;
}

/** @returns {boolean} whether the event fight holds the duty now */
function acquireEventDuty() {
  if (isOnDuty(DUTY.EVENT)) {
    renewDuty(duty);
    return true;
  }
  return !!takeDuty(DUTY.EVENT);
}

function releaseEventDuty() {
  currentEventName = undefined;
  // hitAndRun reads this global; hand it back so nothing inherits our orbit
  rangeRate = basicRangeRate;

  if (isOnDuty(DUTY.EVENT)) releaseDuty(duty);
}

/**
 * hp minus everything already in the air, same measure getCrabsForCrabxx uses.
 * @returns {number}
 */
function getPredictedHp(entity) {
  const incoming = projectileManager?.getIncomingNumber(entity.id) ?? 0;
  return (entity.hp ?? 0) + incoming;
}

/**
 * A SNIPE_ALWAYS_MTYPES mob, else anything nearly dead, already inside dartgun range
 *  so it costs the merchant nothing but the shot.
 * @returns {Object|undefined}
 */
function getSnipeTarget() {
  // Max range or base range if equipped
  const snipeRange = getAttackWeaponReach();
  if (!snipeRange) return undefined;

  let bestTarget;
  let bestHp = SNIPE_MAX_PREDICTED_HP;

  for (const id in parent.entities) {
    const entity = parent.entities[id];

    if (!entity || entity.type !== "monster" || entity.rip || entity.dead)
      continue;
    if (distance(character, entity) > snipeRange) continue;
    if (SNIPE_ALWAYS_MTYPES.includes(entity.mtype)) return entity;

    const predictedHp = getPredictedHp(entity);
    if (predictedHp <= 0 || predictedHp >= bestHp) continue;

    bestTarget = entity;
    bestHp = predictedHp;
  }

  return bestTarget;
}

/** @returns {boolean} whether a snipe may take over our position and gear */
function canSnipe() {
  return !(isLuring() || character.c.mining || character.c.fishing);
}

/**
 * What calculateMerchantEquipment should be returning
 * @returns {boolean}
 */
function shouldHoldAttackWeapon() {
  if (isOnDuty(DUTY.DRAG) || isOnDuty(DUTY.EVENT) || isOnDuty(DUTY.CAVALRY))
    return true;

  return canSnipe() && !!getSnipeTarget();
}

/**
 * Takes the free kill if there is one. Skips anything that owns our position
 * (a lure/drag, a channelled gather).
 * @param {Promise[]} promisesToAwait the tick's bucket, awaited by the loop
 * @returns {boolean} whether the shot was spent
 */
function snipeNearbyWeakMob(promisesToAwait) {
  if (!canSnipe()) return false;

  const target = getSnipeTarget();
  if (!target) return false;

  if (character.s.penalty_cd || ms_to_next_skill("attack") > 0) return false;

  // The broom can't reach it — the gear plan already agrees, since it branches
  // on the same target being there, so next tick has the weapon in hand
  if (character.slots.mainhand?.name !== ATTACK_WEAPON) return false;

  if (!is_in_range(target, "attack")) return false;

  change_target(target);
  promisesToAwait.push(attack(target).catch((e) => console.warn(e)));

  return true;
}

/**
 * Our priest nearby?
 * @returns {Object|undefined}
 */
function getCoveringHealer() {
  const healer = get_entity(HEALER) ?? get_entity(PRIEST) ?? get_entity(RANGER);
  if (!healer || healer.rip || healer.hp <= 0) return undefined;

  const healRange = (healer.range ?? G.skills.heal?.range ?? 175) * 0.9;
  return distance(character, healer) <= healRange ? healer : undefined;
}

/**
 * Opens the stand while there is nothing worth shooting.
 */
function idleAtEvent() {
  if (character.stand || smart.moving || isAdvanceSmartMoving) return;

  // open_stand();
}

/**
 * Asks the priest for a partyheal
 */
function requestPartyHeal() {
  const partyHealInfo = G.skills["partyheal"];
  if (Date.now() - lastPartyHealRequest < partyHealInfo.cooldown) return;

  // mp only reads on a priest we can see; a far one gets the benefit of doubt
  const priest = get_entity(PRIEST);
  if (priest && priest.mp < partyHealInfo.mp) return;

  lastPartyHealRequest = Date.now();
  send_cm(PRIEST, "party_heal");
}

/**
 * The merchant half of the fighters' shouldAttack. Shedding aggro isn't ours —
 * the upkeep loop scares every pass already.
 * @returns {boolean} whether it is safe to keep fighting this tick
 */
function keepMerchantSafe() {
  if (character.rip) return false;

  const retreatRatio = getCoveringHealer()
    ? EVENT_COVERED_RETREAT_HP_RATIO
    : EVENT_RETREAT_HP_RATIO;

  return character.hp >= character.max_hp * retreatRatio;
}

/**
 * The event half of a tick: joins, travels and shoots the boss.
 * @param {Promise[]} promisesToAwait the tick's bucket, awaited by the loop
 * @returns {Promise<boolean>} whether the shot was spent — an unspent one is
 * the snipe's to take
 */
async function fightCurrentEvent(promisesToAwait) {
  const eventName = getEventToJoin();
  // Once committed, only a hard blocker unseats us — see mustAbandonFight
  const isBlocked = isOnDuty(DUTY.EVENT)
    ? mustAbandonFight()
    : isMerchantBusy();

  if (!eventName || isBlocked) {
    releaseEventDuty();
    return false;
  }

  if (!acquireEventDuty()) return false;

  currentEventName = eventName;
  const config = BOSS_CONFIGS[eventName];
  const target = await config.strategy();

  // A cm delivery may have taken the duty while we travelled
  if (!target || !isOnDuty(DUTY.EVENT)) return false;

  // The loop's gear plan puts the weapon in hand; a tick behind is fine
  if (character.slots.mainhand?.name !== ATTACK_WEAPON) return false;

  // hitAndRun kites off get_target(), so hand it the boss before anything else
  change_target(target);

  rangeRate = config.rangeRate ?? EVENT_RANGE_RATE;

  // Hold the orbit either way — backing off just walks us out of the fight
  if (!keepMerchantSafe()) return false;

  if (!config.shouldAttack(target)) {
    // Nothing to shoot (a guarded snowman, an untanked boss)
    idleAtEvent();
    return false;
  }

  if (!is_in_range(target, "attack")) {
    // hitAndRun walks us into orbit; only a real gap needs the pathfinder
    const reach = character.range + character.xrange;
    if (distance(character, target) > reach * EVENT_APPROACH_MULTIPLIER) {
      await advanceSmartMove(target, { useScare: false, useTautPath: true });
    }
    return false;
  }

  if (ms_to_next_skill("attack") > 0 || character.s.penalty_cd) return false;

  promisesToAwait.push(attack(target).catch((e) => console.warn(e)));

  return true;
}

/**
 * The round's Anniversary Visit, once nothing else wants the merchant. Takes
 * the plain duty, not the event one — there is nothing to shoot.
 * @returns {Promise<boolean>} whether the trip owns this tick
 */
async function visitAnniversary() {
  // Any live boss outranks it, including one we already committed to
  if (getEventToJoin() || isMerchantBusy()) return false;
  if (!hasAnniversaryVisitToMake()) return false;

  const lock = takeDuty(DUTY.ERRAND);
  if (!lock) return false;

  try {
    return await visitAnniversaryPlayer();
  } finally {
    releaseDuty(lock);
  }
}

const KNOCK_ERRAND_MAX_STEPS = 21;

/** @returns {Promise<boolean>} whether the door errand owned this tick */
async function knockTrickOrTreatDoors() {
  if (getEventToJoin() || isMerchantBusy()) return false;
  if (getNextTrickOrTreatDoor() === undefined) return false;

  const lock = takeDuty(DUTY.ERRAND);
  if (!lock) return false;

  try {
    for (let step = 0; step < KNOCK_ERRAND_MAX_STEPS; step++) {
      if (getEventToJoin() || mustAbandonFight()) break;
      if (!(await knockNextDoor())) break;
    }
    return true;
  } finally {
    releaseDuty(lock);
  }
}

const MERCHANT_STRATEGIES = [
  attendWitchGathering,
  brewWitchCipher,
  fightCurrentEvent,
  snipeNearbyWeakMob,
  visitAnniversary,
  knockTrickOrTreatDoors,
];
// Merchant main attack loop
async function merchantAttackLoop() {
  const promisesToAwait = [];

  try {
    // Respawn is handled by merchant main loop already
    // he may be using an elixir later, but not found any suitable yet :)
    if (character.rip) {
      releaseEventDuty();
      return;
    }

    for (const strategy of MERCHANT_STRATEGIES) {
      if (await strategy(promisesToAwait)) break;
    }

    if (isOnDuty(DUTY.EVENT) || !shouldGoChilling()) {
      promisesToAwait.push(equipBatch(calculateMerchantEquipments()));
    }

    await Promise.all(promisesToAwait);
  } catch (e) {
    console.warn(e);
  }
}
