// basic_function part: getTarget, boss drags, and the kite/orbit movement of hitAndRun

//  run and hit
/** Share of each asked-for step actually covered, latest last */
const stepProgress = [];
var flipRotation = 1;
var flipRotationCooldown = 0;
var angle; // Your desired angle from the monster, in radians
var flipCooldown = 0;

/** Averaged over the window, progress under this share of the asked-for step counts as stuck */
const STUCK_PROGRESS_SHARE = 0.25;
const STUCK_WINDOW = 4;
/** A step older than this says nothing about the wall in front of us */
const STUCK_STEP_STALE_MS = 2000;
/** Below this reach a step is noise, not a test */
const STUCK_MIN_REACH = 3;
/** A move() to within this of where we already head is not resent */
const MOVE_RESEND_GAP = 10;

/** @type {{map: string, x: number, y: number, length: number, at: number}|undefined} the last kite step asked for */
var lastKiteStep;

function getMonstersOnDeclares() {
  for (const monster of PRIORITY_MOB_IDS) {
    if (get_nearest_monster({ type: monster })) {
      return get_nearest_monster({ type: monster });
    }
  }

  const luringMobType = get("luringMobType");

  for (const monster of getFarm().mobs) {
    if (monster === luringMobType) continue;
    if (get_nearest_monster({ type: monster })) {
      return get_nearest_monster({ type: monster });
    }
  }
}

function isMelee() {
  return character.range < 75;
}

/**
 * @param {Object} [mob]
 * @returns {boolean}
 */
function isInMerchantDrag(mob) {
  return (
    !!mob?.target &&
    mob.mtype === get("luringMobType") &&
    get_player(mob.target)?.ctype === "merchant"
  );
}

function getTarget() {
  const leader = get_entity(TANKER) ?? get_entity(partyMems[0]);
  const declared = getMonstersOnDeclares();
  const party = getAlliedNames();

  let target =
    declared && declared.cooperative ? declared : get_targeted_monster();
  if (target && (!get_entity(target.id) || isInMerchantDrag(target)))
    target = undefined;

  if (!target) {
    const isLeader = character.name === (leader?.name ?? partyMems[0]);

    if (isLeader) {
      target = declared ?? undefined;

      const mobsHittingParty = Object.values(parent.entities)
        .filter(
          (entity) =>
            entity.type === "monster" &&
            !isHandsOffMob(entity) &&
            entity.target &&
            party.has(entity.target) &&
            entity.target !== character.name &&
            !isInMerchantDrag(entity) &&
            (!isMelee() || !MELEE_IGNORE_LIST.includes(entity.mtype)),
        )
        .sort(
          (lhs, rhs) => distance(rhs, character) - distance(lhs, character),
        );
      if (
        mobsHittingParty.length &&
        (!target || target.target === character.name || !target.cooperative)
      ) {
        target = mobsHittingParty[0];
      }
    } else {
      const declaredMob = declared;
      const aggroed = Object.values(parent.entities)
        .filter(
          (entity) =>
            entity.type === "monster" &&
            !isHandsOffMob(entity) &&
            entity.target &&
            party.has(entity.target) &&
            !isInMerchantDrag(entity) &&
            distance(entity, character) < character.range + character.xrange,
        )
        .sort(
          (lhs, rhs) => distance(rhs, character) - distance(lhs, character),
        );

      if (leader) {
        let leaderTarget =
          get_target_of(leader) ?? get_nearest_monster({ target: leader.name });
        if (
          leaderTarget &&
          (party.has(leaderTarget.name) || isInMerchantDrag(leaderTarget))
        )
          leaderTarget = undefined;

        target =
          leaderTarget ??
          aggroed[0] ??
          (declaredMob && declaredMob.attack < 200 ? declaredMob : undefined);
      } else {
        target = aggroed[0] ?? declaredMob;
      }
    }

    if (target) {
      change_target(target);
      return target;
    }

    set_message("No Monsters");

    if (
      !character.moving &&
      character.map !== "crypt" &&
      leader &&
      !smart.moving &&
      !isAdvanceSmartMoving &&
      character.cc < 125
    ) {
      const dist = distance(character, leader);
      if (dist > SPACIAL) {
        const midX = character.x + (leader.x - character.x) / 2;
        const midY = character.y + (leader.y - character.y) / 2;
        if (can_move_to(midX, midY)) move(midX, midY);
      }
    }

    return;
  }

  return target;
}

async function leaveJail() {
  if (character.map === "jail" && !smart.moving && !isAdvanceSmartMoving) {
    log("Jail escape plan!");
    return smart_move(find_npc("jailer")).then(() => {
      parent.socket.emit("leave");
    });
  }
}

var lastKitingTargetId = undefined;

/**
 * Bosses the tank drags to a spot
 * @type {Object<string, {spot: Object, mtypes: string[], releaseAtSpot?: boolean, takeBackFromParty?: boolean, priestTanks?: boolean, dragWhileLive?: string}>}
 */
const BOSS_DRAG_ROUTES = {
  franky: {
    spot: { map: "level2w", x: 11, y: 8 },
    mtypes: ["franky", "nerfedmummy"],
    takeBackFromParty: true,
  },
  // Mr. Pumpkin's spot
  horseman: {
    spot: { map: "halloween", x: -243, y: 680 },
    mtypes: ["horseman", "jackowalker"],
    dragWhileLive: "mrpumpkin",
  },
  // Between the xscorpion and minimush spawns
  mrpumpkin: {
    spot: { map: "halloween", x: -243, y: 680 },
    mtypes: ["mrpumpkin", "jr"],
  },
  // The mummy spawn
  mrgreen: {
    spot: { map: "spookytown", x: 255, y: -1432 },
    mtypes: ["mrgreen", "greenjr"],
    releaseAtSpot: true,
  },
  grinch: { getSpot: getGrinchKaneSpot, mtypes: ["grinch"], priestTanks: true },
};

/** How far the drag spot may be from Kane for the kite around it to stay in his 320px luck aura */
const KANE_SPAWN_RANGE = 200;

const GRINCH_KANE_DRAG = {
  maps: ["main", "cave"],
  /** Strangers' rogues in view past which the grinch is carried off to Kane from any map */
  maxStrangerRogues: 3,
};

function countStrangerRogues() {
  return Object.values(parent.entities).filter(
    (entity) =>
      entity.type === "character" &&
      entity.ctype === "rogue" &&
      !entity.npc &&
      !isOwnedCharacter(entity.name) &&
      !parent.party_list?.includes(entity.name),
  ).length;
}

/**
 * Leaving the map ports the grinch after his target, so off main the drag walks him out to Kane.
 * @returns {Object|undefined} a point inside a main spawn, as near its center as KANE_SPAWN_RANGE
 *   from Kane allows; the one nearest Kane, else Kane himself
 */
function getGrinchKaneSpot() {
  if (
    !GRINCH_KANE_DRAG.maps.includes(character.map) &&
    countStrangerRogues() <= GRINCH_KANE_DRAG.maxStrangerRogues
  )
    return;
  const kane = getRoamingNpcSpot("$Kane");
  if (kane?.map !== "main") return;

  return G.maps.main.monsters
    .flatMap((spawn) => spawn.boundaries ?? [["main", ...spawn.boundary]])
    .filter(([map]) => map === "main")
    .map(([, x1, y1, x2, y2]) => {
      const center = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
      const t = Math.max(0, 1 - KANE_SPAWN_RANGE / (distance(center, kane) || 1));
      const x = center.x + (kane.x - center.x) * t;
      const y = center.y + (kane.y - center.y) * t;
      const isInside = x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(y1, y2) && y <= Math.max(y1, y2);
      return isInside && { map: "main", x, y };
    })
    .filter(Boolean)
    .sort((lhs, rhs) => distance(lhs, kane) - distance(rhs, kane))[0] ?? kane;
}

/** @returns {Object|undefined} where the route drags its boss right now */
function getDragSpot(route) {
  return route.getSpot ? route.getSpot() : route.spot;
}

/** How close to its spot a dragged boss counts as arrived */
const DRAG_ARRIVAL_DISTANCE = 75;

/** Ids of dragged bosses that reached their spot; arrival sticks once seen */
const arrivedDragBossIds = new Set();

/**
 * @param {[string, Object]} [dragRoute] - from getBossDragRoute
 * @returns {boolean} whether its boss reached the spot and the drag let go of it
 */
function isDragReleased(dragRoute) {
  const [bossType, route] = dragRoute ?? [];
  if (!route?.releaseAtSpot) return false;

  const boss = get_nearest_monster({ type: bossType });
  if (!boss) return false;
  if (distance(boss, route.spot) <= DRAG_ARRIVAL_DISTANCE)
    arrivedDragBossIds.add(boss.id);
  return arrivedDragBossIds.has(boss.id);
}

function isDragWanted(route) {
  return !route.dragWhileLive || !!server.status[route.dragWhileLive]?.live;
}

/** @returns {Object|undefined} a dragged boss in view held by one of our allies, not us */
function getDragBossOnAlly() {
  const allies = getAlliedNames();
  for (const [bossType, route] of Object.entries(BOSS_DRAG_ROUTES)) {
    if (!getDragSpot(route)) continue;
    const boss = get_nearest_monster({ type: bossType });
    if (boss && boss.target !== character.name && allies.has(boss.target))
      return boss;
  }
}

/** @returns {Object|undefined} a dragged boss an ally is still walking to its spot: our pulls would land on the dragger */
function getAllyDragUnderway() {
  const boss = getDragBossOnAlly();
  const spot = boss && getDragSpot(getBossDragRoute(boss)[1]);
  return spot && distance(boss, spot) > DRAG_ARRIVAL_DISTANCE ? boss : undefined;
}

function withFixedSpot(target, spot) {
  return {
    ...target,
    x: spot.x,
    y: spot.y,
    real_x: spot.x,
    real_y: spot.y,
    going_x: spot.x,
    going_y: spot.y,
  };
}

/** A kite target hitAndRun stands on instead of orbiting */
function withParkSpot(target, spot) {
  return { ...withFixedSpot(target, spot), isParkSpot: true };
}

/** Steps onto the spot, along the taut path if a wall is in the way */
function parkAt(spot) {
  const step = can_move_to(spot.x, spot.y) ? spot : getTautStep(spot) ?? spot;
  moveTowardDestination(step);
}

/**
 * @param {Object} target
 * @returns {[string, Object]|undefined} the boss type and drag route this target belongs to
 */
function getBossDragRoute(target) {
  if (target?.type !== "monster") return undefined;
  return Object.entries(BOSS_DRAG_ROUTES).find(([, route]) =>
    route.mtypes.includes(target.mtype),
  );
}

/** @returns {boolean} whether a living known tanker is in sight */
function isKnownTankerAround() {
  return KNOWN_TANKERS.some((name) => {
    const player = get_player(name);
    return !!player && !player.rip;
  });
}

/** How far the dragged boss may trail before the drag stops for it */
const DRAG_LEASH = 200;

/** How close a trailing boss must come before the drag walks on */
const DRAG_CLOSE = 80;
/** Slack past the kite orbit the wait counts as caught up */
const DRAG_ORBIT_SLACK = 20;

/** @returns {number} how close a trailing boss counts as caught up: the kite keeps it at its orbit, never at DRAG_CLOSE */
function dragResumeDistance() {
  const orbit = character.range * rangeRate + character.xrange * 0.5;
  return Math.min(DRAG_LEASH, Math.max(DRAG_CLOSE, orbit + DRAG_ORBIT_SLACK));
}

/** Set while the drag waits for its boss to catch up */
let isDragWaiting = false;

/** Set while the drag walks */
let isDragMoving = false;
/** When dragToSpot last ran */
let lastDragAt = 0;

/** @returns {boolean} whether a drag is under way, where fear's slow costs the boss */
function isDragging() {
  return isDragMoving || Date.now() - lastDragAt < 1000;
}

/**
 * Walks to the spot fighting on the way, so whatever is on us follows. Stops
 * once the boss trails past DRAG_LEASH and kites at it until it is back within
 * dragResumeDistance, which also wins back a boss that lost interest.
 * @param {Object} target - the kite target
 * @param {Object} spot - where to drag it
 * @param {Object} [boss] - the dragged boss
 * @returns {Promise<Object>} the target anchored at the spot, or at the boss while waiting
 */
async function dragToSpot(target, spot, boss) {
  if (distance(spot, character) <= 100) return withFixedSpot(target, spot);
  lastDragAt = Date.now();

  const startMap = character.map;
  // A door leaves the boss entity behind; a portal boss ports after us anyway
  const isTrailing = () =>
    !!boss && character.map === startMap && distance(character, boss) > DRAG_LEASH;
  if (isTrailing()) isDragWaiting = true;
  else if (!boss || distance(character, boss) <= dragResumeDistance())
    isDragWaiting = false;

  if (!isDragWaiting) {
    smartmoveDebug = true;
    isDragMoving = true;
    try {
      await advanceSmartMove(spot, {
        useTown: false,
        useScare: false,
        useMagiport: false,
        useBlink: false,
        useTautPath: true,
        smartmoveDebug: true,
        stopWatcher: isTrailing,
      }).catch((e) => console.warn(e));
    } finally {
      smartmoveDebug = false;
      isDragMoving = false;
      lastDragAt = Date.now();
    }
    if (isTrailing()) isDragWaiting = true;
  }

  return withFixedSpot(target, isDragWaiting ? boss : spot);
}

// Per-mtype overrides: some mobs get kited around a fixed spot instead of their own
// (moving) position — a BOSS_DRAG_ROUTES spot, or the boss or its spawn center for CRABXX.
async function resolveKiteTarget(target) {
  const kaneSpot = typeof getKaneParkSpot === "function" && getKaneParkSpot();
  if (kaneSpot) return withParkSpot(target, kaneSpot);

  const cryptAnchor = getCryptKiteAnchor(target);
  if (cryptAnchor)
    return cryptAnchor.isDrag
      ? dragToSpot(target, cryptAnchor.spot, get_entity(target.id))
      : withParkSpot(target, cryptAnchor.spot);

  const dungeonDrag = getDungeonKiteAnchor(target);
  if (dungeonDrag)
    return dragToSpot(target, dungeonDrag, get_entity(target.id));

  const dragRoute = isAssignedAsTanker() && getBossDragRoute(target);
  const dragSpot = dragRoute && getDragSpot(dragRoute[1]);
  if (dragSpot && !isDragReleased(dragRoute)) {
    const [bossType, route] = dragRoute;
    const boss = get_nearest_monster({ type: bossType });

    // Take a stolen boss back: the priest absorbs the thief, the warrior agitates
    // at the boss; either hits the boss first so the take-back is friendly
    const thief =
      ["priest", "warrior"].includes(character.ctype) &&
      getBossThief(boss, route);
    if (thief) {
      const isAbsorbReady =
        character.ctype === "priest" && isCoopFriendly(thief, boss);
      return withFixedSpot(target, isAbsorbReady ? thief : boss);
    }

    const isBaited = !!boss && getBaitedBoss()?.id === boss.id;
    const isKnownTankerHolding =
      bossType === "grinch"
        ? KNOWN_TANKERS.includes(boss?.target)
        : isKnownTankerAround();
    if (
      partyMems.includes(PRIEST) &&
      !isKnownTankerHolding &&
      !isBaited &&
      isDragWanted(route)
    )
      return dragToSpot(target, dragSpot, boss);
  }

  if (character.ctype !== "merchant" && isCrabxxMob(target)) {
    const boss = get_nearest_monster({ type: "crabxx" });
    const center = getMonsterSpawns("crabxx")[0];
    if (isAssignedAsTanker())
      return withFixedSpot(
        target,
        boss && isCrabxxOffCenter(boss) ? boss : center,
      );
    if (character.ctype === "ranger")
      return boss?.target === character.name
        ? withFixedSpot(target, boss)
        : withParkSpot(target, getRangerCrabxxSpot(boss) ?? center);
  }

  return target;
}

const HOLD_POSITION_CLASSES = ["warrior", "rogue"];

/** Hold still facing the target while nothing aggros us and no ally can stack */
function shouldHoldMeleePosition(target, radiusTotal) {
  if (!HOLD_POSITION_CLASSES.includes(character.ctype)) return false;

  const dist = distance(character, target);
  if (dist <= character.range * 0.35 || dist >= radiusTotal) return false;

  const allEntities = Object.values(parent.entities);
  const noAggro = allEntities
    .filter((entity) => entity.type === "monster")
    .every((mob) => mob.target !== character.name || mob["1hp"]);
  const noStackRisk = allEntities
    .filter((entity) => entity.type === "character")
    .every((char) => !canStackWith(char));

  return noAggro && noStackRisk;
}

// Combo hits splash onto related players (party/team/account/coop, or anyone in
// PvP) sharing the victim's 6x6px grid cell. Box instead of raw cell hash so we
// don't sit on a boundary.
const STACK_CELL = 6;
function canStackWith(other) {
  if (other.id === character.id || other.rip || other.hp <= 0) return false;
  if (Math.abs(character.real_x - other.real_x) >= STACK_CELL) return false;
  if (Math.abs(character.real_y - other.real_y) >= STACK_CELL) return false;

  // PvP zone: relation is ignored, any overlapping player can stack.
  if (typeof is_pvp === "function" && is_pvp()) return true;

  return (
    (other.owner && other.owner === character.owner) ||
    (other.team && other.team === character.team) ||
    other.cooperative ||
    prioritizedNames().includes(other.name)
  );
}

function faceTarget(target) {
  const dx = character.real_x - target.real_x;
  const dy = character.real_y - target.real_y;
  angle = Math.atan2(dy, dx);
}

// Resets/initializes the kiting angle when the target changed (or on first tick).
function updateKitingAngle(target) {
  const lastTarget = parent.entities[lastKitingTargetId];
  const targetChanged =
    !lastTarget ||
    lastKitingTargetId !== target.id ||
    distance(lastTarget, target) > 30;
  if (targetChanged) angle = undefined;

  lastKitingTargetId = target.id;

  if (!angle) faceTarget(target);
}

/**
 * Flips the orbit 90° when the last few steps covered little of what they asked for
 * (wedged against a wall). Measured against the step itself, so a slowed (feared) walk is not stuck.
 */
function trackStuckMovement() {
  const step = lastKiteStep;
  lastKiteStep = undefined;
  if (
    !step ||
    step.map !== character.map ||
    Date.now() - step.at > STUCK_STEP_STALE_MS
  )
    return;

  const reach = Math.min(
    step.length,
    (character.speed * (Date.now() - step.at)) / 1000,
  );
  if (reach < STUCK_MIN_REACH) return;

  const covered = Math.hypot(character.real_x - step.x, character.real_y - step.y);
  stepProgress.push(Math.min(1, covered / reach));
  if (stepProgress.length > STUCK_WINDOW) stepProgress.shift();
  if (stepProgress.length < STUCK_WINDOW) return;

  const share = stepProgress.reduce((sum, value) => sum + value, 0) / STUCK_WINDOW;
  if (share < STUCK_PROGRESS_SHARE && flipRotationCooldown <= 0) {
    flipRotation *= -1;
    flipRotationCooldown = 4;
    angle += (flipRotation * Math.PI) / 2; // turn 90°
    stepProgress.length = 0;
  }
}

/** @returns {{map: string, x: number, y: number, mtypes: string[]}} the spot a tanker holds: a held Witch gathering spot on its map, else the farm spot */
function getHoldSpot() {
  const plan = getWitchGatherPlan();
  if (plan?.isHeld && plan.spot.map === character.map)
    return { ...plan.spot, mtypes: [plan.mtype] };

  const { map, x, y, mobs } = getFarm();
  return { map, x, y, mtypes: mobs };
}

// Tanker holding a farmed mob orbits the spot itself while the mob is near it or the
// tanker still stands on it; pulled off the spot, it walks the mob home, with a
// lead distance that widens the faster the mob outpaces the tanker's own speed.
function getFarmMobOrbit(target) {
  const holdSpot = getHoldSpot();
  const isTankerHoldingFarmMob =
    (isAssignedAsTanker() ||
      (character.ctype === "warrior" &&
        getFarm().warriorHeld.includes(target.mtype))) &&
    target.type === "monster" &&
    target.target === character.name &&
    holdSpot.mtypes.includes(target.mtype);
  const isPriestTanker =
    isAssignedAsTanker() &&
    character.ctype === "priest" &&
    character.map === holdSpot.map;
  const isMobAtSpot =
    distance(target, holdSpot) <= character.range + character.xrange;
  const isNearDefaultSpot =
    (isTankerHoldingFarmMob &&
      (isMobAtSpot || distance(character, holdSpot) <= FARM_SPOT_SLACK)) ||
    (isPriestTanker && isMobAtSpot);
  const orbitCenter = isNearDefaultSpot ? holdSpot : target;
  const speedRate =
    isTankerHoldingFarmMob && !isNearDefaultSpot
      ? Math.max(
          1,
          (target.charge ?? target.speed ?? character.speed) / character.speed,
        )
      : 1;

  return {
    holdSpot,
    isTankerHoldingFarmMob,
    isNearDefaultSpot,
    orbitCenter,
    speedRate,
  };
}

/** Hitbox gap kept past a mob's range while walking it back, so it has to follow */
const HOLD_WALK_EXTRA_GAP = 10;

/** @returns {number} centre distance that keeps a walked-back mob following, within our own reach */
function getHoldWalkRadius(target, radiusTotal, speedRate) {
  const hitboxes =
    (get_combat_dimensions(target)[0] + get_width(character)) / 2;
  const gap = Math.min(
    target.range + HOLD_WALK_EXTRA_GAP,
    character.range + character.xrange,
  );
  return Math.max(radiusTotal * speedRate, gap + hitboxes);
}

function getOrbitDestination(target, orbit, radiusTotal, cosA, sinA) {
  if (orbit.isTankerHoldingFarmMob && !orbit.isNearDefaultSpot) {
    const holdRadius = getHoldWalkRadius(target, radiusTotal, orbit.speedRate);
    return { x: target.x + holdRadius * cosA, y: target.y + holdRadius * sinA };
  }
  return {
    x: orbit.orbitCenter.x + radiusTotal * cosA,
    y: orbit.orbitCenter.y + radiusTotal * sinA,
  };
}

// Subtle orbit shift applied every ~10 ticks while right on top of the target,
// so the kite doesn't settle into a perfectly static holding pattern.
function applyMicroRotation(target, rangeRateFn) {
  if (flipCooldown > 9) {
    const closeToTarget =
      distance(character, target) <=
      (character.range + character.xrange) * 0.1 * rangeRateFn;

    if (closeToTarget) angle += (flipRotation * Math.PI) / 16;

    flipCooldown = 0;
  }

  flipCooldown++;
  flipRotationCooldown--;
}

/** Least time between two smart moves the kite falls back to around a wall */
const KITE_WALL_SMART_MOVE_COOLDOWN_MS = 3000;
var lastKiteWallSmartMoveAt = 0;

/**
 * Smart-moves to a point the taut planner could not reach, as a kite step
 * rather than a trip.
 * @param {{x: number, y: number}} position
 * @param {Object} options - advanceSmartMove options on top of the kite's own
 */
async function smartMoveAroundWall(position, options = {}) {
  if (Date.now() - lastKiteWallSmartMoveAt < KITE_WALL_SMART_MOVE_COOLDOWN_MS)
    return;
  lastKiteWallSmartMoveAt = Date.now();

  smartmoveDebug = true;
  try {
    await advanceSmartMove(
      { x: position.x, y: position.y, map: character.map },
      {
        useTown: false,
        // A run refuses magiport both ways
        useMagiport: !character.cave,
        useTautPath: true,
        smartmoveDebug: true,
        ...options,
      },
    );
  } finally {
    smartmoveDebug = false;
  }
}

/**
 * Whether an idle monster other than the target would aggro us at the spot, by
 * the server's rule: we share or touch its 32px aggro cell and stand within 45°
 * of where it faces. A monster whose facing we don't know counts as facing us.
 * @param {{x: number, y: number}} spot
 * @param {Object} [target] - the monster we mean to fight
 * @returns {boolean}
 */
function isAggroSpot(spot, target) {
  const cell = (value) => Math.floor(value / 32);

  return Object.values(parent.entities).some((mob) => {
    if (mob.type !== "monster" || mob.dead || mob.target) return false;
    if (mob.id === target?.id || !(G.monsters[mob.mtype]?.aggro > 0))
      return false;
    if (
      Math.abs(cell(mob.x) - cell(spot.x)) > 1 ||
      Math.abs(cell(mob.y) - cell(spot.y)) > 1
    )
      return false;
    if (mob.angle === undefined) return true;

    const toSpot =
      (Math.atan2(spot.y - mob.y, spot.x - mob.x) * 180) / Math.PI;
    return Math.abs(mob.angle - toSpot) <= 45;
  });
}

// Returns the actual point to move to: the desired orbit spot if reachable and
// clear of idle monsters' aggro, an alternative point swept around the same
// radius if not, else the next corner of the taut path toward the spot (flagged
// isDetour). Null after falling back to a smart move, or when nothing is reachable.
async function resolveDestination(desired, orbit, radiusTotal, target) {
  const isClear = (spot) =>
    can_move_to(spot.x, spot.y) && !isAggroSpot(spot, target);
  if (isClear(desired)) return desired;

  if (!orbit.isTankerHoldingFarmMob) {
    if (flipRotationCooldown < 0) {
      flipRotation *= -1;
      flipRotationCooldown = 6;
    }
    for (let i = 1; i <= 48; i++) {
      const adjustedAngle = angle + (flipRotation * Math.PI) / (48 / i);
      const alt = {
        x: orbit.orbitCenter.x + radiusTotal * Math.cos(adjustedAngle),
        y: orbit.orbitCenter.y + radiusTotal * Math.sin(adjustedAngle),
      };
      if (isClear(alt)) {
        angle = adjustedAngle;
        return alt;
      }
    }
  }

  // Nowhere clear of aggro: the plain orbit spot still beats standing still
  if (can_move_to(desired.x, desired.y)) return desired;

  const detour = getTautStep(desired) ?? getTautStep(target);
  if (detour) return { x: detour.x, y: detour.y, isDetour: true };

  if (orbit.isTankerHoldingFarmMob) {
    await smartMoveAroundWall(desired, { useScare: false });
    return null;
  }

  // The cave strategy owns movement while gathering at Dorr
  const isOutOfReach =
    target.type === "monster" &&
    distance(target, character) > character.range + character.xrange * 0.9;
  if (isOutOfReach && !isPreparingCave) {
    await smartMoveAroundWall(target, {
      useScare: ![TANKER, PRIEST].includes(character.name),
    });
  }
  return null;
}

// Steps toward the destination (clamped to one loop's worth of travel) and returns
// the point actually moved to, or null if already close enough to skip the move().
function moveTowardDestination(destination) {
  const maxStep = (character.speed * 500) / 1000;
  const dx = destination.x - character.real_x;
  const dy = destination.y - character.real_y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < 3) return null;

  let { x, y } = destination;
  if (dist > maxStep) {
    const scale = maxStep / dist;
    x = character.real_x + dx * scale;
    y = character.real_y + dy * scale;
  }

  // Already walking there: a repeat move() only burns call cost
  if (
    character.moving &&
    Math.hypot(character.going_x - x, character.going_y - y) <
      MOVE_RESEND_GAP
  )
    return { x, y };

  move(x, y);
  lastKiteStep = {
    map: character.map,
    x: character.real_x,
    y: character.real_y,
    length: Math.hypot(x - character.real_x, y - character.real_y),
    at: Date.now(),
  };
  return { x, y };
}

// Advances the orbit angle for next tick — walks straight home while far with a
// farmed mob in tow, otherwise keeps sweeping around the orbit center as usual.
function advanceOrbitAngle(target, orbit, radiusTotal, loopInterval) {
  if (orbit.isTankerHoldingFarmMob && !orbit.isNearDefaultSpot) {
    angle = Math.atan2(
      orbit.holdSpot.y - target.y,
      orbit.holdSpot.x - target.x,
    );
    return;
  }

  const rotationStep =
    flipRotation *
    Math.asin((character.speed * loopInterval) / 1000 / 2 / radiusTotal) *
    2;
  angle += rotationStep;
}

async function hitAndRun(target = get_target(), rangeRateFn = rangeRate) {
  const loopInterval = Math.max(200, getLoopInterval());
  const radiusTotal = character.range * rangeRateFn + character.xrange * 0.5;
  let nextDelay = loopInterval;

  if (character.cc >= 125) return setTimeout(hitAndRun, loopInterval);

  // Merchant gonna do the moveAround while taking part in events
  const isMerchantIdle =
    isMerchant() &&
    !(typeof shouldMerchantKite === "function" && shouldMerchantKite());

  if (isMerchantIdle || !target || smart.moving || isAdvanceSmartMoving) {
    angle = undefined;
    lastKitingTargetId = undefined;
    return setTimeout(hitAndRun, loopInterval);
  }

  try {
    target = await resolveKiteTarget(target);

    if (target.isParkSpot) {
      angle = undefined;
      parkAt(target);
      return;
    }

    if (shouldHoldMeleePosition(target, radiusTotal)) {
      faceTarget(target);
      return;
    }

    updateKitingAngle(target);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    trackStuckMovement(); // may perturb `angle`, but cosA/sinA above stay from before the flip

    const orbit = getFarmMobOrbit(target);
    const desired = getOrbitDestination(target, orbit, radiusTotal, cosA, sinA);
    applyMicroRotation(target, rangeRateFn);

    const destination = await resolveDestination(
      desired,
      orbit,
      radiusTotal,
      target,
    );
    if (!destination) return;

    const moved = moveTowardDestination(destination);
    if (!moved) return;

    if (!destination.isDetour)
      advanceOrbitAngle(target, orbit, radiusTotal, loopInterval);
    nextDelay = Math.max(
      (distance(character, moved) / character.speed) * 1000,
      200,
    );
  } catch (e) {
    console.error(e);
    angle = undefined;
    lastKitingTargetId = undefined;
  } finally {
    setTimeout(hitAndRun, nextDelay);
  }
}
