const MAX_TARGET = 20;
const BLAST_DIVISOR = 3.6;
const BLAST_RADIUS = getMaxBlastRadius() || 17;
const TARGET_TO_SWITCH_TO_BLASTER_WEAPON = 2;
const MAX_MOB_DPS = 2500;
const EQUIP_PENALTY_MS = 120;
const SHIFT_PENALTY_MS = 240;
// Attack periods a budget-trimmed swap may wait before it is allowed to cost a shot
const EQUIP_STARVE_ATTACK_PERIODS = 6;
const BOOSTERS = ["goldbooster", "xpbooster", "luckbooster"];
const WATCHOUT_ABILITIES = ["burn", "stone"];
const IGNORE_ABILITIES = ["stone"];
// Abilities that freeze, tangle, stun, stone or slow whoever wakes the mob
const SLOWING_ABILITIES = [
  "multi_freeze",
  "deepfreeze",
  "mtangle",
  "tangle",
  "warpstomp",
  "stone",
  "weakness_aura",
  "curse_aura",
];

function getMaxBlastRadius() {
  const classData = G.classes[character.ctype];

  const allowedMainTypes = new Set(Object.keys(classData.mainhand ?? {}));
  const allowedOffTypes = new Set(Object.keys(classData.offhand ?? {}));
  const allowedDoubleTypes = new Set(Object.keys(classData.doublehand ?? {}));

  const candidates = [
    character.slots.mainhand,
    character.slots.offhand,
    ...character.items,
  ]
    .filter(Boolean)
    .map((item) => {
      const info = item_info(item);
      if (info?.level == null) return null;

      return {
        item,
        type: info.wtype ?? info.type,
        blast: splashOf(info),
        level: info.level,
      };
    })
    .filter(Boolean);

  const mainCandidates = candidates.filter(({ type }) =>
    allowedMainTypes.has(type),
  );
  const offCandidates = candidates.filter(({ type }) =>
    allowedOffTypes.has(type),
  );
  const doubleCandidates = candidates.filter(({ type }) =>
    allowedDoubleTypes.has(type),
  );

  let bestBlast = doubleCandidates.reduce(
    (accumulator, { blast }) => Math.max(accumulator, blast),
    0,
  );

  for (const main of mainCandidates) {
    for (const off of offCandidates) {
      if (main.item === off.item) continue;
      bestBlast = Math.max(bestBlast, main.blast + off.blast);
    }
  }

  return bestBlast / BLAST_DIVISOR;
}

/**
 * Radius our own splash currently covers.
 * @param {number} [fallback] - used when we carry no splash at all
 * @returns {number} the radius
 */
function getSplashRadius(fallback = BLAST_RADIUS) {
  const splash = character.explosion || character.blast || 0;
  return splash / BLAST_DIVISOR || fallback;
}

function mobsListAroundTarget(target, blastRadius = BLAST_RADIUS) {
  if (!target) return [];

  return Object.values(parent.entities).filter(
    (entity) =>
      entity.type === "monster" &&
      !isHandsOffMob(entity) &&
      distance(target, entity) < blastRadius &&
      isMonsterEngaged(entity),
  );
}

function getRelevantPiercing(wtype) {
  const classData = G.classes?.[character.ctype];
  if (!classData) return 0;

  const damageType = classData.damage_type;
  const weaponData = classData.mainhand?.[wtype];

  if (!weaponData) return 0;

  if (damageType === "physical") return weaponData.apiercing ?? 0;
  if (damageType === "magical") return weaponData.rpiercing ?? 0;

  return 0;
}

/** @returns {string|undefined} the entity's damage type, player or monster */
function damageTypeOf(entity) {
  return (
    entity?.damage_type ??
    (entity?.type === "monster"
      ? G.monsters[entity.mtype]
      : G.classes[entity?.ctype]
    )?.damage_type
  );
}

/** @returns {string[]} the defense and piercing stats a damage type works against */
function mitigationStats(damageType) {
  if (damageType === "physical") return ["armor", "apiercing"];
  if (damageType === "magical") return ["resistance", "rpiercing"];
  return [];
}

/** @returns {number} the attacker's piercing for a stat, read from G for monsters */
function piercingOf(entity, pierce) {
  const source = entity?.type === "monster" ? G.monsters[entity.mtype] : entity;
  return source?.[pierce] ?? 0;
}

/**
 * Share of a hit that gets through the target's defense, as the server
 * mitigates it: the attacker's piercing counts twice, then incdmgamp scales it.
 * @param {Object} from - attacker, player or monster
 * @param {Object} to - target
 * @param {Object} [options]
 * @param {string} [options.damageType] - defaults to the attacker's
 * @param {number} [options.extraPiercing] - piercing the attacker would gain, e.g. from a weapon swap
 * @param {number} [options.defenseRate] - scales the target's defense
 * @param {boolean} [options.ignoreHardshell] - leave hardshell's armor out
 * @returns {number}
 */
function mitigation(
  from,
  to,
  {
    damageType = damageTypeOf(from),
    extraPiercing = 0,
    defenseRate = 1,
    ignoreHardshell = false,
  } = {},
) {
  const amp = 1 + incomingDamageAmp(to) / 100;
  const [defense, pierce] = mitigationStats(damageType);
  if (!defense) return amp;

  const hardshellArmor =
    ignoreHardshell && defense === "armor" && to.s?.hardshell
      ? G.conditions.hardshell.armor
      : 0;
  const piercing = piercingOf(from, pierce) + extraPiercing;

  return (
    damage_multiplier(
      ((to[defense] ?? 0) - hardshellArmor) * defenseRate - piercing * 2,
    ) * amp
  );
}

/**
 * Share of a heal that lands: the server halves defense minus piercing, and
 * counts the piercing once.
 * @param {Object} from - healer
 * @param {Object} to - healee
 * @returns {number}
 */
function healMitigation(from, to) {
  const [defense, pierce] = mitigationStats(damageTypeOf(from));
  if (!defense) return 1;

  return damage_multiplier(((to[defense] ?? 0) - piercingOf(from, pierce)) / 2);
}

function rawAttackMultiplier() {
  const mainStat = G.classes[character.ctype].main_stat;

  if (character.ctype === "paladin")
    return character.str / 20 + character.int / 40;

  return character[mainStat] / 20;
}

/** @returns {number} product of the frequencym of every condition on the entity */
function conditionFrequencyScale(entity) {
  return Object.keys(entity.s ?? {}).reduce(
    (scale, name) => scale * (G.conditions[name]?.frequencym ?? 1),
    1,
  );
}

/**
 * Attack we would have holding this weapon: the raw difference against what is
 * in hand, scaled by our stats, on top of the attack we already have.
 * @param {Object} weaponInfo - item_info of the weapon
 * @returns {number} the attack
 */
function effectiveAttackWith(weaponInfo) {
  const currentAttack = character.slots.mainhand
    ? item_info(character.slots.mainhand).attack ?? 0
    : 0;

  return (
    character.attack +
    ((weaponInfo?.attack ?? 0) - currentAttack) * (rawAttackMultiplier() + 1)
  );
}

/**
 * Whether any target dies to a single hit of this weapon.
 * @param {Object} weaponInfo - item_info of the weapon
 * @param {Object[]} targets - mobs to test
 * @param {number} [multiplier] - damage scaling of the skill, when it is not a
 * plain attack whose scaling follows the target count
 * @returns {boolean}
 */
function canOneShotWithWeapon(weaponInfo, targets, multiplier) {
  const currentInfo = character.slots.mainhand
    ? item_info(character.slots.mainhand)
    : { attack: 0, name: null, wtype: null };

  const effectiveAttack = effectiveAttackWith(weaponInfo);
  const extraPiercing =
    currentInfo.name !== weaponInfo.name
      ? getRelevantPiercing(weaponInfo.wtype)
      : 0;

  const shotMultiplier =
    multiplier ?? (targets.length >= 4 ? 0.5 : targets.length >= 2 ? 0.7 : 1);

  return targets.some((mob) => {
    const dmg =
      mitigation(character, mob, { extraPiercing }) *
      effectiveAttack *
      0.9 *
      shotMultiplier;

    return mob.max_hp <= dmg;
  });
}

/**
 * An unaggroed mob inside the blast radius — one a splash would wake.
 * @param {Object} target - centre of the blast
 * @param {number} [blastRadius] - radius to scan
 * @param {(mob: Object) => boolean} [counts] - only count mobs passing this
 * @returns {boolean}
 */
function hasUntargetedMonsterAround(
  target,
  blastRadius = BLAST_RADIUS,
  counts = () => true,
) {
  if (!target) return false;

  return Object.values(parent.entities).some(
    (entity) =>
      entity.type === "monster" &&
      !isHandsOffMob(entity) &&
      !isMonsterEngaged(entity) &&
      distance(target, entity) < blastRadius &&
      counts(entity),
  );
}

function numberOfMonsterAroundTarget(target, blastRadius = BLAST_RADIUS) {
  if (!target) return 0;

  if (
    !["warrior", "priest", "paladin"].includes(character.ctype) &&
    hasUntargetedMonsterAround(target, blastRadius)
  ) {
    return 0;
  }

  return mobsListAroundTarget(target, blastRadius).length;
}

/**
 * @param {Object} mob
 * @param {number} [roll] - on hits in the air
 * @returns {number} hp left once hits in the air and its burn land
 */
function getHpAfterPending(mob, roll = 1) {
  const incoming =
    typeof projectileManager === "undefined"
      ? 0
      : projectileManager.getIncomingNumber(mob.id);
  const burn = mob.s?.burned;
  const burnLeft = burn
    ? Math.ceil(burn.intensity / 5) *
      Math.floor((burn.ms ?? 0) / G.conditions.burned.interval)
    : 0;

  return mob.hp + incoming * roll - burnLeft;
}

const MAX_DAMAGE_ROLL = 1.1;

/**
 * @param {Object} mob
 * @returns {number} 2 when hits in the air or its burn finish it, 1 when they may, else 0
 */
function overkillRank(mob) {
  if (getHpAfterPending(mob) <= 0) return 2;
  return getHpAfterPending(mob, MAX_DAMAGE_ROLL) <= 0 ? 1 : 0;
}

/**
 * @param {Object} entity
 * @returns {number} % extra damage it takes: a player's stat, a monster's conditions (curse, mark)
 */
function incomingDamageAmp(entity) {
  if (entity?.type !== "monster") return entity?.incdmgamp ?? 0;
  return Object.keys(entity.s ?? {}).reduce(
    (sum, name) => sum + (G.conditions[name]?.incdmgamp ?? 0),
    0,
  );
}

/**
 * @param {Object[]} mobs - sorted in place, tagged with cluster_count, growth_rank, overkill_rank, damage_amp, growth_damage
 * @param {number} blastRadius
 * @param {(lhs: Object, rhs: Object) => number} [first] - outranks the cluster order
 * @returns {Object[]} by growth rank, overkill, damage amp, clumpiest, growth damage, highest hp, nearest
 */
function sortPullTargets(mobs, blastRadius, first = () => 0) {
  const isTrackingGrowth = typeof growthKillRank === "function";
  for (const mob of mobs) {
    mob.cluster_count = numberOfMonsterAroundTarget(mob, blastRadius);
    mob.growth_rank = isTrackingGrowth ? growthKillRank(mob) : 0;
    mob.overkill_rank = overkillRank(mob);
    mob.damage_amp = incomingDamageAmp(mob);
    mob.growth_damage = isTrackingGrowth ? growthDamageRank(mob) : 0;
  }

  mobs.sort(
    (lhs, rhs) =>
      first(lhs, rhs) ||
      lhs.growth_rank - rhs.growth_rank ||
      lhs.overkill_rank - rhs.overkill_rank ||
      rhs.damage_amp - lhs.damage_amp ||
      rhs.cluster_count - lhs.cluster_count ||
      lhs.growth_damage - rhs.growth_damage ||
      rhs.hp - lhs.hp ||
      distance(character, lhs) - distance(character, rhs),
  );

  if (isTrackingGrowth && mobs.length) noteGrowthOptions(mobs[0].growth_rank);
  return mobs;
}

function cooperativeFirst(lhs, rhs) {
  return (rhs.cooperative ? 1 : 0) - (lhs.cooperative ? 1 : 0);
}

function findInvBooster() {
  return BOOSTERS.find((booster) => locate_item(booster) !== -1);
}

function haveFormidableMonsterAroundTarget(target, blastRadius = BLAST_RADIUS) {
  return hasUntargetedMonsterAround(
    target,
    blastRadius,
    (mob) => calculateDamage(mob, character, false) > FORMIDABLE_MOB_DAMAGE,
  );
}

// Mob weakness thresholds (damage ones are dps, like calculateDamage)
const HARMLESS_MOB_DAMAGE = 300;
const DANGEROUS_MOB_DAMAGE = 600;
const FORMIDABLE_MOB_DAMAGE = 1100;
const TRIVIAL_MOB_MAX_HP = 2000;
const SHOT_DAMAGE_MARGIN = 0.9;

// Mob weakness
function isDyingToOurShot(mob, multiplier = 1) {
  if (!mob) return false;

  return (
    mob.hp <
    character.attack *
      mitigation(character, mob) *
      SHOT_DAMAGE_MARGIN *
      multiplier
  );
}

/**
 * Whether waking `mob` drags an ability we never want loose (burn, stone).
 * @param {Object} mob
 * @returns {boolean}
 */
function hasWatchoutAbility(mob) {
  return WATCHOUT_ABILITIES.some((skill) => !!mob?.abilities?.[skill]);
}

/**
 * @param {Object} mob
 * @returns {boolean} whether hitting `mob` can leave us slowed or held
 */
function hasSlowingAbility(mob) {
  return SLOWING_ABILITIES.some((skill) => !!mob?.abilities?.[skill]);
}

/** @returns {boolean} whether it is a target dummy (target, target_a500, ...) no pull skill may aggro */
function isTrainingTarget(mob) {
  return /^target(_|$)/.test(mob?.mtype ?? "");
}

/** Reflection % from which a mob counts as reflective */
const REFLECTIVE_MIN = 5;

/** @returns {boolean} whether it may bounce a magical hit, and the conditions on it, back at us */
function isReflective(mob) {
  const reflection = mob?.reflection ?? G.monsters[mob?.mtype]?.reflection ?? 0;
  return reflection >= REFLECTIVE_MIN;
}

function reflectiveLast(lhs, rhs) {
  return Number(isReflective(lhs)) - Number(isReflective(rhs));
}

/** @returns {Object[]} TAKE_AGGRO_MOBS held by a stranger who is not a known tanker */
function getAggroMobsToTake() {
  const allies = getAlliedNames();
  return Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" &&
      !mob.dead &&
      TAKE_AGGRO_MOBS.includes(mob.mtype) &&
      mob.target &&
      !allies.has(mob.target) &&
      !KNOWN_TANKERS.includes(mob.target),
  );
}

const mobSpawns = {
  /** Types some boss's `spawns` makes */
  types: new Set(
    Object.values(G.monsters).flatMap((def) =>
      (def.spawns ?? []).map(([, mtype]) => mtype),
    ),
  ),
  /** Types a map also spawns on its own (crabx, bat): only a seen birth tells those apart */
  mapTypes: new Set(
    Object.values(G.maps).flatMap((map) =>
      (map.monsters ?? []).map(({ type }) => type),
    ),
  ),
  /** Mobs seen born on a player: the server targets only a boss's spawns at birth */
  bornIds: new Set(),
};

/**
 * Socket `entities` handler: remembers mobs that arrive young and already on a player.
 * shortcut: a map mob hit or agitated while `young` is noted too; isMobSpawn's type check drops all but types both a boss and a map spawn.
 */
function noteBornSpawns(data) {
  for (const mob of data?.monsters ?? [])
    if (mob.s?.young && mob.target) mobSpawns.bornIds.add(mob.id);

  if (mobSpawns.bornIds.size > 500)
    for (const id of mobSpawns.bornIds)
      if (!parent.entities[id]) mobSpawns.bornIds.delete(id);
}

/** @returns {boolean} whether another mob's `spawns` made this mob (Spike's bats, crabxx's crabx, franky's nerfedmummies) */
function isMobSpawn(mob) {
  return (
    mobSpawns.types.has(mob.mtype) &&
    (!mobSpawns.mapTypes.has(mob.mtype) || mobSpawns.bornIds.has(mob.id))
  );
}

/** @returns {boolean} whether no pull or AOE (taunt, agitate, cleave, cburst) may aggro it */
function isRiskyToPull(mob) {
  return (
    MELEE_IGNORE_LIST.includes(mob.mtype) ||
    isTrainingTarget(mob) ||
    hasWatchoutAbility(mob)
  );
}

function isHarmlessMob(mob) {
  if (!mob) return false;

  return (
    !!mob["1hp"] ||
    mob.max_hp < TRIVIAL_MOB_MAX_HP ||
    calculateDamage(mob, character, false) < HARMLESS_MOB_DAMAGE
  );
}

/** A free target: someone already holds its aggro, or it dies to our next shot */
function isWeakMob(mob, multiplier = 1) {
  return isDyingToOurShot(mob, multiplier) || !!mob?.target;
}

const EQUIP_IGNORE_MOBS = ["nerfedmummy"];

/** @returns {boolean} near its drop roll: close to death, or a rescue mob close to full hp */
function isNearPayout(mob) {
  const left = isRescueMob(mob) ? mob.max_hp - mob.hp : mob.hp;
  return left <= Math.min(mob.max_hp * 0.15, 300000);
}

/** @returns {boolean} whether a mob about to die on us has its own drop table to luck; a co-op boss's adds don't count beside it */
function shouldWearLuckGear() {
  const mobs = Object.values(parent.entities).filter(
    (mob) => mob.type === "monster" && !mob.rip && !mob.dead && mob.hp > 0,
  );
  const bossAdds = new Set(
    mobs
      .filter((mob) => mob.cooperative)
      .flatMap((boss) => G.monsters[boss.mtype]?.spawns ?? [])
      .map(([, mtype]) => mtype),
  );

  return mobs.some(
    (mob) =>
      !EQUIP_IGNORE_MOBS.includes(mob.mtype) &&
      !!G.drops?.monsters?.[mob.mtype] &&
      (mob.cooperative ||
        (mob.target === character.name && !bossAdds.has(mob.mtype))) &&
      (isNearPayout(mob) ||
        mob.max_hp < calculateDamage(character, mob, false) * 2),
  );
}

function shouldWearExpGear() {
  const party = getAlliedNames();

  return Object.values(parent.entities).some(
    (mob) =>
      mob.type === "monster" &&
      !EQUIP_IGNORE_MOBS.includes(mob.mtype) &&
      !mob.rip &&
      !mob.dead &&
      mob.hp > 0 &&
      (party.has(mob.target) || mob.cooperative) &&
      mob.hp <= Math.min(mob.max_hp * 0.1, 300000) &&
      mob.max_hp > calculateDamage(character, mob, false) * 2,
  );
}

// Gear scoring

/** item → item_info, shared while withItemInfoMemo runs; var since item_info runs at load */
var itemInfoMemo = null;

function item_info(item) {
  if (!item) return undefined;
  const memo = itemInfoMemo?.get(item);
  if (memo) return memo;

  const baseInfo = parent.G.items[item.name];
  if (!baseInfo) return undefined;
  const itemProperties = calculate_item_properties(item, {
    def: baseInfo,
    class: character.ctype,
    map: character.map,
  });
  const info = { ...baseInfo, ...itemProperties };
  itemInfoMemo?.set(item, info);
  return info;
}

/** Runs `pick` with item_info shared per item, so nothing in it may mutate an info */
function withItemInfoMemo(pick) {
  if (itemInfoMemo) return pick();
  itemInfoMemo = new Map();
  try {
    return pick();
  } finally {
    itemInfoMemo = null;
  }
}

/** Server stat caps */
const STR_ARMOR_CAP = 160;
const INT_RESISTANCE_CAP = 180;
const OVER_CAP_DEFENSE_RATE = 0.25;
const DEX_FREQUENCY_CAP = 160;
const OFFHAND_ATTACK_SHARE = 0.7;
const PRIEST_ATTACK_MULTIPLIER = 1.6;
const PROJECTED_STATS = [
  "str",
  "int",
  "dex",
  "armor",
  "resistance",
  "apiercing",
  "rpiercing",
  "frequency",
  "attack",
  "firesistance",
  "mp_reduction",
  "crit",
  "critdamage",
  "lifesteal",
  "manasteal",
  "mp_cost",
  "output",
];
const MP_COST_PER_STAT = { crit: 1.25, lifesteal: 1.5, manasteal: 0.2 };

const BURN_DPS_PER_INTENSITY = 1000 / 210 / 5;
const BURN_SECONDS = 5;
const MULTI_BURN_RANGE = 480;
const FIREBALL_GEAR_LEAD_MS = 1500;

const NON_GEAR_SLOT = /^(elixir|trade)/;
const TANK_GEAR_SKIPPED_SLOT = /^mainhand$/;
const TANK_GEAR_SWAP_MIN_GAIN = 0.05;

function getWornGear() {
  return Object.entries(character.slots).filter(
    ([slot, item]) => item && !slot.startsWith("trade"),
  );
}

function wornStat(stat) {
  return (
    character[stat] ??
    getWornGear().reduce(
      (sum, [, item]) => sum + (item_info(item)?.[stat] ?? 0),
      0,
    )
  );
}

function itemAttackOf(slot, info) {
  return (info?.attack ?? 0) * (slot === "offhand" ? OFFHAND_ATTACK_SHARE : 1);
}

function statDefense(stat, cap) {
  return Math.min(stat, cap) + Math.max(0, stat - cap) * OVER_CAP_DEFENSE_RATE;
}

function dexFrequency(dex) {
  return (
    Math.min(dex, DEX_FREQUENCY_CAP) / 640 +
    Math.max(0, dex - DEX_FREQUENCY_CAP) / 925
  );
}

function gearStatDelta(picks) {
  const stats = Object.fromEntries(PROJECTED_STATS.map((stat) => [stat, 0]));
  let itemAttack = 0;
  const setsBefore = {};
  for (const [, item] of getWornGear()) {
    const set = item_info(item)?.set;
    if (set) setsBefore[set] = (setsBefore[set] ?? 0) + 1;
  }
  const setsAfter = { ...setsBefore };

  for (const [slot, info] of Object.entries(picks)) {
    const worn = character.slots[slot] && item_info(character.slots[slot]);
    for (const stat of PROJECTED_STATS)
      stats[stat] += (info[stat] ?? 0) - (worn?.[stat] ?? 0);
    itemAttack += itemAttackOf(slot, info) - itemAttackOf(slot, worn);
    if (worn?.set) setsAfter[worn.set]--;
    if (info.set) setsAfter[info.set] = (setsAfter[info.set] ?? 0) + 1;
  }

  for (const set of Object.keys(setsAfter)) {
    const before = G.sets[set]?.[setsBefore[set] ?? 0] ?? {};
    const after = G.sets[set]?.[setsAfter[set]] ?? {};
    for (const stat of PROJECTED_STATS)
      stats[stat] += (after[stat] ?? 0) - (before[stat] ?? 0);
  }
  return { stats, itemAttack };
}

const MAX_MP_REDUCTION = 80;

/** Our stats with `picks` worn */
function projectStatsWith(picks) {
  const { stats, itemAttack } = gearStatDelta(picks);
  const str = character.str + stats.str;
  const int = character.int + stats.int;
  const dex = character.dex + stats.dex;

  const mainStat = G.classes[character.ctype].main_stat;
  const currentItemAttack = Math.max(
    5,
    getWornGear().reduce(
      (sum, [slot, item]) => sum + itemAttackOf(slot, item_info(item)),
      0,
    ),
  );
  const projectedItemAttack = Math.max(5, currentItemAttack + itemAttack);
  const attackScale =
    character.ctype === "priest" ? PRIEST_ATTACK_MULTIPLIER : 1;
  const attackGain =
    ((projectedItemAttack * (character[mainStat] + (stats[mainStat] ?? 0))) /
      20 -
      (currentItemAttack * character[mainStat]) / 20 +
      stats.attack) *
    attackScale;

  return {
    armor:
      character.armor +
      stats.armor +
      statDefense(str, STR_ARMOR_CAP) -
      statDefense(character.str, STR_ARMOR_CAP),
    resistance:
      character.resistance +
      stats.resistance +
      statDefense(int, INT_RESISTANCE_CAP) -
      statDefense(character.int, INT_RESISTANCE_CAP),
    apiercing: (character.apiercing ?? 0) + stats.apiercing,
    rpiercing: (character.rpiercing ?? 0) + stats.rpiercing,
    frequency:
      character.frequency +
      stats.frequency / 100 +
      dexFrequency(dex) -
      dexFrequency(character.dex) +
      stats.int / 1575,
    attack:
      ((character.attack + attackGain) *
        ((character.output ?? 100) + stats.output)) /
      (character.output ?? 100),
    heal: character.heal ? character.heal + attackGain : 0,
    firesistance: wornStat("firesistance") + stats.firesistance,
    int,
    crit: (character.crit ?? 0) + stats.crit,
    critdamage: (character.critdamage ?? 0) + stats.critdamage,
    lifesteal: (character.lifesteal ?? 0) + stats.lifesteal,
    manasteal: (character.manasteal ?? 0) + stats.manasteal,
    mp_cost: Math.max(
      1,
      character.mp_cost +
        stats.mp_cost +
        (character.damage_type === "physical"
          ? stats.apiercing
          : stats.rpiercing) /
          15 +
        Object.entries(MP_COST_PER_STAT).reduce(
          (sum, [stat, cost]) => sum + stats[stat] * cost,
          0,
        ),
    ),
    mp_reduction: Math.min(
      MAX_MP_REDUCTION,
      (character.mp_reduction ?? 0) + stats.mp_reduction,
    ),
  };
}

const MIN_DAMAGE_ROLL = 0.9;
const MANASTEAL_HORIZON_S = 10;

/** @returns {Object<string, Object>} slot → item_info of the worn gear */
function getWornGearInfos() {
  return Object.fromEntries(
    getGearSlots().map((slot) => [slot, item_info(character.slots[slot])]),
  );
}

const handWith = (picks, worn, slot) =>
  (slot in picks ? picks[slot] : worn[slot]) ?? {};

/** @returns {{attr0: number, attr1: number}} the ability summed over the gear with `picks` worn */
function gearAbilityWith(picks, ability, worn = getWornGearInfos()) {
  const total = { attr0: 0, attr1: 0 };
  for (const slot of Object.keys(worn)) {
    const info = slot in picks ? picks[slot] : worn[slot];
    if (info?.ability !== ability) continue;
    total.attr0 += info.attr0 ?? 0;
    total.attr1 += info.attr1 ?? 0;
  }
  return total;
}

const critMultiplier = (stats) => 2 + (stats.critdamage ?? 0) / 100;

const averageCritFactor = (stats) =>
  1 + (Math.min(stats.crit ?? 0, 100) / 100) * (critMultiplier(stats) - 1);

/** @returns {boolean} every player hit heals it: no crit, proc, splash, stack or damage amp lands */
const isRescueMob = (mob) => !!G.monsters[mob?.mtype]?.rescue;

/** @returns {number} chance a hit lands: our miss, the target's avoidance, and its evasion on physical hits */
function landChance(skill, stats, target) {
  const def = G.monsters[target.mtype] ?? {};
  const isPhysical =
    (G.skills[skill].damage_type ?? damageTypeOf(stats)) === "physical";
  return (
    (1 - Math.max(0, stats.miss ?? 0) / 100) *
    (1 - (target.avoidance ?? def.avoidance ?? 0) / 100) *
    (isPhysical ? 1 - (target.evasion ?? def.evasion ?? 0) / 100 : 1)
  );
}

/** @returns {boolean} whether this class can hold the weapon in that hand */
function fitsWeaponHand(info, slot) {
  if (info.type !== "weapon") return false;
  if (info.class && !info.class.includes(character.ctype)) return false;
  return info.wtype in (G.classes[character.ctype][slot] ?? {});
}

const BURN_PROC_JUMP_MS = 500;
let burnRivals = {
  id: undefined,
  since: 0,
  procs: 0,
  outsiderProcs: 0,
  owner: undefined,
  endsAt: 0,
};

/** @returns {{holdSeconds: number, refreshEverySeconds: number}} others' burn proc rates */
function burnRivalRates(target) {
  const now = Date.now();
  if (burnRivals.id !== target.id)
    burnRivals = {
      id: target.id,
      since: now,
      procs: 0,
      outsiderProcs: 0,
      owner: undefined,
      endsAt: 0,
    };

  const burn = target.s?.burned;
  if (burn && burn.f !== character.name) {
    const endsAt = now + (burn.ms ?? 0);
    if (
      burnRivals.owner &&
      (burn.f !== burnRivals.owner ||
        endsAt > burnRivals.endsAt + BURN_PROC_JUMP_MS)
    ) {
      burnRivals.procs++;
      if (!isOwnedCharacter(burn.f)) burnRivals.outsiderProcs++;
    }
    burnRivals.owner = burn.f;
    burnRivals.endsAt = endsAt;
  }

  const watchedSeconds = (now - burnRivals.since) / 1000;
  return {
    holdSeconds: burnRivals.outsiderProcs
      ? Math.min(BURN_SECONDS, watchedSeconds / burnRivals.outsiderProcs)
      : BURN_SECONDS,
    refreshEverySeconds: burnRivals.procs
      ? watchedSeconds / burnRivals.procs
      : Infinity,
  };
}

/**
 * @param {number} hit - damage before crit
 * @param {Object} stats - projected stats
 * @param {Object} target
 * @param {number} procsPerSecond
 * @param {{holdSeconds: number, refreshEverySeconds: number}} rivals
 * @returns {number} burn damage per second his procs earn; none on an immune target, which the server never burns
 */
function burnProcDps(hit, stats, target, procsPerSecond, rivals) {
  if (target.immune) return 0;
  const carryOver = (1 - (target.firesistance ?? 0) / 100) / 3;
  const coverage = 1 - Math.exp(-BURN_SECONDS * procsPerSecond);
  const steady = (hit * averageCritFactor(stats)) / (1 - carryOver * coverage);
  const burn = target.s?.burned;
  const old = burn?.intensity ?? 0;

  if (!burn || (burn.f === character.name && old <= steady))
    return steady * BURN_DPS_PER_INTENSITY * coverage;

  const crit = Math.min(stats.crit ?? 0, 100) / 100;
  const raisedBy = (roll) => Math.max(old, carryOver * old + roll);
  const raised =
    (1 - crit) * raisedBy(hit) + crit * raisedBy(hit * critMultiplier(stats));
  const secondsLeft = (burn.ms ?? 0) / 1000;
  const lapseChance = Math.exp(-secondsLeft / rivals.refreshEverySeconds);
  const earnedSeconds =
    target.cooperative && !isOwnedCharacter(burn.f)
      ? raised * rivals.holdSeconds
      : (raised - old) * BURN_SECONDS +
        old * Math.max(0, BURN_SECONDS - secondsLeft) * lapseChance;
  return (earnedSeconds * BURN_DPS_PER_INTENSITY * coverage) / BURN_SECONDS;
}

/** @returns {number} chance a cast refunds mp, per server consume_mp (no target for attacks) */
function restoreMpChance(restore, target) {
  if (!restore?.attr0) return 0;
  const mult = target && G.monsters[target.mtype]?.humanoid ? 5 : 1;
  const chance = restore.attr0 * mult;
  const capped = restore.attr1
    ? Math.max(chance - restore.attr1 * mult, Math.min(20, chance))
    : chance;
  return capped / 100;
}

/** @returns {number} average mp a cast takes */
function castMpCost(mp, stats, restore, target) {
  const chance = restoreMpChance(restore, target);
  return (
    (1 - chance) * mp * (1 - (stats.mp_reduction ?? 0) / 100) - chance * 2 * mp
  );
}

function fitsSlot(info, slot) {
  if (info.class && !info.class.includes(character.ctype)) return false;

  const classData = G.classes[character.ctype];
  if (slot === "mainhand")
    return info.type === "weapon" && info.wtype in (classData.mainhand ?? {});
  if (slot === "offhand") return info.type in (classData.offhand ?? {});
  return info.type === slot.replace(/\d+$/, "");
}

function getGearSlots(skipped) {
  return Object.keys(character.slots).filter(
    (slot) => !NON_GEAR_SLOT.test(slot) && !skipped?.test(slot),
  );
}

/** @returns {Object<string, Object[]>} item_info per owned copy, best first */
function getGearCopies(slots) {
  const copies = {};
  const addCopy = (item) => {
    const info = item && item_info(item);
    if (info) (copies[item.name] ??= []).push(info);
  };
  character.items.forEach(addCopy);
  for (const slot of slots) addCopy(character.slots[slot]);
  for (const list of Object.values(copies))
    list.sort((lhs, rhs) => (rhs.level ?? 0) - (lhs.level ?? 0));
  return copies;
}

/** @returns {Object[]} mobs on the party or idle */
function getFightMobs() {
  return Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" && (!mob.target || partyMems.includes(mob.target)),
  );
}

/** @returns {number} worst burn dps from the fight mobs */
function fightBurnDps(mobs, target) {
  return mobs.reduce((worst, mob) => {
    const burn = G.monsters[mob.mtype]?.abilities?.burn;
    if (!burn) return worst;

    const hit = mob.attack * mitigation(mob, target);
    const intensity = burnIntensityCap(
      hit,
      target.firesistance,
      burn.unlimited,
    );
    return Math.max(worst, intensity * BURN_DPS_PER_INTENSITY);
  }, 0);
}

/** @returns {Object|undefined} a mob about to fireball us */
function getImminentFireball() {
  return Object.values(parent.entities).find(
    (mob) =>
      mob.type === "monster" &&
      mob.s?.multi_burn &&
      mob.s.multi_burn.ms <= FIREBALL_GEAR_LEAD_MS &&
      distance(mob, character) < MULTI_BURN_RANGE,
  );
}

const MULTI_FREEZE_RANGE = 480;
const FROSTBALL_MIN_LEAD_MS = 100;

/** @returns {Object|undefined} the multi_freeze boss fought near us */
function getFrostballBoss() {
  return Object.values(parent.entities).find(
    (mob) =>
      mob.type === "monster" &&
      mob.target &&
      G.monsters[mob.mtype]?.abilities?.multi_freeze &&
      distance(mob, character) < MULTI_FREEZE_RANGE,
  );
}

/**
 * @param {Object} boss
 * @param {number} durationMs - the effect's length
 * @param {number} [flightMs] - frostball travel
 * @returns {boolean} whether to send the effect now
 */
function isFrostballDue(boss, durationMs, flightMs = 0) {
  const ability = boss.s?.multi_freeze;
  if (!ability) return true;
  if ((boss.s.stunned?.ms ?? 0) > ability.ms) return false;

  const { cooldown } = G.monsters[boss.mtype].abilities.multi_freeze;
  const leadMs = ability.ms + flightMs - character.ping / 2;
  return leadMs >= FROSTBALL_MIN_LEAD_MS && leadMs <= durationMs % cooldown;
}

/** @returns {number} one fireball's hit plus burn */
function fireballDamage(mob, target) {
  const hit =
    G.skills.fireball.damage *
    mitigation(mob, target, { damageType: G.skills.fireball.damage_type });
  const fireResist = (target.firesistance ?? 0) / 100;
  const current = character.s.burned?.intensity ?? 0;
  const intensity = Math.max(current, ((1 - fireResist) * current) / 3 + hit);
  return (
    hit + (1 - fireResist) * intensity * BURN_DPS_PER_INTENSITY * BURN_SECONDS
  );
}

/**
 * @param {string[]} slots
 * @param {(projected: Object, picks: Object<string, Object>) => number} score - lower is better
 * @param {number} minGain - share a challenger must beat the incumbent by
 * @param {Object<string, string>} [incumbents] - slot → item, the worn gear by default
 * @param {Object<string, Object>} [base] - slot → item_info already chosen outside `slots`
 * @returns {Object<string, string>} slot → item with the lowest `score`
 */
function pickGearByScore(
  slots,
  score,
  minGain,
  incumbents = Object.fromEntries(
    slots.map((slot) => [slot, character.slots[slot]?.name]),
  ),
  base = {},
) {
  const copies = getGearCopies(slots);
  const picks = { ...base };
  const scoreWith = (slot, info) => {
    const all = { ...picks, [slot]: info };
    return score({ ...character, ...projectStatsWith(all) }, all);
  };

  const gear = {};
  for (const slot of slots) {
    const ranked = Object.keys(copies)
      .filter((name) => copies[name].length && fitsSlot(copies[name][0], slot))
      .map((name) => ({ name, score: scoreWith(slot, copies[name][0]) }))
      .sort((lhs, rhs) => lhs.score - rhs.score);
    if (!ranked.length) continue;

    const incumbent = ranked.find(({ name }) => name === incumbents[slot]);
    const choice =
      incumbent && ranked[0].score >= incumbent.score * (1 - minGain)
        ? incumbent
        : ranked[0];

    gear[slot] = choice.name;
    picks[slot] = copies[choice.name].shift();
  }
  return gear;
}

/** @returns {Object<string, string>} slot → item with the most `stat` */
function pickStatGear(stat) {
  const slots = getGearSlots();
  const copies = getGearCopies(slots);
  const gear = {};
  for (const slot of slots) {
    const worn = character.slots[slot]?.name;
    const [best] = Object.keys(copies)
      .filter(
        (name) =>
          copies[name].length &&
          (copies[name][0][stat] ?? 0) > 0 &&
          fitsSlot(copies[name][0], slot),
      )
      .sort(
        (lhs, rhs) =>
          copies[rhs][0][stat] - copies[lhs][0][stat] ||
          (rhs === worn) - (lhs === worn),
      );
    if (!best) continue;

    gear[slot] = best;
    copies[best].shift();
  }
  return gear;
}

/**
 * @param {Object[]} mobs - mobs in reach
 * @returns {Object|undefined} the hardest-hitting unpoisoned mob on an ally, reflective ones left out
 */
function getNextPoisonTarget(mobs) {
  const allies = getAlliedNames();
  return mobs
    .filter(
      (mob) =>
        !mob.s.poisoned && !isReflective(mob) && allies.has(mob.target),
    )
    .sort((lhs, rhs) => rhs.attack - lhs.attack || rhs.hp - lhs.hp)[0];
}

/** @returns {number} what the poison gear in `picks` is expected to leave of a mob's frequency */
function poisonFrequencyScale(projected, picks, worn) {
  const { duration, frequencym } = G.conditions.poisoned;
  const chance = gearAbilityWith(picks, "poison", worn).attr0 / 100;
  const uptime =
    1 - Math.exp((-duration / 1000) * projected.frequency * chance);
  return 1 - uptime * (1 - frequencym);
}

/** Slot → item the last tank pick chose, the incumbent of the next one */
let lastTankPick = {};

/** @returns {Object<string, string>} slot → tank item */
function pickTankGear() {
  const slots = getGearSlots(TANK_GEAR_SKIPPED_SLOT);
  const party = getAlliedNames();
  const { warriorHeld } = getFarm();
  const mobs = Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" &&
      party.has(mob.target) &&
      !(
        mob.target === WARRIOR &&
        character.name !== WARRIOR &&
        warriorHeld.includes(mob.mtype)
      ),
  );
  if (!mobs.length) {
    return Object.fromEntries(
      slots
        .filter((slot) => {
          const name = lastTankPick[slot];
          return (
            name &&
            (character.slots[slot]?.name === name || locate_item(name) !== -1)
          );
        })
        .map((slot) => [slot, lastTankPick[slot]]),
    );
  }

  const isHealer = character.ctype === "priest";
  const worn = getWornGearInfos();
  const poisonTarget = get_targeted_monster()?.cooperative
    ? undefined
    : getNextPoisonTarget(
        mobs.filter(
          (mob) =>
            distance(mob, character) <= character.range + character.xrange,
        ),
      );
  const incomingDamage = (projected, picks) =>
    mobs.reduce(
      (sum, mob) =>
        sum +
        calculateDamage(mob, projected) *
          (mob === poisonTarget
            ? poisonFrequencyScale(projected, picks, worn)
            : 1),
      0,
    ) + fightBurnDps(mobs, projected);
  const score = (projected, picks) => {
    const damage = incomingDamage(projected, picks);
    if (!isHealer) return damage;

    const heal =
      (projected.heal || projected.attack) *
      projected.frequency *
      healMitigation(projected, projected);
    return heal > 0 ? damage / heal : Infinity;
  };
  lastTankPick = {
    ...pickGearByScore(
      slots.filter((slot) => slot !== "orb"),
      score,
      TANK_GEAR_SWAP_MIN_GAIN,
      lastTankPick,
    ),
    ...pickGearByScore(["orb"], incomingDamage, 0, {
      orb: lastTankPick.orb ?? "test_orb",
    }),
  };
  return lastTankPick;
}

/** Share a heal-gear swap must cut the score by */
const HEAL_GEAR_SWAP_MIN_GAIN = 0.01;

/**
 * Gear spending the least mp and time per hp healed on us and the allies in sight.
 * @param {Object<string, string>} [defaults] - slot → item a tie keeps, else the worn one
 * @returns {Object<string, string>} slot → heal item
 */
function pickHealGear(defaults = {}) {
  const slots = getGearSlots(TANK_GEAR_SKIPPED_SLOT);
  const allies = Array.from(getAlliedNames(), get_player).filter(
    (player) => player && player !== character,
  );
  const score = (projected) => {
    const healees = [projected, ...allies];
    const heal =
      healees.reduce(
        (sum, healee) =>
          sum + projected.heal * healMitigation(projected, healee),
        0,
      ) / healees.length;
    const healPerSecond = heal * projected.frequency;
    const mpPerHeal = projected.mp_cost * (1 - projected.mp_reduction / 100);
    return healPerSecond > 0 ? mpPerHeal / healPerSecond : Infinity;
  };
  return pickGearByScore(
    slots,
    score,
    HEAL_GEAR_SWAP_MIN_GAIN,
    Object.fromEntries(
      slots.map((slot) => [
        slot,
        defaults[slot] ?? character.slots[slot]?.name,
      ]),
    ),
  );
}

/** @returns {Object<string, string>} slot → item taking the least fireball damage */
function pickFireballGear(mob) {
  return pickGearByScore(
    getGearSlots(TANK_GEAR_SKIPPED_SLOT),
    (projected) => fireballDamage(mob, projected),
    0,
  );
}

/**
 * Owned items passing `matches`, best first — the bag plus whatever is
 * equipped, whose `num` is -1 since it has no inventory slot.
 * @param {(entry: {num: number, name: string, info: Object}) => boolean} matches
 * @param {(entry: Object) => number} [score] - ranking, attack by default
 * @returns {{num: number, name: string, info: Object, score: number}[]}
 */
function findOwnedItems(matches, score = (entry) => entry.info.attack ?? 0) {
  const entries = character.items.map((item, num) =>
    item ? { num, name: item.name, info: item_info(item) } : null,
  );

  for (const slot of Object.values(character.slots)) {
    if (slot) entries.push({ num: -1, name: slot.name, info: item_info(slot) });
  }

  return entries
    .filter((entry) => entry && matches(entry))
    .map((entry) => ({ ...entry, score: score(entry) }))
    .sort((lhs, rhs) => rhs.score - lhs.score);
}

/**
 * item_info for an item we actually carry, at the level we carry it.
 * @param {string} id - item name
 * @returns {Object|undefined} the info, or undefined when not owned
 */
function getOwnedItemInfo(id) {
  return findOwnedItems((entry) => entry.name === id)[0]?.info;
}

/** @returns {{modifier: Object, doublehand: boolean}} */
function classWeaponModifier(info) {
  const classData = G.classes[character.ctype];
  const doublehand = classData.doublehand?.[info?.wtype];
  return {
    modifier: doublehand ?? classData.mainhand?.[info?.wtype] ?? {},
    doublehand: !!doublehand,
  };
}

/** @returns {boolean} whether this class can hold `info` in its mainhand */
function fitsMainhand(info) {
  if (info?.type !== "weapon") return false;
  if (info.class && !info.class.includes(character.ctype)) return false;
  const classData = G.classes[character.ctype];
  return (
    info.wtype in (classData.mainhand ?? {}) ||
    info.wtype in (classData.doublehand ?? {})
  );
}

/** @returns {number} the weapon's piercing for this class */
function weaponPiercing(info) {
  const [, pierce] = mitigationStats(G.classes[character.ctype].damage_type);
  return (info?.[pierce] ?? 0) + getRelevantPiercing(info?.wtype);
}

const MP_POTIONS = ["mpot1", "mpot0"];

/** @returns {number} mp per second our potions, or regen without one, restore */
function getMpIncome() {
  const potion = MP_POTIONS.find((name) => locate_item(name) !== -1);
  const mp = potion
    ? G.items[potion].gives.find(([stat]) => stat === "mp")?.[1] ?? 0
    : G.skills.regen_mp.output;
  const cooldownMs =
    G.skills.use_mp.cooldown *
    (potion ? 1 : G.skills.regen_mp.cooldown_multiplier);

  return mp / (cooldownMs / 1000);
}

/** @returns {number} the item's explosion or blast */
function splashOf(info) {
  return info?.explosion || info?.blast || 0;
}

/**
 * Intensity a burn settles at under repeated procs of the same hit.
 * @param {number} hit - mitigated damage of the hit that lights it
 * @param {number} [fireResist] - the burned target's firesistance
 * @param {boolean} [unlimited] - the burn ability carries `unlimited`
 * @returns {number}
 */
function burnIntensityCap(hit, fireResist = 0, unlimited = false) {
  const carryOver = (1 - fireResist / 100) / (unlimited ? 1.5 : 3);
  return hit / (1 - carryOver);
}

function explosionScore(
  itemInfo,
  targets,
  clusterOf = numberOfMonsterAroundTarget,
) {
  if (!itemInfo || !targets?.length) return 0;

  const attack = effectiveAttackWith(itemInfo);
  const explosion =
    (character.explosion || character.blast || 0) +
    (itemInfo.explosion_delta ?? 0);
  const radius = explosion / BLAST_DIVISOR || BLAST_RADIUS;
  // Splashed mobs assumed as armored as the one we shoot
  const [splashDefense] = mitigationStats(damageTypeOf(character));
  // Expected damage with this bow's crit over the one we hold: a crit doubles
  // the hit, so each point of crit chance is worth one extra point of damage
  const crit = character.crit ?? 0;
  const critRate =
    (1 + (crit + (itemInfo.crit_delta ?? 0)) / 100) / (1 + crit / 100);

  const burnChance =
    itemInfo.ability === "burn"
      ? ((itemInfo.attr0 ?? 0) *
          (G.maps[character.map]?.burn_multiplier ?? 1)) /
        100
      : 0;

  const score = targets.reduce((accumulator, mob) => {
    const cluster = clusterOf(mob, radius);

    // Burn lands on every mob we shoot, never on the ones the splash catches
    const fireResist = mob.firesistance ?? 0;
    const burn = burnChance
      ? ((100 - fireResist) / 100) *
        burnIntensityCap(
          mitigation(character, mob) * attack * 0.9,
          fireResist,
        ) *
        burnChance
      : 0;

    const hit = attack * mitigation(character, mob);
    const splashHit =
      (hit * damage_multiplier(mob[splashDefense] ?? 0) * explosion) / 100;

    return accumulator + hit + splashHit * Math.max(0, cluster - 1) + burn;
  }, 0);

  return score * critRate;
}

/**
 * @param {Object} member
 * @param {Object} mob - the member's main target
 * @returns {number} what the member's splash around the mob adds, as a share of the main hit
 */
function splashShareAround(member, mob) {
  const damageType = damageTypeOf(member);
  const { explosion, blast } = getCharacterInfo(member.name) ?? {};
  const intensity = damageType === "physical" ? explosion : blast;
  if (!intensity) return 0;

  const [defense] = mitigationStats(damageType);
  return Object.values(parent.entities)
    .filter(
      (other) =>
        other.type === "monster" &&
        other !== mob &&
        !other.dead &&
        !other["1hp"] &&
        distance(other, mob) < intensity / BLAST_DIVISOR,
    )
    .reduce(
      (share, other) =>
        share + (damage_multiplier(other[defense] ?? 0) * intensity) / 100,
      0,
    );
}

/**
 * @param {Object} mob
 * @returns {number} dps our party members targeting the mob put through it, splash included
 */
function partyDpsThrough(mob) {
  return partyMems
    .map((name) => (name === character.name ? character : get_player(name)))
    .filter((member) => member && !member.rip && member.target === mob.id)
    .reduce(
      (total, member) =>
        total +
        calculateDamage(member, mob, false) *
          (1 + splashShareAround(member, mob)),
      0,
    );
}

/** @returns {boolean} whether the mob belongs to a `grow` spawn group */
function isGrowMob(mob) {
  return typeof getGrowthGroupOf === "function" && !!getGrowthGroupOf(mob);
}

/** @returns {boolean} whether the target is a ghost with no heal landed or in the air */
function isUnhealedGhost(target) {
  return (
    target?.mtype === "ghost" &&
    !target.s?.healed &&
    !projectileManager?.hasIncoming(target.id, "heal")
  );
}

function calculateBestItems(characterClass = character.ctype) {
  switch (characterClass) {
    case "mage":
      return calculateMageItems();
    case "warrior":
      return calculateWarriorItems();
    case "ranger":
      return calculateRangerItems(get_target());
    case "priest":
      return calculatePriestItems(get_target());
    case "merchant":
      return calculateMerchantEquipments();
    default:
      return {};
  }
}

// Equipping Items
function findMaxLevelItem(id, offset = 0) {
  const matches = character.items
    .map((_, slot) => {
      const item = getServerItem(slot);
      return item?.name === id ? { ...item, slot } : null;
    })
    .filter(Boolean)
    .sort(
      (lhs, rhs) => (rhs.level ?? 0) - (lhs.level ?? 0) || rhs.slot - lhs.slot,
    );

  return matches[offset]?.slot ?? -1;
}

/** An ordinary equipBatch is sent and unanswered */
let isGearBatchInFlight = false;

/** @type {Object<string, {slots: string[], until: number, penaltyMs: number}>} slots a swap holds, by owner */
const equipLeases = {};

/**
 * Keeps the gear loop off `slots` until the owner drops the lease or it expires.
 * @param {string} owner
 * @param {string[]} slots
 * @param {number} ms - expiry, should the owner never drop it
 * @param {number} [penaltyMs] - penalty_cd the owner still has to spend
 */
function takeEquipLease(owner, slots, ms, penaltyMs = 0) {
  equipLeases[owner] = { slots, until: Date.now() + ms, penaltyMs };
}

/** @param {string} owner */
function dropEquipLease(owner) {
  delete equipLeases[owner];
}

/** @returns {{slots: string[], until: number, penaltyMs: number}[]} the leases still held */
function getEquipLeases() {
  const now = Date.now();
  for (const owner of Object.keys(equipLeases))
    if (equipLeases[owner].until <= now) delete equipLeases[owner];
  return Object.values(equipLeases);
}

/** @returns {boolean} whether a swap holds the slot */
function isSlotLeased(slot) {
  return getEquipLeases().some(({ slots }) => slots.includes(slot));
}

/** @returns {boolean} whether any of the slots is leased or has an equip unanswered */
function isAnySlotBusy(slots) {
  return slots.some((slot) => slot in inFlightSlots || isSlotLeased(slot));
}

/** @returns {number} penalty_cd the lease holders still have to spend */
function leasedPenaltyMs() {
  return getEquipLeases().reduce((sum, { penaltyMs }) => sum + penaltyMs, 0);
}

/** @returns {boolean} whether a gear batch is unanswered or a swap holds a slot */
function isEquipBusy() {
  return isGearBatchInFlight || getEquipLeases().length > 0;
}

/** @type {{set: string, since: number, lastAt: number}|null} the swap the penalty budget keeps holding back */
let equipHold = null;

/**
 * Whether a ready attack is about to go out, or was sent and awaits its reply.
 * mainLoop never attacks during a controlled smart move.
 * @param {Object} [target]
 * @returns {boolean}
 */
function isShotPending(target = get_target()) {
  const isMovingControlled =
    (smart.moving || isAdvanceSmartMoving) && !smartmoveDebug;

  return (
    !isMovingControlled &&
    !!target &&
    !target.rip &&
    !target.dead &&
    is_in_range(target, "attack") &&
    shouldAttack(target)
  );
}

// withTimeout in the callers only bounds the wait — the equip promise it raced
// stays pending. Without a bound here, one unanswered equip latches the gear
// loop forever and silently ends all gear changes until a restart.
const EQUIP_TIMEOUT_MS = 1000;

/** @type {Object<string, {item: (Object|null), previous: (Object|null), num: number}>} unanswered equips by slot */
const inFlightSlots = {};

/** penalty_cd sent but not echoed back yet */
let unansweredPenaltyMs = 0;

/**
 * @param {string} slot
 * @returns {Object|null|undefined} the item the server holds there
 */
const getServerSlot = (slot) =>
  slot in inFlightSlots ? inFlightSlots[slot].item : character.slots[slot];

/**
 * @param {number} num - inventory slot
 * @returns {Object|null|undefined} the item the server holds there
 */
function getServerItem(num) {
  if (num < 0) return undefined;
  const landing = Object.values(inFlightSlots).find(
    (entry) => entry.num === num,
  );
  return landing ? landing.previous : character.items[num];
}

let predictedPenaltyUntil = 0;

/** @param {number} penaltyMs - penalty_cd just sent */
function publishPenalty(penaltyMs) {
  if (!penaltyMs) return;
  predictedPenaltyUntil =
    Math.max(predictedPenaltyUntil, Date.now() + character.ping / 2) +
    penaltyMs;
  publishCharacterInfo({ penaltyUntil: predictedPenaltyUntil });
}

/**
 * @param {Promise} promise - the equip, unequip or shift
 * @param {Object<string, Object>} entries - slot -> inFlightSlots entry
 * @param {number} penaltyMs - penalty_cd it adds
 * @returns {Promise} the same promise
 */
function trackInFlight(promise, entries, penaltyMs) {
  Object.assign(inFlightSlots, entries);
  unansweredPenaltyMs += penaltyMs;
  publishPenalty(penaltyMs);

  let isCleared = false;
  const clear = () => {
    if (isCleared) return;
    isCleared = true;
    unansweredPenaltyMs -= penaltyMs;
    for (const [slot, entry] of Object.entries(entries))
      if (inFlightSlots[slot] === entry) delete inFlightSlots[slot];
  };
  Promise.resolve(promise).then(clear, clear);
  setTimeout(clear, EQUIP_TIMEOUT_MS);
  return promise;
}

/**
 * @param {{num: number, slot: string}[]} itemSlots
 * @returns {Promise} the tracked equip
 */
function sendEquips(itemSlots) {
  const entries = {};
  for (const { num, slot } of itemSlots)
    entries[slot] = {
      item: getServerItem(num) ?? null,
      previous: getServerSlot(slot) ?? null,
      num,
    };

  const promise =
    itemSlots.length === 1
      ? equip(itemSlots[0].num, itemSlots[0].slot)
      : equip_batch(itemSlots);
  return trackInFlight(promise, entries, itemSlots.length * EQUIP_PENALTY_MS);
}

/** @returns {boolean} whether a two-handed mainhand can go on: no offhand, or a free slot to take it off into */
function canWieldTwoHanded() {
  return (
    !getServerSlot("offhand") ||
    character.items.findIndex((_, i) => !getServerItem(i)) >= 0
  );
}

/**
 * @param {string} slot
 * @returns {Promise} the tracked unequip
 */
function sendUnequip(slot) {
  const num = character.items.findIndex((_, i) => !getServerItem(i));
  if (num < 0) return unequip(slot);

  const entry = { item: null, previous: getServerSlot(slot) ?? null, num };
  return trackInFlight(unequip(slot), { [slot]: entry }, 0);
}

/**
 * @param {Object} suggestedItems - slot -> item name
 * @param {Object} [options]
 * @param {boolean} [options.preventPenaltizeNextAttack=true] - false skips the penalty_cd bail and slicing
 * @param {boolean} [options.preventKeySnatch=true] - false is a lease holder's own equip: leased slots included, no wait for the gear batch in flight
 */
async function equipBatch(suggestedItems, options = {}) {
  const { preventPenaltizeNextAttack = true, preventKeySnatch = true } =
    options;

  // An equip cancels the town channel
  if (character.c.town) return false;

  if (preventKeySnatch && isGearBatchInFlight) return false;

  if (
    preventPenaltizeNextAttack &&
    (character.cc > 130 || character.s.penalty_cd || isLooting)
  )
    return false;

  if (preventKeySnatch) {
    // A two-handed mainhand would unequip a leased offhand
    const isHandLeased = isSlotLeased("mainhand") || isSlotLeased("offhand");
    for (const slot of Object.keys(suggestedItems))
      if (
        isSlotLeased(slot) ||
        (isHandLeased && (slot === "mainhand" || slot === "offhand"))
      )
        delete suggestedItems[slot];
    isGearBatchInFlight = true;
  }

  try {
    const promises = buildEquipPromises(suggestedItems, {
      preventPenaltizeNextAttack,
      reservedPenaltyMs: preventKeySnatch ? leasedPenaltyMs() : 0,
    });
    if (!promises.length) return false;

    return await withTimeout(Promise.allSettled(promises), EQUIP_TIMEOUT_MS);
  } finally {
    if (preventKeySnatch) isGearBatchInFlight = false;
  }
}

/**
 * Penalty_cd we can spend before the next attack comes off cooldown.
 * @param {number} [reservedPenaltyMs] - already promised to lease holders
 * @returns {number}
 */
function getPenaltyBudgetMs(reservedPenaltyMs = 0) {
  const attackPeriod = 1000 / character.frequency;
  const msToNextAttack = ms_to_next_skill("attack");
  const timeToNextAttack =
    msToNextAttack > 0 ? msToNextAttack : isShotPending() ? 0 : attackPeriod;
  const currentPenalty =
    (character.s.penalty_cd?.ms ?? 0) + unansweredPenaltyMs;
  const equipLatency = Math.min(character.ping / 2, 100);
  return timeToNextAttack - currentPenalty - equipLatency - reservedPenaltyMs;
}

/**
 * Fires off the equips a suggestion asks for, within the penalty_cd budget.
 * @param {Object} suggestedItems - slot -> item name
 * @param {Object} options - resolved equipBatch options
 * @returns {Promise[]} the in-flight equip promises
 */
function buildEquipPromises(suggestedItems, options) {
  const { preventPenaltizeNextAttack, reservedPenaltyMs = 0 } = options;
  const promises = [];
  const currentBooster = findInvBooster();

  const attackPeriod = 1000 / character.frequency;
  let penaltyBudget = getPenaltyBudgetMs(reservedPenaltyMs);

  let targetBooster = null;
  if ((!isLooting || !preventPenaltizeNextAttack) && currentBooster) {
    if (suggestedItems.booster) {
      if (currentBooster !== suggestedItems.booster)
        targetBooster = suggestedItems.booster;
    } else if (currentBooster !== "luckbooster" && shouldWearLuckGear()) {
      targetBooster = "luckbooster";
    } else if (currentBooster !== "xpbooster" && !shouldWearLuckGear()) {
      targetBooster = "xpbooster";
    }
  }

  // Only the same wanted set can starve; a hold not seen for a whole attack
  // period was dropped
  const now = Date.now();
  const wantedSet = JSON.stringify({
    ...suggestedItems,
    booster: targetBooster ?? currentBooster,
  });
  const heldSince =
    equipHold?.set === wantedSet && now - equipHold.lastAt <= attackPeriod
      ? equipHold.since
      : null;
  const isStarved =
    heldSince !== null &&
    now - heldSince > EQUIP_STARVE_ATTACK_PERIODS * attackPeriod;
  const isBudgeted = preventPenaltizeNextAttack && !isStarved;
  let isHoldingBack = false;

  // Shifting a booster costs more penalty than a regular equip — only pay for
  // it when there's room in the budget, or the swap is forced or starved
  if (targetBooster) {
    if (!isBudgeted || penaltyBudget >= SHIFT_PENALTY_MS) {
      promises.push(
        trackInFlight(
          shift(locate_item(currentBooster), targetBooster),
          {},
          SHIFT_PENALTY_MS,
        ),
      );
      penaltyBudget -= SHIFT_PENALTY_MS;
    } else {
      isHoldingBack = true;
    }
  }
  delete suggestedItems.booster;

  const suggestedMainhandWtype = item_info({
    name: suggestedItems["mainhand"],
  })?.wtype;
  const isSuggestedTwoHanded =
    !!suggestedItems["mainhand"] &&
    !!G.classes[character.ctype].doublehand?.[suggestedMainhandWtype];
  if (isSuggestedTwoHanded && !canWieldTwoHanded()) {
    delete suggestedItems.mainhand;
  } else if (isSuggestedTwoHanded && getServerSlot("offhand")) {
    promises.push(sendUnequip("offhand"));
  }

  // The higher copy of a weapon in both hands goes in the mainhand: the offhand's
  // comes off to the bag, then the loop below equips both hands from it
  const heldMainhand = getServerSlot("mainhand");
  const heldOffhand = getServerSlot("offhand");
  const bothHands = suggestedItems.mainhand;
  const mainhandBest = Math.max(
    heldMainhand?.name === bothHands ? heldMainhand.level ?? 0 : -1,
    getServerItem(findMaxLevelItem(bothHands))?.level ?? -1,
  );
  if (
    bothHands &&
    suggestedItems.offhand === bothHands &&
    heldOffhand?.name === bothHands &&
    (heldOffhand.level ?? 0) > mainhandBest &&
    !isSlotLeased("offhand") &&
    character.items.some((_, num) => !getServerItem(num))
  )
    promises.push(sendUnequip("offhand"));

  const usedCounts = {};
  const wantedEquips = [];
  for (const slot of Object.keys(suggestedItems).sort(
    (lhs, rhs) => (rhs === "mainhand") - (lhs === "mainhand"),
  )) {
    const wanted = suggestedItems[slot];
    if (!wanted) continue;
    const current = getServerSlot(slot);
    const count = usedCounts[wanted] ?? 0;
    const num = findMaxLevelItem(wanted, count);
    if (
      num < 0 ||
      (wanted === current?.name &&
        !((getServerItem(num)?.level ?? 0) > (current.level ?? 0)))
    )
      continue;
    usedCounts[wanted] = count + 1;
    wantedEquips.push({ slot, num });
  }

  // The server refuses an offhand under a two-handed mainhand
  const mainhandEquip = wantedEquips.find(({ slot }) => slot === "mainhand");
  const nextMainhand = mainhandEquip
    ? getServerItem(mainhandEquip.num)
    : getServerSlot("mainhand");
  const isNextTwoHanded =
    !!G.classes[character.ctype].doublehand?.[
      G.items[nextMainhand?.name]?.wtype
    ];
  const itemSlots = wantedEquips
    .filter(({ slot }) => slot !== "offhand" || !isNextTwoHanded)
    .sort((lhs, rhs) => (rhs.slot === "mainhand") - (lhs.slot === "mainhand"));

  // Slice items to prevent penalty_cd from affecting attack cooldown
  const maxItemsToEquip = Math.max(
    0,
    Math.floor(penaltyBudget / EQUIP_PENALTY_MS),
  );

  if (itemSlots.length > maxItemsToEquip && isBudgeted) {
    itemSlots.splice(maxItemsToEquip);
    isHoldingBack = true;
  }

  equipHold = isHoldingBack
    ? { set: wantedSet, since: heldSince ?? now, lastAt: now }
    : null;

  if (itemSlots.length) promises.push(sendEquips(itemSlots));

  return promises;
}

const IMPACT_SWAP_FALLBACK_DELAY_MS = 150; // used when no projectile speed can be resolved
const IMPACT_SWAP_MIN_HOLD_MS = 40; // dwell after the swap-ins land, even if the ETA is spent

/**
 * ETA (ms) of the character's attack projectile against the target
 * @param {Object} target - the entity the attack was fired at
 * @param {Object} [weapon] - item_info of the weapon fired
 * @returns {number} delay in ms (>= 0)
 */
function projectileEtaMs(target, weapon = item_info(character.slots.mainhand)) {
  const projectileKey =
    weapon?.projectile || G.classes[character.ctype].projectile;
  const projectileSpeed = G.projectiles[projectileKey]?.speed;

  if (!projectileSpeed || !target) return IMPACT_SWAP_FALLBACK_DELAY_MS;

  return Math.max(
    20,
    (simple_distance(character, target) / projectileSpeed) * 1000 + 7,
  );
}

/** @param {Object} [item] - an item, or just `{name}` */
function hasLuck(item) {
  return (item_info(item)?.luck ?? 0) > 0;
}

/**
 * @param {string[]} names - weapons a swap may ride on
 * @returns {boolean} whether a weapon is held and every held weapon is one of `names`
 */
function isHoldingOnly(names) {
  const held = [getServerSlot("mainhand"), getServerSlot("offhand")].filter(
    Boolean,
  );
  return held.length > 0 && held.every(({ name }) => names.includes(name));
}

const KILL_BONUS_STATS = ["luck", "xp", "gold"];

/** @param {Object} [item] - an item, or just `{name}`; a piece of a worn set whose bonus gives luck/xp/gold counts */
function hasKillBonus(item) {
  const info = item_info(item);
  if (KILL_BONUS_STATS.some((stat) => (info?.[stat] ?? 0) > 0)) return true;

  const set = G.sets[G.items[item?.name]?.set];
  if (!set) return false;
  const worn = Object.values(character.slots).filter(
    (slotItem) => slotItem && set.items.includes(slotItem.name),
  ).length;
  return Object.entries(set).some(
    ([pieces, bonus]) =>
      Number(pieces) <= worn &&
      KILL_BONUS_STATS.some((stat) => (bonus?.[stat] ?? 0) > 0),
  );
}

const IMPACT_SWAP_LEASE = "impact";
const IMPACT_SWAP_MIN_CYCLE_MS = 250;

/** @returns {boolean} whether an impact swap may ride this shot at all */
function canSwapUntilImpact() {
  return (
    character.ping < 1000 &&
    !isCleaving &&
    !equipLeases[IMPACT_SWAP_LEASE] &&
    1000 / character.frequency > IMPACT_SWAP_MIN_CYCLE_MS + character.ping &&
    character.cc < 100
  );
}

/**
 * @param {number} slots - swap-ins
 * @param {number} freed - slots unequipped for them
 * @param {number} cycleMs - the shot's cooldown
 * @returns {boolean} whether swapping in and back clears its penalty_cd before the next attack
 */
function impactSwapFits(slots, freed, cycleMs) {
  return (
    Math.max(
      slots * EQUIP_PENALTY_MS,
      character.ping + IMPACT_SWAP_MIN_HOLD_MS,
    ) +
      character.ping +
      (slots + freed) * EQUIP_PENALTY_MS <=
    cycleMs
  );
}

/** @returns {number} slots an impact swap can carry on a plain shot */
function impactSwapRoom() {
  const cycleMs = 1000 / character.frequency;
  if (
    character.ping >= 1000 ||
    cycleMs <= IMPACT_SWAP_MIN_CYCLE_MS + character.ping
  )
    return 0;

  let slots = 0;
  while (impactSwapFits(slots + 1, 0, cycleMs)) slots++;
  return slots;
}

/**
 * Holds `equips` from when they land until the attack's hit does, where the
 * server reads piercing a second time and rolls sugarrush and frenzy.
 * @param {Object} targetToAttack - the entity being attacked
 * @param {{num: number, slot: string}[]} equips - the swap-ins
 * @param {Object} [options]
 * @param {string} [options.freeSlot] - slot to unequip before the swap-ins
 * @param {Function} [options.restore] - re-equips the real gear after the hold; defaults to what the slots held
 * @param {number} [options.holdLimitMs] - latest swap back, from now; defaults to what still clears the penalty before the next attack
 * @param {number} [options.cycleMs] - the shot's cooldown
 * @param {number} [options.etaMs] - when the last hit held for lands; defaults to the target's
 * @param {string[]} [options.ownedSlots] - slots the caller is swapping itself, not busy to this swap
 * @returns {Promise|undefined} the swap promise, or undefined if not swapping
 */
function swapUntilImpact(
  targetToAttack,
  equips,
  {
    freeSlot,
    restore,
    holdLimitMs,
    cycleMs = 1000 / character.frequency,
    etaMs = projectileEtaMs(targetToAttack),
    ownedSlots = [],
  } = {},
) {
  // Luck, xp and gold are read at the kill, which is the impact
  const swappedSlots = [...equips.map(({ slot }) => slot), freeSlot].filter(
    Boolean,
  );
  if (
    swappedSlots.some((slot) => hasKillBonus(getServerSlot(slot))) ||
    isAnySlotBusy(swappedSlots.filter((slot) => !ownedSlots.includes(slot)))
  )
    return;

  const freed = freeSlot ? 1 : 0;
  const restorePenaltyMs = (equips.length + freed) * EQUIP_PENALTY_MS;
  if (!impactSwapFits(equips.length, freed, cycleMs)) return;

  // One-way trip for an equip to take effect server-side
  const equipLatencyMs = character.ping / 2;

  if (etaMs <= equipLatencyMs) return;

  const previous = Object.fromEntries(
    swappedSlots.map((slot) => [slot, getServerSlot(slot)?.name]),
  );
  const putBack =
    restore ??
    (() =>
      equipBatch(previous, {
        preventPenaltizeNextAttack: false,
        preventKeySnatch: false,
      }));

  // The projectile spawns one one-way trip after the attack is sent
  const swapBackAt = Date.now() + etaMs + equipLatencyMs;
  const swapBackInMs =
    holdLimitMs ?? cycleMs - character.ping - restorePenaltyMs;
  const swapBackDeadline = Date.now() + swapBackInMs;

  takeEquipLease(
    IMPACT_SWAP_LEASE,
    swappedSlots,
    Math.max(swapBackInMs, 0) + EQUIP_TIMEOUT_MS,
    restorePenaltyMs,
  );

  if (freeSlot) sendUnequip(freeSlot);
  const swapEquip = sendEquips(equips);

  // Hold the swap-ins until the hit lands, then release
  const holdUntilSwapBack = () =>
    new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.min(
          Math.max(IMPACT_SWAP_MIN_HOLD_MS, swapBackAt - Date.now()),
          Math.max(0, swapBackDeadline - Date.now()),
        ),
      ),
    );

  return Promise.allSettled([
    swapEquip,
    swapEquip.then(holdUntilSwapBack, () => undefined).then(putBack),
  ]).finally(() => dropEquipLease(IMPACT_SWAP_LEASE));
}

const PIERCING_SWAP_MIN_GAIN = 20;

/**
 * @param {Object<string, string>} wantedGear - slot → item name
 * @returns {number} slots whose wanted gear is in the bag, not on the server yet
 */
function countWaitingGear(wantedGear) {
  return Object.entries(wantedGear).filter(
    ([slot, wanted]) =>
      wanted &&
      wanted !== getServerSlot(slot)?.name &&
      findMaxLevelItem(wanted) !== -1,
  ).length;
}

/**
 * @param {boolean} [isEnergizing] - self-energize sent with this shot
 * @returns {number} the cooldown of the shot just sent
 */
function shotCycleMs(isEnergizing = false) {
  const { frequency, duration } = G.conditions.energized;
  const boost = (frequency / 100) * conditionFrequencyScale(character);
  const energized = character.s.energized;
  const plainFrequency = character.frequency - (energized ? boost : 0);
  const energizedCycleMs = 1000 / (plainFrequency + boost);
  const buffLeftMs = isEnergizing ? duration : energized?.ms ?? 0;
  return buffLeftMs >= energizedCycleMs
    ? energizedCycleMs
    : 1000 / plainFrequency;
}

/** Abilities the server rolls off the gear worn when the hit lands → the condition they give */
const IMPACT_PROCS = { sugarrush: "sugarrush", frenzy: "frenzied" };

/** Share of a shot a swap-in must be worth to ride */
const IMPACT_SWAP_MIN_VALUE = 0.01;

/** @returns {number} shots a proc of the ability is worth: the frequency it adds over its duration */
function impactProcShots(ability) {
  const name = IMPACT_PROCS[ability];
  const condition = G.conditions[name];
  if (!condition || character.s[name]) return 0;

  return (
    ((condition.frequency ?? 0) / 100) *
    conditionFrequencyScale(character) *
    ((condition.duration ?? 0) / 1000)
  );
}

/**
 * @param {number} attr0 - frenzy chance per hit, in percent
 * @param {number} procRate - hits per second that roll it
 * @returns {number} frequency frenzy adds on average while the gear stays on
 */
function frenzyFrequency(attr0, procRate) {
  const { frequency = 0, duration = 0 } = G.conditions.frenzied ?? {};
  const uptime = 1 - Math.exp((-duration / 1000) * procRate * (attr0 / 100));
  return (frequency / 100) * conditionFrequencyScale(character) * uptime;
}

/**
 * @param {Object<string, Object>} picks - slot → item_info
 * @param {number} procRate - hits per second that roll it
 * @param {Object<string, Object>} [worn]
 * @returns {number} frequency the frenzy gear in `picks` adds, 0 while an impact swap can carry it instead
 */
function wornFrenzyFrequency(picks, procRate, worn) {
  if (impactSwapRoom() > 0) return 0;

  const { attr0 } = gearAbilityWith(picks, "frenzy", worn);
  return attr0 ? frenzyFrequency(attr0, procRate) : 0;
}

/**
 * @param {string} fallback - the amulet worn otherwise
 * @param {number} [rolls] - hits per attack that roll frenzy
 * @returns {string} the frenzy amulet when no impact swap can carry it and it out-damages `fallback`
 */
function pickAmuletWithFrenzy(fallback, rolls = 1) {
  if (impactSwapRoom() > 0) return fallback;

  const copies = getGearCopies(["amulet"]);
  const [frenzyName] = Object.keys(copies)
    .filter(
      (name) =>
        copies[name][0].ability === "frenzy" &&
        fitsSlot(copies[name][0], "amulet"),
    )
    .sort((lhs, rhs) => copies[rhs][0].attr0 - copies[lhs][0].attr0);
  if (!frenzyName) return fallback;

  const damageWith = (info) => {
    if (!info) return 0;
    const projected = projectStatsWith({ amulet: info });
    const frenzy =
      info.ability === "frenzy"
        ? frenzyFrequency(info.attr0 ?? 0, projected.frequency * rolls)
        : 0;
    return projected.attack * (projected.frequency + frenzy);
  };

  return damageWith(copies[frenzyName][0]) > damageWith(copies[fallback]?.[0])
    ? frenzyName
    : fallback;
}

/**
 * @param {Object[]} targets
 * @param {number} gain - piercing added, or lost, when the hit lands
 * @returns {number} share of the shot that is worth, averaged over the targets
 */
function impactPiercingValue(targets, gain) {
  const [defense, pierce] = mitigationStats(damageTypeOf(character));
  const pierceable = targets.filter((target) => !target["1hp"]);
  if (!defense || !gain || !pierceable.length) return 0;

  const own = character[pierce] ?? 0;
  const isHealing = getServerSlot("mainhand")?.name === "cupid";
  const total = pierceable.reduce((sum, target) => {
    const guard = target[defense] ?? 0;
    const [before, after] =
      isHealing && target.type === "character"
        ? [(guard - own) / 2, (guard - own - gain) / 2]
        : [guard - 2 * own, guard - 2 * own - gain];
    return sum + damage_multiplier(after) / damage_multiplier(before) - 1;
  }, 0);
  return total / pierceable.length;
}

/**
 * Bag items worth holding until the hit lands, each for a slot it fits.
 * @param {Object[]} targets
 * @param {Object} options
 * @param {number} options.rolls - hits that roll the procs
 * @param {boolean} options.canMoveWeapons - whether the hands may be swapped
 * @param {Object<string, boolean>} options.procs - ability → false to leave it out
 * @param {boolean} options.piercing - whether piercing counts
 * @param {string[]} [options.swapWeapons] - bag weapons that may swap in; any if omitted
 * @returns {{slot: string, num: number, value: number, ability: (string|undefined), isTwoHanded: boolean}[]} best first
 */
function getImpactSwapIns(
  targets,
  { rolls, canMoveWeapons, procs, piercing, swapWeapons, ownedSlots = [] },
) {
  const [, pierce] = mitigationStats(damageTypeOf(character));
  const classData = G.classes[character.ctype];
  const procShots = Object.fromEntries(
    Object.keys(IMPACT_PROCS).map((ability) => [
      ability,
      procs[ability] === false ? 0 : impactProcShots(ability) * rolls,
    ]),
  );
  const isHeldTwoHanded = classWeaponModifier(
    item_info(getServerSlot("mainhand")),
  ).doublehand;

  const procOf = (info, ability) =>
    info?.ability === ability ? info.attr0 ?? 0 : 0;
  const piercingOf = (info, slot) =>
    !pierce || !info
      ? 0
      : slot === "mainhand"
      ? weaponPiercing(info)
      : info[pierce] ?? 0;

  const valueOf = (info, slot) => {
    const worn = item_info(getServerSlot(slot));
    const procValue = Object.keys(IMPACT_PROCS).reduce(
      (sum, ability) =>
        sum +
        ((procOf(info, ability) - procOf(worn, ability)) / 100) *
          procShots[ability],
      0,
    );
    const gain = piercingOf(info, slot) - piercingOf(worn, slot);
    const isCounted =
      gain < 0 || (piercing && gain >= PIERCING_SWAP_MIN_GAIN);
    return procValue + (isCounted ? impactPiercingValue(targets, gain) : 0);
  };

  const slotsFor = (info) => {
    if (info.class && !info.class.includes(character.ctype)) return [];
    if (info.type !== "weapon")
      return getGearSlots().filter((slot) => fitsSlot(info, slot));
    if (!canMoveWeapons) return [];

    const isTwoHanded = classWeaponModifier(info).doublehand;
    const hasProc = info.ability in IMPACT_PROCS;
    return [
      fitsMainhand(info) && (!isTwoHanded || hasProc) && "mainhand",
      !isTwoHanded &&
        !isHeldTwoHanded &&
        info.wtype in (classData.offhand ?? {}) &&
        "offhand",
    ].filter(Boolean);
  };

  const swapIns = [];
  character.items.forEach((_, num) => {
    const item = getServerItem(num);
    const info = item_info(item);
    if (!info) return;
    if (info.type === "weapon" && swapWeapons && !swapWeapons.includes(item.name))
      return;
    if (!(info.ability in IMPACT_PROCS) && !piercingOf(info, "mainhand"))
      return;

    for (const slot of slotsFor(info)) {
      if (
        (!canMoveWeapons && slot === "offhand") ||
        (isAnySlotBusy([slot]) && !ownedSlots.includes(slot)) ||
        hasKillBonus(getServerSlot(slot))
      )
        continue;

      const value = valueOf(info, slot);
      if (value >= IMPACT_SWAP_MIN_VALUE)
        swapIns.push({
          slot,
          num,
          value,
          ability: info.ability,
          isTwoHanded: classWeaponModifier(info).doublehand,
        });
    }
  });
  return swapIns.sort((lhs, rhs) => rhs.value - lhs.value);
}

/**
 * Holds the gear worth the most when the hit lands — piercing, sugarrush and
 * frenzy rolls — on as many slots as the shot's cooldown clears.
 * @param {Object|Object[]} targets
 * @param {Object} [options]
 * @param {number} [options.rolls] - hits that roll the procs; defaults to the mobs shot
 * @param {string[]} [options.weaponsFrom] - held weapons a hand swap may ride on; any if omitted
 * @param {string[]} [options.swapWeapons] - bag weapons that may swap in; any if omitted
 * @param {Object<string, boolean>} [options.procs] - ability → false to leave it out
 * @param {string[]} [options.prefer] - abilities whose swap-ins take a slot first
 * @param {boolean} [options.piercing] - false leaves piercing out
 * @param {() => Object<string, string>} [options.getWantedGear] - slot → item name, to keep budget for gear still waiting
 * @param {boolean} [options.mustLand] - skip a hit landing after the hold
 * @param {boolean} [options.isEnergizing] - self-energize sent with this shot
 * @param {Function} [options.restore] - re-equips the real gear after the hold; defaults to what the slots held
 * @param {string[]} [options.ownedSlots] - slots the caller is swapping itself this shot, not busy to the swap
 * @param {number} [options.penaltySentMs] - penalty_cd the caller already sent this shot
 * @param {string[]} [options.restoreSlots] - slots the restore re-equips whether or not they swap
 * @param {(mob: Object) => number} [options.etaOf] - ms until the hit on a target lands
 * @returns {Promise|undefined} the swap, if any
 */
function maybeImpactSwap(
  targets,
  {
    rolls,
    weaponsFrom,
    swapWeapons,
    procs = {},
    prefer = [],
    piercing = true,
    getWantedGear,
    mustLand = false,
    isEnergizing = false,
    restore,
    ownedSlots = [],
    penaltySentMs = 0,
    restoreSlots = [],
    etaOf = projectileEtaMs,
  } = {},
) {
  const shotTargets = [targets].flat().filter(Boolean);
  if (!shotTargets.length || !canSwapUntilImpact()) return;

  const swapIns = withItemInfoMemo(() =>
    getImpactSwapIns(shotTargets, {
      rolls:
        rolls ?? shotTargets.filter((mob) => mob.type === "monster").length,
      canMoveWeapons: !weaponsFrom || isHoldingOnly(weaponsFrom),
      swapWeapons,
      procs,
      piercing,
      ownedSlots,
    }),
  );
  if (!swapIns.length) return;

  const isPreferred = ({ ability }) => prefer.includes(ability);
  swapIns.sort((lhs, rhs) => isPreferred(rhs) - isPreferred(lhs));

  // 0 until the shot's reply re-bases it
  const cycleMs =
    (isEnergizing
      ? shotCycleMs(true)
      : ms_to_next_skill("attack") || shotCycleMs()) - penaltySentMs;
  const reservedSlots = getWantedGear
    ? Math.ceil(countWaitingGear(getWantedGear()) / 2)
    : 0;
  const farthest = shotTargets.reduce((best, mob) =>
    etaOf(mob) > etaOf(best) ? mob : best,
  );
  const etaMs = etaOf(farthest);
  // reserved gear goes out only once the restore's reply is back: one more round trip
  const holdLimitFor = (slots) =>
    cycleMs -
    character.ping * (reservedSlots ? 2 : 1) -
    (slots + reservedSlots) * EQUIP_PENALTY_MS;

  const heldOffhand = getServerSlot("offhand");
  const canFreeOffhand =
    !!heldOffhand &&
    (!isAnySlotBusy(["offhand"]) || ownedSlots.includes("offhand")) &&
    !hasKillBonus(heldOffhand) &&
    character.items.some((_, num) => !getServerItem(num));

  const equips = [];
  let freeSlot;
  for (const swapIn of swapIns) {
    if (equips.some(({ slot, num }) => slot === swapIn.slot || num === swapIn.num))
      continue;

    const isMainhandTwoHanded = equips.some(
      ({ slot, isTwoHanded }) => slot === "mainhand" && isTwoHanded,
    );
    const hasOffhandSwap = equips.some(({ slot }) => slot === "offhand");
    if (swapIn.slot === "offhand" && isMainhandTwoHanded) continue;
    if (swapIn.isTwoHanded && hasOffhandSwap) continue;

    const mustFreeOffhand = swapIn.isTwoHanded && !!heldOffhand;
    if (mustFreeOffhand && !canFreeOffhand) continue;

    const slots = equips.length + 1;
    const swapped = [...equips, swapIn].map(({ slot }) => slot);
    // the restore's slots that swap nothing still cost an equip
    const freed =
      (freeSlot || mustFreeOffhand ? 1 : 0) +
      restoreSlots.filter((slot) => !swapped.includes(slot)).length;
    if (
      !impactSwapFits(slots, freed, cycleMs) ||
      // with gear waiting, a swap that can't hold to the landing only spends its budget
      ((mustLand || reservedSlots) && etaMs >= holdLimitFor(slots + freed))
    )
      continue;

    equips.push(swapIn);
    if (mustFreeOffhand) freeSlot = "offhand";
  }
  if (!equips.length) return;

  const swapped = equips.map(({ slot }) => slot);
  const restoredOnly = restoreSlots.filter(
    (slot) => !swapped.includes(slot),
  ).length;
  return swapUntilImpact(
    farthest,
    equips.map(({ num, slot }) => ({ num, slot })),
    {
      freeSlot,
      restore,
      cycleMs,
      etaMs,
      ownedSlots,
      holdLimitMs: holdLimitFor(
        equips.length + (freeSlot ? 1 : 0) + restoredOnly,
      ),
    },
  );
}

function calculateHeal(fromEntity, toEntity) {
  if (!fromEntity) return 0;

  switch (fromEntity.damage_type) {
    case "magical":
      return fromEntity.heal * healMitigation(fromEntity, toEntity);
    case "physical":
      return fromEntity.attack * healMitigation(fromEntity, toEntity);
  }
}

// Heal targeting
const HEAL_IGNORE = ["Geoffriel"];

function prioritizedNames() {
  return [...getAlliedNames()];
}

/** Our peak heal per hit, stable across gear swaps; per second is healerHps */
let maxHealPower = 0;

function getHealPower() {
  maxHealPower = Math.max(
    maxHealPower,
    character.heal || character.attack * 2.5,
  );
  return maxHealPower;
}

function getPlayersToHeal() {
  const minHealMod = 0.9;
  const healThreshold = character.ctype === "priest" ? 0.8 : 0.65;
  const healPower = getHealPower();
  const prioritizedNamesList = new Set(prioritizedNames());
  const isSkippingLeeches = !HEAL_LEECHES_WHILE_BAITING && !!getBaitedBoss();

  const shouldHeal = (entity) => {
    const entityHp = entity.predictedHp ?? entity.hp;
    const missing = entity.max_hp - entityHp;
    return (
      missing > minHealMod * healPower ||
      entityHp < healThreshold * entity.max_hp
    );
  };

  // Other healable entities
  const potentialHealees = [
    ...Object.values(parent.entities),
    ...(character.ctype === "priest" ? [character] : []),
  ]
    .map((entity) => {
      const incomingNumber =
        projectileManager?.getIncomingNumber(entity.id) ?? 0;

      const predictedHp =
        entity.name === character.name ? entity.hp : entity.hp + incomingNumber;

      return { ...entity, predictedHp };
    })
    .filter((entity) => {
      if (!entity) return false;
      if (entity.dead || entity.rip) return false;

      if (character.ctype === "priest" && entity.mtype === "ghost") {
        return isUnhealedGhost(entity) && entity.hp < 7000;
      }

      if (entity.type === "monster" || entity.citizen) return false;
      if (HEAL_IGNORE.includes(entity.name)) return false;
      if (isSkippingLeeches && isBossLeech(entity)) return false;

      if (entity.name !== character.name) {
        if (character.team && entity.team !== character.team) return false;
        if (is_pvp() && !prioritizedNamesList.has(entity.name)) return false;
      }

      return shouldHeal(entity);
    })
    .sort((lhs, rhs) => {
      // Ghosts first if both exist

      const isLhsPrioritized = prioritizedNamesList.has(lhs.name);
      const isRhsPrioritized = prioritizedNamesList.has(rhs.name);

      if (isLhsPrioritized !== isRhsPrioritized)
        return isLhsPrioritized ? -1 : 1;

      const ghostLhs = lhs.mtype === "ghost";
      const ghostRhs = rhs.mtype === "ghost";
      if (ghostLhs !== ghostRhs) return ghostLhs ? -1 : 1;

      const lhsHp = lhs.predictedHp ?? lhs.hp;
      const rhsHp = rhs.predictedHp ?? rhs.hp;
      return lhsHp / lhs.max_hp - rhsHp / rhs.max_hp;
    });

  return potentialHealees;
}

function getLowestMana() {
  const allies = parent.party_list
    .filter((name) => name !== character.name)
    .map((name) => get_player(name))
    .filter(
      (entity) =>
        entity &&
        partyMems.includes(entity.name) &&
        !["mage", "priest"].includes(entity.ctype),
    )
    .sort((lhs, rhs) => lhs.mp / lhs.max_mp - rhs.mp / rhs.max_mp);
  return allies.shift();
}

// Utilities
/** @returns {number} damage per second, player crits left out; a 1hp target loses 1 per hit */
function calculateDamage(fromEntity, toEntity, recursion = true) {
  if (!fromEntity) return 0;
  if (toEntity?.["1hp"]) return fromEntity.frequency;

  switch (fromEntity.damage_type) {
    case "magical": {
      const reflectionDmg =
        fromEntity.reflection && recursion && toEntity.range > 100
          ? damageTypeOf(toEntity) === "magical"
            ? (calculateDamage(toEntity, fromEntity, false) *
                (fromEntity.reflection ?? 0)) /
              100
            : 0
          : 0;

      return (
        fromEntity.attack *
          mitigation(fromEntity, toEntity) *
          fromEntity.frequency *
          monsterCritFactor(fromEntity) +
        reflectionDmg
      );
    }

    case "physical": {
      const dreturnDmg =
        fromEntity.dreturn && recursion && toEntity.range < 100
          ? damageTypeOf(toEntity) === "physical"
            ? (calculateDamage(toEntity, fromEntity, false) *
                (fromEntity.dreturn ?? 0)) /
              100
            : 0
          : 0;

      return (
        fromEntity.attack *
          mitigation(fromEntity, toEntity, { ignoreHardshell: true }) *
          fromEntity.frequency *
          monsterCritFactor(fromEntity) +
        dreturnDmg
      );
    }

    default:
      return (
        fromEntity.attack * fromEntity.frequency * monsterCritFactor(fromEntity)
      );
  }
}

/**
 * A monster's average hit over its plain hit: a crit deals 2x plus critdamage.
 * Read from G, since the client entity doesn't carry crit.
 * @param {Object} entity - attacker
 * @returns {number} 1 for players
 */
function monsterCritFactor(entity) {
  if (entity?.type !== "monster") return 1;
  const def = G.monsters[entity.mtype];
  return 1 + ((def?.crit ?? 0) / 100) * (1 + (def?.critdamage ?? 0) / 100);
}

function listOfMonsterAttacking(characterEntity) {
  if (!characterEntity) return [];

  return Object.values(parent.entities).filter(
    (entity) =>
      entity.type === "monster" && entity.target === characterEntity.name,
  );
}

/**
 * @param {Object[]} incoming - mobs about to target us
 * @param {Object[]} [mobsOnMe] - listOfMonsterAttacking(character), when the caller already has it
 * @returns {boolean} whether taking them on keeps us within courage for each of their damage types
 */
function hasCourageFor(
  incoming,
  mobsOnMe = listOfMonsterAttacking(character),
  holder = character,
) {
  // Another character's courage is only known from what it published
  const stats =
    holder.name === character.name ? character : getCharacterInfo(holder.name);
  if (!stats) return false;
  const limits = {
    physical: stats.courage,
    magical: stats.mcourage,
    pure: stats.pcourage,
  };
  const pile = [...mobsOnMe, ...incoming];

  return incoming.every(
    ({ damage_type }) =>
      pile.filter((mob) => mob.damage_type === damage_type).length <=
      (limits[damage_type] ?? Infinity),
  );
}

/** Mobs a player can have on them before the server's mobbing bonus starts */
const MOBBING_FREE_TARGETS = 3;

/**
 * Server mobbing bonus on one mob's hits, at the cap the combo climbs to:
 * max(300 / attack, 1.2) once more than 3 mobs target the player.
 * @param {number} numberOfMobs - mobs targeting the player
 * @param {Object} mob - the attacker
 * @returns {number}
 */
function mobbingMultiplier(numberOfMobs, mob) {
  if (numberOfMobs <= MOBBING_FREE_TARGETS) return 1;
  return Math.max(300 / Math.max(mob.attack ?? 0, 1), 1.2);
}

/** Peak heal-per-second seen per healer name, stable across their gear swaps */
const maxHealerHps = {};

/** Share of a healer's peak heal-per-second we count on */
const HEALER_PEAK_SAFETY = 0.95;

/**
 * The heal-per-second this healer can be counted on for: its peak, so a
 * tank/stat gear swap doesn't shrink it, at HEALER_PEAK_SAFETY.
 * @param {Object} [healer]
 * @returns {number}
 */
function healerHps(healer = get_entity(HEALER) ?? get_entity(RANGER)) {
  if (!healer) return 0;

  const healPerHit = healer.heal || (healer.attack ?? 0) * 0.5;
  maxHealerHps[healer.name] = Math.max(
    maxHealerHps[healer.name] ?? 0,
    healPerHit * healer.frequency,
  );
  return maxHealerHps[healer.name] * HEALER_PEAK_SAFETY;
}

/**
 * @param {Object[]} mobs - every mob that would be on toEntity
 * @param {Object} [toEntity]
 * @param {number} [mobCount] - mobs on toEntity for the mobbing bonus, when `mobs` is a subset
 * @returns {number} their dps on toEntity, mobbing bonus included
 */
function totalMobDps(mobs, toEntity = character, mobCount = mobs.length) {
  return mobs.reduce(
    (accumulator, mob) =>
      accumulator +
      calculateDamage(mob, toEntity) * mobbingMultiplier(mobCount, mob),
    0,
  );
}

const OFF_TANK_EMERGENCY_HP_RATIO = 0.4;
const OFF_TANK_EMERGENCY_HEAL_SHARE = 0.9;

/**
 * @param {string} name
 * @returns {boolean} whether the warrior's off-tank taunt pulls mobs off this ally
 */
function isAllyInEmergency(name) {
  const ally = get_player(name);
  if (!ally || ally.rip) return false;

  return (
    ally.hp < ally.max_hp * OFF_TANK_EMERGENCY_HP_RATIO ||
    healLoad(ally) > healerHps() * OFF_TANK_EMERGENCY_HEAL_SHARE
  );
}

function avgDmgTaken(characterEntity, dmgType = null) {
  if (!characterEntity) return 0;

  const listOfAttackingMobs = Object.values(parent.entities).filter(
    (mob) =>
      mob.target === characterEntity.name &&
      mob.type === "monster" &&
      (!dmgType || mob.damage_type === dmgType),
  );

  // When dmgType filters the list, we still need total aggro count for the mobbing multiplier
  const numberOfAttackingMobs = dmgType
    ? listOfMonsterAttacking(characterEntity).length
    : listOfAttackingMobs.length;

  const highestBurningMob = listOfAttackingMobs
    .filter((mob) => mob.abilities?.burn)
    .reduce((accumulator, mob) => {
      if (!accumulator) return mob;
      return accumulator.attack > mob.attack ? accumulator : mob;
    }, undefined);

  const fireResist =
    characterEntity.firesistance ??
    (characterEntity.slots.orb?.name === "orba" ? 15 : 0);

  const burnPadding = highestBurningMob
    ? burnIntensityCap(
        mitigation(highestBurningMob, characterEntity) *
          highestBurningMob.attack,
        fireResist,
        highestBurningMob.abilities.burn.unlimited,
      )
    : 0;

  const currentBurnIntensity = highestBurningMob
    ? characterEntity.s.burned?.intensity ?? 0
    : 0;

  return (
    totalMobDps(listOfAttackingMobs, characterEntity, numberOfAttackingMobs) +
    Math.max(currentBurnIntensity, burnPadding)
  );
}

/** Share of modeled lifesteal counted on, and how long a published rate holds */
const LIFESTEAL_CREDIT = { share: 0.8, staleMs: 2000 };

/** @returns {number} the hp per second this ally's own lifesteal refills, as published */
function lifestealCredit(name) {
  const info = getCharacterInfo(name);
  return info?.lifestealHps &&
    Date.now() - info.lifestealAt <= LIFESTEAL_CREDIT.staleMs
    ? info.lifestealHps
    : 0;
}

/** @returns {number} damage per second the healer has to cover on this ally: lifesteal netted off */
function healLoad(characterEntity) {
  if (!characterEntity) return 0;
  return Math.max(
    0,
    avgDmgTaken(characterEntity) - lifestealCredit(characterEntity.name),
  );
}

function avgPartyDmgTaken(partyList = partyMems, dmgType = null) {
  return partyList.reduce(
    (accumulator, member) =>
      accumulator +
      (dmgType
        ? avgDmgTaken(get_player(member), dmgType)
        : healLoad(get_player(member))),
    0,
  );
}

// Party roles
/** @returns {number} physical share of raw fight dps */
function rawPhysicalDmgShare() {
  let physicalDps = 0;
  let totalDps = 0;
  for (const mob of getFightMobs()) {
    const dps = mob.attack * mob.frequency;
    totalDps += dps;
    if (mob.damage_type === "physical") physicalDps += dps;
  }
  return totalDps ? physicalDps / totalDps : 1;
}

function rotateLeader(partyList, newLeaderId) {
  const newLeaderIndex = partyList.indexOf(newLeaderId);
  if (newLeaderIndex === -1) return partyList;

  return partyList
    .slice(newLeaderIndex)
    .concat(partyList.slice(0, newLeaderIndex));
}

function isOnPartyFarmSpot() {
  return distance(character, getFarm()) <= FARM_SPOT_SLACK;
}

/** @returns {boolean} whether crabxx or a `priestTanks` drag boss is in view, whether or not it is being dragged */
function isPriestTankedBossInView() {
  return (
    !!get_nearest_monster({ type: "crabxx" }) ||
    Object.values(BOSS_DRAG_ROUTES).some(
      (route) =>
        route.priestTanks &&
        route.mtypes.some((type) => get_nearest_monster({ type })),
    )
  );
}

function assignRoles() {
  // An ally's drag counts even while we target something else, so we agree on its tanker
  const dragRoute =
    getBossDragRoute(get_targeted_monster()) ??
    getBossDragRoute(getDragBossOnAlly());

  // The crypt is kited from range
  if (character.map === "crypt" && partyMems.includes(PRIEST)) {
    TANKER = PRIEST;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }

  if (
    partyMems.includes(PRIEST) &&
    (isPriestTankedBossInView() ||
      (server.status[dragRoute?.[0]]?.live &&
        getDragSpot(dragRoute[1]) &&
        !isDragReleased(dragRoute)))
  ) {
    TANKER = PRIEST;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }

  if (
    partyMems.includes(PRIEST) &&
    !getPriorityBossInView() &&
    getFighterWitchPlan()
  ) {
    TANKER = PRIEST;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }

  const { tanker } = getFarm();
  if (partyMems.includes(tanker) && isOnPartyFarmSpot()) {
    TANKER = tanker;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }

  if (partyMems.includes(WARRIOR) && partyMems.includes(PRIEST)) {
    TANKER = rawPhysicalDmgShare() <= 0.5 ? PRIEST : WARRIOR;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }

  if (partyMems.includes(WARRIOR)) {
    TANKER = WARRIOR;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }

  if (partyMems.includes(PRIEST)) {
    TANKER = PRIEST;
    partyMems = rotateLeader(partyMems, TANKER);
    return;
  }
}

function isAssignedAsTanker() {
  return character.name === TANKER;
}

/** Serializes shelters so a slow swap can't send a second one */
let isSheltering = false;

const SHELTER_LEASE = "shelter";
const SHELTER_SLOTS = ["mainhand", "offhand"];
const SHELTER_LEASE_MS = 2500;

/**
 * Swaps the lantern shield into the offhand for its shelter, then puts the
 * old offhand straight back. Any class can wear it.
 * @returns {Promise|false} false when skipped
 */
async function useShelter() {
  if (
    isSheltering ||
    isAnySlotBusy(SHELTER_SLOTS) ||
    character.s.sheltered ||
    is_on_cooldown("shelter") ||
    character.mp < G.skills["shelter"].mp ||
    character.c.town
  )
    return false;

  const previous = getServerSlot("offhand");
  const isWorn = previous?.name === "lanternshield";
  const shieldNum = isWorn ? -1 : findMaxLevelItem("lanternshield");
  if (!isWorn && shieldNum < 0) return false;

  const mainhandType = G.items[getServerSlot("mainhand")?.name]?.wtype;
  if (G.classes[character.ctype].doublehand?.[mainhandType]) return false;

  isSheltering = true;
  takeEquipLease(
    SHELTER_LEASE,
    SHELTER_SLOTS,
    SHELTER_LEASE_MS,
    isWorn ? 0 : EQUIP_PENALTY_MS,
  );

  const promises = [];
  if (!isWorn) promises.push(sendEquips([{ num: shieldNum, slot: "offhand" }]));
  promises.push(withTimeout(use_skill("shelter"), 2500));

  // The shield only has to be on when the server runs shelter
  if (!isWorn && previous)
    promises.push(
      equipBatch({ offhand: previous.name }, { preventKeySnatch: false }),
    );
  else if (!isWorn) promises.push(sendUnequip("offhand"));

  return Promise.allSettled(promises).finally(() => {
    isSheltering = false;
    dropEquipLease(SHELTER_LEASE);
  });
}

/**
 * Pull only while the mob lands less than this dps on current TANKER
 */
const PULL_MAX_TANKER_DPS = 900;

/** A mob this low is harmless whatever it would otherwise hit for */
const PULL_MAX_MOB_LEVEL = 5;

/**
 * Raw attack says nothing on its own — what lands on the tanker we actually
 * have is what counts, armour, resistance and piercing included.
 *
 * @param {object} [mob] what the party is on, or the toughest thing we farm
 * @param {object} [tanker] the party tanker entity; we hold it ourselves without one
 * @returns {boolean} whether it is soft enough to farm on the pull strategies
 */
function isWeakEnoughToUsePullStrategy(mob, tanker) {
  if (!mob) return false;
  if (mob.level <= PULL_MAX_MOB_LEVEL) return true;

  // With nobody assigned to hold it, the damage would be coming at us
  const holder = tanker ?? character;

  // calculateDamage is already per second: attack * multiplier * frequency
  return calculateDamage(mob, holder) < PULL_MAX_TANKER_DPS;
}

/**
 * What the pull decision should be about.
 * @returns {object | undefined} an entity-shaped mob, ready for calculateDamage
 */
function getStrategyMob() {
  const engaged = getTarget();
  if (engaged) return engaged;

  // Shaped like an entity so calculateDamage can read its piercing off G
  return getFarm()
    .mobs.filter((mtype) => G.monsters[mtype])
    .map((mtype) => ({ ...G.monsters[mtype], type: "monster", mtype }))
    .sort((lhs, rhs) => rhs.attack - lhs.attack)[0];
}

/**
 * Pulls only while a healthy tanker and a healer are up to hold what we pull.
 */
function adaptStrategyToParty() {
  const thirdPartyHealerId = parent.party_list.find((id) => {
    const player = get_player(id);
    return !partyMems.includes(id) && player?.ctype === "priest";
  });
  const partyHealer =
    get_entity(HEALER) ||
    (thirdPartyHealerId && get_player(thirdPartyHealerId)) ||
    undefined;
  const partyTanker = get_entity(TANKER);

  if (
    partyTanker &&
    partyTanker.hp > partyTanker.max_hp * 0.35 &&
    partyHealer &&
    !partyHealer.rip &&
    character.ping < 600 &&
    isWeakEnoughToUsePullStrategy(getStrategyMob(), partyTanker)
  )
    changeToPullStrategies();
  else changeToNormalStrategies();
}

/** Bosses handed to leeches instead of tanked */
const LEECH_BAIT_BOSSES = [];

/** How close to the boss an outsider counts as on it */
const LEECH_BAIT_RANGE = 600;

/** How long the boss may sit untargeted before we take it back */
const LEECH_BAIT_PATIENCE_MS = 5000;

/** How long baiting stays off after that */
const LEECH_BAIT_COOLDOWN_MS = 60000;

/** Whether leeches stay on the heal list while baiting */
const HEAL_LEECHES_WHILE_BAITING = true;

/** Bait timers */
const leechBait = { untargetedSince: 0, offUntil: 0 };

/** @returns {boolean} whether this player is a stranger on our boss */
function isBossOutsider(player) {
  if (player?.type !== "character" || player.npc || player.rip) return false;
  if (player.ctype === "merchant") return false;
  if (isOwnedCharacter(player.name) || getAlliedNames().has(player.name))
    return false;

  return !KNOWN_TANKERS.some(
    (name) =>
      name === player.name ||
      (!!player.party && get_player(name)?.party === player.party),
  );
}

/** @returns {boolean} whether this outsider is a Lone Wolf */
function isBossLeech(player) {
  return isBossOutsider(player) && !!player.s?.encouragement_lonewolf;
}

/** @returns {Object|undefined} the nearest bait boss in view */
function getNearestBaitBoss() {
  return LEECH_BAIT_BOSSES.map((type) => get_nearest_monster({ type })).find(
    Boolean,
  );
}

/** @returns {Object|undefined} the bait boss while a leech is on it */
function getBaitedBoss() {
  if (Date.now() < leechBait.offUntil) return undefined;

  const boss = getNearestBaitBoss();
  if (!boss) return undefined;

  if (KNOWN_TANKERS.some((name) => get_player(name)?.ctype === "priest"))
    return undefined;

  const isLeeched = Object.values(parent.entities).some(
    (entity) =>
      isBossLeech(entity) && distance(entity, boss) <= LEECH_BAIT_RANGE,
  );
  if (!isLeeched) return undefined;

  if (boss.target) leechBait.untargetedSince = 0;
  else if (!leechBait.untargetedSince) leechBait.untargetedSince = Date.now();
  else if (Date.now() - leechBait.untargetedSince > LEECH_BAIT_PATIENCE_MS) {
    leechBait.untargetedSince = 0;
    leechBait.offUntil = Date.now() + LEECH_BAIT_COOLDOWN_MS;
    return undefined;
  }

  return boss;
}

/** @returns {boolean} whether hitting this would take the baited boss */
function isBaitHeld(target, boss = getBaitedBoss()) {
  return !!boss && target?.id === boss.id && !boss.target;
}

/** @returns {boolean} whether we hold the baited boss */
function isHoldingBait() {
  return getBaitedBoss()?.target === character.name;
}

/** @returns {boolean} whether absorb and taunt treat the holder as friendly */
function isCoopFriendly(holder, boss) {
  return (
    parent.party_list.includes(holder.name) ||
    (character.s.coop?.id === boss.id && holder.s?.coop?.id === boss.id)
  );
}

/** @returns {boolean} whether agitate would pull this mob */
function isAgitatable(mob) {
  if (!mob.target || isOwnedCharacter(mob.target)) return true;
  if (parent.party_list?.includes(mob.target)) return true;

  const holder = get_player(mob.target);
  return !!character.s.coop && holder?.s?.coop?.id === character.s.coop.id;
}

/** @returns {number} hp per second hpot1 restores, chugged off cooldown */
function hpot1Regen() {
  const [, hp] = G.items.hpot1.gives.find(([stat]) => stat === "hp");
  return hp / (G.items.hpot1.cooldown / 1000);
}

/**
 * @param {Object} mob
 * @returns {boolean} whether we outrun its charge and outrange it
 */
function isKitable(mob) {
  return (
    character.speed > (mob.charge ?? mob.speed) && character.range > mob.range
  );
}

/**
 * A mob in reach that is safe to hit without stopping a trip: one already on
 * the party first, else an untargeted one too weak to matter that keeps us
 * within courage and has no ability that slows the walk.
 * @param {string} [skill] - whose range counts as reach
 * @returns {Object|undefined}
 */
function getEnRouteTarget(skill = "attack") {
  if (isPreparingCave && !character.cave) return undefined;

  const party = getAlliedNames();
  const inReach = Object.values(parent.entities).filter(
    (mob) =>
      mob.type === "monster" &&
      !mob.dead &&
      !isHandsOffMob(mob) &&
      is_in_range(mob, skill) &&
      shouldAttack(mob),
  );
  const mobsOnMe = listOfMonsterAttacking(character);

  return (
    inReach.find((mob) => party.has(mob.target)) ??
    inReach.find(
      (mob) =>
        !mob.target &&
        !mob.cooperative &&
        !hasWatchoutAbility(mob) &&
        !hasSlowingAbility(mob) &&
        (isHarmlessMob(mob) || isDyingToOurShot(mob)) &&
        (isDyingToOurShot(mob) || hasCourageFor([mob], mobsOnMe)),
    )
  );
}

/** The target selectFightTarget last handed back, read by each class's action loop */
var fightTarget;

/** @returns {boolean} whether the shared attack cooldown is ready, no channel running */
function canActOnAttackCooldown() {
  return (
    ms_to_next_skill("attack") === 0 &&
    !character.s.penalty_cd &&
    !Object.keys(character.c).length
  );
}

/**
 * attackErrorHandler, except that mid-trip a too_far miss never steps toward
 * the target, which would cancel the trip's path.
 * @param {Object} error
 * @param {Object} [target]
 */
function onAttackError(error, target) {
  if (isEquipBusy())
    console.warn(
      `[impactSwap] ${character.name} attack rejected:`,
      error?.response ?? error?.reason,
      error?.ms != null ? `${error.ms}ms left` : "",
      error,
    );
  if (isOnTrip() && error?.reason === "too_far") return;
  attackErrorHandler(error, target);
}

/**
 * Casts on the shared attack cooldown. A plain attack makes its target
 * current: the candy swap's restore and the gear loop pick weapons off
 * get_target().
 * @param {string} skill - "attack" or "heal"
 * @param {Object} target
 * @returns {Promise}
 */
function castOnAttackCooldown(skill, target) {
  set_message(skill === "heal" ? `Heal ${target.name}` : "Attacking");
  if (skill === "attack") change_target(target);
  return use_skill(skill, target).catch((e) => onAttackError(e, target));
}

/** @returns {(() => Promise)|undefined} a hit on a safe mob in reach, for a trip */
function getEnRouteCast() {
  const mob = getEnRouteTarget();
  return mob && (() => castOnAttackCooldown("attack", mob));
}

/**
 * Each class's one loop on the shared attack cooldown, on a trip or off it,
 * so a trip holding mainLoop until arrival never stops it. Paced like
 * mainLoop (getLoopInterval).
 * @param {() => ((() => Promise)|undefined)} getCast - what to cast now, if anything
 * @param {number} [timeoutMs] - how long a cast may hold the loop
 * @param {Object} [options]
 * @param {() => boolean} [options.canAct]
 * @param {() => number} [options.nextDelayMs]
 */
function runActionLoop(
  getCast,
  timeoutMs = character.ping,
  { canAct = canActOnAttackCooldown, nextDelayMs = getLoopInterval } = {},
) {
  let pendingCast;
  wakeActionLoop = runLoop({
    skill: "attack",
    whileMoving: true,
    nextDelayMs,
    timeoutMs,
    canUse: () => {
      if (!canAct()) return false;
      pendingCast = getCast();
      return !!pendingCast;
    },
    cast: () => pendingCast(),
  }).wake;
}

function shouldAttack(target = get_target()) {
  const partyHealer = get_entity(HEALER);

  // Any action cancels the town channel
  if (character.c.town) return false;

  // PvP: players are always worth shooting, priest or not
  if (target?.type === "character") return true;

  if (isBaitHeld(target) || isHandsOffMob(target)) return false;

  if (isDungeonMap(character.map)) {
    return !!partyHealer && !partyHealer.rip;
  }

  if (
    isMelee() &&
    target &&
    MELEE_IGNORE_LIST.includes(target.mtype ?? target.ctype)
  ) {
    return false;
  }

  if (
    target &&
    !isKitable(target) &&
    calculateDamage(target, character, false) - hpot1Regen() >
      DANGEROUS_MOB_DAMAGE &&
    (!target.target || target.target === character.name)
  ) {
    const partyPriests = [...getAlliedNames()]
      .map((id) => get_player(id))
      .filter((player) => player?.ctype === "priest");

    return partyPriests.length > 0 || (partyHealer && !partyHealer.rip);
  }

  return true;
}

async function scareAwayMobs() {
  const hasJackoAvailable =
    locate_item("jacko") !== -1 || character.slots["orb"]?.name === "jacko";

  const isMobTargetingMe = Object.values(parent.entities).some(
    (mob) =>
      mob?.target === character.name &&
      mob?.type === "monster" &&
      !mob.immune,
  );

  if (
    hasJackoAvailable &&
    isMobTargetingMe &&
    !is_on_cooldown("scare") &&
    character.mp > 100 &&
    !character.c.town
  ) {
    return Promise.all([
      equipBatch(
        { orb: "jacko" },
        { preventPenaltizeNextAttack: false, preventKeySnatch: false },
      ),
      use_skill("scare"),
    ]).catch((e) => console.warn("useScare errors:", e));
  }
}

/**
 * Resolves with the respawn timers the surge reports back.
 * The server answers without a request_id, so use_skill's outcome map can't
 * match it and this listens on the socket instead.
 *
 * @param {number} [timeoutMs]
 * @returns {Promise<number[]>} remaining respawn times in ms, empty when nothing was hastened
 */
function awaitTemporalSurgeTimes(timeoutMs = 2000) {
  return new Promise((resolve) => {
    const finish = (times) => {
      clearTimeout(timer);
      parent.socket.off("game_response", onResponse);
      resolve(times);
    };

    const onResponse = (data) => {
      if (data === "temporalsurge_none") finish([]);
      else if (data?.response === "temporalsurge") finish(data.times ?? []);
    };

    const timer = setTimeout(() => finish([]), timeoutMs);
    parent.socket.on("game_response", onResponse);
  });
}

/** Serializes surges so overlapping kills can't fire several at once */
let isSurging = false;

/** @returns {boolean} whether we carry or wear the orb of temporal */
function hasTemporalOrb() {
  return (
    findMaxLevelItem("orboftemporal") !== -1 ||
    character.slots.orb?.name === "orboftemporal"
  );
}

/** Mp kept after a surge, so the attacks right after it can still be paid */
const SURGE_MP_PADDING = 175;

/** @returns {number} mp a surge needs on hand */
function surgeMpNeeded() {
  return G.skills["temporalsurge"].mp + SURGE_MP_PADDING;
}

/** @returns {number} mp held back for the surge */
function surgeMpReserve() {
  const isWanted =
    Object.keys(pendingSurgeSpots).length > 0 || isHuntingSpecialMob();

  return isWanted && hasTemporalOrb() && !is_on_cooldown("temporalsurge")
    ? surgeMpNeeded()
    : 0;
}

/**
 * Hastens nearby spawns when a surge is worthwhile.
 *
 * @returns {Promise<number[] | false>} remaining respawn times in ms, or false when skipped
 */
async function useTemporalSurge({ whileMoving = false } = {}) {
  if (isSurging) return false;
  if (!whileMoving && (isAdvanceSmartMoving || smart.moving)) return false;

  if (
    is_on_cooldown("temporalsurge") ||
    character.mp < surgeMpNeeded() ||
    (isAssignedAsTanker() && character.s.burned) ||
    character.c.town
  )
    return false;

  if (!hasTemporalOrb()) return false;

  const currentMap = character.map;
  const temporalsurgeRange = 160;

  const isSpawnInRange = (boundary) => {
    let map, x1, y1, x2, y2;

    if (typeof boundary[0] === "string") {
      [map, x1, y1, x2, y2] = boundary;
      if (map !== currentMap) return false;
    } else {
      [x1, y1, x2, y2] = boundary;
    }

    return (
      distance(character, {
        map: currentMap,
        x: (x1 + x2) / 2,
        y: (y1 + y2) / 2,
        awidth: Math.abs(x2 - x1),
        aheight: Math.abs(y2 - y1),
      }) < temporalsurgeRange
    );
  };

  const nearbySpawn = parent.G.maps[currentMap].monsters.filter((spawn) => {
    if (Array.isArray(spawn.boundaries) && spawn.boundaries.length > 0) {
      return spawn.boundaries.some((boundary) => isSpawnInRange(boundary));
    }
    if (spawn.boundary) return isSpawnInRange(spawn.boundary);
  });

  const nearbySpawnWithSpawnMechanic = nearbySpawn.filter(
    (spawn) => G.monsters[spawn.type].spawns,
  );

  if (!nearbySpawn.length || nearbySpawnWithSpawnMechanic.length) return false;

  isSurging = true;

  try {
    const promises = [];

    if (character.slots.orb?.name !== "orboftemporal") {
      promises.push(
        equipBatch(
          { orb: "orboftemporal" },
          { preventPenaltizeNextAttack: false, preventKeySnatch: false },
        ),
      );
    }

    const times = awaitTemporalSurgeTimes();
    promises.push(use_skill("temporalsurge"));

    await withTimeout(Promise.allSettled(promises));

    return await times;
  } finally {
    isSurging = false;
  }
}

const TEMPORAL_SURGE_CONFIG = {
  /** Temporal surge only reaches spawns this close, per the server check */
  RANGE: 160,

  /** Past this a kill was someone else's fight rather than our own kiting */
  KITE_RANGE: 300,

  /** G stores respawn in seconds; below this a surge is not worth the mp */
  MIN_RESPAWN_S: 120,

  /** Give up on a kill spot after this many refusals, so retries can't spin */
  MAX_ATTEMPTS: 3,

  /** Default gap before the next drain when nothing more specific applies */
  RETRY_MS: 1000,
};

/** Estimated respawn ETA per pending entity id */
const pendingSurgeEta = {};

/** Dead entities still owed a surge, keyed by entity id */
const pendingSurgeSpots = {};

/** Refusals per entity id, so a spot that never surges is eventually dropped */
const pendingSurgeAttempts = {};

/** @type {NodeJS.Timeout | undefined} */
let pendingSurgeTimer = undefined;

/** When the armed timer is due, so an earlier wake-up can replace it */
let pendingSurgeDueAt = 0;

/**
 * @param {string} mtype
 * @returns {number} respawn in ms, 0 when the type never respawns on a timer
 */
function monsterRespawnMs(mtype) {
  const respawn = G.monsters[mtype]?.respawn ?? 0;
  return respawn > 0 ? respawn * 1000 : 0;
}

/**
 * The server rolls respawn * (720..1200) above 200s, respawn * 1000 + 0..900
 * below it, so the midpoint is the best blind guess at the initial timer.
 *
 * @param {string} mtype
 * @returns {number} estimated respawn in ms
 */
function estimateRespawnMs(mtype) {
  const respawn = G.monsters[mtype]?.respawn ?? 0;
  if (respawn <= 0) return 0;
  return respawn > 200 ? respawn * 960 : respawn * 1000 + 450;
}

/** @param {string} mtype */
function isWorthSurging(mtype) {
  return monsterRespawnMs(mtype) > TEMPORAL_SURGE_CONFIG.MIN_RESPAWN_S * 1000;
}

/**
 * Surges for whatever mobs are still respawning, and reschedules itself while
 * the cooldown is shorter than the respawn it is racing.
 */
async function drainPendingSurges() {
  clearTimeout(pendingSurgeTimer);
  pendingSurgeTimer = undefined;

  let retryDelay = TEMPORAL_SURGE_CONFIG.RETRY_MS;

  try {
    for (const [id, entity] of Object.entries(pendingSurgeSpots)) {
      if (
        entity.type !== "monster" ||
        !isWorthSurging(entity.mtype) ||
        distance(character, entity) > TEMPORAL_SURGE_CONFIG.KITE_RANGE
      )
        dropPendingSurge(id);
      else pendingSurgeEta[id] ??= Date.now() + estimateRespawnMs(entity.mtype);
    }

    const inRange = Object.entries(pendingSurgeSpots).filter(
      ([, entity]) =>
        distance(character, entity) <= TEMPORAL_SURGE_CONFIG.RANGE,
    );

    const cooldown = ms_to_next_skill("temporalsurge");
    if (cooldown > 0) {
      // Anything back on its feet before the cooldown ends cannot be hastened,
      // but only that spot is lost — the rest keep waiting
      for (const id of Object.keys(pendingSurgeSpots))
        if (pendingSurgeEta[id] - Date.now() <= cooldown) dropPendingSurge(id);

      retryDelay = cooldown + 1000;
      return;
    }

    // Out of surge range but still close means we are kiting, so keep it queued
    if (!inRange.length) return;

    if (hasTemporalOrb() && character.mp < surgeMpNeeded()) {
      for (const [id] of inRange)
        if (pendingSurgeEta[id] <= Date.now()) dropPendingSurge(id);
      return;
    }

    const times = await useTemporalSurge({ whileMoving: true });

    // Let it go after a few refusals
    if (times === false) {
      for (const [id] of inRange) {
        pendingSurgeAttempts[id] = (pendingSurgeAttempts[id] ?? 0) + 1;
        if (pendingSurgeAttempts[id] >= TEMPORAL_SURGE_CONFIG.MAX_ATTEMPTS)
          dropPendingSurge(id);
      }
      return;
    }

    const nextCooldown = ms_to_next_skill("temporalsurge");
    const remaining = times.length ? Math.max(...times) : 0;

    for (const [id, entity] of inRange) {
      if (remaining <= nextCooldown) dropPendingSurge(id);
      else {
        pendingSurgeEta[id] = Date.now() + remaining;
        publishRespawnEta(id, entity);
      }
    }

    retryDelay = nextCooldown + 100;
  } finally {
    if (Object.keys(pendingSurgeSpots).length) scheduleSurgeRetry(retryDelay);
  }
}

/**
 * Publishes a surge-derived respawn estimate for a watched mini-boss.
 *
 * @param {string} id entity id
 * @param {object} entity
 */
function publishRespawnEta(id, entity) {
  if (!SPECIAL_MOB_IDS.includes(entity.mtype)) return;
  // Cases where mobs have no respawn time
  if (!(G.monsters[entity.mtype]?.respawn > 0)) return;

  updateStoreEntry(SCOUT_LS_KEY, entity.mtype, {
    respawnEta: pendingSurgeEta[id],
    checkedAt: Date.now(),
  });
}

/** @param {string} id */
function dropPendingSurge(id) {
  delete pendingSurgeSpots[id];
  delete pendingSurgeAttempts[id];
  delete pendingSurgeEta[id];
}

/**
 * Arms the next drain, keeping whichever wake-up lands first.
 * @param {number} delayMs
 */
function scheduleSurgeRetry(delayMs) {
  const dueAt = Date.now() + delayMs;
  if (pendingSurgeTimer && pendingSurgeDueAt <= dueAt) return;

  clearTimeout(pendingSurgeTimer);
  pendingSurgeDueAt = dueAt;
  pendingSurgeTimer = setTimeout(drainPendingSurges, delayMs);
}

// Any kill in vision counts, not just ours.
parent.socket.on("hit", (data) => {
  if (!data?.kill) return;

  const entity = parent.entities[data.id];
  if (!entity) return;

  pendingSurgeSpots[data.id] = entity;
  drainPendingSurges();
});

class ProjectileManagement {
  constructor(socket) {
    this.socket = socket;
    this.projectilesByTarget = new Map(); // entityId -> Map(pid -> projectile)
    this.pidToTarget = new Map(); // pid -> entityId for O(1) removals

    this.init();
  }

  /** Mitigates `action.damage`, which already carries the skill multiplier. */
  _calculateSingleHitDamage(rawDamage, source, from, to) {
    if (to["1hp"]) return Math.min(rawDamage, 1);

    // Half our party's defense, so hits on us err high
    const isOurs =
      to === character ||
      (to.type === "character" && partyMems.includes(to.name));

    return (
      rawDamage *
      mitigation(from, to, {
        damageType: G.skills[source]?.damage_type ?? damageTypeOf(from),
        defenseRate: isOurs ? 0.5 : 1,
        ignoreHardshell: true,
      })
    );
  }

  /** @returns {{intensity: number, defense: string, hitsPlayers: boolean}|undefined} the hit's splash */
  getSplash(source, from) {
    if (!from || (from.type === "character" && !G.skills[source]?.procs))
      return undefined;

    const damageType = G.skills[source]?.damage_type ?? damageTypeOf(from);
    const [defense] = mitigationStats(damageType);
    const stat = { armor: "explosion", resistance: "blast" }[defense];
    if (!stat) return undefined;

    const intensity =
      from === character
        ? from[stat] ?? 0
        : from.type === "monster"
        ? from[stat] ?? G.monsters[from.mtype]?.[stat] ?? 0
        : ["mainhand", "offhand"].reduce(
            (total, slot) =>
              total +
              ((from.slots?.[slot] && item_info(from.slots[slot])?.[stat]) ||
                0),
            0,
          );

    return intensity > 0
      ? { intensity, defense, hitsPlayers: from.type === "monster" }
      : undefined;
  }

  /** @returns {Object|undefined} the entity by id, ourselves included */
  _resolve(id) {
    return parent.entities[id] ?? (id === character.id ? character : undefined);
  }

  _onIncomingProjectile = (data) => {
    if (!data?.pid || !data?.target) return;
    if (data.instant) return;

    const rawValue = data.damage ?? data.heal;
    if (typeof rawValue !== "number") return;

    const projectileActor = this._resolve(data.attacker);
    const projectileTarget = this._resolve(data.target);

    const projectile = {
      type: data.damage != null ? "attack" : "heal",
      attacker: data.attacker,
      eta: data.eta,
      arrival: performance.now() + data.eta,
    };

    // damage stored as negative, heal as positive
    if (data.damage != null) {
      projectile.value = projectileTarget
        ? -this._calculateSingleHitDamage(
            rawValue,
            data.source,
            projectileActor,
            projectileTarget,
          )
        : -rawValue;
    } else {
      projectile.value =
        projectileActor && projectileTarget
          ? calculateHeal(projectileActor, projectileTarget)
          : rawValue;
    }

    const { target, pid } = data;

    const splash =
      projectile.type === "attack" &&
      this.getSplash(data.source, projectileActor);
    if (splash) projectile.splash = splash;

    if (!this.projectilesByTarget.has(target)) {
      this.projectilesByTarget.set(target, new Map());
    }

    this.projectilesByTarget.get(target).set(pid, projectile);
    this.pidToTarget.set(pid, target);
  };

  _onProjectileHit = (data) => {
    if (!data?.pid) return;

    const target = this.pidToTarget.get(data.pid);
    if (!target) return;

    const targetMap = this.projectilesByTarget.get(target);
    if (targetMap) {
      targetMap.delete(data.pid);
      if (targetMap.size === 0) this.projectilesByTarget.delete(target);
    }

    this.pidToTarget.delete(data.pid);
  };

  _bindEvents() {
    this.socket.on("action", this._onIncomingProjectile);
    this.socket.on("hit", this._onProjectileHit);
  }

  _cleanExpiredProjectile() {
    const now = performance.now();

    for (const [target, map] of this.projectilesByTarget) {
      for (const [pid, projectile] of map) {
        if (projectile.arrival + 100 < now) {
          map.delete(pid);
          this.pidToTarget.delete(pid);
        }
      }

      if (map.size === 0) this.projectilesByTarget.delete(target);
    }
  }

  cleanUp() {
    if (this.socket) {
      this.socket.off("action", this._onIncomingProjectile);
      this.socket.off("hit", this._onProjectileHit);
    }

    if (this._cleanupInterval) {
      clearInterval(this._cleanupInterval);
      this._cleanupInterval = null;
    }

    this.projectilesByTarget.clear();
    this.pidToTarget.clear();

    this._initialized = false;
    this.socket = null;
  }

  /**
   * @param {string} target entity id
   * @returns {number} negative for damage in the air, positive for heals
   */
  getIncomingNumber(target) {
    let total = 0;
    for (const projectile of this.projectilesByTarget.get(target)?.values() ??
      [])
      total += projectile.value;

    const entity = this._resolve(target);
    if (!entity) return total;

    const isOurs =
      entity === character ||
      (entity.type === "character" && partyMems.includes(entity.name));

    for (const [centerId, map] of this.projectilesByTarget) {
      if (centerId === target) continue;

      const center = this._resolve(centerId);
      if (!center) continue;

      for (const { value, splash } of map.values()) {
        if (
          !splash ||
          splash.hitsPlayers !== (entity.type === "character") ||
          distance(center, entity) >= splash.intensity / BLAST_DIVISOR
        )
          continue;

        const defense = (entity[splash.defense] ?? 0) * (isOurs ? 0.5 : 1);
        total += (value * damage_multiplier(defense) * splash.intensity) / 100;
      }
    }

    return total;
  }

  /**
   * @param {string} target entity id
   * @param {"attack"|"heal"} type
   * @returns {boolean} whether a projectile of that type is in the air to it
   */
  hasIncoming(target, type) {
    for (const projectile of this.projectilesByTarget.get(target)?.values() ??
      [])
      if (projectile.type === type) return true;
    return false;
  }

  init() {
    if (!this.socket || this._initialized) return;

    this._initialized = true;
    this._bindEvents();

    this._cleanupInterval = setInterval(() => {
      this._cleanExpiredProjectile();
    }, 500);
  }
}

if (typeof projectileManager === "undefined" && parent.socket) {
  var projectileManager = new ProjectileManagement(parent.socket);
}

// Class gear and skills
if (parent.caracAL) {
  parent.caracAL.load_scripts([
    "adventure-land-scripts-backup/mage_strat.38.js",
    "adventure-land-scripts-backup/warrior_strat.39.js",
    "adventure-land-scripts-backup/ranger_strat.40.js",
    "adventure-land-scripts-backup/priest_strat.41.js",
    "adventure-land-scripts-backup/rogue_strat.42.js",
    "adventure-land-scripts-backup/merchant_gear.43.js",
  ]);
} else {
  load_code(38);
  load_code(39);
  load_code(40);
  load_code(41);
  load_code(42);
  load_code(43);
}
