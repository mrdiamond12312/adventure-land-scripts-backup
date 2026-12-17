// Warrior: gear, cleave planning, and stomp

// Cleave rolls 0.1 to 0.9 of the weapon's damage per hit — this is the floor
const CLEAVE_ONE_HIT_MULTIPLIER = 0.1;

const STUN_FOCUS_LIST = ["crabxx"];
const STUN_WEAPON = "xmace";

const WARRIOR_GEAR = {
  swapMinGain: 0.02,
  reuseMs: 500,
  weaponSlots: ["mainhand", "offhand"],
  weaponSlot: /^(mainhand|offhand)$/,
  // the impact swap carries it
  skippedWeapons: ["candycanesword"],
};
const warriorGearState = {
  picks: {},
  cached: { key: undefined, at: 0, gear: {} },
};

const warriorHandModifier = (info, slot) =>
  slot === "mainhand"
    ? classWeaponModifier(info).modifier
    : G.classes[character.ctype].offhand?.[info?.wtype] ?? {};

/**
 * Damage per second on `target` with `picks` worn: landed hits with crits capped at its hp,
 * explosion splash on the mobs around it, and burn procs. On a rescue mob, the heal per second.
 * shortcut: mp is not modeled, the attack costs the warrior little; add it if he runs dry.
 * @returns {{dps: number, hitDps: number, explosion: number}} hitDps: the hit damage lifesteal draws on
 */
function warriorFightModel(projected, picks, target, worn, context) {
  const frequencyDelta = WARRIOR_GEAR.weaponSlots.reduce(
    (sum, slot) =>
      sum +
      (warriorHandModifier(handWith(picks, worn, slot), slot).frequency ?? 0) -
      (warriorHandModifier(worn[slot], slot).frequency ?? 0),
    0,
  );
  const plainFrequency =
    projected.frequency +
    (frequencyDelta / 100) * conditionFrequencyScale(character);
  const land = landChance("attack", projected, target);
  const hits =
    (plainFrequency +
      wornFrenzyFrequency(picks, plainFrequency * land, worn)) *
    land;

  if (isRescueMob(target))
    return {
      dps: hits * projected.attack * healMitigation(projected, target),
      hitDps: 0,
      explosion: 0,
    };

  const crit = Math.min(projected.crit ?? 0, 100) / 100;
  if (target["1hp"]) return { dps: hits * (1 + crit), hitDps: 0, explosion: 0 };

  const hp = target.max_hp ?? target.hp ?? Infinity;
  const hit = projected.attack * mitigation(projected, target);
  const main =
    (1 - crit) * Math.min(hit, hp) +
    crit * Math.min(hit * critMultiplier(projected), hp);

  // physical hits splash on explosion only; blast is for magical ones
  const explosion = Object.keys(worn).reduce(
    (sum, slot) =>
      sum + ((slot in picks ? picks[slot] : worn[slot])?.explosion ?? 0),
    0,
  );
  // each splashed mob takes the main hit through its own armor, capped at its own hp
  const splashHit = (hit * averageCritFactor(projected) * explosion) / 100;
  const splash = explosion
    ? context
        .splashMobsOf(target, explosion / BLAST_DIVISOR)
        .reduce(
          (sum, mob) =>
            sum +
            Math.min(
              splashHit * damage_multiplier(mob.armor ?? 0),
              mob.hp ?? Infinity,
            ),
          0,
        )
    : 0;

  const burn = gearAbilityWith(picks, "burn", worn);
  const burnChance =
    (burn.attr0 * (G.maps[character.map]?.burn_multiplier ?? 1)) / 100;
  const burnDps =
    burnChance && hit * MIN_DAMAGE_ROLL < hp
      ? burnProcDps(
          hit,
          projected,
          target,
          hits * burnChance,
          context.burnRivals,
        )
      : 0;

  const hitDps = hits * (main + splash);
  return { dps: hitDps + burnDps, hitDps, explosion };
}

/**
 * @param {string} [heldWeapon] - weapon one of the hands must hold, when owned
 * @returns {{gear: Object, picks: Object}|undefined} best weapon pair, a two-hander with an empty offhand
 */
function pickWarriorWeapons(score, fixed, incumbents, heldWeapon) {
  const copies = getGearCopies(WARRIOR_GEAR.weaponSlots);
  const names = Object.keys(copies).filter(
    (name) => !WARRIOR_GEAR.skippedWeapons.includes(name),
  );
  const mustHold = heldWeapon in copies ? heldWeapon : undefined;
  const mainNames = names.filter((name) => fitsMainhand(copies[name][0]));
  const offNames = fixed.offhand
    ? [fixed.offhand]
    : [
        undefined,
        ...names.filter((name) => fitsWeaponHand(copies[name][0], "offhand")),
      ];

  const pairs = [];
  for (const mainName of mainNames) {
    const mainhand = copies[mainName]?.[0];
    if (!mainhand) continue;
    const doublehand = classWeaponModifier(mainhand).doublehand;
    if (doublehand && fixed.offhand) continue;
    for (const offName of doublehand ? [undefined] : offNames) {
      if (mustHold && mainName !== mustHold && offName !== mustHold) continue;
      const offhand =
        offName === undefined
          ? {}
          : copies[offName][offName === mainName ? 1 : 0];
      if (!offhand) continue;
      const picks = { mainhand, offhand };
      pairs.push({
        gear: { mainhand: mainName, offhand: offName },
        picks,
        score: score({ ...character, ...projectStatsWith(picks) }, picks),
      });
    }
  }
  // no one-hand mainhand fits the luck offhand: score the pair freely
  if (!pairs.length && fixed.offhand)
    return pickWarriorWeapons(
      score,
      { ...fixed, offhand: undefined },
      incumbents,
      heldWeapon,
    );
  if (!pairs.length) return undefined;

  pairs.sort((lhs, rhs) => lhs.score - rhs.score);
  const incumbent = pairs.find(
    ({ gear }) =>
      gear.mainhand === incumbents.mainhand &&
      gear.offhand === incumbents.offhand,
  );
  return incumbent &&
    pairs[0].score >= incumbent.score * (1 - WARRIOR_GEAR.swapMinGain)
    ? incumbent
    : pairs[0];
}

/** Publishes the hp per second worn lifesteal refills on `target`, for the healer's budget (lifestealCredit) */
function publishLifestealHps(target, worn, context) {
  const rate = (character.lifesteal ?? 0) / 100;
  const hitDps =
    rate && is_in_range(target, "attack")
      ? warriorFightModel(character, {}, target, worn, context).hitDps
      : 0;
  publishCharacterInfo({
    lifestealHps: rate * hitDps * LIFESTEAL_CREDIT.share,
    lifestealAt: Date.now(),
  });
}

/**
 * The weapon pair, then the rest of the gear scored around it. While mobs hit him, hp
 * saved counts like damage dealt: what the defenses block over the worn gear, and the
 * lifesteal that refills what he loses.
 * @param {Object<string, string>} fixed - slot → item kept out of the scoring
 * @param {string} [heldWeapon] - weapon one of the hands must hold
 * @returns {Object<string, string>} slot → item
 */
function pickWarriorGear(target, fixed, heldWeapon) {
  const worn = getWornGearInfos();
  const clusters = new Map();
  const wakes = new Map();
  const context = {
    incoming: avgDmgTaken(character),
    burnRivals: burnRivalRates(target),
    splashMobsOf: (mob, radius) => {
      const key = Math.round(radius);
      if (!clusters.has(key))
        clusters.set(
          key,
          mobsListAroundTarget(mob, radius).filter((other) => other.id !== mob.id),
        );
      return clusters.get(key);
    },
    /** whether a splash this wide around the target would pull an idle risky mob */
    wakesRiskyMob: (radius) => {
      const key = Math.round(radius);
      if (!wakes.has(key))
        wakes.set(key, hasUntargetedMonsterAround(target, radius, isRiskyToPull));
      return wakes.get(key);
    },
  };
  publishLifestealHps(target, worn, context);
  const score = (projected, picks) => {
    const model = warriorFightModel(projected, picks, target, worn, context);
    if (model.explosion && context.wakesRiskyMob(model.explosion / BLAST_DIVISOR))
      return Infinity;
    let value = model.dps;
    // a 1hp target's dps counts hits, not hp: hp saved would outweigh them
    if (context.incoming > 0 && !target["1hp"]) {
      const incoming = avgDmgTaken(projected);
      const lifesteal = (model.hitDps * (projected.lifesteal ?? 0)) / 100;
      value += context.incoming - incoming + Math.min(lifesteal, incoming);
    }
    return value > 0 ? 1 / value : Infinity;
  };

  const fixedInfos = {};
  const fixedCopies = getGearCopies(getGearSlots());
  for (const [slot, name] of Object.entries(fixed))
    fixedInfos[slot] = fixedCopies[name]?.shift();

  // Worn luck/xp gear is no incumbent: it was put on for another mode
  const incumbents = {
    ...Object.fromEntries(
      getGearSlots().map((slot) => [
        slot,
        worn[slot]?.luck > 0 || worn[slot]?.xp > 0
          ? undefined
          : character.slots[slot]?.name,
      ]),
    ),
    ...warriorGearState.picks,
  };
  const weapons = pickWarriorWeapons(score, fixed, incumbents, heldWeapon);
  if (weapons && weapons.gear.offhand !== fixed.offhand) delete fixed.offhand;
  const rest = pickGearByScore(
    getGearSlots(WARRIOR_GEAR.weaponSlot).filter((slot) => !(slot in fixed)),
    score,
    WARRIOR_GEAR.swapMinGain,
    incumbents,
    { ...fixedInfos, ...weapons?.picks },
  );

  const gear = { ...rest, ...weapons?.gear };
  warriorGearState.picks = { ...warriorGearState.picks, ...gear };
  return { ...gear, ...fixed };
}

/** Scored gear; luck/xp gear on top but the mainhand; xmace in either hand on stun bosses, paleclaw while a cleave lands */
function calculateWarriorItems() {
  const target = get_target();
  // on a co-op boss only its payout zone calls for luck: mobs around it would cost dps all fight
  const lucky = target?.cooperative
    ? isNearPayout(target)
    : shouldWearLuckGear();
  const wise = !lucky && shouldWearExpGear();
  const stun = STUN_FOCUS_LIST.includes(target?.mtype);
  const paleclaw = Date.now() < paleclawHoldUntil;

  const now = Date.now();
  const key = [target?.id, lucky, wise, stun, paleclaw].join();
  const { cached } = warriorGearState;
  if (cached.key === key && now - cached.at <= WARRIOR_GEAR.reuseMs)
    return { ...cached.gear };

  const gear = withItemInfoMemo(() => {
    const fixed = {
      ...(lucky ? pickStatGear("luck") : wise ? pickStatGear("xp") : {}),
      ...(paleclaw && { amulet: "paleclaw" }),
    };
    delete fixed.mainhand;

    return target?.type === "monster"
      ? pickWarriorGear(target, fixed, stun ? STUN_WEAPON : undefined)
      : { ...warriorGearState.picks, ...fixed };
  });
  warriorGearState.cached = { key, at: now, gear };
  return { ...gear };
}

/**
 * Hardest-hitting owned weapon cleave can actually be swung with, the mainhand
 * included — `num` is -1 when it is the one already equipped.
 * @returns {{num: number, info: Object}|undefined} the weapon, or undefined
 */
function getCleaveWeapon() {
  return findOwnedItems((entry) =>
    G.skills.cleave.wtype.includes(entry.info?.wtype),
  )[0];
}

/**
 * @param {number} slots - equipment slots the swap changes
 * @returns {boolean} whether the swap clears before the next attack
 */
function canAffordSwap(slots) {
  const targetedMonster = get_targeted_monster();

  // Moving or out of range means no auto-attack is pending to protect
  const isAutoAttacking =
    !smart.moving &&
    !isAdvanceSmartMoving &&
    !!targetedMonster &&
    distance(character, targetedMonster) <= character.range + character.xrange;

  return (
    !isAutoAttacking ||
    character.ping > 1000 / character.frequency ||
    ms_to_next_skill("attack") > slots * EQUIP_PENALTY_MS + character.ping / 2
  );
}

/** @returns {number} mp the warrior needs for an AOE pull, cleave or agitate alike */
function warriorAoeMpFloor() {
  return G.skills["cleave"].mp + 400 + surgeMpReserve();
}

/** @returns {string[]} slots cleave's restore re-equips: the mainhand the weapon displaced, the offhand it freed */
function getCleaveRestoreSlots(cleaveWeapon) {
  return [
    cleaveWeapon.num >= 0 && "mainhand",
    getServerSlot("offhand") && "offhand",
  ].filter(Boolean);
}

/** @returns {number} equips a cleave sends: the weapon in, then every slot it restores */
function countCleaveEquips(cleaveWeapon) {
  return (
    (cleaveWeapon.num >= 0 ? 1 : 0) + getCleaveRestoreSlots(cleaveWeapon).length
  );
}

/**
 * Every check cleave makes before it swings, its cooldown and in-flight locks aside;
 * the swap and the full restore must clear before the next attack.
 * @param {string} strategyName - "pull" or "normal"
 * @returns {Object|undefined} the cleave weapon, when cleave would swing now
 */
function planCleave(strategyName) {
  if (character.s.penalty_cd || character.cc >= 100) return;
  const cleaveWeapon = getSafeCleaveWeapon(strategyName);
  return cleaveWeapon && canAffordSwap(countCleaveEquips(cleaveWeapon))
    ? cleaveWeapon
    : undefined;
}

/** @returns {boolean} whether cleave rides the next attack (castBoundCleave) instead of swinging alone */
function isCleaveBound() {
  return !isOnTrip() && isShotPending();
}

/**
 * The cleave to send right behind the attack going out now, when the swap and the
 * full restore clear before the next one.
 * @returns {{weapon: Object, restoreSlots: string[], sentPenaltyMs: number}|undefined}
 */
function planBoundCleave() {
  if (
    ms_to_next_skill("cleave") > 0 ||
    isCleaving ||
    getEquipLeases().length > 0 ||
    isAnySlotBusy(CLEAVE_SLOTS) ||
    character.cc >= 100
  )
    return;

  const weapon = getSafeCleaveWeapon(
    currentStrategy === usePullStrategies ? "pull" : "normal",
  );
  if (!weapon || (weapon.num >= 0 && !canWieldTwoHanded())) return;

  const pendingPenaltyMs =
    (character.s.penalty_cd?.ms ?? 0) + unansweredPenaltyMs;
  const budgetMs =
    shotCycleMs() - pendingPenaltyMs - Math.min(character.ping / 2, 100);
  if (countCleaveEquips(weapon) * EQUIP_PENALTY_MS > budgetMs) return;

  return {
    weapon,
    restoreSlots: getCleaveRestoreSlots(weapon),
    sentPenaltyMs: weapon.num >= 0 ? EQUIP_PENALTY_MS : 0,
  };
}

/**
 * planCleave without its timing checks.
 * @param {string} strategyName - "pull" or "normal"
 * @returns {Object|undefined} the cleave weapon, when cleave is safe and worth a swing
 */
function getSafeCleaveWeapon(strategyName) {
  // Aggro at Dorr fails the cave entry
  const isWaitingAtDorr = isPreparingCave && !character.cave;
  if (
    isWaitingAtDorr ||
    character.mp < warriorAoeMpFloor() ||
    Object.keys(character.c).length
  )
    return;

  const mobsList = Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" &&
      !isHandsOffMob(mob) &&
      distance(mob, character) < G.skills["cleave"].range + character.xrange,
  );

  const cleaveWeapon = getCleaveWeapon();

  if (
    !cleaveWeapon ||
    mobsList.some((mob) => MELEE_IGNORE_LIST.includes(mob.mtype)) ||
    mobsList.length === 0
  )
    return;

  const mobsTargetingSelf = listOfMonsterAttacking(character);

  const listOfNoTargetMonsterInRange = mobsList.filter(
    (mob) =>
      !mob.target &&
      !canOneShotWithWeapon(
        cleaveWeapon.info,
        [mob],
        CLEAVE_ONE_HIT_MULTIPLIER,
      ) &&
      !isHarmlessMob(mob),
  );

  const isFeared = !hasCourageFor(
    listOfNoTargetMonsterInRange,
    mobsTargetingSelf,
  );

  const formidableMob = listOfNoTargetMonsterInRange.some(
    (mob) => mob.attack * mob.frequency > MAX_MOB_DPS,
  );

  const allMobs = [...mobsTargetingSelf, ...listOfNoTargetMonsterInRange];
  const totalDpsTaken = totalMobDps(allMobs);

  const healThreshold = strategyName === "pull" ? healerHps() * 0.9 : 0;

  const isSafeToAggro =
    strategyName === "pull"
      ? totalDpsTaken <= healThreshold ||
        listOfNoTargetMonsterInRange.length === 0
      : listOfNoTargetMonsterInRange.length === 0;

  // Every free mob counts here, harmless or not: the swing aggroes it either way
  const hasRiskyMob = [
    ...mobsTargetingSelf,
    ...mobsList.filter((mob) => !mob.target),
  ].some(isRiskyToPull);

  const hasBurningNonAggro = listOfNoTargetMonsterInRange.some(
    (mob) => mob.abilities?.burn,
  );

  // An ally's drag: what the swing leaves alive must still fit under the dragger's courage
  const draggedBoss = getAllyDragUnderway();
  const dragger = draggedBoss && get_player(draggedBoss.target);
  const fitsDraggerCourage =
    !draggedBoss ||
    (!!dragger &&
      hasCourageFor(
        mobsList.filter(
          (mob) =>
            !mob.target &&
            !canOneShotWithWeapon(
              cleaveWeapon.info,
              [mob],
              CLEAVE_ONE_HIT_MULTIPLIER,
            ),
        ),
        listOfMonsterAttacking(dragger),
        dragger,
      ));

  const isSafeToCleave =
    isSafeToAggro &&
    !hasRiskyMob &&
    !hasBurningNonAggro &&
    !isFeared &&
    !formidableMob &&
    fitsDraggerCourage;

  return isSafeToCleave ? cleaveWeapon : undefined;
}

/**
 * @param {Object[]} mobs - mobs agitate would pull onto us
 * @returns {Object[]} the ones the cleave about to swing won't aggro anyway
 */
function mobsLeftAfterCleave(mobs) {
  const isCleaveSwinging =
    mobs.length > 0 &&
    character.ctype === "warrior" &&
    ms_to_next_skill("cleave") < character.ping &&
    (isCleaveBound()
      ? !!planBoundCleave()
      : !!planCleave(currentStrategy === usePullStrategies ? "pull" : "normal"));
  if (!isCleaveSwinging) return mobs;

  const cleaveRange = G.skills["cleave"].range;
  return mobs.filter(
    (mob) =>
      mob.target ||
      isHandsOffMob(mob) ||
      distance(mob, character) >= cleaveRange,
  );
}

/** Since when cleave has been due and safe, 0 while it is not */
let cleaveSafeSince = 0;

/** @returns {boolean} whether cleave is able to swing before the next attack */
function isCleaveDue() {
  const attackCycleMs = 1000 / character.frequency;
  const isSafe =
    ms_to_next_skill("cleave") < attackCycleMs &&
    !!getSafeCleaveWeapon(
      currentStrategy === usePullStrategies ? "pull" : "normal",
    );
  if (!isSafe) {
    cleaveSafeSince = 0;
    return false;
  }
  cleaveSafeSince ||= Date.now();

  // Ready and safe for a cycle plus an impact swap's tail without swinging: something else is holding it
  const heldSince = Math.max(
    cleaveSafeSince,
    parent.next_skill.cleave?.getTime() ?? 0,
  );
  const swapTailMs =
    projectileEtaMs(get_targeted_monster()) +
    character.ping +
    2 * EQUIP_PENALTY_MS;
  return Date.now() - heldSince <= attackCycleMs + swapTailMs;
}

/** Until then the amulet slot keeps the paleclaw for cleave's hits in flight */
let paleclawHoldUntil = 0;

/** @returns {number} ms from the cast to cleave's farthest hit, 0 to skip the paleclaw tail */
function getPaleclawTailMs(restoreItems, cleaveWeapon) {
  if (
    !restoreItems.amulet ||
    hasLuck({ name: restoreItems.amulet }) ||
    character.s.frenzied ||
    findMaxLevelItem("paleclaw") === -1
  )
    return 0;

  const projectileKey =
    cleaveWeapon.info?.projectile ?? G.classes[character.ctype].projectile;
  const projectileSpeed = G.projectiles[projectileKey]?.speed;
  const farthestHit = Math.max(
    0,
    ...Object.values(parent.entities)
      .filter(
        (mob) =>
          mob.type === "monster" &&
          distance(mob, character) < G.skills.cleave.range,
      )
      .map((mob) => distance(mob, character)),
  );
  return projectileSpeed && farthestHit > 0
    ? (farthestHit / projectileSpeed) * 1000 + 7
    : 0;
}

const CLEAVE_LEASE = "cleave";
const CLEAVE_SLOTS = ["mainhand", "offhand", "amulet"];
const CLEAVE_LEASE_MS = 2500;

let isCleaving = false;
async function warriorCleave(strategyName) {
  if (
    isCleaveBound() ||
    is_on_cooldown("cleave") ||
    isCleaving ||
    getEquipLeases().length > 0 ||
    isAnySlotBusy(CLEAVE_SLOTS)
  )
    return;

  const cleaveWeapon = planCleave(strategyName);
  if (!cleaveWeapon) return;

  isCleaving = true;
  takeEquipLease(
    CLEAVE_LEASE,
    CLEAVE_SLOTS,
    CLEAVE_LEASE_MS,
    CLEAVE_SLOTS.length * EQUIP_PENALTY_MS,
  );

  const cleaveSet = [];
  if (cleaveWeapon.num >= 0)
    cleaveSet.push({ num: cleaveWeapon.num, slot: "mainhand" });

  const restoreItems = calculateWarriorItems();
  const paleclawTailMs = getPaleclawTailMs(restoreItems, cleaveWeapon);
  if (paleclawTailMs) restoreItems.amulet = "paleclaw";

  // The paleclaw tail needs the budget the mpx swap would spend
  const mpxAmulet = findMaxLevelItem("mpxamulet");
  if (!paleclawTailMs && mpxAmulet >= 0 && canAffordSwap(3))
    cleaveSet.push({ num: mpxAmulet, slot: "amulet" });

  const cleaveSwap = Promise.all([
    getServerSlot("offhand") ? sendUnequip("offhand") : undefined,
    cleaveSet.length ? sendEquips(cleaveSet) : undefined,
  ]);
  const cleaveCast = withTimeout(use_skill("cleave"), 2500);
  // The budget slices the amulet off first, so the paleclaw only rides when it fits
  const restore = equipBatch(restoreItems, { preventKeySnatch: false });
  if (paleclawTailMs && getServerSlot("amulet")?.name === "paleclaw")
    paleclawHoldUntil = Date.now() + paleclawTailMs;

  return Promise.allSettled([cleaveSwap, cleaveCast, restore]).finally(() => {
    isCleaving = false;
    dropEquipLease(CLEAVE_LEASE);
    // equipBatch bails while penalty_cd is up, so retry the restore at the
    // earliest moment it can actually equip
    setTimeout(
      () => equipBatch(calculateWarriorItems()),
      character.s.penalty_cd?.ms ?? 0,
    );
  });
}

/**
 * Cleave sent right behind the attack: the weapon swap, the cast, then the impact
 * swap held until the attack's hit and every cleave hit it can wait for land.
 * @param {Object} attackTarget
 * @param {{weapon: Object, restoreSlots: string[], sentPenaltyMs: number}} plan - from planBoundCleave
 * @returns {Promise}
 */
function castBoundCleave(attackTarget, { weapon, restoreSlots, sentPenaltyMs }) {
  takeEquipLease(
    CLEAVE_LEASE,
    CLEAVE_SLOTS,
    CLEAVE_LEASE_MS,
    restoreSlots.length * EQUIP_PENALTY_MS,
  );

  const restoreItems = calculateWarriorItems();
  const attackWeapon = item_info(getServerSlot("mainhand"));
  const etaOf = (mob) =>
    projectileEtaMs(mob, mob === attackTarget ? attackWeapon : weapon.info);

  const cleaveSwap = [
    getServerSlot("offhand") ? sendUnequip("offhand") : undefined,
    weapon.num >= 0
      ? sendEquips([{ num: weapon.num, slot: "mainhand" }])
      : undefined,
  ];
  const cleaveCast = withTimeout(use_skill("cleave"), 2500);

  // shortcut: limit assumes one swap-in outside the restore's slots; a mainhand-only swap could wait ~120ms longer
  const holdLimitMs =
    shotCycleMs() -
    sentPenaltyMs -
    character.ping -
    (restoreSlots.length + 1) * EQUIP_PENALTY_MS;
  const cleaveMobs = Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" &&
      mob !== attackTarget &&
      distance(mob, character) < G.skills.cleave.range &&
      etaOf(mob) < holdLimitMs,
  );

  const restore = () =>
    equipBatch(
      { ...restoreItems },
      { preventPenaltizeNextAttack: false, preventKeySnatch: false },
    );
  const impactSwap = maybeImpactSwap([attackTarget, ...cleaveMobs], {
    swapWeapons: ["candycanesword"],
    prefer: ["frenzy"],
    mustLand: true,
    ownedSlots: CLEAVE_SLOTS,
    penaltySentMs: sentPenaltyMs,
    restoreSlots,
    etaOf,
    restore,
  });
  isCleaving = true;

  return Promise.allSettled([
    ...cleaveSwap,
    cleaveCast,
    impactSwap ?? restore(),
  ]).finally(() => {
    isCleaving = false;
    dropEquipLease(CLEAVE_LEASE);
    setTimeout(
      () => equipBatch(calculateWarriorItems()),
      character.s.penalty_cd?.ms ?? 0,
    );
  });
}

const PORT_STUN = {
  leashMargin: 120, // px short of the leash a stranger's chase is stunned at
  stuckMs: 700, // standing out of attack range this long reads as a failed path
};

/** Portal mob id → since when it has stood out of attack range of its target */
const portStuckSince = {};

/** @returns {number} the server's chase leash (all_smart mode); past it a portal mob ports to its target */
const portLeash = (mtype) =>
  Math.min(G.monsters[mtype].range / 1.6, 240) +
  Math.min(100, G.monsters[mtype].attack / 5) +
  160 +
  320;

/**
 * A portal mob (the Grinch) in stomp range about to port after a stranger:
 * its target near the leash, out of sight, or channeling town, or the mob
 * stuck out of attack range (a failed path ports it too). Stunned, it drops
 * the chase and stays.
 * @returns {Object|undefined}
 */
function getPortingMobToStun() {
  return Object.values(parent.entities).find((mob) => {
    if (!isPortalMob(mob)) return false;

    const chased = mob.target && get_player(mob.target);
    const isStuck =
      !!chased &&
      !mob.moving &&
      distance(chased, mob) > G.monsters[mob.mtype].range;
    if (isStuck) portStuckSince[mob.id] ??= Date.now();
    else delete portStuckSince[mob.id];

    if (!mob.target || partyMems.includes(mob.target) || mob.s?.stunned)
      return false;
    if (distance(mob, character) >= G.skills.stomp.range) return false;

    return (
      !chased ||
      !!chased.c?.town ||
      distance(chased, mob) > portLeash(mob.mtype) - PORT_STUN.leashMargin ||
      (isStuck && Date.now() - portStuckSince[mob.id] >= PORT_STUN.stuckMs)
    );
  });
}

const isPortalMob = (mob) =>
  mob.type === "monster" && !!G.monsters[mob.mtype]?.abilities?.portal;

/**
 * A portal mob (the Grinch) in taunt range on someone taunt can take it from:
 * our side or a fellow coop hitter. Held, it never picks a random player
 * server-wide to port to.
 * @returns {Object|undefined}
 */
function getPortalMobToHold() {
  return Object.values(parent.entities).find(
    (mob) =>
      isPortalMob(mob) &&
      !!mob.target &&
      mob.target !== character.name &&
      mob.target !== TANKER &&
      isAgitatable(mob) &&
      is_in_range(mob, "taunt"),
  );
}

let isStomping = false;
async function warriorStomp() {
  const monstersInStompRange = Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" &&
      distance(mob, character) < G.skills["stomp"].range,
  );

  if (
    character.mp < G.skills["stomp"].mp ||
    is_on_cooldown("stomp") ||
    monstersInStompRange.length === 0 ||
    isStomping
  )
    return;

  isStomping = true;

  const promises = [];
  const restoreItems = calculateWarriorItems();

  promises.push(
    equipBatch(
      { mainhand: "basher", offhand: undefined },
      { preventPenaltizeNextAttack: false, preventKeySnatch: false },
    ),
    use_skill("stomp"),
    // Same trick as cleave: the basher only has to be on when the server runs
    // stomp, so restore without waiting for the swap or the skill to resolve
    equipBatch(restoreItems, { preventKeySnatch: false }),
  );

  return Promise.allSettled(promises).finally(() => {
    isStomping = false;
    // equipBatch bails while penalty_cd is up, so retry the restore at the
    // earliest moment it can actually equip
    setTimeout(
      () => equipBatch(calculateWarriorItems()),
      character.s.penalty_cd?.ms ?? 0,
    );
  });
}
