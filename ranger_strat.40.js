// Ranger: cupid, bow choice for splashing, splash safety, and gear

const RANGER_INV_ITEMS = {
  poucher: "pouchbow",
  fireBow: "firebow",
  cupid: "cupid",
};

/**
 * Party members in cupid range that want a heal (empty while feared).
 * @param {Object[]} [playersToHeal] - candidates, defaults to getPlayersToHeal()
 * @returns {Object[]} the healees
 */
function getCupidHealees(playersToHeal = getPlayersToHeal()) {
  if (character.fear) return [];

  const characterRange = character.range + character.xrange;
  return playersToHeal.filter(
    (player) =>
      player.name !== character.name &&
      distance(player, character) < characterRange,
  );
}

/**
 * Best-scoring bow to splash with, over every bow carried plus the one in hand.
 * @param {Object[]} targets - the mobs about to be shot
 * @returns {string} the bow's name
 */
function chooseBowForSplashing(targets) {
  const currentBow = character.slots.mainhand;
  const currentInfo = currentBow ? item_info(currentBow) : undefined;
  const currentExplosion = splashOf(currentInfo);
  const currentCrit = currentInfo?.crit ?? 0;

  // Bows sharing a radius share their cluster counts, for this call only
  const clusters = new Map();
  const clusterOf = (mob, radius) => {
    const key = `${mob.id}:${Math.round(radius)}`;
    if (!clusters.has(key))
      clusters.set(key, numberOfMonsterAroundTarget(mob, radius));
    return clusters.get(key);
  };

  const best = findOwnedItems(
    (entry) =>
      ["bow", "crossbow"].includes(entry.info?.wtype) &&
      entry.name !== RANGER_INV_ITEMS.cupid,
    (entry) =>
      explosionScore(
        {
          ...entry.info,
          explosion_delta: splashOf(entry.info) - currentExplosion,
          crit_delta: (entry.info.crit ?? 0) - currentCrit,
        },
        targets,
        clusterOf,
      ),
  )[0];

  return best?.name ?? RANGER_INV_ITEMS.fireBow;
}

/**
 * Whether waking `bystander` with a splash is acceptable: it barely scratches us, or
 * the same splash kills it outright.
 * @param {Object} bystander - the unaggroed mob in the blast
 * @param {Object} mob - the one we shoot; splash is a share of its hit
 * @returns {boolean}
 */
function isNegligibleMob(bystander, mob) {
  if (isHarmlessMob(bystander)) return true;
  const [defense] = mitigationStats(damageTypeOf(character));
  const splashHit =
    (character.attack *
      mitigation(character, mob) *
      damage_multiplier(bystander[defense] ?? 0) *
      (character.explosion ?? 0)) /
    100;
  return bystander.hp < splashHit * SHOT_DAMAGE_MARGIN;
}

/**
 * Whether firing at `mob` is safe once splash is accounted for.
 * @param {Object} mob - the intended target
 * @param {number} [splashRadius] - blast radius to test; 0 means no splash
 * @returns {boolean}
 */
function isSafeToShoot(mob, splashRadius = getSplashRadius(0)) {
  if (!shouldAttack(mob)) return false;
  // A watchout mob nobody holds yet is ours the moment we touch it
  if (!mob?.target && hasWatchoutAbility(mob)) return false;
  if (!splashRadius) return true;

  return !hasUntargetedMonsterAround(
    mob,
    splashRadius,
    (bystander) =>
      hasWatchoutAbility(bystander) || !isNegligibleMob(bystander, mob),
  );
}

/**
 * @param {Object|Object[]} [target] - forwarded to calculateRangerItems
 * @returns {Promise} the gear swap, forced while holding cupid
 */
function equipRangerItems(target) {
  const isHoldingCupid =
    character.slots.mainhand?.name === RANGER_INV_ITEMS.cupid;
  return equipBatch(calculateRangerItems(target), {
    preventPenaltizeNextAttack: !isHoldingCupid,
    preventKeySnatch: !isHoldingCupid,
  });
}

/**
 * Cupid aside, the bow with the most damage per second on the target, as the
 * mage scores it: hits with crits capped at its hp, burn procs on hits that
 * leave it alive, and on a 1hp mob just the hits (a crit lands two). A rescue
 * mob (the Reindeer) takes no procs. Ties keep the worn bow.
 * @param {Object} [options]
 * @param {boolean} [options.skipPoucher] - its blast would wake a fresh mob
 * @returns {string|undefined}
 */
function pickBestBow(target, { skipPoucher = false } = {}) {
  const takesProcs = !isRescueMob(target);
  const rivals = takesProcs ? burnRivalRates(target) : undefined;
  const worn = character.slots.mainhand
    ? item_info(character.slots.mainhand)
    : {};
  const hp = target.max_hp ?? target.hp ?? Infinity;
  const burnMultiplier = G.maps[character.map]?.burn_multiplier ?? 1;

  const dpsOf = (info) => {
    if (!takesProcs)
      return effectiveAttackWith(info) * healMitigation(character, target);
    const hit = effectiveAttackWith(info) * mitigation(character, target);

    const withBow = (stat) =>
      (character[stat] ?? 0) + (info[stat] ?? 0) - (worn[stat] ?? 0);
    const stats = { crit: withBow("crit"), critdamage: withBow("critdamage") };
    const crit = Math.min(stats.crit, 100) / 100;
    if (target["1hp"]) return character.frequency * (1 + crit);

    const main =
      (1 - crit) * Math.min(hit, hp) +
      crit * Math.min(hit * critMultiplier(stats), hp);
    const burnChance =
      info.ability === "burn" ? ((info.attr0 ?? 0) * burnMultiplier) / 100 : 0;
    const burnDps =
      burnChance && hit * MIN_DAMAGE_ROLL < hp
        ? burnProcDps(
            hit,
            stats,
            target,
            character.frequency * burnChance,
            rivals,
          )
        : 0;
    return character.frequency * main + burnDps;
  };

  return [character.slots.mainhand, ...character.items]
    .filter(
      (item) =>
        item &&
        item.name !== RANGER_INV_ITEMS.cupid &&
        !(skipPoucher && item.name === RANGER_INV_ITEMS.poucher) &&
        G.items[item.name]?.wtype === "bow",
    )
    .map((item) => ({ name: item.name, dps: dpsOf(item_info(item)) }))
    .sort((lhs, rhs) => rhs.dps - lhs.dps)[0]?.name;
}

function calculateRangerItems(target) {
  const targets = !target ? [] : Array.isArray(target) ? target : [target];
  const feelingLucky = shouldWearLuckGear();
  const feelingWise = shouldWearExpGear();

  // Judge splash safety against the radius we *would* have, not the one we have
  // now, or picking up the poucher would immediately make itself unsafe.
  const prospectiveSplashRadius = getSplashRadius();
  const targetsAreSafeToSplash = targets
    .filter((entity) => entity.type === "monster")
    .every((mob) => isSafeToShoot(mob, prospectiveSplashRadius));

  let mainhand = getServerSlot("mainhand")?.name;

  // Cupid outranks every bow: the strategy hands it over whenever someone wants
  // a heal, and the ranger keeps shooting mobs until it is actually in hand.
  const cupidAvailable =
    findMaxLevelItem(RANGER_INV_ITEMS.cupid) !== -1 ||
    mainhand === RANGER_INV_ITEMS.cupid;

  if (!mainhand) mainhand = RANGER_INV_ITEMS.fireBow;

  if (cupidAvailable && getCupidHealees().length) {
    mainhand = RANGER_INV_ITEMS.cupid;
  } else if (targets.length) {
    const canSplash =
      currentStrategy === usePullStrategies &&
      targets.some(
        (mob) =>
          (mob.cluster_count ??
            numberOfMonsterAroundTarget(mob, getSplashRadius())) >=
          TARGET_TO_SWITCH_TO_BLASTER_WEAPON,
      );

    if (canSplash) {
      mainhand = chooseBowForSplashing(targets);
    } else {
      const target =
        targets.find((mob) => mob.cooperative) ??
        targets.find((entity) => entity.type === "monster") ??
        targets[0];
      mainhand =
        pickBestBow(target, { skipPoucher: !targetsAreSafeToSplash }) ??
        RANGER_INV_ITEMS.fireBow;
    }
  }

  return {
    helmet: feelingLucky ? "wcap" : "fury",
    mainhand,
    offhand:
      !targetsAreSafeToSplash ||
      targets.some((entity) => haveFormidableMonsterAroundTarget(entity))
        ? "t2quiver"
        : "alloyquiver",
    orb: feelingLucky
      ? "rabbitsfoot"
      : feelingWise
      ? "talkingskull"
      : getOwnedItemInfo("cave_loaded_die")
      ? "cave_loaded_die"
      : "orbofdex",
    amulet: feelingWise ? "spookyamulet" : pickAmuletWithFrenzy("dexamulet"),
    shoes: feelingLucky ? "wshoes" : "wingedboots",
    gloves: feelingLucky ? "wgloves" : "supermittens",
    belt: "dexbelt",
    earring1: feelingLucky ? "cloverstud" : "dexearring",
    earring2: feelingLucky
      ? "cloverstud"
      : character.name === RANGER2
      ? "molesteeth"
      : "dexearring",
  };
}
