const MAGIPORT_IGNORE_LIST = ["bank", "bank_u", "bank_b", "jail"];

/** Maps a path may not enter, pass through, or end on, unless smartMove is given its own; the merchant banks on bank_u */
const DEFAULT_AVOID_MAPS = Object.freeze(
  character.ctype === "merchant" ? [] : ["bank_u"],
);

/** What ALPathfinder's deserializer wants on every map in G, and its stand-ins */
const PATHFINDER_MAP_DEFAULTS = Object.freeze({
  name: "",
  doors: [],
  spawns: [],
});

/** The way over to the icegolem, part of the pathfinder's own graph; same shape as COVE_CROSSINGS */
const RIVER_CROSSING = Object.freeze(["winterland", 721, 277, 737, 352, 20]);

/**
 * Straight walks through walls into winter_cove's sealed pockets, both ways:
 * [map, x1, y1, x2, y2, slowest speed the server's red_zone lets across].
 * Used only where no ordinary path exists. From earthiverse's ALClient.
 */
const COVE_CROSSINGS = Object.freeze([
  ["winter_cove", -607, -352, -729, -379, 80],
  ["winter_cove", -519, -1368, -585, -1475, 84],
  ["winter_cove", -423, -1720, -505, -1811, 79],
  ["winter_cove", -39, -1976, -153, -1955, 51],
  ["winter_cove", 41, -2040, 41, -2163, 66],
  ["winter_cove", 649, -347, 567, -256, 83],
  ["winter_cove", -287, -907, -337, -800, 73],
  ["winter_cove", -167, -896, -249, -939, 32],
  ["winter_cove", 7, -1024, 73, -1107, 57],
  ["winter_cove", 87, -1160, 185, -1203, 52],
  ["winter_cove", 247, -1203, 345, -1211, 44],
  ["winter_cove", 169, -1240, 71, -1315, 83],
  ["winter_cove", -23, -1336, -57, -1344, 5],
  ["winter_cove", -239, -1360, -305, -1379, 14],
  ["winter_cove", 329, -1744, 287, -1803, 26],
  ["winter_cove", 193, -1872, 119, -1955, 66],
  ["winter_cove", 313, -1619, 247, -1528, 67],
  ["winter_cove", 217, -1512, 151, -1587, 50],
]);

/** Tunables used across the smartMove implementation */
const SMART_MOVE_CONFIG = Object.freeze({
  // Pathing / walk loop
  MIN_PATHING_SPEED: 40, // floor for pathfinding speed so slow characters still consider town routes
  ARRIVED_DISTANCE: 10, // already close enough to the destination, skip the move entirely
  MAGICAL_WAIT_MS: 500, // walk loop poll while a blink/magiport is in flight
  LOOP_DEBUG: false,

  // Taut walking (_walkTautStep)
  TAUT_HORIZON: 600, // farthest path node within this is what each taut step aims at
  TAUT_MAX_STALLS: 2, // taut steps that leave us in place before the node is walked as given
  TAUT_STALL_DISTANCE: 2,

  // Wall crossings (_isCrossing, _holdMovesUntil)
  CROSSING_MATCH_DISTANCE: 10, // a move passing this close to a crossing's middle is on it
  CROSSING_TIMEOUT_SLACK_MS: 1000,

  // Magiport (_magiportCheck)
  MAGIPORT_CHECK_INTERVAL_MS: 200,
  MAGIPORT_MAGE_NEAR_DEST_DISTANCE: 200, // mage counts as "parked at the destination" within this
  MAGIPORT_MIN_WORTH_DISTANCE: 100, // closer than this to the mage, walking is cheaper than a port
  MAGIPORT_WAIT_TIMEOUT: 3500, // wait after send_cm before checking whether the port landed
  MAGIPORT_ARRIVAL_DISTANCE: 300, // landed within this of the destination = the port worked
  MAGIPORT_INFO_STALE_MS: 2000, // the mage's published spot older than this may not be where the port lands

  // Blink (_blinkCheck and the in-path blink segment)
  BLINK_CHECK_INTERVAL_MS: 200,
  BLINK_MIN_WORTH_DISTANCE: 200, // floor under isBlinkWorth: the landing is random
  BLINK_MP_WAIT_TIMEOUT_MS: 15_000, // how long a blink path segment waits for mp/cooldown
  BLINK_SEGMENT_MAX_ATTEMPTS: 3, // give up on a required blink segment after this many failures

  // Scare / stop watcher
  SCARE_INTERVAL_MS: 1000,
  STOP_WATCHER_INTERVAL_MS: 500,

  // Transport / town
  TRANSPORT_DOOR_REACH: 35, // server is_door_close allows 40 from the door's spawn or box
  NEW_MAP_TIMEOUT_MS: 5000, // waitForNewMap default timeout
  TOWN_MAX_RETRIES: 3,
  TOWN_RETRY_DELAY_MS: 300,

  // getStandablePointNear
  STANDABLE_SEARCH_STEP: 4,
  STANDABLE_SEARCH_RADIUS: 120,
  STANDABLE_CLEARANCE: 20,
});

class StrategicSmartMove {
  constructor() {
    this.pathfinder = parent.caracAL.ALPathfinder;
    this.patchedMaps = new Set();
    this.standablePoints = new Map();
    this.preparePathfinder();
    this.scareInterval = undefined;
    this.isDoingSomethingMagical = false;
    this.blinkLoop = undefined;
    this.magiportLoop = undefined;
    this.watcherInterval = undefined;
    this.isSmartMoving = false;
    this.townEpoch = 0;
    this.crossing = undefined;
    this.crossingLegs = new Map();
    this.guardCrossings();
    this.watchStrandedMoves();
  }

  /**
   * Holds every move, stop() included, while a wall is being crossed: the
   * server jails whoever sends one from inside it.
   */
  guardCrossings() {
    const move = parent.move;
    parent.move = (x, y, code) => this.crossing ?? move(x, y, code);
  }

  /** @returns {boolean} whether a straight move, by default from where we stand, runs through a crossing */
  _isCrossing(
    goingX,
    goingY,
    { x, y, map } = {
      x: character.real_x,
      y: character.real_y,
      map: character.map,
    },
    crossings = [RIVER_CROSSING, ...COVE_CROSSINGS],
  ) {
    const dx = goingX - x;
    const dy = goingY - y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) return false;

    return crossings.some(([cheatMap, x1, y1, x2, y2]) => {
      if (cheatMap !== map) return false;
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const along = ((midX - x) * dx + (midY - y) * dy) / lengthSquared;
      const t = Math.min(1, Math.max(0, along));
      return (
        Math.hypot(x + t * dx - midX, y + t * dy - midY) <=
        SMART_MOVE_CONFIG.CROSSING_MATCH_DISTANCE
      );
    });
  }

  /**
   * @param {Promise} walk - the crossing move
   * @param {number} length - how far it goes
   */
  _holdMovesUntil(walk, length) {
    const timeout =
      (2000 * length) / character.speed +
      SMART_MOVE_CONFIG.CROSSING_TIMEOUT_SLACK_MS;
    const crossing = Promise.race([walk.catch(() => {}), sleep(timeout)]).then(
      () => {
        if (this.crossing === crossing) this.crossing = undefined;
      },
    );
    this.crossing = crossing;
  }

  /**
   * Rejects the walk in flight when the client stops us without settling it —
   * death and a cave pause both do — so the walk loop still reaches cleanUp.
   */
  watchStrandedMoves() {
    const reject = (reason) => {
      if (!isAdvanceSmartMoving) return;
      parent.reject_deferreds("move", { failed: true, reason });
    };

    character.on("death", () => reject("death"));
    character.on("cave", (state) => {
      if (state?.paused) reject("cave_paused");
    });
  }

  /**
   * G with every map carrying the fields the pathfinder insists on. One map
   * without them traps the whole rebuild, not just itself.
   * @returns {object}
   */
  _pathfinderView() {
    const maps = {};

    for (const name in parent.G.maps) {
      const map = parent.G.maps[name];
      const missing = Object.keys(PATHFINDER_MAP_DEFAULTS).filter(
        (field) => !map[field],
      );

      if (!missing.length) {
        maps[name] = map;
        continue;
      }

      maps[name] = { ...map };
      for (const field of missing)
        maps[name][field] = PATHFINDER_MAP_DEFAULTS[field];

      if (!this.patchedMaps.has(name)) {
        this.patchedMaps.add(name);
        console.warn(`[pathfinder] ${name} arrived without ${missing.join(", ")}`);
      }
    }

    return { ...parent.G, maps };
  }

  /**
   * Rebuilds the graph from whatever G currently holds.
   * @returns {boolean} whether the graph is now standing
   */
  preparePathfinder() {
    this.pathfinder.clear();
    this.preparedMaps = new Set();

    // prepare only bakes cheat paths that already exist into the graph
    this.pathfinder.addCheatPath(...RIVER_CROSSING.slice(0, 5));

    try {
      this.pathfinder.prepare(this._pathfinderView());
    } catch (error) {
      console.warn("Pathfinder rebuild refused", error);
      return false;
    }

    // What the graph was built from
    this.preparedMaps = new Set(Object.keys(parent.G.geometry));

    return true;
  }

  /**
   * Rebuilds once for a map the graph has never seen, e.g. a generated floor.
   * @param {...string} maps
   */
  refreshPathfinderFor(...maps) {
    const unknown = maps.filter(
      (map) => map && !this.preparedMaps.has(map) && parent.G.geometry[map],
    );
    if (!unknown.length) return;

    // A refused add refuses the same way next tick, so it counts as seen
    if (typeof this.pathfinder.prepareMap !== "function") {
      this.preparePathfinder();
    } else {
      const view = this._pathfinderView();
      for (const map of unknown) {
        try {
          this.pathfinder.prepareMap(view, map);
        } catch (error) {
          console.warn(`Pathfinder refused ${map}`, error);
        }
      }
    }
    for (const map of unknown) this.preparedMaps.add(map);
  }

  /**
   * Helper to find the door leading to a specific map from the current map
   * @param {*} map destination map id
   * @param {*} fromMap door search source map, defaults to character's current map
   * @returns a closest door object with `map`, `x`, and `y` of the door leading to the destination map, or undefined if no such door exists
   */
  _findDoorTo(map, fromMap = character.map) {
    const doors = G.maps[fromMap].doors || [];

    const closest = doors
      .filter((d) => d[4] === map)
      .sort(
        (lhs, rhs) =>
          distance(character, { x: lhs[0], y: lhs[1] }) -
          distance(character, { x: rhs[0], y: rhs[1] }),
      )
      .shift(); // smallest distance first

    if (!closest) return undefined;

    const spawn = G.maps[fromMap].spawns?.[closest[6]];
    return {
      map: closest[4],
      x: closest[0],
      y: closest[1],
      raw: closest,
      spawn: spawn && { map: fromMap, x: spawn[0], y: spawn[1] },
    };
  }

  /**
   * The server's is_door_close: within reach of the door's own spawn, or of its
   * box from our 26x35 one. A door's centre can sit outside the walkable area.
   * @param {Object} door - from _findDoorTo
   * @returns {boolean}
   */
  _isDoorClose(door) {
    const reach = SMART_MOVE_CONFIG.TRANSPORT_DOOR_REACH;
    const x = character.real_x;
    const y = character.real_y;
    if (door.spawn && Math.hypot(x - door.spawn.x, y - door.spawn.y) < reach)
      return true;
    const [doorX, doorY, width, height] = door.raw;
    const gapX = Math.max(Math.abs(x - doorX) - (width + 26) / 2, 0);
    const gapY = Math.max(Math.abs(y - doorY) - (height + 35) / 2, 0);
    return Math.hypot(gapX, gapY) < reach;
  }

  /**
   * Now using alpathfinder's isWalkable to check if the coordinate is standable
   */
  isStandablePoint(position) {
    return this.pathfinder.isWalkable(position.map, position.x, position.y);
  }

  _isClearPoint({ map, x, y }) {
    const clearance = SMART_MOVE_CONFIG.STANDABLE_CLEARANCE;
    return [
      [0, 0],
      [clearance, 0],
      [-clearance, 0],
      [0, clearance],
      [0, -clearance],
    ].every(([dx, dy]) =>
      this.pathfinder.isWalkable(map, x + dx, y + dy),
    );
  }

  /** @returns {{map: string, x: number, y: number}|undefined} the closest point to `position` a path can end on */
  getStandablePointNear(position) {
    const key = `${position.map}:${position.x}:${position.y}`;
    if (!this.standablePoints.has(key))
      this.standablePoints.set(key, this._searchStandablePoint(position));

    const point = this.standablePoints.get(key);
    return point && { ...point };
  }

  _searchStandablePoint({ map, x, y }) {
    if (this._isClearPoint({ map, x, y })) return { map, x, y };

    const { STANDABLE_SEARCH_STEP: step, STANDABLE_SEARCH_RADIUS: maxRadius } =
      SMART_MOVE_CONFIG;
    for (let radius = step; radius <= maxRadius; radius += step) {
      const count = Math.ceil((2 * Math.PI * radius) / step);
      for (let i = 0; i < count; i++) {
        const angle = (2 * Math.PI * i) / count;
        const point = {
          map,
          x: Math.round(x + radius * Math.cos(angle)),
          y: Math.round(y + radius * Math.sin(angle)),
        };
        if (this._isClearPoint(point)) return point;
      }
    }
  }

  /**
   * Returns spawns data for the given monster
   *
   * @param {string} monster
   * @param {Object} g
   * @returns {Array<{ map: string, x: number, y: number }>}
   */
  getMonsterSpawns(monster, g = parent.G) {
    const spawns = [];

    for (const [mapKey, gMap] of Object.entries(g.maps)) {
      if (gMap.ignore) continue; // Ignore map
      if (!gMap.monsters) continue; // No monsters on map

      for (const mapMonster of gMap.monsters) {
        if (mapMonster.type !== monster) continue; // Different monster

        const boundaries = mapMonster.boundaries ?? [
          [mapKey, ...mapMonster.boundary],
        ];

        for (const [map, x1, y1, x2, y2] of boundaries) {
          spawns.push({
            map,
            x: (x1 + x2) / 2,
            y: (y1 + y2) / 2,
          });
        }
      }
    }

    return spawns;
  }

  /**
   * Pathfinding using earth's ALPathfinder
   * @param {Object} toPosition includes `x`, `y` and `map`
   * @param {Object} [pathOptions] - alpathfinder's getPath options
   * @param {number} [pathOptions.speed] - default: character's speed
   * @param {string[]} [pathOptions.avoidMaps] - maps the path may not enter, pass through, or end on
   * @param {boolean} [pathOptions.avoidTown] - plan no town warp
   * @param {number} [pathOptions.getWithin] - end the path this close to the target
   * @param {boolean} [pathOptions.useRiverCrossing] - false drops a path over RIVER_CROSSING
   */
  pathfinderGetPath(
    toPosition,
    {
      speed = character.speed,
      avoidMaps = DEFAULT_AVOID_MAPS,
      avoidTown = false,
      getWithin,
      useRiverCrossing = true,
    } = {},
  ) {
    this.refreshPathfinderFor(character.map, toPosition.map);

    const options = { speed, avoidMaps: [...avoidMaps], avoidTown, getWithin };
    const path = this._getPath(character, toPosition, options);
    if (!useRiverCrossing && this._crossesRiver(path)) return;
    return path?.length
      ? path
      : (this._getCrossingPath(toPosition, options) ?? path);
  }

  /** @returns {boolean} whether the path walks over RIVER_CROSSING */
  _crossesRiver(path) {
    return !!path?.some((to, i) => {
      const from = path[i - 1] ?? {
        map: character.map,
        x: character.real_x,
        y: character.real_y,
      };
      return (
        to.method === "move" &&
        from.map === to.map &&
        this._isCrossing(to.x, to.y, from, [RIVER_CROSSING])
      );
    });
  }

  _getPath(from, to, options) {
    return this.pathfinder.getPath(
      from.map,
      from.x,
      from.y,
      to.map,
      to.x,
      to.y,
      options,
    );
  }

  /** The walk between two crossings' ends, which never changes */
  _getCrossingLeg(from, to, options) {
    const key = [from.map, from.x, from.y, to.x, to.y].join();
    if (!this.crossingLegs.has(key))
      this.crossingLegs.set(
        key,
        this._getPath(from, to, {
          ...options,
          avoidTown: true,
          getWithin: undefined,
        }),
      );
    return this.crossingLegs.get(key);
  }

  /**
   * Path through the cove's walls. Dijkstra over the crossings, costed by the
   * speed each needs: red_zone carries over from one to the next, so the sum
   * has to stay within our own speed.
   * @param {Object} toPosition - includes `x`, `y` and `map`
   * @param {Object} options - alpathfinder's getPath options
   * @returns {Array<Object> | undefined}
   */
  _getCrossingPath(toPosition, options) {
    const isNear = ([map]) => map === character.map || map === toPosition.map;
    if (!COVE_CROSSINGS.some(isNear) || !this.isStandablePoint(toPosition))
      return;

    const node = (map, x, y) => ({ map, x, y, method: "move" });
    const crossings = COVE_CROSSINGS.filter(isNear).flatMap(
      ([map, x1, y1, x2, y2, cost]) => [
        { from: node(map, x1, y1), to: node(map, x2, y2), cost },
        { from: node(map, x2, y2), to: node(map, x1, y1), cost },
      ],
    );

    const queue = [{ cost: 0, path: [] }];
    while (queue.length) {
      queue.sort((lhs, rhs) => lhs.cost - rhs.cost);
      const { cost, path, end } = queue.shift();

      if (end) {
        const lastLeg = this._getPath(end, toPosition, options);
        if (lastLeg?.length) return [...path, ...lastLeg];
      }

      for (const crossing of crossings) {
        const total = cost + crossing.cost;
        if (total > character.speed || total >= (crossing.best ?? Infinity))
          continue;
        const leg = end
          ? this._getCrossingLeg(end, crossing.from, options)
          : this._getPath(character, crossing.from, options);
        if (!leg?.length) continue;

        crossing.best = total;
        queue.push({
          cost: total,
          path: [...path, ...leg, crossing.from, crossing.to],
          end: crossing.to,
        });
      }
    }
  }

  /**
   * Unsafe move - using within Strategic Smart Move for crossing smap wall
   * @param {number} goingX - Destination x coordinate
   * @param {number} goingY - Destination y coordinate
   */
  async unsafeMove(goingX, goingY) {
    while (this.crossing) await this.crossing;

    const isCrossing = this._isCrossing(goingX, goingY);
    const length = distance(character, { x: goingX, y: goingY });
    const map = parent.character.map;
    const geo = parent.G.geometry[map];
    delete parent.G.geometry[map];
    let promise;
    try {
      promise = parent.move(goingX, goingY, true);
    } finally {
      parent.G.geometry[map] = geo;
    }
    if (isCrossing) this._holdMovesUntil(promise, length);
    return promise;
  }

  /**
   * Use town to teleport back to the first spawn of the map with retries
   * @param {Object} [options={}] - Optional configuration.
   * @param {number} [options.maxRetries=SMART_MOVE_CONFIG.TOWN_MAX_RETRIES] - Maximum number of retry attempts.
   * @param {number} [options.retryDelay=SMART_MOVE_CONFIG.TOWN_RETRY_DELAY_MS] - Delay (ms) between retries.
   * @param {boolean} [options.walkOnFail=true] - whether to walk to the spawn once every retry failed
   * @returns {Promise<boolean>} whether the town landed
   */
  async useTownWithRetry({
    maxRetries = SMART_MOVE_CONFIG.TOWN_MAX_RETRIES,
    retryDelay = SMART_MOVE_CONFIG.TOWN_RETRY_DELAY_MS,
    walkOnFail = true,
  } = {}) {
    const epoch = this.townEpoch;
    const session = this.smartMoveSession;
    const aborted = () =>
      this.townEpoch !== epoch || session !== this.smartMoveSession;

    let attempts = 0;
    const mapData = parent.G.maps[character.map];

    while (attempts++ < maxRetries) {
      if (aborted()) return false;

      const landed = await town().then(
        (result) => !result?.failed,
        () => false,
      );

      if (aborted()) return false;
      if (landed) return true;

      await sleep(retryDelay);
    }

    if (walkOnFail && mapData.spawns?.length && !aborted())
      await this.walkOnMap(
        { x: mapData.spawns[0][0], y: mapData.spawns[0][1] },
        aborted,
      );
    return false;
  }

  /**
   * Taut path to a point of our map, else alpathfinder's when it is walk-only.
   * @param {Object} point - includes `x`, `y` and `map`
   * @param {string[]} [avoidMaps]
   * @returns {Array<Object> | undefined} the move segments, or undefined when neither walks there
   */
  _walkOnlyPath(point, avoidMaps) {
    const taut = getTautPath(
      character.map,
      { x: character.real_x, y: character.real_y },
      point,
    );
    if (taut?.length)
      return taut.map(({ x, y }) => ({
        map: character.map,
        x,
        y,
        method: "move",
      }));

    const path = this.pathfinderGetPath(point, { avoidMaps, avoidTown: true });
    if (!Array.isArray(path) || path.some((node) => node.method !== "move"))
      return;
    return path;
  }

  /**
   * Walk-only path up to the door to `map` when we stand too far from it to transport.
   * @param {string} map - the map the door leads to
   * @param {string[]} [avoidMaps]
   * @returns {Array<Object> | undefined} the path, or undefined when near enough or not walk-only
   */
  _doorWalk(map, avoidMaps) {
    const door = this._findDoorTo(map);
    if (!door || this._isDoorClose(door)) return;

    return this._walkOnlyPath(
      door.spawn ?? { map: character.map, x: door.x, y: door.y },
      avoidMaps,
    );
  }

  /**
   * Walks to a point of the current map within the running session; a nested
   * smartMove would end it. Native smart_move only when no walk path exists.
   * @param {{x: number, y: number}} point
   * @param {() => boolean} aborted - whether the walk was cancelled
   */
  async walkOnMap({ x, y }, aborted) {
    const point = { map: character.map, x, y };

    const path = this._walkOnlyPath(point);
    if (!path) {
      await smart_move(point).catch((e) => console.warn(e));
      return;
    }

    for (const node of path) {
      if (aborted()) return;
      await this.unsafeMove(node.x, node.y);
    }
  }

  /** Cancel any in-flight town channel + retry loop. Does NOT disable future towns. */
  cancelTown() {
    this.townEpoch++;
    stop("town").catch(() => {}); // returns a deferred; swallow it
  }

  // Mage Utils

  /**
   * Whether the mage is currently running, so its location snapshot is live
   * @returns {boolean} true if the mage character is online
   */
  isMageOnline() {
    if (parent.caracAL) return !!parent.caracAL.siblings?.includes(MAGE);
    return !!get_active_characters()[MAGE];
  }

  /**
   * Get Mage Information
   * @returns mage information from localStorage or from iframe, undefined if the mage is offline
   */
  getMageInfo() {
    if (!this.isMageOnline()) return undefined;
    return getCharacterInfo(MAGE);
  }

  /**
   * Check Mage condition before blinking
   * @returns true if mage can blink, never mid-loot
   */
  canBlink() {
    return (
      character.ctype === "mage" &&
      character.mp >= G.skills["blink"].mp &&
      !is_on_cooldown("blink") &&
      !isLooting
    );
  }

  /**
   * Blink trades its mp for the walk it skips; mp is priced in the seconds our
   * mp income needs to win it back, and regen the cap would waste is free.
   * @param {number} pathLength - the walk the blink skips
   * @returns {boolean}
   */
  isBlinkWorth(pathLength) {
    if (pathLength <= SMART_MOVE_CONFIG.BLINK_MIN_WORTH_DISTANCE) return false;
    const income =
      typeof getMpIncome === "function"
        ? getMpIncome()
        : G.skills.regen_mp.output / 4;
    const savedS = pathLength / character.speed;
    const regained = income * savedS;
    const { mp, max_mp: maxMp } = character;
    const blinkMp =
      G.skills.blink.mp * (1 - (character.mp_reduction ?? 0) / 100);
    const mpLost =
      Math.min(maxMp, mp + regained) -
      Math.min(maxMp, mp - blinkMp + regained);
    return regained >= mpLost;
  }

  /**
   * @param {Object} toPosition - resolved destination with `map`, `x`, `y`
   * @returns {boolean} whether the mage is parked at the destination with mp to port us
   */
  canMagiportTo(toPosition) {
    const mageInfo = this.getMageInfo();
    return (
      !!mageInfo &&
      Date.now() - mageInfo.at < SMART_MOVE_CONFIG.MAGIPORT_INFO_STALE_MS &&
      mageInfo.map === toPosition.map &&
      distance(toPosition, mageInfo) <
        SMART_MOVE_CONFIG.MAGIPORT_MAGE_NEAR_DEST_DISTANCE &&
      distance(character, mageInfo) >=
        SMART_MOVE_CONFIG.MAGIPORT_MIN_WORTH_DISTANCE &&
      // Only forward: landing on the mage must leave us nearer the destination
      distance(character, toPosition) - distance(mageInfo, toPosition) >=
        SMART_MOVE_CONFIG.MAGIPORT_MIN_WORTH_DISTANCE &&
      mageInfo.mp > magiportReserveMp(mageInfo) &&
      !MAGIPORT_IGNORE_LIST.includes(character.map) // Avoid magiporting in ignore maps
    );
  }

  /**
   * Recurring check (1s) that asks the mage for a magiport once it is parked
   * near the destination.
   * @param {number} session - the smartMove session this loop belongs to
   * @param {Object} toPosition - resolved destination with `map`, `x`, `y`
   */
  async _magiportCheck(session, toPosition) {
    if (session !== this.smartMoveSession) return;

    if (SMART_MOVE_CONFIG.LOOP_DEBUG) console.warn("magiport tick", session);

    if (this.canMagiportTo(toPosition)) {
      this.isDoingSomethingMagical = true;
      try {
        if (character.ctype === "rogue" && character.s.invis) {
          await stop("invis");
        }

        console.warn(`Whoosh! #${session}`);
        send_cm(MAGE, "magiport");
        stop();
        await this.waitForNewMap(
          "magiport",
          SMART_MOVE_CONFIG.MAGIPORT_WAIT_TIMEOUT,
        ).catch((e) => console.warn("magiport timeout error", e));

        if (
          character.map === toPosition.map &&
          distance(character, toPosition) <
            SMART_MOVE_CONFIG.MAGIPORT_ARRIVAL_DISTANCE
        ) {
          if (
            this.pathfinder.canWalkPath(
              character.map,
              character.x,
              character.y,
              toPosition.x,
              toPosition.y,
            )
          )
            await this.unsafeMove(toPosition.x, toPosition.y); // Move after magiport to correct position in case of random spawn
          this.cleanUp(session);
          this.cancelTown();
          return;
        }

        console.warn(`Magiport didn't land #${session}, resuming walk`);
      } catch (e) {
        console.warn(`Magiport branch failed #${session}:`, e);
      } finally {
        this.isDoingSomethingMagical = false;
      }
    }

    // Recursive timeout to check for magiport availability every second
    if (session !== this.smartMoveSession || !this.isSmartMoving) return;
    this.magiportLoop = setTimeout(
      () => this._magiportCheck(session, toPosition),
      SMART_MOVE_CONFIG.MAGIPORT_CHECK_INTERVAL_MS,
    );
  }

  /**
   * Recurring check (1s) that blinks the mage past the remaining same-map
   * segments of the path, skipping the walked segments via `progress`.
   * @param {number} session - the smartMove session this loop belongs to
   * @param {Array<Object>} pathFindingResult - the path segments being walked
   * @param {{segmentIndex: number}} progress - segment cursor shared with the walking loop
   */
  async _blinkCheck(session, pathFindingResult, progress) {
    if (
      progress.segmentIndex >= pathFindingResult.length ||
      !this.isSmartMoving ||
      session !== this.smartMoveSession
    ) {
      clearTimeout(this.blinkLoop);
      return;
    }

    const reschedule = () => {
      if (session !== this.smartMoveSession || !this.isSmartMoving) return;
      this.blinkLoop = setTimeout(
        () => this._blinkCheck(session, pathFindingResult, progress),
        SMART_MOVE_CONFIG.BLINK_CHECK_INTERVAL_MS,
      );
    };

    // The walk loop is mid-blink/magiport - don't stack a second cast on top of it
    if (this.isDoingSomethingMagical) return reschedule();

    if (SMART_MOVE_CONFIG.LOOP_DEBUG) console.warn("blink tick", session);

    let lastIndex = progress.segmentIndex;
    const currentMap = character.map;

    for (
      let searchIndex = lastIndex;
      searchIndex < pathFindingResult.length;
      searchIndex++
    ) {
      if (pathFindingResult[searchIndex].map === currentMap) {
        lastIndex = searchIndex;
        if (
          searchIndex + 1 < pathFindingResult.length &&
          pathFindingResult[searchIndex + 1].method === "town"
        ) {
          lastIndex = searchIndex + 1;
        }
      }
    }

    const blinkSegment = pathFindingResult[lastIndex];
    let blinkLocation;

    if (blinkSegment && blinkSegment.method === "move") {
      blinkLocation = blinkSegment;
    }

    if (blinkSegment && blinkSegment.method === "town") {
      const mapData = parent.G.maps[currentMap];
      if (mapData.spawns?.length) {
        blinkLocation = {
          map: blinkSegment.map,
          x: mapData.spawns[0][0],
          y: mapData.spawns[0][1],
        };
      } else {
        console.log(
          `No spawn data for town segment ${blinkSegment.map}, skipping blink`,
        );
        return reschedule();
      }
    }

    let pathLength = 0;
    let from = character;
    for (let index = progress.segmentIndex; index <= lastIndex; index++) {
      const segment = pathFindingResult[index];
      if (segment?.method !== "move" || segment.map !== currentMap) continue;
      pathLength += distance(from, { x: segment.x, y: segment.y });
      from = segment;
    }
    if (blinkLocation)
      pathLength += distance(from, { x: blinkLocation.x, y: blinkLocation.y });

    try {
      if (
        blinkLocation &&
        !is_on_cooldown("blink") &&
        !isLooting &&
        character.mp > parent.G.skills["blink"].mp + magiportReserveMp() &&
        this.isBlinkWorth(pathLength)
      ) {
        console.warn(
          `Blinking to ${blinkLocation.map} (${blinkLocation.x}, ${blinkLocation.y})`,
        );
        this.isDoingSomethingMagical = true;
        this.cancelTown();
        const landing = this.waitForNewMap("blink").then(
          () => true,
          (e) => console.warn(e) ?? false,
        );
        await castBlink([blinkLocation.x, blinkLocation.y]);
        if (await landing)
          this._resyncProgress(pathFindingResult, progress, lastIndex + 1);
      }
    } catch (e) {
      console.warn("Error while blinking:", e);
    } finally {
      this.isDoingSomethingMagical = false;
    }

    reschedule();
  }

  /**
   * After a landing, continues from the farthest move segment ahead, on this
   * map, we can walk to in a straight line; else from the expected one.
   * @param {Array<Object>} pathFindingResult
   * @param {{segmentIndex: number}} progress
   * @param {number} expectedIndex - the segment the landing should put us before
   */
  _resyncProgress(pathFindingResult, progress, expectedIndex) {
    let reachable;
    for (
      let index = progress.segmentIndex;
      index < pathFindingResult.length;
      index++
    ) {
      const segment = pathFindingResult[index];
      if (segment.map !== character.map) break;
      if (segment.method === "town" || segment.method === "blink") continue;
      if (segment.method !== "move") break;
      if (
        this.pathfinder.canWalkPath(
          character.map,
          character.real_x,
          character.real_y,
          segment.x,
          segment.y,
        )
      )
        reachable = index;
    }
    progress.segmentIndex = reachable ?? expectedIndex;
  }

  /**
   * Walks one corner of the taut path toward the farthest node of the current
   * same-map run within TAUT_HORIZON. The cursor jumps to that node, and past
   * it once it is reached.
   * @param {Array<Object>} pathFindingResult - the path segments being walked
   * @param {{segmentIndex: number, tautStalls?: number}} progress - segment cursor shared with the blink loop
   * @returns {Promise<boolean>} false when the segment should be walked as given
   */
  async _walkTautStep(pathFindingResult, progress) {
    if ((progress.tautStalls ?? 0) >= SMART_MOVE_CONFIG.TAUT_MAX_STALLS)
      return false;

    const idx = progress.segmentIndex;
    let horizon = idx;
    for (let j = idx; j < pathFindingResult.length; j++) {
      const node = pathFindingResult[j];
      if (node.method !== "move" || node.map !== character.map) break;
      if (distance(character, node) > SMART_MOVE_CONFIG.TAUT_HORIZON) break;
      horizon = j;
    }

    const step = getTautStep(pathFindingResult[horizon]);
    if (!step) return false;

    if (progress.segmentIndex === idx) progress.segmentIndex = horizon;

    const beforeX = character.real_x;
    const beforeY = character.real_y;
    await this.unsafeMove(step.x, step.y);

    const walked = Math.hypot(
      character.real_x - beforeX,
      character.real_y - beforeY,
    );
    if (walked < SMART_MOVE_CONFIG.TAUT_STALL_DISTANCE) {
      progress.tautStalls = (progress.tautStalls ?? 0) + 1;
      return true;
    }

    progress.tautStalls = 0;
    if (step.isGoal && progress.segmentIndex === horizon)
      progress.segmentIndex = horizon + 1;
    return true;
  }

  /**
   * Throws when a map-changing segment left us anywhere but the map it leads
   * to, so the rest of the path is never walked on the wrong map.
   * @param {Object} segment - an enter or leave path node
   */
  _assertArrivedOn(segment) {
    if (character.map === segment.map) return;
    throw new Error(
      `${segment.method} to ${segment.map} left us on ${character.map}`,
    );
  }

  waitForNewMap(effect, timeout = SMART_MOVE_CONFIG.NEW_MAP_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        parent.socket.off("new_map", handler);
      };
      function handler(data) {
        if (effect !== undefined && data.effect !== effect) return; // not ours, keep waiting
        cleanup();
        resolve(data);
      }
      timer = setTimeout(() => {
        cleanup();
        reject(new Error("new_map timeout"));
      }, timeout);
      parent.socket.on("new_map", handler); // .on, not .once
    });
  }

  async transport(map, spawn) {
    const door = this._findDoorTo(map);

    // Walk to the door's spawn first; a failed walk still tries the door
    if (door && !this._isDoorClose(door)) {
      const spot = door.spawn ?? door;
      console.warn(
        `Too far from door to ${map} (${Math.round(
          distance(character, spot),
        )} units). Moving...`,
      );
      await smart_move({ x: spot.x, y: spot.y }).catch((e) =>
        console.warn(`Walk to the door to ${map} failed:`, e),
      );
    }

    const waitPromise = this.waitForNewMap();
    const answer = parent.push_deferred("transport");
    parent.socket.emit("transport", { to: map, s: spawn });
    // Settles early only on a refusal; success and in_progress wait for new_map
    const refusal = answer.then(
      (result) => (result?.failed ? result : waitPromise),
      (result) => result ?? { failed: true },
    );

    try {
      const result = await Promise.race([waitPromise, refusal]);
      if (result?.failed)
        console.warn(
          `Transport to ${map} refused:`,
          result.reason ?? result.response,
        );
    } catch (error) {
      console.warn("Transport timeout! Current map:", character.map);
    }
  }

  /**
   * @param {string | Object} toPosition - the monster id or map or coordinates object to move to
   * @param {*} extraOptions - extra settings
   * @param {boolean} extraOptions.useBlink - whether to use blink for the last segment, default: true
   * @param {boolean} extraOptions.useMagiport - whether to use magiport for the last segment if blink is unavailable, default: true
   * @param {boolean} extraOptions.useScare - whether to scare away mobs during smart moving, default: true
   * @param {Function} extraOptions.stopWatcher - a function that returns a boolean to determine whether to stop smart moving, default: undefined
   * @param {number} extraOptions.speed - the speed to use for pathfinding, default: character's speed
   * @param {string[]} extraOptions.avoidMaps - maps the path may not enter, pass through, or end on, default: DEFAULT_AVOID_MAPS
   * @param {boolean} extraOptions.useTown - whether paths and fallbacks may use town, default: true. Set false when towning is worse than not moving (e.g. a tanker holding mobs)
   * @param {number} extraOptions.getWithin - arrive once this close to the target, e.g. an npc's reach, default: undefined
   * @param {boolean} extraOptions.useTautPath - whether to walk each map's leg corner to corner (taut_path.33.js) rather than node by node, for kiting and engaging, default: false
   * @param {boolean} extraOptions.useRiverCrossing - whether paths may take the icegolem river's cheat path, default: true
   */
  async smartMove(toPosition, extraOptions = {}) {
    // A path planned from inside a wall would start with a jailed move
    while (this.crossing) await this.crossing;

    // Stop any existing smart move
    if (this.isSmartMoving) {
      this.cleanUp();
      this.cancelTown();
    }

    const spot = (p) =>
      p.x === undefined
        ? (p.map ?? p)
        : `${p.map ?? character.map} ${Math.round(p.x)},${Math.round(p.y)}`;
    if (toPosition)
      console.warn(`smartMove → ${spot(toPosition)} (from ${spot(character)})`);

    if (!can_walk(character)) return;

    const options = {
      useBlink: character.ctype === "mage",
      useMagiport: true,
      useScare: true,
      stopWatcher: undefined,
      wait: 0,
      speed: Math.max(character.speed, SMART_MOVE_CONFIG.MIN_PATHING_SPEED),
      useTown: true,
      useTautPath: false,
      avoidMaps: DEFAULT_AVOID_MAPS,
      exact: false,
      getWithin: undefined,
      useRiverCrossing: true,
      smartmoveDebug: false, // to set the global var smartmoveDebug
      ...extraOptions,
    };
    const pathOptions = {
      speed: options.speed,
      avoidMaps: options.avoidMaps,
      avoidTown: !options.useTown,
      getWithin: options.getWithin,
      useRiverCrossing: options.useRiverCrossing,
    };

    if (!toPosition) return;

    let pathFindingResult;

    // If position is a mob's name id
    if (typeof toPosition === "string") {
      if (!parent.G.monsters[toPosition]) {
        throw new Error("Unknown monster");
      }

      const monsterSpawns = this.getMonsterSpawns(toPosition);
      if (!monsterSpawns.length) {
        throw new Error("Monster has no spawns");
      }

      let shortest = Infinity;

      for (const spawn of monsterSpawns) {
        const result = this.pathfinderGetPath(
          spawn,
          pathOptions,
        );

        if (Array.isArray(result) && result.length < shortest) {
          shortest = result.length;
          pathFindingResult = result;
          toPosition = spawn;

          // prefer same-map immediately
          if (spawn.map === character.map) break;
        }
      }
    } else {
      // Never mutate the caller's object - a reused location literal would keep
      // whatever map/x/y we stamp on and silently target the wrong place next call
      toPosition = { ...toPosition };

      /* Position filler */
      // Fill map first
      if (
        toPosition.map === undefined &&
        toPosition.x !== undefined &&
        toPosition.y !== undefined
      ) {
        toPosition.map = character.map;
      }

      let mapData = parent.G.maps[toPosition.map];

      // Fill x/y from spawn
      if (
        mapData?.spawns?.length &&
        (toPosition.x === undefined || toPosition.y === undefined)
      ) {
        toPosition.x = mapData.spawns[0][0];
        toPosition.y = mapData.spawns[0][1];
      }

      // Final validation
      if (
        toPosition.map === undefined ||
        toPosition.x === undefined ||
        toPosition.y === undefined
      ) {
        throw new Error(
          `Unable to find path from ${character.map},${character.x},${character.y} ` +
            `to ${toPosition.map},${toPosition.x},${toPosition.y}`,
        );
      }

      if (
        distance(toPosition, character) <
        Math.max(SMART_MOVE_CONFIG.ARRIVED_DISTANCE, options.getWithin ?? 0)
      )
        return;

      pathFindingResult = this.pathfinderGetPath(
        toPosition,
        pathOptions,
      );

      if (
        (!pathFindingResult || !pathFindingResult.length) &&
        options.useTautPath &&
        toPosition.map === character.map
      ) {
        pathFindingResult = getTautPath(
          character.map,
          { x: character.real_x, y: character.real_y },
          toPosition,
        )?.map((point) => ({
          map: character.map,
          x: point.x,
          y: point.y,
          method: "move",
        }));
      }

      // Standable fallback
      if (
        (!pathFindingResult || !pathFindingResult.length) &&
        options.useTown &&
        character.ctype === "mage" &&
        mapData?.spawns?.length &&
        this.isStandablePoint(toPosition)
      ) {
        pathFindingResult = this.pathfinderGetPath(
          {
            ...toPosition,
            x: mapData.spawns[0][0],
            y: mapData.spawns[0][1],
          },
          pathOptions,
        );

        if (Array.isArray(pathFindingResult)) {
          pathFindingResult.push({
            map: toPosition.map,
            x: toPosition.x,
            y: toPosition.y,
            method: "blink",
          });
        }
      }
    }

    this.smartMoveSession = (this.smartMoveSession || 0) + 1;
    const session = this.smartMoveSession;
    isAdvanceSmartMoving = true;
    this.isSmartMoving = true;
    smartmoveDebug = options.smartmoveDebug;

    // A magiport outranks the warp vest
    const shouldWarp =
      character.ctype === "merchant" &&
      !options.avoidMaps?.includes(toPosition.map) &&
      !(options.useMagiport && this.canMagiportTo(toPosition));
    if (shouldWarp && (await useWarp(toPosition))) {
      if (session !== this.smartMoveSession) return;
      if (distance(toPosition, character) < SMART_MOVE_CONFIG.ARRIVED_DISTANCE) {
        this.cleanUp(session);
        return;
      }
      pathFindingResult = this.pathfinderGetPath(
        toPosition,
        pathOptions,
      );
    }

    if (!Array.isArray(pathFindingResult) || !pathFindingResult.length) {
      try {
        if (
          options.useTown &&
          toPosition.map &&
          this.isStandablePoint(toPosition)
        ) {
          await this.useTownWithRetry();
        }
      } finally {
        this.cleanUp(session);
      }
      throw new Error(
        `Unable to find path from ${character.map},${character.x},${character.y} to ${toPosition.map},${toPosition.x},${toPosition.y}`,
      );
    }

    if (options.exact) {
      pathFindingResult.push({
        method: "move",
        map: toPosition.map,
        x: toPosition.x,
        y: toPosition.y,
      });
    }

    try {
      if (options.wait) {
        await sleep(options.wait);
      }

      try {
        if (options.useScare) {
          await scareAwayMobs();
          this.scareInterval = setInterval(async () => {
            if (!this.isSmartMoving || session !== this.smartMoveSession) {
              clearInterval(this.scareInterval);
              return;
            }

            await scareAwayMobs();
          }, SMART_MOVE_CONFIG.SCARE_INTERVAL_MS);
        }
      } catch (e) {
        console.warn("Code's not ready");
      }

      if (options.useMagiport && MAGE && character.ctype !== "mage") {
        this.magiportLoop = setTimeout(
          () => this._magiportCheck(session, toPosition),
          0,
        );
      }

      // Start moving
      // Segment progress, shared with the blink loop which skips segments ahead after a successful blink
      const progress = { segmentIndex: 0 };

      if (
        options.useBlink &&
        character.ctype === "mage" &&
        pathFindingResult.length
      ) {
        this.blinkLoop = setTimeout(
          () => this._blinkCheck(session, pathFindingResult, progress),
          0,
        );
      }

      if (options.stopWatcher) {
        this.watcherInterval = setInterval(() => {
          if (SMART_MOVE_CONFIG.LOOP_DEBUG) console.warn("watcher tick", session);
          if (options.stopWatcher()) {
            stop();
            this.isSmartMoving = false;
            clearInterval(this.watcherInterval);
            return;
          }

          if (!this.isSmartMoving || session !== this.smartMoveSession)
            clearInterval(this.watcherInterval);
        }, SMART_MOVE_CONFIG.STOP_WATCHER_INTERVAL_MS);
      }

      let moveError;
      let blinkAttempts = 0;
      const walkedDoorSegments = new Set();

      while (progress.segmentIndex < pathFindingResult.length) {
        if (!this.isSmartMoving || session !== this.smartMoveSession) break;

        if (this.isDoingSomethingMagical) {
          await sleep(SMART_MOVE_CONFIG.MAGICAL_WAIT_MS);
          continue;
        }

        // A late magiport or blink can land us past the rest of the path
        if (
          character.map === toPosition.map &&
          distance(character, toPosition) <
            SMART_MOVE_CONFIG.MAGIPORT_ARRIVAL_DISTANCE &&
          this.pathfinder.canWalkPath(
            character.map,
            character.x,
            character.y,
            toPosition.x,
            toPosition.y,
          )
        ) {
          await this.unsafeMove(toPosition.x, toPosition.y);
          break;
        }

        const idx = progress.segmentIndex;
        const segment = pathFindingResult[idx];
        // Only advance if the blink loop hasn't moved the cursor while we awaited
        const advance = () => {
          if (progress.segmentIndex === idx) progress.segmentIndex++;
        };

        if (segment.method === "move") {
          // Walking never breaks the town channel, so the walk runs under it
          if (
            pathFindingResult[idx + 1]?.method === "town" &&
            segment.map === character.map
          ) {
            this.unsafeMove(segment.x, segment.y).catch(() => {});
            advance();
            continue;
          }

          if (
            options.useTautPath &&
            segment.map === character.map &&
            (await this._walkTautStep(pathFindingResult, progress))
          )
            continue;

          await this.unsafeMove(segment.x, segment.y);
          progress.tautStalls = 0;
          advance();
          continue;
        }

        if (segment.method === "door" || segment.method === "transport") {
          // Walk up to a far door as part of this trip, once per door segment
          if (!walkedDoorSegments.has(segment)) {
            walkedDoorSegments.add(segment);
            const walk = this._doorWalk(segment.map, options.avoidMaps);
            if (walk) {
              pathFindingResult.splice(idx, 0, ...walk);
              continue;
            }
          }

          await this.transport(segment.map, segment.spawn);
          advance();
          continue;
        }

        if (segment.method === "town") {
          const landed = await this.useTownWithRetry({ walkOnFail: false });
          const spawn = parent.G.maps[character.map]?.spawns?.[0];
          if (
            !landed &&
            spawn &&
            this.isSmartMoving &&
            session === this.smartMoveSession
          ) {
            const spawnPoint = { map: character.map, x: spawn[0], y: spawn[1] };
            // Walk to where the town would have landed, as part of this trip
            const walk = this._walkOnlyPath(spawnPoint, options.avoidMaps);
            if (walk) pathFindingResult.splice(idx + 1, 0, ...walk);
            else await smart_move(spawnPoint).catch((e) => console.warn(e));
          }
          advance();
          continue;
        }

        if (segment.method === "enter") {
          // An open run enters by name, keyless
          const dungeon = getDungeonOfMap(segment.map);
          const instance =
            dungeon && isDungeonRunHere(dungeon.id)
              ? getDungeonInstance(dungeon.id)
              : undefined;
          if (!instance && segment.key && locate_item(segment.key) === -1) {
            throw new Error(`Entering ${segment.map} needs a ${segment.key}`);
          }
          const waitPromise = this.waitForNewMap();
          await enter(segment.map, instance).catch((error) => {
            if (instance && isDungeonGone(dungeon.id, error))
              closeDungeonRun(dungeon.id, { isGone: true });
            throw error;
          });
          await waitPromise.catch(() =>
            console.warn("Enter timeout! Current map:", character.map),
          );
          this._assertArrivedOn(segment);
          advance();
          continue;
        }

        if (segment.method === "leave") {
          await leave();
          this._assertArrivedOn(segment);
          advance();
          continue;
        }

        if (segment.method === "blink") {
          // Not recoverable - no amount of retrying makes a warrior a mage
          if (character.ctype !== "mage") {
            throw new Error(
              `Path requires a blink segment but ${character.name} is a ${character.ctype}`,
            );
          }

          // Claim the cast before the mp wait, otherwise _blinkCheck can burn
          // the mp/cooldown we are sitting here waiting for
          this.isDoingSomethingMagical = true;
          let blinked = false;
          try {
            if (!this.canBlink()) {
              await waitUntil(
                () => this.canBlink(),
                SMART_MOVE_CONFIG.BLINK_MP_WAIT_TIMEOUT_MS,
              );
            }
            if (!this.canBlink()) {
              throw new Error("Timed out waiting for mp/cooldown to blink");
            }
            if (character.map !== segment.map) {
              throw new Error(
                `Blink segment expects map ${segment.map}, currently on ${character.map}`,
              );
            }

            const landing = this.waitForNewMap("blink");
            landing.catch(() => {});
            await castBlink([segment.x, segment.y]);
            await landing;
            blinked = true;
          } catch (e) {
            console.warn("Blink segment failed:", e);
          } finally {
            this.isDoingSomethingMagical = false;
          }

          if (blinked) {
            blinkAttempts = 0;
            this._resyncProgress(pathFindingResult, progress, idx + 1);
          } else if (
            ++blinkAttempts >= SMART_MOVE_CONFIG.BLINK_SEGMENT_MAX_ATTEMPTS
          ) {
            throw new Error(
              `Blink segment failed after ${blinkAttempts} attempts`,
            );
          }
          continue;
        }

        advance();
      }
    } catch (e) {
      console.warn("smartMove error:", e);
    } finally {
      this.cleanUp(session);
    }
  }

  /**
   * Tears down timers and stops movement. When a session is given, only cleans
   * up if that session is still the current one - a finished old session must
   * not kill the timers of a newer smartMove that already took over.
   * @param {number} [session] - the smartMove session this cleanup belongs to
   */
  cleanUp(session) {
    if (session !== undefined && session !== this.smartMoveSession) return;
    if (this.scareInterval) {
      clearInterval(this.scareInterval);
      this.scareInterval = undefined;
    }
    if (this.blinkLoop) {
      clearTimeout(this.blinkLoop);
      this.blinkLoop = undefined;
    }
    if (this.magiportLoop) {
      clearTimeout(this.magiportLoop);
      this.magiportLoop = undefined;
    }
    if (this.watcherInterval) {
      clearInterval(this.watcherInterval);
      this.watcherInterval = undefined;
    }

    this.isDoingSomethingMagical = false;
    this.isSmartMoving = false;
    isAdvanceSmartMoving = false;
    smartmoveDebug = false;
    stop();
    if (SMART_MOVE_CONFIG.LOOP_DEBUG)
      console.warn("Clean up called for session", this.smartMoveSession);
  }
}

const strategicSmartMove = new StrategicSmartMove();
const smartMove = strategicSmartMove.smartMove.bind(strategicSmartMove);
const getMonsterSpawns =
  strategicSmartMove.getMonsterSpawns.bind(strategicSmartMove);
const preparePathfinder =
  strategicSmartMove.preparePathfinder.bind(strategicSmartMove);
const pathfinderGetPath =
  strategicSmartMove.pathfinderGetPath.bind(strategicSmartMove);
