/**
 * A spawn midpoint, as returned by getMonsterSpawns
 * @typedef {{ map: string, x: number, y: number }} SpawnSpot
 */

/**
 * A mini-boss the scout looking for
 * @typedef {object} ScoutTarget
 * @property {SpawnSpot[]} [spotsToCheck] spawn to check for
 * @property {boolean} [goServerhopping=false] scout via realm socket and force a serverhopping - havent implemented
 * @property {boolean} [useTeleportation] allow town-scroll hops between spots
 */

/**
 * What the scout has learned about one mini-boss.
 * @typedef {object} ScoutReport
 * @property {number} [seenAt] Date.now() of the last sighting
 * @property {SpawnSpot} [seenSpot] where it was last seen
 * @property {number} [checkedAt] Date.now() of the last visit to a spot
 * @property {number} [respawnEta] Date.now() plus the longest surge timer
 * @property {string} [target] who it was last seen fighting
 * @property {string} [realm] where it was seen, e.g. "USII"; a report from another realm is skipped
 */

/**
 * Mini-bosses the scout sweeps, keyed by monster id
 * @satisfies {Record<string, ScoutTarget>}
 */
const MINI_BOSSES_TO_SCOUT = {
  skeletor: {
    spotsToCheck: getMonsterSpawns("skeletor"),
    useTeleportation: true,
  },
  mvampire: {
    spotsToCheck: getMonsterSpawns("mvampire"),
    useTeleportation: false, // Moving on his bare foot to check for goldenbat
  },
  goldenbat: {
    spotsToCheck: undefined,
    useTeleportation: true,
  },
  phoenix: {
    spotsToCheck: undefined,
    useTeleportation: true,
  },
  fvampire: {
    spotsToCheck: getMonsterSpawns("fvampire"),
    useTeleportation: true,
  },
  stompy: {
    spotsToCheck: getMonsterSpawns("stompy"),
    useTeleportation: true,
  },
  rharpy: {
    // Spawn box first for the surge, then a loop whose vision covers all of winter_cove
    spotsToCheck: [
      { map: "winter_cove", x: 135, y: -311 },
      { map: "winter_cove", x: 432, y: -1776 },
      { map: "winter_cove", x: -576, y: -1104 },
      { map: "winter_cove", x: 336, y: -768 },
    ],
    useTeleportation: true,
  },
  cutebee: {
    spotsToCheck: [
      ...getMonsterSpawns("crab"),
      ...getMonsterSpawns("crabx"),
      getMonsterSpawns("bee")?.pop(),
      ...getMonsterSpawns("bigbird"),
    ],
    useTeleportation: false,
  },
  // goldenbot: {
  //   spotsToCheck: [{ map: "uhills", x: 328, y: -271 }],
  //   useTeleportation: true,
  // },
  // mimic: {
  //   spotsToCheck: getMonsterSpawns("kobold"),
  //   useTeleportation: true,
  // },
  // paledino: {
  //   spotsToCheck: getMonsterSpawns("odino"),
  //   useTeleportation: true,
  // },
  // manyeye: {
  //   spotsToCheck: getMonsterSpawns("oneeye"),
  //   useTeleportation: true,
  // },
};

const SCOUT_CONFIG = {
  MINI_BOSSES_TO_SCOUT,
  MINI_BOSSES_KEYS: /** @type {(keyof typeof MINI_BOSSES_TO_SCOUT)[]} */ (
    Object.keys(MINI_BOSSES_TO_SCOUT)
  ),
  NEXT_TICK: 15 * 60 * 1000,
  FAIL_TIMEOUT: 6 * 60 * 1000,
  REJECT_TIMEOUT: 15 * 1000,
};

/**
 * Update Scout info to localStorage, merging into whatever is already stored
 * @param {keyof typeof MINI_BOSSES_TO_SCOUT} mobId - the mob to update
 * @param {ScoutReport} mobData - the info of its wherabouts
 */
function updateScoutInfo(mobId, mobData) {
  updateStoreEntry(SCOUT_LS_KEY, mobId, mobData);
}

/**
 * Whether anyone has reported the mob since the given time
 * @param {keyof typeof MINI_BOSSES_TO_SCOUT} mobId
 * @param {number} since Date.now() to compare against
 * @returns {boolean}
 */
function isSightedSince(mobId, since) {
  return (readStore(SCOUT_LS_KEY)[mobId]?.seenAt ?? 0) >= since;
}

/**
 * Sweeping around for information, used within a scheduler/loop
 */
async function scoutSweep() {
  const mobsNearby = Object.values(parent.entities).filter(
    (entity) => entity.type === "monster",
  );
  for (const mob of mobsNearby) {
    if (!(mob.mtype in MINI_BOSSES_TO_SCOUT)) continue;

    updateScoutInfo(mob.mtype, {
      seenAt: Date.now(),
      seenSpot: { map: character.map, x: mob.real_x, y: mob.real_y },
      target: mob.target,
      realm: getCurrentServer(),
    });
  }
}

setInterval(noteRoamingNpcs, 1000);

async function merchantScoutingLoop() {
  if (
    !hasVisitedBank ||
    isOnDuty() ||
    isAwaitingParcel() ||
    isAdvanceSmartMoving ||
    smart.moving ||
    shouldGoChilling() ||
    serverCurrentlyHasLiveEvent() ||
    isCaveRunOpen()
  ) {
    setTimeout(merchantScoutingLoop, SCOUT_CONFIG.REJECT_TIMEOUT);
    return;
  }

  let nextDelay = SCOUT_CONFIG.NEXT_TICK;

  const lock = takeDuty(DUTY.ERRAND);
  // A full sweep outlasts DUTY_STALE_MS, so the watchdog needs telling
  const scoutSweepInterval = setInterval(() => {
    renewDuty(lock);
    scoutSweep();
  }, 500);

  try {
    // Moving around spots to sweep to mini bosses
    // The priority is currently following the order defined in the config
    for (const miniBossKey of SCOUT_CONFIG.MINI_BOSSES_KEYS) {
      const miniBossConfig = MINI_BOSSES_TO_SCOUT[miniBossKey];
      if (!miniBossConfig.spotsToCheck) continue;

      // Once it is sighted, its remaining spots have nothing left to tell
      const routeStartedAt = Date.now();
      const isSighted = () => isSightedSince(miniBossKey, routeStartedAt);

      for (const spotToCheck of miniBossConfig.spotsToCheck) {
        await advanceSmartMove(spotToCheck, {
          useTown: miniBossConfig.useTeleportation,
          speed: miniBossConfig.useTeleportation ? character.speed : 250, // prevent town
          stopWatcher: isSighted,
        });

        if (isSighted()) break;

        updateScoutInfo(miniBossKey, { checkedAt: Date.now() });

        // Trash sharing the spawn area respawns far faster, so the longest
        // timer is the mini-boss we came for
        const times = await useTemporalSurge();
        if (times && times.length) {
          updateScoutInfo(miniBossKey, {
            respawnEta: Date.now() + Math.max(...times),
          });
        }
      }
    }
  } catch (e) {
    console.warn(`Scout Routine is postponed`, e);
    nextDelay = SCOUT_CONFIG.FAIL_TIMEOUT;
  } finally {
    releaseDuty(lock);
    clearInterval(scoutSweepInterval);
    setTimeout(merchantScoutingLoop, nextDelay);
  }
}
