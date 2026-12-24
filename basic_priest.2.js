// Load basic functions from other code snippet
if (parent.caracAL) {
  parent.caracAL.load_scripts([
    "adventure-land-scripts-backup/basic_function.7.js",
    "adventure-land-scripts-backup/other_class_msg_listener.8.js",
  ]);
} else {
  load_code(7);
  load_code(8);
}

// Kiting & Global Config
var ORIGIN_RANGE_RATE = 0.5;
var rangeRate = ORIGIN_RANGE_RATE;

// How far past attack range target selection is allowed to search
const TARGET_SEARCH_RANGE_MULTIPLIER = 1.5;

/**
 * @param {Object} entity - the entity to measure against
 * @param {number} [mult] - multiplier on attack range
 * @returns {boolean} whether the entity is within that range
 */
const inRange = (entity, mult = 1) =>
  !!entity &&
  distance(entity, character) <= (character.range + character.xrange) * mult;

// Combat Logic

/**
 * @param {Object[]} [buffees] - getPlayersToHeal(), when the caller already has it
 * @returns {Object|undefined} the first player needing a heal within heal range
 */
function getHealee(buffees = getPlayersToHeal()) {
  const healRange = character.range + character.xrange * 0.9;
  return buffees.find((buffee) => distance(buffee, character) < healRange);
}

/**
 * @param {Object} mob
 * @param {Object[]} mobsOnMe
 * @returns {boolean}
 */
function isPullBrave(mob, mobsOnMe) {
  return (!FEAR_AFFECTS_HEAL && !isDragging()) || hasCourageFor([mob], mobsOnMe);
}

/** @returns {boolean} whether our attack could come back and poison us */
function isPoisonBounceRisk(mob) {
  return (
    isReflective(mob) &&
    damageTypeOf(character) === "magical" &&
    gearAbilityWith({}, "poison").attr0 > 0
  );
}

/**
 * Narrows the selected target to a mob to taunt as tanker or one to poison,
 * and to what we can actually hit: it, else the beefiest aggroed mob in reach.
 * @param {Object} [target]
 * @returns {{focus?: Object, attackTarget?: Object}}
 */
function refineTarget(target) {
  // A priority boss in view is chased, never traded for a mob in reach
  const priorityBoss = getPriorityBossInView();
  if (priorityBoss)
    return {
      focus: priorityBoss,
      attackTarget: inRange(priorityBoss) ? priorityBoss : undefined,
    };

  if (!target) return {};

  const mobsInSearchRange = Object.values(parent.entities).filter(
    (entity) =>
      entity.type === "monster" &&
      !isHandsOffMob(entity) &&
      !entity.dead &&
      inRange(entity, TARGET_SEARCH_RANGE_MULTIPLIER),
  );
  // Taunt and poison spread both need the mob actually reachable
  const mobsInRange = mobsInSearchRange.filter(
    (mob) => inRange(mob) && !isPoisonBounceRisk(mob),
  );
  const heldWeaponInfo = character.slots.mainhand
    ? item_info(character.slots.mainhand)
    : {};
  const mobsOnMe = listOfMonsterAttacking(character);

  // A taunt that one-shots is just a wasted swing
  const baitedBoss = getBaitedBoss();
  const targetToTaunt = isAssignedAsTanker()
    ? mobsInRange
        .filter(
          (mob) =>
            !mob.target &&
            !mob.immune &&
            !mob["1hp"] &&
            !isTrainingTarget(mob) &&
            !isBaitHeld(mob, baitedBoss) &&
            !canOneShotWithWeapon(heldWeaponInfo, [mob]) &&
            isSafeToPull(mob, mobsOnMe),
        )
        .sort((lhs, rhs) => distance(rhs, character) - distance(lhs, character))
        .shift()
    : null;

  const targetToPoison =
    (character.slots.orb?.name === "test_orb" ||
      character.slots.mainhand?.name === "oozingterror") &&
    !target?.cooperative
      ? getNextPoisonTarget(mobsInRange) ?? target
      : target;

  // The tanker's pull beats a pin
  const focus =
    targetToTaunt ?? (isPinnedTarget(target) ? target : targetToPoison);

  // Focus when in reach, else the beefiest aggroed mob; growth kills first
  const fallbacks = mobsInRange
    .filter((mob) => mob !== focus && mob.target)
    .sort((lhs, rhs) => rhs.hp - lhs.hp);
  const reachable =
    inRange(focus) && !isPoisonBounceRisk(focus)
      ? [focus, ...fallbacks]
      : fallbacks;
  const [best] = reachable
    .map((mob) => ({
      mob,
      rank: growthKillRank(mob),
      overkill: overkillRank(mob),
    }))
    .sort((lhs, rhs) => lhs.rank - rhs.rank || lhs.overkill - rhs.overkill);
  if (best) noteGrowthOptions(best.rank);

  return { focus, attackTarget: best?.mob };
}

/**
 * @param {Object} [healee]
 * @returns {boolean} whether a ghost heal waits for the pinkie we own to be in hand
 */
function isAwaitingPinkie(healee) {
  return (
    isUnhealedGhost(healee) &&
    character.slots.mainhand?.name !== "pinkie" &&
    locate_item("pinkie") !== -1 &&
    canWieldTwoHanded()
  );
}

/**
 * Heal first, else a hit: mid-trip only a safe getEnRouteTarget() mob, else
 * what refineTarget makes of the selected target.
 * @returns {{skill: string, target: Object}|undefined}
 */
function getNextAction() {
  const healee = getHealee();
  if (isAwaitingPinkie(healee)) return undefined;
  if (healee) return { skill: "heal", target: healee };

  const field = getFieldToHeal();
  if (field) return { skill: "heal", target: field };

  const mob = isOnTrip()
    ? getEnRouteTarget()
    : refineTarget(fightTarget).attackTarget;
  if (mob?.mtype === "rudolph") return { skill: "heal", target: mob };
  if (mob && !isPoisonBounceRisk(mob) && shouldAttack(mob))
    return { skill: "attack", target: mob };
}

/**
 * Faces whoever comes next, and with no one in heal range steps toward a
 * prioritized party member who needs one.
 * @param {Object} [target] - the selected target
 */
function tendParty(target) {
  const buffees = getPlayersToHeal();
  const healee = getHealee(buffees);
  const focus = healee ?? refineTarget(target).focus;
  if (focus) change_target(focus);

  if (healee || smart.moving || isAdvanceSmartMoving) return;

  const prioritizedBuffeesNames = prioritizedNames();
  const approaching = buffees.find((buffee) =>
    prioritizedBuffeesNames.includes(buffee.name),
  );
  if (!approaching) return;

  const middleX = (approaching.x + character.x) / 2;
  const middleY = (approaching.y + character.y) / 2;
  if (can_move_to(middleX, middleY)) move(middleX, middleY);
  else if (can_move_to(approaching.x, approaching.y))
    move(approaching.x, approaching.y);
  set_message(`Moving to ${approaching.name}`);
}

// --- Skills, each on its own runLoop (see startSkillLoops) ---

// Below this hp a mob dies too fast for the curse to pay for its mp
const CURSE_HP_THRESHOLD = 15_000;

/** Share of max mp below which the zapper stops */
const ZAP_MIN_MP_RATIO = 0.5;
/** Zaps within which an aggroed mob counts as ours to finish */
const ZAP_KILL_HITS = 2;

/** @returns {boolean} whether ZAP_KILL_HITS zaps kill the mob */
function isZapKillable(mob) {
  const { damage, damage_type: damageType } = G.skills["zapperzap"];
  return (
    mob.hp <=
    ZAP_KILL_HITS * damage * mitigation(character, mob, { damageType })
  );
}

/** Mp kept on top of partyheal's own cost so an emergency one can always fire */
const PARTYHEAL_MP_MARGIN = 400;
const PARTYHEAL_RESERVED_HEALS = 20;

function partyHealMpFloor() {
  const mpPerHeal =
    character.mp_cost * (1 - (character.mp_reduction ?? 0) / 100);
  return (
    G.skills["partyheal"].mp +
    Math.max(PARTYHEAL_MP_MARGIN, PARTYHEAL_RESERVED_HEALS * mpPerHeal)
  );
}

/** @returns {number} mp curse must leave behind for the zapper and an emergency partyheal */
function curseMpFloor() {
  return (
    Math.max(
      character.max_mp * ZAP_MIN_MP_RATIO,
      G.skills["partyheal"].mp + PARTYHEAL_MP_MARGIN,
    ) + surgeMpReserve()
  );
}

/**
 * @param {Object} mob
 * @param {string[]} prioritized
 * @returns {number} party dps through it, splash included, plus its dps on one of ours
 */
function curseValue(mob, prioritized) {
  const dealt = partyDpsThrough(mob);

  const victim = prioritized.includes(mob.target) && get_player(mob.target);
  const isReachingVictim =
    victim && distance(mob, victim) <= mob.range + mob.speed;

  return dealt + (isReachingVictim ? calculateDamage(mob, victim, false) : 0);
}

/** @returns {Object|null} the uncursed mob worth the most to curse */
function getCurseTarget() {
  if (is_on_cooldown("curse")) return null;
  if (character.map === "crypt") {
    const strayPartner = getStrayCryptPartner();
    if (strayPartner) return strayPartner;
  }
  if (character.mp - G.skills["curse"].mp < curseMpFloor()) return null;
  const prioritized = prioritizedNames();

  return (
    Object.values(parent.entities)
      .filter(
        (mob) =>
          mob.type === "monster" &&
          !isHandsOffMob(mob) &&
          !mob.dead &&
          !mob.s.cursed &&
          !mob.immune &&
          !isReflective(mob) &&
          is_in_range(mob, "curse") &&
          mob.hp > CURSE_HP_THRESHOLD,
      )
      .map((mob) => ({ mob, value: curseValue(mob, prioritized) }))
      .filter(({ value }) => value > 0)
      .sort((lhs, rhs) => rhs.value - lhs.value)[0]?.mob ?? null
  );
}

/** Absorb on a stranger (only 5% of casts land) costs this many times its mp and needs this level (server.js absorb) */
const ABSORB_STRANGER_MP_MULT = 6;
const ABSORB_STRANGER_MIN_LEVEL = 75;

/** @returns {Object|undefined} a stranger holding a gamble mob, while the 6x-mp cast still leaves partyheal's floor and no ally is in trouble */
function getAbsorbGambleTarget() {
  if (character.level < ABSORB_STRANGER_MIN_LEVEL) return;

  const cost = G.skills["absorb"].mp * ABSORB_STRANGER_MP_MULT;
  if (character.mp - cost < partyHealMpFloor()) return;
  if (getMyCharacters().some((name) => isAllyInEmergency(name))) return;

  for (const mob of getAggroMobsToTake()) {
    const holder = get_player(mob.target);
    if (holder && is_in_range(holder, "absorb")) return holder;
  }
}

/** @returns {boolean} whether only spawns are on the ally, each damage type under its courage (server: fear past it) */
function isAllyUnderSpawnCourage(ally) {
  const onAlly = listOfMonsterAttacking(ally);
  const stats = getCharacterInfo(ally.name) ?? G.classes[ally.ctype] ?? {};
  const limits = {
    physical: stats.courage,
    magical: stats.mcourage,
    pure: stats.pcourage,
  };
  return onAlly.every(
    (mob) =>
      isMobSpawn(mob) &&
      onAlly.filter(({ damage_type }) => damage_type === mob.damage_type)
        .length < (limits[mob.damage_type] ?? 0),
  );
}

// A stranger holding a dragged boss, else a party member (not us, not the tank) in absorb range and holding aggro, else an absorb gamble.
function getAbsorbTarget() {
  const bossThief = getBossThiefToAbsorb();
  if (bossThief) return bossThief;

  if (character.mp < G.skills["absorb"].mp + 600) return null;

  const baitedBoss = getBaitedBoss();
  const baitHolder =
    baitedBoss?.target !== character.name &&
    getMyCharacters().includes(baitedBoss?.target) &&
    get_entity(baitedBoss.target);
  if (baitHolder && is_in_range(baitHolder, "absorb")) return baitHolder;

  const { warriorHeld } = getFarm();
  const isPriestInEmergency = isAllyInEmergency(character.name);
  const vulnerableMems = getMyCharacters().filter(
    (id) =>
      id !== character.name &&
      id !== TANKER &&
      !(id === WARRIOR && isPriestInEmergency),
  );
  for (const memberId of vulnerableMems) {
    const member = get_entity(memberId);
    if (
      member &&
      is_in_range(member, "absorb") &&
      !isAllyUnderSpawnCourage(member) &&
      canAbsorbInDungeon(member)
    ) {
      // The warrior's held mobs alone don't count: he taunts them back after the absorb
      const hasAggro = Object.values(parent.entities).some(
        (e) =>
          e.target === memberId &&
          !isCrabxxAdd(e) &&
          !(memberId === WARRIOR && warriorHeld.includes(e.mtype)),
      );
      if (hasAggro) return member;
    }
  }
  return getAbsorbGambleTarget() ?? null;
}

function shouldPartyHeal() {
  if (character.mp <= partyHealMpFloor()) return false;
  const allies = (parent.party_list || [])
    .map((name) => get_entity(name))
    .filter((entity) => entity && !entity.dead && !entity.rip);
  if (!allies.length) return false;
  const modInjuredThreshold = character.level * 20;
  return (
    allies.some(
      (lhs) =>
        lhs.hp < lhs.max_hp * 0.3 ||
        (lhs.hp < lhs.max_hp - modInjuredThreshold &&
          !is_in_range(lhs, "heal")),
    ) ||
    (allies.every((lhs) => lhs.hp < lhs.max_hp - modInjuredThreshold * 5) &&
      allies.length > 1)
  );
}

function isOutHealed() {
  return avgPartyDmgTaken(partyMems) > healerHps(character);
}

function shouldPriestScare() {
  if (isHoldingBait()) return true;
  if (!isOutHealed()) return false;

  if (currentStrategy === usePullStrategies) {
    return (
      character.hp < (isAssignedAsTanker() ? 0.3 : 0.5) * character.max_hp &&
      character.cc < 100
    );
  }

  return !isAssignedAsTanker() || character.hp < 0.2 * character.max_hp;
}

/**
 * @param {Object} mob - not yet on anyone
 * @param {Object[]} mobsOnMe
 * @returns {boolean} whether the zapper or a taunt may pull it
 */
function isSafeToPull(mob, mobsOnMe) {
  if (
    IGNORE_ABILITIES.some((skill) =>
      Object.keys(mob.abilities ?? {}).includes(skill),
    )
  )
    return false;

  if (!isPullBrave(mob, mobsOnMe)) return false;

  const tank = get_player(TANKER) ?? character;
  if (
    mob.max_hp < TRIVIAL_MOB_MAX_HP ||
    mob.hp < 1000 ||
    calculateDamage(mob, tank) < 150
  )
    return true;

  // A pulled farm mob ends up on the tank, us included
  if (isFarmMob(mob))
    return (
      calculateDamage(mob, tank) + avgPartyDmgTaken(partyMems) <
      healerHps(character)
    );

  return (
    calculateDamage(mob, character) + avgPartyDmgTaken(partyMems) <
    healerHps(character)
  );
}

/**
 * A stranger's mob pays only its holder, unless the damage earns co-op points
 * or the kill helps drop crabxx's shell.
 * @param {Object} mob - on a stranger
 * @returns {boolean}
 */
function isStrangerMobWorthZapping(mob) {
  if (isCrabxxAdd(mob)) return isZapKillable(mob);

  return (
    !!mob.cooperative ||
    (isMobSpawn(mob) &&
      Object.values(parent.entities).some(
        (boss) =>
          boss.cooperative && getMinionTypes(boss.mtype).includes(mob.mtype),
      ))
  );
}

function getZapTarget() {
  const hasZapper =
    character.slots.ring1?.name === "zapper" ||
    character.slots.ring2?.name === "zapper";
  const mpPct = character.mp / character.max_mp;

  // Aggro at Dorr fails the cave entry
  if (isPreparingCave && !character.cave) return null;

  if (
    mpPct < ZAP_MIN_MP_RATIO ||
    character.s.penalty_cd ||
    !hasZapper ||
    Object.keys(character.c).length
  )
    return null;

  // Mid-trip only what the attack would hit: no pull that fears or slows us
  if (isOnTrip()) return getEnRouteTarget("zapperzap") ?? null;

  const baitedBoss = getBaitedBoss();
  const targetsInRange = Object.values(parent.entities).filter(
    (entity) =>
      entity.type === "monster" &&
      !isHandsOffMob(entity) &&
      is_in_range(entity, "zapperzap") &&
      !entity.immune &&
      !entity["1hp"] &&
      !isTrainingTarget(entity) &&
      !isBaitHeld(entity, baitedBoss),
  );

  const isTanker = isAssignedAsTanker();
  const mobsOnMe = listOfMonsterAttacking(character);
  const allies = getAlliedNames();

  const targetToZap = targetsInRange
    .map((entity) => ({
      ...entity,
      dist: distance(entity, character),
      hp_p: entity.hp / entity.max_hp,
      weak: entity.max_hp < TRIVIAL_MOB_MAX_HP,
      killable: isZapKillable(entity),
    }))
    .filter((entity) =>
      entity.target
        ? allies.has(entity.target) || isStrangerMobWorthZapping(entity)
        : isSafeToPull(entity, mobsOnMe),
    )
    .sort((lhs, rhs) => {
      const farmFirst = Number(isFarmMob(rhs)) - Number(isFarmMob(lhs));
      if (farmFirst) return farmFirst;

      if (isTanker) {
        // Prioritize unaggrod mobs first
        if (!!lhs.target !== !!rhs.target) return lhs.target ? 1 : -1;
      } else {
        if (!!lhs.target !== !!rhs.target) return lhs.target ? -1 : 1;
      }

      if (lhs.target && rhs.target)
        return (
          Number(rhs.killable) - Number(lhs.killable) ||
          cooperativeFirst(lhs, rhs) ||
          (lhs.hp_p !== rhs.hp_p ? rhs.hp_p - lhs.hp_p : rhs.dist - lhs.dist)
        );

      if (isTanker) return rhs.dist - lhs.dist;

      return lhs.weak !== rhs.weak ? (lhs.weak ? -1 : 1) : rhs.dist - lhs.dist;
    })[0];

  if (!targetToZap) return null;
  // The tanker saves mp on mere damage, not on a pull or a kill
  const isOnlyDamage = isTanker && targetToZap.target && !targetToZap.killable;
  return mpPct > (isOnlyDamage ? 0.75 : ZAP_MIN_MP_RATIO) ? targetToZap : null;
}

function startSkillLoops() {
  // runLoop always calls canUse right before cast, so canUse stashes what
  // it approved and cast reuses it instead of recomputing the scans.
  let pendingCurseTarget = null;
  let pendingAbsorbTarget = null;
  let pendingZapTarget = null;
  // Heal XOR attack
  runActionLoop(() => {
    const action = getNextAction();
    return action && (() => castOnAttackCooldown(action.skill, action.target));
  });

  // Gear, trips included, on a fixed cadence decoupled from the action loop
  runLoop({
    skill: "gear",
    floorMs: 100,
    whileMoving: true,
    canUse: () => true,
    cast: () => equipClassGear(getHealee() ?? get_target()),
  });

  runLoop({
    skill: "curse",
    canUse: () => {
      pendingCurseTarget = getCurseTarget();
      return pendingCurseTarget != null;
    },
    cast: () => use_skill("curse", pendingCurseTarget),
  });

  runLoop({
    skill: "darkblessing",
    canUse: () =>
      character.mp > G.skills["darkblessing"].mp &&
      shouldAttack() &&
      !character.s?.darkblessing,
    cast: () => use_skill("darkblessing"),
  });

  runLoop({
    skill: "partyheal",
    whileMoving: true,
    canUse: () => shouldPartyHeal(),
    cast: () => use_skill("partyheal"),
  });

  runLoop({
    skill: "absorb",
    whileMoving: true,
    canUse: () => {
      pendingAbsorbTarget = getAbsorbTarget();
      return pendingAbsorbTarget != null;
    },
    cast: () => use_skill("absorb", pendingAbsorbTarget),
  });

  runLoop({
    skill: "scare",
    canUse: () => shouldPriestScare(),
    cast: () => scareAwayMobs(),
  });

  // Same danger as the warrior's hardshell
  runLoop({
    skill: "shelter",
    canUse: () =>
      avgDmgTaken(character) > 500 && character.hp < character.max_hp * 0.5,
    cast: () => useShelter(),
  });

  runLoop({
    skill: "zapperzap",
    floorMs: 50,
    whileMoving: true,
    canUse: () => {
      pendingZapTarget = getZapTarget();
      return pendingZapTarget != null;
    },
    cast: () => use_skill("zapperzap", pendingZapTarget),
  });
}

// Main Control Loop

async function mainLoop() {
  try {
    assignRoles();

    if (character.rip) {
      respawnWhenReady();
      throw new Error("Character down", { cause: "death" });
    }

    // Costume & Cape Logic
    if (!character.skin || character.skin !== "snow_angel") {
      if (character.slots.cape?.name !== "angelwings") {
        await equipBatch({ cape: "angelwings" });
      }
      if (character.slots.cape?.name === "angelwings") {
        parent.socket.emit("activate", { slot: "cape" });
        await withTimeout(push_deferred("activate"), 300);
      }
    }

    // Target Selection — mid-trip it only hands back a target when a higher
    // strategy took over. The action loop heals and attacks.
    fightTarget = await selectFightTarget();

    if (!isOnTrip()) tendParty(fightTarget);
  } catch (e) {
    if (e.cause !== "smart_move" && e.cause !== "death") console.error(e);
  }

  setTimeout(mainLoop, getLoopInterval());
}

mainLoop();
startSkillLoops();
