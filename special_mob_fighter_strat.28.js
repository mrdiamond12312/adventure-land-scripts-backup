// Hunting scouted special mobs, ahead of ordinary farming.

/** A sighting older than this is not worth the walk */
const SPECIAL_MOB_SIGHTING_TTL_MS = 5 * 60 * 1000;

/**
 * respawnEta is published straight from the surge response, which carries the
 * server's own remainder — this only covers the walk and the message round trip.
 */
const SPECIAL_MOB_RESPAWN_PADDING_MS = 30 * 1000;

/** Standing this close to a reported spot counts as having checked it */
const SPECIAL_MOB_ARRIVAL_SLACK = 200;

/** The fighter ticks far faster than the store needs rewriting */
const SPECIAL_MOB_REPORT_INTERVAL_MS = 1000;

/** Taken even while someone outside our crew holds them */
const CONTESTED_SPECIAL_MOB_IDS = ["cutebee", "goldenbat", "mimic"];

/** Ordinary mobs killed on sight from this level up, after the special mobs */
const LEVELED_MOB_MIN_LEVEL = { harpy: 2 };

var lastSpecialMobReportAt = 0;

/**
 * The scout's reports, written by merchant_scout.29.js.
 * @returns {Object<string, {seenAt?: number, seenSpot?: {map: string, x: number, y: number}}>}
 */
function getScoutReports() {
  return readStore(SCOUT_LS_KEY);
}

/**
 * Whether someone outside our own crew already holds it — their kill, not ours.
 * One that turned on us is ours to finish regardless of who started it.
 * @param {string} [target]
 * @returns {boolean}
 */
function isTakenBySomeoneElse(target) {
  return !!target && !getAlliedNames().has(target);
}

/**
 * @param {string} mtype
 * @param {string} [target]
 * @returns {boolean}
 */
function isLeftToOthers(mtype, target) {
  return (
    isTakenBySomeoneElse(target) && !CONTESTED_SPECIAL_MOB_IDS.includes(mtype)
  );
}

/**
 * Nearest huntable mob already in sight, so a walk is never started for one we
 * could be hitting right now.
 * @returns {object|undefined}
 */
function getSpecialMobInVision() {
  return Object.values(parent.entities)
    .filter(
      (entity) =>
        entity.type === "monster" &&
        !entity.dead &&
        SPECIAL_MOB_IDS.includes(entity.mtype) &&
        !isLeftToOthers(entity.mtype, entity.target),
    )
    .sort((lhs, rhs) => distance(character, lhs) - distance(character, rhs))[0];
}

/**
 * Leveled mob in sight: one we already hold first, then the highest level,
 * so the whole party lands on the same one.
 * @returns {object|undefined}
 */
function getLeveledMobInVision() {
  return Object.values(parent.entities)
    .filter(
      (entity) =>
        entity.type === "monster" &&
        !entity.dead &&
        entity.level >= LEVELED_MOB_MIN_LEVEL[entity.mtype] &&
        !isTakenBySomeoneElse(entity.target),
    )
    .sort(
      (lhs, rhs) =>
        !!rhs.target - !!lhs.target ||
        rhs.level - lhs.level ||
        Number(lhs.id) - Number(rhs.id),
    )[0];
}

/**
 * Freshest scouted sighting still worth walking to.
 * @returns {{mtype: string, map: string, x: number, y: number, seenAt: number}|undefined}
 */
function getSpecialMobSighting() {
  const reports = getScoutReports();
  let best;

  for (const mtype of SPECIAL_MOB_IDS) {
    const report = reports[mtype];

    if (!report?.seenAt || !report.seenSpot) continue;
    if (report.realm && report.realm !== getCurrentServer()) continue;
    if (Date.now() - report.seenAt > SPECIAL_MOB_SIGHTING_TTL_MS) continue;
    if (isLeftToOthers(mtype, report.target)) continue;

    const isDownUntil =
      G.monsters[mtype]?.respawn > 0 &&
      report.respawnEta &&
      report.seenAt <= (report.checkedAt ?? 0);
    if (
      isDownUntil &&
      Date.now() < report.respawnEta + SPECIAL_MOB_RESPAWN_PADDING_MS
    )
      continue;
    if (best && report.seenAt <= best.seenAt) continue;

    best = { mtype, seenAt: report.seenAt, ...report.seenSpot };
  }

  return best;
}

/**
 * Update miniboss info while fighting
 * @param {object} mob
 */
function reportSpecialMobInSight(mob) {
  if (Date.now() - lastSpecialMobReportAt < SPECIAL_MOB_REPORT_INTERVAL_MS)
    return;
  lastSpecialMobReportAt = Date.now();

  updateStoreEntry(SCOUT_LS_KEY, mob.mtype, {
    seenAt: Date.now(),
    seenSpot: { map: character.map, x: mob.real_x, y: mob.real_y },
    target: mob.target,
    realm: getCurrentServer(),
  });
}

/**
 * Drops a miniboss info from merchant upon arrival and not found
 * @param {string} mtype
 */
function forgetSpecialMobSighting(mtype) {
  updateStoreEntry(SCOUT_LS_KEY, mtype, {
    seenAt: undefined,
    seenSpot: undefined,
    checkedAt: Date.now(),
    realm: getCurrentServer(),
  });
}

/**
 * Pins the nearest priority boss in sight, ahead of every other strategy.
 * @returns {Promise<object|undefined>} the outcome, if it owns this tick
 */
async function usePriorityMobStrategy() {
  const boss = getPriorityBossInView();
  return boss ? engage(boss, { isPinned: true }) : undefined;
}

/**
 * Hits a special mob in sight, then a leveled mob, otherwise walks to the
 * freshest scouted special mob.
 * @returns {Promise<object|undefined>} the outcome, if it owns this tick
 */
async function useSpecialMobStrategy() {
  // Every tick, like the farming strategy
  adaptStrategyToParty();

  // Anything already in sight beats walking, including one found mid-trip
  const inVision = getSpecialMobInVision();
  if (inVision) {
    reportSpecialMobInSight(inVision);
    return engage(inVision);
  }

  const leveledMob = getLeveledMobInVision();
  if (leveledMob) return engage(leveledMob);

  if (isTripHeld()) return travelling();

  const sighting = getSpecialMobSighting();
  if (!sighting) return undefined;

  // Standing on the spot with nothing in sight means the report is spent
  if (distance(character, sighting) <= SPECIAL_MOB_ARRIVAL_SLACK) {
    forgetSpecialMobSighting(sighting.mtype);
    return undefined;
  }

  log(`Hunting ${sighting.mtype}`);
  // The chain skips this strategy during its own trip, so the walk watches for other mobs
  advanceSmartMove(sighting, {
    useScare: true,
    stopWatcher: () => {
      const passed = getSpecialMobInVision();
      return (
        (!!passed && passed.mtype !== sighting.mtype) ||
        !!getLeveledMobInVision()
      );
    },
  }).catch(() => {});

  return travelling();
}
