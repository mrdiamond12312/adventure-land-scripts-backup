// Load basic functions (unchanged)
if (parent.caracAL) {
  parent.caracAL.load_scripts([
    "adventure-land-scripts-backup/basic_function.7.js",
    "adventure-land-scripts-backup/other_class_msg_listener.8.js",
  ]);
} else {
  load_code(7);
  load_code(8);
}

// Kiting settings (unchanged)
const ORIGIN_RANGE_RATE = 0.9;
rangeRate = ORIGIN_RANGE_RATE;

const IMPACT_SWAP_WEAPON_ALLOW_LIST = [
  "fireblade",
  "rapier",
  "vhammer",
  "ololipop",
];

/**
 * @param {Object} entity
 * @param {number} [mult] - multiplier on attack range
 * @returns {boolean} whether the entity is within that range
 */
const inRange = (entity, mult = 1) =>
  distance(entity, character) < (character.range + character.xrange) * mult;

const WARRIOR_HOLD_RANGE = 150;

/** @returns {Object[]} held mobs on us or at the farm spot, nearest first */
function getWarriorHeldMobs() {
  const farmSpot = getFarm();
  if (!farmSpot.warriorHeld.length) return [];

  const allies = getAlliedNames();
  return Object.values(parent.entities)
    .filter(
      (entity) =>
        entity.type === "monster" &&
        !entity.dead &&
        farmSpot.warriorHeld.includes(entity.mtype) &&
        (entity.target === character.name ||
          ((!entity.target || allies.has(entity.target)) &&
            distance(entity, farmSpot) < WARRIOR_HOLD_RANGE)),
    )
    .sort((lhs, rhs) => distance(character, lhs) - distance(character, rhs));
}

const OFF_TANK_MAX_MOB_DPS = 3000;

/** @returns {Object|undefined} a physical mob to take off an ally in trouble */
function getOffTankTauntTarget() {
  if (!getFarm().tanker || isAssignedAsTanker() || !isOnPartyFarmSpot())
    return undefined;

  const allies = partyMems.filter(
    (name) => name !== character.name && isAllyInEmergency(name),
  );
  if (!allies.length) return undefined;

  const mobsOnMe = listOfMonsterAttacking(character);
  return Object.values(parent.entities)
    .filter(
      (entity) =>
        entity.type === "monster" &&
        !isHandsOffMob(entity) &&
        !entity.cooperative &&
        entity.damage_type === "physical" &&
        allies.includes(entity.target) &&
        !isTrainingTarget(entity) &&
        !MELEE_IGNORE_LIST.includes(entity.mtype) &&
        is_in_range(entity, "taunt") &&
        calculateDamage(entity, character) < OFF_TANK_MAX_MOB_DPS &&
        hasCourageFor([entity], mobsOnMe),
    )
    .sort((lhs, rhs) => rhs.attack - lhs.attack)[0];
}

/**
 * The selected target as the warrior fights it: in pull mode the best mob for
 * the AOE, and what to swing at: it when in reach, else another aggroed mob.
 * @param {Object} [target]
 * @returns {{focus?: Object, attackTarget?: Object}}
 */
function planFight(target) {
  // A priority boss in view is chased, never traded for a mob in reach
  const priorityBoss = getPriorityBossInView();
  if (priorityBoss)
    return {
      focus: priorityBoss,
      attackTarget: inRange(priorityBoss) ? priorityBoss : undefined,
    };

  const blastRadius = getSplashRadius();

  const candidates = Object.values(parent.entities).filter(
    (entity) =>
      entity.type === "monster" &&
      !isHandsOffMob(entity) &&
      !entity.s?.fullguardx &&
      !MELEE_IGNORE_LIST.includes(entity.mtype) &&
      entity.target &&
      !isInMerchantDrag(entity) &&
      !haveFormidableMonsterAroundTarget(entity) &&
      inRange(entity, 5),
  );
  const aggroedMobs = sortPullTargets(candidates, blastRadius);
  const [heldMob] = getWarriorHeldMobs();

  if (heldMob) {
    target = heldMob;
  } else if (
    typeof usePullStrategies === "function" &&
    currentStrategy === usePullStrategies &&
    !isPinnedTarget(target) &&
    aggroedMobs.length
  ) {
    if (!target?.cooperative) target = aggroedMobs[0];
  }

  if (!target) return {};

  const inReach = aggroedMobs.filter((mob) => mob !== target && inRange(mob));

  // Another mob in reach to hit while the focus is out of it
  let attackTarget = inRange(target) ? target : inReach[0];

  // Off a held mob while swinging at it wastes a grow kill
  if (heldMob && attackTarget === heldMob && growthKillRank(heldMob) > 0)
    attackTarget = inReach.find((mob) => mob.growth_rank < 1) ?? heldMob;

  return { focus: target, attackTarget };
}

/**
 * Faces the selected target, kiting wider from faster mobs.
 * @param {Object} [target]
 */
function aimAt(target) {
  const { focus } = planFight(target);
  if (!focus) return;

  const needsKiteAdjustment =
    focus.range <= character.range && focus.speed > character.speed;
  rangeRate = needsKiteAdjustment
    ? focus.speed / character.speed
    : ORIGIN_RANGE_RATE;

  change_target(focus);
}

/** @returns {(() => Promise)|undefined} the swing to take now, if any */
function getWarriorCast() {
  if (isOnTrip()) return getEnRouteCast();

  const { attackTarget } = planFight(fightTarget);
  if (!attackTarget || attackTarget.dead || !shouldAttack(attackTarget)) return;

  const boundCleave = planBoundCleave();

  // The attack goes out first; a bound cleave's swaps land behind it
  return () =>
    Promise.allSettled(
      [
        castOnAttackCooldown("attack", attackTarget),
        boundCleave && castBoundCleave(attackTarget, boundCleave),
        // Cleave rolls the procs on every mob it hits, so the swap never holds it up
        !boundCleave &&
          !isCleaveDue() &&
          maybeImpactSwap(attackTarget, {
            weaponsFrom: IMPACT_SWAP_WEAPON_ALLOW_LIST,
            // vhammer + ololipop: paleclaw only
            swapWeapons:
              character.slots.mainhand?.name === "vhammer" &&
              character.slots.offhand?.name === "ololipop"
                ? []
                : ["candycanesword"],
            prefer: ["frenzy"],
            getWantedGear: calculateWarriorItems,
          }),
      ].filter(Boolean),
    );
}

async function cleaveLoop() {
  try {
    await withTimeout(
      warriorCleave(currentStrategy === usePullStrategies ? "pull" : "normal"),
    );
  } catch (e) {
    console.log("Error while cleaving: ", e);
  } finally {
    // Cleave loop runs on its own dedicated timer
    setTimeout(cleaveLoop, Math.max(ms_to_next_skill("cleave"), 100));
  }
}

// --- Skills, each on its own runLoop (see startSkillLoops) ---

/**
 * Defensive taunt target only: a portal mob to hold, a mob to peel off an
 * ally, or a weak current target attacking a party member
 * @returns {Object|null} the mob to taunt, or null
 */
function getTauntTarget() {
  if (character.mp <= G.skills["taunt"].mp) return null;

  const portalMob = getPortalMobToHold();
  if (portalMob) return portalMob;

  const baitedBoss = getBaitedBoss();
  if (
    baitedBoss?.target !== character.name &&
    partyMems.includes(baitedBoss?.target) &&
    is_in_range(baitedBoss, "taunt")
  )
    return baitedBoss;

  // Only coop for warrior, priest take any (5% gamble)
  const aggroToTake = getAggroMobsToTake().find((mob) => {
    const holder = get_player(mob.target);
    return (
      mob.cooperative &&
      holder &&
      isCoopFriendly(holder, mob) &&
      is_in_range(mob, "taunt")
    );
  });
  if (aggroToTake) return aggroToTake;

  const heldMobToTake = getWarriorHeldMobs().find(
    (mob) => mob.target !== character.name && is_in_range(mob, "taunt"),
  );
  if (heldMobToTake) return heldMobToTake;

  const offTankMob = getOffTankTauntTarget();
  if (offTankMob) return offTankMob;

  if (!isAssignedAsTanker()) return null;

  // Taunt skips cooperative mobs below, so a drag boss on an ally is taken here
  const dragBossOnAlly = getDragBossOnAlly();
  if (dragBossOnAlly && is_in_range(dragBossOnAlly, "taunt"))
    return dragBossOnAlly;

  const partyHealer = get_player(HEALER) || get_player(RANGER);
  if (!partyHealer || partyHealer.rip) return null;

  const myCharacters = getMyCharacters();
  const mobsTargetingAlly = Object.values(parent.entities)
    .filter(
      (entity) =>
        entity.type === "monster" &&
        !isHandsOffMob(entity) &&
        myCharacters.some(
          (ally) => ally !== character.name && entity.target === ally,
        ) &&
        calculateDamage(entity, character) < 3000 &&
        !entity.cooperative &&
        !isTrainingTarget(entity) &&
        is_in_range(entity, "taunt"),
    )
    .sort((lhs, rhs) => rhs.attack - lhs.attack)[0];
  if (mobsTargetingAlly) return mobsTargetingAlly;

  const target = get_targeted_monster();
  const shouldTauntTarget =
    target &&
    !isBaitHeld(target) &&
    !isTrainingTarget(target) &&
    (!target.target ||
      (target.target !== character.name &&
        partyMems.includes(target.target) &&
        target.attack < 1500 &&
        !target.cooperative &&
        is_in_range(target, "taunt")));
  return shouldTauntTarget ? target : null;
}

/** @returns {boolean} whether the emergency scare should fire this tick */
function shouldWarriorScare() {
  const partyHealer = get_player(HEALER) || get_player(RANGER);
  const isDangerouslyLow =
    !partyHealer || partyHealer.rip || character.hp < character.max_hp * 0.3;
  const isOverwhelmed =
    Object.values(parent.entities).filter(
      (mob) => mob.target === character.name,
    ).length > 2;
  const isReadyToScare = character.mp > 100 && character.cc < 100;
  return (
    character.fear ||
    isHoldingBait() ||
    (isDangerouslyLow && isOverwhelmed && isReadyToScare)
  );
}

function startSkillLoops() {
  // runLoop always calls canUse right before cast, so canUse stashes what
  // it approved and cast reuses it instead of recomputing the scans.
  let pendingTauntTarget = null;

  runActionLoop(getWarriorCast);

  // Gear, trips included, on a fixed cadence decoupled from the attack loop
  runLoop({
    skill: "gear",
    floorMs: 50,
    whileMoving: true,
    canUse: () => true,
    cast: () => equipClassGear(get_target()),
  });

  // Pull skills (agitate, pull-taunt), never on a trip
  runLoop({
    skill: "pullSkills",
    floorMs: 50,
    canUse: () => currentStrategy === usePullStrategies,
    cast: () => usePullSkills(),
  });

  runLoop({
    skill: "warcry",
    canUse: () =>
      character.mp > G.skills["warcry"].mp &&
      !character.s["warcry"] &&
      !!get_targeted_monster(),
    cast: () => use_skill("warcry"),
  });

  runLoop({
    skill: "hardshell",
    canUse: () =>
      character.mp > G.skills["hardshell"].mp &&
      avgDmgTaken(character) > 500 &&
      character.hp < character.max_hp * 0.5,
    cast: () => use_skill("hardshell"),
  });

  runLoop({
    skill: "stomp",
    canUse: () => {
      const hasBasher = locate_item("basher") !== -1;
      if (getPortingMobToStun()) return hasBasher;
      const frostballBoss = getFrostballBoss();
      if (frostballBoss)
        return (
          hasBasher &&
          distance(frostballBoss, character) < G.skills["stomp"].range &&
          isFrostballDue(frostballBoss, G.skills["stomp"].duration)
        );

      const partyHasInjured = (
        parent.party_list.length ? parent.party_list : [character]
      )
        .map((id) => get_player(id))
        .filter((entity) => entity)
        .some((player) => player.hp < player.max_hp * 0.4);
      return hasBasher && partyHasInjured;
    },
    cast: () => warriorStomp(),
  });

  runLoop({
    skill: "taunt",
    canUse: () => {
      pendingTauntTarget = getTauntTarget();
      return pendingTauntTarget != null;
    },
    cast: () => use_skill("taunt", pendingTauntTarget),
  });

  runLoop({
    skill: "agitate",
    canUse: () => shouldAgitateBossBack(),
    cast: () => use_skill("agitate"),
  });

  runLoop({
    skill: "scare",
    canUse: () => shouldWarriorScare(),
    cast: () => scareAwayMobs(),
  });

  runLoop({
    skill: "charge",
    whileMoving: true,
    canUse: () =>
      character.moving &&
      character.mp > G.skills["charge"].mp &&
      !is_on_cooldown("charge"),
    cast: () => use_skill("charge"),
  });
}

// Main control loop
async function mainLoop() {
  try {
    // --- Initialization and Status Checks ---
    desiredElixir =
      isAssignedAsTanker() && avgDmgTaken(character) > 300
        ? "elixirluck"
        : "pumpkinspice";
    assignRoles();

    // Handle immediate death state
    if (character.rip) {
      respawnWhenReady();
      throw new Error("Character's down", {
        cause: "death",
      });
    }

    // --- Target Selection --- events, then the crypt, then the farming spot
    // Mid-trip it only hands back a target when a higher strategy took over.
    // The action loop swings.
    fightTarget = await selectFightTarget();

    if (fightTarget && !isOnTrip()) aimAt(fightTarget);
  } catch (e) {
    // Only log unhandled errors
    if (e.cause !== "smart_move" && e.cause !== "death") {
      console.error(e);
    }
  } finally {
    // Schedule the next loop execution
    setTimeout(mainLoop, getLoopInterval());
  }
}

cleaveLoop();
mainLoop();
startSkillLoops();
