# REFERENCE.md

Design notes on non-obvious behavior in this repo — the "why", not the "what" (the code already
says what). Add to this file when a piece of logic embeds a strategy/decision that isn't obvious
from reading it cold.

## Kiting strategy (`hitAndRun`, basic_function_kiting.47.js)

`hitAndRun` is the self-rescheduling movement loop every fighter runs while in combat. Baseline
behavior plus three deliberate overrides:

- **Baseline**: circle-strafe the current target at attack range, so damage keeps flowing while
  staying mobile instead of tanking hits standing still. Kicks itself out of the orbit (flips
  direction, nudges the angle) if it detects it's stuck.

- **franky / crabxx (bosses)**: the tanker abandons normal kiting and anchors the fight to one
  fixed spot on the map instead — a map corner for franky, the crabxx spawn center for crabxx.
  Trades tanker mobility for a predictable, stationary position the rest of the party can farm
  around.

- **Warrior, no threat nearby**: if nothing is currently aggroed on the warrior and no other
  players are close, it just stops and faces the target instead of needlessly orbiting — no
  point kiting when nothing is chasing you.

- **Tanker + farmed mobs (`getFarm().mobs`, e.g. `ent`, `plantoid`)**: the goal is to drag the mob
  back to the farm spot (`getFarm()`) rather than fight it wherever it spawned.
  - While the mob is still far from the spot, the tanker holds a position between the mob and
    home, but that hold distance shrinks the faster the mob is relative to the tanker
    (`speedRate` = mob speed/charge over character speed) — holding a fixed offset from
    something that outpaces you is futile, so it camps closer to home instead the more it's
    outpaced.
  - Once the *mob itself* gets close enough to the spot, the tanker switches back to plain
    orbiting — just centered on the spot instead of on the mob. Job (dragging it home) done.

The tanker is specifically the one responsible for making all of this happen, since the strategy
hinges on where the tanker chooses to stand — everyone else just kites the tanker's target
normally via `getTarget()`.

## Merchant duty lock (`duty`, basic_merchant.5.js and friends)

`duty` is the one cooperative mutex shared by every merchant routine that moves the character.
It is `{ owner, since }` while held and `null` while free, and nothing else records who is busy:

```js
const lock = takeDuty(DUTY.ERRAND); // null when refused
if (!lock) return;
try { ... } finally { releaseDuty(lock); }
```

- **Owners are what someone asks about, not who holds it.** `DUTY.EVENT`, `LURE`, `DRAG` and
  `CAVALRY` are each told apart somewhere (`isOnDuty(DUTY.EVENT)` for the stand, kiting, gear and
  `isMerchantBusy`; `isLuring()` = lure, drag or cavalry, which stops `scareAwayMobs`; `DRAG` and
  `CAVALRY` hold the dartgun; `CAVALRY` keeps the stand shut while it stands still between stones). Everything bounded — cm deliveries, `bankLoop`, the main loop's emergency bank
  trip, scouting, crypt opening, the anniversary visit — is `DUTY.ERRAND`, because nothing ever
  asks *which* errand is running. A new routine gets its own owner only if some read needs it.
- **The lock object is the ownership token.** Several errands share one owner name, so an owner
  check can't tell a stale holder from the current one. `releaseDuty(lock)` and `renewDuty(lock)`
  act only while `duty === lock`, so a routine whose lock was reclaimed or taken over can neither
  release nor refresh its successor's. That makes "never touch a lock you didn't take"
  structural instead of a convention (an old `finally { onDuty = false }` in `moveHome` used to
  release other routines' locks mid-duty).
- **Whoever takes it releases it in a `finally`.** A duty that throws between take and release
  leaks the lock: everything else blocks until the watchdog fires.
- **The watchdog is a leak-recovery safety net, not a scheduler,** and a `finally` is not enough
  to retire it. `finally` only runs if every `await` inside settles, and several never have to:
  raw `move()` (the `smartMove` walk loop, `_blinkCheck`, `_magiportCheck`, `walkEntsToSpawn`),
  native `smart_move()` (`transport`'s walk-up-to-the-door, `useTownWithRetry`'s fallback) and
  `town()` are all runner-settled with no timeout. A `stop()`, a magiport landing or a teleport
  mid-walk can leave them pending forever, and then the holder's `finally` never runs at all —
  that is the lureMechaGnome hang below, and `walkEntsToSpawn` still has the shape.
- **The watchdog measures `duty.since`, and long owners renew it.** Anything still holding after
  `DUTY_STALE_MS` is presumed parked and `duty` goes back to `null`. Two owners legitimately
  outlast that: the event fight (`acquireEventDuty` renews every tick it re-enters) and a scout
  sweep (renews on its 500ms sweep interval). Nothing else renews — a lure that outlives the
  window is exactly the hang worth reclaiming. A reclaimed event fight simply re-takes the free
  lock on its next tick.
- **One take-over: deliveries outrank the event fight.** `takeDuty(DUTY.ERRAND, { overEvent: true })`
  (the cm handler only) may replace an `EVENT` holder. See "Deliveries outrank the event fight".
- Routines that can smart-move but run outside the lock (`goFishing`, `goMining`,
  `exchangeSomething`'s bank-retrieval/npc-travel paths, `craft`) must check `isOnDuty()` before
  moving. Exchanging items already in inventory is allowed while on duty — with a computer that
  needs no movement.
- **Check again after every await, not just on entry (2026-11-14).** A duty can be taken while
  a lockless routine is mid-walk. Under caracAL, a newer `smartMove` *replaces* the old session,
  which then resolves normally instead of rejecting. So `goFishing` used to wake up after its
  replaced walk and equip the rod + `use_skill("fishing")` in the middle of an elixir delivery.
  The reverse also broke: the errand's `restockFromBankOrVendor` → `goToBankFloor` saw the
  gathering walk still in flight and aborted ("Prevent moving to bank_b while smartMoving"), so
  the restock was silently skipped. Now the cm handler `abandonTrip()`s before any serve that has
  to move, and `goFishing`/`goMining` bail on `isGatherPreempted()` (`isOnDuty() || isOnTrip()`)
  after `equipBroom` and after the walk.
- **Not the duty lock:** `inventoryLock` guards inventory slot order (shared with the fighters,
  see "Sorting must not run between picking a slot and spending it"), `isAdvanceSmartMoving` is the pathfinder's own state, and
  `invJammed` is a request for an emergency bank trip.

Sections below written before 2026-09-28 use the old flags, which map as: `onDuty` →
`isOnDuty()`; `isFightingBoss`/`holdsEventDuty` → `isOnDuty(DUTY.EVENT)`; `isLuringMobs` →
`isLuring()`; `isDraggingMobs` → `isOnDuty(DUTY.DRAG)`; `dutyHeldSince` → `duty.since`.

Same discipline applies to `isAdvanceSmartMoving` in strategic_smart_move.21.js: every path out
of `smartMove()` after the flag is set must go through `cleanUp()` (guaranteed via
`try/finally`), because nothing watchdogs that flag — leaking it true silently freezes every
routine that guards on it.

`finally` only runs once the awaited move settles, and the game client can stop the character
without ever settling it. A move promise only settles in `stop_logic` on arrival, and that only
runs while `character.moving` is true. It can also settle on an `abs` update, on `new_map`, or
when a later `move()` interrupts it. Two client paths clear `moving` without touching
`deferreds["move"]`:
- Death (`functions.js`). Respawning in town settles the move through `new_map`, as if it had
  succeeded. A revive where you fell (a priest, or Nera in the cave) settles nothing.
- A Cave of Many Dreams forced-vote pause (`receive_cave_state` in `generated_zones.js`). During
  the pause, `move()` rejects `cave_paused` before it gets as far as interrupting, so even
  `cleanUp()`'s `stop()` can't free the old one.

Either way, the in-flight `unsafeMove` hangs forever with the flag set.
`StrategicSmartMove.watchStrandedMoves()` rejects the orphaned deferreds on `character.on("death")`
and on a paused `character.on("cave")`. That throws `smartMove()` into its `finally`, and the next
tick walks again. It only acts while `isAdvanceSmartMoving` is set, so a bare `move()` elsewhere
never gets a rejection it wasn't written to catch.

`enter` and `leave` segments are followed by `_assertArrivedOn(segment)`, so a refusal throws into
`cleanUp()` instead of walking the rest of the path on the wrong map. That's safe at any ping:
the server calls `transport_player_to`, which sends `new_map`, *before* its success response on
the same socket, so `character.map` is already right when the promise resolves, and a refusal
rejects it.

`door`/`transport` segments deliberately get no such check. `this.transport()` emits raw and waits
out `waitForNewMap`'s 5s, because the runner's built-in `transport()` breaks for the bank. A bank
mount or unmount answers `in_progress` and sends `new_map` only after a DB load, which can outlast
those 5s. Walking on and letting the late `new_map` settle the next move is what gets those trips
through, and an arrival check there would throw instead. High ping doesn't matter for the door
itself: the server's door check (`B.door_dist`, 112) uses the server-side position, which trails
the client by roughly speed × one-way latency. At 500ms that's tens of pixels.

In ALPathfinder's `PathNode`, `map` on map-changing nodes is the map the step *leads to*. That was
confirmed against the npm package (0.6.0) with real G: jail→main gives
`{method: "leave", map: "main"}`.

And to `isDoingSomethingMagical` in the same file: the walk loop busy-waits on it
(`sleep/continue`), so the blink and magiport branches must reset it in a `finally` — an
unhandled rejection there (e.g. `move()` interrupted by the magiport itself landing) otherwise
parks `smartMove()` forever, which in turn holds whatever duty flags the caller took
(observed as lureMechaGnome stuck with `onDuty`/`isLuringMobs` true).

### Only a fighter's request cuts a gather short (`isGathering`, 2026-11-17)

Fishing and mining take no duty, so any errand could take the lock mid-walk, and its own smart
move cancelled the walk to the spot. Banking did this all the time: after a visit that pulled
upgrade stock, `scheduleNextBankRun` allows the next run after `BANK_MIN_DELAY` (15s), and
`shouldWakeBankEarly` is nearly always true by then. The merchant would turn back halfway to the
beach, walk the bank floors, set off again, and get pulled back on the next 15s run.

`walkAndGather` (merchant_gathering.22.js) marks the trip from setting off until the cast lands,
and `character.c.fishing`/`mining` covers the channel. While `isGathering()` holds, `takeDuty`
refuses everyone except a caller passing `overGather: true`. Only the cm delivery handler in
merchant_service.19.js passes it (the user's call). The mark expires after `GATHER.walkHoldMs`
so a hung walk can't hold off every duty. `bankLoop` additionally waits while `shouldGoChilling()`
says a gather is *due* but hasn't set off yet. A bag too full to gather makes that false, so a
jammed bag still banks. Crafts that walk to their spot take no duty and can still redirect a walk.

### A missed cast is recast by the next route pass (2026-12-06)

A miss (`fishing_none`, ~90%; `mining_none`, ~80%) sets no cooldown: only a catch starts
`reuse_cooldown` (48 / 124 min). Under the CODE runner `use_skill("fishing"|"mining")` resolves
when the channel *ends* (runner_functions.js), so `merchantRoute` awaits the walk, the cast and the
channel, then returns 0 while `isRecastDue()` so `runLoop` recasts at once. Unawaited, the 100ms
pass started a second `walkAndGather` before `c.mining` reached the client; off the exact spot it
swapped to the broom, and the equip cleared the channel server-side (`equip`/`equip_batch` reset
`player.c`): pickaxe out, no dig, 120 mp gone per try, until the craft errand walked him home.
After a cast the hold runs `duration_max + ping` past it, covering the `setTimeout(0)` between
passes where other loops' timers can take the duty. `GATHER.mpReserve` (two casts) is what the
mass production / exchange skills leave untouched. Still open: `scareAwayMobs` equipping the
jacko mid-channel cancels it the same way.

## The merchant cm handler's trust boundary (`merchant_service.19.js`)

Adventure Land's own MCP guidance is explicit that a cm is untrusted input — the sender is
whoever felt like typing our name — so each duty has to decide for itself whether a stranger may
trigger it. Two lists, checked *before* the duty is taken:

- **`OPEN_DUTIES` (`buy_potions`, `buff_mluck`) — anyone.** Deliberate. Handing a passer-by a
  stack of potions or an mluck is the point; it costs us a walk and some gold we have plenty of.
  Same spirit as the fighter listener's `magiport` case, which is likewise open to anyone.
- **`OWNED_DUTIES` (`elixir`, `xptome`, `dungeon_item`) — `isOwnedCharacter` only.** These
  spend bank items and gold on a named recipient.

**Loot pickup is the merchant's call, not the fighters'.** A fighter that keeps gear sets (the
tank priest) sits near a full bag all the time, so a per-fighter "bag full" cm brought the
merchant over about once a minute. Now `collectPartyLoot` (merchant_service.19.js) reads every
fighter's published `esize` and walks over only when the fighters on its realm have
`LOOT_PICKUP.partyFreeSlots` (8) or fewer free slots between them; on arrival it tells every
fighter in reach, so one visit empties them all. Before that, a fighter at 2 free slots hands
loot to a nearby partner (`shareBagWithPartner`, basic_function.7.js): onto a stack the partner
already has first (published as `stackRoom`), which costs the partner no slot, then into free
slots only while the partner keeps more than 4. `inv_full` is no longer accepted as a cm; it is
only the duty `collectPartyLoot` runs through `runDuty`.

`isOwnedCharacter` (basic_function.7.js) tests `CODE_SLOTS`, not `partyMems`/`getMyCharacters()`
— see "Two party rosters" below, this is a third and wider question. An off-roster character of
ours filling its bags still deserves a pickup; it just has to be ours. `elixir`/`xptome` keep
their inner `partyMems` check on top, because those are roster-specific stock.

**Gating ahead of the lock is the load-bearing half.** The old handler took `onDuty` for *every*
incoming cm and only then looked at `message.msg`. Two consequences: the fighters' own `"inv_ok"`
reply (a bare string, so `message.msg` is `undefined`) grabbed and dropped the duty lock on every
inventory handover; and anyone at all could send `{msg:"inv_full", map, x, y}` and park the
merchant on a cross-map `advanceSmartMove` — holding the lock against banking, crafting and
lures for the whole trip, then `await sleep(5000)`. The watchdog would eventually reclaim it, but
only after `DUTY_STALE_MS`. Neither is reachable now that an unlisted `msg` returns before the
acquire.

The `default:` branch is kept even though the gate makes it unreachable for unknown messages: it
still fires if a duty is added to one of the lists and the `case` is forgotten.

### Deliveries outrank the event fight (2026-09-28)

The event loop holds the duty for the whole boss, and the handler used to bail while anyone held
it, so every fighter request was dropped for as long as the event lasted (fighters re-send every
10s, but so did the drop). The cm handler now takes `DUTY.ERRAND` with `overEvent: true`:

- **The event gives the lock up, it doesn't share it.** A lockless "serve in place beside the
  boss" path was tried first and dropped: two requests at once (two fighters low on potions)
  double-bought the stack and raced `biggestStackSlot`, and an in-place serve could be walked off
  mid-`send_item` by a second request that did need to move. One lock, one server at a time.
- **In reach costs only the broom.** `canServeInPlace` (requester inside the drift-slacked reach
  and nothing to fetch: `inv_full`, potions via the computer, elixir/tome already in the bags)
  only skips `equipBroom()`; the walk already short-circuits in `moveInReachOf`. The fight still
  pauses for the serve plus its `sleep(5000)` — the price of the single lock, and requests are rare.
- **The event loop re-joins by itself.** While the delivery holds the lock, `isMerchantBusy`
  (`isOnDuty() && !isOnDuty(DUTY.EVENT)`) stops it re-taking; `releaseEventDuty` still resets
  `rangeRate`/`currentEventName` on that tick. It re-takes on the first tick after the `finally`.
- **The in-flight event tick must notice.** `fightCurrentEvent` may be mid-`config.strategy()`
  when the take-over lands. The delivery's `smartMove` starts a new session and ends the old walk,
  but the tick would then go on to `advanceSmartMove(target)` for the approach and take the
  session straight back — hence the `isOnDuty(DUTY.EVENT)` re-check right after `strategy()`.

Other holders (bank trips, lures, drags, scouting, crypt) still drop cm requests; only the event
fight yields.

### A failed hand-off must not cost the request (2026-10-08)

The fighters' 10s cm tick hands the merchant gold and loot first, whenever it is in view, and only
then sends `inv_full`/`buy_potions`/`elixir`/`xptome`. `send_item` rejects on a failed server
response (out of send reach, the merchant's bags full), and one rejection inside that
`Promise.all` used to abort the whole tick. In view is exactly where the merchant is during an
event fight, so mid-boss potion requests went missing tick after tick. Each `send_item` now
swallows its own rejection; the request always goes out.

### Duties stop at the action's reach, not at the requester's coordinates (2026-09-08)

Every duty used to `advanceSmartMove(message)` all the way to the `x`/`y` the fighter sent. A
fighter is *farming* — by the time the merchant crosses two maps it is nowhere near that spot, so
the merchant walked the final stretch to an empty patch of ground and then acted at a target that
had drifted. `moveInReachOf(name, message, range)` keeps the cm coordinates as the route but ends
it as soon as `get_entity(name)` is within reach:

- **`buff_mluck`** → `G.skills.mluck.range` (320, a flat skill range, not a weapon range).
- **`inv_full`, `buy_potions`, `elixir`, `xptome`** → `DELIVERY_RANGE` (400, what the server allows
  `send_item`/`send_gold`; `runner_functions.js` checks nothing client-side, it just emits `send`).

Both are then taken at `REQUESTEE_DRIFT_SLACK` (0.75), because the requester keeps moving during
the last seconds of our walk and stopping at the exact edge means arriving out of range.

**The hook is `stopWatcher`**, an option `smartMove` already documented and nobody passed. It has
to be that and not an external `stop()`: `smartMove`'s segment loop keeps issuing `unsafeMove` for
the remaining segments, so only the watcher branch — which also clears `isSmartMoving` — actually
ends the walk. The native `oldAdvanceSmartMove` has no watcher, so `advanceSmartMove` now runs the
predicate on a 250ms interval and calls `stop("move")` for that branch; the option name means the
same thing in both environments. `stop("move")` rejects the underlying `smart_move`, which is why
`moveInReachOf` swallows a rejection whenever we ended up in reach anyway.

`get_entity` returning nothing means the requester is off-screen or gone, so the watcher stays
false and we walk the whole route, as before. `buff_mluck` re-reads the entity after arriving for
the same reason: without it a requester who wandered off left `use_skill("mluck", undefined)` to
fall back on `get_target()`.

## Realm fatigue and home-drop hopping (`server_hop_utilities.25.js`)

**The mechanic** (`G.conditions.realmfatigue`, and the `events-and-home` guide). At your home
realm your contribution against cooperative monsters grows **5x** faster before rewards are
shared, and selected monsters carry an extra drop table. If another **non-merchant** character on
the account visited a different server in the previous 30 minutes, you get `realmfatigue` on
entry: 30 minutes (`duration: 1800000`, `persistent`), during which normal rewards continue but
the home multiplier and the home-only drops do not. **Switching again renews it.** Merchants are
ignored.

Our hop routine moves the whole squad at once, so every hop re-arms the condition for all of us —
the mechanic is aimed squarely at what `server_hop.14.js` does. Being *settled* at home is the
asset, and it costs 30 uninterrupted minutes to buy.

**What the server actually checks** (`realmfatigue_logic` in `node/server_functions.js`, the
`server_information` cache, `node/test/home_server_bonus.test.js`):

- It is re-evaluated for every online player on each `server_loop` save (about every 15s), not
  only on entry. The deadline is the **last time a sibling was seen on another realm + 30 min**,
  so the clock starts when the sibling *leaves* that realm, and keeps sliding while it stays.
- Siblings are keyed by **account owner**. A character's own past hops never fatigue *itself*;
  only another non-merchant character on the same account does. Other accounts never count.
- Each kill's home table is rolled per recipient with that recipient's own `has_home_server_bonus`
  (for a cooperative boss, every character with credit rolls separately), and the 5x contribution
  uses the same helper.
- So a **split home** is permanent fatigue: one non-merchant on another realm, from the same
  account, keeps every sibling fatigued on both realms for as long as it plays there.
- The obvious workarounds are covered by tests: prelogging onto the destination doesn't erase the
  previous realm's history, a saved deadline survives a relog, and stale cache snapshots don't
  extend it. The only remaining slack is the ~15–45s it takes a new sighting to propagate.

**Seasonal bosses publish their respawn.** Once `mrpumpkin`/`mrgreen` (and the other `eventmap`
bosses in `server_functions.js`) die, the realm's `S[name]` becomes `{live: false, spawn: <date>}`,
`spawn` being death + `G.monsters[name].respawn` (54 min for mrpumpkin, 94 min for mrgreen).
`msUntilHomeBossSpawn` turns that into a window just like a daily/nightly, so the hold and settle
policies go through `msUntilHomeWindow`. Before this, `homeDropBossesLiveAtHome` counted a
`spawn` entry as "up", which pinned the whole squad at home for the entire season. Now the gap
after a kill is hoppable until `HOME_RETURN_LEAD_MS` (32 min) before the next respawn: roughly 22
min after a mrpumpkin kill, 62 after a mrgreen one, less whatever the kill itself ran over.
The cave's `isEventDueSoon` reads the same `msUntilHomeWindow`, but secondhand (see below).

**Which monsters actually care** — `G.drops.monsters_home_server`, read live rather than copied,
so a patch that adds one is picked up for free. As of data version 6732 it is `crabxx`,
`icegolem`, `dragold`, `franky`, `mrpumpkin`, `mrgreen`, `phoenix`, `rharpy`. Six of those are
already hop targets; `grinch`, `pinkgoo`, `snowman` and `wabbit` have no home table, which makes
them the *cheap* ones to chase. Chasing one of the six abroad is the worst trade available: it
renews the fatigue **and** lands us where its best table cannot roll.
`IGNORED_HOME_DROP_MONSTERS` (`grinch`, `slenderman`, `rudolph`, `snowman`) is filtered out of `homeDropMonsters()`, so
those two never hold us home, trigger a settle hop, or get reranked, even if G gives them a home table.

**Reading other realms without logging into them (`ServerRealmData`).** An unauthenticated
socket.io v4 connection to any realm is enough. On connect it answers `welcome`, whose `S` has
the same shape as `server.status`; it then pushes **`server_info`** carrying the whole `S` again
roughly every 24 seconds, for as long as the socket lives. Measured on EUPVP with a snowman up:

```
[  1.0s] welcome      S: {schedule, snowman:{live,hp,max_hp,x,y}}
[  4.0s] server_info  {schedule, snowman:{... x:1172.9, y:-804.8}}
[ 28.3s] server_info  {schedule, snowman:{... x:1028.8, y:-809.9}}
[ 52.0s] server_info  {schedule, snowman:{... x: 884.6, y:-815.1}}
```

So the sockets are **held open**, not reopened per query — `welcome` fires once per connection,
and a connect/disconnect probe would be pure churn for one stale snapshot. `_absorb` replaces a
realm's cached `S` wholesale on every pulse, because that is what the pulse carries.
`get_servers()` supplies `address`/`path`. `query({types, avoidServers, requireTarget,
maxHpFraction})` returns live special monsters across every realm still inside `REALM_STALE_MS`,
each row carrying its realm alongside the status fields.

**Our own realm is fed *into* the distributor, not spliced in beside it.** `_syncLocalRealm`
absorbs `server.status` under the current realm's key at the top of `query()` and `status()`. We
are connected to that realm, so the live global beats its own socket copy, which can be a pulse
old — but the fix belongs in the one object that owns realm state, not in each caller. That makes
`query()` uniformly correct for all eight realms and collapses three call sites: the hop loop is
now a bare `query().filter().sort()`, `getHomeRealmStatus` lost its `isAtHomeServer()` special
case, and `collectSightings()` disappeared entirely. It also means a missing `parent.io` degrades
gracefully — the local realm still populates from `server.status`, so the at-home policies keep
working even with no sockets at all.

**This replaced aldata as the hop candidate source.** `server_hop.14.js` no longer fetches
`aldata.earthiverse.ca` every 10s. Two workarounds died with the fetch — `estimatedRespawn`/`id` presence checks, since
`query` only ever returns `live` entries, and the `FLICKERING_BOSSES` patch for grinch and
pinkgoo, which existed because the API was flaky about them. Reading each realm's own
`server_info` has no such gap. The only remaining earthiverse call is the bank-data *push* in
merchant_bank.17.js, which is unrelated.

**A frozen `live` entry is a phantom (`isBossLive`, 2026-12-19).** EUII reported the Grinch live at
(-640, -50), full hp and no target, unchanged for 5 minutes while Rudolph's entry in the same pushes kept
moving. `bossRace` read it as "grinch at 100%" here and stayed forever. The GitHub server only clears
`E.grinch` at `monster_c.grinch` 0, and an irregular respawn removes him with `nospawn` (count kept) and
re-creates him 500ms later, so a failed re-create would freeze it; that cause is a reading, not proven live.
- The socket owner flags a live entry unchanged for `PHANTOM_BOSS_MS` of `server_info` pushes. A real
  Grinch rolls for a target every second, so his entry does not sit still that long.
- The store (`phantomBosses`) keeps the frozen entry's fingerprint, not a timer: every character sees it,
  it survives hops, and any change to the entry makes him live again.
- Only `PHANTOM_PRONE_BOSSES`: other bosses can idle untouched at full hp.

Sockets cost eight per holder and every CODE frame is separate, so `shouldOwnRealmSockets` keeps
them on **the first character `caracALconfig` enables** — deliberately the same set
basic_function.7.js loads this file for, so the owner always exists and always runs the hop loop.
Keying it off `partyMems[0]` would have been wrong: that character need not be an enabled hopper,
and with aldata gone a hopper without realm data cannot hop at all. Non-owners get `undefined`
from `getRealmData()` and skip the decision entirely rather than hopping home spuriously —
which is consistent with `hopToServer`, since under caracAL it shuts down every sibling and
redeploys the group, so only one character was ever really driving. Under native CODE each
character owns its own sockets.

**Predicting the next window.** `server.status.schedule` is `{time_offset, dailies, nightlies,
night}`; `dailies`/`nightlies` are hours on that realm's own clock, which is UTC shifted by
`time_offset`. The offset is **per region** — measured EU `+1`, US `-5`, ASIA `+7`, with
`dailies: [13, 20]` and `nightlies: [23]` everywhere — which is exactly why the home realm has to
be watched rather than reading the schedule off whatever realm we happen to be standing on.
`msUntilNextScheduledEvent` works in the shifted frame and checks today and tomorrow, so it never
returns a past boundary.

The schedule says *when*, not *which*: `G.events` marks `crabxx` daily and `franky`/`icegolem`
nightly, and all three carry home tables, so a window is worth being home for. `dragold`,
`mrpumpkin` and `mrgreen` are seasonal and absent from `G.events` — they are caught by the live
`S` scan instead, not the clock.

**The lineup says which (2026-10-23).** Data 18183's Events window reads
`schedule.events` (`{id, event, at, status: scheduled|live|done|missed}`, plus `season` and, once
run, `started`/`ended`) and `schedule.repeats` (`{id, event, at, status, every}`), so each slot
now names its event. Confirmed live on USIV: `at` is epoch ms, and `events` runs about a week
ahead, done rounds included. The `id` carries the realm-clock slot, e.g.
`USIV-2026-10-23-2000-goobrawl`. The dailies (13, 20) rotate abtesting/goobrawl/crabxx, the
nightly (23) rotates franky/icegolem, and Halloween adds witchcipher at 06/18, horseman at 00,
and a graveyard repeat every 2h.

Every reader goes through `getLineup(schedule, events)` (basic_function.7.js): the `scheduled` and
`live` entries of both `events` and `repeats` for the named events. `getUtcDayEnd(at)` gives the
UTC midnight closing that day. Users: `hasHomeWitchRoundToday`, `isLastWitchRoundOfDay`,
`msUntilNextLineupEvent`, `hasClashingEventBy`, `getEarlyHopTarget`, `hasEarlyHopEventHere`. Every
live entry carries a `status`, so there is no branch for one without.

Every realm's lineup reaches `ServerRealmData` with no extra listener. Server-side,
`broadcast_e` merges `event_schedule.publish()` (`realm`, `server_time`, `events`, `repeats`) into
`E.schedule`. `E` is the `S` that `welcome` sends (refreshed just before) and that `server_info`
broadcasts to every socket on the realm, our unauthenticated observers included. That happens on
the periodic tick and on every event change. So `getRealmData().status(key).schedule.events` is as
fresh as the last pulse. The home-only `new_map`/`entities` feed carries monsters, not `S`. `msUntilNextLineupEvent` counts only
`getHomeSettleEvents` ones: home-table monsters, plus `HOME_BONUS_EVENTS` (`goobrawl`: `rgoo` and
`bgoo` are `cooperative`, so they get the 5x home contribution that realm fatigue blocks). A live
one reads as 0. A `scheduled` one more than `SPAWN_OVERDUE_GRACE_MS` past its `at` is ignored.
With no `events` array it falls back to every daily/nightly hour as before. So an abtesting,
dreams or Witch slot no longer pins the party home or blocks a cave run. The Witch needs no
settle: it has no home table and no cooperative kill, and the Witch hop rules already bring the
party home for brewing.

Two conditions, easy to mix up: `hopsickness` (12 min of online play, -80 luck/gold/xp, -20
output) comes from *leaving* home and **clears the moment you return**. `realmfatigue` (30 min,
blocks home bonuses) comes from a sibling being elsewhere and is **not** cleared by returning.
Only the fatigue needs the 32-min settle lead. Corollary: a Witch gathering hop abroad gathers
under -80 luck for its first 12 minutes.

**Landing early for a foreign event** (`getEarlyHopTarget`, server_hop.14.js, 2026-10-23). With
every realm's lineup in `ServerRealmData`, the hop loop hops to another realm's Witch round
(`EARLY_HOP_EVENTS`) when it starts in 12–14 min: `HOP_SICKNESS_MS` to `EARLY_HOP_LEAD_MS`. The
party farms its usual spot there while the sickness wears off, then Witch gathering takes over.
Foreign goobrawl was dropped on purpose: its rewards are meh, and a 10-min brawl isn't worth
risking a home crabxx. It only goes when:
- the realm is reachable, and the entry is `scheduled`;
- start + stay + `HOME_RETURN_LEAD_MS` still lands before the next home window, so the trip never
  costs a settled home crabxx/goobrawl/franky/icegolem. The stay is the round's `duration` (28
  min) when `canBrewWitchAt` that realm, else its `gathering` (20 min) when he'll brew at home
  instead, plus `EVENT_STAY_SLACK_MS` (1 min): about 29 or 21 min. The merchant is the hop owner
  (the one `enabled` caracAL character, which deploys the rest to its realm), so he is always
  there to brew;
- by the foreign round's end, home has no Witch round of its own, and no `FATIGUE_EXEMPT_BOSSES`
  (Horseman) slot is due on any realm reachable for him, `IGNORED_REALMS` included
  (`hasClashingEventBy`). On 2026-10-24 it only checked home, so it took EU's 17:00 UTC round while
  ASIA's Horseman (ASIA 00:00) rode at the same moment, every day. EU's 06:00 round (05:00 UTC)
  clashes the same way with USIV's 00:00 Horseman.
- (Superseded 2026-11-03, see "Bosses before the Witch": the hold now yields to any boss.)
  The hop loop's Witch hold now yields to a live fatigue-exempt boss when the round is foreign:
  `isWitchRoundHere && (isAtHomeServer() || !exemptTarget)` returns, and anything else falls
  through to the Horseman hop. Before, the hold sat above `getExemptHopTarget`, so a party
  gathering abroad never left for him. Checked on live data at 17:04 UTC: on EUI mid-gathering
  it hops to ASIAI's Horseman. At home the round still holds. USIV's last round (23:00 UTC) meets
  EU's Horseman (EU 00:00) every day. Since 2026-10-26 the party skips home's gathering for him
  when stock allows (see "Skipping home's gathering for the EU Horseman").

Simulated over 2026-10-24 UTC with USIV's real lineup and EU's rotation (realm clock UTC+1): the
only early hop is EU's 17:00 UTC round. It hops at 16:46 and needs 66 min against 73 to the
18:00 crabxx. EU 05:00 is blocked by the home Horseman, and the other US realms' rounds by home's
own 11:00/23:00 rounds. Holds start 32 min before goobrawl 01:00, franky 04:00 and crabxx 18:00,
and abtesting no longer holds. With a mrpumpkin respawn 10 min out, the 16:46 hop still goes.

**Scheduled windows only (2026-10-23, the user's call).** The admission check uses
`msUntilHomeScheduledEvent`, not `msUntilHomeWindow`, so mrpumpkin/mrgreen respawns don't count.
They die whenever players kill them, and with an unstable player base the next death can't be
predicted. Included, they would close every trip all Halloween: alive means a hold, dead means a
respawn within 54/94 min, under the ~66 min a trip needs. Two placements follow from that. The
early hop runs **before** `shouldHoldAtHome`, which also holds for those two: a scheduled hold
can't conflict, since the admission check already rejects a trip into one. And
`hasEarlyHopEventHere` sits **above** `shouldReturnHomeToSettle`, so a Pumpkin respawn can't
recall the party mid-trip. The cost is the home table on a Pumpkin/Green kill that lands within
~30 min of coming back. Below the settle hop, the soft-boss/event checks still keep the party on
a live event here, and the boss race and "nothing left to chase" can't pull it home mid-wait. Afterwards the Witch's "gathering is over" rule, or
"nothing left to chase", brings it home under 30 min of fatigue, which the admission check
already budgeted. A lineup entry is read only when `scheduled` or `live`: `missed` ones keep a past
`at` and would otherwise block forever.

**The two policies**, both behind `FATIGUE_AWARE_HOPPING`:

- `shouldHoldAtHome()` — refuse to leave home when a home-table boss is live or `spawn`-scheduled
  here, or when the next window is within `HOME_RETURN_LEAD_MS`, the same lead the settle hop uses.
- `shouldReturnHomeToSettle()` — while away, go home once the next home window is within
  `HOME_RETURN_LEAD_MS` (fatigue + 2 min slack). It deliberately does **nothing** below
  `REALM_FATIGUE_MS`: under 30 minutes it is already too late to settle, so burning the trip buys
  a fatigued arrival and we may as well keep racing.
**Guard order in the hop tick is load-bearing.** `shouldReturnHomeToSettle` runs *before*
`hasSoftenedBossHere`/`hasEventWorthStayingFor`, and getting this backwards silently defeats the
whole feature: the settle band is only `HOME_SETTLE_MARGIN_MS` wide and it expires, so a boss
softened on the realm we happen to be standing on would hold us there through the entire window
and we would arrive home fatigued with nothing to show. A foreign boss pays no home drops; the
scheduled home one does. An open crypt no longer outranks the settle hop (2026-11-15): the crypt
keeps until the party is home again, a window does not. The at-home path is unaffected either way, since
`shouldReturnHomeToSettle` returns false the moment `isAtHomeServer()` is true.

- `homeDropRank()` reweights the candidate sort. A home-table boss on our own realm jumps ahead of
  the HP race entirely; a home-table boss abroad sorts behind every boss without a home table,
  whatever their HP. The rank must sit **before** the HP fraction in `hopPriority`: as a key after
  it, a continuous number, it only ever broke exact HP ties and deprioritized nothing.
- An announced `spawn` more than `SPAWN_OVERDUE_GRACE_MS` (5 min) in the past is ignored by
  `msUntilHomeBossSpawn`. Clamped to 0 instead, a `{live: false, spawn: <past>}` entry the server
  never refreshes (e.g. after a season ends) would read as "window in 0m" and pin the squad home
  forever.
- **Kill-time credit.** Home drops roll at death, not spawn, so the fatigue only has to be gone
  before the kill ends. `trackHomeBossKills` (fed from every home-realm `_absorb`) logs each
  home-table boss's spawn-to-death time into localStorage `homeBossKills`: the spawn is the
  `spawn` date announced while it was dead, the death is the first status carrying a new
  announcement. A kill is only recorded if the boss was seen live within `REALM_STALE_MS` of that,
  so a death we missed (offline, stale socket) never logs an inflated time. Only the kill list is
  persisted; the in-progress watch (`homeBossWatch`) is in memory, so a reload mid-fight skips
  that kill instead of timing it from an old spawn date. `msUntilHomeBossSpawn`
  adds `KILL_TIME_CREDIT` (0.25) × the average of the last 5 kills, which shifts the settle band,
  its 30-min floor and the hold lead together. Scheduled dailies/nightlies get no credit.

**Where home actually is.** `HOME_SERVER` lives in the config at the top of slot 7 with
`getCurrentServer`/`getHomeServer`/`isAtHomeServer` — first moved out of slot 14 into 25 so the
dependency runs one way, then into 7 (2026-09-26) because 25 only loads for hop-enabled characters
and the cave's realm guard on the fighters needs it too. It is a hand-maintained mirror of what Bean was told — **CODE cannot read the real home
realm**; there is no `character.home`, nothing in `runner_functions.js`, and `set_home()` returns
nothing useful. Every policy here is only as correct as that constant, so it is the first thing to
check if the guards misfire.
**Superseded (2026-11-03):** the game frame does know the real home. `game.js` sets
`character.home = data.home` on `start` and again on the `home_set` response. That is the frame's
own `character`, so CODE reads it as `parent.character.home`; the runner's proxy does not list it.
caracAL evaluates `game.js` too. `settleHome` uses it (see below), and `HOME_SERVER` is still what
the policies check.

## Merchant loops: one per concern, one walker at a time (`basic_merchant.5.js`)

The old 750ms `setInterval` awaited one `Promise.allSettled` of every craft, compound, upgrade,
exchange, dismantle and sell under a 5-minute ceiling. It had two faults, the same two
`runLoop` fixed for the fighters: everything ran at the pace of the slowest member (a craft
walking to Leo held up compounding and selling), and a slow pass overlapped itself, so hundreds of
passes could be in flight at once.

`startMerchantLoops()` replaces it and starts every merchant loop, once `settleHomeFirst` is done
(the settle walk to Bean has no duty, so chores walking alongside it would fight it; the wait
respawns by itself, since no loop is running yet):

- `merchantStand`: stand open/close, the one chore that must react within 100ms.
- `merchantUpkeep` (750ms, `upkeepGapMs`): scare, heal request, equip, and `sortInv` only while
  idle (`isMerchantIdle`: not moving, no duty). The computer is no longer pulled here: it is in
  `MERCHANT_CARRIED_EXTRAS` (with the cavalry `tracker`, which nothing fetched before), so `retrieveMerchantGear` fetches it on bank visits and
  `getMerchantGearKeepIndices` keeps the store routine from banking it.
- `merchantUpgrade`: `upgradeInv`, then `probeLuckySlot` when it upgraded nothing.
- `compoundInv`: its own loop, so compounds and upgrades run side by side.
- `merchantDisposal`: `freeBagSlotForWork`, exchange, dismantle, sell, one after another.
- `merchantCraft`: the craft table. Its bookkeeping scans the bag and every bank slot for ~20
  recipes, so a pass only runs when the bag or bank (a JSON signature) changed, or every
  `craftIdleMs` (5s), which covers gates that are not items: duty, gathering, gold, standing at Leo.
- `merchantRoute`: handles events, dungeon opening, gathering, `moveHome` and emergency banking, one step at a time.

The chores run through `runChoreLoop` on `runLoop` (renamed from `runSkillLoop`, as it now drives
chores too): the next pass starts 100ms after the last one ends (`MERCHANT_LOOPS.gapMs`; upkeep
uses `upkeepGapMs`). `whileMoving: true` because the
stand close needs to run mid-walk; `whileDead` only on `merchantRoute`, which respawns; and a
5-minute `timeoutMs`, since at the 1s default a craft walk would time out and the next pass would
start while the walk was still going.

**The boot loops run on `runLoop` too.** `syncBankData`, `bankLoop`, `lureMechaGnome`, `dragEnt`,
`cavalryOneeyeLoop`, `merchantAttackLoop` and `merchantScoutingLoop` return their next delay
instead of calling `setTimeout` on themselves: `runLoop` takes a number a pass resolves as the
delay before the next one (an explicit `nextDelayMs` still wins, and no existing cast resolves a
number). They keep `whileMoving`/`whileDead` on, since each checks
walking and death itself, and `timeoutMs: Infinity`: a lure, drag or scout sweep runs for minutes,
and a timeout would start the next pass mid-walk. `bankLoop` keeps its early wake by polling:
`scheduleNextBankRun` only records `bankSchedule`, and the loop checks `isBankRunDue` every
`BANK_IDLE_POLL_MS`.

**Walks never overlap.** Every walk a loop starts goes through the `ERRAND` duty, and the duty is
taken in the same synchronous step as the `smart.moving`/`isAdvanceSmartMoving` check.
`runErrand(walk)` is that gate for craft, dismantle, exchange, exchange stock fetching and the emergency bank store.
Every `takeDuty` caller checks the lock it got: the gnome lure, ent drag and scout sweep used to walk
on without it when refused.
`takeDuty` also refuses while gathering, so an errand never cancels a gather walk. `moveHome` and
the gather walks check `isOnDuty()` (and `moveHome` also checks the movement flags) right before
they move, so they stay out of an errand. A craft standing next to Leo, or one using a computer,
crafts without the duty because it doesn't move.

**Known gap, not fixed (2026-12-05): `moveHome` can fire mid-event.** Seen once: the merchant
walked out of Franky's map through the door, then came back and kept fighting. Likely chain:
`mustAbandonFight` (`isInvFull(3)`) drops the event and `releaseEventDuty` clears
`currentEventName`, which is what keeps a committed boss joinable while its aggro flips. From then
`getEventToJoin` reads `isEventTanked` on the momentary target, so one aggro flicker makes it empty;
`merchantRoute` sees no event and no duty and calls `moveHome`, a walk that holds no duty. A sale
frees a slot, the event duty is retaken, and the event's own `advanceSmartMove` overrides the walk
home. The 100ms route catches that window far more often than the old 750ms tick did. Walks under
a duty (bank trips) are safe: `isMerchantBusy` keeps the event off until they end. Proposed fix:
gate `moveHome` and gathering in `merchantRoute` on the event still being live
(`isEventStillLive` / `serverCurrentlyHasLiveEvent`), not only on `getEventToJoin()`. Unconfirmed
without logs: a fighter's `overEvent` service request or the bag-full bank trip can also pull the
merchant off a boss, by design.

**Watch in-game (untested as of 2026-12-05):** ~6 loops at 100ms (raise `MERCHANT_LOOPS.gapMs` if
the merchant's CPU climbs); `sortInv` waits while any duty is held, a long event included; any
`runLoop` cast that resolves a number is taken as its next delay.

**Seen in-game 2026-12-05, fixed.** (1) Gather → home → bank → home: a bank run deferred by
`shouldGoChilling` came due the moment the gather ended, and `bankLoop` took the `ERRAND` lock
without checking the movement flags, so its forced `goToBankFloor` overrode `moveHome`'s walk
(which holds no duty). `bankLoop` now waits while `smart.moving`/`isAdvanceSmartMoving`.
(2) Parked on the fishing spot, exchanging, not fishing: with a computer `exchangeFrom` runs on the
spot every 100ms and recast `massexchange` (30 mp, 50ms cooldown, eaten by each exchange) down to
50 mp, while fishing/mining cost 120 (design/skills.js); `walkAndGather` skipped the cast silently
and `merchantRoute` kept picking the gather, so `moveHome` never ran. `massexchange` now keeps
`GATHER.mpReserve` in reserve.
(3) Rod out on the spot, then off to the bank, back to fish later: with the bag at exactly
`GATHER.freeSlots`, `canGather` was false, so `merchantRoute` called `moveHome` during the rod
`equipBatch` (it only checked `c.fishing`/`c.mining`, not the walk-and-cast window). The walk home
made the server reject the cast `fishing_fail` / `moving`; live, a rejected cast does not start the
cooldown (the GitHub server.js would). The rod swap also costs a slot (broom and `wbookhs` go in),
so gathering stayed off and the bank took him. `merchantRoute` now gates `moveHome` on
`!isGathering()`; a `moving` rejection is retried by the next route pass.

## smartMove sessions and magiport (`strategic_smart_move.21.js`)

Findings from the "bots ask for magiport though the mage isn't near the destination" debugging
session (2026-07-19):

- **The magiport eligibility check must compare maps explicitly** (`mageInfo.map ===
  toPosition.map`), not lean on `distance()` cross-map behavior alone — `mageLocation`
  (localStorage, written by basic_mage.4.js) is a plain snapshot, and if `map` is ever missing
  from either side, `distance()` silently degrades to raw coordinate math, matching a mage on a
  completely different map whose x/y happen to line up. advance_smart_move.20.js always had this
  guard; the strategic rewrite lost it. Known remaining hole: crypt *instances* share
  `map: "crypt"`, and `mageLocation` doesn't record `in`, so cross-instance false positives are
  still possible around crypts.
- **`cleanUp(session)` is session-guarded** for every teardown that a *finished* session runs
  (`finally` blocks, magiport landing) — an old session's deferred `finally` used to clear the
  timers of the newer smartMove that had already taken over, flip `isSmartMoving` off, and
  `stop()` its movement. Only the "a new smartMove is starting" call at the top of `smartMove()`
  cleans unconditionally.
- **Magiport is verified, not fire-and-forget**: after `send_cm(MAGE, "magiport")` + 1.5s, the
  session only ends if the character actually arrived (same map, within 300 of destination);
  otherwise the walk continues and `_magiportCheck` keeps retrying — a lost cm / busy mage used
  to strand the character mid-route with the whole session torn down.
- The main walk loop's per-segment errors are deliberately caught-and-abort, **not** re-pathed:
  after magiport/transport/door the server can lag and the transport promise may never resolve,
  so "re-path from current position on mismatch" was considered and rejected (the commented-out
  map assertion in the walk loop is a leftover of that).

## Gnome luring: why the merchant must not scare (`lureMechaGnome`, merchant_luring.24.js)

`isLuringMobs` exists to suppress `scareAwayMobs()` — scare is the one skill that undoes a lure,
and the merchant is always *able* to scare: `calculateMerchantEquipments` keeps jacko on the orb
except while the luck set is up, and `scareAwayMobs` re-equips it itself anyway. There are two independent scare sources, and
the flag only covers one of them:

- The merchant's own 750ms loop, gated by `if (!isLuringMobs) scareAwayMobs()`. `isDraggingMobs`
  needs no separate gate because `dragEnt` sets both flags.
- `smartMove`'s internal 1s scare interval, which is **opt-out per call** (`useScare` defaults to
  `true`) and lives from before the walk starts until `cleanUp()` at the end of the move. The flag
  is invisible to it, so every leg walked while luring must opt out by hand.

  **The pre-magiport scare (debugged 2026-08-02).** Symptom: the gnomes are shed seconds before
  the magiport lands. `{ map: "cyberland" }` with no x/y resolves to `G.maps.cyberland.spawns[0]`,
  so "travel to cyberland" ends with an in-map walk *among the gnomes* — and that leg was still
  on the default `useScare: true`, so the first gnome to aggro was scared off ~1s later, while the
  merchant was still waiting on the mage. It now passes `useScare: false`, which also matches what
  the flag already means for the rest of the lure: the 750ms loop's scare is suppressed for the
  whole duration, so the trip was never scare-protected by anything else anyway.
  `dragEnt`'s `advanceSmartMove("ent")` still runs on the default — harmless there, since the drag
  picks and aggroes its ent *after* that walk finishes, but it is the same untouched hole.

**The magiport-landing race (debugged 2026-07-25).** Symptom: the merchant aggroes the pack, gets
magiported home, and immediately scares it off. Cause was neither `useScare` nor a leaked
`onDuty`, but the handoff wait ending instantly. A magiport landing arrives *before* the local
entity list repopulates, so `get_player(partner)` briefly sees nobody; the handoff predicate
treats "no partner nearby" as "nothing to hand off to, done", and `waitUntil` evaluates its
predicate once *before* its first `sleep` — so it resolved on tick 0, `finally` cleared
`isLuringMobs`, and the very next 750ms tick scared the gnomes that were still targeting the
merchant. Fixed by waiting (≤3s) for a partner to actually appear before the handoff check runs.
General rule: any `waitUntil` predicate with an "abort because the world looks empty" escape is
unsafe immediately after a map change or magiport — give the entity list time to settle first.

Residual, deliberate: if the 10s handoff wait times out with gnomes still on the merchant, the
lure gives up, `isLuringMobs` drops, and the merchant scares them off rather than tanking them
indefinitely.

## Ent luring (`dragEnt`, merchant_luring.24.js)

Self-rescheduling loop on the merchant, same shape as `lureMechaGnome`. Goes and aggroes a wild
`ent` with a dartgun (long range, low commitment), then walks it home along a fixed waypoint path
so the tanker can pick it up at the farm spot (see above) instead of the whole party having to
travel out to it. A run can bring back up to `MAX_CONCURRENT_ENT` of them (see below).

Guards before/during a run:
- Only runs at all while farming `desertland` (`map === ENT_LURE_MAP`).
- Skips if already busy (`onDuty`/`isLuringMobs`/smart-moving/chilling), a live server event is
  running, or the field report says the party already has `getMaxEntAtSpawn()` ents engaged at
  spawn (`hasMaxEntsEngagedAtSpawn`, see "Field reports must fail closed") — avoids double-luring.
- Requires the party's own `PRIEST` to be an online sibling (`isPriestOnline()`), checked both
  before starting and repeatedly mid-lure — if `dynamicParty()` swaps PRIEST out for ROGUE while
  an ent is being dragged, the lure aborts cleanly rather than bringing home an unhealed tank.
  `isMyPriestOnline()` branches on environment: `parent.caracAL.siblings` under the runner,
  `get_active_characters()[PRIEST]` in-browser (both only see characters under the *same*
  controller — a priest logged in elsewhere reads as offline, deliberately). The in-browser
  branch exists because `parent.caracAL.siblings` is a guaranteed TypeError there, which used
  to kill the loop (see below).

### Which ent to grab (`getFurthestEntFromFirstAnchor`)

The run used to take `get_nearest_monster({ type: "ent" })`, which grabs whichever ent happens to
be closest on arrival — usually one sitting right on `ENT_FIRST_ANCHOR`, the first waypoint. Walking
that one home means the rest of the path back out of the spawn passes *through* the ents we didn't
take, collecting them accidentally. Picking the ent **furthest** from `ENT_FIRST_ANCHOR` means the
walk back moves away from the remaining pack instead of into it. Ents already aggroed on someone
else are skipped so we don't steal another player's mob.

### Dragging more than one (`walkEntsToSpawn`, `MAX_CONCURRENT_ENT`)

The walk tracks an array of ids rather than a single one — a full round trip is expensive, so the
merchant tops the train up to `MAX_CONCURRENT_ENT` (2) opportunistically while walking rather than
making a second trip. Per tick, with one attack available:

- **Re-aggroing a slipped ent always wins over picking up a new one.** Losing the ent already half
  way home is strictly worse than not adding a second.
- A pickup candidate must be untargeted, inside the same aggro band as the re-aggro check
  (`isInEntAggroBand`), *and* within `ENT_PICKUP_TOLERANCE` of the mean distance from us to the
  ents already being dragged. The average is what keeps the train together: scare is an area
  effect on a ~5s cooldown, so a *level* pack closes in at once and a single cast covers all of
  it, while a strung-out one trips the scare on the leading ent and lets the trailing one arrive
  into a cooldown and hit for free.
  **Currently set to 999, i.e. deliberately disabled** — the loose version is being trialled
  (2026-07-29). The guard was kept and the constant widened precisely so the fix is one number:
  drop it back to ~10 if the merchant starts eating hits mid-drag.
- The cap counts *live* tracked ents, not ids ever added, so a despawn mid-drag frees a slot.
- Scare fires if **any** tracked ent is inside the buffer; the handoff check requires **every**
  tracked ent to have a target that isn't us before the run resolves.
- **Handoff is checked every tick, not only on arrival** (2026-08-06). It used to sit inside the
  `arrived` branch, so once the fighters took the aggro near the farm spot the merchant still
  walked out the remaining waypoints for no reason. Once nobody's ent is ours the drag is over
  wherever we happen to be standing — the only thing arrival still gates is the 10s grace period
  for holding aggro when *nobody* has picked the train up yet. The `finally` also `stop("move")`s,
  because `aborted` is only read between legs and would otherwise let the current leg finish.

`positionAtEntAimPoint`/`aggroEnt` still operate on the seed ent only — the extra ents are picked
up during the walk, not at the aim point.

### Both ent caps are a question, not a constant (`getMaxEntAtSpawn`/`getMaxConcurrentEnt`)

`MAX_ENT` (3) and `MAX_CONCURRENT_ENT` (2) are what the party can hold *with an outsider tank* —
one of `TRUSTED_PARTNERS` sharing the field. On our own, the same numbers are what gets the party
killed, so both collapse to `SOLO_MAX_ENT` (1): one ent at spawn, one ent per run.

The signal is **a partner standing with the field observer**, not a name in the party list. Being
partied with someone farming elsewhere tanks nothing for us, so `publishEntFieldReport` — already
the only script that has eyes on the farm spot — also reports `trustedPartnerNearby` (a live,
non-rip partner within `ENT_FIELD_PARTNER_RANGE` of the reporter), and the merchant reads it off
the same report it already reads the ent count from. That also means the caps inherit the report's
fail-closed rule: a stale report reads as *no partner*, i.e. the solo caps, matching
`hasMaxEntsEngagedAtSpawn`'s "assume the field is full rather than lure blind".

Both are asked per tick rather than resolved once per run, so a partner logging off mid-drag stops
the train from being topped up. It cannot *shrink* a train already aggroed — there is no way to
drop an ent but scare, which the walk is already doing for damage.

`TRUSTED_PARTNERS` moved to the config block in basic_function.7.js when the fighters started
needing it for the report. It must live in exactly one file: slot 7 and slot 24 are evaluated into
the same global scope on the merchant, so a second `const` of that name is a redeclaration error
that takes the whole merchant down.

### Death mid-lure used to freeze `dragEnt` permanently (fixed 2026-08-06)

`walkEntsToSpawn` always checked `character.rip`, but the two phases before it did not, and a
corpse can never satisfy either loop's exit condition: `positionAtEntAimPoint` loops until the
character reaches its stand point (a corpse never moves) and `aggroEnt` loops until an ent targets
us (a corpse can't attack). Since neither phase reached `dragEnt`'s `finally`, the loop never
rescheduled *and* kept `onDuty`/`isLuringMobs`/`isDraggingMobs`/`luringMobType` held — only
`onDuty` is ever recovered, by the 5-minute duty watchdog in `basic_merchant.5.js`.

The abort condition is **death or priest offline only — deliberately no time deadline**, a real
lure can legitimately run ten minutes. `assertEntLureAlive()` is polled by every ent-lure loop
(including `walkEntsToSpawn`'s `step`, replacing its silent `rip` resolve, so death is logged
rather than looking like a completed run).

Polling alone isn't enough, because a guard only runs if the loop's awaits settle:

- `untilDoneOrDead` wraps every await that can outlive a death: the in-loop `move`/`smart_move`
  calls and the cross-map `advanceSmartMove("ent")`. None of them check `rip` internally, and a
  move issued while dead can stay pending forever, which would stop the guard from ever being
  reached again. It races the call against a `character.rip` poll, tracks completion so the poll
  timer stops instead of recursing for the life of the session, and keeps a no-op `catch` on the
  tracked promise so a rejection arriving after the race was abandoned isn't an unhandled one.
- **No timeout on those moves.** A first attempt bounded them at 2s; a single leg with two ents
  chasing legitimately takes anywhere from seconds to minutes, and the timeout just made the loop
  reissue `move()` on top of itself. Death is the abort condition, not elapsed time.
- `walkEntsToSpawn`'s `step()` body is wrapped in `try/catch` → `reject`, because it schedules its
  next tick as its last line: any unexpected throw above that left the wrapping promise unsettled
  (hang + leaked locks).

Still open: a failed waypoint `move()` in `walkPromise` silently strands the step loop holding
aggro — it now ends when the merchant dies or the priest drops, but not on a stuck walk.

## Equip batching vs `penalty_cd` (`equipBatch`, strategic_fn.11.js)

Every equip adds `EQUIP_PENALTY_MS` (120ms) of server-side `penalty_cd`, a booster `shift`
`SHIFT_PENALTY_MS` (240ms), `unequip` nothing. The server never refuses a skill over it:
`consume_skill` (server_functions.js ~L3453) adds `min(penalty_cd, 10000)` to the cooldown of
whatever skill is used, and the condition keeps ticking. What actually delays our shot is the
*client* gate: every `isAttackReady` waits for `!character.s.penalty_cd`, kept on purpose so the
rhythm looks clean (shooting through it would land the hit earlier at no cost to the next one).

The client only learns of the penalty from the echo, one full ping after the send, then counts it
down locally (game.js ~L5435). So for an equip sent `ttna` before the next shot comes up:
`ttna >= ping + P` costs nothing; `ping <= ttna < ping + P` makes the gate wait `ping + P - ttna`;
`ttna < ping` fires before the echo and the server adds `P - ttna` to the next cooldown.

`equipBatch` slices the batch to what fits in the time left before the next attack, minus:

- the `penalty_cd` already running, plus `unansweredPenaltyMs` (sent but not echoed yet),
- the booster `shift`'s penalty when one was dispatched this call,
- `min(ping / 2, 100)`. The exact zero-cost reserve is a full `ping`; this is a deliberate
  compromise — it admits swaps that delay a shot by up to `ping / 2` (or `ping - 100` on laggy
  connections) in exchange for fewer trimmed swaps and starvation releases. Kept after the
  2026-10-10 trace; switch to `character.ping` only if the rhythm visibly stutters after swaps.

Sliced-off items aren't lost — the next `equipBatch` tick picks them up.

"Time left before the next attack" when the attack cooldown reads 0 (written 2026-10-04): it used
to count as a whole free attack period. But 0 also means "shot ready but `mainLoop` hasn't fired
it yet" and "`attack()` sent, reply not back" — the client only re-bases `next_skill.attack` on the
reply, so for a full ping after every shot the cooldown still reads 0. The 100ms strategy loop
landed in that window all the time, swapped a full gear set, and the resulting `penalty_cd` held
`fight()`'s `!character.s.penalty_cd` gate shut past the next ready time: the mage visibly fired
off-rhythm, bunched around kills and target changes (luck set at <=15% hp, weapon picks). Now 0
budgets nothing while `isShotPending()` (target alive, in attack range, `shouldAttack`), and the full
period only when no shot is coming. The projectile's flight is after the reply, so it is ordinary
budget. A controlled smart move counts as "no shot coming" (mainLoop throws before `fight()`):
otherwise the warrior's mid-move cleave restore saw a ready cooldown plus a target in melee range,
budgeted 0, and walked on with the cleave axe and no offhand, since the strategy loop that would
retry is paused while moving too.

Budget 0 there starves laggy bots: the only budget left is reply-to-next-shot, roughly
`period - ping - ping*0.95` after `reduceCd`, so at ~400ms ping a 9-slot luck set would take ~9
shots. Hence the starvation release: `equipHold` remembers since when the budget has kept trimming
a swap (or skipping a booster `shift`); once that exceeds `EQUIP_STARVE_ATTACK_PERIODS` attack
periods the next call goes out unsliced and accepts the delayed shot. Callers only call
`equipBatch` while a slot mismatches, so a swap that stops being wanted never clears the hold
itself — a hold not refreshed within one attack period is treated as dropped, not starved.

The hold is keyed by the wanted set (every suggested slot plus the target booster), and a
different set restarts the clock. Otherwise gear that flips faster than it can be applied (luck
set at <=15% hp, normal set after the kill, per-target weapons) keeps one hold running across
sets and periodically releases a full swap, i.e. a delayed shot. The cost: under that churn on
high ping a swap may never finish, which was preferred over spending shots on it.

`midasLooting`'s own `penalty_cd` bail is scoped to `MIDAS_CHARACTER` for the same reason in
reverse: only its first branch spends penalty, by swapping into the midas set. The other two
branches just call `open_chest`/`loot()`, which cost nothing. Unscoped, the guard starved the
merchant specifically — his gear table flips on `shouldHoldAttackWeapon()`, so killing the mob
that dropped the chest is itself what re-equips the broom, and the resulting ~240-480ms of
penalty covers exactly the window where the chest exists.

The in-combat midas swap is owned by the gear calculator, not by `midasLooting`. Firing all of
`MIDAS_GEAR` at once (7 equips + a booster `shift`) cost ~1s of `penalty_cd`, delaying several
attacks. Now `calculateMageItems` overlays `MIDAS_GEAR` while `wantsMidasGear()` holds, so the
strategy loop's budgeted `equipBatch` puts it on a few pieces per attack gap, and `midasLooting`
waits until `midasSlotsPending()` is empty before opening chests. Two consequences:

- `midasLooting` must not set `isLooting` while it waits — `equipBatch` bails on `isLooting`, which
  would stall the very equips it is waiting on.
- Once the chests open, the count drops below the threshold and the calculator switches the combat
  set back on the same budgeted way. `forced` (server hop, cm) still does the unsliced full swap,
  and smart-moving still loots in whatever is worn. Only our own mage gets the overlay;
  `CrownPriest` is another player on `MIDAS_CHARACTER` only so our bots leave chests to him.

Booster handling: a caller-suggested booster wins outright; the luck/xp auto-swap only runs when
no booster was suggested (previously a suggested-but-already-equipped booster fell through and
got swapped away). `suggestedItems.booster` is always deleted afterward because "booster" is not
a real equipment slot — leaking it into the slot loop would try to `equip()` it.

Options (second arg, replacing the old `forced` boolean): `preventPenaltizeNextAttack` (default
true) is the old force switch — false skips the `penalty_cd`/`cc`/`isLooting` bail, the batch
slicing and the booster-shift budget check. `preventKeySnatch` (default true) false ignores the
`isEquipingItems` latch. Old `equipBatch(x, true)` call sites are now
`equipBatch(x, { preventPenaltizeNextAttack: false, preventKeySnatch: false })`.

## The server view of gear (`inFlightSlots`, strategic_fn.11.js)

For about one ping after an equip is *sent*, `character.slots`/`character.items` still show the
old gear, while the server already has the new gear. Anything built from the client view in that
window is wrong: a restore can't find the weapon it wants (it is "equipped" client-side but already
on its way to an inventory slot), and a "do I already hold it?" check can re-send an equip whose
source slot now holds the *displaced* item, swapping it right back.

So every equip/unequip/booster `shift` goes out through `sendEquips` / `sendUnequip` /
`trackInFlight`, which record per slot `{ item, previous, num }`: what goes in, what comes out, and
the inventory slot `num` where `previous` lands. For an equip that is the slot the new item left;
for `unequip` it is the first free slot (`add_item`, server.js). The record clears when the reply
arrives — the server sends the slot update (`resend`) *before* `success_response` for `equip`,
`equip_batch` and `unequip`, so the slots are already fresh — or after `EQUIP_TIMEOUT_MS` if no
reply comes.

Readers:
- `getServerSlot(slot)` / `getServerItem(num)` are the server view; `findMaxLevelItem` reads
  through `getServerItem`, so it finds a displaced weapon in the slot it is about to land in.
  Identical to the client view when nothing is in flight.
- `buildEquipPromises` compares against `getServerSlot`, and budgets `unansweredPenaltyMs` (120 per
  equip, 240 per shift, not yet echoed into `character.s.penalty_cd`) on top of the echoed
  penalty. `unequip` costs no penalty.

Gaps: per-slot entries are overwritten by a newer equip to the same slot (the newest one is
what the server ends up holding, which is what matters); the penalty counter still counts both. Stat
reads (`item_info(character.slots.mainhand)`, `character.attack`) stay on the client view on
purpose — they must match the stats the character actually has.

## Restoring gear before the swap resolves (`warriorCleave` / `warriorStomp`)

Cleave and stomp only need their swap weapon equipped *server-side when the skill runs*, and
cleave procs sugarcane off whatever is on at that moment — the same trick the candy-cane swap
uses. So the restore `equipBatch` is fired synchronously right after `use_skill`, in the same
promise array, instead of waiting for the skill (or even the swap) to resolve. It used to need a
hand-built `fallback`/`penaltyModifier` for the pre-swap client view; the swap now goes out
through `sendEquips`/`sendUnequip`, so the restore just reads the server view. `restoreItems` is
still computed *before* the swap is sent, as it always was.

`preventPenaltizeNextAttack` stays on, so if the unanswered penalty leaves no budget the restore
is simply skipped and the existing `setTimeout(currentStrategy, penalty_cd)` backstop picks it up.
Only `preventKeySnatch` is turned off — the restore runs inside the swap's own
`isEquipingItems` window on purpose.

Flag ownership: `isEquipingItems` follows the same "never release a lock you didn't take" rule
as the merchant's `onDuty` — `warriorStomp` used to clear it unconditionally despite never
setting it (it only calls `equipBatch` with the force options, which manages the flag itself), which could
unlock a concurrent `equipBatch` mid-flight; `warriorCleave` only clears it when its aggro
branch actually claimed it. `equipBatch` itself follows the rule too: it records whether the
latch was free on entry and only clears it in that case, so a `preventKeySnatch: false` call
nested inside someone else's swap can't unlock it early.

## Lantern shield's shelter is a swap-in skill (`useShelter`, strategic_fn.11.js, 2026-10-21)

`lanternshield` (offhand) grants `shelter`: 240 mp, 60s cooldown, any class. It sets `sheltered`
(+480 armor, +320 resistance, speed capped at 10, 6s). The server only checks the slot when the
skill runs, then writes the condition straight into `player.s`, in the same branch as `hardshell`,
so taking the shield off doesn't end it. `useShelter` therefore does what cleave does: the shield
equip, `use_skill("shelter")` and the swap back to the old offhand all go out together, under the
`isEquipingItems` latch. An empty offhand is restored with `sendUnequip`, since `equipBatch` drops
an `undefined` slot instead of emptying it. The priest fires it on the warrior's hardshell danger
check (more than 500 average damage taken and under 50% hp), never on a trip. A +0 shield is on
both fighters' keep lists, so a merchant handoff doesn't ship it back.

## `strategic_fn.11.js` math conventions

- `calculateDamage()` already multiplies by `fromEntity.frequency` — it returns DPS, not
  per-hit damage. Don't multiply by frequency again at call sites (an old cleave path
  double-counted it). Per-hit damage = pass `{ ...entity, frequency: 1 }` (see
  `ProjectileManagement._calculateSingleHitDamage`).
- Healer sustain is always compared in per-second units via `healerHps()`
  (`heal || attack * 0.5`, times frequency); mob pressure via `totalMobDps()` (sum of
  `calculateDamage` times each mob's `mobbingMultiplier`). Cleave's safety check previously
  compared per-hit heal against DPS, making it far more conservative than intended.
- **`healerHps` is the healer's peak, not its current gear** (2026-10-20). The priest swaps to
  tank/stat gear between heals, so the live `heal` dipped and the warrior's `isAllyInEmergency`
  off-tanked a priest that was well inside its heal. The peak is kept per healer name and never
  decays, so a frequency buff seen once (warcry) stays in it; it is counted at 95%
  (`HEALER_PEAK_SAFETY`). Every per-second heal check, the priest's own taunt/zap pulls and
  `isOutHealed` included, reads it. `getHealPower` is the separate per-hit peak, used only for
  `getPlayersToHeal`'s missing-hp threshold.
- **Mobbing, per server `complete_attack`** (2026-10-20): the bonus starts only when
  `target.targets > 3` (4+ mobs on the player, any damage type). Each hit raises `target.combo`
  (reset after 5s without a hit), and the multiplier is capped at `max(300 / attack, 1.2)`, with
  `attack` the mob's pre-crit attack. Under sustained aggro the combo reaches the cap, so the cap is
  what `mobbingMultiplier` returns: 1.2 for any mob with attack ≥ 250, while weak mobs climb toward
  ~300 per hit. The old flat 1.5 at ≥3 mobs overestimated odino packs by ~19%.
- **Monster crits are in `calculateDamage`** (`monsterCritFactor`, from `G.monsters` crit /
  critdamage: a crit is `2 + critdamage/100`). Player crits are left out on purpose: one-shot
  checks need the guaranteed hit, not the average.
- Worked example, priest 650 armor / 4111 heal × 1.42 vs odino (550 atk, 0.9 freq, 25 apiercing,
  5% crit; on a `grow` spawn +5% atk and +0.008 freq per level, max 12): 46.3% gets through, one
  odino ≈ 240/s at level 1, 7 ≈ 2020/s, 14 ≈ 4040/s, against 5838 heal/s. 14 odinos outpace the
  heal from about level 8 (≈ 6060/s).
- `item_info()` (basic_function.7.js) returns a *fresh* object per call (spread of `G.items`
  data + computed properties, including `.id`) — safe to annotate, but nothing memoizes across
  calls, so derived fields like `explosion_delta` must be computed where the object is built
  (see `resolveBowInfo`).
- `BLAST_RADIUS` is computed once at load on purpose: it's the *max* blast the character could
  field from anything in slots/inventory, not the currently-equipped blast.
- Splash is `explosion` on physical classes and `blast` on magical ones; `splashOf(info)` and
  `explosionScore` read either, so the ranger's bow scorer also serves the mage.
- The mage's gear (`pickMageGear`, 2026-10-28) scores every owned weapon with the rest of the gear
  picked around it, by `mageFightModel`: shots per second capped by the mp budget, times what a
  shot lands. See "Mage gear under the mp budget" below.

## Live character info (`character_info.55.js`, 2026-11-07)

`getCharacterInfo(name)` gives any character's published info with the same fields in both clients, so
readers don't branch. In the browser it reads the character's iframe directly, as `getCharacter` did:
always live, nothing is written. Under caracAL each character is its own process, so it goes through
`sessionStorage`, not `localStorage`: the coordinator keeps it in a plain `Map` and forwards each write to
every character, with no disk involved. `localStorage` does a sync file append per changed value, and the
old `mageLocation` wrote one every main loop tick. Nothing here survives a restart, and that's the point:
anything that must stays on `set()`.

- **Two speeds.** Status (`hp`, `mp`, `frequency`, `map`, `in`, `x`, `y`, `rip`, `target`) goes out on a
  250ms interval, only when it changed or once per second. Timing fields go out the moment they
  change: `lastShotAt` from `leadSkillTimeout` (the reply's time less half a ping, plus any penalty the
  server added) and `penaltyUntil` from `trackInFlight`. A faster status interval adds no accuracy to
  those, and its only readers are smart-move and magiport checks.
- **`at` replaces `mageLocation.time`.** A reader that cares about staleness compares it itself. Under
  caracAL an entry outlives its character, so `getMageInfo` still checks `siblings` first.
- **`in` is published too**, for the crypt-instance hole noted under smart move. No reader uses it yet.
- Entries are about 200 bytes. Every write reaches every process, so keep them small.

## Mage gear under the mp budget (`mageFightModel`, 2026-10-28)

Server formulas (upstream `server.js` `calculate_player_stats`, `server_functions.js` `consume_mp`):

- `mp_cost = class mp_cost × (1 + min(level, 80)/10) + item and class-weapon mp_cost + crit×1.25 +
  lifesteal×1.5 + manasteal/5 + piercing/15`. Only the class base is level-scaled: the mage's 5
  becomes 45, while gstaff's `great_staff` +160 and the wand's −18 are flat. A level-96 mage
  reported 247 against 240 from this, which is unexplained (the live server runs ahead of upstream).
- `consume_mp` takes `mp × (1 − mp_reduction/100)` for attacks and skills alike, or, at
  `restore_mp` attr0 % (×5 against a humanoid, skills only), refunds `2 × mp` instead.
  `castMpCost` models both; `mageMpReserve` scales the magiport + blink reserve by mp_reduction too.
- Self-energize is mp-neutral: the server moves mp from the mage to himself. Its `energized`
  +80 frequency for 0.8s per 4s cooldown is about +0.16 shots/s, and only counts when not mp-bound.
- `1hp` mobs take 1 per hit, 2 on a crit, and 1 per splash hit. `avoidance` is rolled by the main
  target and again by every splashed mob; a miss still costs mp. `reflection` bounces magical
  hits. `evasion` blocks physical hits only, so it doesn't touch the mage.
- Splash: `o_attack × damage_multiplier(splashed resistance) × blast/100`, where `o_attack` is the
  main hit after its own mitigation, crit and incdmgamp. Piercing raises splash only through the
  main hit.

Choices the model makes:

- The budget is potion income, plus spare mp above the reserve over 10s, plus manasteal, minus
  cburst (pull mode, 80 per 6.24s) and reflection (540 per 30s, while the party takes magical
  damage). Shots are `min(frequency, budget / cost per shot)`.
- Hits are capped at the mob's max hp, so overkill earns nothing. A burn counts only when a
  minimum roll leaves the mob alive: crabs were picking the firestaff on uncapped burn.
- A burn counts for what his procs actually add (`burnProcDps`, 2026-11-06), and the weapon with the
  higher hits-plus-burn total wins (user's rule). A mob has one shared burn: a proc makes it
  `max(old, old / 3 + hit)` and resets it to 5s. So over a bigger burn, one proc adds
  `((raised − old) × 5s + old × (5s − seconds left) × lapse chance) × 0.95`, averaged over crits. A burn
  above his cap still has value: a crit can raise it, and any proc refreshes it, worth more the bigger
  it is and the closer to running out (user's example: a 31k burn deals about 29.5k DPS, far above his
  hits, so keeping it up wins). The lapse chance is `exp(−seconds left / how often others refresh it)`,
  from `burnRivalRates`: if someone else would have refreshed it anyway, his refresh adds nothing. His
  own burn, told apart by the condition's `f`, scores as the steady burn his procs hold up while it is
  at that level or below, or each proc would talk him off the firestaff until it faded. Above it (a
  crit proc, or a stolen burn) it scores like any other big burn. The model takes the proc rate as even,
  so with a 2.3s frozen cycle it slightly overrates a burn about to end before his next shot.
- **Reflective shield on `multi_freeze` bosses** (`getFrostballReflector`, 2026-11-06). The goal is
  keeping the bigger damage dealer unfrozen (user's rule), so it goes to whichever of the mage and
  the rogue deals more. The icegolem's melee is physical, so `avgDmgTaken(player, "magical")` never
  picked a target and the shield went unused there. Its frostballs are magical, and a reflected one
  returns before the hit, so it doesn't freeze or hurt its target. Damage is measured, not modeled:
  `pdps` rising per second since first seen on this boss, which other clients can see, and which
  already holds the rogue's burn and stacking. Its `difficulty` multiplier is the same for both on
  one boss, and both are frozen alike while measured. No shield goes out until someone has 10s of
  data. The mage's own `pdps` gets a bump for shielding an ally (`add_pdps(player, target, 4000)`),
  about 15% on the icegolem, which leans the pick slightly toward him. It rarely thaws anyone: a
  freeze lasts 5s with a frostball every 2s, so 2 in a row must miss. With `fzresistance` resists
  counted, that's about 16% per shield for the mage (5% without it), about 6% for a rogue with no gear
  reflection and 5% resistance (0.25% without it). So a shield gains the mage about +11% and the rogue
  about +5.5%, and the rogue takes it only at `ROGUE_SHIELD_DAMAGE_RATIO` (2) times the mage's measured
  damage. The ratio is fixed on those gear assumptions, not read off the rogue's gear.
- **Timing on the boss's ability timer** (`isFrostballDue`, shield and stomp, 2026-11-06). A monster's
  ability cooldowns sit in its `s` with a live `ms` (`s.multi_freeze`, like the `multi_burn` read in
  `getImminentFireball`). An effect lasting `d` catches one extra frostball if it starts within
  `d % 2000` of the next: the 5s shield within 1000ms of a landing covers 3, the 3.2s stun within
  1200ms of a throw covers 2. The shield times the landing (throw plus flight at 420px/s), because
  `complete_attack` is where it reflects. The stun times the throw, because the server skips an ability
  whose timer ends on a disabled mob: `is_disabled(monster)` `continue`s after re-arming the cooldown.
  Two skipped throws leave a 6s gap against a 5s freeze, so the whole party thaws for about 1s. The
  icegolem's `phresistance` 40 is a 40% chance to resist the stun, with the 24s cooldown still spent.
  Near such a boss stomp fires only on this timing, not on the injured-party rule. Neither effect fires
  while a stun already covers the next throw. Only a boss with a `target` counts, since `multi_freeze`
  only throws at players who have points on it.
- **Stealing a burn earns its contribution** (2026-11-06). A proc sets the burn's `f` to the attacker
  even when the intensity stays, and each tick calls `add_coop_points(monster, burner, damage, ...)`
  for that owner, the same points a hit earns. So against an outsider's burn on a cooperative mob a
  proc is worth `raised × seconds held × 0.95`, not just what it adds to the boss. The score there
  stands for his contribution, not the boss's total damage. `burnRivalRates` estimates the hold from
  how often outsiders proc on this target (5s at most, and 5s until it has seen one). Burns owned by
  our own characters (`isOwnedCharacter`) keep the raise-and-refresh value: each of them rolls loot
  separately, so taking points from one to give the mage gains the account little and costs him hit
  damage. Non-cooperative mobs have no points (`add_coop_points` returns early) and keep it too.
  Frozen, stealing a 2.7k burn beats harbringer when he holds it for about 3s or longer.
- With avoidance the objective is landed hits per second, not damage; the user prefers pinkie
  there for the extra attempts. That and the overkill cap replace `MAGE_WEAK_MOB_TYPES` and
  `pinkieOneShots`.
- mummyhex's `hexed` (+20% damage taken, 5s, attr0 % per landed hit) adds
  `0.2 × uptime` unless the mob is already hexed or cursed.
- Luck/xp gear is laid over the damage pick, never stored in `lastMagePicks` and never an
  incumbent when worn. Otherwise the swap margin kept it on after the luck window: cloverstud and
  ecape (+1 luck) each trail the damage piece by under 3%, so they stuck through the next boss.
  Found 2026-10-28 on mrpumpkin, whose luck window is only its last 300k of 36M hp.
- Crypt: froststaff while the target isn't frozen; frozen and single-target, firestaff or
  froststaff only (user's call); a cluster gets the full scoring.
- The blaster stays behind `blasterAllowed` (pull mode, cluster ≥ 2, mp above the reserve). The
  cluster rule is safety: `numberOfMonsterAroundTarget` returns 0 when the splash would pull an
  idle mob. The mp floor is 4100 on a 7150 max-mp mage, so below 57% mp he has no blaster at all,
  which is most of "the blaster gets dropped".
- Results with level-96 gear at 250 mp/s (mpot1 only): one target, firestaff + wbook1 beats the
  blaster by about 18%, because the blaster affords 1.01 of its 1.33 shots/s. From 2 mobs the
  blaster wins. mpxbelt + mpxamulet would sustain it at 1.30/s.
- `item_info` copies the whole `G` entry, and a pick calls it thousands of times (~90ms).
  `withItemInfoMemo` shares one info per item object for the duration of one pick (~35ms). The memo
  is a `var` because `BLAST_RADIUS` calls `item_info` at load, before a `let` would be initialised.
  Nothing in a gear pick may mutate an info it gets back; the ranger spreads into new objects, so
  it would be safe to wrap too.
- Gear CPU, checked 2026-10-28 on a 2-core Oracle A1 VM (4 characters at 138% of 200% on average).
  The priest re-picked on every gear tick with no cache: 23ms healing and 45ms tanking per call on
  an i7-10750H. Now `getPriestGearPicks` reuses the tank, fireball, stat and heal picks for 500ms,
  keyed on the imminent fireball's id, tanking, luck and exp mode, so a fireball swaps
  immediately. A fresh pick costs 9ms healing and 19ms tanking; a reused one 0.04ms. The cheap
  time-based rules (heal grace window, ghost pinkie, sanguine re-equip) still run every tick. The
  rogue's 500ms cache now runs under the memo too. The warrior's gear is mostly hard-coded and cheap.

## Mitigation (`mitigation` / `healMitigation`)

Every defense calculation goes through these two (strategic_fn.11.js). Server, upstream `2148cf2`:

- Damage: `damage_multiplier(target[defense] - attacker[pierce] - info[pierce])`, and `info[pierce]`
  already had `attacker[pierce]` added, so piercing counts **twice for both damage types**. The old
  call sites doubled it only for physical. They also skipped a player attacker's piercing in
  `calculateDamage` (monsters only) and used the unclamped `dps_multiplier`.
- Heal: `damage_multiplier((target[defense] - attacker[pierce]) / 2)`, so the whole thing is halved
  and piercing counts once. The old `calculateHeal` did `defense - pierce/2`, and only for self
  (res 300: 0.71 instead of 0.86).
- Monster piercing comes from `G.monsters`, since the client entity doesn't carry it.
- `ignoreHardshell` and `defenseRate` are our padding, not server behaviour.

## Burn on the server (`burnIntensityCap`)

From `add_condition(target, "burned")` (server_functions.js) and the condition tick (server.js), upstream
`2148cf2`:

- Proc chance is `attr0 * G.maps[map].burn_multiplier / 100` (winterland 0.6, desertland 1.6), only on a
  hit that doesn't kill. The target's `firesistance` is then a straight % chance to resist the proc.
- `intensity = max(old, scale * old / divider + hit)`: `hit` is the final mitigated damage (crit and
  rogue `stack` included), `scale = 1 - firesistance/100`, `divider` 3, or 1.5 for `unlimited` burns.
  Repeated procs converge on `hit / (1 - scale/divider)`: 1.5x / 3x at 0 fire resistance, but
  `(1 - fr) * 1.5` is wrong once the burned side has fire resistance (15 fr: 1.40x, not 1.28x).
- Duration is refreshed to 5s, never extended (the extension branch needs `divider == 3`, which
  normal burns never pass). Ticks are `ceil(intensity / 5)` every 210ms, ~0.95x intensity per second.
- No mob has `firesistance` in `G`, so the cap only differs from 1.5x when a mob burns a player.
  The 0.9 in the padding is the low end of the 0.9–1.1 damage roll, kept on purpose.

## Frozen/poisoned and player attack speed

Upstream fixed `attack_ms` to follow `calculate_common_stats` (2026-10-19, `cd86f47`), so a frozen player really attacks at 0.3x. The `attackFrequency` wrapper is gone; every read uses `frequency` as reported. `rankMageWeapons` scales a weapon's frequency delta by `conditionFrequencyScale(character)`, since the condition multiplies the whole frequency.

## `getLoopInterval` under 250ms cycles (2026-10-11)

The 250 in `getLoopInterval` is the polling step while the attack is far off. The loop sleeps
`cycle / n` for the smallest `n` that keeps it above 250ms, then exactly `ms_to_next_skill("attack")`
once the shot is that close. Below a 250ms cycle (sugarrush puts the rogue at 4.04/s) no `n` qualifies
and `dynamicInterval` is `undefined`. The old `ms <= undefined` was always false, so every shot
slept a full cycle on top of the reply wait: ping + 248ms, about 2.8/s at 100ms ping. Now it falls
through to the exact wait. One limit is left: `fight()` awaits the attack reply, so a ping above the
cycle caps the rate at `1 / ping`.

## Splitting a class into attack loop + per-skill loops (`runLoop`)

**The problem.** The original per-class `fight()` bundled the attack *and* every skill into one
`promisesToAwait` array and did `await Promise.allSettled(promisesToAwait)`. The main loop's
`setTimeout(mainLoop, getLoopInterval())` sits in a `finally`, so it can't reschedule until that
`await` resolves — i.e. until the **slowest** promise settles. `getLoopInterval()` *wants* to
re-fire the attack the instant `ms_to_next_skill("attack")` elapses, but a single skill whose
server round-trip exceeds the attack cooldown holds the whole loop and the attack lands late. Done
per class (mage, priest, warrior so far; archer/ranger/rogue still to do).

**The fix — one loop per skill, keyed on that skill's own cooldown.** `runLoop({ skill,
canUse, cast, floorMs, timeoutMs })` (basic_function_loop.45.js) drives a single skill, independent of
the attack loop and of every other skill:
- Reschedules on `Math.max(ms_to_next_skill(skill), floorMs)` — wakes exactly when the skill is
  ready again. `floorMs` guards two cases: (a) the skill is off-cooldown but `canUse` is false
  (no valid target) → `ms_to_next_skill` returns 0 → without a floor it busy-loops at 0 ms;
  (b) a **non-cooldown** action like gear — pass a made-up `skill` name (`"gear"`), for which
  `ms_to_next_skill` returns 0, so `floorMs` alone sets the cadence.
- `cast()` is **awaited** before rescheduling. This is load-bearing: `use_skill`/`attack`/
  `equipBatch` only set `next_skill`/cooldown once they resolve, so awaiting is what makes the
  `finally` read a real `> 0` cooldown. Skip the await and it re-fires the skill while the first
  cast is still in flight = double-cast. `cast` must **return a Promise** (implicit-return arrow
  forwarding `use_skill(...).then().catch()`); the arrow itself need not be `async`.

**What stays in `fight()` vs. moves to its own loop:**
- Stays: the `attack()` itself, plus anything that must be *timed with the shot* or *shares the
  attack cooldown*. E.g. mage self-energize (feeds the next shot) is pushed onto the attack's
  `promisesToAwait` and awaited together — safe because it's one same-ping cast, so it resolves
  ~when the attack does and barely moves the reschedule.
- Moves out: every skill with an **independent** cooldown (mage energize-ally/reflection; priest
  curse/darkblessing/partyheal/absorb/zapperzap), and **gear** (fixed-interval `"gear"` loop).

**`currentStrategy` extraction — skills yes, gear no (revised).** The first pass moved the whole
`case "<ctype>":` branch (gear *and* skills) out of `pull_strategy.13.js` /
`normal_strategy.12.js` into the class's own loops. That was wrong for **gear**: which gear you
wear is farming *policy*, and policy belongs with the strategy that selects it, so a pull strategy
and a normal strategy can dress the same class differently. Gear was moved back for every class;
what leaves the strategy files is only the **skills**. Every class now runs the warrior's shape:

```js
runLoop({ skill: "strategy", floorMs: 100, canUse: () => true,
               cast: () => currentStrategy(get_target()) });
```

Leave a NOTE breadcrumb in both strategy files listing which skills left, so the `case` reads as
deliberate rather than half-migrated.

This works because `calculateMageItems` / `calculatePriestItems` **ignore their `target` argument**
and re-derive from `get_target()` internally — so a fixed-cadence loop passing a single target
loses nothing. `calculateRangerItems` does *not*: it reads the whole shot list (`cluster_count`,
`cooperative`) to choose poucher vs. firebow, which is why the ranger needed the plan object below
rather than a bare `get_target()`.

**Wiring.** Define `startSkillLoops()` (kicks off one `runLoop` per skill) and call it
alongside `mainLoop()` in *both* the `parent.caracAL` `.then()` and the native
`if (!parent.caracAL)` branch. Extracted `canUse`/`cast` conditions must be verbatim copies of the
old inline guards — the reschedule keying replaces the old `is_on_cooldown`/`ms_to_next_skill===0`
checks, so those can drop, but nothing else should change.

### Healing classes (priest): heal *shares* the attack cooldown

`use_skill("heal")` consumes the same cooldown as `attack()`, so heal and attack are mutually
exclusive — one or the other per tick — and **heal cannot go on its own `runLoop`** (two
loops keyed on the same cooldown would steal it from each other). Heal stays in `fight()`, which
becomes an explicit *decide-then-act*:

1. Pick the mob attack target (taunt/poison) as before.
2. `healee` = first buffee within heal range; `actionTarget = healee ?? mobTarget`.
3. `change_target(actionTarget)` **unconditionally** (even on cooldown) — this is the signal the
   gear loop reads.
4. When `isAttackReady`: `healee ? heal(healee) : attack(mobTarget)`.
5. If no in-range healee, move toward the nearest prioritized buffee (movement doesn't spend the
   cooldown, so an in-range mob still gets attacked in step 4).

**Gear follows `get_target()`, not a parallel healee computation.** Because `fight()` points the
target at the healee (a *player*) when healing, the gear loop just does
`calculatePriestItems(get_target())`; `isPriestInHealGraceWindow` sees a non-monster and swaps to
healing gear (`lmace`/`jacko`), else attack gear. This keeps "who I heal" and "what gear I wear"
from ever disagreeing. Consequence: gear now tracks *in-range* heal intent, not "any wounded ally"
— approaching an out-of-range buffee shows mob gear until you're actually in heal range (the
heal-grace window smooths the ~one-tick swap lag).

`fight()` must also run **every** main-loop tick (not only when a mob target exists) and **before**
the smart-move guard, so the priest keeps healing with no mob in reach and while smart-moving to
the farm spot — target selection, attack, and farm-movement stay gated on `!isMovingControlled`,
but heal does not.

**Superseded (2026-10-17): gear now follows `getHealee() ?? get_target()`.** With `fight()` gone,
heals come from `runActionLoop` (trips included) and only `tendParty` retargets to the healee, off
trips only. The heal never retargets (`castOnAttackCooldown` only `change_target`s an attack). So
the gear loop raced the heal off a trip and never saw the healee on one, and pinkie never came out
for a ghost: the first heal of any weapon sets `s.healed` for 960 hours (`server.js`), so
`isUnhealedGhost` never holds again. Before `24d0104` the heal pre-equipped for the buffee
(`currentStrategy(buffee)`) during the cooldown; the gear loop now takes the same `getHealee()` the
action loop heals. `getNextAction` also holds a ghost heal while a pinkie we own is not yet in hand
(`isAwaitingPinkie`), since the heal is often off cooldown before the swap lands. The server drops
`essenceoflife` on that first heal whatever the weapon.

Pinkie is a priest two-hander, and the server refuses one while an offhand is on, and refuses the
offhand's unequip with `no_space` on a full inventory. `canWieldTwoHanded` (a server-view free slot,
as `sendUnequip` picks) gates both: `buildEquipPromises` drops a two-handed mainhand it cannot put on
instead of sending the doomed unequip and equip every gear tick, and `isAwaitingPinkie` stops
waiting, so the ghost is healed with what is in hand rather than the action loop idling.

### Warrior: reactive skills as loops, strategic skills stay in `currentStrategy`

The split is deliberately *by intent*, not by "is it a cooldown skill":

- **Reactive skills → their own `runLoop`** in `startSkillLoops`: `warcry`, `hardshell`,
  `stomp`, `scare`, and a **defensive-only** `taunt`. `getTauntTarget()` returns *only* the
  ally-rescue target (peel a mob off a party member, or grab a weak current target attacking one) —
  it does **not** do the strategic pull-taunt.
- **Strategic/proactive skills stay in `pull_strategy.13.js` / `normal_strategy.12.js`**: gear plus
  the pull-only `agitate` and pull-`taunt`. They're driven on a fixed ~100ms cadence by a
  `runLoop({ skill: "strategy", floorMs: 100, canUse: () => true, cast: () =>
  currentStrategy(get_target()) })` — i.e. the "gear loop" was generalised to just call
  `currentStrategy`, so all strategy-owned skills tick together off the attack loop. This keeps the
  farming/pulling policy in one place (the strategy files) instead of scattering it into the class
  file.

Consequence worth knowing: the defensive-taunt loop (keyed on `"taunt"`) and the strategy loop's
pull-taunt **share the `taunt` cooldown**. That's intentional — ally-rescue is meant to win when
both want to fire, and it usually does because it runs on the taunt-cooldown cadence while the pull
side re-checks `!is_on_cooldown("taunt")` before firing. They can still race on a given tick; if
that ever matters, the pull path is the one to gate harder. `warcry` is gated on a live
`get_targeted_monster()` so it doesn't drain mp buffing while travelling. `cleave` was already its
own `cleaveLoop`, untouched.

### Ranger: one plan drives both the gear and the shot

The ranger has two mutually exclusive modes — heal allies with `cupid`, or shoot mobs with a bow —
and *both* need the same information, so a single decide step produces it once:

`getPotentialTargets()` (annotated candidate mobs) → `getShotPlan()` / `getCupidPlan()` →
`getActionPlan()`, returning `{ mode, skill, target, gearTargets, shotTargets }`. `fight()` is then
only `change_target` + `firePlan()`, and the strategy loop equips `plan.gearTargets`. Gear and shot
can never disagree because they read one object.

- **`gearTargets` ≠ `shotTargets`.** On 5shot the gear decision reads the *weak* mobs while cupid
  shoots the wider `potentialTargets.slice(0, 5)`. Preserved from the pre-split code.
- **Mode is decided by what is *equipped*, not by who needs healing:** `getActionPlan` only returns
  a cupid plan once `isCupidEquipped()`. Healees pending + bow in hand ⇒ keep shooting mobs. The
  swap itself is `currentStrategy`'s job (`calculateRangerItems` returns `cupid` as mainhand
  whenever `getCupidHealees()` is non-empty). Without this the ranger stalls: it would refuse to
  shoot because it "should be healing", while nothing ever put the cupid in its hand.
- **Cupid heals whatever it hits**, so a bow-mode shot fired while cupid is still equipped *feeds
  the mob*. `firePlan` pushes `currentStrategy(plan.gearTargets)` alongside the shot in that state,
  so the swap-back is in flight with the shot — the same trick the pre-split `isCupid` branches used.
  **That swap is a no-op while healees exist**, because `calculateRangerItems` returns `cupid` as
  mainhand in exactly that case — so the shot lands as a heal on the mob. `fight()` must therefore
  go through `getActionPlan`, not `getShotPlan` directly: with cupid in hand and healees pending it
  yields a *cupid* plan (heal the allies) instead of a bow-mode shot whose swap can never fire.
- **Cupid-ness is decided when the attack *reaches* the server**, from whatever mainhand it holds
  then (`commence_attack`, server.js ~L3272: `slots.mainhand.name == "cupid"` ⇒ `info.heal`). Gear
  at projectile landing doesn't matter, and equips/attacks on one socket apply in send order. So the
  danger is the ~1 ping after `equip(cupid)` is *sent*: `character.slots` still shows the bow, the
  plan is a bow-mode shot, and the server heals the mob. The equip budget doesn't prevent it — it
  only spares the next shot from `penalty_cd`, and the starvation release and supershot ignore it
  entirely. Fix: `isCupidOnServer()` reads the server view (see "The server view of gear"). A mob
  shot with cupid in flight force-equips `inFlightSlots.mainhand.previous` (`restoreAttackingBow`)
  in the same tick, so it arrives first; `findMaxLevelItem` finds that bow where cupid left. The
  forced restore was preferred over rerouting the tick into a cupid heal.
- **The pull strategy forces the cupid swap too.** It used to call `equipBatch` with defaults, so
  the swap-out in `firePlan` was silently dropped (attack ready + target in range ⇒ budget 0, or
  `penalty_cd` from swapping cupid in) and the shot healed the mob. Both strategies now share
  `equipRangerItems`, which forces the swap only once `character.slots` shows cupid: while cupid
  is still in flight, the unforced call keeps respecting the latch that in-flight swap holds.
- **Supershot doubles as an emergency heal** — it inherits cupid's heal-on-hit and outranges it, so
  with cupid equipped it targets the lowest-hp ally in *supershot* range (`getEmergencyHealee`).
  With a bow it targets mobs, and only ones **out of bow range** — anything closer is already being
  shot by the normal attack, so spending a long cooldown on it is waste.
- **`cast` re-checks `isCupidOnServer()`** before firing supershot: the gear loop can flip the
  mainhand between `canUse` and `cast` (or have it in flight), and a stale plan would heal a mob or
  shoot an ally. A skipped supershot stays off cooldown and retries on the next 100ms tick.
- **An empty mainhand is self-locking.** No weapon → no `character.range` → nothing passes
  `inRange` → no plan → the gear loop's `if (!pendingPlan) return false` → never equips. Two
  guards: `calculateRangerItems` falls back to `fireBow` when `character.slots.mainhand?.name` is
  `undefined` (an empty slot has no current name to "keep"), and the strategy loop treats *no plan*
  as permission to equip.

### Rogue: gear only in the cooldown gap

`currentStrategy` is gated on `!isAttackReady()`, not the usual `canUse: () => true`. The rogue's
dagger cycle is short and every `equipBatch` re-bases `next_skill.attack`, so a fixed-cadence swap
lands mid-window and eats shots. This is the pre-split behaviour restored (`if (!isAttackReady)
promisesToAwait.push(currentStrategy(target))`).

`fuaLoop` split into an `rspeed` loop and a follow-up-attack loop **keyed on `"quickstab"`** —
quickstab and quickpunch share that cooldown, so one key paces either weapon
(`getFollowUpAttackSkill()` picks by `wtype`).

### Merchant: `mluck` and `drop_egg` (2026-09-08)

The merchant gets the same `startSkillLoops()` treatment as the fighters, replacing a bare
5-minute `setInterval(() => use_skill("mluck", character))`. Self is just `candidates[0]` in the
same scan now, so the merchant tops itself up on the same rule as everyone else.

**Two different questions, one loop.** `getMluckTarget()` scans `parent.entities` for characters
in range (`is_in_range(entity, "mluck")`, a flat 320 from `G.skills`, and it also covers
`visible`) and splits on `isOwnedCharacter`:

- **Ours** — refresh at `ms < MLUCK_REFRESH_MS` (30 min of the buff's 3600000 duration). Deliberately
  *not* `buff.f !== character.name`: another merchant's luck is the same +12, so a bot lucked by a
  passer-by is left alone until it decays. Worth revisiting if the caster's 2% duplicate-loot roll
  turns out to matter more than the wasted casts.
- **Strangers** — cast unless `buff.strong`, which cannot be overwritten, so an attempt is pure
  waste. `mluckAimedAt` throttles the rest to one attempt per 15s **per aim, not per success**:
  the timestamp is written in `cast` before `use_skill`, so a rejected cast still counts. Without
  that the loop would re-pick the same unlucky stranger every 250ms.

Ours sort ahead of strangers, then by lowest remaining `ms`.

**Emotes are real skills.** `drop_egg` is a `G.skills` entry (`type: "skill"`, `emote: "drop_egg"`,
`cooldown: 2000`) — one of 16 — with no class, level, or mp gate. So it goes through
`use_skill("drop_egg")` and `is_on_cooldown`/`ms_to_next_skill` pace it like any other loop; the old
`parent.socket.emit("emotion", {name})` is not needed. It keeps the `character.moving` gate from the
commented-out interval it replaced, which is what leaves an egg trail rather than a pile.

## Skill loops must opt in to running while smart-moving (`whileMoving`)

**The regression.** Skills used to live inside `fight()`, which `mainLoop` skipped by throwing
`{ cause: "smart_move" }` before target selection. Moving them to `runLoop` silently removed
that guard — every detached skill started firing mid-path (scares, taunts, curses, gear swaps
during a `smart_move`).

The guard belongs in `runLoop` itself, defaulting to **blocked**, with an opt-in:

```js
const isMovingControlled = (smart.moving || isAdvanceSmartMoving) && !smartmoveDebug;
if (!character.rip && (whileMoving || !isMovingControlled) && canUse()) ...
```

Which skills opt in is decided by **where the code used to live**, not by taste:
- ran from their own loop, or from `priestBuff()` *before* `mainLoop`'s smart-move throw →
  `whileMoving: true` (priest `partyheal`/`absorb`/`zapperzap`, rogue `rspeed`)
- lived inside `fight()` / `currentStrategy` → default (blocked)

Deliberate divergence: rogue `quickstab` used to run while moving (it was in `fuaLoop`) and is now
blocked anyway.

**A side door: the cleave/stomp gear restore (2026-10-08).** `warriorCleave` and `warriorStomp`
handed the gear restore to `setTimeout(() => currentStrategy(...))`, which no loop gates, and
`cleaveLoop` runs mid-trip on purpose. Under `usePullStrategies` that call also fired agitate and
pull-taunt, so the warrior pulled the path's mobs along while smart-moving. The restore now calls
`equipBatch(calculateWarriorItems())`, the gear half of both strategies, and nothing else — keep it
that way: a restore that runs the whole strategy runs its skills too.

The strategies call `equipBatch` unconditionally, no "is any slot off" pre-check: `buildEquipPromises`
already drops slots that match, and returns synchronously when nothing is left. The pre-check also
kept `equipBatch` from shifting boosters or upgrading to a higher-level copy unless some *other*
slot happened to differ.

## `smartmoveDebug` must be passed as an option, not just set (debugged 2026-08-25)

`smartmoveDebug` is the exemption from that `isMovingControlled` gate: the three kite-internal
smart moves in basic_function_kiting.47.js (the franky/nerfedmummy corner anchor in `resolveKiteTarget`,
the tanker's path-around-an-obstacle in `resolveDestination`, the stuck-while-kiting nudge) are
*repositioning inside a fight*, not travel, so the main loop and the skill loops must keep running
through them.

Setting the global before the call only works on the native path. `StrategicSmartMove.smartMove`
(the `parent.caracAL` path) assigns `smartmoveDebug = options.smartmoveDebug` — default `false` —
right before it starts walking, so a caller that set the global by hand had it clobbered one line
later. Symptom: the priest tanking franky walked it to the corner with target selection skipped
for the whole trip, so `useEventStrategy`'s per-tick `scareAwayMobs()` never ran, and the
trip's own `useScare: false` meant nothing scared either — the tank ate the entire lure. Callers
now pass `smartmoveDebug: true` in the options *and* set the global (the native
`oldAdvanceSmartMove` ignores the option), and reset it in a `finally`: `smartMove` throws on an
unfindable path, which used to skip the reset and leave every later travel move un-gated.

## `canUse` stashes what `cast` uses

`runLoop` calls `canUse()` immediately before `cast()`, so `cast` must **never** recompute the
target — that re-runs the whole scan a second time every tick. Compute once in `canUse`, stash in a
closure `let pending*` declared at the top of `startSkillLoops`, read it in `cast`:

```js
canUse: () => { pendingCurseTarget = getCurseTarget(); return pendingCurseTarget != null; },
cast: () => use_skill("curse", pendingCurseTarget).then(() => reduceCd("curse")),
```

Closure-scoped, not module-scoped — every file lands in the same global scope via `load_code`.
Worst offender was priest `zapperzap` (`floorMs: 50`, multi-pass scan + sort = ~40 redundant
scans/second). Order cheap guards (`mp`, `is_on_cooldown`, `isCupidEquipped`) *before* the scan so
it is often skipped entirely rather than merely computed once.

## Candy-cane swap timing (`maybeCandySwap`, strategic_fn.11.js)

Classes call `maybeImpactSwap(target, { candy, paleclaw })`, which runs at most one swap per
shot: the canes when they apply, else the paleclaw (see "Paleclaw" further down). Both swaps are
class-agnostic, and each takes an optional `restore`. Their timing lives in `swapUntilImpact`.
The rogue passes only `candy` for now. Giving him the paleclaw means adding a `paleclaw` entry
with his own `swapFrom`, plus a restore, since his strategy loop can leave the
swapped item on after a kill. Swap to candy canes so they are equipped when the projectile *lands*, then swap back. It works
because the server reads `attacker.a.sugarrush` in `complete_attack`, at impact, from whatever is
equipped then. Of the procs, only `sugarrush` and `frenzy` are read there. crit, critdamage,
explosion, blast, lifesteal, manasteal and the freeze/poison/burn/weave/petrify/hex/shatter/sunder
abilities are copied onto the projectile in `commence_attack` when it is fired, so swapping them in
mid-flight does nothing. The piercings are read at both ends (see "Most piercing weapon until impact"). `attr0` sums across equipped canes and does not grow with level: 0.25% per
cane per proc-capable hit.

Three timing facts, each of which broke it once:

1. **The projectile does not spawn when `attack()` is called** — it spawns when the attack reaches
   the server, one one-way trip later. The hit is at `ping/2 + eta`; sending the swap-back at `eta`
   had it arriving at `eta + ping/2`, i.e. *level with the hit*. Hence
   `swapBackAt = now + etaMs + equipLatencyMs`.
2. **The hold must be anchored to when the canes land, not when the equip is sent.** Scheduling the
   timer next to `equip_batch(...)` spends a ping-sized chunk of the ETA before the canes are in
   hand; chain it off the equip promise (`candyEquip.then(swapBackAfterHit)`).
3. **Both ends need bounding.** Skip entirely when `etaMs <= equipLatencyMs` (the canes cannot land
   before the hit — pure loss: two equips plus a cooldown re-base). And clamp the hold with
   `swapBackDeadline = now + characterAtkCycleMs - ping - restorePenaltyMs`, or the
   minimum-dwell floor can push the restore past the next attack and fire it holding candy canes.

**The restore's `penalty_cd` must clear before the next shot (2026-10-11).** `isAttackReady` waits on
the client's `character.s.penalty_cd`, which the client only learns from the echo, a full ping after
the restore is sent. The restore itself can't go out before the cane equip's reply, a ping after
the swap. So the client clears at `max(canePenalty, ping + IMPACT_SWAP_MIN_HOLD_MS) + ping +
restorePenalty` after the shot, and the swap is skipped when that is longer than the attack cycle.
The old gate (`cycle > 250 + ping`) and a deadline that only subtracted `ping / 2` let a 1.74/s
rogue swap up to ~325ms ping. Above ~150ms, every shot was then held back by about
`2 * ping - 335` ms. Under the new gate he swaps only up to ~147ms ping.

Do **not** wait for the server's `"hit"` event instead: it costs ping/2 inbound plus ping/2 for the
swap command, leaving the canes on ~1 ping past the landing.

Contention note: `maybeCandySwap` requires `!isEquipingItems` and takes the lock before equipping,
so a free-running `strategy` loop mid-`equipBatch` silently *cancels* the swap for that shot — and
`equipBatch`'s penalty budget is widest right after a shot, exactly the candy window. The warrior
and the rogue both run their gear loop with `canUse: () => true` at 50ms (rogue since
2026-11-03). His old gate (`!isAttackReady()` plus a live in-range target) gave no protection in
that window. It also stopped the loop when the cane hit was the kill, so nothing re-geared him
until a new target was in reach. While the attack is ready and a shot is pending (`isShotPending`),
`equipBatch` budgets 0 and sends nothing, and it holds no lock when it sends nothing. With no
target, `calculateRogueItems` falls back to `lastRoguePicks.damage`, so he still re-equips his
daggers.

### Rogue: one two-handed cane, and his own restore

`candycanesword` is `short_sword`, a `doublehand` type for the rogue (a `mainhand` type for the
warrior). The server answers `cant_equip` to a doublehand over a held offhand, and to an offhand
under a doublehand. So the rogue's swap is `sendUnequip("offhand")` then one cane, sent in that
order, and it needs a free bag slot. Only one cane fits, so the proc chance is half the warrior's.

- **The restore is explicit (`restoreRogueWeapons`), not left to `currentStrategy`.** The rogue's
  strategy loop needs a live in-range target, and the swapped hit is often the kill. With no
  restore he would keep the cane and no offhand, and `fight()` would fire the next attack with
  them. The restore runs inside the swap's latch, with the penalty bail off, mainhand before
  offhand (the order the server needs).
- **The follow-up attack loop reads `getServerSlot("mainhand")`.** Quickstab needs a dagger
  (`skill_cant_wtype` otherwise). The client's `character.slots` still shows the dagger while the
  cane equip is in flight, so quickstab would be sent into a mainhand the server has already
  swapped.
- **The cost.** The rogue swap spends about 360ms of `penalty_cd` per shot (cane on, then two
  daggers back), and no quickstab can go out while the cane is held. `penalty_cd` does not refuse
  casts: `consume_skill` adds what is left of it to the next cooldown. So the quickstab loop waits
  out `character.s.penalty_cd` and `unansweredPenaltyMs` instead of paying it. Quickstab is
  mp-bound (320 mp per cast, every 250ms), so waiting loses nothing.

**Quickstab rides the swap (2026-10-17).** `G.skills.quickstab.procs` is true, so its hit rolls
sugarrush in `complete_attack` like the attack's (quickpunch has no `procs`). The dagger check is at
cast, the roll at impact. So `getRogueCast` sends `invis → attack → quickstab → cane`. Both go out
on the dagger and both land under the cane: two rolls for one swap's penalty. A second swap per stab
was ruled out because the attack's swap already uses most of the cycle's penalty budget.

- **Attack before stab.** `commence_attack` reads `attacker.attack`, which includes invis's 1.25×,
  before `step_out_of_invis`. Whichever is sent first gets the sneak bonus, so the 0.36× stab goes second.
- **No hold change.** The quickstab projectile (speed 420) is faster than the rogue's `momentum`
  (320). Sent after the attack, it lands first, inside the hold already sized to the attack.
- **The stab loop saves the stab.** When the stab can ride a swap (`ridesCandySwap`: procs, canes in
  the bag, no sugarrush yet), the loop holds it while the attack is within one quickstab cooldown of
  ready, on either side (`isAttackNear`, signed off `next_skill.attack`). That way it is off cooldown
  when the attack fires. The "recently ready" side stops a stalled action loop from holding it forever.
  The bundled stab goes out whether or not `maybeCandySwap` then swaps, so it is aligned, never lost.
- `isFollowUpInFlight` stops the two loops from double-sending while the first stab's cooldown is
  still unanswered.

### Warrior: paleclaw on the amulet slot (2026-11-01)

The Paleclaw Totem's `frenzy` ability is rolled right after sugarrush in `complete_attack`, with
the same gates (server.js, kaansoral/adventureland_mongodb @ `93bb1c7`). Each landed hit of a
`procs` skill rolls `attr0`% once, which is 1.75% at +0 and grows +0.3 per compound level. For the
warrior those skills are only `attack` and `cleave`. The roll gives `frenzied`: +40 attack speed
for 6 seconds, and a new proc resets the timer instead of stacking. Splash targets never roll
because the block sits inside `if (first)`, and evaded, missed or avoided hits return before it.
It shows up as `character.s.frenzied`.

The warrior's weapons decide which swap runs. Canes ride `fireblade` / `rapier`. The paleclaw
rides the pull set (`vhammer` / `ololipop`), only in pull strategy (the gate is at its
`maybeImpactSwap` call).

**Every held weapon must be on the list (`isHoldingOnly`, 2026-11-01).** The check used to pass
when either hand matched. `equipBatch` sends the mainhand first and leaves out slots the penalty
budget can't cover, so a set change often leaves a mixed pair for a cycle or more: vhammer plus a
leftover fireblade. That fireblade let the canes swap in over the vhammer. On a fast cycle
(under 600ms, so only the mainhand swaps) it repeated every shot: each restore spent the budget on
the vhammer again, so the fireblade stayed. An empty hand is ignored, so rapier with no offhand
still swaps. With no `swapFrom` at all (the rogue), the swap rides any weapon.

**No swap takes off a luck item.** `swapUntilImpact` refuses when any slot it would change holds
an item with luck (`hasLuck`, from `item_info`), because loot luck is rolled at the kill, which is
the impact. That covers the canes and the paleclaw alike. It replaces the candy swap's hard-coded
`mshield` name, which has luck 8 and was the only luck offhand. Today only `spookyamulet` blocks
the paleclaw. The cleave tail checks the amulet it restores. The paleclaw used to swap off
`stramulet` only, and it hardly ever ran: pull with vhammer is when the warrior tanks, and a
targeted tank wears `snring`.

**Cleave tail.** Cleave is not instant. Each mob gets its own `momentum` projectile (320 px/s, or
the cleave weapon's own projectile), so over the 160 range the hits land up to ~500ms after the
cast. Mana is spent at the cast, so `mpxamulet` goes on before `use_skill("cleave")`. The paleclaw
is sent right after it, which the server handles straight after cleave, ahead of every hit still
in flight. Only the amulet is held: `getPaleclawTailMs` gives the farthest hit's flight time, and
until `paleclawHoldUntil` `getWarriorAmulet` returns `"paleclaw"`. The gear loop leaves that slot
alone and restores everything else as usual. Luck gear still wins. Usually the post-cleave
`penalty_cd` (480–600ms, which `equipBatch` waits out) outlasts the hits anyway, and a
simulation at 75–85ms ping (2026-11-01) found no difference in catch rate (100% of cleave
hits), cleaves or attack delay. The hold covers the case where the penalty clears early. An
earlier version held the whole equip lock with a `sleep`, which also held back the weapons.

**The paleclaw rides the restore batch, weapons first.** `warriorCleave` puts `amulet: "paleclaw"`
in the restore it hands `equipBatch`. The budget sends mainhand first and slices the amulet off
first, so the paleclaw goes on only when the penalty budget after the weapons still covers it.
`paleclawHoldUntil` is set only if the batch really sent it: `getServerSlot("amulet")` sees the
in-flight equip right after the call, because `equipBatch` sends synchronously before its first
`await`. In the simulation this matched a separate budget-gated send exactly. The three orders
tried, at 1.33 attacks/s:

| Order | Cleave hits caught | Axe attacks /20s | Avg attack delay |
|---|---|---|---|
| paleclaw first | 100% | 10.3 (vs 1.7 with no paleclaw) | 11ms |
| weapons first, always | 100% | 0.4 | 13ms |
| weapons first, paleclaw if it fits | ~20% | 1.4 | 11ms |

Numbers from the corrected model. A first version let cleave and `equipBatch` see unlimited
budget between sending an attack and its reply. The real client still reads the attack as ready
then (`ms_to_next_skill` = 0), so `canAffordSwap(2)` refuses cleave and the budget is 0. That
version overstated the gated tail at 72%. The "weapons first, always" row is from the first model.

Paleclaw first eats the weapons' budget, so the restore is sliced and the axe waits ~500ms for the
retry. Weapons first, always, collapses at 1.6 attacks/s: attacks drop from 32 to 29 and the
average delay reaches 69ms, because the unbudgeted paleclaw lands on the next attack. Gated on
budget, it matches no-paleclaw on delay and axe attacks at every speed tried. It catches ~20% of
cleave hits at 1.33 and none at 1.6. On fireblade at 1.44 it never fits: cleave fires late in the
cycle (median 376ms before the next attack), and after the axe swap the budget covers only the
mainhand restore.

**Cleave goes first (`isCleaveDue`).** A 20s simulation of a pull fight with both running (attacks,
cleaves and the gear loop) showed the attack swap starving cleave. Its restore leaves the client
seeing `penalty_cd` until ~410ms after each shot. `planCleave` needs no visible penalty and more
than 240 + ping/2 ms before the next attack, which left about a 60ms window per cycle. Cleaves fell
from 13.3 to 9.1 per 20s at 1.33 attacks/s, and to almost none at 2.0. The few cleaves that did
land came late in the cycle with no budget to restore the weapons, so the next attack went out
with the axe and no ololipop (1.5 → 9.1 per 20s). Skipping the paleclaw attack swap when cleave
comes off cooldown before the next attack brings cleaves back to 13.3, with wrong-weapon attacks at
3.9 per 20s. It also gives more frenzy rolls overall (~73 cleave hits plus ~9 attack hits, versus
~50 + ~21), because a cleave hits several mobs. `isCleaveDue` only gives way to a cleave that will
swing. It asks `getSafeCleaveWeapon`, which is `planCleave` without its timing checks
(`canAffordSwap(2)`, visible `penalty_cd`, `cc ≥ 100`). Those three are the ones the swap itself
disturbs. A cleave that is ready but refused for safety, mp or mobs no longer keeps the paleclaw
swap off.

The give-up clock ("held a cycle without swinging") starts when cleave is both off cooldown and
safe (`cleaveSafeSince`), and allows a cycle plus one impact swap's tail (projectile ETA + ping + 2
equips). It used to start at the cooldown alone (2026-12-17): after mp refilled past the floor the
cooldown was long over, so the swap ran on every attack and its `penalty_cd` kept cleave out at
full mp.

**Cleave rides the attack (`castBoundCleave`, 2026-12-17, untested in-game).** Replaces
`hasCleaveRoom` below. With a shot pending off a trip (`isCleaveBound`), `getWarriorCast` sends the
attack, then the cleave weapon swap, `cleave`, and an impact swap, all in that order. The server
fixes damage and on-hit conditions when a shot fires but rolls sugarrush and frenzy when it lands
(`server.js` ~4253), so a candycane or paleclaw put on after the cast rolls on the attack's hit and
on every cleave hit still in flight. All cleave weapons fly at 320, so a 160px hit lands ~500ms
after the cast. The hold only waits for hits that land before the restore must go out, and `rolls`
counts only those. Cleave only swings when the weapon swap and the full restore (mainhand,
offhand) clear before the next attack, alone or bound: no budget, no cleave, so the offhand is
never left off. `cleaveLoop` stands aside while a cleave is bound, like the rogue's `quickstab`
loop. `maybeImpactSwap` takes `ownedSlots` (the cleave's own in-flight slots, not busy to it),
`penaltySentMs` (the axe equip), `restoreSlots` (restored either way, counted once, not as
waiting gear) and `etaOf` (the axe's projectile for cleave hits). The bound path skips
`mpxamulet`.

**Room in the cycle decides both (`hasCleaveRoom`, 2026-11-01, replaced above).** Rule: `cycle − 1.5 × ping −
360 ≥ 240`. The client learns its next attack time a ping after it attacks, so the most free time
cleave can see is `cycle − ping`. The 3-equip bar needs `360 + ping/2` of it, and what's left over
is the room. With room, a pull cleave waits for the 3-equip bar (`planCleave`), so the weapons
come back before the next attack, and the paleclaw attack swap stays off. Without room, cleave
keeps the 2-equip bar and the attack swap runs. `character.frequency` is live, so frenzy and warcry
(shorter cycles) turn the room off by themselves. Fireblade (normal strategy) keeps 240, because
the candy swap already squeezes cleave there and 360 left it at 0 cleaves.

**Below the cleave mp floor the attack swap runs anyway (2026-11-01).** Room only matters to a
cleave that can swing. Under `warriorAoeMpFloor()`, `getSafeCleaveWeapon` refuses it, so the swap
has no cleave to delay. Its own penalty is still checked against the attack cycle by
`swapUntilImpact`. The worst case is mp crossing the floor just after a swap: that one cleave
waits a cycle.

The mp model in the simulator puts the warrior under the floor ~85% of a pull fight. That model is
86 mp per attack, 720 per cleave, 500 mp per 2s, and `isCleaveDue` false below the floor, as in
the code. Against the room-only gate, DPS vs no paleclaw changes as below (400–800 runs × 60s):

| Attacks/s, ping | Room-only gate | With the mp gate |
|---|---|---|
| 1.33, 75–85ms | +3.5% | +5.8% |
| 1.33, 40–50ms | +4.3% | +6.2% |
| 1.0, 75–85ms | +4.8% | +4.4% |
| 1.6, 75–85ms | +1.9% | +1.8% (no room, so no change) |

At 1.33 frenzy procs go from ~0.35 to ~1.25 per minute. Cleaves drop by ~0.4 per minute because
the faster attacks spend mp. At 1.0 the cleave tail already gives 11% frenzy uptime, and the extra
swaps add attacks with the cleave weapon. Waiting until mp is 250 or 500 under the floor did not
recover it, and it cost ~1–2 points at 1.33.

The numbers come from a DPS model (`dps_sim` in the session scratchpad), with these assumptions:
- Damage is item attack × str/20, so weapons compare by summed item attack: pull set +7/+10 =
  130.8, bataxe +8 = 129.8.
- Ololipop/vhammer explosion splash is 72%, landing on 2 stacked mobs.
- Cleave hits each mob for 0.1–0.9 × attack (`commence_attack`).
- Frenzy adds `frequency / 100` = +0.4 attacks/s (`apply_stats`), about +30% at 1.33, not a
  percentage of base speed.

The paleclaw attack swap costs 0.4–0.9% DPS when the cycle has room: its penalty pushes cleave late
and creates axe attacks, which lose the splash. It gains ~1.1–1.5% at 1.6 attacks/s, where cleave
is late anyway. The cleave tail alone is neutral everywhere. The rule scored best at 1.33/77ms
(+0.18% vs no paleclaw) and 1.6/77ms (+1.56%). Elsewhere every variant sat within ~±0.5%, about the
model's noise. The real DPS loss at high ping or high speed is axe attacks after cleave: up to ~30
a minute at 1.6 or 200–350ms ping, about −9% DPS at 1.33 going from 77ms to 120–160ms ping. The
paleclaw logic is not the lever there.

**Mana and mpx (2026-11-01).** With potions (+500 mana every 2s), 86 mana per attack and 720 per
cleave, mana caps pull cleaves at ~12–13 a minute, not the ~39 the timing allows. In this model,
frenzy uptime at 1.33/77ms is ~9.5% (the tail goes out on ~76% of cleaves), at +3.6% DPS.
`mpxamulet` gives `mp_cost −5`, `mp_reduction 12` even at +0 (cleave 720 → ~634). But it is
swapped in when `canAffordSwap(3)` holds, the same check as the room rule, so it took the
tail's budget on nearly every cleave and dropped frenzy uptime to ~3%. So the mpx swap only
happens when no tail is planned: frenzy up, a luck amulet, or no paleclaw in the bag.

### Most piercing weapon until impact (`maybePiercingSwap`, ranger 2026-11-03, mage 2026-11-06)

The ranger and the mage share the swap. It takes the bag's one-handed weapon with the most piercing
for the class's damage type (`weaponPiercing`: the item's stat plus the class's wtype bonus, which is
where the ranger's crossbow +120 comes from). Nothing names a weapon. The notes below were measured
on the ranger's crossbow.

- **Skips:** a gain under `PIERCING_SWAP_MIN_GAIN` (20, about 2% per hit), so a 5-apiercing
  `reunionbow` isn't worth two equips. A shot at only `1hp` mobs, which take a flat 1 or 2. A swap-in
  with the held weapon's name, because the restore would pick the higher-level copy and leave it on.
- **Late hits (`mustLand`, mage only):** the mage has one hit per shot, so a hit landing after
  `restoreBy` makes the swap pure cost and he skips it. The ranger doesn't pass it: he can hit several
  mobs, and the nearer arrows still land inside the hold when the farthest doesn't.
- **Energize goes out early, with the shot** (`canMageAct`, 2026-11-07, user's idea). The cooldown
  floats on `attack_ms`, and the server runs energize first on the same socket, so a shot sent with
  energize passes once `elapsed >= energized cycle`. It can leave up to `normal − energized cycle − 20ms`
  before it was due, about 225ms on a firestaff, with no wait for energize's reply. Paired at the ready
  time, about 350ms of the buff ran out unused. Sent early, the buff covers both fast cycles: about 5%
  more shots by the server's math. The early shot waits for three things: a shot still awaiting its
  reply (`isMageShotInFlight`, since the cooldown reads stale or 0 until then and it would fire again),
  the swap latch (it would fire from the swap-in), and penalties, seen or unanswered (the server adds
  them to the cooldown). A swap on the shot before can therefore shorten the lead. The action loop wakes
  for the window through `mageLoopInterval`. Only the mage does this, since only he self-energizes.
  `maybePiercingSwap` takes the energized cycle when energizing, because the live countdown on an early
  shot is the stale one.
- **Energize goes to whoever gains the most** (`getEnergizeDamageTarget`, 2026-11-07). It adds the same
  frequency to anyone, so its value is extra shots × damage per shot: `pdps` per second over 15s ÷
  frequency, compared across the mage and our own non-priest fighters in range who were seen shooting
  in the last two cycles. Priests' `pdps` is mostly heals. A low-mana ally still comes first, as before.
  An ally gets 1 mp with it, since a self-energize's mp is neutral but an ally's is a real transfer.
  **Network:** a self-energize shares a socket with its shot, so lag can't separate them. An ally's can't
  fire with the shot: it lands, then he needs a round trip to hear and shoot. So `isAllyEnergizeDue` times
  it off his published `lastShotAt`, taking the mage's ping for his, since our bots share a connection.
  **It lands late in his cycle (2026-11-07, user's idea):** no more than `energizeLeadMs(player)` before
  his normal shot (`normal − energized − 20`, about 228ms on fireblades) and at least a ping before it.
  Landing early, the mage decided before the swaps existed: the warrior's candy restore can't go out until
  the swap-in's penalty clears (about 260–360ms in), then energize's shorter cooldown left no budget for
  it, so he'd fire with the canes still on. Cleave could also spend the penalty right after the decision.
  Now the restore has gone out on the normal budget and the penalty check reads the whole swap. In the
  blind ping his budget is down to one or two equips and below cleave's bar at about 1.33–2 attacks/s,
  though a late gear equip can still slip in. The price is that the first fast cycle is cut by about
  `20ms + ping` (60 of 496ms saved at 40ms ping); the second is whole. The energize loop polls every
  100ms, so a window narrower than that (frenzied at 100ms ping: 23ms) can miss a cycle and wait for the next.
  Both fast cycles must still fit in the 800ms buff (`2 × energized − 800 + 100`, or `energized − 800 + 100`
  on a frozen cycle too long for two). Past that much lag the window closes and it goes any
  time. **An ally's penalty:** he can't shoot until `penalty_cd` clears, so a shorter cooldown is wasted
  while it runs (user's catch). `s.penalty_cd` is too late for this: the mage reads the server half a
  ping ago and energize lands half a ping later, a blind ping in which equips can still beat it there.
  So each fighter publishes its predicted `penaltyUntil` from `trackInFlight`, at the moment an equip
  is sent. `isAllyPenaltyBlocking` drops him when under half of the normal saving survives
  (`ENERGIZE_MIN_SAVED_SHARE`), and the next best gets it, usually the mage. If the mage has a penalty
  too, seen or unanswered, or a swap in progress, energize waits for it (`isSelfEnergizeDue`, user's
  rule), and a shot due in the meantime goes out without it. **Waking allies:** an attack `skill_timeout` with a `reason` (the cooldown changed) wakes the
  action loop (`wakeActionLoop`), or he'd sleep through the shorter cooldown. It skips the wake during a
  swap hold, or he'd fire from the swap-in. This is the one part that reaches every class. His `pdps` also
  includes tanking at 0.25×, so a tank's number runs a little high.
- **Energized cycles (`shotCycleMs`):** the mage sends self-energize, the attack and the swap in one
  tick, so `character.frequency` still lacks the +80 while the server already runs that shot on it
  (448ms against 699ms on a firestaff). Holding for the old cycle made the restore's penalty delay
  the next shot by about 100ms, so he now passes `isEnergizing`, and `mustLand` skips the swap on that
  shot unless the mob is very close. The buff is 800ms, so the follow-up shot's cooldown outlives it
  and re-bases to the normal cycle: `shotCycleMs` returns that when the buff ends first, and the
  follow-up swaps normally. `swapUntilImpact`'s own gates still read the energized `character.frequency`,
  so that follow-up skips the swap above about 145ms ping.
- **Mage magical side:** `complete_attack` reads `attacker.rpiercing` the same way, and the bonus
  also reaches splash through the main hit. Burn and the other abilities roll at commence, so the
  firestaff keeps its burn. `mp_cost` is taken at commence, so the swap-in's `rpiercing / 15` is never
  paid. Staffs carry no frequency change, and pinkie's +60 comes back with the restore.
- **Mage reach:** at 80ms ping the hit lands in the hold within about 119px on firestaff (fireball is
  320px/s, about 700ms cycle), 136px on gstaff, 156px on froststaff and 76px on pinkie (493ms cycle).
  His orbit is about 95px (`range × 0.4 + xrange × 0.5`), so pinkie shots mostly skip the swap. These
  are estimates, not in-game measurements.
- **Mage scoring:** `impactSwapPiercing` adds the swap to `mageFightModel`, half the gain in
  `extraPiercing` because `mitigation` doubles it, and only if the shot lands inside the hold. Without
  it a fired harbringer gets its piercing twice while a firestaff gets none, which skews the weapon
  choice. The hold there assumes no waiting gear.
- **Keeping a swap-in in the bag:** the fighter's merchant handover sends away any +0 item not on its
  list (`basic_function.7.js`), so a swap-in needs to be at least +1.
- **`use_skill` overwrites a target array (found 2026-11-07):** the client's `use_skill` replaces each
  entity in the array with its id, in place. `tryMultiShot` passed the plan's own array, so the swap
  after a 3shot or 5shot got strings and `distance()` threw on `"in" in a`, which lost the swap. It
  now passes a copy. Anything reading a target array after a multi-target cast needs the same.

Piercing counts twice (server.js `complete_attack`, kaansoral/adventureland_mongodb master, game
v18285): `damage_multiplier(armor - attacker.apiercing - info.apiercing)`. `info.apiercing` is
copied from the attacker in `commence_attack` (the weapon fired with), and `attacker.apiercing` is
the weapon held at impact. A cupid heal uses
`damage_multiplier((armor - attacker.apiercing) / 2)`, so only the weapon held at impact counts.
`info.heal` is set at commence from the mainhand being cupid, so cupid can leave the hand once
the shot is out. The ranger's class `mainhand.crossbow` bonus is `apiercing +120`,
`frequency −36`. The crossbow is one-handed, so the quiver stays on.

Piercing past the armor still pays: `damage_multiplier` goes above 1 for negative defense, up to
1.32. So +120 is about +7–12% per hit on any mob, armored or not.

`firePlan` sends the shot, then `swapUntilImpact` with the crossbow. It covers `attack`,
`piercingshot`, `3shot`, `5shot` and cupid heals (the piercing raises the heal too, so the swap
rides those on purpose). **The crossbow is locked in until the farthest arrow lands, then an
explicit restore puts back the weapon the shot was fired with** (2026-11-04): `equipBatch` with
`preventPenaltizeNextAttack: false, preventKeySnatch: false`, run inside the swap's
`isEquipingItems` latch, so nothing else can take the crossbow off early. It used to have no
restore and leave the swap back to the gear loop, which missed the window: `equipBatch` refuses
while the swap-in's own `penalty_cd` is up, the loop polls at 100ms, and its cheap gate skips
while the attack is ready. A missed window sent the next shot out on the crossbow (the shot's
damage is snapshotted from the weapon at commence), and that shot skipped the swap. The gear loop
still corrects afterwards if it wants a different weapon (cupid for a new healee).
- **Farthest arrow sets the hold, capped at `restoreBy`** (2026-11-04). `restoreBy` is
  `ms − ping − (1 + reserved) × EQUIP_PENALTY_MS`, where `ms` is `ms_to_next_skill("attack")`, or the
  full cycle while it still reads 0 (the shot's reply is not back yet). One 120ms slot is for the
  swap-in. `reserved` is half the gear slots still waiting to go on (`countWaitingGear`), rounded up,
  and at least 1 for the restore. With nothing waiting, a 700ms cycle and 80ms ping leave 380ms. The
  gear loop still waits for the restore's reply and penalty, so a bigger reservation frees only
  about 1 item per shot at most at 150ms ping, and the shorter hold costs piercing on far arrows. Arrow
  distance no longer skips the swap: that check made it rarely fire at short cycles or higher ping,
  about 47px of reach at a 500ms cycle and 150ms ping. An arrow still in flight at `restoreBy` lands
  with the bow back in hand, so it misses the bonus. `swapUntilImpact`'s
  `2 × ping + 160 > cycle` check (at 80ms ping or above) can still skip the swap.
- **`swapBackAt` includes `equipLatencyMs` again** (strategic_fn.11.js, timing fact 1 above). The
  `00c9baa` extraction of `swapUntilImpact` had dropped it, so every restore (candy, paleclaw,
  crossbow) arrived level with the hit instead of after it.
- The crossbow's −36 frequency re-bases the attack cooldown while held (see the candy-swap
  re-base note); the restore re-bases it back, and nothing is lost when that comes before the
  next shot.
- Skipped while a cupid swap-off is in flight in the same `firePlan` (it holds the equip latch).

## Field reports must fail closed (`entFieldReport`)

**The bug.** The merchant's ent-lure gate read the mage's report with the freshness test *inside*
the positive condition:

```js
return !!(mageInfo && Date.now() - mageInfo.time < 15_000 && mageInfo.count >= MAX_ENT);
```

Mage offline ⇒ the age test is false ⇒ the whole expression is false ⇒ the gate reads it as "under
the cap, lure another one". Stale data became *permission*. Any "is it safe to act" predicate built
on a peer's snapshot must branch on staleness separately and return the **blocking** value:

```js
if (!report || Date.now() - report.time >= ENT_FIELD_STALE_MS) return true; // assume full
```

**Ownership.** The count was written only by `basic_mage.4.js`, behind a `max_mp > magiport * 1.5`
guard — so swapping the mage out of the party meant nobody ever wrote it again. It now lives in
`publishEntFieldReport()` (basic_function_events.53.js), called from the mage's and ranger's `mainLoop`
(per-tick, not an interval — 2s was too stale). Any class can report; `mageLocation` stays
mage-only because its other consumers (`advance_smart_move.20.js`, `strategic_smart_move.21.js`)
genuinely need magiport.

The reporter must **be able to see the field**: it returns early unless the character is on the farm map
and within `ENT_FIELD_REPORT_RANGE` of `getFarm()`. A distant fighter would otherwise report `0`
ents and hand the merchant the same false green light in a new form.

## Two party rosters, one definition each (`getMyCharacters`/`getAlliedNames`)

There are two different questions and they had been spelled out by hand, differently, at a dozen
call sites:

- **`getMyCharacters()` — `[...partyMems, partyMerchant]`, our own characters.** `partyMems` alone
  is the *fighting roster*; the merchant is a member of the party too (`deployCharacters` invites
  exactly this list every 10s). Use it for "is this one of mine".
- **`getAlliedNames()` — ours plus `parent.party_list`, as a `Set`, self included.** Use it for
  "is this mob being held by someone on our side", where an outsider sharing the party counts.

**The bug that prompted it (debugged 2026-08-25): the warrior never agitated.**
`wontStealOrBreakCoop` derived its outsiders as `parent.party_list.filter(name =>
!partyMems.includes(name))`, so our **own merchant** read as an outsider. The merchant stands at
the farm spot with dragged ents attached to it more or less permanently, which made
`mobsTargetingExternalParty` true on nearly every tick; the only escape clause is being more than
300px from the farm spot, which the tanker never is. Joining `TRUSTED_PARTNERS`' party sharpened it
— their mobs are on our field by design — but the merchant alone was already enough to hold
agitate off for good. The same `partyMems` test inside the cooperative clause had the same hole.

Two callers keep `parent.party_list` deliberately: the priest's `shouldPartyHeal`, because
`partyheal` only reaches actual party members, and the party-management interval, which is what
maintains the list in the first place.

**What the pull is judged on is `mobsInAgitateRange`, not everything in view.** `mobsList` is every
monster the client can see (~a screen wide); agitate has a radius. `formidableMonsterAppeared` used
the former, so a single mob over `MAX_MOB_DPS` — or a `porcupine` — anywhere on screen disabled the
pull even though agitate could never reach it. It and `currentAggroDamage` now share one in-range
scan. The counts that stay screen-wide are the ones about mobs *already* on us
(`havePulledEnoughMobs`, the per-damage-type courage tallies): a mob chasing us counts against our
load wherever it currently stands.

Still deliberate, and still the first thing to check if agitate stays quiet at an ent farm: the
cooperative clause refuses when *any* untargeted coop mob is in range. `ent` is cooperative, so a
fresh one standing at the spawn blocks the pull — waking an unowned ent by accident is exactly what
`dragEnt` exists to do on purpose. `mobsTargetingExternalParty` also still scans every monster on
screen rather than the ones agitate could reach.

**The "at least 2 new mobs" rule counts only what cleave won't take (2026-10-11).** Any hit on an
untargeted mob makes it target the attacker, so a cleave about to swing already pulls every
untargeted mob in its range; agitating those too is pure mp, and mp is what cleave is gated on
(> 1720). `mobsLeftAfterCleave` strips them, and `sufficientNoTargetMobs` is judged on the rest.
It can't just ask "is cleave ready": cleave declining (fear, heal budget, a risky mob) leaves its
cooldown at 0 indefinitely, which would hold agitate off for good. So the whole swing decision is
`planCleave` — every gate `warriorCleave` and `cleaveLoop` apply, minus cooldown and locks — and
the helper asks that. Mobs on an ally are never "covered": a hit doesn't retarget a mob that
already has one.

## Splash safety: one scan, three thresholds (`hasUntargetedMonsterAround`)

An unaggroed mob inside a blast radius is a mob you are about to *wake*. Three call sites wanted
that same predicate at different thresholds, and had grown three copies:

- `numberOfMonsterAroundTarget` — returns `0` for non-melee classes when any untargeted mob is in
  radius, which is why `cluster_count` (and therefore `canSplash`) was already splash-safe.
- `haveFormidableMonsterAroundTarget` — the same scan narrowed to `> FORMIDABLE_MOB_DAMAGE`.
- `isSafeToShoot` (ranger) — gates 5shot/3shot/single on the blast being clean.

All three now delegate to `hasUntargetedMonsterAround(target, blastRadius, counts)`, where `counts`
is a predicate deciding which bystanders are worth worrying about — `haveFormidableMonsterAroundTarget`
passes the `> FORMIDABLE_MOB_DAMAGE` test, `isSafeToShoot` passes `!isNegligibleMob`, and the
default counts every mob. Note `mobsListAroundTarget` **cannot** serve here: it filters on
`entity.target`, dropping exactly the untargeted mobs being looked for.

**Waking a harmless mob is not a reason to hold fire.** `isNegligibleMob` lets the shot through when
the bystander is a `1hp` mob, barely scratches us, or dies to the splash outright — otherwise the
ranger stands around whenever a single trash mob drifts into the blast.

**Watchout abilities override "negligible".** A mob whose `abilities` include anything in
`WATCHOUT_ABILITIES` (`burn`, `stone`) is never a harmless bystander: burn keeps ticking after the
mob dies and stone locks the party down, so the damage numbers `isNegligibleMob` weighs say nothing
about the real cost. `isSafeToShoot` therefore refuses the target itself while it has no `.target`
(nobody holds it, so the shot is what wakes it) and counts any untargeted watchout mob in the blast
via `hasWatchoutAbility`. Once something else holds the aggro the mob is already awake and the check
stops applying — the same `.target` convention the tanker's `taunt` and `agitate` gates use.

**Filter the volley, not the candidate list.** `getPotentialTargets` annotates each candidate with
`safe_to_shoot` and keeps the unsafe ones in the list; the 5shot/3shot slices filter on that flag so
one dirty blast costs a mob rather than the whole volley. Pre-filtering the candidate list instead
would deadlock the gear layer: `calculateRangerItems` only learns the blast is dirty because an
unsafe mob reaches it as `gearTargets` (through the single-shot fallback, which still calls
`isSafeToShoot` directly since its target may come from `get_targeted_monster` and carry a stale
flag). With no unsafe target ever reaching it, a ranger holding the poucher would find zero targets
and stand there instead of swapping down to `t2quiver`.

**Judge gear against the radius you would have, not the one you have.** `calculateRangerItems` uses
`character.explosion / 3.6 || BLAST_RADIUS`; testing the *current* explosion makes a ranger holding
no splash weapon read "safe" → equip poucher → now unsafe → unequip, every 100ms. When the blast is
unsafe the poucher is also filtered out of the `rangedWeapons` one-shot search (the side door that
`canSplash` does not cover) and the offhand is forced to `t2quiver`.

## `withTimeout` bounds the wait, never the operation (`equipBatch`)

`withTimeout` is `Promise.race([promise, sleep])`. When the sleep wins, the raced promise is still
pending — JS has no cancellation. So a timeout at the *call site* protects the caller's tick and
nothing else, which is why the ranger could stop equipping entirely while every loop kept running
and no error was logged: one `equip()` whose server response never arrived left `Promise.all`
pending forever, its `.finally` never released `isEquipingItems`, and every later `equipBatch` hit
that latch in the top guard and returned `false`. Only a script restart cleared it.

Any module-scope latch guarding an in-flight request must release itself: `equipBatch` now sets the
flag, delegates the actual equips to `buildEquipPromises`, and releases in a `finally` that also
covers a synchronous throw, with `withTimeout(..., EQUIP_TIMEOUT_MS)` bounding the wait *inside* the
latch. `Promise.allSettled` rather than `Promise.all`, so one rejected equip no longer rejects the
whole batch — no caller reads the resolved value.

## The native branch must exclude caracAL, not just `enabled` (debugged 2026-09-06)

Both `parent.caracAL` forks in basic_function.7.js were written as

```js
if (parent.caracAL && caracALconfig.characters[character.name].enabled) { ... }
else if (!character.controller) { ...native CODE path... }
```

which is wrong the moment a character runs **under caracAL with `enabled: false`**. It fails the
first test, falls into the `else`, and starts behaving like a browser tab. Today only
`MerchantMooh` is enabled — it is the root that deploys the other three — so all three fighters
were taking the native path.

**The symptom was an `already_running` flood.** Every fighter ran `deployCharacters`' native
branch every 30s and called `start_character(id, CODE_SLOTS[id].script)` for all of
`getMyCharacters()`, because `get_active_characters()` does not report caracAL peers, so nothing
survived the `!loadedCharacters[id]` filter. Three fighters x three peers = nine rejections a
cycle, each printed by caracAL's unhandled-rejection handler.

Worth knowing where that string comes from, because it is easy to blame the game: `already_running`
appears nowhere in the shipped `runner_functions.js`, and the deployed `start_character` contract
says it *resolves* "immediately when it already has a local runner" and that "repeated calls for
the same local character share its startup or reuse its active runner instead of creating
duplicates". The real runner never rejects for this. It is caracAL's `start_character_runner`
shim, reached through the public `start_character` wrapper.

The fix on both branches is `else if (!parent.caracAL && !character.controller)`. The second
fork mattered too: the fighters were calling `load_code(25)`/`load_code(14)`, the native slot
loader, under caracAL — either a silent no-op or three extra server-hop loops.

**The trap when reading this code**: `enabled` gates *server hopping and deployment authority*,
not *whether caracAL is running the character*. A disabled character is still a caracAL
character. Any new `parent.caracAL && ...enabled` fork needs the same `!parent.caracAL` on its
`else`, or it hands caracAL characters the browser code path.

## Script loading is synchronous in both environments (2026-08-02)

caracAL's `load_scripts` is now synchronous, matching the native `load_code`, and a failed load
reloads the character rather than rejecting a promise. Every file pulled in — transitively — has
finished evaluating by the time the call returns, so there is no readiness handshake: entry scripts
load their dependencies at the top and start their loops unconditionally at the bottom of the file
(after every `const` in that file has been initialised — starting them at the top would hit the TDZ
on module-scope config declared further down).

This retired `pendingScriptLoads`/`dependenciesLoaded` and the `if (!parent.caracAL)` guards around
loop starts; there is now exactly one start site per loop per entry script.

**The bug it retired**, and why it survived so long: `basic_merchant.5.js` was the only entry script
that never loaded `basic_function.7.js` itself — it loaded 10 and 19, and file 10 *fire-and-forgot*
file 7. So `load_scripts([10, 19])` could resolve while file 7 was still in flight, making
`.then(() => dependenciesLoaded)` a **ReferenceError on an undeclared `var`**. The chain rejected
with no `.catch`, so `syncBankData`/`bankLoop`/`lureMechaGnome`/`dragEnt` never started — silently,
and only on the races file 7 lost. Diagnosing it burned a session on `dragEnt` itself, because the
symptom (all lure flags `false`, no lure ever) is identical to a dead reschedule. Rule of thumb:
before debugging a self-rescheduling loop, prove it started at least once.

## Merchant event participation (`merchantAttackLoop`, merchant_frenzinesss.100.js)

Written 2026-08-02. The merchant tags event bosses purely for a loot share, so the risk budget is
the inverse of a fighter's: it never needs the kill, so any tick that looks unsafe is skipped
rather than fought through.

- **It only shoots what somebody else is tanking.** `isSafeToHit` requires `target.target` to be
  set and to not be us — an *untargeted* boss is the dangerous case, because our hit is what
  aggroes it. `isEventTanked` prefers the local entity's `target` over `server.status[name].target`
  (the S copy lags, and is absent entirely before the boss is rendered). The exceptions are listed
  in `UNTANKED_OK` (snowman/wabbit/pinkgoo) — harmless enough to hit solo, and gated on nothing
  but their own `shouldAttack`.
- **There is no dps test anywhere any more (removed 2026-08-02).** `isHitAffordable` compared
  `calculateDamage(target, character)` against `max_hp * EVENT_MAX_DPS_RATIO` and ran on the boss
  *as well as* the tank check — inside `isSafeToHit`, again standalone in `fightCurrentEvent`, and
  a third time in five of the `shouldAttack`s. An event boss out-dpses the merchant's entire hp
  bar many times over (crabxx ≈ 100k vs ≈ 8k hp), so it could never pass: `attack` was unreachable
  for every tanked boss, and the merchant travelled to the event, geared up, then idled at the
  stand forever — which reads exactly like a hang. Safety is now positional and structural, the
  same shape the fighters use: shoot only what someone else holds (`isSafeToHit`), kite at
  `EVENT_RANGE_RATE` of dartgun range, and pull out on the hp band below. Residual risk taken
  knowingly: if a boss switches to the merchant, its dps arrives before the next tick can react.
- **The retreat floor is healer-dependent** (`getCoveringHealer`). Alone, the merchant bails at
  80% and won't re-engage until 95% — it has no way back up but `potionLoop`. With our own healer
  alive and inside its *own* range (`HEALER`, not `PRIEST`: `dynamicParty` swaps a ranger into the
  role for several events), hp is rented rather than spent, so the band drops to 40%/60%. The
  `party_heal` cm is only worth sending in the uncovered case — a healer already in range is
  healing us anyway.
- **Aggro on us is not by itself a reason to stop shooting (fixed 2026-08-02).** `keepMerchantSafe`
  used to end with `!monstersOnMe().length`, i.e. any single mob holding our aggro parked the
  fight. At crabxx that is permanent: the boss spawns young crabx onto whoever is nearest far
  faster than scare comes off cooldown, so `isSafeToFight` was false on nearly every tick and
  `attack` was never reached — the merchant sat next to a cracked crabxx with the stand still open
  from the `"1hp"` phase, kiting the adds around at `EVENT_RETREAT_RANGE_RATE`. It still scares
  what it can, but only the hp band stops the fight now.
- **The snipe takes anything under `SNIPE_MAX_PREDICTED_HP` in reach**, full stop — no tank check,
  no dps check. A mob that close to death is worth the shot whoever owns it, and the loot/xp is
  free; `getSnipeTarget` is deliberately just type/range/predicted-hp.
- **Positioning is `hitAndRun`, not a second mover.** The loop used to walk itself with bespoke
  `move()` steps; it now hands the boss to `change_target` and writes `rangeRate`, and the shared
  kite loop does the rest. `hitAndRun()` is therefore started for *every* class, with an
  `isMerchant() && !shouldMerchantKite()` gate inside it (guarded by `typeof`, since fighters never
  load slot 100) so there is exactly one loop that can be enabled rather than a second one spawned
  per fight. **`shouldMerchantKite` checks the weapon, not just the flag**: orbit radius is
  `character.range * rangeRate`, so kiting on the broom would hold a melee-length orbit around a
  boss. For the same reason the attack loop stops dead right after `equipBatch` until
  `character.slots.mainhand` actually reads `ATTACK_WEAPON` — `isFightingBoss` goes true when the
  duty is taken, which is well before the swap lands. It also returns false when the current
  target is under `SNIPE_MAX_PREDICTED_HP`: something that is dying anyway is not worth orbiting,
  and moving for it walks us out of position for the boss.
- **Two tick rates, not five**: `EVENT_TICK` while actually shooting a boss, `EVENT_IDLE_TICK` for
  every branch that is waiting on something else (travel, gear swap, no event, nothing in range).
  Consequences worth remembering: **backing off is a `rangeRate` change**
  (`EVENT_RETREAT_RANGE_RATE`), never a `move()` of our own — two writers on position fight each
  other; `releaseEventDuty` restores `basicRangeRate`; and travel still belongs to
  `advanceSmartMove`, which `hitAndRun` sits out (`smart.moving || isAdvanceSmartMoving`). The
  loop only calls the pathfinder past `EVENT_APPROACH_MULTIPLIER` of our reach — inside that, the
  kite closes the gap. The merchant still has no `currentStrategy`: basic_function.7.js skips
  slots 12/13 for `ctype === "merchant"`. Shedding aggro is `scareAwayMobs()`, as everywhere else.
- **Sniping is not part of the event half.** `fightCurrentEvent` owns joining/gearing/shooting a
  boss and reports back whether it spent the shot; `merchantAttackLoop` snipes on any tick it
  didn't, event or not — a nearly-dead mob in reach is free, and waiting on a tank or walking in
  are exactly the ticks with a spare attack. It can't steal the boss' cooldown because it only
  runs on the `attacked: false` path.
  **The reach it scans with is computed, not read** (`getAttackWeaponReach`, merchant_luring.24.js
  — shared with `dragEnt`, which used to inline `character.range + character.xrange * 0.8`).
  `character.range` is the *broom's* outside a fight (`calculateMerchantEquipments` only hands over
  the dartgun while `isFightingBoss` or `isDraggingMobs`), so a live check would never see a mob
  worth swapping for — chicken and egg. `getMaxAttackWeaponRange` measures what we *could* field
  instead, like `BLAST_RADIUS`, but name-locked to `ATTACK_WEAPON` plus `getBestQuiver`: the
  merchant hauls the fighters' loot, so a by-wtype sweep would set the reach off a crossbow he
  can't hold. Unlike `BLAST_RADIUS` it can't be a load-time `const` — the dartgun normally starts
  in the bank, so it's remembered in `maxAttackWeaponRange` (refreshed to the real
  `character.range` whenever the gun is in hand) and reads 0, snipe off, until one has been seen.
  `getBestQuiver` is also what `calculateMerchantEquipments` and `ensureDartgun` pick the offhand
  with, so the reach we measured and the quiver we equip can't disagree. The swap itself goes
  through `calculateMerchantEquipments` like every other one, which branches on
  `shouldHoldAttackWeapon()` — deliberately a *question* (`isDraggingMobs || isFightingBoss ||
  a snipe target is in reach`) and not a second flag. `isFightingBoss` can't be borrowed for it,
  since `releaseEventDuty` clears that every eventless tick; and a flag of its own would be a
  second piece of state for one loop, with a lifetime to leak. Asking instead means the broom
  comes back on its own the moment nothing is in reach, via whoever next runs the calc (the main
  loop's `character.moving && character.stand` branch, or `advanceSmartMove`'s direct equip).
- **The merchant wears the luck set too**, off the same `shouldWearLuckGear()` the fighters use.
  That is why `calculateMerchantEquipments` lives in merchant_gear.43.js, loaded by slot 11, beside the
  other class files (and in `calculateBestItems`) rather than in basic_merchant.5.js — slot 11 is
  loaded for merchants, 12/13 are not. The gear/range primitives it needs (`ATTACK_*`,
  `getCarriedItems`, `getBestQuiver`, `getMaxAttackWeaponRange`, `getAttackWeaponReach`) moved
  there with it, next to `findMaxLevelItem`/`getMaxBlastRadius` where gear selection already
  lives, so the direction is 11 → 19 → 100 throughout and only *state flags* are read the other
  way — the same shape as `calculateWarriorItems` reading `currentStrategy`.
  `getMerchantOffhand` drops the quiver for
  `mshield` while it's up — the range loss is deliberate, since what makes us lucky is a mob that
  is nearly dead anyway — plus `rabbitsfoot`/`spookyamulet`. Losing `jacko` off the orb is safe:
  `scareAwayMobs` re-equips it itself before casting.
- **The bank trip stocks every branch, not the current one.** A swap happens mid-lure or mid-boss,
  where walking to the bank for the missing piece is not an option, so `retrieveMerchantGear`
  (merchant_bank.17.js, run from `bankLoop` while the duty is held) pulls the whole table, as many
  copies as one state wears. The union comes from `getMerchantGearCounts`, which *evaluates*
  `calculateMerchantEquipments` over all sixteen states rather than listing names — which is why the
  three branch inputs became an explicit `state` parameter (`getMerchantGearState` supplies the
  live one). A hand-kept list would drift the first time a slot changed. Per name it takes the
  **locked copy first**, level only breaking ties — a lock is a deliberate "this one is the
  merchant's", while the highest level may well be upgrade fodder in flight. That is also why it
  retrieves by pack/slot instead of `retrieveBankItem`'s name+level search, which would hand back
  a same-level unlocked twin. Retrieval alone isn't
  enough: `bankStoreRoutine` would ship the spares straight back on the next pass, since a bagged
  `broom`/`jacko` reads as high-level and equipable. `getMerchantGearKeepIndices` pins the
  *highest level copy of each* by inventory index — by name would starve the upgrade rotation of
  `dexearring`/`solitaire`/`pants` fodder, and the store passes work off names, so the index set
  has to be threaded through `storeMatchingItemsOnFloor` and the backward pass too. Indices stay
  valid mid-routine because storing leaves a hole rather than compacting. `ensureDartgun` stays as
  the just-in-time path for the one piece a drag cannot start without.
- **A low-level copy is only kept out of the bank while something can eat it** (`isFodder` in
  `bankStoreRoutine`). `isHighLevel` alone used to decide it, which stranded compoundables: a lone
  `talkingskull +0` under a `+2` in the bank reads as fodder, but `upgradeInv` skips it (a
  compoundable has no `upgrade`), `compoundInv` needs three at that level side by side, and
  `filterCompoundableSets` only ever pulls complete sets *from the bank* — so nothing could consume
  it and it held a bag slot forever. The question to ask is therefore per mechanism: three unlocked
  copies at that exact level for a compound (`countInventoryAtLevel`), nothing but the item itself
  for an upgrade. Upgradables are unaffected, and the `IGNORE`/craft-target gates still run first —
  `carrotsword` stays in the bag because it is `IGNORE`d for the sell sweep, and `vitring` because
  `craft("armorring")` registers a climb target for it.
- **A pick that yields nothing must not spend the retrieve call.** `retrievedBankItemToUpgrade`
  ranks by raw copy count, but count is not the same question as *retrievable*: locked copies, the
  `KEEP_THRESHOLD` tail and `filterCompoundableSets`' set-of-3 grouping each empty a pile that
  looked big — nine `+0` and one `+8` under a keep of 8 leaves two `+0`s and no set. The old code
  pushed the id onto `retrieveHistory` *before* computing the items, so a pile in that state
  burned a rotation slot every visit and starved the rest. `selectRetrievableItems` answers the
  real question for one id, and the rotation now walks the count-ordered candidates until one
  actually yields. Its clamp matters too: `slice(0, length - keep)` goes *negative* for a pile
  under its threshold, and a negative end counts from the end — so a pile of 5 with a keep of 8
  used to hand back 2 instead of nothing.
- **A compound set is three slots, not three neighbours** (`findCompoundSet`). `compound()` takes
  arbitrary inventory slots; the old `items[i+1]`/`items[i+2]` scan required them side by side and
  `break`-ed at the first empty slot, so nothing past a hole was even examined. Storing leaves
  exactly such a hole, and a retrieved set fills it plus slots at the end — the copies were there
  and the compound still never fired. The scan skips locked items now too, which the adjacency
  check never did: with merchant gear pinned by `.l`, a locked piece was compoundable fodder.
  This is the other half of letting a stranded ingredient rejoin the pile: `bankStoreRoutine` only
  pins a craft ingredient while `isFodder` says the climb can happen, and
  `retrievedBankItemToUpgrade` hands the call back to the count rotation when the targeted climb
  yields nothing — otherwise a single under-level copy in the bank matched `targetedItemId` every
  cycle and stalled every retrieval.
- **The home/boss ping-pong (debugged 2026-08-02).** Symptom: at snowman with `fullguardx` up,
  the merchant walked home and back, repeatedly. `fullguardx` was only the trigger — with nothing
  to shoot, the merchant idles at the event, so the 750ms main loop's `compoundInv`/`upgradeInv`
  get their turn and set `character.q.upgrade`. That was in `isMerchantBusy`, which released the
  duty; `onDuty` false hands the merchant back to the main loop, which calls `moveHome()`; the
  quest flag then clears, the event is still live, and the loop walks straight back out. Fix is
  the split between `isMerchantBusy` (soft — reasons not to *set off*) and `mustAbandonFight`
  (hard — rip/inventory only, the sole reasons to walk away from a boss already committed to).
  General rule for this loop: **anything that can toggle on its own must not be able to release
  the duty**, or the main loop's movement and ours take turns undoing each other. Same reasoning
  removed `character.c.mining`/`c.fishing` from `isMerchantBusy` and put `getEventToJoin()` in
  front of `goMining`/`goFishing`/`moveHome` in the main loop: a live event outranks chilling, and
  a skipped rod cast is back off cooldown long before the next boss spawns.
- **Banking and fighting are mutually exclusive, in both directions.** The startup bank walk wins
  first: `hasVisitedBank` (merchant_bank.17.js, set at the end of `bankLoop`'s first run) is in
  `isMerchantBusy`, so no event can start before the cache the rest of the merchant reads even
  exists. After that the fight wins: `bankLoop` and the main loop's emergency `bankStoreRoutine`
  both fail to take the duty while the event holds it. A full inventory (or `invJammed`) is therefore a
  `mustAbandonFight` reason: there is nothing left to gain from the fight, and **releasing the duty
  is precisely what unblocks the banking** — the two guards are a handoff, not a deadlock.
- **The stand stays open at events.** `idleAtEvent` opens it whenever the attack gate rejects the
  target (a `fullguardx` snowman is the common case — unlike the fighters, the merchant does *not*
  fall back to shooting arcticbees, it just waits the phase out). Nothing closes it again: a
  merchant moves at speed 10 with a stand open, which is fine for orbiting a boss, so the attack
  path doesn't `close_stand()` and `hitAndRun` isn't gated on it. The main loop's
  close-the-stand-when-moving rule is skipped while `isFightingBoss` for the same reason.
- **Duty ownership is held across ticks, not per tick.** `acquireEventDuty` takes `DUTY.EVENT` once
  and renews it every tick after; `releaseEventDuty` frees it only while the event still holds it.
  Releasing it every tick would let the 750ms main loop `moveHome()` mid-fight. The same
  `isOnDuty(DUTY.EVENT)` read swaps gear to dartgun/armorring and suppresses `open_stand()` in
  basic_merchant.5.js.
- **Concurrent bosses: lowest hp share wins** (`getEventHpRatio`/`getEventToJoin`), the same
  measure `useEventStrategy` sorts on — mrgreen/mrpumpkin in particular overlap. The
  local entity's hp beats the `server.status` copy once we're on the map, and an event reporting no hp
  reads as full so it never jumps the queue by accident. Unlike the fighters, though, re-picking
  costs the merchant a **whole map trip**, so `currentEventName` only loses its slot when another
  boss is `EVENT_SWITCH_MARGIN` (15pp) lower — two bosses melting in lockstep would otherwise
  leave the merchant commuting instead of shooting. `releaseEventDuty` clears the commitment.
- **The home\boss ping-pong, second cause (debugged 2026-08-03).** Same symptom at franky, one
  layer earlier than the `isMerchantBusy` fix above: `shouldJoin` for the tanked bosses is
  `isEventTanked`, which reads the boss' *momentary* `target`. A boss between targets — franky
  retargets constantly, and its adds pull aggro — reads untanked for a tick, `getEventToJoin()`
  returns undefined, `fightCurrentEvent` releases the duty, and the main loop walks home before
  the next tick re-acquires. The `?? eventInfo.target` fallback doesn't save it: the `server.status`
  entry has no `target` field. Fix: `getEventToJoin` re-adds `currentEventName` to the joinable
  list while `isEventStillLive`, so only the boss actually ending (or `mustAbandonFight`) unseats
  us. The general rule is the one above, applied to the *join* decision and not just the blockers:
  anything that toggles on its own must not be able to release the duty.
- **Idle sniping** (`getSnipeTarget`/`snipeNearbyWeakMob`): with no event to join, anything under
  `SNIPE_MAX_PREDICTED_HP` already inside `is_in_range(entity, "attack")` gets a shot. It takes no
  duty and never moves — a free kill costs the merchant only the shot, and chasing would put it
  where nothing else expects it to be. `getPredictedHp` subtracts what is already in the air (the
  `projectileManager` measure `getCrabsForCrabxx` annotates crabs with), so the merchant doesn't
  waste its shot on a mob the party has already killed. The idle branch ticks at attack speed
  while a candidate is visible and drops back to `EVENT_IDLE_TICK` otherwise.
- **The "about to die" kite cutoff is a snipe rule, and must not read the boss** (debugged
  2026-08-06). `shouldMerchantKite` drops the orbit once `get_target()` is under
  `SNIPE_MAX_PREDICTED_HP` — right for a trash mob that dies before we finish walking, wrong for
  the boss, which `fightCurrentEvent` has already made the target. `hitAndRun` then goes idle and
  nothing closes the gap between `reach` and `reach * EVENT_APPROACH_MULTIPLIER` (the pathfinder
  only engages past the latter), so a *roaming* boss drifts a few pixels out of range and the
  merchant stops shooting until it dies. Stationary bosses hide the bug; snowman is where it
  shows. Hence the `target.mtype !== currentEventName` exemption.
- **`1hp` is clamped in the projectile manager, not at the call sites.**
  `_calculateSingleHitDamage` caps at 1 for a `1hp` target, so every consumer of
  `getIncomingNumber` (the merchant's `getPredictedHp`, `getCrabsForCrabxx`, the priest's healee
  prediction, `suicide`) is right by default. Without it, `calculateDamage` reports the full
  swing: three party projectiles at a shelled snowman or crabxx read as thousands of damage in
  the air, driving predicted hp negative at *full* boss hp — the cutoff above then fires the
  whole fight, not just at the end. The clamp lands at registration, so a projectile fired while
  the shell was up stays worth 1 even if the shell breaks first; flight time is well under a
  second, so it is not worth re-reading on every query.
- **The loop does not loot.** `midasLooting`'s third branch already covers the merchant: with no
  `partyMems` entity in vision `bestLooter()` returns undefined, which is what qualifies him to
  `loot()` — no midas gear involved. The `lootIfSolo` that used to live here keyed off
  `parent.party_list`, so a merchant partied with fighters two maps away never looted; what
  actually blocked the branch was the `penalty_cd` guard, see "Equip batching vs `penalty_cd`".
- The loop is self-rescheduling with the reschedule as the last statement of `finally`, per
  "Self-rescheduling loop discipline". A guard-blocked tick releases duty (it owns the check) and
  just waits `EVENT_IDLE_TICK`.

## Fighter targeting is a strategy chain (`selectFightTarget`, basic_function.7.js)

`fighterStrategies` is walked in priority order — `useEventStrategy` (daily_event_fighter_strat.26.js),
`useCryptStrategy` (crypt_fighter_strat.16.js), `useFarmingStrategy` (farming_fighter_strat.27.js) —
and the first one to return `true` owns the tick, exactly like `MERCHANT_STRATEGIES`. Events outrank
the crypt: a crypt key keeps until tomorrow, a live boss does not.

**The cave sits on both sides of events (2026-10-11).** `useCaveRunStrategy` ranks first. It owns
every tick inside a run, plus the rejoin to an open run (`visit.resume`), because the run's 24-min
clock keeps running while we are gone and an event walk can't leave a run anyway: town and magiport
are refused, and leaving means `cave_exit`. `useCaveEntryStrategy` ranks just below events, so a
live event wins over starting a fresh run, and it takes over (abandons) a walk to Dorr. The daily
visit lasts until the reset, so waiting out an event costs nothing. The first strategy clears
`isPreparingCave` each tick unless the walk under way belongs to the entry strategy. Otherwise the
priest's zapper would wake up mid-walk to Dorr, and the flag would stay stuck on if an event took
over.

**A fresh run waits out the next home window, and always takes the `cave` preset.** No fresh run
starts when a home window (a daily, a nightly, or a home-table boss respawn) is due within one run
(`CAVE_EVENT_LEAD_MS` = 24 min), so the party is free when it lands. Fighters can't compute that
window themselves. Slot 25 only loads for characters enabled in caracALconfig, and even loaded, only
the first of them owns the realm sockets (`shouldOwnRealmSockets`). So the owner publishes
`msUntilHomeWindow` to the `homeWindow` storage key every 15s, and fighters read it with
`msUntilPublishedHomeWindow`. A missing or stale value (merchant down) reads as Infinity, which
lets the run start. That fails open, the same way the guard did before.

`dynamicParty` picks the `cave` preset (warrior, priest, mage) while `isCaveUnderway()`: the run's
`caveRun` deadline, or `caveGathering`, which `approachCave` refreshes with a 60s TTL on every
gathering tick. The flag has to live in storage because the merchant deploys and harakiris
characters by its own `partyMems`, and it never loads the cave strat. Before this, the run took
whatever preset was live (a mrgreen party went in as warrior, ranger, rogue), and an event going
live mid-run could swap members out under it. `default` isn't reused for the cave because its
rogue swap can drop the priest.

**Why a boolean and not the target.** A strategy that spends its tick *travelling* has no target but
still has to stop the ones below it from running. The old `changeToDailyEventTargets` returned
`undefined` for both "nothing here" and "I am on my way to the boss", so the entry script read the
second as the first and smart-moved back to the farming spot — the two moves fought each other, and
a live-but-out-of-sight boss could never be reached. The pick therefore travels out of band:
`commitTarget()` stores it in `fighterTarget` (and only re-`change_target`s when it actually
changed), `selectFightTarget()` hands it back, and "owns the tick" stays a separate answer from
"has something to hit".

**Each strategy carries its own move.** Walking into the crypt belongs to the crypt strategy,
regrouping on `getFarm()` to the farming one, chasing an announced boss spot to the event one. The
entry scripts keep only `const target = await selectFightTarget(); if (target) await fight(target);`
— the per-class copies of the "no target, so move somewhere" block are gone, and with them the
drift between them (warrior wanted leader *and* far, everyone else leader *or* far).

**Off the spot, only the farm mobs hold us (`isFarmMob`).** A boss dies and the field it drew stays
full of mobs, so plain targeting kept finding something to splash and the party farmed the event site
instead of the spot — indefinitely, since each kill woke the next. Past `FARM_SPOT_SLACK` the target
therefore has to be one we came for (`getFarm().mobs`, or the character's own `ownTargets`); anything else
is left standing and the walk home starts on that tick. Tying it to where we are rather than to the
event that took us there keeps the crypt reachable: a crypt run is a strategy above farming, not a
debt farming has to spend before it can start.

**One empty tick is not idle (`FARM_REGROUP_IDLE_MS`).** `getFarmTarget()` goes empty for entirely
normal reasons — the mob just died, it walked out of vision, or a follower's aggroed mob sits outside
its own `range + xrange` mid-pull. Acting on a single such tick started a walk home, and the walk is
the expensive half: `isAdvanceSmartMoving` short-circuits mainLoop until it lands, so one unlucky
frame abandoned a live fight (a warrior still on a megatron, but every class hits this). The strategy
therefore stamps `lastEngagementAt` whenever it has a target or `isPartyEngaged()` — a monster in
vision holding any ally, or a farm mob standing right here — and regroups only after that has
been quiet for 5s. Distance is the wrong signal for this: "do not leave when far from home" is exactly
backwards, since far from home is when coming back matters most. `FARM_SPOT_SLACK` still decides
*whether* a follower has drifted, not *when* it is safe to act.

**Any class can farm its own spot.** `ownMap`/`ownMapX`/`ownMapY`/`ownTargets` default to `undefined`
in farming_fighter_strat.27.js and fall back to the party's `getFarm()` and `getTarget()`, so an
entry script overrides them by declaring them at its top and everyone else pays nothing. They were
`rangerMap`/`rangerTarget` plus a copy of the shortlist scan in each ranger file, which is why
basic_ranger.32.js never got either. The trip needs no `scareAwayMobs()` loop of its own: both
`advanceSmartMove` implementations already scare for the whole move unless passed `useScare: false`.

**Goobrawl holds the map.** The brawl is empty between waves, so the branch owns the tick on
`server.status.goobrawl` alone rather than on a goo being in sight — leaving for the farming spot
mid-brawl costs the whole event.

### A higher strategy takes over a trip (`tripRank`, 2026-10-08)

Every class's mainLoop used to bail before `selectFightTarget()` whenever `smart.moving ||
isAdvanceSmartMoving`, and every strategy had the same guard. So a trip, once started, ran to the
end: the party walking home after a skeletor kill could not turn round for a phoenix the merchant
scouted mid-walk, and only went for it after arriving.

Now a trip remembers who started it. `advanceSmartMove` stamps `tripRank` with `activeStrategyRank`,
the strategy's index in `fighterStrategies` that `selectFightTarget()` sets while running it (`-1`
for calls from outside the chain — kiting, `suicide`, the merchant — which nothing may take over).
Mid-trip, `selectFightTarget()` runs only the strategies *above* the trip's owner and stops at the
owner, so the owner and everything below still wait the trip out exactly as before. A strategy
above it either:

- starts its own move — `advanceSmartMove` replaces the trip (caracAL's `smartMove` already drops the
  old session; the native branch `stop("move")`s and waits for `oldAdvanceSmartMove` to unwind, since
  it refuses to start while `isAdvanceSmartMoving`), or
- claims the tick without moving (a boss in sight, goobrawl, waiting at Dorr) — `selectFightTarget()`
  calls `abandonTrip()` so the stale walk does not carry the fighter away from what it now owns.

Strategies guard with `isTripHeld()` rather than the raw moving flags: true only for a trip at or above
their own rank, and identical to the old guard outside the chain. mainLoops call `selectFightTarget()`
every tick and fight only when `!isOnTrip()`; the priest still heals mid-trip.

The cave-internal guards (`stepToDarkMageRange`, `blinkToDarkMageRange`, `walkToCaveDestination`) keep
the raw flags on purpose: they are cave rank 0 moving within the run, and no lower trip exists in there.

## Crabxx targeting keys off the shell, not the crabx (`useEventStrategy`)

`crabxx` carries `"1hp"` while its shell is up: every hit lands for exactly 1, whoever throws it.
Target selection therefore branches on that flag first — shell down means the boss outranks any
crabx for every class; only while it's up do the old per-class rules apply (warrior takes the
best-clustered crabx for cleave, everyone else the best crabx, falling back to the boss only if
something else is already holding it). The previous "are there crabx around" heuristic is what
this replaced: it could leave the party chipping 1s off a cracked boss because adds happened to
be nearby, or ignore a cracked boss when they weren't.

The shell is `event_loop` (1s, server_functions.js:2589): down on a tick with no crabx on the server,
natural or spawned (`get_monster("crabx")`), back on the next tick with any. Natural crabx respawn
~4-5s after death; crabxx spawns one every 1s on a contributor while it has a target. Spawns
vanish when scared (crediting crabxx coop to their target) and every hit on one credits crabxx too;
a natural one has to die and credits nothing to crabxx. So while the shell is up `pickCrabxxTarget`
ranks only spawns (`isMobSpawn`), and turns to natural crabx once no spawn is left in view: killed
early, a natural one is back before the rest are down.

The merchant reads the same flag from the other end (`BOSS_CONFIGS.crabxx.shouldAttack`,
merchant_frenzinesss.100.js) — it parks with the stand open while `"1hp"` is set rather than
spending shots for 1 damage each.

The rest of the branch looks tunable, but is deliberate (confirmed 2026-09-29):

- **Highest-hp crabx first, not lowest.** The aim is to level the crabx down together so they
  die at once, which is what the warrior's cleave pays off on; finishing the weakest first would
  leave a spread of hp and stagger the kills.
- **`rangeRate = 0.3` for ranged classes.** It keeps them near the center, where the crabx
  spawn, so the crabx stay inside their range. Kiting them out to full range loses targets.
- **The ranger parks, he doesn't orbit** (`resolveKiteTarget` → `getRangerCrabxxSpot`,
  `withParkSpot`, `parkAt`, 2026-10-16). `hitAndRun` circles `get_target()`, which at crabxx is
  one crabx, while his 3shot/5shot pick from every mob in range — so circling the crabx let it
  drag him off. He used to orbit the boss at `rangeRate` 0.3 (~70px out). Now he stands still, on
  the first of these that keeps every crab of the fight (the boss, plus crabx within 400 of it)
  `CRABXX_RANGER_REACH_MARGIN` (25) inside his range:
  1. where he already stands, so he does not wander back and forth;
  2. the crabs' centroid, as a best effort.

  The margin is there because a multishot whose targets all fail the server range check still
  costs the cooldown (see "Ranger stalls with no penalty_cd"). Once the boss is on *him* he goes
  back to orbiting it, which keeps him out of its melee.
- **The ranger's spot never shares a character's stack cell** (`stepOffCharacters`, 2026-11-04).
  Standing on the boss is *not* safe. A monster hit also lands, combo-multiplied, on every player
  in the victim's grid cell that `is_same(target, other, 2)` (party, account, or both in coop on
  the same boss), see `canStackWith`. The ranger parked on the spawn center, where another
  player's warrior was tanking the boss, and died to that warrior's hits. So the exact spawn
  center is no longer a pick. Whatever spot wins is pushed `3 × STACK_CELL` (18px) away from any
  living character inside its `STACK_CELL` box, any character at all, since coop relates
  strangers.
- **The tanker fetches a stolen boss back** (`isCrabxxStolen`, `fetchCrabxx`). Another player
  holding aggro walks the boss off the spawn center, where the tanker is anchored (one was seen
  dragging it ~2000px into town). Two predicates, deliberately separate:
  - `isCrabxxOffCenter`: over `CRABXX_OFF_CENTER_DISTANCE` (100) from the center and not on us.
    Drives *movement* — the out leg and the kite anchor.
  - `isCrabxxStolen`: off center, **and** not on one of `KNOWN_TANKERS` (`CrownPriest` +
    `TRUSTED_PARTNERS`, basic_function.7.js config — trusted to tank it wherever they take it),
    **and** our coop id matches. Drives *taking it back* — agitate and, through it, the home leg.

  Gating movement on "stolen" left the warrior idle at the empty center (2026-10-10): he only
  swings at a target already in melee range (`fight`), and off center the crabx cluster around the
  boss. A whitelisted tank holding it elsewhere, or no coop tag yet (he can't earn one without
  reaching the boss — a deadlock), kept him orbiting the spawn point. Then, in order:
  1. **Out leg:** off center, within `CRABXX_FETCH_LEASH` (2000, about beach-center to town) and
     outside agitate range (320), `advanceSmartMove` to the boss; its `stopWatcher` ends the walk
     at `0.9 ×` agitate range, when the boss turns to us, or when it leaves sight.
  2. **Agitate** fires in the same tick once in range, only if stolen (`isCrabxxDraggedOff`) —
     or on a scare tick (below).
  3. **Home leg:** boss on us and the tanker over `CRABXX_RETURN_DISTANCE` (300) from the center
     ⇒ `advanceSmartMove` back, stopped if the aggro drops. The boss walks 30 but charges 80, so
     it keeps up — and keeps hitting; the priest is not escorted, he follows the crabx/boss area.

  While off center, the tanker's kite anchor (`resolveKiteTarget`) is the boss rather than the
  center, so he reaches melee, and `hitAndRun` doesn't walk him back out of range between ticks
  while agitate is on cooldown. Past the leash, or held by a known tanker, that same anchor means
  "fight it where it is".

  Why agitate can steal from strangers: server-side agitate (and taunt) only skips monsters
  targeting someone not `is_same(..., 1)` with us, and that counts a shared `s.coop.id` — every
  attacker of a `cooperative` monster gets `s.coop = { id: monster.id }` (`add_coop_points`, 12
  min). Hence the `character.s.coop?.id === crabxx.id` gate; `crabx` is not cooperative, so
  hitting adds never moves that id.
- **The tanker scares newborn crabx only on an agitate-ready tick, and always agitates with it**
  (confirmed 2026-10-11). Scare is how the adds get *despawned*, not just shed: a summoned add
  carries `spawn: true` server-side, and `stop_pursuit` removes any `spawn` monster outright
  (`method: "disappear"`), whatever its age. But scare hits every non-`immune` monster targeting
  us, and crabxx has no `immune` — so it drops the boss too. The agitate sent right after (scare
  is emitted first) is what takes the boss back; scaring without it hands the boss to whoever is
  next. Agitate is otherwise *not* spent on crabx here — the pull strategy's own agitate covers
  that, and the ranger cleans up adds. `s.young` is only a 500ms window on *every* new monster
  (`new_monster`), and `spawn`/`master` never reach the client (`monster_to_client`); missing an
  older add is fine, since scare comes back off cooldown and a new one spawns every second.
- **Stomp only while `crabxList.length <= 1`.** Since 2026-10-16 (on trial), `getCrabsForCrabxx`
  leaves out any crabx the shots in the air already kill (`predictedHp <= 0`), so every reader
  counts only survivors: the stomp gate, `pickCrabxxTarget` (no wasted shots on a dying crab, and
  everyone turns to the boss a moment before the shell drops), the ranger's spot, and the
  newborn scare. A predicted kill that misses drops the crab out of the list only until the
  projectile manager expires that shot (~500ms). It is a play-maker: stun the boss once the adds
  are cleared and let the party follow up, not a panic button. This matters more than it looks:
  the server skips a disabled (stunned) boss's timed spawns entirely.
- **The ranger never picks a shelled boss himself** (`isShelledBoss`, `getPotentialTargets`,
  2026-10-16). His candidate list sorts cooperative mobs first, and "1hp" makes the boss count as
  harmless, so the shelled crabxx came out on top. It took an arrow out of every 3shot/5shot, and
  became the single-shot target whenever the pinned crabx was out of reach, all for 1 damage a
  hit. It is out of the list now; he still shoots it as the strategy's own fallback, when no crabx
  is left and someone holds it. Only a shell counts (2026-11-07): snowman and pinkgoo are `1hp` in
  `G`, so those 1-damage hits are how they die, and the old check left him shooting arcticbees.
- **`immune` refuses most skills (2026-11-07).** `commence_attack` fails with `skill_immune` unless the
  skill has `pierces_immunity`, and a refused curse sets no cooldown, so `getCurseTarget` retried the
  same mob every 100ms. Curse, huntersmark and cburst now skip immune mobs. The client copies `immune`
  from `G` onto the entity.
- **Stomp waits for at most one crabx, not zero** (confirmed 2026-10-16). While the boss is free
  it summons one a second, so "0 in view" is a short gap that a summon often fills before the
  stomp lands. Stomp is on a long cooldown (~40s in practice), so a miss is costly. Stunning with
  one left stops summons first; that crabx dies inside the 3.2s stun, and the server's 1s shell
  check runs in parallel with the kill. Crabx that the shots already in the air will kill aren't in
  `crabxList`, so the stomp can land a little sooner, while they are still dying.
- **An out-of-range crabx is still the target.** `bestCrabx` prefers one in range but falls back
  to any crabx, so fighters walk toward it; the boss is only the fallback with no crabx at all.

- **The priest tanks crabxx** (`isPriestTankedBossInView`, 2026-12-20, untested). With a priest in
  the party he is the tanker whenever the boss is in view; the warrior notes above only apply to a
  party without one. It hits for 16000 physical at 0.3/s: about 6500 a hit on 700 armor.
  - *Take-back is `absorb`* (`getCrabxxRetakeSkill`): 200 mp, 400ms cooldown, range 240 to the
    holder. It needs a holder, so it can't be sent with the scare as agitate is. The scare drops
    the boss, the next hit (usually the warrior's cleave) takes it, and the absorb loop pulls it
    off them. Off a stranger (`getCrabxxThief`) it works wherever the boss stands, not only off
    center, since a scare can hand it over right at the center. Known tankers are left alone.
  - *He may pull free crabx* with the zapper or an attack, past his courage: fear does not cut his
    heal, and `isPullBrave` applies the courage check again if `FEAR_AFFECTS_HEAL` is turned on.
    A block on this was tried and dropped the same day.
  - *No absorb for crabx alone* (`isCrabxxAdd`): 200 mp each time the warrior's cleave tags one.
    The warrior skips pull agitate near the boss, since it would take the boss off the priest.
  - Not a `BOSS_DRAG_ROUTES` entry: `dragToSpot` would start its own trip from the kite loop while
    `fetchCrabxx` walks from the main loop.

Server side (`server.js`, monster spawn loop): crabxx spawns one crabx per second, only while it
has a target and is not disabled, onto a random player from its `points` (anyone who has hit it)
who is within 400 of it and in the same group as its current target. During the shell each hit
adds 1 to `points`, however hard it lands.

## Franky: the priest absorbs a stolen boss back to the corner (2026-10-11)

The corner drag (`BOSS_DRAG_ROUTES.franky`, `dragToSpot`) only works while franky is on the
priest; if a stranger got there first it stays wherever they hold it, and the priest used to sit
in the empty corner. Priests have no taunt, so the take-back is `absorb` on the holder
(`getBossThief`: not ours, not `KNOWN_TANKERS` — same exemption as crabxx).

Absorb is only usable on a *friendly* target (`is_same(player, target, 1)`). On anyone else it
costs 6× mp, needs level 75, and fails 95% of the time with the cooldown spent — never worth it.
`is_same(..., 1)` counts a shared party **or a shared `s.coop.id`**, and every attacker of a
`cooperative` monster (franky is) gets `s.coop = { id: monster.id }`. Strangers' `s` reaches the
client, so `isAbsorbFriendly` checks both coop ids before casting. Hence the kite anchor while
stolen: the **thief** once both coop ids match (absorb range is 240 to the *holder*, who may be a
ranged class far from the boss), otherwise **franky itself**, so the priest lands the hit that
earns his coop tag — the same deadlock crabxx hit when movement waited on the tag. A thief that
never hit franky (aggro by proximity) can't be absorbed at all; the priest just fights at the boss.

Absorb takes *every* monster on the holder, so the thief's nerfedmummies come along (240 attack,
physical); once franky is on the priest the normal corner branch walks everything home.

## Incoming projectiles start from the server's roll (`ProjectileManagement`, 2026-09-29)

`action.damage` is the attack before defense, crit and the ±10% spread, but after the skill's own
multiplier. So every source counts (`3shot`, `supershot`, `cburst`… not just `attack`), and the
estimate mitigates that number rather than recomputing from the attacker's `attack`, which got a
supershot about 3x too low. Piercing counts twice because the server subtracts both
`attacker[pierce]` and `info[pierce]`, and the latter is seeded from the former. Crit is left out
on purpose, so predictions err on the high-hp side — except for hits on ourselves or a `partyMems`
member, where only half the armor/resistance is counted, so harakiri and heal targeting err
toward danger instead.

Our own hits resolve the attacker through `character` (2026-10-18): `parent.entities` never holds
ourselves, so they used to go in unmitigated.

### Splash (blast / explosion, 2026-10-18)

The server picks splash victims at impact, not at fire: every mob (or, for a monster attacker,
every player) within `intensity / 3.6` of the main target when the hit lands, `intensity` being
`blast` on a magical hit and `explosion` on a physical one, and only for skills with `procs`
(attack, 3shot, 5shot, supershot, piercingshot, cleave, …). Each victim takes the main target's
final damage × `damage_multiplier(victim's armor/resistance)` × `intensity / 100`, with no piercing
on that second mitigation. So `getIncomingNumber` adds splash lazily, from current positions, over
every in-flight hit that carries one. `blast`/`explosion` are private player stats
(`player_to_client` only sends them to the player itself), so another player's are read off their
mainhand and offhand.

## A/B Testing: score the target, roam when blind (`useEventStrategy`, 2026-09-29)

`abtesting` is the daily team battle: a small instanced arena, bases at x = ±832 joined by
corridors to a central room, teams told apart by `team`. Two things drive the branch.

**Nothing in sight must not mean standing still.** The branch owns the tick for the whole event,
so returning no target used to park the fighter wherever it was. `roamAbtesting` now picks, in
order: an ally whose target we can't see (their fight is off-screen), the last enemy sighting
(20s), the tanker (followers stay within 80, so the party moves as one), else the tanker walks
`ABTESTING_PATROL` — a loop round the central room through both corridor mouths, every leg
checked clear against `G.geometry.abtesting`. A blocked leg goes through `advanceSmartMove` with a
`stopWatcher` on any enemy appearing: the main loops skip targeting while a smart move runs, so
without the watcher a fighter would walk past an enemy to finish the leg.

**Target choice is a score, not a class list.** Class weight (healers first), missing hp, the
visible team's time to kill, focus fire (a bonus per ally already on it, which also converges the
party without cm), peeling for an ally under attack (more for the priest or a low one), a small
stickiness bonus, and penalties for distance and walls. Spawn-invincible or stoned enemies are
skipped outright — every hit on them is 0. The old list picker also ranked anything outside the
list (merchants, `findIndex` = -1) above everyone.

## `homeLocation` is a Merrit parcel spot, not just a parking space (2026-09-08)

Merrit (`G.npcs.citizen22`, `citizen_behavior: "market_patron"`) patrols the Mainland square and
leaves a `marketparcel` — plus a small SHELL roll — to anyone holding an open, stocked stand he walks
past. So the merchant's idle spot is load-bearing, and every constraint lives in
`G.npcs.citizen22.market`: inside one of the two `areas`, within `handoff` (32px) of his route
through `stops`, more than `npc_clearance` (40) from a stationary NPC, `stand_clearance` (10) from
another stand and out of the `front_clearance` box in front of one, parked for `settle_ms` (2 min)
within `anchor_tolerance` (4px), with a real listing and a free inventory slot. One parcel per
account per `hour_ms`.

**Any walkable point in `areas` works — Merrit comes to you (2026-09-26).** Read from the server
(`node/logic/market_patron_runtime.js`): once a stand qualifies, his loop paths *to that stand's
position* (within `radius` 600 of the origin), not just past his `stops`. So the old "park within
~20px of a stop" constraint was unnecessary; `findStandSpot()` scans both `areas` on an 8px grid and
takes the nearest spot that is walkable, more than `npc_clearance` from a *fixed* NPC and clear of
other stands. Fixed means what the server's `blockers()` counts: not `role: "citizen"`, not
`moving`, not `loop` — so the five citizens parked at `[0,0]` in map data (Merrit included) don't
count, while `basics`/`fancypots`/`favors`/`secondhands` do.

**The front strip is symmetric.** The server rejects `|dx| <= front_width && |dy| <= front_clearance`
— above *and* below the other stand. The first version only checked south of it.

**First come, first served is the server's own rule.** Every open stand gets a placement `order`
that survives as long as it stays within `anchor_tolerance` (4px), and `blockers()` only counts
neighbours with an *earlier* order. So once we stand open on `homeLocation`, a newcomer parking on
top of us is their problem, and `claimStandSpot()` keeps the spot without looking at neighbours.
What it trusts instead is the server: `merrit_status` is pushed on stand-open and every 15s while
open, and `claimStandSpot()` also asks for one (`merrit_info`, 3s server rate limit) on parking. A
push received since we parked, at the spot, carrying `stand_close`/`stand_front`/`npc`/`area` means
someone really was there first (or our geometry is off), so the spot goes into
`rejectedStandSpots` and the nearest other free spot becomes the new `homeLocation`. Being the
incumbent is lost the moment the stand closes or we drift, so any trip away re-checks on return.

`homeLocation` is a `let` and *is* the claimed spot — crafting calls that pass it follow along.
`moveHome`'s arrival check is `anchor_tolerance` centre-to-centre, not the old 24px box `distance`:
a re-picked spot can be closer than 24px, and holding needs us within 4px anyway. That relies on
`advanceSmartMove`'s `exact: true` appending a literal `move` (strategic_smart_move.21.js).

**Xyn's reach and a full square (2026-09-26).** Without a computer, `exchange` needs the merchant
within `B.sell_dist` (400, server-only) of `G.maps.main.exchange` — Xyn at (-25, -478), which only the
top strip of Merrit's north area (y ≈ -120..-80) reaches. `findStandSpot()` therefore ranks every
spot in Xyn's reach (380 centre-to-centre, the server's box distance is never longer) ahead of any
other; with a computer it is plain nearest. An out-of-reach exchange just fails and retries, so
nothing else guards it. A held spot is kept even when a better-ranked one frees up — first come
first served is worth more than the reach. When nothing is free the old `homeLocation` stays (the
stand still sells, Merrit just won't come) and the scan backs off to every 5s; refusals expire
after 10 minutes, since the stand that was first eventually leaves.

**The parcel hold (2026-09-26).** `merrit_status` carries `{code: "cooldown", remaining_ms}` while
the account's hourly cooldown runs, and the server pushes a fresh one the moment a parcel lands, so
`parcelCooldownEndsAt` is kept from those pushes (plus one `merrit_info` request at load, since the
server only learns the account's last parcel from the DB on request). `isAwaitingParcel()` opens
`settle_ms` + 1 min before the cooldown ends and blocks gnome, ent and scout (not events, mining or
fishing). It closes when the parcel resets the cooldown, or after `settle_ms` + 5 min spent actually
parked inside the window — counted from the later of parking and the window opening, since the
merchant may have been parked for most of the hour already.

**The hold outlives the cooldown (2026-12-06).** The server only adds the `cooldown` reason while
the account's next parcel is still ahead (`market_patron_runtime.js`), so the first push after it
runs out has none — while Merrit is still walking over. Zeroing `parcelCooldownEndsAt` on that push
ended the hold at the exact moment the parcel became due, and the 1s gnome poll left at once. A push
without `cooldown` now keeps the last ETA; the hold ends on the receipt's fresh cooldown, after the
parked grace, or at `parcelCooldownEndsAt + PARCEL_HOLD_GRACE` at the latest, so a stale ETA can't
re-hold every return home.

**The stand closes on the way to an event.** An open stand walks at speed 10, and the tick used to
skip `close_stand()` whenever `isFightingBoss` was set — which it is from the moment the event duty is
taken, so a stand open at home stayed open for the whole trip. It now stays open only while not
`smart.moving`/`isAdvanceSmartMoving`, i.e. for the short `move()`s of orbiting the boss.

`parent.character.merrit` is the authority when it still goes wrong — `.reasons[]` carries the
server's own codes (`area`, `closed`, `listing`, `inventory`, `warming`, `cooldown`, `npc`,
`stand_close`, `stand_front`, `unreachable`), refreshed by
`socket.emit("interaction", {type: "merrit_info"})`. A receipt also fires the CODE event
`character.on("merrit", ...)` with `{item: "marketparcel", quantity: 1, shells}`.

The parcel itself is an ordinary `e: 1` gem with no `quest` field, so it exchanges like `gem0` — from
a computer, no NPC trip — which is why its `EXCHANGE_QUEUE` entry needs no `npc`. Exchanging rolls
`G.drops.marketparcel`: mostly `scroll0`/`cscroll0`/`seashell`/`leather`, with `offeringp` at 0.4%
and five 0.022% Merrit exclusives (`duskweavehood`, `caravanbrigandine`, `mirrorsteelgauntlet`,
`ironheelboots`, `tollkeeperspike`).

## The anniversary visit is a ticket, not a boss (2026-09-07)

`server.status.anniversary` features one player per 30-minute round and hands everyone else a
five-minute `anniversary_visit` condition. Spending it is `use_skill("ikissyou", state.id)` within
`G.skills.ikissyou.range` (80) of them — no attack, no monster, so it can't be a `BOSS_CONFIGS` entry
or a target. Both hooks therefore commit *no target* — the fighter one owns the tick with
`return true` so nothing walks back to the farming spot behind it — and both are placed **last**:
any live boss outranks it, including one the merchant already committed to
(`getEventToJoin()` keeps `currentEventName` while it lives, which is what the merchant's guard
reads).

**The condition is the "have we kissed yet" flag.** The kiss consumes it, so `canAnniversaryVisit()`
is both the eligibility test and the done test — no separate bookkeeping, and nothing to reset
between rounds. It mirrors the client's `anniversary_can_visit()` field for field, and every one of
those fields earns its place: `ticket.round == state.round` stops a ticket carrying into the next
round, and `ticket.realm == \`${server.region} ${server.id}\`` (**with the space** — unlike
`getCurrentRealm()`'s `${region}${id}`) stops a hop from making a foreign ticket look spendable.
`state.available === false` means the host walked somewhere unreachable; the round's timer keeps
running, so the check is skip-this-tick, not give-up.

**The destination is a player, so it moves.** `state.x`/`state.y` is only where the round announced
them, and a pathfind plans against wherever they stood when it started — arriving is not the same as
being in range. So `visitAnniversaryPlayer` **holds until the kiss lands** rather than taking one
approach per tick: a single pass ends at the spot the host has just walked off, and the caller would
set off again from scratch next tick, forever. Each pass re-reads the entity and picks a half: off
screen, `advanceSmartMove` to the announced spot; on screen, the repo's `can_move_to` → `move` /
else pathfind idiom against the live `real_x`/`real_y`.

The loop needs no give-up timer of its own — the ticket is the timer, since `hasAnniversaryVisitToMake()`
heads every pass and goes false on a landed kiss, a five-minute expiry, and a host who steps out of
reach alike. What it does need is for **every branch to await**: standing inside
`ANNIVERSARY_SEARCH_RADIUS` of the announced spot with nobody in sight, and waiting out the 10s
`ikissyou` cooldown, both poll on `ANNIVERSARY_RETRY_MS` instead of re-pathing to a place we are
already standing. `character.rip` is the other exit: dying mid-chase would otherwise keep walking a
corpse. Note the cost of holding — a priest on a chase is not healing, which is the other reason
the hook sits behind every boss.

The `use_skill` call is not the confirmation — a rejected one just leaves the ticket standing and the
next tick retries. `is_on_cooldown("ikissyou")` (10s) is what stops a fast loop from spamming sends
into the window between the kiss and the condition clearing.

The merchant's `visitAnniversary` takes `DUTY.ERRAND` rather than `acquireEventDuty()`: the duty is
what makes `goMining`/`goFishing`/`moveHome` yield for the walk, while `DUTY.EVENT` would also swap
in the dartgun for a trip with nothing to shoot.

## One definition of a weak mob

The thresholds live in basic_function.7.js next to the other config (`HARMLESS_MOB_DAMAGE`,
`FORMIDABLE_MOB_DAMAGE`, `TRIVIAL_MOB_MAX_HP`, `SHOT_DAMAGE_MARGIN`); the predicates live in
strategic_fn.11.js. Three distinct questions were previously answered by ad-hoc arithmetic in the
ranger, priest, mage and gear code:

- `isDyingToOurShot(mob, multiplier)` — does it die to one shot of this scaling? The multiplier is
  what supershot (1.5) and splash (`explosion / 100`) pass in.
- `isHarmlessMob(mob)` — is it too puny to plan around at all (`1hp`, trivial max_hp, negligible dps)?
- `isWeakMob(mob, multiplier)` — a free target: dying to our shot, or already someone else's problem.

Note the damage thresholds are **dps**, not per-hit: `calculateDamage` multiplies by `frequency`.
Mixing in a per-hit number (the ranger's old `character.attack * 0.6`, still in basic_archer.3.js)
is comparing different units.

Weakness that is genuinely class-specific stays local: `MAGE_WEAK_MOB_TYPES` /
`WARRIOR_WEAK_MOB_TYPES` are named event mobs, not a computed property. The mage's pinkie swap no
longer guesses from `max_hp` either — it asks `canOneShotWithWeapon` with the pinkie actually
carried, the same question the ranger asks when picking a bow.

## Pull targets stay clumpiest-first (tried adds-first, 2026-10-01)

The mage/warrior/ranger pull sorts all go through `sortPullTargets` (strategic_fn.11.js): an
optional class-specific `first` comparator (mage: `cooperativeFirst`; ranger: cooperative, then
aggroed before harmless), then cluster count, hp, nearest. An experiment put a mixed pack's
adds (plantoid next to ent, wolf next to stompy, bat next to mvampire) first, healthiest hp% first,
so the splash would kill them together. Observed in play it cut party dps a lot and was reverted.
Two dead ends from it: a `max_hp` ratio cannot tell adds from unrelated small mobs someone else
aggroed (porcupines at the ent spot) or from summoned minions (plantoid is 1.5% of an ent,
nerfedmummy 0.001% of franky); a summoner's minions are listed in `G.monsters[mtype].spawns`.

## Damage taken amp: curse, mark, hex (`incomingDamageAmp`, 2026-12-06)

The server scales every hit, after defense, by `(100 + target.incdmgamp) / 100`, and a monster's
`incdmgamp` is the sum over its conditions (`cursed` +20, `hexed` +20, `marked` +10, stacking). The
client only sees `mob.s`, so `incomingDamageAmp` sums `G.conditions[name].incdmgamp`, and
`mitigation` multiplies it in. Every prediction built on it (`calculateDamage`, `getSwingKills`,
one-shot and overkill checks) counts it. That matters most for grow farming: without it a cursed
mob meant to be spared died a swing early. Splash scales the finished main hit, so it carries the
main target's amp, not the splashed mob's own. `sortPullTargets` prefers the most-amped mob only
after growth and overkill rank, so curse never overrides a grow decision.

## Grow spawn groups: who takes the killing blow (`growth_tracker.34.js`, 2026-10-18)

Spawn groups flagged `grow: true` in `G.maps[map].monsters` (plantoid, goo, bee, mummy, most farm
packs) follow two rules in the server's `remove_monster` / `new_monster` (adventureland_mongodb
`node/server.js`), with N the group's `count` and L its `live` counter, temps included:

- A death at L ≤ 2N/3 (L still counting the dying mob) respawns in **25 ms**; above that it waits
  the normal timer (`respawn * 1000 + 0–900 ms`).
- Any spawn that lands L ≤ N/2 adds **2 `temp` mobs**, re-checking per temp, until L > N/2.
  Temps never respawn and despawn when left alone long enough.

So the kill order decides the growth, not the damage spread: a permanent spawn killed above 2N/3 is
spent on its timer and grows nothing, a temp is free to kill, and a permanent killed at or below
2N/3 comes straight back with temps. For N = 4 the loop is temp, temp, permanent, and the group never
shrinks. Several permanents dying inside one 25 ms window (one AoE swing) drop L several steps
before any respawn lands, so the top-up recurses further: two at L = 2 of a plantoid group end at
L = 6 (4 temps) instead of 4. Same spawns per kill at N = 4, a bigger pack at once; for N ≥ 5 groups
(goo, porcupine, mummy) it is the only way they keep growing, since a single kill from their 2N/3
floor never reaches N/2. Two bots' projectiles almost never land in the same window, so only one
swing's main hit plus its splash counts.
Holding damage back to sync kills was ruled out: it costs dps (see the reverted adds-first sort above).

What the tracker has to infer, because the server does not send it:
- **Temp vs permanent.** `monster_to_client` drops `temp`. Ids come from one global counter and a
  respawn's temps are created synchronously right behind it, so a burst of `s.young` spawns with
  consecutive ids is one permanent up front plus temps; temps come in pairs, so an even burst holds a
  second permanent at the back (a later 25 ms respawn that no longer tops up).
- **Which group.** Desertland's two plantoid boxes overlap, and the farm spot sits in the overlap.
  A burst goes to the only boundary that holds it, else to the only candidate still missing a
  permanent (each group has exactly `count` of them, alive in view or due to respawn), else to the
  only candidate with a respawn due, else stays ungrouped. Each permanent's death books one
  expected respawn holding every window its L range allows (25 ms and/or timer), so the missing
  count stays exact when L is uncertain.
- Mobs already on screen when the script starts, or that walk into view, are ungrouped. Ungrouped
  mobs widen a group's L into a range, and an ungrouped mob is never ranked as a waste.

`growthKillRank` plays one swing out against those rules: the mobs it kills (the target, then its
splash victims within `intensity / 3.6`, ascending id, the order the server's monster loop
visits them), each group's deaths decrementing L before any respawn, then each instant respawn
through the recursive top-up (`spawnInto`). Rank 1 if any permanent would go on its timer, else
minus the temps spawned; `sortPullTargets` orders by it ahead of the cluster order, so a pair kill
(-4 at plantoid) beats a single growth kill (-2) beats a neutral swing (0) beats a waste (1).
Waste is checked against what may die (`hit × 1.35`) from the low end of L's range, growth against
what surely dies (`hit × 0.9`) from the high end, so uncertainty errs toward neither. The waste
check also widens the splash radius by 10 px: it is `blast / 3.6`, 10–20 px, and mobs shift that
much while the projectile flies. Crit is left out on purpose.

Ranking only the killing blow was not enough (2026-10-18 log: 7 of 8 permanent deaths wasted, all
splash): the highest-hp tiebreak spread damage over the clump and wore fresh permanents down first,
so every permanent sat low at L ≥ 3 and every swing's splash would waste one. `growthDamageRank`
steers the damage: at L > 2N/3 temps -1 and permanents +1, at L ≤ 2N/3 permanents -1. It sits
after the cluster count and replaces the hp tiebreak, so splash value still wins and the dps cost
is only in ties (the adds-first experiment above put its key ahead of the cluster and lost dps).
`noteGrowthOptions` stamps when the best target in reach still ranked 1, and a wasted kill by
this bot logs its cause: `no clean swing`, `mispredicted`, `normal strategy`, `cleave` or
`other bot`. "Dies" is
hp, minus in-flight damage, minus the burn left on it, read off `s.burned` (`ceil(intensity / 5)`
per tick × `floor(ms / G.conditions.burned.interval)` ticks, 210 ms); a burn our hit may light is
not predicted. Mobs doomed by hits in the air or by their burn are left out of L. The priest's
attack target is the lowest rank in its own order. A warrior-held mob (ent) bypasses the sort, so
when a swing at it ranks 1 (its splash would waste a plantoid) the warrior swings at the first
non-wasting aggroed mob in reach instead, still facing and holding the ent; with none, he keeps
hitting the ent. Cleave and poison deaths are not steered. Set `growthDebug = true` to log every farm-mob kill (with `hid`/`source`/
`splash` of the killing hit) and spawn burst.

## The zapper pulls farm mobs (`getZapTarget`, basic_priest.2.js, 2026-10-18)

Farm mobs (`isFarmMob`) sort first, so a pullable plantoid beats a damage zap on a mob already
fighting us. An unaggroed farm mob is pullable when its dps on `TANKER` (the priest himself when
`assignRoles` makes him the farm tank, else the warrior, whose taunt peels it off) plus the
party's average damage taken stays under the priest's heal × frequency. Before this a tanking
priest refused every non-trivial unaggroed mob, so plantoids (`aggro` 0.2, they rarely walk in on
their own) were never pulled. Other unaggroed mobs keep the old rules.

Between two aggroed mobs (2026-10-23), one that two zaps kill (`isZapKillable`, `ZAP_KILL_HITS`,
200 magical × our mitigation) comes first, so the zapper takes the last hit. Next comes a
cooperative mob (`cooperativeFirst`), since every hit on it earns points. After that, the old
order: higher hp share first, then the farther mob.

An aggroed mob is only zapped when it is on our party (`getAlliedNames`, 2026-12-20): the server
pays a kill to the mob's target, so a stranger's mob earns us nothing. Two exceptions
(`isStrangerMobWorthZapping`):
- Cooperative mobs and what they spawned (franky's nerfedmummies): `add_coop_points` goes by who
  dealt the damage, and damage on a spawn counts for its `master`.
- Crabx while crabxx is live, only when two zaps kill them. A shelled boss gives 1 point a hit
  whatever the damage, so the gain is dropping the shell sooner, not the points.

A tanking priest needs 75% mp to zap an aggroed mob for mere damage. A pull, or a mob two zaps kill
(2026-12-20), only needs the usual `ZAP_MIN_MP_RATIO` (50%).

Mid-trip the zapper takes `getEnRouteTarget("zapperzap")`, the attack's own trip rule: a mob
already on the party, else an untargeted one that is harmless or dying, keeps us within courage
and has no slowing or watchout ability. A hit only retargets a mob that has no target (server
`target_player` behind `!target.target`), so zapping one already on the party pulls nothing.

### Growth only pays when spawns are the bottleneck (`USE_GROWTH_TARGETING`, 2026-10-18)

earthiverse/adventureland-bots (`sortPriority`, source/base/sort.ts) models none of this: its
edge is not wasting swings (overkill below). Growth adds xp only while the party waits for mobs;
at plantoids (120k hp, 12 on aggro at once) the party is kill-limited, so a wasted permanent
costs nothing. `USE_GROWTH_TARGETING` (basic_function.7.js config) zeroes both growth ranks so an
hour off can be compared with an hour on; the tracker keeps logging either way, tagging wasted
kills `growth off`.

## Overkill: don't swing at what is already dead (`overkillRank`, strategic_fn.11.js, 2026-10-18)

From earthiverse's `sortPriority`: a mob that hits in the air or its burn will finish ranks last
(2), one they may finish at the top ±10% roll next (1), ahead of the cluster order in
`sortPullTargets` and as the priest's second key. `getHpAfterPending` (hp + in-flight damage − burn
left) is the shared estimate the growth tracker uses too. earthiverse's `preventOverkill` deletes
a target from the other bots' views when one bot can one-shot it; here every bot already sees the
others' projectiles through `action`, which covers the same ground a ping later.

## The mage's weapon pays for its own shots (`rankMageWeapons`, mage_strat.38.js, 2026-10-18)

The mage spends mp on his basic attack, and `great_staff` (gstaff, sparkstaff) adds +160
`mp_cost` per attack on top of the class's 5. Each weapon's dps is scaled by the share of its shots
the mp budget covers: `min(1, budget / (mp per shot × frequency))`, the budget being potion income
(best of mpot1/mpot0 per `use_mp` cooldown, else `regen_mp`) plus the mp above the magiport + blink
reserve spread over 10 s. With mpot1 in the bag the income alone is 250 mp/s, which covers a
blaster at ordinary attack speed, so it only bites when potions run out or speed buffs push the
drain past it.

The reserve is `mageMpReserve()`: a magiport plus `MAGE_RESERVED_BLINKS` (2) blinks, so
900 + 2 × 1600 = 4100 mp (2026-10-22, up from one blink). The weapon pick and `blasterAllowed`
both read it, so a swap to a hungrier weapon never eats into the mp for a second blink. The blink
casts themselves (smartMove, the cave Dark Mage hunt) still only check for one.

## Curse what the party is hitting (`getCurseTarget`, basic_priest.2.js, 2026-10-18)

Curse is +20% damage taken and −20% damage dealt, so it is worth the party dps on the mob plus the
mob's dps on whoever it is actually reaching (within `range + speed`). The old highest-hp sort
picked the mob nobody was damaging, often a straggler chasing someone at the edge of curse range.
The condition is `cursed`, not `curse`: the old `!mob.s.curse` filter never skipped a cursed mob.

**Splash goes through the main target (2026-11-07, user's catch).** `complete_attack` works out the
main hit once, `incdmgamp` included, and each splash is that number × the neighbour's defense
multiplier × `intensity / 100`. So a curse on the main target amps the whole splash, and a curse on a
mob caught only by the splash adds nothing. `curseValue` multiplies each attacker's dps by
`1 + splashShareAround`, which steers curse to the AoE pick. It reads that pick from `member.target`,
since `change_target` sends it to the server. Calling `sortPullTargets` here would rank with the priest's
own stats and range, and tag mobs and note growth options on his client. The server sends `explosion`
and `blast` only to their owner, so `characterStatus` publishes them. `CURSE_HP_THRESHOLD` still applies:
the amp ends when the main target dies, however many mobs stand around it.

## The exchange queue (`EXCHANGE_QUEUE`, merchant_exchange.23.js, 2026-09-28)

One queue and one `exchangeSomething`; the holiday turn-ins used to be a second list and function.

- **`keep` is held back from the bag total, not from each stack.** A pvp-marked (`^`, item `v`) stack
  can't merge with an unmarked one (`can_stack` only ignores the mark when asked, as the shipped
  `bank_store` does), so one marked gift made the bag `{1^, N}`. With "biggest stack ≥ quantity + keep",
  N stopped at 1, the pair still counted as queued, no stack reached 2 again, and every bank pull
  left another q:1 behind. Now a stack only needs `quantity`, and `canSpareExchange` checks
  `quantity + keep` against `getTotalQuantityOf`.
- **Smallest stack first** (`locateExchangeStack`), so the stack that can't merge is spent before the
  main one: `{1^, N}` ends as one stack of the kept amount.
- **Bank pulls only when the bag total is short.** `bank_retrieve` without a bag slot merges into
  the existing stack, so a pull never adds a slot for unmarked items.
- **`holidayNpc`: Jayson (ornament), Faith (mistletoe), Santa (candycane)** are walked to during
  `holidayseason` without a computer (2026-11-30: with one he walked to Faith for nothing); the rest of the year the same entries go to Xyn. `npc` (the
  quest items: seashell, leather, gemfragment) is walked to only without a computer. The server's
  `exchange` checks distance to `G.quests[def.quest]` when the item has a `quest`, else to Xyn
  (`G.maps.main.exchange`), and skips the check with a computer. The holiday tokens have no
  `quest`, so they never need their holiday npc; an `isExchangeOpen` gate that held them back out
  of season was removed (2026-10-30).
- **A walk takes `DUTY.ERRAND` and stays until `shouldKeepExchanging` fails** (nothing to spare,
  bag nearly full, `invJammed`, or a boss event to join). Exchanging once per trip let the tick's
  `moveHome()` walk him back after every exchange. `massexchange`/`massexchangepp` only shorten
  the next exchange, they never spend more than `quantity`.

## Levelled craft ingredients (`craftLevelTargets`, merchant_craft.18.js)

A `G.craft` recipe entry is `[quantity, name, level?]`. The third element was ignored: `craft()`
matched ingredients by name only and filtered bank slots to `!item.level`, so a recipe like
t2quiver's `[1, "alloyquiver", 5]` could never be satisfied — the `+5` was invisible on both sides
of the check.

Meanwhile `upgradeInv`/`compoundInv` have no notion of a wanted level. They push toward the highest
level they can reach and skip everything in `IGNORE`, which at the time swallowed all of `BUYABLE`,
so the two halves worked against each other: the ingredient the craft needed was either never lifted, or lifted
straight past the level the recipe pinned.

`craftLevelTargets` (`name -> { [level]: quantity }`) is the handshake between them. Keying by
level rather than holding one `{ level, quantity }` pair is load-bearing in two ways.

It keeps sibling recipes apart. `threadneedle` wants `blade +5`, `brinefang` wants `+7`, `wblade`
wants `+9`; a single pair taking the deepest of the three would strand threadneedle behind a climb it
never needed. Each level stands on its own, and `getCraftTargetLevel` (the deepest key) is what caps
the climb.

And it makes level 0 expressible, which is what protects the plain items. `[1, "staff"]` in the
pickaxe recipe registers `staff: { 0: 1 }`; add `gstaff` and it becomes `staff: { 0: 1, 8: 1 }` —
`countCraftStockNeeded` sums to two staves, `countSpareAtLevel` reserves the plain one, and the climb
buys and consumes the other. Reservations are why `upgradeInv` and `compoundInv` check
`countSpareAtLevel` before spending a copy: an item at a level someone is holding is not fuel.

`craft()` is the only writer:

- ingredient already on hand at that level → pull the exact-level copies from the bank, craft fires.
  The entry is deliberately *not* released: having reached the level, it becomes the reservation that
  stops a deeper climb of the same item from eating it;
- not on hand but reachable → the registration stands, and the craft fails *this tick* while the
  upgrade and compound routines do the climbing;
- not reachable → `releaseCraftLevel` drops that one level (siblings survive), craft fails for good.

`hasFlatIngredient` counts inventory at level 0 only, matching the filter the bank side always had.
The asymmetry it replaces was unreachable before targets existed — nothing was ever above `+0` while
`IGNORE` held — but with a climb in flight, an unfiltered count let `craft("pickaxe")` hand a
half-climbed `staff +5` to `auto_craft`.

Everything else reads the map: upgrade/compound bypass `IGNORE` for a targeted name, stop at
`target.level` instead of chasing max, and take priority over the ordinary lowest-level pick;
`retrievedBankItemToUpgrade` pulls targeted stock ahead of its count-based rotation and ignores
`KEEP_THRESHOLD` for it; a level-0 reservation alone never bypasses `IGNORE` (`isCraftTargeted` asks
for a level above 0) — it only withholds copies from being consumed; `bankStoreRoutine` won't ship a half-climbed ingredient back to the bank;
the `SALE_ABLE` sweep won't sell one (`shield` is both `BUYABLE` and `SALE_ABLE`, so a bought
target would otherwise be sold back the same tick).

### Reachability is measured in level-0 equivalents

`countCraftStock` weighs a compound item as `3 ** level`, because a compound eats three items per
level — one `+2` really is worth nine `+0`. Upgrades consume one item per attempt, so there every
copy counts as one. `countCraftStockNeeded` mirrors it. The subtraction of the two is the shortfall,
and the shortfall is what decides feasibility: covered by stock, or buyable within `MAX_CRAFT_BUY`
(27, i.e. a compound pyramid three levels deep), or the target is released.

This is why a deep compound target self-releases rather than draining gold: `3 ** 5 = 243` is past
the cap on the first check, before a single purchase.

Upgrades get no such pricing, deliberately. One owned copy is one attempt's worth whatever the target
level, so `wblade`'s `[1, "blade", 9]` stays feasible off a single vendor blade and the merchant
re-buys after every break. That is the intended trade: the scroll grade tracks the item's grade, not
its level, so a grade-0 blade climbs on `scroll0` the whole way and the retry costs ~1k gold a go.
What it does spend is upgrade tempo — targeted items outrank everything in `upgradeInv`, so a deep
climb starves ordinary upgrading until the craft lands or the target is released.

Counting deliberately reads `bankCache` directly (`forEachOwnedItem`) instead of going through
`getItemBankSlots`, whose rare-grade filter drops grade >= 2 items whenever gold is under
`IGNORE_RARE_GOLD_THRESHOLD`. `worldrootcrook`'s `harbringer +8` is exactly that case: the filter
would hide the finished ingredient sitting in the bank, and the merchant would register a target and
start climbing a second one. `getItemBankSlots` grew an `includeRare` flag for the target paths that
still use it.

### `craftQuantity` is a ceiling, not a demand (`getCoveredCraftQuantity`, 2026-08-25)

The call sites size a batch off free inventory space — `craft("firestars", character.esize - 6, …)`
— meaning *at most this many*, so the merchant can't craft itself out of slots. The ingredient
check reads it as a demand instead: it asks for `quantity * craftQuantity` of everything and is
all-or-nothing. Two throwing stars and a batch of six therefore crafted **nothing**, silently,
rather than the two that were possible — the more free space the merchant had, the less it could
craft.

`craft()` now clamps the batch to `getCoveredCraftQuantity` before the checks run: the floor of
owned-over-required across the recipe's flat ingredients. Buyable entries are skipped (a vendor
tops those up, bounded by `MAX_CRAFT_BUY`), and so are levelled ones — registering a target for an
ingredient we *don't* have yet is exactly what starts the climb, so letting one bound the batch
would stall it. For the same reason a covered quantity of 0 leaves `craftQuantity` alone and falls
through to the old path: the checks still run, the climbs still register, the craft still fails
this tick.

Counting goes through `countItemsAtLevel` (inventory + `bankCache`, no rare filter), and
`hasFlatIngredient`'s bank count now passes `includeRare` to match. The two must agree — a clamp
that sees a rare bank ingredient while the check that follows it does not would arrive at a batch
size the craft then refuses. The reasoning is the one already recorded above for
`forEachOwnedItem`: an ingredient we own is stock, not loot to be shielded while gold is low.

`craftQuantity < 1` replaced `!craftQuantity` as the guard. A merchant with fewer free slots than
the offset passes a negative batch, which slipped past the falsy check, ran the whole ingredient
machinery — registering targets, buying base items — and then crafted zero times through a `for`
loop that never entered.

### Vendor gear became upgradable once reservations existed (2026-09-08)

`IGNORE` used to spread all of `BUYABLE` into itself, so the four gates reading it — the
`itemsHighestLevel` scan, `findAndUpgrade`, `findAndCompound`, and `bankStoreRoutine`'s
`shouldIgnore` — treated vendor gear as untouchable. That was right while nothing reserved a plain
copy: an upgrade could eat the staff `craft("pickaxe")` needed.

`craftLevelTargets` removed the hazard. The only `buy()` of a `BUYABLE` id is inside `craft()`
(`vendorBuy`/`targetBuy`), and both paths call `requestCraftLevel` first, so `countSpareAtLevel`
already withholds every copy a recipe holds. There is no path by which the merchant buys shop stock
and then feeds it to its own upgrade rotation.

What made it worth changing is `weaponbox`/`armorbox` in `EXCHANGE_QUEUE`: they print vendor gear
faster than anything consumed it, and `shouldIgnore` blocked the *store* path too, so the pile had
nowhere to go but the merchant's bag. Removing the spread hands them to the ordinary machinery —
`KEEP_THRESHOLD` already carries type-level entries (`helmet`/`pants`/`gloves`/`shoes` 3,
`weapon`/`shield` 2) that only resolve once `itemsHighestLevel` tracks the name.

Two guards had to move with it:

- `shield` is now pinned explicitly under "avoid upgrading for selling". It was `IGNORE`d only
  through `BUYABLE`, and it is `SALE_ABLE` — unpinned, `upgradeInv` would climb it past the sweep's
  `level <= 2` cutoff and it would never sell.
- `isRareItem` in `findAndUpgrade` excludes `BUYABLE`. Vendor gear is grade 0, so `level >= 6` alone
  would have qualified it for a primling — the scarcest upgrade resource spent on something
  re-bought for a few hundred gold.

`staff` keeps its own `IGNORE` line, so weaponbox staves are still skipped; `gstaff`'s `staff +8`
climb reaches them through `isCraftTargeted` as before.

### Sorting must not run between picking a slot and spending it (`inventoryLock`)

`upgradeInv` picks `itemIndex` from a scan, then awaits `ensureScroll` (which can retrieve from
the bank or `buy`) and `ensureOffering`, and only then calls `upgrade(itemIndex, ...)`.
`compoundInv` has the same gap between `findCompoundSet` and `compound(...)`. Meanwhile `sortInv`
issues real `swap()` calls that permute slots, and it is dispatched from the same unlocked 750ms
tick — so it can start during those awaits and move the item out from under the pending call.

The rejection is mostly silent rather than destructive: the server revalidates item details and
answers `mismatch` or `no_item` (see the `upgrade` contract), and both call sites end in
`.catch(() => {})`. So the observable symptom was upgrade/compound throughput quietly stalling,
with nothing in the logs.

The guard is a reader/writer lock in one number (basic_function_trips.46.js, 2026-09-28; it used to be
the `isSortingInventory` flag plus the `pendingItemMutations` count):

- `inventoryLock` is `-1` while `sortInv` swaps, `n` while `n` routines hold slots they picked,
  `0` when free. `lockInventory("sort")` only takes a free lock; `lockInventory("mutate")` takes
  anything but a sort. Each pairs with `unlockInventory(kind)` in a `finally`.
- Holders: `upgradeInv`/`compoundInv` (around `findAndUpgrade`/`findAndCompound`) and
  `stackBank`. Read-only checks (`sellMarkedItems` in the tick, `dismantleSomething`, the wait at
  the top of `stackBank`) use `isInventorySorting()`.
- The sort has to wait for mutations *and* mutations for the sort: the dangerous window is
  `sortInv` starting *after* the slots were picked, not only a sort already running.

**Shared, not exclusive, for mutations.** Compound and upgrade run concurrently by design — they
run on their own loops (`merchantUpgrade`, `compoundInv`), and they never contend for the same
item because an item is either compoundable or upgradeable, not both. An exclusive lock would have
serialised them for no reason.

The bodies had to be split into separate `findAnd*` functions so the `try/finally` wraps every
exit from a loop full of `continue`/`break`/`return`, and the inner `return await` is load-bearing
— returning the promise unawaited would release the lock before the mutation settled.

### Targeted climbs never burn a primling

`isRareItem` is forced false for a targeted item in both `upgradeInv` and `compoundInv`. A break on
the way to a craft ingredient costs one more base item — which the next tick re-buys or re-registers
— whereas an offering spent to protect it is gone either way. The same reasoning suppresses the
post-upgrade `storeToBankFloor`: a targeted item mid-climb belongs in the inventory, and its
`itemsHighestLevel` entry is often absent (it was `IGNORE`d until the target existed), which would
have made `e.level >= (highest ?? 0) - 1` true for every single level.

### `KEEP_THRESHOLD` is not a rare-item rule (`compoundInv`, debugged 2026-09-07)

Symptom: `cloverstud: 16` in `KEEP_THRESHOLD`, an empty bank, five `+0` studs in the bag — and the
merchant compounded three of them. `compoundInv` hung its threshold check off `isRareItem`, which is
`item.level >= grades[0]`; `cloverstud` grades are `[1,5,6,7]`, so a `+0` copy is grade 0 and the
whole check was skipped. Every compoundable is grade 0 at `+0`, so the tail was only ever protected
once a pile had already climbed a level — the opposite of what a keep threshold is for.

`isRareItem` answers "is this worth a primling", nothing more, and it is *also* forced false for a
targeted climb. Gating the threshold on it therefore conflated three questions. The check now keys
off `!targeted`, matching `upgradeInv`'s gate, which never had the rare condition.

The `+ 3` is the difference from the upgrade side: an upgrade risks one copy, a compound spends
three for one, so the pile has to clear the threshold *by a set* or the compound lands under it.
(The old `getKeepThreshold(itemName) + 3 ?? 5` fallback was dead — `+` binds tighter than `??`, and
`getKeepThreshold` already defaults to 2.)

### The keep gate counts copies at or above the level (`canSpareUpgrade`, 2026-10-30)

The gate used to key off `itemsHighestLevel`: any copy below the line's highest level always
climbed, and only copies *at* the highest needed `quantity > keep`. One `+9` pouchbow in the bank
then dragged every new batch toward `+9`, whatever its size. Now a copy at level L upgrades only
while more than `keep` copies of the line (bag and bank, `countKeyAtOrAbove`) sit at L or above,
and a compound set needs `keep + 3` (`canSpareCompound`). A batch climbs one level at a time from
the bottom (`findAndUpgrade` already takes the lowest copy, and pulls take the lowest bank copies
past the top `keep`), stopping once its survivors fall to `keep`. A pile with no outlier behaves
as before. `bankStoreRoutine` stores a bag copy the gate blocks instead of holding it as fodder;
targeted craft climbs skip the gate as before.

### The store pass keeps workable top copies (`bankStoreRoutine`, debugged 2026-11-20)

Symptom: 19 `vattire` at `+4` in the bank, keep 6, never upgraded; the pull fetched them and the
next store pass put them straight back. Two clauses stored any equipable regardless of work:
`isRare` (vattire grades are `[0,0,9,10]`, so every copy is grade 2 from `+0`) and `isHighLevel`
(level >= the line's highest - 1, which is every copy of a flat pile). So a line whose copies all
sat at its top level could never climb. Now an equipable is stored only when `forced` or
`!isWorkable`; `isWorkable` goes through `canSpareUpgrade`/`canSpareCompound`, so the best `keep`
copies are still protected. Rare non-equipables still store as before. `lastRetrieved` still
returns a pull on the next visit, so a pulled copy gets one bank-loop interval to be worked.

### `map` before `every`

`craft()` builds `isEnoughIngredients` with `.map(...).every(Boolean)` rather than `.every(...)`.
A short-circuit at the first unsatisfied ingredient would skip the level check on every later one,
so their targets would never be registered and their climb would never start.

### Reserved copies are pulled by the bank visit (`selectReservedPull`, debugged 2026-11-17)

`craft()` queues its bank ingredients (`fromBank`) and pulls them with
`retrieveBankItem(…, { travel: false })`. That only fires when the merchant stands on the right
floor *and* holds no duty, and it is only in the bank while `bankLoop` or the jam store holds
`DUTY.ERRAND`. So a ready craft was fed only by luck, typically the tick right after a visit that
ended on the ingredient's floor. Meanwhile the reservation held its other ingredients in the bag
indefinitely. Seen as fire essence never banked while a +0 throwing star sat in the bank for
`firestars`.

`bankLoop`'s targeted pull used to take only copies *below* `getCraftTargetLevel`. That's climb
fodder, which pulls nothing for a level-0 reservation and never pulls the finished copy of a
levelled one. `selectReservedPull` now pulls, for every reserved level, the exact-level copies the
bag lacks, ahead of the climb fodder. A plain `<=` comparison was considered and rejected for two
reasons:
- it caps nothing, so every visit pulls every copy at the level and the next store pass banks
  the surplus again;
- for compound items the targeted list goes through `filterCompoundableSets`, which drops a lone
  reserved copy because it isn't a set of 3.

On the store side, `getCraftReservedIndices` keeps exactly the reserved count per level in the bag,
over `STORE_ABLE` and forced stores (`throwingstars` is `STORE_ABLE`, so a pulled star used to go
straight back).

## A generated map reaches G after the graph was built (`refreshPathfinderFor`, 2026-09-21)

`ALPathfinder.prepare` is all-or-nothing — there is no per-map add — and it is called once at load,
long before a cave run conjures `zone_<run>_<floor>`. Nothing in the graph describes that map, so
every `getPath` into it returns null, `smartMove` throws instantly, and the caller retries.

`preparePathfinder` therefore records `Object.keys(parent.G.geometry)` as `preparedMaps`, and
`pathfinderGetPath` calls `refreshPathfinderFor(character.map, toPosition.map)` before every query.
An unknown map rebuilds the graph once and is then recorded, whether or not the rebuild helped. The
rebuild is skipped unless `parent.G.geometry[map]` exists: a floor's map key lands in `G` before its
walls do, and preparing in that window would record a floor the graph cannot see, breaking it for the
rest of the run. Hooking the query rather than `smartMove` covers the spawn loop and the cave's path
cost sort too.

Note `prepare` takes `parent.G`, not the script's own `G` — under caracAL those are separate vm
realms, and only `parent.G` receives the map the server adds mid-run. `advance_smart_move.20.js` and
alpathfinder's README always did it this way; `strategic_smart_move.21.js` did not.

The cave strategy used to carry its own version of this, keyed on `character.in` and gating the walk
until the floor was prepared. It is gone: one mechanism in the move layer serves every caller.

### `clear()` belongs before `prepare()`, not after (2026-09-21)

`preparePathfinder` used to prepare, then clear, then add the cheat path. `clear()` drops the whole
graph, so that order threw away the graph it had just built, every time, for every map — not only
the generated floors where the symptom was first noticed. Measured against alpathfinder 0.6.0 and
real `G` (version 17139), six rebuilds in a row: `prepare` then `clear` gives `main -> cave = null`
each time, `clear` then `prepare` gives an eleven-node path each time.

Clearing first is also what drops a floor of a finished run. `prepare` adds and replaces, it never
removes, so a map that has left `G` stays in the graph until something clears it.

### Cheat paths go in before `prepare()`, and only one `prepare` per build (2026-09-24)

`prepare` bakes into the graph only the cheat paths that already exist when it runs. A cheat added
afterwards shows up in `canWalkPath` and in a `getPath` whose two ends sit on the cheat itself,
but the graph never learns the edge, so any real route that needs it returns null. Measured against
alpathfinder 0.4.7, 0.5.1 and 0.6.0 with real `G` (version 16846): with `clear -> prepare ->
addCheatPath`, `main -> winterland (737, 352)` is null and so is the route from winterland's own
spawn. With `clear -> addCheatPath -> prepare`, those paths have 13 and 5 nodes. `clear()` also
drops cheat paths, so `preparePathfinder` re-adds the winterland cheat on every rebuild, between
`clear` and `prepare`.

`advance_smart_move.20.js` used to call `prepare(parent.G)` a second time at load, straight after
the constructor in `strategic_smart_move.21.js` built the graph. Each character is its own forked
process with its own wasm instance, so this was never characters overwriting each other; it was one
process preparing twice. On 0.5.1 and 0.6.0, that second call (raw `parent.G`, no `clear`) turns
`cave (-190.5, -1176.5) -> cave (1244, -22.5)` from 13 nodes into null. That is the scout's failed
mvampire leg. The graph stayed broken until an unknown map triggered `refreshPathfinderFor`. 0.4.7
kept that path, which is why it only surfaced after the upgrade. The second `prepare` is gone:
`preparePathfinder` is the only builder.

### Walking through walls into winter_cove's pockets (`COVE_CROSSINGS`, 2026-12-23)

`winter_cove` has one door but 14 spawns, 13 of them in sealed pockets (~17% of the floor). The
server's `random_place` draws from every spawn's flood fill, and a harpy uses it twice: its first
spot (`random: true`) and an 8% `warp_on_hit`. Roaming never crosses walls. The rharpy does neither.
A harpy in a pocket had a null path from outside, and the party a null path back out without town.

The server has two checks on a walk through a wall:

- **`move` handler:** the reported position and the destination must be on `smap_data` cells below 2,
  else death and jail. Only sent moves are checked, so one uninterrupted move passes, and a `stop()`
  halfway does not. `guardCrossings` wraps `parent.move`, which every move and `stop()` goes through,
  and holds them until the crossing settles. This covers the icegolem river too.
- **`red_zone`:** each player tick (75ms or more) while moving adds `cell - 1`, decaying 1%. Past 60
  costs half the hp + 1000 and a violation. Slower means more ticks, hence the minimum speed on
  each crossing (red_zone at most 55 at 76ms ticks, data version 18327).

Three violations disconnect the character.

The crossings are earthiverse's (ALClient `Pathfinder.ts`). They stay out of alpathfinder's graph:
baked in, 8 of 30 ordinary cove routes went through walls, one with 5 crossings to save 23px.
`_getCrossingPath` runs only when there is no ordinary path, and keeps the summed minimum speeds
within ours. Below 84 speed some pockets stay out of reach (1, 5, 12 and 13 at 75).

### The kite only crosses the river for a boss (`useRiverCrossing`, 2026-12-25)

The icegolem parties have no warrior, so the priest tanks, and his pull (`targetToTaunt`) beats the
golem. A water spirit (`iceroamer`) in range across the river became his kite target; once it stepped
out of range, `smartMoveAroundWall` walked him over the cheat path, away from the team he heals.
The kite now passes `useRiverCrossing: !!target.cooperative`. The crossing is baked into the graph, so
`pathfinderGetPath` drops a path that takes it rather than planning around it: there is no other way
over. Cove crossings are unaffected, since leveled harpies are reached through this same kite.

### One malformed map traps the whole rebuild (2026-09-21)

`prepare` wants `name`, `doors` and `spawns` on every entry in `G.maps`. A map missing any of the
three aborts the call with a wasm `unreachable` trap that takes all 54 maps with it, not just the
offender. `npcs` is optional despite every stock map carrying it.

This is not hypothetical for a cave run. The client creates a `G.maps` entry for every floor of the
run out of `bundle.manifest`, carrying `definition` alone, and the server's own `cave_snapshot`
hedges with `(run.manifest?.[floor]?.definition.doors || [])` — so a manifest definition can arrive
without `doors`. `_pathfinderView` therefore hands `prepare` a shallow copy with the three fields
filled in, and leaves `parent.G` untouched. The stand-in for `spawns` is `[]` rather than a
fabricated point: alpathfinder floods its walkable region out from the spawns, so an invented
spawn would either sit in a wall or claim walkable ground that is not there. An empty one leaves the
stub unwalkable, which is correct — a manifest stub has no geometry, so `refreshPathfinderFor`
never prepares against it anyway, and arriving on that floor delivers a real definition.

What `prepare` reads is narrower than it looks: `version`, `maps`, `geometry`; per map `name`,
`doors`, `npcs`, `spawns`, `ignore` and `places`; per geometry `min_x`, `max_x`, `min_y`, `max_y`,
`x_lines`, `y_lines`. It never reads `tiles`, `placements`, `groups` or `animations` — which is why
the headless delivery emptying all four (`send_generated_maps`, for `no_graphics=1` sockets) costs
the graph nothing. That was the first suspect and it was the wrong one.

### Picking a destination: depth over farms (2026-09-21)

`getCaveDestination` used to fall back from the required objectives to *all* pending ones, and only
offered the down-door when nothing was pending at all. A floor's optional `farm` rooms therefore
outranked the stairs, and since the run is on a server clock (`visit.resume.remaining_ms`), a party
that cleared the required objectives would spend the rest of the run on roosts — the dumps confirm a
`0:shop` encounter objective stays `done: false` all run, so the pending list never empties. The door
now wins as soon as the required list empties; farms are what is left when there is no unlocked door.

Ordering within the shortlist is plain `distance`. A pathfinder-measured sort was tried and dropped:
it cost a `getPath` per candidate on a loop that idles at ~2ms, and the shortlist is three objectives
in one room-and-corridor floor, where the straight line ranks them the same way often enough.

### Objective rooms on the way get cleared (2026-10-29)

Away from the next required objective, the party used to hold: hit only awake mobs in reach and
keep walking, so a pending room the path crossed was left for a second trip, or for good if it was
optional. Now standing inside the bounds of any pending objective's room (`getPassingCaveObjective`,
by the objective's point, so it needs no room-id mapping) lifts the hold, and the walk's
`stopWatcher` (`isPassingCaveFight`) cuts the smart move as soon as that room has a mob to hit.
Once the room has nothing left to hit, the walk resumes toward the real destination.

This does not undo "depth over farms": a farm is never *chosen* as a destination over the stairs,
it only gets fought while we are standing in it. That stays bounded, because a farm has three packs
and a refused wave just means no target, so the walk moves on. Shops are excluded, since an
unsettled one waits up to `CAVE_SHOP_WAIT_MS` and is already a destination of its own. Escort walks
keep their own watcher and don't stop for rooms.

A walk stopped by its watcher rejects natively. The walk's two fallback `catch`es now return when
the watcher still holds, so a deliberate stop no longer logs "walk refused" and retries twice.

### A merchant room reports done only once it sells (checked against the server, 2026-10-11)

`cave_snapshot` (`node/logic/cave_of_many_dreams.js`) sends `done: !!r.stock?.sold` for any room
whose encounter kind is `merchant`, not the room's real `done`. Voting a shop open (`effect:
"inspect"`) runs `cave_complete` right away, so the room is finished server-side and can unlock
the stairs, but the objective keeps showing `done: false` until somebody buys the item. That is
also why `0:shop` never empties out of the pending list.

This becomes a stall when the merchant room is a *required* one (e46 "Is It Worth the Price?" on
0:1). `getCaveDestination` sends the party to the closest required objective, they arrive and stand
there, and the stairs never win. Before the fix, `gold_not_enough` didn't count as an attempt, so
all three characters re-sent `cave_buy` every `CAVE_BUY_RETRY_MS` until the run expired. Each
refusal also logs the client's harmless `Weird reject_deferred issue: interaction`: `cave_request`
waits on its own `request_id` and never registers a deferred.

A shop we can't afford, gave up on, skipped or bought from is now settled, and settling takes the
room out of the pending list by id, whatever the id looks like. A merchant room is never a reason to
stay on a floor. On floors 0–1 the authoritative "floor done" signal is the door: `locked` is
`!run.completed[floor]`, which goes true when every required room is really done.

### The realm guard was inert, and now names its realm outright (2026-09-21)

`isHomeRealm` used to read `typeof isAtHomeServer !== "function" || isAtHomeServer()`, so a client
that never loaded `server_hop_utilities.25.js` was "always home". That module only loads for a
character `enabled` in caracALconfig — which no fighter is — so the guard passed unconditionally for
exactly the characters it was written for, and a party sitting on a foreign realm would still walk to
Dorr and spend a visit there.

The check is now `CAVE_HOME_REALM`, a literal at the top of the file, against `server.region` +
`server.id`. Deriving it was the wrong shape: `HOME_SERVER` in slot 25 is a single global that is
unloaded for every fighter, and `CODE_SLOTS[].homeServer` (since removed) was a per-character roster
value that drifted from wherever the runner actually launches them — so both could disagree with the realm the daily is
on. One editable constant says which realm the cave belongs to. An unreadable `server` counts as away:
a run belongs to the realm holding it, so guessing wrong spends the daily on the wrong server.

**Superseded (2026-09-26):** `HOME_SERVER` and its helpers moved into slot 7's config, which every
fighter loads, so `isHomeRealm` now reads `isAtHomeServer()` and `CAVE_HOME_REALM` is gone — the
cave and the merchant's hopping share one home, which is what the user wants.

### The cave's people are monsters to the client

Its citizens — the one-item merchant among them — arrive in `parent.entities` as `type: "monster"`,
so `isCaveMobWorthHitting` excludes `entity.cave?.citizen` outright. `CAVE_MOBS_TO_LEAVE` cannot do
this job: it keys on `mtype`, and an encounter's cast is not a monster type.

### An ally we cannot damage stalls the run outright (2026-09-21)

Every cave monster carries `entity.cave.side`. The server treats `neutral` and `ally` as non-hostile
to players: `commence_attack` refuses the swing with `friendly_target`, and `cave_damage` returns 0
for anything that gets past it. An ally has `700 * scale * depth` hp and no way to lose it.

That is a deadlock, not waste. `getCaveTarget` returns the nearest hittable thing in the room, and
`walkToCaveDestination` only runs on the tick where there is no target — so an undamageable target
holds the strategy on that one tick forever. Helpers follow us between rooms (`cave_add_follower`),
so the room-bounds filter does not shake one off, and seven options across the encounter table hand
us one.

The old guard read the room's cast out of `character.cave.choice.scene` and matched `side ===
"neutral"` by id or name. It missed allies on both counts: the wrong side, and a scene that only
describes the room whose vote is open. `CAVE_SIDES_TO_LEAVE` reads the side off the entity instead,
which is live for every actor on the floor and needs no open choice.

`victim` is on that list for a different reason. The server does let us hurt one — it is the rescue
target, and killing it forfeits `cave_rescue`.

### A refused walk is a socket flood, not a no-op (debugged 2026-09-21)

`smartMove` with `useTown: false` and no path does its cleanup and throws, synchronously — and
`cleanUp` ends with `stop()`. The cave strategy caught the throw and re-issued on the next tick, and
that tick is ~2ms whenever there is nothing to attack (`getLoopInterval` floors at 1ms once attack is
off cooldown), so one unroutable objective became hundreds of `stop()` emits a second and the client
was dropped. Sessions 127 through 142 inside 60ms is what it looks like in the log.

So a refused walk now waits `CAVE_WALK_RETRY_MS` before the same destination is tried again, and the
refusal falls back to the native `smart_move`, whose pathing reads the generated floor even when
`ALPathfinder`'s graph of it comes back empty. The two per-call `console.warn`s in `smartMove` moved
behind `SMART_MOVE_CONFIG.LOOP_DEBUG`, since at that tick rate they were most of the log.

The graph coming back empty for a `zone_*` map is the open question underneath this — the fallback
makes the run survive it, it does not explain it.

### Cave mobs never report a target (checked against the server, 2026-09-27)

A cave actor's aggro lives in `zone_actor.prey`, which is never sent. `target_player` returns before
it assigns `monster.target` to any `zone_actor`, and `cave_spawn` sets `target = null`, so
`entity.target` is null for everything in a run. Anything keyed on it is blind in the cave:

- The Dark Mage shield. His pick is predictable: `cave_actor_tick` puts mages first, then the
  nearest, within 650. `raiseReflectionForDarkMage` shields whoever that is.
- The pass-through swing. `getCaveTargetInReach` now takes any mob in range whose camp is already
  awake. A camp wakes when a player is within 210 of it, or when it has taken damage, so a mob that
  meets either test costs nothing extra to hit.
- Still blind: `getTarget`'s mobs-hitting-party check, and the `mob.target` counts in
  `pull_strategy.13.js`.

### Watching the rogue means leaving his wolves alone

`cave_rogue_weapon` (Last Word) drops only if a `predator` lands the kill on a rare rogue who hasn't
betrayed the party. Voting `watch` and then clearing the pack forfeits it, so `getWatchedCaveRoom`
takes that room's predators off the list until he is down. When he dies, every remaining actor in
the room turns `enemy`, which puts them back on it.

`choice.scene[].slots` carries his blades, so the prize check no longer needs him in view.

### Moths pay without a lamp

`e47_0` gives 2 Amber without a lamp, and `cave_mothsteps` with one. It was being refused as if it
paid nothing, so the supply gate is gone. Options that really do need a supply declare it (`needs`)
and come back `unavailable`.

### Only the red chain's wolves are refused in e10 (checked against the server, 2026-09-30)

`CAVE_OPTIONS_TO_REFUSE` used to list every e10 option that spawns `cave_wolf`. The server
(`design/events.js`, `cave_of_many_dreams.js`) only makes `e10_0`'s wolves dangerous. It spawns 6
wolves set to level 100, with 50x wolf hp, 8x wolf attack, 1200 armor and 600 resistance.
`e10_1` is 2 ordinary cave wolves. `e10_3` is a 50/50 between a free `cave_parcel` and 4 ordinary
cave wolves. `e10_4` buys a sure parcel for 2,000 cave gold. Refusing both options offered meant no
vote, a 60s stall on the timer, and then the `leave` fallback, which completes the room with nothing.

The server offers the `offer: true` option (`e10_0`) plus one random affordable other, so at most one
of `e10_1`/`e10_3`/`e10_4` is ever on the table and the bot votes it.

### A zap at Dorr cancels the cave entry (checked against the server, 2026-10-01)

`open_generated_zone` runs `generated_admission` again after the 1.8s entry animation. It throws
`bring_party_to_keeper` if any member has `targets > 0`, is off `main`, is more than 160 from
Dorr (816, 1200), or cannot walk. Only the party freezes during the animation. Monsters on `main`
keep walking, so a mob the priest's zapper tagged at Dorr can reach the party inside that window. The
client then cancels the animation, which looks like a town squish back to Dorr. The failed entry
deletes its daily reservation, so the visit is not spent. `getZapTarget` now holds while
`isPreparingCave` is set outside the cave, and so does the warrior's `cleaveLoop`, which runs on
its own timer and kept tagging Dorr's mobs while the strategy chain sat waiting.

### The merchant leaves the party on its own (checked against the server, 2026-10-22)

The server's party `kick` fails with `cant_kick` when the kicker sits later in
`parties[leader]` (join order) than the one being kicked. The merchant is never shut down for
ping and does not hop, so it usually outlasts `partyMems[0]`'s last rejoin. The leader's kick
failed every time, `.catch(() => undefined)` hid it, and `enterCave` held on `entry held: outsiders`
forever. So any character outside `partyMems` now calls `leave_party()` itself while
`isCaveUnderway()` and its party holds a `partyMems` member. It reads the shared `caveGathering`/
`caveRun` keys, because the merchant never loads the cave strat. The leader's kick stays as a
fallback for outsiders who don't run this file.

### A stale resume opened a solo run (checked against the server, 2026-10-08)

Server-side `cave_enter` is one call for both cases (`open_generated_zone`, generated_maps.js): if
`generated_return_run` finds a run where this character is `disconnected`, not `left`, and the run is
neither closing nor expired, it rejoins alone (admission checks only that character). Otherwise it
**opens a fresh run with `generated_party(player)`**, whoever the server sees in the party right now.

`enterCave` skips the party checks when resuming, and the resume decision came from `cave_info`
cached for `CAVE_VISIT_TTL_MS`. Once the run ended, the leader's cache still said "resume": the first
attempt was really a fresh open refused with `bring_party_to_keeper`, and a later one, with the party
list empty, opened a run for the warrior alone. A resume now re-reads `cave_info` right before
`cave_enter` and drops to the fresh-entry path (party and Dorr checks) when the run is gone. A small
window remains between that read and the enter; the server offers no "resume only" call.

### The rogue is left by his side, never by name

`cave_rogue` used to be in `CAVE_MOBS_TO_LEAVE`. After a rescue he betrays the party half the time
(`rogue_betrayal`), turning `enemy` with attack frequency 8. `e07_2` also spawns one as a straight
fight. Leaving him alone by name meant taking those hits and never finishing the room. While he is a
`victim`, `CAVE_SIDES_TO_LEAVE` already keeps us off him, and that is the only case that needs it.

What each choice pays when he is not holding Last Word:

- `lure` / `save`: `cave_rescue` plus 3000 gold, or a betrayal fight that ends in `cave_parcel`.
- `watch` / `finish`: his cargo (a `cave_parcel` roll) and no gold.

So `CAVE_ROGUE_RESCUES` ranks `lure` first and `watch` last.

### The splash count was always zero in the cave (2026-09-27)

`mobsListAroundTarget` counted only mobs with a `target`, and `hasUntargetedMonsterAround` flagged
every mob without one. Cave mobs never have a `target`, so the mage always saw an "untargeted" mob
and returned 0, and the warrior counted nothing. Neither ever reached
`TARGET_TO_SWITCH_TO_BLASTER_WEAPON`, so both stayed on fire weapons under the pull strategy.

Both helpers now ask `isMonsterEngaged`. Outside the cave it still means `entity.target`. Inside, it
means the mob's camp is awake. The server wakes a whole room at once (`room.engaged`), so one mob
in the same `cave.room` that is wounded or within 210 of us counts for all of them.

Still target-blind in the cave: the warrior's agitate/taunt counts and fear check in
`pull_strategy.13.js`, and `getWarriorAmulet`'s "am I being targeted" test.

### Hunting the Dark Mage

He replaces one optional floor-2 encounter in 0.2% of runs. He hits for 100,000 every 4s, picks a
mage first (within 650), and dies only to his own spell reflected back. Reflection is the mage's
gear stat plus 20 while Reflective Shield is up (capped at 50). The shield lasts 5s on a 30s
cooldown.

A death costs nothing: Nera's `landing` option revives at the floor's doorway for free, and
`pickCaveOption` already picks it. So `huntCaveDarkMage` always tries:

1. Everyone but the mage stays 750 from him.
2. The mage waits at 680 for the shield, casts it on itself, and walks in to 200 to take a cast.
3. Once the shield is spent, it backs out to 750 until the next cooldown.

Whoever sees him writes his spot to `caveDarkMage` storage for the run. Reaching that spot without
seeing him clears it. Without our mage on the roster the hunt is skipped.

### An escort outlives its vote (debugged 2026-09-27)

The server keeps only the latest vote in `run.cave.vote`. The escort check used to read
`character.cave.choice.result`. So any vote after the escort vote (the shop, a revive, another
encounter) wiped it out, and the party stood in the escort's room with the ally beside them and the
stairs locked. That was the Edda stall.

`isEscortingToCaveStairs` now reads the entities instead: a live `ally` in an unfinished objective's
room, with nothing hostile left in that room, means walk to the stairs. The "nothing hostile" part
keeps it off a duel ally (rival still alive) and off a rescue ally (wolves still alive).

An escort also has to be paced. A following actor walks straight at the nearest player while the
line to them is clear. Otherwise the server asks a worker for a path and won't move her again until
it answers (`actor.working`). Once we outran Edda (88 vs her 70) around a corner, she stood still
500 from the stairs. So the stairs leg carries a `stopWatcher` that cancels the walk once she trails
by more than `CAVE_ESCORT_LEASH` (200). We wait while she is still walking, until she is within
`CAVE_ESCORT_CLOSE` (80). If she has stopped, we walk back to her.

The mage blinks when it is far out (typically back from the doorway after a death). Blink has no
range limit and snaps to the nearest safe spot, but landing runs `decay_s(player, 30000)`, which
cuts every active buff by 30s and would wipe the 5s shield. So `blinkToDarkMageRange` is only used
in the closing step, before any shield, and only while there is mp left for the shield after it
(1600 + 540). Ordinary cave walks don't blink at all (`useBlink: false`): magiport is refused in a
run, so a mage that blinks ahead just ends up fighting on its own.

### Leaving floor 2 (2026-09-27)

The old rule left only once every floor-2 objective was done, farms included. A farm's next wave
is refused once the run has spawned 512 monsters (`issued >= 512`) or has more than 52 actors, so
late in a run a farm can never finish. The party then circled it until the timer ran out.

`isCaveRunFinished` now requires the required rooms to be done, which is what rolls `cave_finish`
and its independent 0.1% `cave_finish_bonus` items. After that, once `limits.amber_spawned`
reaches `limits.amber` (36), only farms may remain. Below the cap the old everything-done rule
still applies. Amber reaches the purse only when its chest is opened, so the party walks to every
unopened chest on the floor before `cave_exit`. The exit also turns the purse's Amber into an item.

### A bank store onto an occupied slot swaps, it never merges (debugged 2026-09-27)

`bank_store(num, pack, slot)` onto a slot holding the same stackable item does not stack them:
the server swaps the two. The first stacking pass (`stackBank`, merchant_bank.17.js) stored each
split piece into its target's exact slot, and every "merge" pulled a 49-key `cryptkey` stack into
the bag and left the 1-key piece in its place. Nothing was lost, but the bank filled with 1-key
stacks and the bag with 49s.

Only a store without a slot (`pack_num` -1) merges, and it lands in the first stack of that pack
with room, which is not necessarily the stack you meant. So `buildStackDrain` targets the stack
the game will pick anyway: the lowest-slot partial stack in each pack, one piece per pack, sized to
that stack's room. A piece aimed anywhere else can take another piece's room and spill into an
empty slot, and the pass keeps re-running on it without ever settling.

The remainder of a split source still goes back by explicit slot: that slot is the one the source
was just pulled from, so it is empty and nothing gets swapped.

## Lucky upgrade slot (`merchant_lucky_slot_finder.30.js`, 2026-09-29)

The server gives every character one hidden bag slot, `player.p.item_num`, picked once with
`parseInt(Math.random() * 42)` on load (`node/server_functions.js`) and never sent to the client.
On a **uscroll** upgrade from that slot, 60% of the time the roll becomes
`max(rand/1e4, roll*0.975 - 0.012)` (`node/server.js`, the `"16 cheat"` block). That can never
exceed 0.963, and any roll under ~0.0123 collapses into [0, 0.0001). Offering-only and stat-scroll
upgrades never reach this code. Item grade only changes `probability`, never the roll, so every
uscroll upgrade on any item is valid data. That's why upgradeInv's upgrades count too. The
cyberland mainframe command `swap a b` moves the slot along with the swap.

**The roll leaks.** While an upgrade runs, the server writes the roll's four digits into the
placeholder's `p.nums` and emits `q_data` (`nums[0]` ten-thousandths ... `nums[3]` tenths).
Pass/fail would be useless here: a +0 helmet sits at 99.99999%.

**Why `getLeakSafeProduction` throttles mass production.** The digits go out from the instance
loop, which ticks every ≥75ms. They are checked against the remaining ms *before* the tick
subtracts, so the final tick must still sit under `0.3 × len` for the last digit. That holds with
margin at len ≥ 500ms. Massproductionpp (÷10, stacked on ÷2 → ÷20) makes cheap upgrades ~25–50ms,
and they finish without sending a single digit. So while hunting, upgradeInv only gets the
speedup that keeps len ≥ 500ms. Once the slot is settled it goes back to full "pp".

**Scoring.** Each roll is binned at 1e-4. The lucky/normal likelihood ratio is ~74.9 for bin 0,
~1.015 for bins below 9630, and 0.4 at 9630 and above. So a slot's tally only needs three counts
(attempts, zeros, highs). The posterior across the 42 slots uses a uniform prior, and the slot is
declared at `LUCKY_SLOT_CONFIDENCE` (99.99%). `found` is re-derived from the counts on every load,
never trusted from storage, so raising the confidence resumes probing on the next reload.

**Using it.** `upgradeInv` swaps its pick into the likeliest slot once that slot is at
`LUCKY_SLOT_USE_CONFIDENCE` (99%). That bar is lower than the probe's, so the boost starts
while probing still runs. Those upgrades are real rolls on that slot and feed its tally too.
`upgradeInLuckySlot` sends the `imove` and the upgrade together (`Promise.all`). Socket.io keeps
them in order, and the server's `imove` handler finishes the move before it reads the next
message. The upgrade is emitted directly, because `upgrade()` computes `clevel` from
`character.items[slot]`, which still holds the pre-swap item. That would get `upgrade_mismatch`,
or upgrade the wrong item if the levels happened to match. The scroll and offering are sent at
the slots they'll be in after the swap. The lucky move is skipped while `character.q.compound`
is set or the lucky slot holds a placeholder: `imove` refuses placeholders, and the upgrade would
then land on whatever is in that slot. `sortInv` puts the bag back afterwards.

**Both pause during an errand (fixed 2026-09-30).** `bankStoreRoutine` picks what to store by
bag index before it walks to the bank. `getStoreIndices` then silently drops any index whose
item name changed along the way. A probe swap every cycle, plus the `sortInv` that undoes it,
reshuffled the bag during the trip, and most of the stash quietly stayed in the bag. The probe
and the lucky move now stand down on any `bank*` map. There `sortInv` settles the bag back into
its sorted order, which is the order the store list was taken in. Upgrades can't happen inside
the bank anyway (`cant_in_bank`). Other errands (deliveries, exchange, scout) keep probing.

`sortInv` was the bigger half of the same bug, and older than the probe. `bankStoreRoutine` took
no lock, and nothing upgrades inside the bank, so `sortInv` ran every tick mid-routine. Each
store leaves a hole, and sorting sends holes to the end, so every later index shifted before the
next floor or the backward pass. A sort swap in flight during `storeAll`'s parallel
`bank_store(index)` calls could even store the wrong item. `bankStoreRoutine` now holds the
`"mutate"` lock for its whole run, like `stackBank`: it waits out a running sort, and the bag gets
sorted once afterwards. Probing always takes the least-rolled slot. Simulated, that finds it in ~11k rolls
median (~19k p90). Always probing the currently-likeliest slot would take ~1.7k, but that was not
the chosen policy.

**Probe item.** The helmet is the cheapest scroll0 vendor item (3.2k). It is in IGNORE so
upgradeInv and the bank store leave it alone. Gift helmets get used before buying. Each helmet
climbs until it breaks or reaches +4 (past that one attempt is 7s+), then it is sold. Once
settled, every unlocked helmet is sold.

## Bank purge keys off keep thresholds, not vendors (`isPurgeable`, 2026-10-06)

A bank audit found 1008 slots split roughly into 177 slots of dungeon keys, ~103 slots of named
weapon lines sitting at exactly their `KEEP_THRESHOLD`, and ~200 slots of boss-loot jewelry.
The last group was the flood: xscorpion and mrpumpkin drop amulets and jackos faster than they
leave, giving jacko 29, intamulet 26, stramulet 21, dexamulet 21 against keep thresholds of 3 and 2.

**Why nothing drained it.** Three exits, all shut. `isSaleableItem` requires `SALE_ABLE`
membership and none of those names are in it. `isPurgeable` asked whether an item was vendor gear
or in `PURGE_SETS`, so the bank-full sweep ran every cycle and sold nothing — boss loot is
neither. Compounding was the only exit, and it only reads `character.items`, so fodder reaches it
solely through `retrievedBankItemToUpgrade`, called just from `bankLoop`.

**A full bank frees two slots, not fifty.** `freeSlotsForUpgrading` runs at the end of `purgeBank`
while `isBankFull` and sells `PURGE_FREE_SLOTS` copies. `pickPurgeVictim` considers only lines over
`getKeepThreshold` plus a headroom from `PURGE_HEADROOM_STEPS` and never a line's top level, then ranks compoundable
lines ahead of upgrade-only ones, a tier of 4 or more ahead of a tier under 3, and the lowest level
first. A tier of exactly 3 is skipped — it is one compound away. `findPurgeVictims` decrements its
own tally between picks, so taking one from a tier of 4 leaves 3 and the second pick looks
elsewhere rather than breaking the set.

**The bag is the binding constraint, not the bank.** A merchant found with `esize` 1 (30 unlocked
items, 12 locked) could not compound at all: `retrievedBankItemToUpgrade` computes
`min(esize - RETRIEVE_FREE_SLOTS, RETRIEVE_MAX_SLOTS)` and bails on a budget of -7, and every
compoundable in the bag was a partial set, so `findAndCompound` skipped all of them. The bag
could not drain either, because a full bank makes `bankStoreRoutine` return at `!fitsSomewhere`.
That is a closed cycle: bank full → nothing stored → bag jammed → no pull → no compound → nothing
freed. `getPurgeSlotTarget` therefore scales the purge past `PURGE_FREE_SLOTS` to
`RETRIEVE_FREE_SLOTS + RETRIEVE_MAX_SLOTS - esize` whenever the bag is that tight, and `bankLoop`
runs `bankStoreRoutine` a second time when the purge freed anything — otherwise the room arrives
after the store pass has already given up and recovery costs an extra 185s cycle.

A bulk trim was built first and rejected. Keyed off a per-level ceiling it swallowed a whole tier,
which is where the fodder lives: jacko would have kept only L2 ×2, L3 ×2, L4 ×3, so only one
compound could ever fire again. Refusing any tier that can form a set inverts the problem instead —
it protects the 12 cheap copies and sells the scarce +2s and +3s. One slot at a time sidesteps
both, and lets compounding (3 for 1, so 2 slots per success) do the actual draining.

The purge sells through its own `sell()` rather than `shouldSellItem`, so it cannot touch the
fodder `retrievedBankItemToUpgrade` just pulled into the bag, and the 750ms tick's
`sellMarkedItems` stays limited to `SALE_ABLE`. `isPurgeable` is therefore back to its original
vendor-gear meaning.

**Why the per-item retrieve cap went away.** `RETRIEVE_MAX_PER_ITEM` was 6, which is two compound
sets. `filterCompoundableSets` needs three copies at the *same* level, so six slots spread across
levels 0/1/2 often formed one set or none — the cap was costing sets, not just volume. With the
budget free to go to one line, the `isBankFull` ×10 score already aims it at the worst offender,
and `getRetrieveFreshness` (×3 untouched, ×1 just-pulled) plus `retrieveBackoff` rotate lines
between visits, so one line cannot capture the budget permanently.

**Why the loop waits on an idle bag.** `bankLoop`'s 185s delay meant a merchant that burned
through its pull in 40s idled for two minutes. `scheduleNextBankRun` keeps 185s as a ceiling but
polls `hasBagUpgradeWork` every 5s and goes early once the bag has nothing left to upgrade,
floored at `BANK_MIN_DELAY` so the 15s error backoff is not short-circuited into a tight loop.
Event fights still hold banking off: the `takeDuty(DUTY.ERRAND)` gate is unchanged, so an early
wake during a fight just retries in 5s.

**Ponty must not buy what the purge sells.** `secondhandsHandler` guarded only on `SALE_ABLE`,
which knew nothing about the ceilings. `jacko` is in `ITEM_NEEDED` with no level filter and is a
purge line at ceiling 1, so Ponty would have bought a level-0 jacko every 12s and the tick would
have sold it to an NPC below Ponty's price — a standing gold leak. The guard is now
`shouldSellItem`, which covers both paths at once, wrapped so an unreadable entry fails closed
(left alone, not bought). `dexearring`, `strring` and `intring` are also in `ITEM_NEEDED` and sit
just under their caps, so they would join the leak after one more flood.

**The purge skips rares and achievement copies.** `isPurgeCandidate` rejects `item.ach` and
`item_grade >= 2`. A ceiling never reaches a line's top level, so grade stays 0 in practice, but
`acc`/`ach` copies carry no `p` and so were not otherwise exempt — selling one is unrecoverable.

**A pvp-marked stack merges with nothing.** `isStackMergeable` screened `l`, `p`, `b`, `v` and
`data` but not `m`, the mark naming whoever dropped it. A merchant was found with
`anniversarygift` and `candy1` each in two slots — one marked, one not — and `whiteegg` sitting as
1999 + 2000 in the bank, both far under the 9999 cap. Three paths read the predicate, so all three
lied: `getPartialStacks` kept picking a marked stack as a drain target, so `runStackDrains` made
no progress and the `STACK_MAX_ROUNDS` loop broke out before the merges that *would* have worked;
and `getFloorCapacity` counted a marked stack's headroom as free room, which `pickStorableIndices`
spent, which fed the `fitsSomewhere` check that decides whether the merchant travels at all.
`pickStorableIndices` also needed it on the source side — a marked bag item cannot merge into an
unmarked bank stack, so it may only take an empty slot and must not advertise its own leftover
room afterwards.

**A pull completes the bag's sets, it does not fetch fresh ones.** `filterCompoundableSets` grouped
only the *bank* copies and took whole multiples of 3, so a bag holding two `intamulet` +0 could
never ask for the single copy that finishes the set — and the trailing
`slice(0, floor(esize / 3) * 3)` rounded a one-item pull down to nothing. It now adds
`countInventoryAtLevel` per level and takes `sets * 3 - inBag`, so two in the bag pull one, and the
tail clamps to `inventoryEmptySlots` directly. Stranded singles of merchant gear (`dexring`,
`dexearring` at +0) were the same bug: the fodder path has no merchant-gear exclusion, so it pulled
them and then could not finish the set. `retrieveMerchantGear` itself is not involved — it skips
anything already carried.

`RETRIEVE_MIN_SLOTS` exists because `min(esize - RETRIEVE_FREE_SLOTS, RETRIEVE_MAX_SLOTS)` went
negative below 9 free slots, so a tight bag pulled nothing at all and its partial sets stayed one
copy short forever. Below the reserve a pull now gets `min(esize - 1, 3)` instead of a negative
budget.

**The headroom has to escalate or a full bank wedges.** A fixed `PURGE_SURPLUS_HEADROOM` of 9 is
additive per line, so once the few big offenders were trimmed, every remaining line sat under its
own cap (`strbelt` 11 of 11, `intbelt` 11 of 11, `gphelmet` 17 of 21, `glolipop` 20 of 21) and
`findPurgeVictims` returned nothing — with the bank 100% full and the bag at 0 free. The merchant
then parked on a bank floor holding `DUTY.ERRAND`, which also blocked `merchantAttackLoop` from
taking `DUTY.EVENT` for a live boss. `PURGE_HEADROOM_STEPS` retries at 9, then 3, then 0, stopping
at the first step that yields a victim, so the trim stays gentle until gentle stops working.

**`isBankFull` is a threshold, not literal zero.** `floors.every(getFloorCapacity(floor).empty === 0)`
demanded every floor be at exactly zero, so four stray `null` slots in ~1000 (`items3`, `items7` x2,
`items16`) held it `false` forever. That switched off the whole surplus path — `shouldSellItem` drops
its `isPurgeable` branch and `purgeBank` returns before `freeSlotsForUpgrading` — while the bag sat at
42/42 with 12 locked items and `retrievedBankItemToUpgrade` could not pull a thing. The old assignment
also lived inside the `!fitsSomewhere` branch, and `getFloorCapacity` counts stack room, so one
mergeable partial stack anywhere (an `anniversarygift q:1`) kept it from ever being evaluated.
`countSharedEmptySlots` now counts only the packs a store or purge pass can actually use —
`forEachBankSlot` without `includePersonal`, so `items23` is excluded (as `getFloorCapacity` now
does too) — and `BANK_FULL_SLACK` is checked on every run.

**Every store names its pack.** `bank_store(index)` with no pack lets the *client* pick one: the
first pack on the floor holding a stack it can merge into, else the first with an empty slot, read
from `character.bank` as it stands. `storeAll` fires the whole batch at once, so every call sees
the same bank and picks the same pack; the server then answers `storage_full` for everything past
that pack's few empty slots. It went unnoticed while batches were small — a mixed bag rarely
needs more than one pack's spare slots. Turning on the `pouchbow` craft made `smoke` (stack 100) a
craft ingredient, so the bag piled up 12 full stacks; once they were freed for storing, 11 of them
in one batch overflowed the one pack they all picked, were stranded, and latched
`isBankTight` with 59 shared slots free. `getFloorCapacity` therefore tracks empty slots and
stack room per pack, and `pickStorableIndices` hands back `[index, pack]` so the server spreads
the batch exactly as the plan did. The server merges into the first stack it can in the named
pack, so planning room per stack within a pack only has to be right in total.

**A stacked craft ingredient keeps only what the craft reserves.** `isBagSupply` held every copy of
any craft ingredient in the bag. For a flat, stacked one that is a whole bag of `smoke` against a
recipe needing one per craft. `getCraftSurplusIndices` keeps the biggest stacks until they cover
`getCraftReserved(name, 0)`, at least one, and frees the rest for storing.

**The purge needs a bag copy before it can touch the bank.** `freeSlotsForUpgrading` skips every bank
victim while `isInvFull(0)`, because a retrieve has nowhere to land. Victims sort bag-first, so one
bag copy unjams the rest one retrieve-sell at a time — but `findPurgeVictims` stops at the first
headroom step that yields anything, and that step can yield bank copies only. `freed` stayed 0 and
the bank never opened. A full bag now gets a `bagOnly` pick at headroom 0 prepended, which reuses the
same keep-threshold, not-top-level and tier-of-3 guards rather than inventing a looser rule.

**A short compound pull is pure churn.** `take()` re-sliced `selectRetrievableItems` to `budget` after
`filterCompoundableSets` had already aligned the pull to whole sets, and `filterCompoundableSets`
ended on its own `slice(0, inventoryEmptySlots)`. Either cut could leave 2 of a 3-set in the bag,
which `runBankStoreRoutine` then classifies as not-fodder (`countInventoryAtLevel < 3`) and stashes
straight back — a bank trip that fills the bag, stashes it and achieves nothing. Trimming by 3 instead
keeps `inBag + take` a multiple of 3, so a tight budget pulls a smaller whole set or nothing;
`selectRetrievableItems` now owns the clamp for both kinds and `take()` does not re-slice.

`RETRIEVE_SCROLL_SLOTS` exists because the scrolls were appended to `picked` after the budget was
spent, never charged against it. On the `RETRIEVE_MIN_SLOTS` path that left one free slot for up to
five scroll names, so the extras failed to retrieve and the pulled items had nothing to burn. The
budget is now computed off `esize - RETRIEVE_SCROLL_SLOTS`, and the scroll list clamps to the space
`picked` actually left — the reserve is the policy, the clamp is the guarantee.

**The gentle valve has to run off the tick, not off `bankLoop`.** `freeSlotsForUpgrading` is the only
thing that sells a copy so upgrading can proceed, and it is reachable solely through `purgeBank`,
which `bankLoop` calls at most every `BANK_LOOP_DELAY` while holding `DUTY.ERRAND`. Between those
visits a bag at 0 free fails every 750ms tick silently: `ensureScroll` begins with
`retrieveBankItem(scrollType)`, which needs a free slot and gets none, then returns at "a stashed
stack is fetched on the next try" because the stack is still in the bank — so it never reaches the
`no slot to buy` log and the console shows nothing at all. `freeBagSlotForWork` sells one surplus
bag copy from the tick instead, gated on `isInvFull(RETRIEVE_SCROLL_SLOTS)` and `hasBagUpgradeWork`
so it only fires when there is work the bag has no room to do. It self-limits: three sales take
`esize` past the gate.

Selection was never the problem. A bag `intamulet` +0 ranks 0, the best rank `pickPurgeVictim` can
give — bag copy, compoundable, tier of 4 (`items9`, `items12`, `items21`, bag), lowest level, and
`amulet`'s threshold of 2 is far under the line's ~17 copies. It sat unsold because `purgeBank`
returns before `freeSlotsForUpgrading` unless `isBankFull`, and four stray `null` slots held that
`false`.

**A budget cut at the wrong end pulls the wrong level.** `filterCompoundableSets` ended on
`result.slice(0, inventoryEmptySlots)` and `take()` re-sliced to `budget` on top. `for...in` over
numeric keys walks ascending, so level 0's whole `take` entered `result` first and the trailing cut
kept those and dropped the higher tier — a bag holding one amulet +1 got two amulets +0, which need
a third and so could never compound, and `runBankStoreRoutine` stashed them back next pass. Trimming
by 3 inside the per-level loop keeps `inBag + take` a multiple of 3 and lets a level that does not
fit be skipped rather than truncated.

**Set accounting has to be keyed, not named.** `countInventoryAtLevel` matches on `name` alone, but
`findCompoundSet` and `findAndCompound` work per `getItemKey`, so a titled bag copy (`glolipop` +3
`p:"shiny"`) inflated the plain line's `inBag`, the pull came one copy short, and the partial set was
stashed back — the same churn from the other direction. `runBankStoreRoutine`'s fodder test had it
too, and worse: it counted plain + titled as three and kept all of them in the bag for a compound
that can never fire. Both now use `countBagKeyAtLevel`. `countInventoryAtLevel` stays name-based for
`craft()`, where a recipe does not care about titles. `groupItemsByLevel` also keyed on `item.level`
raw, so a copy with no level field (`oxhelmet`) landed under `"undefined"` and `Number(level)` came
back `NaN`, zeroing its `inBag`.

**Titled compoundables join the plain line (2026-11-15).** A compound or craft result inherits the
title (`p`) of any titled ingredient, so a shiny ring or earring tracked as its own `name#shiny` line
just waited for two more shinies that rarely came. `getItemKey` now drops the title for compoundables
only — titled upgradeables still keep their own line, since an upgrade never mixes copies. All the
keyed accounting above (keep thresholds, pulls, the store fodder test) then sees a shiny as part of
the line. A set holds at most one titled copy, so each title moves on to its own result rather than
two shinies merging into one; three shinies with no plain copies never compound. Every count follows
the same rule, `countCompoundableCopies` = plain + min(titled, ⌊plain/2⌋), because a count that
took 2 shiny + 1 plain as a set would pull for it and then stash it back, the churn described above.
`pickCompoundPull` tries every plain/titled split of a pull and keeps the smallest one that
completes the most sets, and `hasBagCompoundSet` stores a shiny that has no two plain partners in
the bag. `isSaleableItem` no longer spares titled items: anything in `SALE_ABLE` is sold whether or
not it has a title.

**The gather gate and the purge valve fought over the same slot.** `freeBagSlotForWork` sells until
`esize` passes `RETRIEVE_SCROLL_SLOTS`, but `canGather` and both `goFishing`/`goMining` guards read
plain `isInvFull()`, which is `esize <= 1`. The freed slot therefore made gathering viable before
`ensureScroll` could spend it: the merchant sold a copy, walked to the pond, filled the slot with
loot, walked home, sold another — a town/fishing bounce every few ticks that converted surplus gear
into fishing loot. `GATHER.freeSlots` (6) sits above the valve's ceiling, so the slots the purge
opens are never a trip's to take. The valve is also gated on `isBankFull` now: with room in the bank
the drain is a stash, which the tick's own `bankStoreRoutine(true)` already does, so selling there
was destroying gear the bank would have held.

**`isBankFull` was widened and five unrelated behaviours rode along.** `BANK_FULL_SLACK = 8` turned
an emergency flag that was almost never true into a normally-true one, and six call sites read it.
The tick's `sellMarkedItems` went from `SALE_ABLE` to every purgeable in the bag, twice a second,
wherever the merchant stood — breaking the invariant stated above it. The tick's own
`(isInvFull() || invJammed) && !isBankFull` store gate inverted, so a jammed bag stopped being
stashed from the tick at exactly the moment it needed to be. `scoreRetrieveCandidate`'s ×10 and
`getPurgeSlotTarget`'s scaling-to-20 became the normal case, and 20 victims one retrieve-sell at a
time, with floor hops between, parked the merchant on a bank floor holding `DUTY.ERRAND`.
`BANK_TIGHT_SLACK` and `isBankTight` now carry the purge's trigger — `purgeBank`'s tail and
`freeBagSlotForWork` — while `isBankFull` keeps its literal meaning for the other four.
`sellMarkedItems` takes a predicate, defaulting to `isSaleableItem`, so only `purgeBank`'s own pass
reaches surplus. `PURGE_MAX_PER_PASS` bounds one pass.

**The flag flapped because the merchant swings its own input.** Both flags were computed from live
free slots, and `retrievedBankItemToUpgrade` pulls up to `RETRIEVE_MAX_SLOTS` (12) copies out — so a
bank at 0 free reads 12 free right after a pull, turns the purge off mid-jam, and turns it back on
once the stash hands them back. `empty === 0` had the same flaw, just rarely. `isBankTight` is now a
latch: `runBankStoreRoutine`'s head may only set it, and only the tail may clear it, requiring both
room and `getStoreIndices(toStore)` empty — a real store attempt that stranded nothing. The
`!fitsSomewhere` early return never reaches the tail, which is correct: nothing fit, so it is tight.

**The tick's emergency store was the "goes to the bank and does nothing" loop.** A chronically full
bag met its `isInvFull()` trigger on every 750ms tick. Each pass took `DUTY.ERRAND` and ran
`bankStoreRoutine(true)`, whose `goToBankFloor(floor, true)` is forced and so ignores the
smart-move abort: four forced floor travels per tick, continuously, which is what pinned the
merchant in the bank. It is now gated on `isBankTight` rather than `isBankFull` — a bank with eight
slots left cannot absorb a jammed bag — and throttled by `JAM_STORE_COOLDOWN`, armed only when a
pass came back without freeing a slot, so a productive pass may still run straight away. The throttle
and the `isBankTight` gate both skip the trip, which used to be `invJammed`'s only clearing point, so
the flag is now also cleared by the bag simply having room again at the `isInvFull(6)` threshold
`shouldKeepExchanging` reads — otherwise a tight bank would have switched exchanging off for good.
`invJammed` lives in `basic_merchant.5.js` because `merchant_exchange.23.js` sets it and
`merchant_frenzinesss.100.js` reads it, and only the entry script is loaded by both.

**`ololipop` is a one-way ratchet into the bag.** `ITEM_NEEDED` carries `{ name: "ololipop" }` with
no level filter, so Ponty's handler buys every copy it offers while `esize > 6`. Nothing downstream
can remove it: it is not in `SALE_ABLE`, so the tick's sweep ignores it; `isPurgeable` is false
because it is in neither `PURGE_LEVELS` nor `PURGE_SETS` and no NPC merchant vends it; and
`KEEP_THRESHOLD.ololipop` of 12 against ~6 owned copies means `selectRetrievableItems` pulls none,
so every copy in the bag arrived from Ponty. Upgrading cannot drain it either while
`item_grade >= 2` and gold sits under `IGNORE_RARE_GOLD_THRESHOLD`, since `ensureScroll` returns -1
before buying — the attempt repeats and never consumes anything.

**A retrieve on the 750ms tick relocates the character.** `retrieveBankItem` ends in
`goToBankFloor`, which smart-moves, so every tick-path caller was a standing instruction to walk
back to the bank. `ensureScroll` is the worst of them: `findAndCompound` and `findAndUpgrade` both
call it every tick, and with the needed scroll stashed (`cscroll1` ×9118 in `items7`) and the bag
too full for `bank_retrieve` to land it, the fetch failed and repeated forever — the merchant simply
lived in the bank. `craft()`'s ingredient fetch, `exchangeSomething`, `ensureOffering`, `equipBroom`
and the `computer` top-up were all the same shape, and the tick calls `craft()` eighteen times.
`moveHome` could not win the race either: it bails on `isAdvanceSmartMoving`, which whichever fetch
is in flight has already set. `retrieveBankItem` now takes `travel`, and every caller reachable from
the tick passes `travel: false`, giving up unless the merchant already stands on that floor;
`bankLoop` and the duty-holding routines keep the default. `ensureScroll` also stops returning -1
for a stashed stack it cannot reach — from anywhere but the bank, buying beats walking off the spot.

**The early wake was gated on the one thing a jammed bag cannot do.**
`scheduleNextBankRun(delay, allowEarly)` takes `allowEarly` from `pulled`, and `bankLoop` sets that
from `retrievedBankItemToUpgrade`, which returns false at `budget <= 0` — exactly what a full bag
produces. So `scheduleNextBankRun` fell to its plain `setTimeout(bankLoop, delay)` with no polling
at all, and the recovery path waited the full 185s precisely in the state that wanted the shortest
one. The poll condition could not have saved it either: `!hasBagUpgradeWork()` is
`info.upgrade || info.compound` over the bag, so a bag of `ololipop` and partial amulet sets holds
it true forever. `shouldWakeBankEarly` now also fires on `isInvFull(RETRIEVE_SCROLL_SLOTS)`, and
`allowEarly` is `pulled || freed > 0` — the count `purgeBank` already returned and `bankLoop` threw
away. Progress of either kind earns the early retry; a pass that achieved nothing still waits out
the ceiling, so a stuck bag cannot round-trip to the bank every `BANK_MIN_DELAY`.

**Room for a pull is reason enough to go back.** `shouldWakeBankEarly` only fired on an empty bag
or a jammed one, and `hasBagUpgradeWork` is true for any `compound`/`upgrade` item in the bag, so a
merchant holding ordinary fodder with plenty of free slots waited out the full `BANK_LOOP_DELAY`
while completable sets sat in the bank — seven `strbelt` +1 take two or three trips, so nine minutes
of idling. It now also fires on `esize - RETRIEVE_SCROLL_SLOTS - RETRIEVE_FREE_SLOTS > 0`, which is
exactly `retrievedBankItemToUpgrade`'s own `spare > 0` test for a full-size pull. It self-limits: a
pull fills the bag and the term goes false, `allowEarly` still requires the last visit to have made
progress, and `retrieveBackoff` with `getRetrieveFreshness` keeps one line from taking every budget.

**A gear spare is only a spare if nothing worn already beats it.** `getMerchantGearKeepIndices`
pinned the highest-level bag copy of every name in `getMerchantGearNames()` without ever reading
`character.slots`, so a merchant wearing `pants` +10 still had `pants` +8 held in the bag, exempt
from both the store filter and `isPurgeCandidate`. `pants` is the clear case — all eight gear states
ask for `"pants"`, so no swap can ever need a bag copy of it — and `quiver` joins the set whenever
`getMerchantOffhand` resolves `getBestQuiver()`. `getEquippedLevels` now screens them out.
`retrieveMerchantGear` needed no matching change: its `carried` set already spans
`character.slots` as well as the bag, so the stashed copy is not pulled straight back.

Keying by `item.name` rather than `getItemKey` is deliberate here: a titled copy and a plain one
compete as one line and ties fall to bag order, which can pin the arbitrary one of two `quiver` +7s,
but switching to the key would pin one of each instead — more slots held, not fewer.

**Gear is counted in copies, not names (2026-10-31).** Both rings ask for `canopener` (ring2 wears
the `armorring` only on `DUTY.DRAG`), and both earrings ask for `dexearring` or `cloverstud`. With a
name set, the worn copy on ring1 made `retrieveMerchantGear` think it already had canopener, and
`getMerchantGearKeepIndices` banked an equal-level bag copy as a spare. So ring2 never found a
second one and kept the armorring through Mr Green. `getMerchantGearCounts` now gives the most
copies any one state wears. Retrieval pulls the shortfall. The keep rule pins the bag copies that
rank in the top `count` of worn plus bag; worn copies win ties, and trade slots don't count as worn.

**`shouldGoChilling` and `canGather` have to agree about space.** `shouldGoChilling` read only the
skill cooldowns and whether a rod or pickaxe sits in the bag, never inventory room, which was
harmless while `canGather` used plain `isInvFull()` — the merchant deferred to a trip it was about
to take. Once `GATHER.freeSlots` raised `canGather`'s bar, the two disagreed: no trip happened and
yet four call sites still deferred to one. `basic_merchant.5.js` gates
`equipBatch(calculateMerchantEquipments())` on it, so the merchant stopped equipping altogether —
standing in a boss with stale gear and the wrong offhand, because `getMerchantOffhand` never got
applied — and luring (×2) and scouting were switched off too. It now returns false when
`isInvFull(GATHER.freeSlots)`, with the `character.c.mining`/`c.fishing` test hoisted above it so a
channel already in progress still owns the gear even if its own loot filled the bag.

**A tie on range kept the wrong quiver equipped.** `getBestQuiver` compared only `info.range` with a
strict `>`, and `getCarriedItems` lists `character.slots.mainhand` and `offhand` before the bag — so
whichever quiver was already worn was examined first and held every tie permanently, leaving a plain
`quiver` +7 in the offhand while a `t2quiver` +7 of equal reach sat in the bag. Its being locked was
never the obstacle: `getCarriedItems` has no `.l` filter. `dex` now breaks the tie. The `!range`
guard preserves the old behaviour of ignoring a quiver with no reach at all, which is what let
`getMerchantOffhand` fall through to `ATTACK_OFFHAND`.

## Same-map walking is corner to corner (`taut_path.33.js`, 2026-10-09)

AL walls are axis-aligned segments, and `can_move` treats us as a `base`-sized box whose four
corners may not cross a line. Inflating every line by `base` (`h` sideways, `vn` above, `v` below)
gives the bands our center may not enter, and the shortest walk around a set of rectangles only
ever bends at their corners. `getTautPath` is A* over those corners plus start and goal, with
every edge confirmed by the game's own `can_move`, so it walks straight lines between real wall
corners. alpathfinder's Delaunay nodes sit on triangle vertices and edges, which is what made its
paths zig-zag in the open.

- **Only a window is searched.** The corners in the box around start and goal (+150, then +400,
  then +900) are searched, capped at `MAX_NODES` and `MAX_EDGE_CHECKS`. A whole-map graph is out:
  `main` alone has ~2.7k corners after merging collinear segments. Corner pairs are only checked
  when they would improve a node, must be tangent at both ends (the bitangent filter), and are
  cached per map, so the kite's every-tick re-plan mostly pays for the start's own edges.
- **Measured on G 17397** against the game's `can_move` and alpathfinder 0.4.7: no illegal
  segment; paths ~10% shorter for hops up to 900px; 1–6ms typical, ~40–60ms worst. Where it comes
  out "longer" than alpathfinder, the difference is either the 2px corner offset (≤0.6%) or
  alpathfinder's path crossing a line by `can_move`'s rules.
- **It does not replace alpathfinder.** Trips whose real route is several times the straight
  distance blow the window cap. Doors, transports and town are alpathfinder's job.
  With `useTautPath` (off by default — opted into only for kiting and engaging: the kite's
  `smartMoveAroundWall`, the tanker's Franky spot, the merchant's event approach; travel stays
  plain alpathfinder) `smartMove` keeps alpathfinder's path for topology, and `_walkTautStep`
  walks each same-map run on a rolling horizon: aim at the farthest node within `TAUT_HORIZON`, walk the first corner
  of the taut path there, re-plan. On long trips that came out 3–5% shorter with ~15% fewer stops.
  The remaining stops are real wall corners, so a one-node lookahead past the horizon was tried and
  dropped (no measurable gain).
- **The kite detours in-tick.** When neither the orbit point nor any of the 48 swept alternatives
  is in a straight line, `resolveDestination` walks the next taut corner toward the orbit point
  (then the target) and leaves the orbit angle alone. That replaced the 10s "stuck while kiting"
  check in the code-message interval, which only noticed after the fact. The smart-move fallback
  (`smartMoveAroundWall`) is kept for when no taut path exists, e.g. standing inside a band, since
  `unsafeMove` can still get out of one. It is rate-limited so a failing path search can't spin
  every tick.
- The mesh reads `parent.G.geometry` (see `refreshPathfinderFor` for why), and a map whose walls
  haven't arrived yet is not cached as empty.

## Scouting a roaming mini-boss (`rharpy`, merchant_scout.29.js, 2026-10-09)

The rharpy's spawn spot says little about where it is now. Both `harpy` and `rharpy` carry `roam: true`
in `winter_cove`'s monster list, and the server's roam branch (`server.js`, idle-move logic) never
clamps a roamer to its `boundary`. Each idle move goes up to 500px in one of 8 directions, and only a
wall (`can_move`) stops it. So given time it can be anywhere reachable in Frozen Cove
(x -1032..904, y -2376..56). It is slow, though (speed 18, harpy 12), so a sighting stays good for
minutes.

**Vision, not spots, sets the route.** The server sends entities inside `B.vision = [700, 500]`, a
±700 × ±500 box around the character that walls don't block. And `scoutSweep` runs every 500ms for
the whole errand, so the walk between stops counts as much as the stops. The four stops were picked
offline against data version 17397 with alpathfinder 0.4.7, in three steps:

1. Flood-fill the walkable cells from the cove's entrance (spawn 0).
2. Greedily set-cover them with stops.
3. Exhaustively order and prune the stops, scoring coverage along the actual alpathfinder legs.

The spawn box (`135, -311`) is forced first, because `useTemporalSurge` only reads spawn boundaries
within 160px, and that stop is what publishes a dead rharpy's `respawnEta`. The resulting loop is
spawn → north rim → west corridor → central pocket, about 5.7k px. It covers every reachable cell even
with the vision box shrunk to ±500 × ±300, and it ends about 970px from the exit. Re-run the coverage
check if the cove's geometry changes.

**Every mini-boss's spots end at the first sighting.** The `stopWatcher` halts the walk as soon as
anyone (the sweep or a fighter's `reportSpecialMobInSight`) stamps a `seenAt` newer than the start of
that mini-boss's spots, and its remaining spots are skipped. Once it has been seen, the remaining spots
can't tell us anything more. It also keeps the merchant out of reach of the ones that aggro, the
rharpy most of all (`aggro` 1.2, `rage` 1.2, 1420 attack): it stops at roughly vision range instead
of walking on into them. `checkedAt` is not written after a sighting, so `getSpecialMobSighting` can't
read the stop as "checked and gone" and treat the fresh sighting as a mob that is down until its
`respawnEta`.

`rharpy` is also in `SPECIAL_MOB_IDS`, so fighters hunt it and the home-realm observer records it. It
is one of the `monsters_home_server` drops (see the realm fatigue section), so the same rule applies:
it is worth chasing at home, not abroad.

**Leveled mobs on the way (`LEVELED_MOB_MIN_LEVEL`, 2026-12-23).** Lists mob → minimum level, on any
map, so a mob added there is also hunted while farming. Harpies are a `grow` spawn that
lives only in `winter_cove`, so one in sight means we are out for the rharpy and no map check is needed.
Level 2+ ones are killed after any special mob in sight. The walk to a sighting carries a `stopWatcher`,
because the chain does not run a strategy during its own trip; the walk home ranks lower, so the hunt
takes it over by itself.

## Handing a seasonal boss to leeches (`getBaitedBoss`, strategic_fn.11.js, 2026-10-11)

Tanking earns contribution: every hit the boss lands adds `attack * B.dps_tank_mult` to the
target's `monster.points` (server.js `add_coop_points`). On mrpumpkin and mrgreen, Lone Wolf players were riding our tank. A "leech" is an outsider
(`isBossOutsider`: not on our account, not in our party, not in `KNOWN_TANKERS` or partied with
one) who has `s.encouragement_lonewolf`. Every player's `s` reaches every client
(`player_to_client`), and the server sets that condition while the Lone Wolf buff is active. An
earlier version used "no priest in their party" instead, which also caught ordinary priestless
parties, and still caught our own characters while it only excluded the current roster. Baiting only runs while one is within 600 of the
boss and no trusted priest (`KNOWN_TANKERS`) is in view.

What the server allows:

- An untargeted monster takes the next non-evaded hit's owner as its target (`target_player` on
  hit). So while the boss is untargeted, nothing of ours may land a hit on it. That covers
  attacks, quickstab, zapper and taunt. `isBaitHeld` gates `shouldAttack`, the priest's zapper, and
  both warrior taunts. Agitate already refuses with an untargeted cooperative boss in range.
- Scare (`jacko`, 5s cooldown) drops every monster targeting us, so whoever of ours holds the boss
  scares it off (`isHoldingBait` in each class's scare loop).
- Getting it back off one of ours: the priest absorbs and the warrior taunts. Both go through
  `is_same(..., 1)`, which counts our party and also anyone sharing our `s.coop.id`, meaning both
  sides have already earned points on this boss (`isCoopFriendly`). Anyone else costs 6× mp and
  fails 95% of the time. The rogue has neither skill, and invis does not drop aggro.
- Leeches come off the priest's heal list while baiting, unless `HEAL_LEECHES_WHILE_BAITING`.

A rival is an outsider without Lone Wolf. When a rival holds
the boss, the assigned tank takes it back through the drag take-back (`getBossThief`,
`getStolenDragBoss`): the priest absorbs, the warrior agitates. That only covers bosses in
`BOSS_DRAG_ROUTES`, so a bait boss without a route gets no take-back. If leeches are near, the
bait then scares it off again, and this repeats until a leech holds it. With no leech near, the tank just keeps it. Taking it back only works once our tank has
coop credit on the boss, the same requirement the Franky counter has. Baiting only while *every*
outsider was a leech was tried and dropped: with a rival party present, nothing ever scared the
boss off, so it never reached the leeches.

The hold has a patience timer. A leech can stand within range without ever hitting (parked, or
farming something else), which would leave the boss untargeted and our side holding forever. Once
the boss has sat untargeted for `LEECH_BAIT_PATIENCE_MS` (5s), baiting switches off for
`LEECH_BAIT_COOLDOWN_MS` (60s) and we fight it normally. Leeches leaving or dying ends the bait on
its own: the leech check fails and `getBaitedBoss` returns nothing.

## Surge mp is held back only while a surge could fire (`surgeMpReserve`, 2026-10-11)

Skill gates used to add a flat 1000 for temporal surge (the ranger's `SURGE_MP_OFFSET`, the
warrior's cleave at 1720, the priest's curse at 1600, the mage's reflection at 1000), even with no orb of temporal or with surge on its 60s cooldown. They
now add `surgeMpReserve()`, which is `surgeMpNeeded()` (the surge's 1000 cost plus `SURGE_MP_PADDING` 175, which is also its own gate) only when a dead mob
is queued in `pendingSurgeSpots` or the miniboss hunt owns the fight (`isHuntingSpecialMob`,
from the `tickOwnerStrategy` that `selectFightTarget` records), we carry or wear the orb, and
surge is off cooldown. The hunt holds the mp from the walk onward, so the pool is already there
at the kill. Otherwise
it is 0. Short mp no longer counts as one of a spot's `MAX_ATTEMPTS`: `drainPendingSurges` waits
while the reserve lets mp climb back, and drops the spot only once its respawn ETA has passed. The reserve and the surge's gate are the same number, so the skills never stop short of what the
surge needs.

**Surge padding (2026-11-01).** The gate used to be exactly 1000, so a surge at 1050 mana left the
warrior at 50, with attacks still spending 86 each and nothing to stop them until the next drink
(one every 2s, pushed back by any `penalty_cd`). That showed up as 0 mana at full hp. `surgeMpNeeded`
now adds `SURGE_MP_PADDING` (175). The reserve every class holds for a pending surge grows with it,
so cleave, agitate and the other gates keep the same headroom.

The wait has to be short, because the strategy chain may walk him off (or town him out) past
`KITE_RANGE`, which drops the spot. So `pickRestoreSkill` drinks mp while `mp < surgeMpReserve()`
and hp is above 60%. The drain also passes `whileMoving: true`, so a queued surge still fires
while he walks away within 160 of the spawn. The old blanket smart-move refusal (`347ade8`)
predates the kill queue, back when any spawn in range was surged in passing. The merchant's
scout still gets that refusal by default. So cleave fires at its own 720, the same way agitate gates on its own
420, and the warrior uses it to pick up mobs.

## Boss minions only count while the boss is in sight (`fightSimpleBoss`, 2026-10-12)

`getBossMinion` matches by `mtype` from `G.monsters[boss].spawns`, so it also matches a natural
spawn of the same type (e.g. a wild `jr`) that has nothing to do with the boss. Hunting one of
those kept the rogue parked on the wrong map while the boss was live elsewhere. Minions are now
only picked while the boss itself is visible; otherwise the strategy walks to the boss.

## Waiting for a priest only when potions and kiting cannot cover it (`shouldAttack`, 2026-10-12)

A mob untargeted or on us only holds the attack for a priest when its dps to us, less what hpot1
chugged off cooldown restores (400 hp / 2s = 200 hp/s, `hpot1Regen`), is over
`DANGEROUS_MOB_DAMAGE`, and it is not kitable (`isKitable`: our speed beats its `charge` and our
range beats its range). Before, any mob over 600 dps left characters standing until the priest came.

## Boss drag routes (`BOSS_DRAG_ROUTES`, `dragToSpot`, 2026-10-12)

The Franky corner drag is now one table entry, and every entry gets the Franky treatment. While a
live route boss or one of its adds is targeted, `assignRoles` makes the priest the tanker. Only a
party with a priest drags, and only while no known tanker (`KNOWN_TANKERS`) is in sight, since one
would just absorb or taunt it back; otherwise the tanker fights the boss where it stands. The tanker walks to the spot with
`smartmoveDebug` on (so it keeps fighting and whatever is on it follows), unconditionally, then
kites around the spot. A stranger holding the boss is taken back the same way for all of them
(`getBossThief`, `getStolenDragBoss`): a priest tanker absorbs the thief (`getBossThiefToAbsorb`), a
warrior tanker kites at the boss and agitates it back once in agitate range
(`shouldAgitateBossBack`). Both need `isCoopFriendly`, the same `is_same(..., 1)` rule as the crabxx
take-back, and both anchor on the boss until then so their own hits earn the coop tag. mrpumpkin goes to halloween (-243, 680), the gap between
the xscorpion/pumpkin box and the minimush box; mrgreen goes to the spookytown mummy spawn (255,
-1432), inside the mummies' rage box. Straight lines from each boss spawn to its spot were checked
clear of `G.geometry` walls.

mrgreen is `releaseAtSpot`: the priest is forced as tanker and drags it like the others, but once
the boss comes within `DRAG_ARRIVAL_DISTANCE` (75) of the mummy spawn the drag lets go for the rest
of that boss's life (`isDragReleased`; `arrivedDragBossIds` is keyed by boss id, so drifting back out
doesn't restart it). `assignRoles` then falls to its damage-ratio pick (mrgreen, greenjr and
mummies all hit physical, so the warrior), and `resolveKiteTarget` stops anchoring on the spot. The
warrior's regular taunt rules skip cooperative mobs, so as tanker `getTauntTarget` takes a drag boss
off whichever ally holds it (`getDragBossOnAlly`).

The grinch route (2026-12-03) has a moving spot (`getSpot: getGrinchKaneSpot`; read through
`getDragSpot`): a point inside a main-map spawn, slid from the spawn's center toward Kane until it
is within `KANE_SPAWN_RANGE` (200) of him. A spawn whose point would land outside its own rectangle
doesn't count. The point nearest Kane wins. The kite around it then stays in his 320px luck aura
without parking on him. It exists while Kane is known on main (in sight or a fresh sighting) and
we are on `main` (2026-12-17: no off-map carry). If no spawn reaches, there is no spot.

Every drag, the grinch's included, is the priest's. Each character runs `assignRoles` on its own
view, so its drag branch also triggers on `getDragBossOnAlly`, not just on our own target.
Otherwise a warrior targeting something else falls through to the plain tank split, makes
himself tanker and taunts or agitates the dragged boss off the priest, who absorbs it back.

While an ally's drag is still en route (`getAllyDragUnderway`: past `DRAG_ARRIVAL_DISTANCE` of
its spot), the others stop adding mobs that end up on the dragger and fear him. The mage skips
cburst pulls and the warrior skips pull agitate. Cleave still swings, but only if the free mobs it
won't one-shot, on top of what is already on the dragger, fit under the dragger's courage
(`hasCourageFor(..., dragger)`). Mobs that already have a target are not counted. Each character
publishes `courage` / `mcourage` / `pcourage` in `characterStatus`. With no published info the
check fails, so cleave holds.

Off main the drag walks the grinch out of the map. Checked in node/server.js: his only move ability
is `portal`, and `port_monster` sends him only to his own target, landing at `target.x - 8`. That
happens through `stop_pursuit` without `force`: past the ~557px chase leash, `cant_move`,
`player_gone` (his target left the instance) or anger. So once the priest takes a door, he follows
it to main, and the strangers left in the cave lose him. Scare is useless here: it calls
`stop_pursuit` with `force: true`, which drops him in place with no port. With `rage: 0` he then
sits until the next hit, and that hit takes him. `getPortalMobToHold` skips a grinch already on
`TANKER`, so the warrior's taunt doesn't pull him off the dragging priest. With no spot, the route counts as absent
everywhere: no forced priest tanker, no take-back, no ally taunt. So the grinch fights where it
stands, as before.

The drag walks in legs like the cave escort (`CAVE_ESCORT_LEASH`/`CAVE_ESCORT_CLOSE`): a
`stopWatcher` cancels the walk once the boss trails by more than `DRAG_LEASH` (200), and the walk
only resumes once it is back within `DRAG_CLOSE` (80) (`isDragWaiting`). The boss follows aggro, not
a path, so while waiting the tanker kites at the boss rather than standing still: that closes the
gap and, if the boss turned to someone else, the tanker's hits take it back. Walking off to the spot
at once used to leave a slower or distracted boss behind.

franky is `takeBackFromParty`: `getBossThief` also counts one of our `partyMems` (not the tanker
itself, not `KNOWN_TANKERS`) holding it, so the priest walks to them and absorbs it back like a
stranger's. Our own party is always `isCoopFriendly` (shared party), so absorb costs its normal mp.
Without it, a member holding franky was only covered by the generic absorb of a member with aggro,
which waits for 600 spare mp, while the forced drag walked the priest off to the corner.

The take-back agitate (`shouldAgitateBossBack`) holds while a free `isRiskyToPull` mob is in
range: agitate takes every free mob in reach, so a stoning oneeye would come along with the boss.

With the leash (`getBaitedBoss`), a leech holding the baited boss is no thief (`getBossThief`), and
`resolveKiteTarget` skips `dragToSpot` while the boss is baited. Without both, the priest absorbed
the boss off a leech and scared it off again in a loop, and the forced drag walked him off without
the boss. The leash's own rival take-back (`getBossToTakeBack`) is gone: it ran after the drag
take-back in `getAbsorbTarget`, and the drag take-back already covers rivals.

## One action loop per class (`runActionLoop`, strategic_fn.11.js, 2026-10-12)

Event strategies `await advanceSmartMove(...)` (walking to a simple boss, crabxx, franky, snowman,
the cave), which holds the whole `mainLoop` until arrival, so anything `mainLoop` cast never ran on
those walks. No class has a `fight()` any more. `mainLoop` selects the target into the shared
`fightTarget` and, off a trip, aims (`aimAt`, the priest's `tendParty`: `change_target`, the
warrior's kite rate and strategy drop, the priest's step toward a hurt ally); `move()` cancels a
trip's path, so aiming stays off trips. Every cast on the shared attack cooldown comes from one
`runActionLoop(getCast)` per class, which runs on a trip or off it:

- On a trip it hits `getEnRouteCast()`: a mob in reach already on the party, or an untargeted,
  non-cooperative, non-watchout one that is harmless or dies to our shot (`getEnRouteTarget`), so
  the walk never pulls anything that matters.
- Waking nothing on a trip may slow it (2026-10-18). An untargeted pick is skipped if it has a
  `SLOWING_ABILITIES` entry: `multi_freeze` freezes everyone who hits it, `deepfreeze` and
  `warpstomp` hold you in place, `mtangle`/`tangle` cap speed at 24, `stone` blocks, and the
  weakness/curse auras (-30/-20 speed) follow a woken mob. It must also pass `hasCourageFor`,
  because going over courage sets `fear`, which cuts speed by 20/40/70. A one-shot kill is exempt
  from courage, since it is dead before it targets us. These lists come from `G`
  (`G.monsters[*].abilities`, and `G.conditions` with `speed < 0`, `set_speed` or `blocked`).
- A mob already on the party skips both checks: it is already counted against courage, and the
  crypt/cave mobs (a6, a8, xmagen, xmagex) carry these abilities, so filtering them would stop
  smart moves inside the cave from hitting what is on us.
- Off a trip it re-plans from `fightTarget` (`planFight`, the priest's `refineTarget`, the
  ranger's `getShotPlan`) and fires what that class's old `fight()` fired: the warrior's attack
  with candy swap, the rogue's invis, attack and candy swap, the mage's self-energize and attack.
- The priest heals first either way (`getNextAction`). The ranger fires a cupid heal plan first
  whenever cupid is in hand; on a trip it never shoots a mob with cupid in hand or on the server,
  since cupid heals whatever it hits. The cupid swap itself still waits for the gear loop, which
  does not run on trips.

The loop paces on `getLoopInterval` (`runLoop`'s `nextDelayMs`), like `mainLoop`: idle checks
no more often than ~250ms, but exactly on the attack cooldown when it is sooner. It does nothing
while channeling (`canActOnAttackCooldown` checks `character.c`), and `shouldAttack` refuses during
`c.town` for every class, since any action cancels the town channel. Errors go through
`onAttackError`, which on a trip drops a `too_far` miss: `attackErrorHandler` steps toward the
target when we are not moving, and a step mid-trip cancels the trip's path. The drag
(`dragToSpot`) sets `smartmoveDebug`, so it is not a trip and the off-trip path runs through it.

Two classes also used to `change_target` only sometimes (the rogue when something was in reach, the
mage only in pull mode), which left `hitAndRun`, kiting off `get_target()`, with nothing to close
the gap on after a long move. Their `aimAt` now always targets the pick, out of reach or not.

`castOnAttackCooldown` sends a plain attack as `use_skill("attack")` and calls `change_target` itself.
With the swing on its own loop, `get_target()` is otherwise only as fresh as the last `aimAt`, and
the rogue's candy swap restore (`restoreRogueWeapons`) and every gear loop pick weapons off
`get_target()`: a stale one meant an extra equip and penalty between swings. It does not use
`attack()`, although that also sets the target: the client's `monster_attack` refuses anything
past `range + 10` without sending it, while `inRange` (and the server) allow `range + xrange`. The
candy swap fires alongside the swing without waiting for its answer (a melee hit lands too soon
to wait), so a locally refused swing still swapped canes. The warrior's and rogue's casts also
skip a `dead` mob for the same reason.

## Town fallback walks inside the trip (`walkOnMap`, strategic_smart_move.21.js, 2026-10-12)

After `TOWN_MAX_RETRIES` (3) failed town channels, the trip walks to the spawn the town would have
landed on, planned by our pathfinder at `TOWN_FALLBACK_SPEED` (1000), instead of the slow native
`smart_move`. It cannot call `smartMove`: every new `smartMove` cleans up the running session, which
would end the trip that hit the town segment. A path's town segment splices that walk into the path
right after itself (2026-10-21), so the main loop walks it with the trip's scare, blink and stop
watcher still on; the no-path branch's town, which has no path to splice into, walks it in
`walkOnMap`. The pathfinder's speed only sets how it weighs walking against towning. At 400 a long
walk, such as the spookytown mummy spawn's after mummies broke all three channels, likely still
planned a town, so the walk fell through to native `smart_move`. Native `smart_move` is kept only for when
no walk-only path comes back.

A door or transport segment does the same (2026-10-21) when we stand more than
`TRANSPORT_DOOR_NEAR_DISTANCE` (100) from the door's centre: the walk up to it, planned at
`DOOR_WALK_SPEED` (1000), is spliced in before the segment, once per segment so a walk that ends
short of 100 cannot loop. `transport`'s own native `smart_move` up to the door now only runs when no
walk-only path comes back.

These same-map walks (`_walkOnlyPath`) try `getTautPath` first. It is legal wherever it answers,
but its search window gives up on long or winding routes, and alpathfinder's walk-only path at the
given speed covers those.

## Gear on trips, pull skills off them, nothing while towning (2026-10-13)

`currentStrategy` used to be one loop per class doing both gear and the pull-only skills, and it
was not `whileMoving`, so nobody changed gear on a trip. Gear is the same under either strategy, so
it is now `equipClassGear` (normal_strategy.12.js) on each class's `gear` loop, which is
`whileMoving`. The pull-only skills (the mage's cburst, the warrior's agitate and pull-taunt) are
`usePullSkills` (pull_strategy.13.js) on a separate `pullSkills` loop that only runs under the pull
strategy and never on a trip, since they would aggro the whole route. `currentStrategy` is now only
the mode flag (`=== usePullStrategies`); `usePullStrategies`/`useNormalStrategy` still compose the
two. The mage's gear loop leaves the native mover's broom on for the trip
(`oldAdvanceSmartMove` equips it; caracAL's mover never does).

Any equip cancels a town channel, the trip's own town segment included, so `equipBatch` refuses
while `character.c.town`. That covers the gear loops and the other mid-trip equips:
`scareAwayMobs` (jacko, on `smartMove`'s scare interval), `useTemporalSurge` (orb of temporal, from
the `whileMoving` surge drain) and midas looting; scare and surge also skip their own skill then.
`sendEquips`/`sendUnequip` callers (candy swap, cleave, broom) already skip any channel.

## Midas loot as a trip sets off (`lootBeforeTrip`, basic_function_loot.48.js, 2026-10-13)

Standing still, the Midas user only loots once `midasLootingThreshold` chests (15) are in reach, in
Midas gear. In the crypt the count never reaches 15 and the strategy walks between junctions and
bosses all the time, so its boss chests almost never got the Midas bonus.
`advanceSmartMove` (both movers go through it) now calls `lootBeforeTrip` unless it is a
`smartmoveDebug` move such as the boss drag. It forces a Midas loot (`midasLooting(true)`: Midas set
on, then the opens) when the trip leaves the chests' reach (another map, a named place, or over
`CHEST_OPEN_REACH`), a chest is in reach, and no mob targets us, since the set swaps out the armour.
It is not awaited, so the trip starts at once; `isLooting` keeps the gear loops from cutting in.

### The server pays goldm only within 400 (2026-10-30)

The server's `open_chest` still opens a chest past 400 (`simple_distance`, centre to centre), but
sets `goldm = 1` and flags it `dry`; one older than 8 minutes is `stale`, also `goldm = 1`. The client
checks no range. `CHEST_OPEN_REACH` was 800, so the Midas user opened every chest 400–800 away with
no bonus, and the travelling branch opened everything in reach in whatever was worn. Now:

- Reach is 390 by `simple_distance` (`isChestInMidasReach`): the client `distance()` is edge to edge
  over hitboxes and reads short of the server near the line. `wantsMidasGear` and the standing
  threshold count only chests in reach, or chests out there would hold the set on with nothing to open.
- Travelling, a chest in reach puts the set on first; the opens wait for `midasSlotsPending()` to
  empty, retrying each tick while in reach. Only with a mob on us or a town channel (the equip would
  cancel it) do they go out plain.
- `forced` means the chests are being left behind: `lootBeforeTrip`, and every hop/realm move
  (`hopToServer`, `hopAlone`, `moveToPartyRealm`, `fitPartyRoster`, the `loot-before-hopping` cm). It
  skips the `penalty_cd` bail (which used to drop the loot right before a hop), tries the set, then
  opens everything: in reach first, the rest dry, since they would be lost. The other fighters, on a
  forced call, open the chests out of every Midas user's reach without waiting for the threshold.

### Threshold by the chest's own monster (2026-12-05)

The threshold used to scale with the looter's current target's *current* hp, so at Franky it was 15
while hitting Franky and climbed past 700 on a dying nerfedmummy. The server's `drop` payload names no
monster, but a monster chest lands at the monster's death spot, and the dead monster is still in
`parent.entities` when `drop` arrives: `tagChestSource` tags the chest with the nearest monster within
40px and its drop time. Each chest weighs `1 / chestLootingLimit` (15 × max(5000 / base hp, 1);
untagged counts as 15) and the loot is due at weight 1, or once any chest in reach is 7 minutes old,
before the 8-minute `stale` cut. The open cap went from threshold × 2 to 1000 a pass
(`CHEST_OPEN_CAP`): `open_chest` costs 0.1 of the 200-per-4s call budget, so a full pass is 100.
A disconnect reloads the client, whose `chests` start empty and are never resent, but the server keeps
a chest in its global `chests` until someone opens it, and the client's `open_chest` emits the id
whether or not it knows the chest. So `chestSources` keeps each chest's drop data in `set()`, per
character and realm (a hop reloads the code, and another realm's chests would read as in reach), and `restoreChests` puts them back with `parent.add_chest` at load. An id already opened
answers `chest_opened {gone: true}` and the client drops it, so a dead id is tried once. Out of
party the server opens a chest only if `can_add_items` takes all its items (`loot_no_space`), and the
chest stays; retried every 100ms loop a pile of those would hit the call limit. `canOpenChest` skips a
chest with items (the `drop` count) while out of party with no empty slot; gold-only chests still
open. In a party the server hands unplaceable items to lost-and-found, so nothing is skipped. Travelling
non-Midas fighters open the chests out of Midas reach at once.
- Chests out of the Midas user's reach are no longer opened by it until something forces the loot.

### Chests the Midas user never saw (`lootUnlistedChests`, 2026-12-20)

The server sends `drop` only to party members in the killer's instance, so a chest that drops before
the mage arrives is known to the other fighters alone. They skipped looting whenever a partied Midas
user stood in the instance, forced or not, so those chests were left behind at the hop: 47 in one
VPS snapshot, 17 with items. Now they open each chest older than `CHEST_SETTLE_MS` that is
on no such Midas user's stored `chestSources`; listed ones stay the Midas user's, with its gold bonus.
The merchant still leaves those while a fighter is in its instance.

Past `CHEST_EXPIRED_MS` (8 minutes) the server pays goldm 1 whoever opens, so any character, the
merchant included, opens such a chest at any distance, listed or not. `canLootHere` stops all looting
in a bank (`mount` maps) and while invisible or ethereal: the server answers `loot_failed` there, and
the merchant used to retry its old chests through every bank visit.

The client adds a dropped chest on its next draw, so in a burst `tagChestSource` pruned the previous
drop as already opened. It now prunes only past the settle time, or the list would miss the Midas
user's own chests. The store is rewritten on a drop, not on an open, so entries on a realm we left are
mostly chests already opened, not lost ones.

## Agitate and cleave share one mp floor (`warriorAoeMpFloor`, 2026-10-13)

The pull agitate used to need 420 + 400 = 820 mp, cleave 720 + 200 = 920 (plus `surgeMpReserve`).
Between the two, agitate was the only one allowed, so the warrior agitated whenever mp sat there
instead of choosing. Both now gate on `warriorAoeMpFloor()`, so above it each one's own conditions
decide. The crabxx fetch and the drag take-back keep their own agitate gates.

## A tanking priest scores its gear by heal time (`pickTankGear`, 2026-10-15)

As tanker the priest used to wear wbookhs and t2stramulet whatever hit it. Now every gear slot
but the mainhand (`TANK_GEAR_SKIPPED_SLOT`) takes the owned item, at its
highest level, with the lowest score. No item names are listed: any item of the slot's type the
class can wear is a candidate, the offhand taking any type in `G.classes[ctype].offhand`.

**The score is damage taken ÷ heal landing on us**: the share of the priest's attacks it spends
healing the fight back. Damage is `calculateDamage` from the mobs targeting anyone in the party
(`getAlliedNames`); heal is attack × `attackFrequency` × `healMitigation` on ourselves.
Damage minus heal was tried first and is wrong: a priest heals about ten times what a bat pack
deals, so the difference only tracked attack and every pick went to heal gear. Overheal is worth
nothing; the ratio rewards a heal only by how much faster it covers the damage. A class that does
not heal scores plain damage.

**Stats are projected the way the server's `calculate_player_stats` derives them**
(`projectStatsWith`, from the item's `item_info` at its level, so upgrades and stat scrolls count):

- armour and resistance from the item, plus str → armour 1:1 up to 160 and int → resistance 1:1
  up to 180, a quarter past that;
- attack = (item attack × main stat / 20 + flat attack) × 1.6 for a priest, the offhand's attack
  counting at 0.7, the item attack floored at 5;
- frequency from the item's `frequency` / 100, dex (1/640 up to 160, 1/925 past) and int / 1575;
- apiercing and rpiercing; rpiercing raises the heal through `healMitigation`;
- set bonuses (`G.sets[set][count]`, the bonus for exactly that many pieces worn), so swapping a
  piece out of a set also drops its bonus.

Only the swapped slots are diffed; everything else (rings, earrings, the mainhand, conditions,
monster-hunt stats) comes in through the server's totals on `character`, and the non-linear parts
(the main stat scaling item attack, the str/int caps, the dex frequency steps) are evaluated on
those full totals. The heal is projected from `character.heal`, not `character.attack`: the
server copies attack into heal before scaling attack by `output` and adding the
`damage_received` bonus. Trade slots are left out of the worn gear (`getWornGear`), as the server
only counts `character_slots`.

Checked in a dry run against the real item data (bats are physical 50 attack, the mvampire
magical 245): bats alone pick exoarm and t2intamulet, the mvampire alone keeps wbookhs, and the
mix picks exoarm, whose int and str lift the heal more than its lost resistance costs.

- **One slot at a time:** each slot is scored with the earlier slots' picks in place. The pool is
  the bag plus what the picked slots wear, one entry per copy, highest level first: a candidate is
  scored at the copy `equipBatch` would put on, and a pick uses that copy up, so a second slot of
  the same type gets the next one (two rings, two earrings). The mainhand is left to the class
  rules (`TANK_GEAR_SKIPPED_SLOT`), and items listed in trade slots are not in the pool.
- **The last tank pick stays unless a swap cuts the score by 5%** (`TANK_GEAR_SWAP_MIN_GAIN`), so
  bats dying around an mvampire do not swap gear every few kills. With no mob on the party, the
  last tank pick stays (the slots whose item is still owned).
- **Idle mobs are not scored, though the tank role reads them** (2026-10-17). `assignRoles` reads
  the whole viewport (`getFightMobs`), but gear only answers what is hitting the party. At odino
  the redfairy (magical, 4000 attack × frequency 100, aggro 0) idles in view: it made the priest
  the tanker, as intended, but it was also over 99% of the gear score, so the priest wore wbookhs
  against a mob that never attacks, instead of exoarm against the odinos.
- **No hard-coded wbookhs** (2026-10-17). It went on whenever `character.fear` was set, ahead of
  the tank pick, and off tank whenever a magical mob targeted us. Priest physical courage is 2,
  so a tanking priest with three odinos on him was feared and wore wbookhs, whose resistance does
  nothing against physical hits. The offhand is now the tank pick, else the heal pick, else exoarm,
  in the crypt too.
- **The orb follows the action loop:** the heal pick's orb in the heal grace window, else the tank
  (or fireball) pick's orb, else `test_orb` for the attack. The tank pick has to keep the orb: on
  fireroamers its burn scoring puts on orba, the only orb with firesistance.
- **An enemy player always gets `test_orb`** (`isEnemyPlayer`, 2026-11-06), ahead of luck and xp
  orbs, and ends the heal grace window at once so the attack weapon goes on too. Any non-monster
  target used to count as a heal, so a hostile player got `lmace` and the heal orb. Enemy mirrors
  `getPlayersToHeal`: with a team, another team; otherwise a non-prioritized player under `is_pvp()`.
- **The tank pick scores its orb on incoming damage alone** (2026-11-06). That orb is only worn
  outside the heal window, so its frequency or rpiercing speeds up no heal; the heal pick's orb does
  that. Scored on heals, `test_orb` lost to `blackcatbell` (+8.24% heal) and `jacko` (+5.84%), and a
  tanking priest never spread poison. Now those tie at zero, and only the poison and burn terms
  separate orbs. Min gain is 0 with `test_orb` as the first incumbent, so a tie holds the orb.
  The bell's attack speed is not scored.
- **The next poison target counts at its slowed frequency** (`poisonFrequencyScale`, 2026-11-06).
  The mob `getNextPoisonTarget` picks, in reach, scores at `frequencym` (0.9) weighted by expected
  uptime from the worn and candidate poison gear's `attr0`, so `blightcap` (4%) earns about a
  quarter of what `test_orb` (50%) does. Mobs already poisoned get no discount: the server applies
  0.9 to `monster.frequency` and sends it (`calculate_common_stats`, `monster_to_client`), so
  `calculateDamage` already reads it. Only one mob is discounted, though poison can hold several.
- **The incumbent is `lastTankPick`, not the worn gear** (2026-10-16). Against the worn gear, luck
  gear put on for a kill never came off: `cloverstud` (luck, vit) scores the same as nothing, and
  `cearring`'s int is worth ~1% of heal, under the 5% bar. A tanking priest on fireroamers wore
  cloverstuds all the time. `pickFireballGear` still uses the worn gear (min gain 0, ties only).
- **The existing overrides still win:** luck and exp gear, sanguine
  re-application and jacko in the heal grace window. The pick only replaces the defaults
  (`PRIEST_DEFAULT_GEAR`). Off tank the heal pick below takes its place.

### Off tank the priest scores its gear by mp and time per heal (`pickHealGear`, 2026-10-16)

The amulet was a hard-coded `intamulet`, so a `heartwoodlocket` (int 10, frequency 5,
mp_reduction 5, armor 30, hp 300) came off on the next tick although it out-heals an intamulet +5.
Now every slot but the mainhand takes the owned item with the lowest **mp per heal ÷ heal per
second**, through the same `pickGearByScore` and `projectStatsWith` as the tank pick. It is the
base layer under tank, fireball, luck and xp gear and every situational rule above.

- **Heal** is `heal` × `healMitigation` averaged over us and the allies in sight
  (`getAlliedNames`), so rpiercing counts against the healees' resistance, not only ours.
- **Mp per heal is what the server charges:** `consume_mp` takes `mp_cost × (1 − mp_reduction /
  100)` for every attack and heal, and `calculate_player_stats` adds `rpiercing / 15` (apiercing
  for physical classes) to `mp_cost`. Both are projected. The two factors weigh the same: 5%
  mp_reduction is worth 5% heal.
- **jacko loses to that.** At CowTheMooh's numbers, jacko +5's 95 rpiercing adds ~6 mp per heal
  (+8.5%) for ~5% more heal on a 240-resistance ally, so `healGear.orb` in the grace window is
  usually the worn orb, and the jacko/test_orb swap stops.
- **The incumbent is the `PRIEST_DEFAULT_GEAR` item, else the worn gear, min gain 1%**
  (`HEAL_GEAR_SWAP_MIN_GAIN`). Gear with no heal stat ties, and a tie keeps the incumbent, so the
  stat-less orbs (no default) do not flip each heal. The 1% absorbs the drift of int's worth as
  the mainhand swaps between lmace and firestaff, which scales item attack.
- **Why the default and not the worn gear (2026-10-23).** Against the worn gear, luck gear put on
  for a kill never came off, the same trap `lastTankPick` fixed for the tank pick. `ringhs` (luck
  8, int 4) replaced both zappers. The zapper's extra int is worth about as much heal as its
  rpiercing (`mp_cost` + rpiercing / 15) costs in mp, well under 1%, so `ringhs` stayed, `hasZapper`
  was false, and an off-tank priest never zapped. A tanking priest was unaffected because the
  tank pick scores the zapper's 30 resistance.
- **Not modelled:** hp, armour and resistance for our own survival (the tank pick owns that),
  mp_reduction's saving on skills, the zapper's zaps. The zapper keeps its rings because it is the
  tie-winning default; a ring that out-heals it by 1% would take a slot and `getZapTarget` stops.
- **Class bonuses are already in `item_info`** (2026-10-23). Some items carry a per-class block,
  e.g. the Laughing Grimoire (`laughingbook`, a `source` offhand): int 22, mp 200, plus
  `priest: {int: 20}` and `mage: {crit: 4, critdamage: 25}`. `item_info` passes
  `class: character.ctype` to `calculate_item_properties`, whose `adopt_extras` *adds* that block
  to the base, so a priest sees int 42 (+5 per compound level) and a mage int 22 with the crit.
  Int is the priest's main stat, so the heal and tank picks score the book with no special case.
  Checked against the live client's `stats.js` and `data.js` (game_files/18183).

### Luck, exp and the ghost heal (`calculatePriestItems`, 2026-10-15)

Priority, highest first: the situational rules (pinkie, heal grace, crypt, sanguine), then
luck or xp gear, then the fireball or tank pick, then the heal pick, then `PRIEST_DEFAULT_GEAR`. Luck and xp
gear are picked the same way for every slot, rings and earrings included (`pickStatGear`): the
owned copy with the most of the stat, a copy per slot of a pair, the mainhand only one-handed.

- **Luck** is worn whenever `shouldWearLuckGear` holds (our target near death, or one we kill in
  two hits), tanker or not, unless we are in danger (`isPriestInDanger`): burned, or under 50% hp
  (`PRIEST_LUCK_MIN_HP_RATIO`). Then the tank or heal gear stays on so the priest heals up first.
  Note: luck gear goes on once the threshold is reached, so a tank in luck gear takes the last
  15% of the mob's life with less defence; accepted, since danger still pulls it back.
- **Exp** gear is worn only off tank, in the old ≤10% window or whenever the party in sight kills
  the target from full hp within two volleys (`isPartyQuickKilling`, `PRIEST_EXP_KILL_VOLLEYS`),
  where the priest has nothing to heal.
- **Ghosts:** the first heal on a ghost without `s.healed` drops essenceoflife on the server. The
  priest heals it with pinkie, a wand with no attack, so the heal is the server's floor (item
  attack 5) and barely refills the ghost. Pinkie is two-handed, so the offhand is left empty.
- **Leaving pinkie: mainhand first** (`buildEquipPromises`, 2026-10-16). The tank pick skips the
  mainhand but still picks an offhand, so in the merged suggestion `offhand` came before
  `mainhand` and was sent first, under pinkie: `cant_equip`. When the penalty budget only let one
  equip through, that was always the offhand, and the priest stayed on pinkie. Equips now go
  mainhand first, and an offhand is dropped while the mainhand it would sit under (the incoming
  one, or the held one if none is sent) is still two-handed.
- **Not modelled:** crit, `output`, mp, stresistance, and the class offhand modifiers (speed
  only). The heal is scored on ourselves, so our own resistance weighs on it; heals on the rest of
  the party would not lose that.

### Burn, poison and the fireball (2026-10-15)

- **Burn from a mob's `burn` ability** is scored as always on (`fightBurnDps`): we AoE packs, so
  procs land faster than the 5s burn wears off and the resist chance stops mattering. Only the
  carry-over firesistance cuts (`burnIntensityCap`) is left, and only the worst burner counts,
  since one burn holds at a time. This replaced the hardcoded "orba while tanking and burned".
- **Poison is not scored.** Held on the same way, it cuts every heal to 25% whatever is worn, which
  divides every candidate's score alike and cannot change a pick; pnresistance only buys resist
  chance and duration.
- **The multi_burn fireball** (Dragold and co.) is a charged hit: `mob.s.multi_burn.ms` counts
  down, then a 4000 magical fireball hits every player within 480 and tries to burn. So its gear
  goes on only for that hit: within `FIREBALL_GEAR_LEAD_MS` (1.5s) of it firing, every slot but
  the mainhand takes the least `fireballDamage` (hit through resistance, plus the burn unless
  firesistance resists it), ahead of the tank pick and with luck and xp gear held off.

## The tank pick reads raw damage in view (`rawPhysicalDmgShare`, 2026-10-15)

With both a warrior and a priest, `assignRoles` gives the warrior the tank once physical is over
half the damage. It used to read the party's mitigated damage taken (`avgPartyDmgTaken`), and on
bats + mvampire the warrior and priest kept trading the tank. That number moves with the tank's
gear (armour cuts the physical side, wbookhs the magical side), and with every bat that dies or
picks up aggro, since only mobs already on us counted. Now it is attack × frequency of every
monster in view that targets a party member or no one, with no mitigation, so gear and aggro
cannot move it. It holds no state, so every character still works out the same tanker. With
nothing around the share is 1, so the warrior tanks, as before.

### Partyheal leaves mp for normal heals (`partyHealMpFloor`, 2026-10-17)

`partyheal` costs 400 mp on a 200 ms cooldown, and was gated only at its cost plus 400. Whenever a
trigger held (an injured ally out of heal range, say) it fired about five times a second down to
800 mp and left the priest no mp to heal with. It now needs its cost plus
`PARTYHEAL_RESERVED_HEALS` (20) normal heals at the current `mp_cost` after `mp_reduction`, or
`PARTYHEAL_MP_MARGIN` if that is more. The merchant's `party_heal` request is held to the same
floor.

### The heal budget nets off the warrior's lifesteal (`healLoad`, 2026-12-06)

Every "can the healer keep up" check (the priest's taunt gate, `isOutHealed`, pulls, agitate,
`isAllyInEmergency`) compared the full damage on each ally with `healerHps`. A lifestealing warrior
heals part of that himself, so the priest taunted less than it could. In server.js lifesteal is
`ceil(min(damage, target.hp) * lifesteal / 100)` per target hit, inside the splash loop, so
explosion splash hits refill hp too. The warrior publishes `lifestealHps` from
`warriorFightModel` on his worn gear against his target (main hit plus splash), only while it is in
attack range, and `LIFESTEAL_CREDIT.share` (0.8) of it counts. `healLoad` subtracts it, capped
at the ally's incoming damage, and drops a rate older than `staleMs`, so a warrior who stops
picking gear stops counting. Raw `avgDmgTaken` is left alone: harakiri and the warrior's own gear
score (which adds lifesteal itself) need the raw number. Calls that filter by damage type are
not netted, because lifesteal is not split by type.

### Splash is read with `||`, not `??` (`splashOf`, 2026-10-17)

`calculate_item_properties` starts every stat at 0, `explosion` and `blast` included, so on an
`item_info` both are always present. `explosion ?? blast` returned the 0 explosion of a magical
`blast` weapon: the gstaff's splash scored nothing, and with 15 plantoids packed around the target
the mage ranked firestaff (burn) 6516 over gstaff 6304 and never took the blaster.
`getMaxBlastRadius` had the mirror bug (`blast ?? explosion`) for physical `explosion` weapons.
Both go through `splashOf`, which uses `||`.

### The priest pulls past its courage (`FEAR_AFFECTS_HEAL`, 2026-10-17)

The server's `calculate_player_stats` sets `fear` to how far each damage type's count of mobs on
us exceeds its courage. Fear cuts speed (20, 40, 70… per level) and attack (to 60/40/20%), and cuts
heal the same way only under `mode.fear_affects_heal`, which is off. A priest's job is the heal,
so its taunt and zapper pulls (`isPullBrave`) skip the courage check while `FEAR_AFFECTS_HEAL` is
false; the heal-capacity checks still bound them. Flip it to true if the server turns that mode
on. Warrior pulls and cleave keep their courage checks.

### dreturn only answers a direct melee hit (2026-10-17)

The server's `commit_damage` returns `dreturn` only for an attack's main target (`first`), from an
attacker with range under 75, on physical damage. Splash targets come after the main one in the
same loop, so they never trigger it, and a mage never does. So the warrior no longer skips targets
with a porcupine in splash radius, nor drops the pull strategy near one; `MELEE_IGNORE_LIST` still
keeps melee off hitting it directly, and agitate and cleave off it. cburst skips it too, by
request: it is about not pulling the porcupine, not about dreturn.

### A farm can pin its tanker (`tanker`, 2026-10-17)

A `FARMS` entry's `tanker` (`getFarm().tanker`) takes the tank on the configured farm spot (within
`FARM_SPOT_SLACK` of `getFarm()`), right after the boss-drag rule. It reads the shared
spot, not a character's `ownMap`, so every character settles on the same tanker. A global pin
was tried and dropped because it leaked into every other farm and event; off the spot the
damage-share pick above still decides. Leave it out when a farm has no preference.

A farm's `warriorHeld` (ent at the plantoid farm) splits the tank: on the farm spot the warrior
taunts those mobs off anyone in the party, the merchant's drag included, once they are within
`WARRIOR_HOLD_RANGE` (150) of the spot, so the drag ends there first, and focuses them; mobs
already on him stay his anywhere. All of it (`getWarriorHeldMobs`) holds whether or not he is
TANKER, while the priest tanks the rest. `getFarmMobOrbit` counts him as the tanker of a held mob,
so the kite walks it back to the anchor and orbits there, as the TANKER does with a farm mob;
without that he orbited the ent wherever he met the drag. The held-mob
taunt comes before the tanker gate and the 3000-damage cap of the ally peel, which an ent (3600
physical) would fail.

Beyond the held mobs the warrior off-tanks while the farm's `tanker` is someone else and he is on the
spot (`getOffTankTauntTarget`): he taunts physical mobs off the fighters (`partyMems`, so never a
merchant drag), hardest hitter first, for as long as `hasCourageFor` holds, so his physical
courage (5) is the amount he takes. Mobs over `OFF_TANK_MAX_MOB_DPS` on him, cooperative mobs and
`MELEE_IGNORE_LIST` stay with the tanker.

A tanking priest orbits the anchor whatever he targets (pull target, healee, a mob on someone
else) while it is within his reach of the anchor, and goes to it only beyond that
(`getFarmMobOrbit`); orbiting each target he drifted into the porcupine spawn next to the
plantoids. His taunt pull skips `MELEE_IGNORE_LIST` so porcupines do not block the warrior's
cleave and agitate; the zapper still pulls them.

The priest's `getAbsorbTarget` skips the warrior only while a `warriorHeld` mob is on him
(absorbing pulled his held ents straight back; absorb takes every mob on the target, so one ent
blocks the whole absorb), or while the priest himself is in `isAllyInEmergency`, which is the case
in which the off-tank taunt pulls mobs off him (absorbing those back would ping-pong).
Otherwise a warrior who isn't TANKER gets absorbed like any other member. (2026-10-22: the
skip used to cover anything on the warrior while he off-tanked on the farm spot, so with the
priest tanking, ordinary mobs that wandered onto the warrior stayed there.)
`isAllyInEmergency` moved from basic_warrior.9.js to strategic_fn.11.js for this.

## Ranger stalls with no penalty_cd (`getShotPlan`, 2026-10-16)

Two ways the ranger skips shots while `penalty_cd` is clear:

- **A multishot that hits nothing still costs the full cooldown.** Server side (`server.js`, skill
  handler), the 3shot/5shot branch skips every id that is gone, dead or out of range on arrival,
  then rejects with `no_target` and the "no hits" floating text. It never sets `cool = false`, so
  `consume_skill` still charges the mp and the attack cooldown, and the client gets a normal
  `skill_timeout`. A single attack does not have this problem: a missing target gets `disappear`,
  and a far one gets `too_far` with no cooldown taken. The server range check is
  `range + player.xrange`, and a shot that reaches into xrange spends some of it, so mobs right
  at the edge of the client's `inRange` can drop out by the time the shot lands. Open: no margin
  added yet. Look for "no hits" over the ranger to confirm this one.
- **No plan while the attack is up.** `getShotPlan` kept a crabx `fightTarget` even when it was
  out of range, and took `potentialTargets[0]` even when it was unsafe. Either one made the
  single-shot branch return null while another safe mob was in range. A parked ranger does not
  walk toward a crabx past 400 of the boss, so this stall could last. Now the crabx is only kept
  while it is in range and safe; otherwise he takes the first safe candidate.
- **The warrior had the same gap** (`planFight`, basic_warrior.9.js). His in-reach fallback was
  only worked out in pull mode on a non-crabx target, so a crabx out of melee left him with
  nothing to swing at. That hurt as tanker, anchored to the crabxx center or the boss. Now the
  fallback is worked out in every mode, as mage, rogue and priest already did: the crabx stays the
  focus, and he swings at another aggroed mob in reach.

## Pinned targets (`engage(target, { isPinned: true })`, 2026-10-16)

Each class's own target pick (`planFight` for warrior and mage, `getShotPlan` for the ranger)
swaps the strategy's target for the best pull or AOE mob. An event strategy that picks its target
on purpose, as crabxx does with its highest-hp crabx, pins it, and those picks keep a pinned
target (`isPinnedTarget`). `selectFightTarget` records the pin when a strategy claims the tick,
not when the tick starts, so a target keeps its pin while a strategy awaits a smart move. This
replaced the `!target?.mtype.includes("crabx")` checks in each class. The crabxx kite anchor in
`resolveKiteTarget` really is crabxx-only, so it uses `isCrabxxMob`, which reads the adds from
`G.monsters.crabxx.spawns`.

Since 2026-10-21 the rogue's pull pick and the priest's `refineTarget` keep a pin too. The
priest's poison pick yields to the pin, but its tanker pull (`targetToTaunt`, e.g. the xscorpions
around mrpumpkin) still beats it, so a pin like crabxx's crabx doesn't stop the priest gathering
adds.

`PRIORITY_MOB_IDS` (slenderman, grinch) don't go through the pin. The warrior's and rogue's
`planFight` and the priest's `refineTarget` open with `getPriorityBossInView()`. While one is in
view it's the focus, ahead of held mobs and the priest's pull, and they swing at nothing else while
it's out of reach, so the rogue's `change_target` stays on it and `hitAndRun` closes the gap. The check
reads the entities on every pick, so it doesn't depend on the tick's pin or `fightTarget`.
Mid-trip the classes still take `getEnRouteCast`. `usePriorityMobStrategy`
(special_mob_fighter_strat.28.js) still heads the chain, so the tick, and any trip in the chain,
are taken over too. Both bosses are `cooperative`.
`getTarget` only preferred grinch through `getMonstersOnDeclares`, and every class pick and higher
strategy could beat that.

## One cooldown lead for every skill (`leadSkillTimeout`, 2026-10-17)

The server's `consume_skill` sends a `skill_timeout` socket event for every skill that goes
through, the attack included, before the skill's own response. The client sets `next_skill` from
it about half a round trip late, and the next cast needs another half to arrive, so it may go out
one round trip early. `leadSkillTimeout` hooks that event and leads every cooldown by the
fastest recent ping, `Math.min(...parent.pings)`, as ALClient's `PingCompensatedCharacter` does
in its one `setNextSkill`. The per-call `reduce_cooldown(..., character.ping * 0.95)` and the
class `reduceCd` helpers are gone, or they would lead twice. `character.ping` is the average of
the last 40 pings, so a lead of 95% of it arrived early whenever a trip beat the average: the
candy-swap log caught attacks rejected with `cooldown`, a few ms short, while the canes still
went on. The handler sits on `parent`, so a CODE restart takes the old one off first, since
`parent.socket` outlives the script.

A rejected cast never fires `skill_timeout`. It comes back as a `cooldown` `game_response`, and
the client only shows "WAIT". `attackErrorHandler` sets the next try from now:
`skill_timeout(place, ms - minPing)`. Shifting the old `next_skill`, which was about a round
trip in the past by then, sent the retry half a trip early, into a second rejection.

Potions keep their own lead in `potionLoop`, since their cooldown comes through `pot_timeout`,
not `skill_timeout`.

`attackSpeedCompensate` is gone too. The server never keeps the cooldown from the time a shot went
out. It checks the next attack against the current `attack_ms`, measured from the last attack,
and every change to `attack_ms` (a weapon swap, cupid and bow, frozen, poisoned) sends its own
`skill_timeout {name: "attack", reason: "attack_ms"}` correction, which `leadSkillTimeout` leads
like any other. The ranger's snapshot-and-shave after each shot either got overwritten by that
correction or, when the correction came first, cut an already correct cooldown and drew a
`cooldown` rejection. The same correction is what used to wipe the ping shave after a candy
swap-back, and the listener now leads it with no extra call.

## One respawn per death (`respawnWhenReady`, basic_function_loot.48.js, 2026-10-17)

Every class loop used to call `respawn()` on each tick while `character.rip`, and the server
answers each early one with `cant_respawn {ms}` until its `rip_time` (12s) has passed, so a death
sent dozens of respawns and sometimes got the character disconnected. Now `handle_death`, which
`runner_compat.js` wires to `character.on("death")` in the browser and in every caracAL character
thread, calls `respawnWhenReady` once: it sends one respawn and, on `cant_respawn`, one more after
that `ms` plus `RESPAWN_RETRY_PAD_MS`. `isRespawnPending` keeps a second caller from stacking
another. A failure with no `ms` (`cave_rescuer`, `invalid`) is not retried. A character already dead when the script loads never
fires `death`, so `respawnOnceDead` looks for `character.rip` once a second for the first
`RESPAWN_DEATH_CHECKS` seconds.

**Harakiri does not fire `death` either** (the event comes from the client's `rip_logic`), so
after dropping its 12.5s timer harakiri characters stayed dead. Every harakiri now goes through
`commitHarakiri`, which starts the same `respawnOnceDead` checks right after it, so the respawn
goes out once the server's `rip` has come back. A polling `character.rip` interval was turned
down for this.

**A harakiri is sent once and watched for 30s** (`HARAKIRI_DEATH_CHECKS`, 2026-10-20). `suicide()`
runs every 100ms and also fires on `character.ping > 600`, so it harakiris on a slow socket: it
used to re-send every tick until `rip` came back (about 20 sends for a 2s delay), and the 5-check
window gave up after ~4s. A `rip` that arrived later left the character dead for good, since
harakiri fires no `death`. Now `commitHarakiri` holds back for 30s after a send, or until
`respawnOnceDead` sees the `rip`, and watches for those 30s. A late harakiri after a mob kill is
harmless: the server returns early on a dead player, and the mob kill's `death` respawns as usual.

**Respawn backstops: a reply timeout and the class loops** (2026-11-04). A ranger killed by a
stacked crabxx hit stayed dead with no cause found in code: on paper the server sends the death
like any other, the `death` event fires, and every `respawn` branch replies. The two ways left
are both silent:
- **A `respawn()` that is never answered pins `isRespawnPending` for good.** Client deferreds have
  no timeout. The `respawn` queue is FIFO, so one orphan also makes every later reply settle the
  orphan instead of the newest call. Now `respawnWhenReady` races the reply against
  `RESPAWN_REPLY_TIMEOUT_MS` (5s) and resends while `character.rip`. Even with an orphan in the
  queue each resend still reaches the server, which respawns once `rip_time` is up, and the next
  call stops on `!character.rip`.
- **A `death` that never reached the thread** (e.g. a reload past `respawnOnceDead`'s 5s window).
  Every class loop's existing `character.rip` branch now calls `respawnWhenReady()`. That is not
  the polling interval turned down above: no new timer, and while a respawn is pending or waiting
  out `cant_respawn` the call is a no-op, so it sends nothing extra.

## Kill-triggered special mobs (`SPECIAL_MOB_IDS`, `MINI_BOSSES_TO_SCOUT`, 2026-10-18)

Six mobs are spawned by a server-wide kill counter, not by a respawn timer (`respawn: -1`). On each
kill, `server_functions.js` checks `stats.kills[parent] > edges.next_<mob>`, advances the edge by
`events[<mob>] * Math.random()`, and calls `spawn_special_monster`:

| mob | kills counted | where it appears | moves? |
|---|---|---|---|
| `goldenbat` | `bat` | any `cave` pack | roams |
| `goldenbot` | `targetron` + `sparkbot` | a uhills targetron/sparkbot pack | roams |
| `cutebee` | `bee` | any `main` pack | roams |
| `paledino` | `odino` | the mforest odino pack | roams |
| `manyeye` | `oneeye` | the level2w oneeye pack | roams |
| `mimic` | `kobold` | one of the two ucliffs kobold packs | stays put (`roam: false`) |

The last three (the "rare variants") only spawn while none is alive (`!monster_c[v[0]]`), so an
unkilled one blocks the next. Their spawn spot is the parent pack's `boundary`, which is why the scout
checks `getMonsterSpawns(<parent>)`. The mimic has `aggro: 0`, so it will not chase a passing scout.
Because the mimic stays where it spawned, both kobold packs have to be checked.

**Goldenbot is not walked away from (2026-12-25).** The `rareMobHere` hop rule holds the realm while
the fighters' report of it is under 30s old and no stranger holds it. A walk to a scouted mob also
stops for a different special mob in sight.

## Reflective mobs (`isReflective`, 2026-12-25)

server.js `complete_attack`: a magical hit rolls `reflection`%, and a bounced one lands on the
attacker with its `info.conditions` intact. So a bounced curse curses the priest, and a bounced
poison proc cuts the heals he receives to 25% for 5s. Physical hits never bounce. From 5% up
(sparkbot and iceroamer 8, slenderman 96, goblin 99, tiger 100):

- the priest never curses them, and `getNextPoisonTarget` skips them, so poison gear earns nothing there;
- the priest holds his attack on them while any poison gear is worn (`isPoisonBounceRisk`), and
  hits something else in reach. Heals, taunts by skill and the zapper go on;
- the mage shoots them last, after co-op mobs and everything that does not reflect.

## Cavalry on oneeyes (`merchant_cavalry.35.js`, 2026-10-20)

Server rules, upstream `node/logic/cavalry.js` and `G.items.tracker.cavalry`:

- **Item:** `tracker` (Tracktrix) or `supercomputer` in the bag. The CODE call is
  `interact("cavalry")`, which emits `interaction {type: "cavalry", request_id}`; `callCavalry`
  sends that itself so it runs the same under caracAL.
- **Veteran account** (highest character on the account ≥ `newcomer_level` 80): the call takes the
  `max_targets` (3) nearest mobs within `range` (320) of where we called, for `duration` (15s).
  Targets are fixed at call time, so the pack is tagged first and called once. A mob must target
  the caller or a party member, be `min_level` (3)+, and not be a special/cooperative/boss spawn.
- **Guarded:** a mob with any active player of level ≥ 80 within `veteran_range` (150) is skipped,
  **the caller included**, and it's rechecked on every cavalry swing. The server measures this
  centre to centre (`simple_distance`), while CODE `distance()` is the gap between hitboxes, which is
  why a mage at ~140 `distance()` still got through on a fairy (which never closes in). An 80+
  merchant has to keep each tagged mob over 150px away by centre, hence `cavalryCentreGap`.
- **The call ends** when the caller dies, logs off, or goes more than 320px from the call spot.
  A guarded mob only pauses the cavalry on it; the call itself keeps running.
- **Cooldown:** `cooldown_base` 10 min + 1 min × level, level being the account's highest
  character or anyone within 150px of the fight (~106 min at 96). It's per account, across every
  server. It is written only after the mob checks pass, so "cooldown", "no_monsters" and "guarded"
  refusals cost nothing: `probeCavalryCooldown` asks from wherever we are as long as nothing in
  range targets us or the party. Every reply with `cooldown_ms` goes to `set("cavalryNextCall")`.

Oneeye (level2w, `grow` spawn of 5): 480 atk × 3/s, range 40. Its `stone` ability stones its
target every 6.4s for 4s, **at any range**: no moving, attacking, potions or skills. Each oneeye
runs its own timer, so 3 on us leave ~5% of the time free.

Since 2026-10-30 the run takes **one** oneeye (`canHoldCavalryMob`: `totalMobDps × 5s ≤ 80% hp`).
A pack of 2–3 kept the 80 merchant inside 150px: the old retreat stayed within 100px of the call
spot, and every stone let a mob walk 96px in. Now:

- `hasCavalryReach(getAttackWeaponReach())`, the ent drag's reach, must cover `CAVALRY_TAG_GAP`
  (veteran_range + 30); the loop skips the run otherwise. `distance()` never exceeds the centre gap,
  so standing at a centre gap of `reach` is always in reach.
- `tagCavalryMob` shoots from `min(reach, CAVALRY_KITE_GAP)` until the mob targets us,
  `clearCavalryCallGap` steps back if it is inside `CAVALRY_TAG_GAP`, then the call goes out.
- `holdCavalryFight` keeps `CAVALRY_KITE_GAP` (150 + a stone's 96px walk + 20 = 266) from the mob,
  within `CAVALRY_ORBIT` (280) of the call spot, so the merchant stays inside the call's 320.

Nothing else moves the merchant meanwhile: `hitAndRun` only kites it on `DUTY.EVENT`, and the
snipe, scare and stand all skip on `DUTY.CAVALRY`. Interaction has no stun check, so the call still
goes out while stoned. When the run ends, releasing the duty lets the tick's `scareAwayMobs` shed
whatever is left.

**Tag timing (2026-11-15).** Checked against the server and client 18285:

- **Chase speed is 38.6, not 24.** A monster with no `charge` gets `speed × 1.6` (rounded) in
  `old_common_functions.js`, plus `level × 0.16` on a `grow` spawn; × 0.7 at night (28). A 4s stone
  lets it walk ~155px, so `CAVALRY_KITE_GAP` (built on 24) can't keep it past 150 through a stone.
  At 88 speed the merchant regains ~120px in the 2.4s between stones and loses 155 in each.
- **The cavalry kills fast:** ~477k/s on one oneeye (`cavalry_prepare` stats; the mage fires 3
  shots per swing), so a level 4 (1.05M hp) dies ~3.1s after the call, level 6 ~4.0s.
- **The stone timer is visible.** Monster ability timers live in `monster.s` (`{ms, ability}`),
  start at a random phase at spawn, and keep cycling with no target (they just stone nobody). `s`
  goes to the client, which counts `ms` down each frame and deletes it at 0 until the reset arrives.
- Untimed, a sim of the lv81 merchant (500 armor, 11k hp, 88 speed, 220 reach) on a level 4 lost
  ~7% of day runs: a stone within ~0.45s of the tag froze him 210px out, the oneeye walked inside
  150 and stayed there, and the call expired on a ~340k hp oneeye. So `tagCavalryMob` shoots only
  while `s.stone.ms ≥ CAVALRY_TAG_STONE_MS` (half the cooldown); levels 3–6 need just 0.3–0.7s.

## Kane's luck on coop bosses (`waitOutBossAtKane`, daily_event_fighter_strat.26.js, 2026-10-20)

Kane (`citizen0`, `$Kane`, roams main) has `aura: {luck: 200}`. Every 2s the server gives every
player within 320px a `citizen0aura` condition carrying that luck for 6s, and `resend` recomputes
stats, so it lands in `xluck` and `luckm = 1 + xluck / 100` gains +2.0. A cooperative boss
(`issue_monster_awards`) rolls `drop_something(player, monster, share)` for every contributor
with share > 0.0025 who is online on the realm, with the same-map check commented out, and the
item roll is `random() / (share × luckm × level × mult) < rate`. So a contributor anywhere on the
realm rolls its share with its own luck at the moment of death: Kane's aura multiplies the chance
by `(luckm + 2) / luckm` (2.3× at 50 luck). Coop points never decay, so leaving keeps the share.

The trigger is earthiverse's `KaneEventBossMoveStrategy` (adventureland-bots): the boss's hp is
sampled every tick (in sight, else `server.status`), time to death is hp ÷ the damage rate over
the last 5 min, and the mage leaves once `character.s.coop.p ≥ 300k`, death is ≤ 45s out, and 3+
strangers (not ours, not party) were on the boss within 10s, so it still dies without us. It goes
back when the hp stalls 60s, the estimate passes 120s, or the boss is still alive 60s after it
left (`KANE_MAX_STAY_MS`, 2026-11-01). It leaves only once per spawn (`track.kaneLeftAt`, cleared
when the hp jumps back up). Without that, an optimistic estimate would send it straight back to
Kane after every return. Magiport only pulls another player, so
the mage walks. Kane's spot is `$Kane` in sight, else the merchant's `noteRoamingNpcs` sighting
for this realm (5 min fresh). The store is keyed realm → NPC id, so each realm keeps its own;
`getRoamingNpcSpot(id, realm)` reads any of them. There the kite parks on Kane (`getKaneParkSpot` → `withParkSpot`)
and the mage shoots whatever free mob is in reach, so it never orbits out of the 320px aura.

## When a oneeye is surely level 3 (`getCavalryMobReadyAt`, merchant_cavalry.35.js, 2026-10-20)

Server mlevel loop (every 16s): a monster with **no target** levels once
`max(180s, max_hp × 30ms) × 2^((level − 1) × 0.3)` has passed since `last_level`, which every
level-up (and the spawn) sets to now ± 50s. `max_hp` grows by `hp / 2` per level. Oneeye: 1 → 2
in 3.5h, 2 → 3 in 6.5h, 3 → 4 in 10.6h. A targeted monster is skipped (its timer keeps running
but it can't level while farmed), `grow` temp spawns are removed at the threshold instead of
levelling, and a killed one respawns at half its level.

The client can't read `last_level`, but a mob first seen at level L levelled no later than that
sighting, so `since + Σ wait(l)` up to `min_level` (plus 66s for the tick and jitter) is a time
it is surely ready by. `noteCavalryMobLevels` keeps `{level, since}` per mob id per realm
whenever the merchant is on level2w (cavalry run or scout), and the loop waits for the
earliest of those, never sooner than 15 min after the last visit. A first sighting has no
history, so its bound is the full wait from then: conservative, but it only gets better.

## Native `town()` settles on landing (`useTownWithRetry`, 2026-10-21)

Upstream `2148cf2`..`43b2c8f` rewrote `town()` in `runner_functions.js`: it resolves
`{success: true}` on the `new_map` with `effect: 1` (a completed channel, same-map included) and
rejects on a failed `game_response`, an interruption, `rip`, a disconnect or a 10s timeout.
`useTownWithRetry` used to poll `character.c.town` and then check the distance to spawn 0. Both
are gone: the promise is the landing. A rejection now throws, so every `town()` call needs a
catch (`moveHome` in basic_merchant.5.js has one). caracAL picks the new runner up with the game
files (version 18183 already has it).

## Agitate only weighs mobs it can take (`isAgitatable`, 2026-10-21)

The server's agitate (`node/server.js`) redirects a mob only when its target is nobody, ourselves,
or `is_same(player, holder, 1)`: same owner or IP, same party, same `s.coop.id`, same team. A mob
on a stranger outside all of those is skipped and never comes to us. `usePullSkills` used to judge
every mob in range, so a stranger's mob nearby failed `nobodyElseTanking` and the warrior never
agitated. `mobsInAgitateRange` now keeps only `isAgitatable` mobs. Mobs on an outsider in *our*
party (e.g. Earth) are still taken by agitate, so they still block it: we let him tank.

## Halloween events (2026-10-21)

- **Headless Horseman** (nightly, 00:00 realm clock, 30M HP, roams `halloween`): a simple boss,
  first in `EVENT_FIGHTS`. Its Jack-o Walkers come from `G.monsters.horseman.spawns` like any
  minion. He is not on the home drop table, and his achievements go up to 500 kills. Until the
  season ends (2026-11-02), his `HOP_BOSSES` entry in server_hop.14.js stays, with `fatigueExempt:
  true`. That flag builds `FATIGUE_EXEMPT_BOSSES`, which `getExemptHopTarget` hops to ahead of the
  home-window and realm-fatigue checks (`IGNORED_REALMS` realms allowed).
  `trackedBossTypes` leaves flagged bosses out of the HP race. Remove the flag or comment the
  entry out to stop chasing him. Realm clocks differ by region, so
  several rides a day are reachable. No ride is skipped for low hp (2026-10-23): the goal is the
  kill achievement, so any live Horseman is worth a hop for some damage. Among foreign realms the
  one with the **least** hp left wins (2026-10-24, the user's call; it was most hp, the likeliest
  to still be up on landing). The fraction now reads the realm's `max_hp` before
  `G.monsters[].hp`. Live check at 17:0x UTC: ASIAI 93%, ASIAII 47%, so it picks ASIAII. A
  nearly dead one may die mid-hop, and the next tick picks the next live one. The hop loop goes
  to `getExemptHopTarget` whenever it is another realm, even off a live one here, with no margin
  (the user's call). **Home comes first** (2026-10-26, the user's call, reverting 2026-10-25's
  hp-only rank): a live home Horseman beats any foreign one and pulls the party home off one, and
  hp left only ranks the foreign ones. Two foreign Horsemen near the
  same hp can bounce the party, since each hop costs ~30s+ of riding. "Live here" alone only holds
  when realm data is missing.
  Realms in one region share a clock, so killing one Horseman often leaves a sibling realm's still
  riding. Under the old 15% hp floor that one was likely skipped, so the loop fell through to the
  home window (Mr. Green's respawn) instead.
- **The merchant fights the Horseman only at home** (2026-10-26, the user's call). His `horseman`
  `shouldJoin` in `MERCHANT_STRATEGIES` (slot 100) checks `isAtHomeServer()`. He still hops with the
  party. Abroad, hop sickness leaves his share, and so his drops, negligible. Meanwhile a same-owner
  merchant within 600px of a fighter (same map only) costs every cooperative kill tracker score
  (`calculate_monster_score`: −0.2/2, another −0.1/2 when he is in the party). That touches only
  `stats.monsters_diff`, not drops or shares, and it applies at home too.
- **Witch's Parcel sources** (server repo + live `G` v18183, checked 2026-10-26):
  - Gargoyle, row weight 10, 1 per pass, 12 rounds a day per realm. Horseman, weight 10 for 5 per
    pass. Trick or Treat, 10% of treats plus every 10th account-wide knock stamp, about 2.4 a day.
    Witch's Cipher (live `payout: {right: 1, crack: 50}`, the 50 once per account a day; the repo
    still has `fits: 1, crack: 4`). The Witch's craft takes 5 of each ingredient and 10k gold.
  - Cooperative rows roll per recipient at `10 × share × luckm` per pass (`shouldItemDrop`, capped
    at one per pass), with `1 + floor(qualifying / 10)` passes, where `share` is
    `points^0.65 / total`. So with equal shares the crowd size cancels out. Points
    (`add_coop_points`) come from damage dealt, healing ×1.8 (only on allies already on that
    monster), and damage taken ×0.25. They are **×5 on your home** realm without realm fatigue and
    **÷4 under hop sickness**, which also takes −80 luck. A foreign Horseman therefore pays roughly
    15× fewer parcels than a home one, which is why home comes first. Below a 0.0025 share there is
    no kill credit at all.
  - Graveyard wave points carry over to the Gargoyle (`halloween_events.js`), so area-damage
    classes score best there. In a fast Horseman burst a priest heals little and scores lowest.
- **Graveyard Rising** (every 2h at :30, spookytown): `fightGraveyard` sits right below Franky
  for the waves. Once the Gargoyle wakes (`server.status.graveyard.gargoyle`), `fightGargoyle`
  runs the same fight from above the Mr. Pumpkin/Mr. Green group, standing aside while Ice Golem
  or Franky is live (`GARGOYLE_OUTRANKED_BY`). Ice Golem shares a group with the pumpkins and
  Franky ranks below it, so a rank of its own couldn't sit between them.
  It fights in the mummy spawn, ghouls then zombies then the Gargoyle, with the graveyard's
  mummies last. Wave points carry over to the Gargoyle, so clearing waves is not wasted. It is
  in `PARTICIPATABLE_EVENTS` but not in the hop-staying lists: realm fatigue may still pull the
  party away mid-round. Mr. Green's drag spot is the graveyard itself, and he outranks
  `fightGraveyard`. So during a round `fightSimpleBoss` hands non-tankers any risen mob on one of
  ours (`getRisenOnAlly`) before the boss. The tanker stays on the boss: retargeting would end the
  drag, because `resolveKiteTarget` only anchors while the boss is the target, and cleave
  splashes the risen anyway. The schedule slot has `season: "halloween"`, so no Gargoyle after the
  season.
- **Trick or Treat**: `useTrickOrTreatStrategy` is ranked just below `useCryptStrategy`, above
  special mobs and farming. It knocks on home-realm doors from 03:00 realm time and stands aside
  while a cave run or gathering is underway. Events outrank it: an account only has 14 knocks a
  day, too few to hold up a fight for. The door helpers and the one-step `knockNextDoor` live in
  basic_function_events.53.js so the merchant shares them. His `knockTrickOrTreatDoors`
  (merchant_frenzinesss.100.js) runs last among his strategies, under the ERRAND duty like the
  anniversary visit, so `moveHome` waits between doors. It gives up the doors to any event or
  hard blocker, and stops after `KNOCK_ERRAND_MAX_STEPS` steps. A door counts as settled once knocked or
  refused, until the UTC reset. A trick's Ghost uses the plain ghost table (5% drapes, a rare
  pmace), so we leave it and walk to the next door.

## Curse on mobs strangers hold (`getCurseTarget`, basic_priest.2.js, 2026-10-21)

From 2026-07-26 to 2026-10-21, `getCurseTarget` only cursed mobs whose target was one of ours. In
a public coop fight (Horseman, Gargoyle, Mr. Pumpkin) a stranger usually holds the boss, so the
priest never cursed it. The target filter is gone. In `curseValue` the victim term now counts
only our people, so a mob on a stranger is worth cursing only when our party is hitting it. Curse
can't be resisted (`cursed` has no `defense`): +20% damage taken, −20% damage dealt, −20 speed.

## Witch's Cipher gathering (2026-10-21)

For the first 20 min of a round (`server.status.witchcipher.gather_end`), the ingredient goes into
the drop table of 16 monsters at 0.3% per 1k HP, multiplied by luck. Per kill at Luck 1: plantoid
36%, fireroamer 25%, wolfie 5.8%, spider 5.4%, ghost 3.6%. `WITCH_GATHER_SPOTS` sends each kind to
its best farmable spawn: spider/main, wolfie/winterland, plantoid/desertland, ghost/halloween.

- **Plan** (`getWitchGatherPlan`, basic_function_events.53.js): the round is cut into 5-min slots. Each
  slot goes to the kind with the least stock that hasn't had a slot yet this round, while any kind
  is under `WITCH_MIX_STOCK` + `WITCH_ELIXIR_RESERVE` (5 + 2). Once all are, each slot goes to the
  kind with the least stock. The first character to reach a new slot writes `witchGatherPlan`, so
  the whole party follows one pick.
- **Stock** (`getWitchStock`): the merchant's `witchStock` (bank + bag, published every 30s), plus
  every fighter's `witchBag:<name>` (its own bag, written each gathering tick). A fighter's bag can
  count twice for up to one tick after it hands the ingredients over.
- **Stuck at the farm (fixed 2026-10-24).** `getWitchGatherTarget` returned "any mob targeting
  one of ours" first, wherever the party stood. On USIV's 06:00 round the mage and priest stayed
  in `mforest` on odinos for the whole spider slot. The snapshot showed the tick owned by
  `useWitchGatheringStrategy`, with `target: "odino"`: some dino was always aggroed on someone,
  so the strategy never got past `engage` to the walk to `main`. The ally rule now applies only
  within `WITCH_GATHER_DEFEND_DISTANCE` (400) of the plan spot. The gather spawn boxes are about
  250–310 px from center to corner, so that covers them plus kiting room. The game's `distance`
  returns 99999999 across maps and instances, so the same check covers the wrong map. Beyond it,
  the target is the plan's own mtype or the walk.
- **Fighters**: `useWitchGatheringStrategy` ranks right after the cave run, above every event. It
  stands aside for a cave run, not an open crypt (2026-11-15). The 06:00/18:00 slots don't collide with the
  scheduled events, so in practice it outranks only the always-up Mr. Pumpkin and Mr. Green.
- **Party** (`witch` preset, 2026-10-22): the drop is 0.3% per 1k HP, so at equal damage every
  mob pays the same. A plantoid's 36% per kill is 120k HP of work. Every gather spot's HP
  supply (count × hp ÷ `respawn`) is far beyond what the party can kill (spiders 540k/min, ghosts
  0.9–1.6M/min, boars 576k/min), so the party's damage is the limit, and the overstock of
  embercoal (133 vs 18–38) comes from time spent on plantoids, not a better rate. While the
  round's `witchGatherPlan` slot is a `WITCH_RANGER_KINDS` kind (spider, ghost),
  `dynamicParty` picks `witch`. On EUI/EUII the home ranger (RANGER1/RANGER2) replaces the
  warrior; elsewhere the warrior stays (2026-11-03, the user's call, "warrior for now"). The ranger beats the warrior, whose single-target swings waste the dense packs, and the priest tanks. Spiders also
  walk slowly (speed 24), so a melee warrior loses time reaching each one. Embercoal and wolfie
  (Dark Hound) slots keep the default warrior party: plantoids hit for 640, and wolfie went to
  the warrior on 2026-11-01 at the user's request. The preset ranks just below `cave` and
  above Horseman, the same order `useWitchGatheringStrategy` takes. A swap costs one `deployCharacters` cycle (≤30s plus login), once per kind change.
  `isRangerWitchSlot` runs from `dynamicParty()`'s load-time call, before the witch section's
  `const`s exist, so it only touches hoisted functions (`getWitchRoundKey` is one for that reason).
  Luck was already covered: `shouldWearLuckGear` swaps in luck gear for the killing blow.
- **Spot** (`getWitchGatherSpot`): each ingredient names a `FARMS` entry and gathers on that
  farm's spot (`getAnchorSpot`): `at` pins a point; `between` takes the middle of those mobs'
  spawn centres; both are moved to a walkable point. Spider is pinned at main 1328,-80, the
  user's pick among the spider, bigbird and scorpion spawns. Their computed middle, about
  1290,-21, is not walkable (the nearest clear point is 1228,-39). Bigbirds and scorpions
  there become targets only once they hit one of ours. Wolfie stands between its two
  winterland spawns (about 90,-2033). Ghost stands between its three halloween spawns (about
  35,-1363, some 525px from the big one fvampire shares). Embercoal shares the `plantoid` farm spot.
- **Hold** (`isHeld`, spider and wolfie): `getHoldSpot` (basic_function_kiting.47.js) hands the
  gather spot and its mtype to `getFarmMobOrbit` in place of the `getFarm()` spot and mobs while
  the party is on that map. The tanker, whichever class holds the role, then circles the spot
  while a mob is on it and walks a stray one back, the same way it holds the farm spawn. On held
  spots `getWitchGatherTarget` ranks mobs by distance to the spot, not to the character. A pick
  nearest the character pulled the party deeper into the spawn with every kill, and since
  spiders are always in sight from the spot, the walk back never triggered. Ghost and plantoid
  slots chase as before.
- **The priest tanks the gathering (`assignRoles`, 2026-11-07, user's call).** Physical mobs made the
  warrior TANKER, and a melee tank can't hold the spider spot: 1328,-80 is 132px outside the spider
  box (x 700–1196) on purpose, to sit among all three spawns, and his reach of it is about 50px. The
  priest pulls from range and walks mobs back while the rest of the party follows. It applies while
  `getFighterWitchPlan` has a slot, to every kind, and stands aside for a priority boss in view.
- **Agitate gathers for a tanking priest (2026-11-07, user's call).** Off tank, the warrior may agitate
  anywhere while a priest TANKER is within absorb range (`isPullAbsorbable`, 240px), else not at all.
  Agitate (320px) takes every free mob and any on our party, and `getAbsorbTarget` then pulls them
  all to the priest. Until that lands the warrior holds the lot. His taunt pull stays tanker-only.
  Off tank only free mobs count toward a pull (`listOfNoTargetMonsterInRange`): counting everything not
  on him made the priest's absorbed pack look new, so he re-agitated it every cooldown. The damage gates (`MAX_MOB_DPS`, damage within
  healing) read `pullHolder`, the TANKER when he can see them, since that's who ends up tanking the pull.
  His courage gate stays his own, and caps a pull at 5 physical mobs. The priest's courage isn't checked
  (`FEAR_AFFECTS_HEAL`). A fairy over 320px away is out of the pull, so it no longer stops him agitating.
- **Walking a mob back (`getHoldWalkRadius`, 2026-11-07).** The lead was `radiusTotal`, 35px on the
  warrior. Monsters attack by hitbox gap and a spider's range is 32, so it stood and hit him and never
  followed. The lead now keeps the gap at the mob's range + 10, capped at his own reach so he keeps
  swinging. A mob out-ranging that cap (ent, 64) still won't follow.
- **Merchant** (merchant_witch.36.js): `attendWitchGathering` comes first in `MERCHANT_STRATEGIES`.
  It takes the `WITCH` duty (over an event duty) and stays within 200 of a fighter. The fighters'
  10s handoff in basic_function.7.js then sends him every ingredient, since none is on its keep
  list. The merchant never sells them: they are not `SALE_ABLE`, and purges only touch gear.
- **Hopping**: the hop loop never leaves a realm that is gathering. Foreign rounds are reached
  only by the early hop (see "Landing early for a foreign event"). Once gathering ends abroad,
  the "gathering is over" rule takes the party home. Until 2026-10-24 there was also
  `getWitchGatherHopTarget`, which hopped to whichever realm had the most gathering left (≥ 8 min,
  `WITCH_HOP_MIN_GATHER_MS`). It only checked that this realm wasn't gathering or brewing, so it
  ran ahead of every home check. It hopped USIV → USV while home had its own round: before ours
  started, or after our gathering ended with no brewing left. The party then gathered under hop
  sickness and came home fatigued. Removed; the early hop covers foreign rounds without either
  cost.

## Witch's Cipher brewing (`brewWitchCipher`, merchant_witch.36.js, 2026-10-22)

The live game is ahead of GitHub here (checked against caracAL's game_files/18183 and the MCP docs).
The repo says `payout: {fits: 1, crack: 4}`, but live is `{right: 1, crack: 50}`. A *new* mix pays 1
Parcel per ingredient in the right place, fitting or not. A mix already on the board pays 0. The
account's first crack of the UTC day pays 50, and a later crack pays its 5 right places.
`G.quests` doesn't exist live: the Witch is `find_npc("witch")`, halloween 858,-160.

`server.status.witchcipher.fit` is 256 hex digits, one bit per recipe: recipe n is bit `n & 3` of
digit `n >> 2`, and puts ingredient `(n / 4^i) % 4` in slot i, in `G.events.witchcipher.ingredients`
order. `WITCH_RECIPES` uses the same order. A set bit means the recipe is untried and fits every
clue of the whole round, not just the 30 the board shows. `getWitchCandidates` reads `fit`, and
works from the board only when `fit` is missing. Every other player's mix is in both.

`pickWitchMix`: until the account cracks today (`witchCrackedDay`), the 50 dominates. It guesses
only candidates, taking the lowest Σ n² over the 0..5 right-count groups (the fewest candidates
left on average); a tie goes to the most expected right places, since those are paid. After the
crack, any untried mix may be picked, by expected right places alone. A tie left after that is
broken at random (`pickBest`, reservoir style). A fixed order would pick the same mix as another
bot running the same picker, and a mix already on the board pays 0. A cracked recipe gives no
hint about the next: the new secret is uniform and the board resets. Simulated alone with 5 mixes
a day from an empty board: 37% crack, ~26 Parcels a day.

Brewing happens on the realm `isWitchBrewRealm` picks, since the account's first mix of the day
fixes its realm (`witchcipher_elsewhere` after that). In order: not here if the day is claimed
elsewhere; here if it is claimed here; else home while it still runs a round this UTC day
(`hasHomeWitchRoundToday`, which assumes so if the home lineup is unreadable); else wherever we
are.

From the server source (`node/logic/witch_cipher.js` in `kaansoral/adventureland_mongodb`,
`witch_cipher_status` / `witch_cipher_info`):
- `character.witchcipher` is `{day, mixes, mixes_left, parcels}`. It only exists while a round runs
  on the current realm and is nulled when the round finishes. It carries `server` only when the
  day is claimed on **another** realm, and then `mixes_left` is forced to 0. So `server` present
  means elsewhere, and `mixes > 0` without it means here.
- `witch_cipher_info()` works anytime: `{mixes, mixes_left, parcels, live, server}`. Here `mixes`
  is the rule's 5, not the count used, and `server` is set whenever a claim exists, this realm
  included. The hop loop needs the day outside a round, so `canBrewWitchAt` reads a `witchDay`
  copy of it, refreshed in the background at most every 5 min. `getEarlyHopTarget` only asks for
  the stay once a foreign round passes the 12–14 min window check, so that comes to about four
  calls a day, one per foreign round (simulated). Asking before the check made it every 5 min all
  day. A first tick with no data budgets the gather-only stay. Each call can log caracAL's
  harmless `Weird resolve_deferred issue: interaction`.
- The day is the UTC date, and a round belongs to the day it started on, even past midnight. The
  crack bonus is once per account per day (`!claim.cracks`). During Halloween home always
has a round, so foreign rounds are for gathering only. Once the Witch joins the daily rotation, a
day without a home round brews at the foreign round the early hop took us to. Abroad,
`isLastWitchRoundOfDay` is always true: there is no later round we'll be at.
It never spends the last `WITCH_ELIXIR_RESERVE` of a kind. The hop loop holds home while he can
brew, and `witchBrewDone` marks the round finished.

### Brewing is staged and one step per tick (2026-10-22)

The US4 06:00 round on 2026-10-22 brewed nothing (`mixes: 0`) but still wrote `witchBrewDone`.
The old routine was one `try` that started at `gather_end`: retrieve, walk, then a `while` loop of
brews. It had 8 minutes (`end` − `gather_end` = 480s) to get from the bank in `main` to the Witch
in `halloween` (858, −160), and its `finally` marked the round done however the attempt ended:
the window closing mid-walk, or a first `brew` refused for `distance`.

Now `canBrewWitchCipher` opens `WITCH_STAGE_LEAD_MS` (4 min) before `gather_end`, and
`attendWitchGathering` hands over its `WITCH` duty then. `brewWitchCipher` does one step per
tick: retrieve once per round, walk until within `NPC_REACH` (380 in basic_merchant.5.js, shared
with Xyn; the server's `B.sell_dist` is 400 for every NPC), wait for a narrow board (see below), then brew, waiting
`WITCH_BREW_SPACING_MS` (400ms) × `possible` / `WITCH_STRIKE_POSSIBLE` after each success, so
400ms per 64 candidates left: about 1.9s at 300, 400ms at 64, about 12ms at 2, and 6.4s after a
crack resets the board to 1024. A solo flush from a fresh board waits about 2.6s in all.
`server.status` already shows our last mix when `brew()` resolves: `witch_cipher_brew` resends
the bag and `player.witchcipher`, then `witch_cipher_publish()` → `broadcast_e()` emits
`server_info` synchronously, all before it returns, and the socket keeps that order. So the next
pick never sees a stale board (a mix already on the board pays 0). Until 2026-11-08 every brew
waited 3s, which left our clues on the shared board for others to use before our next mix.
`merchantAttackLoop` reschedules with `getLoopInterval()`, which can be 1ms, so a refusal waits the full
`WITCH_BREW_SPACING_MS` rather than resending every round trip.
The wait shrinks with the board because a clue on a wide board helps others little and the wait
can let their mixes narrow it for free, while a clue on a narrow one nearly hands them the answer.
Only `witchcipher_not_live` / `_no_mixes` / `_elsewhere`, or no affordable mix left, write
`witchBrewDone`. Any other refusal just waits out the retry.

The ingredients are `material`s, so the bank store puts them away through
`!isEquipable && !isBagSupply` (`IGNORE` only covers equipables). The retrieve happens once per
round, and a store after it would leave the bag-only pick empty and end the round. So
`isBagSupply` takes `isHeldForWitchBrew`: the four kinds stay in the bag while
`canBrewWitchCipher()` holds, whichever store runs (the tick's emergency store, `bankLoop`, or our
own). Once the round is done or over, they go back to the bank as before.

A nearly full bag doesn't stop brewing either. The gate is `character.rip`, not
`mustAbandonFight` (≤3 free slots), because letting go would hand the duty to the emergency store
mid-window. Brewing needs `WITCH_BAG_SLOTS`: one stack per ingredient (each stacks to 9999), plus
one for the payout. Parcels land in the bag as `witchparcel`, a gem that stacks to 9999 (confirmed
by the user in-game). Before retrieving, `bankStoreRoutine(true)` runs if fewer slots are free.
Before the walk to the Witch, it runs again unless `hasRoomForWitchParcels` (a free slot, or a
`witchparcel` stack already in the bag). Server-side (`witch_cipher_brew`, node/logic/witch_cipher.js),
a full bag does not refuse the brew: it consumes the ingredients and counts the mix first, then
`add_item` finds neither a stack nor an empty slot and silently drops the Parcels. If the bank is
too tight to take anything, he stays at the bank and the round passes without brewing. Nothing is
marked done, so the next round tries again.

Also from `witch_cipher_brew`, checked against the repo, which may lag live:
- The only time check is `Date.now() >= round.end`, so brewing is allowed during gathering too.
  See "Brewing waits for a narrow board" below for when he actually brews.
- `player.witchcipher` (`mixes_left`) is re-sent after every brew, so `canBrewWitchCipher`'s
  `mixes_left` gate stays live. The result also carries `mixes_left`.
- The reach is `B.sell_dist` (400) from the Witch, and brewing from the bank is `cant_in_bank`.
- The official guide's sample (`docs/guide/event-witchcipher.html`) walks to (858, −120), 40px
  below her, for the same wall reason `getStandablePointNear` handles.

## Franky and icegolem join the hp ranking (2026-10-23)

A Mr. Pumpkin or Mr. Green spawning mid-Franky pulled the fighters off Franky. `EVENT_FIGHTS` ran
`fightSimpleBoss(["dragold", "mrpumpkin", "mrgreen", "icegolem"])` above `fightFranky`, so any
live Pumpkin outranked him whatever his hp. `dynamicParty`'s `HP_RANKED_BOSSES` left Franky out
too, so the party preset swapped to Pumpkin's. Now all five compete on hp fraction, as the
merchant's `getEventToJoin` always did. A fresh Pumpkin doesn't pull the party off an 80% Franky;
one softened below him does.
- `HP_RANKED_BOSSES` (basic_function_events.53.js) is `[icegolem, franky, dragold, mrpumpkin, mrgreen]`,
  shared by the fighters and `dynamicParty`.
- One ranking: `rankLiveBossesByHp` (basic_function_events.53.js, loaded before `dynamicParty()`'s load-time
  call) sorts the live ones by `server.status` hp / `max_hp`, falling back to `G.monsters[].hp`,
  and to full when hp is missing. Fighters and the party preset both read it, so the preset
  always matches the boss being fought. `dynamicParty` used to divide by `G.monsters[].hp` alone.
- Fighters: `fightLowestHpBoss` walks that ranking and runs each one's own fight from
  `HP_RANKED_FIGHTS`: `fightFranky` for Franky, `fightSimpleBoss([name])` for the rest. It falls
  through to the next one if a fight doesn't claim the tick. Franky's strategy differs, so he
  can't just join `fightSimpleBoss`'s list.
- Crabxx stays outside the ranking, right after it. While shelled (`"1hp"`) his fraction barely
  moves, so he'd lose to any Pumpkin. He's daily and Franky/icegolem nightly, so they don't
  overlap anyway.

## Horseman party, ASIA, and leaving a foreign gathering (2026-10-22)

- `DYNAMIC_PARTY_PRESETS.horseman`: rogue + mage + priest on every realm (2026-10-26, the user's
  call; it was per-realm ranger/warrior presets, with this one on ASIA only). The rogue's `stack`
  debuff sits on the monster with no owner (`target.s.stack`, +1 damage per rogue hit up to
  `G.skills.stack.max` 2000, 10s), so on a crowded Horseman other players' rogues build it for ours.
  `PRESET_FIRST_BOSSES` puts his preset ahead of the HP-ranked
  Mr. Pumpkin/Mr. Green pick, which would otherwise win all season.
- The Horseman hop (`getExemptHopTarget`) also reaches `IGNORED_REALMS` realms (ASIAI, ASIAII) via
  `isReachableRealm(candidate, true)`. Every other boss still skips them.
- Brewing is home-only, so once a foreign realm's round reaches brewing, the hop loop goes
  straight home. That comes after the Horseman and gather-elsewhere checks, so a live Horseman
  or a fresh gathering still wins.
- The Horseman preset keeps the mage (since 2026-10-25), so he can magiport the party in on realms
  that kill the Horseman within a minute. With no warrior, `assignRoles` makes the priest tank. A
  per-server preset value must be an array or function: `getPresetMembers` resolves a string only
  at the top level.
- `BOSS_DRAG_ROUTES.horseman` uses Mr. Pumpkin's own spot (halloween -243,680, between the xscorpion
  and minimush spawns) and, like him, has no `releaseAtSpot`: the priest stays tanker and kites
  around the spot, so both bosses are fought in one place. The Horseman spawns among the north-west
  graveyard's 9 ghosts (-405,-1642), but `roam` carries him anywhere. Since 2026-10-25 the drag has
  `dragWhileLive: "mrpumpkin"` (the user's call): with no live Mr. Pumpkin there is nothing to
  share the spot with, so the walk across the map only costs damage time, and the priest kites him
  where he stands. `isDragWanted` gates only `dragToSpot`. The priest-as-tanker pick
  (`assignRoles`) and the take-back from strangers still apply. The take-back stays even with no
  drag, because a coop boss's hits earn its target `attack × dps_tank_mult` (0.25) coop points.
- Mr. Pumpkin outranked the Horseman at that shared spot (2026-10-25). `fightSimpleBoss` handed
  the Horseman back unpinned, so each class's pull-mode `planFight` picked again. `cooperativeFirst`
  ties two coop bosses, and `sortPullTargets` then takes the bigger cluster and the higher hp, which
  is Mr. Pumpkin (36M against 30M). The rogue's own comparator gives no real order for two coop
  bosses. The take-back loops (`getStolenDragBoss`, `getDragBossOnAlly`) also walked
  `BOSS_DRAG_ROUTES` with `mrpumpkin` first. Now `SIMPLE_BOSSES.horseman.isPinned` pins him, so
  every class's pick keeps him (Jack-o Walkers still come first, unpinned), and his drag route comes
  before Mr. Pumpkin's.
- **Home comes first for the Horseman** (restored 2026-10-26, the user's call). The 2026-10-25
  hp-only ranking chased foreign rides for parcels that hardly ever drop there; see "Witch's Parcel
  sources" in the Halloween events section.
- **Skipping home's gathering for the EU Horseman (2026-10-26, temporary, the user's call).** The
  live list has 13 realms, 11 of them PvE: US I–V ride at 05:00 UTC, ASIA I–II at 17:00, EU I–IV at
  23:00. That makes 11 Horsemen a day at most. Home (USIV, UTC−5) starts its 18:00 round at 23:00
  UTC, and before this change the home hold kept the party there for the whole round. Now
  `canSkipHomeWitchGathering` lets a live Horseman elsewhere break the hold during gathering. That
  needs at least `WITCH_SKIP_MIN_STAY_MS` (5 min) before the return time, and `hasWitchStockForDay`:
  every kind in the merchant's own `witchStock` (bank + bag), minus `WITCH_ELIXIR_RESERVE`, must cover
  `mixes_left × WITCH_SLOTS`, which is enough for any recipe on every remaining mix. Fighters' bags
  don't count, because they stay abroad. Abroad, `isHomeWitchBrewDue` runs first in the loop. At
  `getWitchReturnAt` (`gather_end − WITCH_STAGE_LEAD_MS − WITCH_RETURN_HOP_MS`, about 23:15 UTC), while
  `witchDay` still has mixes for home, it sends the merchant home. The home round's timing comes off
  the realm socket. If `gather_end` is missing it uses `start` plus `G.events.witchcipher.gathering`,
  and if both are missing it returns at once.
  - **Only the merchant goes back** (`BREW_ALONE`, `canHopAlone`). `hopAlone` moves only him and
    leaves the party plan pointing at the Horseman's realm, so the fighters stay there. See "Party
    plan" below for how that works in both environments.
  - `steerSplitParty` runs **above** the Witch hold, so the fighters are managed while he waits to
    brew. With no exempt target, or one on his own realm, the plan points home. With one on another
    realm while the round still runs here, the plan points there. The plan carries that realm's
    roster (`getRealmRoster` on its socket status), so EUII gets ranger2, EUI ranger1, EUIII/EUIV
    the default warrior, ASIA the rogue. After brewing, if the target is on the plan's realm, he hops
    there alone. Otherwise the normal full hop takes over.
  - Fatigue only counts non-merchant siblings, so the split costs nothing there, and the server's
    brew has no fatigue or hop-sickness gate (`witch_cipher_brew`; checked 2026-10-26).
  - Switches at the top of server_hop.14.js: `SKIP_HOME_GATHERING_FOR_EXEMPT`, `BREW_ALONE`. The
    exempt bosses themselves are still `HOP_BOSSES[name].fatigueExempt`.
  Once the season ends there is no exempt target, so none of this runs.
  Superseded by "Bosses before the Witch (2026-11-03)": the skip switch and its stock check are gone.

## Bosses before the Witch (2026-11-03, the user's call)

The Witch's Cipher no longer holds the party anywhere, home included. Crabxx and the rest of the
HP race come first, and the party goes back to the Witch afterwards.
- **`HOP_RULES`** (top of server_hop.14.js) is the hop loop's priority list. `planHop` builds a
  context once per tick (`realmData`, race `candidates`, `isIdle` when there are none,
  `exemptTarget`, `isHome`, `isWitchRoundHere`). It runs `decide(ctx, config)` on each enabled rule
  in order. The first decision wins: `stayPut`, `hopTo`, `hopAloneTo`, or `pointPartyAt` (re-point
  the fighters while this character stays). A rule's knobs live in its own `config`: `eventHere`
  holds `waitFor`, and `earlyHop` holds `events`, `leadMs` and `clashingBosses`. `enabled` replaces
  the old `BREW_ALONE` switch. At runtime, use `getHopRule(name)`. Each decision is logged once as
  `[hop] <rule>: <action> → <realm> — <reason>` and stays quiet while it repeats.
- `onlyWhenIdle` rules (`witch`, `earlyHop`) are skipped while the race has a candidate. `witch`
  covers the hold while a round runs here, a foreign round's "gathering is over" hop home, and the
  `hasEarlyHopEventHere` wait. Both rules keep their places relative to `settleHome` and `holdHome`,
  for the Pumpkin/Green reason under "Scheduled windows only".
- Checked 2026-11-03 with a vm harness over stubbed globals. All 11 cases matched the intended
  rule and action: home gathering vs. foreign crabxx, brew-alone with and without an earlier brew,
  every split branch, the `witchBrewDone` bounce guard, early hop with crabxx due at 20 min and at
  3 h, and nothing to chase.
- Fatigue-exempt bosses (Horseman) already outranked the race, and no longer need stock to leave
  home's gathering. `SKIP_HOME_GATHERING_FOR_EXEMPT`, `canSkipHomeWitchGathering`,
  `hasWitchStockForDay` and `WITCH_SKIP_MIN_STAY_MS` were removed.
- **Brewing is still done, by the merchant alone.** The `brewAlone` rule (`canHopAlone() &&
  isHomeWitchBrewDue()`) sits right after `splitParty` and before any boss, so he leaves
  whatever boss the fighters are on. `steerSplitParty` now steers to the exempt boss, else the
  race's best sighting (`candidates[0]`). Before, it only knew the exempt boss, so a split on
  crabxx would have pointed the fighters home. Without `canHopAlone` (native, fighters running in
  the merchant's window), the whole party goes home for brewing, but only once there are no
  candidates.
- `isHomeWitchBrewDue` needs a day with **no brew yet**: `!witchDay.server` (`witch_cipher_info`
  sets `server` on the account's first mix). A day already started in an earlier home round does
  not call him back. If the party is home anyway, he finishes it as usual.
- The early hop to a foreign round also yields to crabxx anywhere (`EARLY_HOP_CLASHING_BOSSES`).
  `hasClashingEventBy` rejects the trip when crabxx is live, or due before the round's stay ends,
  on any realm the race would chase it to (`IGNORED_REALMS` excluded). It reads the realm's
  `S.crabxx.live` as well as the lineup, in case the fight runs on after its lineup entry ends.
- **Ignored realms, default and per boss.** `IGNORED_REALMS` is the default. A `HOP_BOSSES` entry's
  own `ignoredRealms` replaces it for that boss (`[]` chases it everywhere). `isReachableRealm(realm,
  type)` takes the boss, and the old `isExempt` flag is gone. The early hop's Witch realm uses the
  default, and the clash check uses each boss's own list. `HopBoss` / `HopRule` / `HopContext` /
  `HopDecision` typedefs document the config at the top of server_hop.14.js.
- **Where it lives.** server_hop.14.js holds the config, `HOP_RULES`, the race ranking, and the
  hop actions. server_hop_utilities.25.js holds the realm reach (`realmOf`, `isReachableRealm`),
  the Witch's day (`witchDay`, `canBrewWitchAt`, `getWitchReturnAt`, `isHomeWitchBrewDue`), and
  the early hop's lineup checks (`getForeignEventStayMs`, `hasClashingEventBy`,
  `getEarlyHopTarget`, `hasEarlyHopEventHere`). 25 loads first, and its helpers read 14's config
  only inside function bodies. Both files load as a pair from basic_function.7.js. The live-data
  week gave the same moves before and after the move.
- Repeats are logged once per rule + action + realm. The reason is left out of that key, so
  `holdHome`'s "home window in 32m … 31m …" stays a single line.
- **Run against live data (2026-11-03).** The harness captured every realm's `welcome` /
  `server_info` over read-only observer sockets. The addresses come from `X.servers`, embedded in
  the adventure.land homepage: no login, and the same list `get_servers()` returns. It loaded the
  real slots 14 and 25 (with `ServerRealmData` fed that capture), the Witch and lineup helpers out of
  53 and 7, and the live `G` (v18285), then walked 7 days of the real lineups in 1-min steps.
  Assumed: bosses die 20–30 min after spawning, brewing happens once the round's
  `isWitchBrewDue`, and stock is plentiful. Findings:
  - Halloween is over. The Witch is in the daily rotation, every US realm at once (18:00 or
    01:00 UTC), and no boss falls within ±40 min of any home round that week. The boss race and
    the home round never met on real data.
  - With a crabxx injected on EUI at home's 18:05 round: the party hops to it at 18:05. At 18:15
    the merchant goes home alone, brews at 18:20, and rejoins the fighters. When the crab dies they
    all go home. No ping-pong.
  - The clash check only looks until the Witch stay would end. A crabxx injected 9 min after
    that (USII 19:30 against EU's 19:00 round) did not stop the early hop. The party left the EU
    gathering at 19:20 and caught the crab at 19:30.
  - On a day without a home round (e.g. 11-05), `isWitchBrewRealm` lets the merchant brew at the
    foreign round the early hop takes him to (ASIAI 13:00). That is the design described under
    the Witch section, not a regression.
- It also skips a round whose `witchBrewDone` matches home's round key.

## Cross-realm rare-mob snipes (`snipe` rule, 2026-11-03)

- **Source: the observers' spotlight.** On the live server, an anonymous observer (`welcome` →
  emit `loaded`) is moved about every 13s onto live fights anywhere on the realm, e.g. cave, main,
  halloween, uhills, winter_cove. GitHub's `server.js` still parks it at a fixed `observer_map`; the
  live server runs ahead of GitHub. A 2-min watch of every realm saw a phoenix on USIV and an
  rharpy on USV. The sockets are not authenticated: no `welcome` carries `character`, which the
  server only sends when a handshake `secret` matches a character on that realm, and caracAL adds
  none. Goldenbat, cutebee and mimic spawn off realm-wide bat / bee / kobold kill counters
  (`spawn_special_monster`) with no broadcast. They are never in `S`, and aldata doesn't list
  them, so the spotlight is the only feed.
- `ServerRealmData` now opens the entity feed on every non-PvP realm, not just home. That's
  roughly 8 entity messages/s per realm on the hop owner. `_absorbEntities` writes each
  `SPECIAL_MOB_IDS` sighting to `realmSightings` (keyed by type, latest wins) with its realm,
  `serverRegion` / `serverIdentifier`, map, x/y, hp, target and `seenAt`.
- **The rule** sits after `holdHome` and before `bossRace` (the user's pick). It never leaves a
  softened boss or an event here, and never breaks a home hold, but it outranks crabxx and the
  race. Config: `mobs` (cutebee, goldenbat, mimic; each must be in `SPECIAL_MOB_IDS`),
  `maxAgeMs` (2 min), and `stayMs` per mob (5 / 8 / 20 min). A target held by someone else still
  counts. A sighting on our own realm wins first. The whole party goes (the user's call), even
  though hop sickness takes −80 gold/luck/xp for 12 min abroad.
- **Realm fatigue budget** (`fitsBeforeHomeWindow`): a foreign snipe needs `stayMs` +
  `HOME_RETURN_LEAD_MS` (30 min fatigue + 2 min) ≤ `msUntilHomeWindow()`. Fatigue runs for 30 min
  after the last fighter comes home, so the trip has to end in time for it to clear. A sighting on
  the realm we stand on costs nothing and skips the check.
- **Hand-off to the fighters.** Once on the sighting's realm, the rule writes it into the scout
  store (`shareSnipeSighting`), and `useSpecialMobStrategy` walks there. Scout reports now carry
  `realm` (scout sweep, fighters' in-sight report, snipe), and `getSpecialMobSighting` skips
  another realm's. A visit that finds nothing sets `checkedAt`. A sighting no newer than that is
  "spent": it isn't shared again, and the rule passes, usually to `goHome`.
- `CONTESTED_SPECIAL_MOB_IDS` (special_mob_fighter_strat.28.js) holds the three, so fighters take them
  even while someone outside the crew holds them.
- **Aggro can't be stolen cheaply** (`kaansoral/adventureland_mongodb` server.js; GitHub may lag
  live). "Friendly" is `is_same(you, holder, 1)`: same name, same owner, same IP, same party or
  team, or a shared `s.coop` id.
  - Taunt only redirects a mob held by a friendly player (`atype == "taunt"`).
  - Agitate skips mobs held by an unfriendly player.
  - A plain hit only takes a mob that has no target and doesn't evade it. Natural aggro and rage
    also need an untargeted mob.
  - Absorb on a non-friendly player needs level ≥ 75 and 6 × mp (1200). 95% of casts fail with
    `non_friendly_target` and still cost the mp and the cooldown. A success pulls every mob that
    player holds.
  - So a fresh, untargeted snipe goes to whoever lands the first hit. Cutebee's 99.9% avoidance
    makes even that slow, since evaded hits don't take aggro. The priest's drag-boss take-back
    works only because those bosses are co-op, and the shared co-op condition makes the thief
    friendly.
- **EU I ↔ US I flip (2026-11-03, VPS).** The log showed `snipe: hop → undefinedundefined — sniping
  monster`: a target with no `serverRegion`/`serverIdentifier`, its `type` taken from a raw entity.
  The VPS ran a different copy of the snipe code. caracAL's coordinator resolves an unknown
  `SR_<key>` by falling back to `servers[0]`, which is EU I (`could not find realm …, falling back`).
  `goHome` then brought the party back to US I, and the bad sighting fired again: 5 snipe hops,
  5 goHome hops. Fixes:
  - `planHop` refuses any decision whose target lacks a region or id, and logs
    `[hop] <rule>: refused <action> to an unnamed realm`. This guards every rule.
  - `isSnipeSpent` holds from any realm: the fighters' report `realm` matches the sighting's realm
    and `checkedAt ≥ seenAt`. It used to apply only while standing on that realm, so from home a
    spent sighting looked valid again (ping-pong). `forgetSpecialMobSighting` stamps `realm`
    alongside `checkedAt`.
  - `getHopSnipeSighting` takes the fresher of the observers' sighting and the fighters' own
    `scoutInfo` report on our realm (`getFighterSnipeSighting`). The spotlight moves on every ~13s,
    so the observer sighting used to age past `maxAgeMs` mid-hunt, and `goHome` pulled the party
    off a live mob.
  - Checked with the harness on the real home config (`DEFAULT_HOME_SERVER` US I, the merchant as
    hop owner): 17 of 17 cases. The home-window cases use US I's crabxx at 11-04 01:00.
- **Priest absorb gamble** (`getAbsorbGambleTarget`, basic_priest.2.js). It's the last pick in
  `getAbsorbTarget`. It targets a stranger holding an `ABSORB_GAMBLE_MOBS` mob (mimic only:
  goldenbat and cutebee die before roughly 20 casts, about 24k mp, could pay). Its gates: level ≥
  75, the 1200-mp cast still leaves `partyHealMpFloor()`, no ally `isAllyInEmergency`, and the
  holder in absorb range. Once a cast lands, the priest holds the mimic (attack 2600), and the
  warrior's friendly taunt can take it from there.
- **Taking aggro off strangers** (2026-12-06). `TAKE_AGGRO_MOBS` (config in 7, now mimic +
  grinch) feeds `getAggroMobsToTake` (strategic_fn.11.js): the mob is held by someone neither
  ours nor in `KNOWN_TANKERS` (which includes `TRUSTED_PARTNERS`). The priest gambles absorb on
  the holder. The warrior taunts it, but only off a party or same-coop holder: server.js taunt
  redirects only when `is_same(attacker, holder, 1)`, so the warrior takes only `cooperative` mobs
  (the grinch, off any coop hitter). The mimic is not coop: it stays the priest's 5% absorb gamble.
- **No pulls on target dummies.** `isTrainingTarget` (`target` and `target_*` mtypes; targetron is a
  real farm mob, so it is not one) is part of
  `isRiskyToPull` with `MELEE_IGNORE_LIST` and `WATCHOUT_ABILITIES`. Every pull and AOE gate uses
  it: priest taunt pull, pull-mode taunt and agitate, cleave, mage cburst. The zapper and the
  warrior's defensive taunts check `isTrainingTarget` alone.
- Checked with the harness, feeding `entities` through the real socket handlers. All 13 cases
  matched: hop and stay, a stranger's target, a stale sighting, a spent one, snipe vs. a live
  crabxx, the fatigue budget at 70 / 35 / 20 min to a home window, a sighting on our own realm,
  and PvP getting no feed. `witchDay` refreshes only
  every 5 min, so after he brews (or decides nothing is worth brewing) and rejoins the fighters,
  a stale copy would otherwise send him straight back.

## Party plan (`party_plan.37.js`, 2026-10-26)

One character, the hop owner, decides both where the fighters belong and who is on the roster,
and publishes it. The others carry it out. Every character loads the file.

- **Why one decider** (the user's call, after the sim). Every character could run the same logic,
  but their inputs differ. Realm sockets pulse about every 24s, unsynchronised. Some inputs are
  per-character: where you stand, your own hop sickness, the merchant's own Witch state. And every
  loop runs at its own offset. Two fighters disagreeing on the realm is a split home, so realm
  fatigue for every sibling.
- **The plan** (`partyPlan`: `{realm, region, id, members, ranger, healer, by, at}`, stale after
  2 min) is written only by the owner. That happens every hop tick (`refreshPartyPlan`) and on
  every hop (`hopToServer` points it at the target first). `hopAlone` leaves it as it is, which is
  the split. `setPartyRealm` fills the roster from `getRealmRoster`: the owner's own `partyMems`,
  `RANGER` and `HEALER` on his own realm. On another realm it runs `pickPartyMembers` on that
  realm's socket status, then puts his role globals back.
- **Followers take the plan's roster.** On the plan's realm, `dynamicParty` sets `partyMems`,
  `RANGER` and `HEALER` from the plan. Anywhere else, or with no fresh plan, it picks from the
  local status as before. With a stale plan a fighter picks its roster but never changes realm.
  - This fixed the sim's F1. When a Horseman died, every fighter's local pick fell to the default
    preset within 3s, and the roster check (5s) swapped people on a realm the owner's next tick
    (10s, or up to about 34s during the split, socket included) was about to abandon. Now the
    roster only changes when the plan does.
- **Heartbeats** (`realmBeat:<name>`: `{realm, window, ctype, at}`, every 5s, stale after 30s) say
  who stands where. `window` is the native window, `character.controller || character.name`.
- **Owner:** under caracAL, the first enabled character, as before. Natively, the merchant main
  always owns. A fighter main owns only while no fresh plan comes from someone else
  (`shouldOwnRealmSockets`), so a second window follows instead of opening its own sockets.
- **caracAL fighters** (`followPartyPlan` → `fitPartyRoster`, every 5s, not in a cave run):
  - Off-roster fighters, on any realm, sorted, pair with the missing members, sorted. Each one
    deploys its partner straight onto the plan's realm and shuts itself down.
  - A rostered fighter on the wrong realm redeploys itself there (`moveToPartyRealm`).
  - The first rostered fighter already there deploys the remaining missing members.
  - A member is **missing** only with no sibling entry, no fresh heartbeat, and no `deployedAt:`
    stamp in the last 60s. A member that is moving, or still logging in, still beats, so it is
    neither missing nor stolen.
- **One deploy per character per 60s** (`deployCharacterOnce`, `markDeployed`). Self-moves and
  the owner's own hops stamp it too. Without that, a character mid-login (not in `siblings`) was
  deployed again, which restarted its login (sim F2).
- **The owner's `deployCharacters`, caracAL:** fits to `plan.members`. With the party, it shuts
  down off-roster siblings and deploys missing members. Away from it, it leaves the realm to the
  fighters there, or deploys `plan.members` onto it with `SR_<realm>` when nobody is there.
- **Native:** a window main follows the plan's realm with `change_server`, and its runners go with
  it. The main's `deployCharacters` starts and stops runners from `partyMems`, which is the plan's
  roster.
  - **Two windows** need `SEPARATE_MERCHANT_WINDOW = true`. The merchant main then starts no
    fighters, and a fighter main never starts the merchant. Without it, whichever window runs
    `deployCharacters` first has no heartbeats to go on yet and takes every character, and the
    split silently becomes a whole-window hop (sim N1).
  - `canHopAlone` holds for a merchant with no fighters among his runners.
  - `start_character` rejections (`already_running`) are caught.
  - Older than this change: a fighter main can't leave its window, so it stays even when the realm's
    roster doesn't want it.
- The presets live here too: `DYNAMIC_PARTY_PRESETS`, `getPresetMembers`, `PRESET_FIRST_BOSSES`,
  the witch-slot pick, and `pickPartyMembers(status, realm)`. `HP_RANKED_BOSSES` and
  `rankLiveBossesByHp(names, status)` stay in basic_function_events.53.js, because the fights use them too.
  So does the load-time `dynamicParty()` call: slot 37 loads before that `const`, so calling it
  from 37's top level would hit its TDZ.
- Native needs slot 37 filled in the CODE editor, like every other `load_code` target.
- **Checked 2026-10-26.**
  - Live sockets confirm `witchcipher` carries `start`, `gather_end` and `end`, and keeps them with
    `live:false` after the round.
  - Server source: the Horseman has `respawn: -1`, and disappears after `G.events.horseman.duration`
    (40 min) unless he was hit in the last 20s. The per-realm character cap skips merchants.
  - caracAL: storage is shared over IPC and persisted. `siblings` is the connected set, refreshed on
    every login and every 6s.
  - A vm sim that ran the real 37 and 14 over 15 scenarios (EU night, stock, switches, early or
    in-brew deaths, a 2s storage lag, an owner crash, native windows) ended every one with the party
    home and no redundant deploys.

### The rspeed visit, and the Licence to Kill (2026-12-05)

The main rogue still swaps in for the priest (`shouldDeployRogue` in basic_function_events.53.js).
His turn opens once `RSPEED_DURATION - RSPEED_MARGIN` (45 min − 45s) has passed since
`rogueLastDeployed`, and lasts `RSPEED_MARGIN` (45s). He leaves through the plan refresh (≤10s),
then `followPartyPlan` (≤5s), then looting. That is why he can be seen for 30–60s.
Known gap: `setRogueSpeedLastDeployment` stamps even when the ent-field gate then refuses, which
uses up that turn without him being deployed. Off since 2026-12-05 (`USE_ROGUE_SWAP = false` in
slot 7): with earth far away, nobody covers the party while the priest is out.

- **Server facts** (node/server.js, server_functions.js, live data.js v18327):
  - `licence` (Licence to Kill, 25M, sold by Crun, the `thief` NPC). Using one (`consume`) adds
    `s.licenced = {ms: +7 min}`, and it stacks.
  - `is_player_allowed` runs **at login only** and skips `is_free` players. A licenced character
    passes itself and isn't counted for the others. Expiry kicks nobody.
  - `player.s` timers tick only while online, and `s` is saved and restored across logout. So
    7 minutes of licence is 7 minutes of *online* time, spendable in short visits.
  - `rspeed`: level 40, 320 mp, range 320, 45 min (`2700000`).
- **The buffer rogue** (`ROGUE2` = MooohStab, runs basic_rogue.31.js like the main rogue, in no
  roster preset):
  - **Deploy** (`deployCharacters`, caracAL only): with the party, when `isBufferVisitDue` holds.
    That needs his published `bufferRogue` state to show level ≥ 40 and ≥ 30s of licence; his
    last visit to be over 42 min old (the buff's duration − `leadMs`); the main rogue not on the
    roster; him not already online; and no cave run. The deployer stamps `visitAt` first, so a
    failed login waits for the next turn instead of retrying every 30s.
  - **Visit**: a normal rogue session. He follows the party's targets, and his usual rspeed loop
    buffs them (the holiday tree trip included). `maybeEndBufferVisit`, called from his
    `mainLoop`, ends it from level 40: once every roster member he sees has rspeed > 2.22e6 left,
    or after 3 min. On the way out he uses a `licence` from his bag if under 2 min is left,
    publishes `{level, licenceMs}`, loots and shuts down.
  - Exempt from the merchant's off-roster shutdown and from `fitPartyRoster`'s `fighters`.
  - **Bootstrap**: nothing deploys him until he has published once. Under 40 he plays like any
    rogue (levelling). His first session at 40+ ends the same way and publishes. Licences in his
    bag are restocked by hand.
  - caracAL config: `enabled: false`, script `adventure-land-scripts-backup/basic_rogue.31.js`.
    Native deploy isn't wired.
  - He doesn't replace the main rogue's swap, which still runs on its own timer.

`pickWitchMix` fallback (2026-10-22): when no affordable mix could still be the answer (or after
the day's crack), it brews the affordable *untried* mix with the most expected right places,
since a ruled-out mix still pays per right place. It only does so above `WITCH_MIN_MIX_PARCELS`
(5/20 = 0.25), the Parcel value of 5 ingredients at the Witch's 20-for-1 recipe. Before taking the
duty, `brewWitchCipher` runs the same pick on bank + bag stock beyond the reserve
(`countWitchStock`). With nothing worth brewing it marks the round done without walking to the
Witch, which also releases the hop loop's hold on home.

### Brewing waits for a narrow board (2026-10-23)

USIV on 2026-10-23 gave 8 Parcels for the day's 5 mixes. That is the usual result of brewing on a
fresh board: a miss pays about 1.25–1.6 per mix. The old timing (all five at `gather_end` + 2 min,
3s apart) never looked at the board. If someone else had just cracked, the day went to a reset
board with 1024 candidates. `mixes_left` is per account per day, so the mixes don't have to go
in the first round.

How good a mix is depends far more on the board than on the picker. In simulation, our picker
beats the sample's "first fitting recipe" on an empty board (34% vs 27% crack, 24 vs 21
Parcels). With just 3 random mixes from others on the board first, both crack about 99%. Starting
from ≤ N candidates, ours cracks 99–100% for: N=8, 2.0 mixes; N=32, 2.8; N=64, 3.2.

- **Earlier rounds call him in only as the board narrows (2026-10-24).** `canBrewWitchCipher`
  (basic_function_events.53.js) is eligibility: realm, live round, from `WITCH_STAGE_LEAD_MS` before
  `gather_end`, mixes left, stock. It still keeps the four kinds in the bag
  (`isHeldForWitchBrew`) and holds the hop loop. `isWitchBrewDue` decides whether brewing takes
  the merchant: always in the day's last round (`isLastWitchRoundOfDay`, also in
  basic_function_events.53.js), and in an earlier round only once `possible` ≤ `WITCH_APPROACH_POSSIBLE`
  (128). `attendWitchGathering` and `brewWitchCipher` both read it. Otherwise he stays with the
  gathering party, and then the `WITCH` duty is released for his normal loop. Parking him at the
  Witch for the whole 06:00 window (old) cost about 12 idle minutes. Not brewing in that round
  at all (tried briefly) threw away a second chance at the 50 whenever other players narrowed a
  board. USIV's 06:00 on 2026-10-23 had two cracks. 128 leaves room to arrive before the strike
  gate, and a crack that resets the board sends him back.
- **A computer skips the walk.** The server's `witch_cipher_near` returns true for
  `player.computer`, set by a `computer` (the "Ancient Computer") or `supercomputer` in the bag.
  Only `cant_in_bank` still applies. So with `haveAComputer()` he brews from where he stands,
  and `moveHome()` first if he is in the bank, e.g. right after the retrieve.
  `basic_merchant.5.js` already keeps the computer in the bag. `haveAComputer` used to test
  `ancientcomputer`, which is not an item id, and missed `supercomputer`.
- **Strike**: while `cipher.possible` ≤ `WITCH_STRIKE_POSSIBLE` (64), he brews with the shrinking wait above. His own mixes keep the board narrow, so he keeps going
  until it cracks. From ≤ 64 he cracks within 5 mixes ~99% of the time (3.2 mixes on average), as
  reliably as from ≤ 32 (2.8); from ≤ 128 that drops to ~94%. The crack bonus is per account, so
  others cracking doesn't take it, but it does reset a board they narrowed for him, so once the
  board is narrow enough to crack reliably he strikes rather than waiting for more clues.
  The same gate holds during gathering (a separate 16 was tried briefly on 2026-11-09): he brews
  back to back, so his clues are only exposed for seconds unless he misses (~1%), and waiting for
  gathering to end only gives others time to reset a narrowed board. Since 2026-11 every realm runs
  at most one round per UTC day, so every round is the day's last: when nobody narrows the board,
  the flush below still spends all 5, whatever the gate.
  If another crack resets the board, `possible` jumps past the gate and he stops. A higher gate
  strikes sooner, before other players do, and still leaves mixes for a second board. Before the
  day's crack, a strike brews only candidates. With no affordable candidate he waits instead of
  spending a mix that can't crack (`mayMiss` false).
- **Flush**: in the day's last round, he brews whatever is left. `isLastWitchRoundOfDay` asks the
  realm's lineup (`server.status.schedule.events` + `.repeats`, `{event, status, at}`, the same
  lists the client's `schedule_next` reads) whether another `witchcipher` round is `scheduled`
  before the next UTC midnight. After Halloween the Witch joins the daily rotation, so a fixed
  06:00/18:00 pair can't be assumed. With no lineup, every round counts as the last, so the mixes
  get spent rather than lost. That starts as soon as nobody is narrowing: past
  `gather_end`, with no mix or crack for `WITCH_QUIET_MS` (2 min, timed from his arrival). At the
  latest, it starts `WITCH_FLUSH_LEAD_MS` (60s) before `end`. `witchSoloRound` latches it, since
  his own brews change the board. From an empty board that is the solo attempt (about 33%), then
  the paying fallback, which works as before. On USIV (realm time UTC−5) the last round is 18:00
  (23:00 UTC). The 06:00 round only strikes, once called in.
- **No waiting for a narrower strike.** Striking at ≤ 8 instead of ≤ 32 saves about 0.8 of a mix,
  but it pays fewer Parcels even alone (52.4 vs 53.8), since the extra brews pay right places too.
  Against other players it also risks the 50: USIV's 06:00 round on 2026-10-23 had two cracks,
  neither ours.
- **Empty-board solvers are capped.** 1024 recipes is 10 bits, and a clue gives about 2. Every
  picker tried (candidate Σ n², candidate entropy, 1–3 non-candidate probes first) cracks 32–33%
  with 5 mixes. Pure probes do worse (27–30%). Feeding an early mix hands the clue to everyone
  else and costs one of the five.
- If he misses the last round (dead, off home, bank too tight), the day's mixes are lost.
- The pick uses only the bag, minus `WITCH_ELIXIR_RESERVE`. A kind with ≤ 2 in the bag rules out
  every recipe that uses it, which is 76% of them. Then the secret is unbrewable 76% of the time,
  so a strike waits and a flush falls back to a mix that can't crack. Any one recipe needs at most
  5 of a kind, plus the reserve.

## Logins are queued by caracAL, not the scripts (2026-11-02)

A realm server kicks every loose socket from an IP once a new connection makes more than 5.
Loose means connected but not logged into a character. The kick message is "Too many loose
connections from your network. Simply reload to play." The rule is `is_socket_allowed` →
`disconnect_old_sockets` in the server's `node/server.js`. A game 18285 login stays loose for
about 2s: `welcome`, then the first `entities`, then `log_in`, then `start`. The hop owner's
`ServerRealmData` also keeps one loose socket on every realm.

Bots that started together (a hop, a roster swap, a cold start) overlapped their loose sockets and
passed 5. Each kick went through caracAL's patched `disconnect` to a redeploy, and the restart
kicked the others. Bots kicked each other every 0.5–1.5s ("rotating"). A second server limit,
one auth per account ("Authorization in progress."), adds to it.

The fix lives in caracAL's coordinator: a login turn, so one bot per account opens its game socket
at a time. The turn frees when the bot reaches the game, when it disconnects, when it exits, or
after 10s. That also covers caracAL's own restarts, which no script can see. So the scripts deploy
straight away again. The script-side `deploySlot` (2026-11-01) is gone. It only spaced our own
`deploy` calls, and holding it until the heartbeat made a hop take about a minute.

What stays:
- **The 60s per-character deploy cooldown** (`deployedAt:`). A bot waiting in caracAL's queue is
  not in `siblings` yet and has no heartbeat, so it looks missing. A second `deploy` would kill it
  and send it to the back of the queue.
- **`beatRealm` also runs at load**, so a new arrival shows up in the heartbeats without the 5s
  wait.

Two other findings from the same incident:
- Game 18285's `ui` handler (game.js:2781) reads `character.name` before `start`. caracAL now wraps
  `Socket.prototype.emitEvent` (`make_socket_handlers_safe`), so a handler throw is logged instead
  of killing the process.
- caracAL sends `"connected"` from `make_runner`, after the game is reached, not at process start.

## Trick or Treat disconnects (`knockNextDoor`, 2026-10-22)

Characters got kicked while knocking. In spookytown the 24px door front sat 4–9px below the
building's wall line, so alpathfinder found no path. `smartMove` threw right away, but its
`cleanUp` still called `stop()`, and that sends a `move`. `knockNextDoor` counted the failed walk
as progress, so the merchant's 21-step errand fired it every ~3ms each tick, and fighters fired it
every tick. That flood of emits got the characters disconnected. Two fixes:
- The front is no longer a fixed offset below the door (it was 40). It is
  `getStandablePointNear` (see below). Checked against every door with alpathfinder 0.6.0: each
  lands below its door, ≤49px away, and has a path from `main`. The +40 fronts of doors 2, 4 and 5
  had failed the 20px clearance check. The knock now measures `DOOR_KNOCK_REACH` (70; the server
  allows 80) from the door itself, since a front can be up to 49px off.
- A failed walk returns `false` and benches that door for `DOOR_WALK_RETRY_MS` (2 min), so a
  path failure can't repeat faster than once per door per 2 minutes. The bench is per walk, not per
  day, because a walk cut off by a higher strategy's takeover also rejects.
Rule: any loop that retries a smart move must treat a rejection as no progress.

## NPCs and doors drawn inside walls (`getStandablePointNear`, strategic_smart_move.21.js, 2026-10-22)

Some interaction targets sit on or inside a wall, so `getPath` to them returns null. The Witch is at
halloween (858, −160), and the wall line runs at y ≈ −158. Others are fancypots in `main`, the
jailer, and every trick-or-treat door. `getStandablePointNear` searches rings 4px apart around
the target, out to 120px, for the closest point where `isWalkable` holds at the point and
`STANDABLE_CLEARANCE` (20px) out on all four sides. Points that hug a wall pass `isWalkable` but
still got "no path" (the old 24px door fronts). It returns the target itself when that is already
clear, and the result is cached per target because walkability comes from static geometry. For
the Witch it picks (864, −137), 24px away and inside her 400 reach.

alpathfinder 0.6.0's `getSafeWalkTo(map, x_from, y_from, x_to, y_to)` answers a different
question: how far a straight walk from where you stand gets toward the target before a wall. Its
answer depends on the starting side ((877, −152) from the right, (732, −128) from the left, null
from below), so it can't name a destination for a trip that starts on another map.

The scripts target alpathfinder 0.6 (`getPath`'s `{ speed, avoidMaps }` options). On 0.4.8, which
caracAL's `^0.4.7` range resolves to, that call shape panics the wasm (`unreachable`).

## The bank refuses every trade (`canUseNpcsRemotely`, 2026-10-24)

The merchant spammed "can't buy in bank". Server-side (`node/server.js`), `player.user` is set
while a character stands in a bank, and these handlers fail with `cant_in_bank` while it is:
`buy`, `sell`, `sbuy` (Ponty), `upgrade`, `compound`, `craft`, `dismantle`, `exchange`,
`exchange_buy`, `locksmith`, `send`, `join`, `magiport`, `trade_buy`/`trade_sell`/`trade_swap`,
`destat`, `donate`, `buy_shells`, `buy_with_cash`, `bless_server`, and `blink` across bank maps.
The Witch's `brew` too. A computer skips the walk to the NPC, but not this check.

The leaks were computer paths that acted wherever he stood. The 750ms tick runs `compoundInv`,
`upgradeInv`, `exchangeSomething`, `dismantleSomething`, every `craft` and `sellMarkedItems` on
each pass, bank or not, and `bankLoop` keeps putting him in the bank. `canUseNpcsRemotely()`
(basic_merchant.5.js) is `haveAComputer() && !isInBank()`, and the "act from here?" call sites
use it: his own potion buy (basic_function.7.js), the potion and vendor restocks in
merchant_service.19.js (the first one tested the opposite), `dismantleSomething`,
`getExchangeNpc`, and `craft`'s walk. Where bank work comes first, the action is gated on
`!isInBank()` instead:
- `findAndUpgrade` and `findAndCompound` still pull the scroll and offering in the bank, then
  stop before the upgrade or compound. The next tick outside fires it.
- `ensureScroll` never buys in the bank, stashed or not.
- `craft` buys only outside. Its bank retrieves stay where they are.
- `exchangeSomething` doesn't exchange in place in the bank.
- The tick's `sellMarkedItems`, `freeBagSlotForWork` and the Ponty `secondhandsHandler` skip the
  bank.
- `probeLuckySlot` already returned there.

The "owns a computer" checks that plan rather than act were left alone: `isPreferredSpot`, the
stand retrieve in `moveHome`, and `canServe`'s `buy_potions`.

**The purge never sold anything.** `purgeBank` and `freeSlotsForUpgrading` (merchant_bank.17.js)
pulled surplus in the bank and sold it right there. Every sale failed, and the next store pass
put it all back. Both now step out first through `leaveBankForSale()` (`moveHome` when in a
bank). If he still isn't out (mid-move, a drag), the sale is skipped rather than refused.
`purgeBank` steps out once per retrieved batch. `freeSlotsForUpgrading` steps out at most twice
(`sellPurgeVictims`): bag copies first, which also frees room for the retrieves, then every
retrieved bank copy in one go. It used to sell after each single retrieve. Stub-tested: bag
blade + bow sold, wand + staff retrieved, one exit, both sold, none refused. The bank loop's
`bankStoreRoutine`/`stackBank` after the purge walk back in on their own.

## Rogue gear by fight model (`calculateRogueItems`, 2026-10-28)

Server facts (upstream `server.js`, live `G` 18183):

- Hit = `(attack × skill multiplier × crit + stack) × defense`. Crit is `2 + critdamage/100`, only on
  `procs` skills (attack, quickstab). The stack (+1 per rogue hit, max 2000, 10s) is flat, after the
  crit, and lands on every rogue hit, quickpunch and mentalburst included.
- Attack `mp_cost` gains `crit × 1.25 + lifesteal × 1.5 + manasteal / 5 + apiercing / 15`
  (`MP_COST_PER_STAT`, now in `projectStatsWith`, so the priest heal pick sees it too), plus an item's
  flat `mp_cost` (server `a_mp_cost`: tshirt8, mpxamulet, mpxbelt −5, ornamentstaff −40), floored at 1.
  `mp_reduction` (capped at 80) then cuts every cast in `consume_mp`, attacks included.
- `output` scales attack (oxhelmet +1). A hit lands past our `miss`, the target's `avoidance` and,
  for physical hits only (`defense == "armor"`), its `evasion`; mentalburst skips evasion. A dodged hit
  adds no stack and lights no burn (`landChance`, now in the core).
- Already in `projectStatsWith`: dex and int frequency (`int / 1575`), dex attack. Max mp, speed and
  str don't change rogue damage; miss is only on elixirs, and explosion only on quivers.
- `restore_mp` (gnomecap): chance `attr0`, ×5 on a humanoid but only for skills (attacks pass no
  target to `consume_mp`), capped through `attr1`. A hit refunds 2× the cost.
- Manasteal is capped by the target's own mp. Mentalburst (int 64) refunds the hp a kill took.
- Burn chance sums over both hands. A stars mainhand with a non-stars offhand divides item attack
  by 3, so stars mainhand only pairs with stars, and has no quickstab/quickpunch.
- Fury set: only the tier reached applies (4 pieces: +32 apiercing), as `gearStatDelta` models.

The model (`rogueFightModel`): mp income (potions, manasteal) pays attacks first, then the follow-up
and mentalburst by damage per mp, each up to its cooldown. Max mp is ignored: it doesn't refill
anything. Hits are on the average stack over the next 30s of the fight or the target's remaining life,
so hit rate is credited for building stack. The burn is the cap of a full crit attack (`burnIntensityCap`),
kept up by `1 − e^(−5s × procs/s)`.

On a boss (cooperative or `PRIORITY_MOB_IDS`) a burn weapon is always in hand. While the boss burn is
under 90% of what the fuel pick can light, gear is scored on that cap × the chance crit procs reach it
within 30s; otherwise on damage per second. Weapons are picked as pairs (higher copy in the mainhand),
then the other slots greedily with the pair in hand. A greedy slot never sees a full set swap, only
the loss of one piece.

Not modelled: invis's 1.25×, sugarrush, mentalburst kill refunds (cast opportunistically by
`getMentalBurstKill`, the score doesn't count them), mentalburst not proccing burn in the mp split.

**Stars handicap (2026-10-31).** The stars mainhand's +20 frequency is about 0.1–0.2 more attacks/s.
At a 2000 stack, each extra hit is credited +2000 flat, so the model picked double stars by a hair,
while in play it was a dps loss: no quickstab, and the stars' low item attack. `ROGUE_STARS_HANDICAP`
(10%) cuts a stars pair's damage score in the weapon-pair pick only. The fuel pick is unhandicapped,
because double firestars really does double the burn chance. If stars still win where they shouldn't,
raise the handicap.

**Rogue targets the focus (2026-10-31).** `aimAt` used to `change_target` the mob in reach when the
focus was out of it. `hitAndRun` follows `get_target()`, so with a non-priority boss out of reach the
rogue stood hitting whatever mob was on the priest. Now, like the warrior, it targets the focus and
`getRogueCast` swings at a mob in reach on the way. While the focus is out of reach, the gear loop and
the quickstab skill loop (both keyed on `get_target()` in range) idle. The follow-up still goes out
with the attack in `getRogueCast`.

## Warp vest (`useWarp`, merchant_gear.43.js, 2026-11-01)

The merchant's `smartMove` (caracAL) and `oldAdvanceSmartMove` (native) warp off a carried
`warpvest` when the mage can't magiport him. In `smartMove` that is `!canMagiportTo(toPosition)`.
In the native mover it is the branch the magiport check didn't take. Server facts
(kaansoral/adventureland_mongodb @ `93bb1c7`, live client 18285):

- **Charges.** A warp costs `G.items.warpvest.charge` (1) from the item worn in `chest`. The
  `slot` check runs before the skill, so the vest has to be worn at the cast. It only refills
  with a computer: +1 per hour, and once above 1 charge only 4% of those ticks add one. The
  tooltip shows `charges / charge × 100`%, so "over 100%" means 2+ charges.
  `RESERVED_CHARGES: 1` keeps one charge for manual use, so auto-warp needs 2+ and spends at most
  about one charge an hour. That is why short same-map hops walk (`MIN_SAME_MAP_DISTANCE`).
- **Swap.** Vest on → `warp` → old chest back, all sent in one tick. The server takes the charge
  while the vest is on and runs the jump 200ms later from the stored `blink` condition, whatever
  is worn by then. Equipping the same bag slot twice swaps back, because the first equip left the
  old chest in that slot.
- **Destination.** Always pass `[x, y, map]`. With an incomplete target the client warps to a
  random spawn somewhere in the world. `in` is an instance name, which equals the map name only
  for shared maps, so instanced maps (crypt etc.) are out. The server refuses a jump across
  `mount` (the bank maps have `mount: true`), so nothing warps into or out of the bank.
  `safe_xy_nearby` snaps the spot to a nearby walkable point, and `smartMove` walks the rest.
- **Landing.** Arrival comes as `new_map` with effect `"blink"` (`transport_player_to`). While he
  is `dampened` (a `fieldgen0` field) the jump is cancelled and nothing lands, so `useWarp` waits
  `ARRIVAL_TIMEOUT_MS` and falls back to walking.

## Farm library (`FARMS`, basic_function_farms.54.js, 2026-11-03)

- **One library, two keys.** Each farm spot is a named `FARMS` entry: a `SpotAnchor` plus its
  `mobs`. `DEFAULT_FARM` is config, and `currentFarm` is what `getFarm()` reads. `setCurrentFarm()`
  changes `currentFarm`, and an unknown name or no name falls back to `DEFAULT_FARM`. The old
  `map`/`mapX`/`mapY`/`mobsToFarm` globals are gone. The bare global `map` was especially risky,
  since any local `map` silently shadowed it.
- **Anchors are shared with the Witch's Cipher.** `getAnchorSpot` resolves `at`, else the middle
  of the `between` spawns on `map`, else the first `mtype` spawn on `map`, and snaps the result to
  a standable point. A farm's `mtype` defaults to its key, so `odino: { map, mobs }` alone anchors
  on the odino spawn.
- **Cached per name.** A resolved spot is cached in `farmSpotCache` and never recomputed, since
  `getFarm()` runs on most ticks. If a farm's spot cannot be resolved, `getFarm()` serves
  `DEFAULT_FARM` instead.
- **Tank settings ride with the farm.** `tanker` and `warriorHeld` used to be global config
  (`farmTanker`, `warriorHeldMobs`), so switching farms kept the old farm's pin, and the ent hold
  applied on mforest, where no ent spawns. They are now per entry, and `getFarm()` returns
  `warriorHeld` as `[]` when it is unset.
- **`currentFarm` is per character.** It is in-memory, not localStorage, so `setCurrentFarm` on
  one fighter moves neither the others nor the merchant: the merchant's mechagnome lure and ent
  drag read the merchant's own `getFarm()`. Anything that switches the party's farm has to run
  the setter on every character, or publish the choice for all of them to read.

## Kite stuck check is relative to the step (`trackStuckMovement`, basic_function_kiting.47.js, 2026-11-03)

- **What broke.** The old check flipped the orbit 90° whenever the average movement over the last
  five ticks fell under 2px. Fear cuts speed by 20/40/70 per level, so a feared tanking priest
  walked slowly enough to trip it while moving freely. He then flipped back and forth around his
  target. Standing still on the spot (a step under 3px, which sends no move) also counted as stuck.
- **Now.** `moveTowardDestination` records each step: where it started, how long it was and when.
  The next tick measures progress as a share of what that step could reach, which is its length
  capped by `character.speed` × the time since. `character.speed` already has the fear cut in it.
  The orbit flips when the average over `STUCK_WINDOW` (4) steps is under `STUCK_PROGRESS_SHARE`
  (25%). Ticks that ask for no step, stale steps (over 2s, e.g. after a park or a smart move) and
  reaches under 3px are skipped.

## Home is per character (`HOME_SERVERS`, basic_function.7.js, 2026-11-03)

- **The homes.** The party (mage, rogue, warrior, priest) and the merchant are home on USI
  (`DEFAULT_HOME_SERVER`). The rangers are home on their own realms: RANGER1 on EUI and RANGER2
  on EUII. `HOME_SERVER` is now this character's own entry, so every `isAtHomeServer()` check
  asks about the character running it.
- **Keep the party on one home.** Nearly every home check means the party's home: the cave's
  Dorr approach (each fighter checks its own), hopping home, the Witch brew realm, fatigue and
  the home window. A cave-party member with a different home would never come to Dorr. That is
  why the priest moved to USI with the rest. The rangers are not in `CAVE_PARTY`.
- **The hop owner's home is the party's.** Under caracAL the owner is the first enabled
  character in config order (`shouldOwnRealmSockets`), and `MoohThatCow` comes first there. A
  ranger owning the hop would send the party home to EU. Keep a USI character first among the
  enabled ones.

## Party presets follow the realm's home ranger (`DYNAMIC_PARTY_PRESETS`, 2026-11-03)

These are the user's rules, set after homes moved (USI for the party, EUI for RANGER1, EUII for
RANGER2). A ranger joins mostly on its own home realm, where it is not abroad.
- **franky:** always warrior + priest. The third is the home ranger on EUI/EUII, else the rogue.
- **icegolem:** always priest + mage, and the priest heals. The third is the home ranger on
  EUI/EUII, else the rogue. The EU ranger used to heal with the rogue along; the priest took the
  rogue's slot on 2026-12-20 because the icegolem got too dangerous for a ranger healer. The
  USI/USIV warrior + priest + mage entries are gone.
- **snowman:** always RANGER1. The EUII → RANGER2 entry is gone.
- **witch:** warrior + priest + mage, or the home ranger in place of the warrior on EUI/EUII.
- **crabxx, pinkgoo, wabbit, dragold** are unchanged. They are special cases, where the ranger is
  there for faster clearing.

## Back to the pre-Halloween settings, under the new homes (2026-11-03)

Compared against `12da697^`, the commit before "add all halloween events" (2026-10-22):
- **ASIA ignored again.** `IGNORED_REALMS = ["ASIAI", "ASIAII"]`, as before Halloween. ASIA is no
  character's home. Horseman keeps `ignoredRealms: []` (left as it is until next Halloween).
  crabxx's own ASIA list went away because it now repeats the default.
- **Presets for the old home move to the new one.** USIV was home, so its entries were the home
  tuning. dragold and pinkgoo had an identical USI entry, so their USIV entry was dropped.
  mrpumpkin, wabbit and snowman had none, so their USIV entry became USI.
- **Left alone:** `KNOWN_TANKERS` (`TRUSTED_PARTNERS` was dropped on purpose by bb80efa so our
  priest leads Earth), the horseman and witch presets, and the merchant's home-only Horseman.
  The farm, `partyMems`, `desiredElixir`, `USE_CAVE_STRATEGY` and the other `HOP_BOSSES` entries
  were already the same as before Halloween.

## Bean sets the configured home (`settleHome`, basic_function.7.js, 2026-11-03)

- **When.** `isHomeUnset` holds when `parent.character.home` is known, differs from `getHomeServer()`,
  and we stand on that configured home. Off it nothing happens: `set_home` makes home whatever
  realm we stand on, so asking anywhere else would set the wrong one.
- **What.** Walk to Bean (G.maps.main `bean`, about 74,-34, through `getStandablePointNear`), and
  ask with `set_home()` once within `BEAN_REACH`. The public server (`socket.on("set_home")`) has
  no distance check, but the live server runs ahead of the repo, so we walk anyway.
- **Refusals.** The server allows one change per 36h (`sh_time` with `hours`); we wait that out.
  The live server also has `cant_when_sick`; we wait out `hopsickness`. Anything else retries after
  60s. A home that is not readable (undefined) is never set blind, because a wrong set costs 36h.
- **Before anything else.** Fighters run `useHomeSettingStrategy` first in `fighterStrategies`, so it
  owns the tick until it is done, except inside a cave run or a crypt. The merchant starts his loops
  (bank, lure, ents, cavalry, events, scouting) only after `settleHomeFirst` returns. His 750ms tick
  and skill loops run regardless.

## The Witch's day goes to the first stalled narrow board on any realm (2026-11-11)

A week without the 50. On 2026-11-11 the merchant flushed 5 mixes solo onto USI's fresh board at
minute 20 and earned 5 Parcels; an observer snapshot afterwards showed USI's round had been cracked
three times, none ours. He was feeding a faster solver: each crack resets the board, so his next mix
faced a fresh one again (a first mix averages ~1.25 right places, hence ~5 Parcels).

From the server source (`node/logic/witch_cipher.js`):
- One claim per account per UTC day, keyed `claim:<owner>:<day>` in a collection all realms share;
  `day` is the UTC date the round *started* on. The first brew fixes the realm; any other realm
  then refuses with `witchcipher_elsewhere`. So the day's rounds on US, EU and ASIA (up to three,
  read off the lineups) are three chances for one set of mixes.
- `witch_cipher_publish` broadcasts `possible`, `mixes`, `cracks`, `gather_end`, `end` in
  `server_info`, which the realm observers receive, so every realm's board is visible from anywhere.
- `witch_cipher_brew` checks only live round, reach (a computer passes), not in bank, ingredients and
  the claim: no hop-sickness check. `witch_cipher_reload` sets `player.witchcipher` on login mid-round.
- The live server keeps a finished round in `S` until the next one, so a snapshot after a round is a
  census of how far other players got.

Census of 2026-11-11's last rounds (realm: final board / mixes after the last crack / cracks): USI
1024/0/3, USII 80/2/1, USIII 405/1/0, USIV 9/4/3, USV 24/3/4, EUI 1024/0/1, EUII 1024/0/0, EUIII
2/5/1, EUIV 108/2/1, ASIAI 6/5/0, ASIAII 1024/0/0. Other players crack on most realms, and the best
boards are the ones narrowed and then abandoned by a player out of mixes (EUIII at 2): free 50s.

Policy now: the day's mixes go to the first **narrow and stalled** board on any reachable realm;
the solo flush only in the day's last reachable round, late. Simulated: solo from a fresh board
cracks 33% (~26 Parcels); after 1 / 2 / 3 mixes by others 72% / 95% / 97% (~47 / 60 / 61 Parcels);
with 5–8 mixes by others it drops to ~84% because they crack and reset first.

- **The day** (`getWitchDay`, basic_function_events.53.js): `character.witchcipher` during a round
  here, else the hop owner's `witchDay` from `witch_cipher_info()` (25). `canWitchDayBrewOn(realm)`
  is false until the day is known, so nothing hops on a guess. `noteWitchDay` records each brew's
  `mixes_left` and the realm at once, `forgetWitchDay` after a final refusal, since the 5-min refresh
  would otherwise let him hop to a second realm after claiming the first.
- **Brew realms** (`getWitchRealmStatuses`): every fresh, reachable realm from `ServerRealmData`,
  this one first; just this one without realm data. `isLastWitchRoundOfDay(cipher)` looks across them
  for a later round before the round's UTC day ends; `isWitchFlushDue` is that plus `end −
  WITCH_FLUSH_LEAD_MS` (3 min). The quiet-timer flush is gone with `WITCH_QUIET_MS`,
  `witchBoardSeen` and the `witchSoloRound` latch: it counted gathering minutes and always fired at
  minute 20.
- **Strike** (`isWitchBoardWorthStriking(key, cipher)`): `possible ≤ WITCH_STRIKE_POSSIBLE` (64, now
  in 53) and the board untouched for `WITCH_STRIKE_QUIET_MS` (20s), tracked per realm in
  `witchBoardsSeen` from whatever polls it (the merchant's tick here, the 10s hop loop abroad).
  `witchStrikingBoard` (realm|round|cracks) exempts the board we are already brewing on, since our
  own mixes keep it moving; a crack by someone else changes `cracks` and drops the latch. Racing an
  active solver is skipped on purpose: it cracks within its next mix or two and resets the board.
- **Brewing wants him here** (`isWitchBrewDue`): a strikable board here, or the day's last round
  here (from `gather_end − WITCH_STAGE_LEAD_MS`, as before). `canBrewWitchCipher` also admits a
  strikable board during gathering.
- **Hop alone** (`getWitchHopTarget`, 25; the `witchAlone` rule, server_hop.14.js, first in
  HOP_RULES): nothing while brewing is due here; else the narrowest stalled board elsewhere with
  `WITCH_HOP_BUDGET_MS` (75s) left, else the day's last round elsewhere once `end − lead − budget`.
  He has a computer, so he brews from the landing spot. `steerSplitParty` points the fighters home
  while he brews abroad (before, with no boss target, it pulled them to his realm), and he rejoins
  them when idle abroad. Foreign early-hop stays are gather-only for the party
  (`getForeignEventStayMs`); the merchant brews alone. The `brewAlone` rule and `isHomeWitchBrewDue`
  are gone: home is not preferred.
- **After a hop** `bankLoop`'s first run (merchant_bank.17.js) yields while `isWitchBrewDue()`, like
  it does for a pending parcel; otherwise its floor walk under `DUTY.ERRAND` would hold the strike
  for minutes. `brewWitchCipher` no longer needs `hasVisitedBank` and skips the Parcels-room bank
  trip before the first visit: the bag was packed before leaving.
- **Packing** (`needsWitchPack` / `packWitchBag`): once per UTC day, all four kinds out of the bank
  when a brewable round is live or within `WITCH_PACK_LEAD_MS` (30 min) on any brew realm
  (`isWitchBrewAhead`), or as a fallback when brewing is possible here. `isHeldForWitchBrew` keeps
  them in the bag on the same condition. The per-round retrieve (`witchRetrievedRound`) and the
  per-tick bank+bag `pickWitchMix` pre-check are gone (the latter re-scored a wide board every ~1ms
  tick).
- **Assumption**: the merchant is the hop owner (`shouldOwnRealmSockets`, the first enabled caracAL
  character), so `getRealmData()` serves him. With a fighter as owner there are no foreign strikes;
  the merchant still brews on the realm he is on.
- Pending the observer recording (`witch_recorder.js`, every realm's `possible` on change): the
  quiet threshold, the hop budget and the flush lead are first guesses.
- Removed names: `hasHomeWitchRoundToday`, `isWitchBrewRealm`, `isHomeWitchBrewDue`,
  `canBrewWitchAt`, `getWitchReturnAt`, `WITCH_APPROACH_POSSIBLE`, `WITCH_QUIET_MS`,
  `isFlushingWitchMixes`. Earlier sections above describe the home-first design they belonged to.

## The bank cache is warm across restarts, and the first visit is one floor (2026-11-11)

`bankCache` only ever fills from `character.bank`, which the server sends while the merchant stands
in a bank map, and nothing restored it: `syncBankData` pushes the cache to aldata.earthiverse.ca,
it never pulls. So every restart or hop began blind until `bankLoop`'s first run, and that run
walked both floors. From the server source, entering any bank map runs `mount_user`, which loads
the account's whole bank document (`player.user = R.user`) and nulls it on leaving; only the
operations are floor-bound (`bank_retrieve`/`bank_store` need `bank_packs[pack][0] == player.map`).
Reading is floor-free, so the second floor only re-read the same packs.

- The first run visits `BANK_FLOORS`' first floor only, then goes on as before.
- `updateBank` persists the merged cache to storage (`set("bankCache")`, throttled to
  `BANK_CACHE_PERSIST_MS`, 5s) and `bankLoop` writes it once more when it ends. The next session
  starts with `bankCache = get("bankCache")`. The merchant is the only character that touches the
  bank, so after a hop the warm cache is exact; a manual bank edit is stale until the first visit.
- `hasVisitedBank` keeps its meaning (a real visit this session) and `isBankKnown()` is that or a
  warm cache. The Witch reads switched to `isBankKnown` (stock publishing, attending, packing,
  the Parcels-room store): all of them walk to the bank before acting on it. `isMerchantBusy`
  (merchant_frenzinesss.100.js) and the scout still wait for the real trip on purpose.

## Grace planning for listed upgrades (`merchant_grace.56.js`, 2026-11-11)

Untested in-game. Built from the server source (`node/server.js` upgrade handler,
`design/upgrades.js`) and checked against live `G.upgrades`, which matches.

**What the server does.** For an upgrade to level `n` with base chance `p`:

- Grace number `N = max(0, min(n+1, item.grace + min(3, p.ugrace[n]/4.5) + igrace) +
  min(6, S.ugrace[n]/3) + p.ograce/3.2)`, then `g = N * (p/n + 0.001)`. `igrace` is +1 / -1 / -2
  by the item's level 0 grade.
- A primling (offering grade 1) against the item's *current* grade: grade 0 `1.5p + 1.2g`,
  grade 1 `1.4p + g`, grade 2 `1.15p + g/3.2`. No offering: `p + max(0, g/4.8 - 0.4/(n-0.999)^2)`,
  so grace is nearly worthless without one.
- A scroll one grade above the item (`n <= 10`) turns `p` into `1.2p + 0.01` first and lifts the
  cap from `min(p+0.24, 2p)` to `min(p+0.36, 3p)`.
- A primling with no scroll adds a flat +0.5 `item.grace` in 1s (+1 with a stat scroll, on items
  that take one; not used here).
- `p.ugrace[n]` / `S.ugrace[n]` (personal / realm-wide) gain 1 per fail at `n`, and a fail at
  `n+1` also adds 1 to level `n` (2 when `n+1 >= 8`). **Any** success at `n` zeroes both for `n`.
- `p.ograce` gains 0.6 per failed primling upgrade, is cut to a quarter by a primling upgrade
  success and to zero by a primling compound success.
- `item.grace`, `ugrace` and `ograce` never reach the client. `upgrade(item, scroll, offering,
  true)` does: it returns the real chance and `item.grace` and consumes nothing.

**Why it is a planner and not a rule.** At 5m a primling, feeding is rarely worth it: a fed
primling adds `0.5 * (p/n + 0.001)`, under 1% on a +7 high-grade item, so it only pays once an
attempt is worth roughly 100m. A fodder fail adds about the same grace (1/4.5 + 1/3) for a ~250k
vendor helmet at +7. So the order that falls out is failstack first, one primling on the real
attempt, feeds only on very expensive items. Without a primling the stack is divided by 4.8 and
only pays on dearer items — the planner decides, nothing is hard-coded.

**How it runs.** `findAndUpgrade` hands an item to `planGraceStep` when `UPGRADE_CONFIG` lists it
with `graceFromLevel` at or under its level and no craft is climbing it, and (since 2026-11-15)
for every `isRareItem` upgrade too. Before that, a rare item simply took a primling whenever one
existed and waited for one that was still banked, so primlings went on everything and failstacking
never ran off the list. Now the planner prices that choice like any other, and with no primling
it still upgrades, or failstacks when that is cheaper. An unlisted item's worth falls back to
`item_value × 2`. The plain climb cost is no good there: it blows up at rare grades
(`handofmidas` +9 comes to ~49b), which would push every plan to feed and stack. A line worth more
gets a `value` in `UPGRADE_CONFIG`. Offering lookups include every bank pack, where primlings are kept. Each tick:

1. One calculate-only upgrade (same-grade scroll, plus a primling if one is on hand) gives the
   chance; `estimateGraceNum` inverts the model to the grace number, hidden counters included.
2. `planGraceUpgrade` compares gold per success for: upgrade now (scroll grade or grade + 1, with
   or without a primling), feed one primling first, or failstack first. Lowest wins.
3. Stack: `runFailstackStep` buys/climbs a `helmet` and fails it at the item's next level. A helmet
   that gets through is tried once more (that fail still feeds the level below and risks nothing),
   then sold. The gate `gain >= risk` weighs a fail's gain against a success wiping the stack —
   the realm's stack included — so an already-warm level is upgraded on, not stacked.
4. The lookahead (`FAILSTACK_LOOKAHEAD`) is there for the no-primling case, where the chance does
   not move at all until grace clears the `0.4/(n-0.999)^2` offset.

Feedback, since the caps are hidden too: a feed that did not move the chance marks that copy
capped (`graceFeedCapped`). A fodder fail is always assumed to add the full 0.56
(`FAILSTACK_GRACE`); measuring what it really added was cut for brevity (the user's call), so a
capped realm counter can cost a few wasted helmets. `stackFails` stops the stack at 18 own fails
without a success.

**Worth** (`getItemWorth`) is what losing the copy costs: `UPGRADE_CONFIG[name].value` (level 0
gold, or `{ level: gold }`), else the vendor price, else the recipe (ingredients priced the same
way, plus the craft cost), each climbed to the copy's level on plain scrolls; anything else is
`item_value(item) * 2`. The config shape follows earthiverse's `ItemConfig` (one object per
item); his planner is the same cost-per-success idea but assumes zero pity grace.

**Things that look odd but are meant.**

- `helmet` is both the lucky-slot probe item and the fodder. `sellProbeItems` stands down while
  `isFailstacking()`, and `sellStaleFodder` (when `findAndUpgrade` has nothing) only sells helmets
  at or above the probe's own max level.
- `firestars` grades are `[0,4,10,12]`: rare from +4, so it needs `scroll2` and a primling counts
  for little on it. The other fiery weapons are `[0,8,10,12]`.
- Compounds have no failstack. The compound formula reads the three copies' grace and `p.ograce`
  only (`0.027 * (sum + 0.5 + ograce)` with an offering, `0.007 * (sum + ograce)` without);
  `cgrace` is initialised and never used, a scroll-less feed is refused for anything not
  upgradeable, and a plain failed compound moves no counter. Raising `ograce` on purpose costs a
  primling per fail, so the only free lever is timing: a listed set (`graceFromLevel`, same
  config) always takes a primling and `shouldHoldCompound` keeps it back until the calculate-only
  chance reaches what `COMPOUND_WARM_OGRACE` (1.2) would give, or `COMPOUND_HOLD_MS` (1h) passes.
  A set already at its cap reads warm at once. Unlisted sets keep the `isRareItem` rule.

## Immunity, hunter's mark and piercing shot against the server (2026-11-12)

Checked against `socket.on("skill")` / `commence_attack` in the server's `node/server.js`.

- `immune` mobs (slenderman, tinyp, tiger, goblin, pinkgoo, snowman, wabbit, the four xmages)
  refuse every skill without `pierces_immunity`, with `skill_immune`, no mp and **no cooldown**, so
  a loop that keeps picking one retries at its floor forever. `zapperzap`, `mentalburst`, `curse`
  and `cburst` do not pierce; `attack`, `heal`, the ranger shots, `cleave`, `taunt`, `quickstab`
  and `quickpunch` do. `getZapTarget`, the rogue's mentalburst picks and `rogueFightModel` filter
  on it. `scare` and `stomp` skip immune mobs server-side, so `scareAwayMobs` ignores them.
- `huntersmark` is not an attack: the handler adds `marked` directly, immunity or not. The mark
  target is therefore not filtered on `immune`, only on `1hp` (10% of a 1-damage hit is nothing).
  It picks like curse, by `partyDpsThrough` (shared with `curseValue`), grow mobs and cooperative
  bosses first.
- `piercingshot` is 0.75x attack with 500 extra piercing on top of ours, which the server counts
  twice. Against `armor - 2 * apiercing` it passes a plain attack near 120 (+8% at 200, +20% at
  300, +41% at 500), not at 700. It costs its flat 64 mp, not `mp_cost`.
- `cleave` reaches `dist < range`, no `xrange`. The safety scan in `getSafeCleaveWeapon` keeps
  `xrange` on purpose: on a laggy ping a porcupine a step outside must still veto the swing.
  `mobsLeftAfterCleave` uses the exact range, so agitate still takes the outer ring.
- `CLEAVE_ONE_HIT_MULTIPLIER` is the roll's floor (0.1): at the midpoint half the "kills"
  survived and came back aggroed.

## One impact swap for every class, on slot leases (`maybeImpactSwap`, strategic_fn.11.js, 2026-11-12)

Supersedes `maybeCandySwap`, `maybePaleclawSwap`, `maybePiercingSwap` and the `isEquipingItems`
latch described in the older sections above; the timing in `swapUntilImpact` is unchanged.

- **What the server reads when.** At the cast (`commence_attack`): attack, crit, critdamage,
  blast/explosion, lifesteal, manasteal, piercing (first count) and the freeze/burn/poison/stun/
  petrify/hex rolls. At the hit (`complete_attack`): piercing again, the sugarrush and frenzy rolls,
  and at a kill the luck, xp and gold. So anything in the second list can be held only until impact.
- **One picker.** `getImpactSwapIns` lists every bag item worth holding at impact, per slot it fits:
  proc gear by `(attr0 gained) x rolls x shots the proc is worth` (`impactProcShots`: frequency x
  duration, 24 shots for sugarrush, 2.4 for frenzy), piercing by `impactPiercingValue` (share of the
  shot, counted once, the heal formula under cupid). Both are deltas against what the slot holds, so
  a cane over a piercing blade pays for the piercing it drops and an ololipop's own sugarrush is not
  counted twice. `maybeImpactSwap` takes them best first while `impactSwapFits` still clears the
  penalty inside the shot's cooldown. Below `IMPACT_SWAP_MIN_VALUE` (1% of a shot) nothing rides.
- **Rolls.** One per projectile with `procs`: the ranger passes its arrows by default (5shot = 5
  frenzy rolls) and 0 for a cupid heal, the rogue 2 when the follow-up stab rides.
- **Kill bonuses stay on.** `hasKillBonus` keeps any slot holding luck, xp or gold out of the swap
  (it was luck only): `xpm`/`goldm` are read at the kill like `luckm`.
- **Restore is what the slots held**, forced, by default. The warrior used to leave it to the gear
  loop, whose penalty budget could hold the real weapon back a cycle.
- **Leases, not a latch.** `takeEquipLease(owner, slots, ms, penaltyMs)` for the impact swap,
  cleave and shelter. An ordinary `equipBatch` drops leased slots (both hands when either is
  leased) and keeps `penaltyMs` out of its budget, instead of bailing whole; a holder's own equip
  passes `preventKeySnatch: false`. Leases expire, so a lost reply cannot strand the gear loop.
  `isGearBatchInFlight` only stops two ordinary batches overlapping. `isEquipBusy()` is the old
  latch's meaning for the readers that want it (energize pairing, midas, the debug checks).
  Cleave still waits on any live lease: `canAffordSwap` does not count another holder's penalty.
- **Worn instead of swapped.** With `impactSwapRoom() === 0` (cycle too short for one slot at this
  ping) the paleclaw can never ride, so the scorers value it worn: `wornFrenzyFrequency` in the
  rogue and mage fight models, `pickAmuletWithFrenzy` over the warrior's and ranger's default
  amulet (attack x frequency through `projectStatsWith`). With room they value it at 0.
- **Mage model.** `impactSwapPiercing` still assumes the piercing weapon rides every shot. With room
  for one slot and frenzy worth more, the paleclaw rides instead and the model reads slightly high.

### Warrior: frenzy first, and never in cleave's way (2026-11-12)

- `prefer: ["frenzy"]` puts the paleclaw ahead of the value order in `maybeImpactSwap`; the other
  classes still pick by value.
- `isCleaveDue()` now gates the whole swap, not only the paleclaw: when cleave is able to swing
  before the next attack (off cooldown by then, and `getSafeCleaveWeapon`: mp floor, weapon, safe
  to aggro), the attack carries no swap-in. Cleave waits on any live lease, and it rolls frenzy
  and sugarrush once per mob it hits, so its swing is worth more than the attack's one roll. The
  user asked for able-or-not, not a countdown to fit the swap into.
- It is false when cleave has sat ready for a whole attack cycle without swinging: then something
  else holds it back (ping, penalty, call cost) and the attack's swap should not wait for it.
- The pull-mode `hasCleaveRoom` / mp-floor conditions the paleclaw had are gone: below the mp
  floor `getSafeCleaveWeapon` already says cleave is not able.

## A/B testing disconnects: move spam while roaming (`roamAbtesting`, 2026-11-12)

Diagnosed from the code against the server's call limit (200 cost per 4s, a `move` is 2.5); no
`limitdcreport` was read, so confirm on the next event.

- With no enemy in sight the fighter walked to any teammate whose `target` was not in
  `parent.entities`. Our own character is never in there, so a priest healing us, or a teammate
  targeting another teammate, counted as a fight out of sight, and the branch had no distance
  check. Standing on that teammate, each `move` ended at once, `getLoopInterval()` is 1 ms with no
  target and the attack ready, and the main loop sent the next one.
- Now a target on the team is not a fight, the teammate must be farther than
  `ABTESTING_REGROUP_RANGE` (80, the tanker branch's own number), and `moveInAbtesting` sends
  nothing at `cc >= 125`, like the kite loop.
- Not the cause: harakiri (`suicide()` fires in PvP but the server only kills), and the 1000 ms
  minimum-ping shutdown in `basic_function.7.js` (not specific to the event, same symptom if it lags).

## The crypt run is judged, not listed (`crypt_fighter_strat.16.js`, 2026-11-15)

**No instance info exists.** A crypt's `instance.info` is created empty and only duels fill it, so
the client only knows what is in view. What makes a ledger exact instead: every crypt mob has
`respawn: -1`, and the spawn table (`G.maps.crypt.monsters`) gives the counts and types.

**Kills come from the party `game_log` kill line, recorded by the priest alone** (see "Dungeon kills, debug logs and ripen targets" at the end). The old `death`-event ledger needed the mob in view.

**One model for all eight bosses** (`canHoldCryptBosses`, `isCryptKillable`). Nothing is listed as
killable; a boss is wanted when its dps on the tanker stays under `CRYPT.holdShare` of the party's
heal per second and our damage outpaces any heal on it, however long the kill takes (the old
`CRYPT.maxKillS` cap was dropped 2026-11-18, which also lets Spike in). Server facts the model
leans on:
- `anger` (Bill, Lestat) re-targets a random player within 300 every 8s; it is charged as one hit
  on the worst-off member per cooldown, since the holder takes it straight back.
- Orlok's zappers hit everyone within 300 for pure damage and stack up for their whole degen
  lifetime (`cryptSpawnDps`). That is what rules him out, not his own attack.
- Aura conditions with `incdmgamp` (Angel's curse) multiply the whole cluster's damage here, since
  `calculateDamage` does not read it yet.
- Bill is `poisonous`: every monster hit procs `poisoned` (5s; heals ×0.25, potions ×0.5), and at
  1.4 hits/s the holder never sheds it. `canHoldCryptBosses` scales the party's hps by
  `poisonHealShare` (shared with the other dungeons' `getHealShare`, `pnresistance` resisting);
  without it Bill read as holdable at any level (2026-11-18).
- Elena heals her focus only within 120 of it, herself otherwise (66k per 0.8s). Alone she cannot
  be out-damaged, so she is never hunted and never counts toward "bosses left". Next to a tankable
  boss the tanker's kite is anchored on her (`pairWith`), and she becomes the target the moment
  her heal goes to the partner.

**A cluster too strong is pulled apart, not fled from.** `planCryptFight` drags one holdable boss to
the nearest junction clear of the others through `dragToSpot` (the franky drag), via the
`getCryptKiteAnchor` hook in `resolveKiteTarget`. Arriving with the cluster still too strong, or
having nothing holdable, is a retreat: scare, block those types for `CRYPT.memoryMs`, walk to a clear
junction. The block is what stops patrol → retreat → patrol flapping.

**Trips need a stop watcher.** `selectFightTarget` does not run the crypt strategy while its own trip
is under way, so a patrol or nest walk passes `stopWatcher` (`shouldStopCryptTrip`) to notice a boss.
The old per-tick `setInterval` did that job and stacked up.

**The tanker leads, the rest follow** (`followCryptLeader`, by `parent.party[TANKER]` when out of
view). Nothing is judged without tanker and healer in view (`fight.isReady`): otherwise the holder
falls back to ourselves, nothing looks holdable, and the run would close itself. A full junction lap
with nothing fought closes the run, which covers a missed kill.
- **The search lap is walked by everyone (`patrolCrypt`, 2026-11-16)**, each from its own
  `cryptMemory.patrol`, so nobody waits on a tanker that is stuck or busy. Starting from the same
  spot they pick the same nearest junction and stay together; one that loses the tanker or healer
  from view drops back to `followCryptLeader` through `fight.isReady`. Whoever finishes an empty
  lap first closes the run. The nest walk (`pickCryptMinion`) and the supporter bait stay
  tanker-led.
- **The mage scouts (`scoutCrypt`).** Out of the tanker's view it would be pulled back, so with no
  boss in view, none on it and the vbats done, it keeps walking (blinking) the lap after the boss
  types nobody has a sighting of, and stops on sighting any boss. A lap with none ends the scouting
  for that instance (`isScoutDone`).
- **A patrol leg ends on a teammate's sighting (`hasNewCryptSighting`).** The crypt strategy does
  not tick during its own trip, so the watcher reads the shared sightings directly; it only fires
  for a wanted type with no sighting when the leg began and only on one newer than ours, so a
  roaming boss or a tombstone we hold never restarts the leg.
- **No crypt-only skill caster (2026-11-16).** The class skill loops run in the crypt anyway, so
  `useCryptSkills` only cast twice, and its absorb hold check lost to the loop that had none. Its
  two crypt rules live in the priest's pickers: `getAbsorbTarget` skips an ally whose attackers
  `canAbsorbInCrypt` says we can't hold, and `getCurseTarget` takes `getStrayCryptPartner` first,
  under the cooldown but ahead of the mp floor. Its warrior taunt never fired (the priest tanks the
  crypt), and the warrior's own taunt pickers need a bait boss, a farm hold, the farm spot or the
  tanker role, none of which the crypt gives.
- **Spawns wait for the ally's courage, everywhere (2026-12-10).** `getAbsorbTarget` skips an ally
  holding only mob spawns (`isMobSpawn`) while each damage type is under its courage, mcourage or
  pcourage: the server only fears past each one and the ally's scare clears them. First written
  for Spike in `canAbsorbInCrypt`.
- **Telling a boss's spawn from a map mob (`isMobSpawn`).** The server marks spawns (`spawn`,
  `master`) but `monster_to_client` sends neither. What shows: a spawn is born already targeting a
  player (`stype: "spawn"` → `target_player`), and vanishes when it loses that target. So
  `noteBornSpawns` (socket `entities`) remembers every mob that arrives `young` with a target. A type
  only bosses make (jr, greenjr) counts by type alone; one a map also spawns (crabx, bat) needs the
  seen birth. Not hp-full-with-target: crabx has `aggro: 0.5` and shares crabxx's spawn box, so a
  natural one hits a passer-by at full hp. Not `s.young` alone: it lasts 500ms.
  The type must be one some boss spawns (2026-12-20): only `stype: "spawn"` is created with a target,
  but a hit or agitate gives a still-`young` map mob one too, and the id stays noted for life. A
  fireroamer noted that way would read as a spawn, so the priest would leave it on the mage. Natural
  aggro can't do it (`can_attack` waits 1.2s from birth). Types both a boss and a map spawn (crabx, spider, jr, greenjr) keep that small error, which is fine: crabx are mixed at the event anyway.

**Priest tanks the crypt, and freezing is part of the model (2026-11-15).** `assignRoles` pins the
priest inside the crypt: a ranged tank can kite, a melee one cannot. Server facts behind it:
- `frozen` is `frequencym: 0.3` and `speed: -40` for 5s. A snowball freezes a monster every time
  (720 range, any class); a freeze weapon only by `attr0` percent per hit. Each character publishes
  its own uptime (`cryptFreeze`) and the model takes the party's best.
- A frozen melee boss is slower than any of us, so a ranged victim that outranges it takes nothing
  for that share of the time (`isCryptKitable`); anyone else takes 30%. This is what lets
  Marceline (8960 x 2) and Angel (2680 x 4) pass the hold check at all.
- A boss's spawns (`stype: "spawn"`) each target one player and are removed outright when that
  player's target drops, so a scare deletes them. Nobody needs a call: each character scares on its
  own when a zapper is on it. With the whole party able to scare, a zapper's modelled life is the
  scare cooldown instead of its 64s degen. Server (line ~14407): one spawn per interval in total,
  beside a random damager (`points`, within 400); each zapper zaps every player within 300 for 1200
  pure a second. Cleared with its owner's scare, half a cycle's worth stand on average, each mostly
  zapping its owner, so Orlok's cost is 1200 x (5000 / 2 / 1600) ~1.9k/s, charged once (2026-11-18;
  it was ~11k/s, three zappers charged to every member, which kept him off `wanted` and made the
  party back off him).
- Spike's bats are the same kind of spawn, five a second. They are left out of the hold check
  (splash and the heal guard's scare deal with them), and a boss with fighting spawns is fought
  under the pull strategies. Spike never roams, so his spawn box is seeded as a sighting.
- **Zappers and bats only land on players in the boss's `points`**, and any hit of 1 or more adds
  one (a snowball counts). So the tanker never damages a zapper boss: it holds it by absorb alone,
  never gets a zapper, and never has to scare the boss off itself.
  The hold does not spare anyone zaps (checked 2026-11-25): `zap` hits every player within its
  300px radius whoever damaged Orlok. Its worth is the scare: scare removes the scarer's own spawns
  but also drops Orlok, and the tanker's zappers otherwise live ~64s on degen.
- **Spike was held the same way (2026-11-16), undone 2026-11-18.** Bats on a priest that hit Spike
  piled up until the emergency scare, which also drops Spike onto a damage dealer. The user wants
  the priest hitting him; a bat is 50 attack at 0.7/s (~16/s on 600 armor), so the pile is cheap
  until the scare. `CRYPT.untouchedSpawns` is now Orlok's `zapper0` alone.
- **The last tankable boss is bait while a supporter lives** (`baitCryptSupporter`). Nobody hits
  it; the tanker walks it to the supporter with the same drag, and it is only fought again once
  the supporter is dead or given up (`isSupportGivenUp`: a full lap without finding her, or
  `CRYPT.pairPatienceMs` next to her without the heal moving over). Before the last boss the
  party still hits a partner freely, since another one is left if it dies.
- Snowballs are optional: the merchant sells them, and without any the freeze credit falls back
  to the frost staff's chance per hit.

**An opened crypt is left to age (`cryptVisits`, 2026-11-15).** Untargeted monsters level on a
server timer that runs for every instance, paused or not: one level per
`max(3min, max_hp * 30ms) * 2^(0.3 * (level - 1))`, each worth +0.25 `luckx`, half the base hp,
12.5% attack and 0.034 frequency. After 54h (earthiverse's wait) that is Lestat level 6, Bill 5,
Elena 7, and the vbats level 8 at double attack; Spike never levels in that time (18.7M hp).
- **A boss's own drop table scales with its level, not `luckx`** (`shouldItemDrop`, server.js
  ~2370: `share * luckm * monster.level * monster_mult`). `luckx` only feeds the global and map
  tables. So Lestat's two 0.5% `vhammer` rolls are ~1% a kill at L1, ~3% at L3 (8.11h), ~4% at L4
  (16.75h), ~5% at L5 (30h). `ageMs` was set for L3 (removed 2026-11-18: ripening below). Being targeted resets a
  boss's level timer (`target_player`), so only untouched bosses age.
- Crypts are opened in batches, since the instances outlive their visitors (only paused) and
  keep levelling. `openCryptInstance` appends `{ instance, openedAt, realm }` to `cryptVisits` and
  never sets `cryptInstance` itself. A fighter promotes the oldest aged one of its realm
  (`startAgedCrypt`) once the whole party is on that realm, since a priest alone at home would
  otherwise start the run by itself.
- **Hops and events go first, and the crypt waits for us (2026-11-15).** An open `cryptInstance` no
  longer holds the hop (`HOP_RULES` "instance" keeps only the cave run), the party plan, or the
  Witch gathering; events already outranked the crypt in `fighterStrategies`. Nothing has to be
  saved to resume: `cryptInstance`, the kill ledgers and `cryptMemory` all stay, the crypt strategy
  answers nothing on a realm other than the crypt's own, and once home with nothing above it
  claiming the tick it walks back in through `enter("crypt", name)`, which costs no key.
- Re-entering an existing instance by name costs no key, so `closeCryptRun` keeps a crypt with
  mobs left on the list as a record, never run again on its own: `leftAt`, its `killed` ledger and
  `isMinionsSwept` (which `readCryptRun` merges back in if it is ever entered again), and
  `bossAges` for each boss still alive (was `bossLevels` until 2026-11-18; see ripening). Only a crypt with every boss and vbat dead,
  or one that is gone (`isGone`), is dropped.
- Bosses in view carry their live stats; the ones not seen yet are judged at the level the timer
  predicts (`agedCryptBoss`), not at G's level 1.
- A server restart wipes instances. `enter` then fails with an `invalid` response, and
  `isCryptGone` closes the run (only on the visit's own realm), and the next aged entry is tried.
- (Superseded 2026-11-18.) The batch was sized by clear time, `ceil(ageMs / cryptClearMs)` fresh
  crypts ageing at home. With no whole-crypt ageing, `autoOpen` alone caps the open crypts, and
  `ageMs`, `clearMs`, the `${id}ClearMs` average and the merchant's waiting cap are gone.

**Sightings are shared.** The mage blinks ahead, so each character publishes its sightings through
`publishCharacterInfo` once a second and merges the party's by newest `at`. A spot found empty is
a tombstone (`isGone`), not a delete, or a stale copy from someone else would bring it back.

**From earthiverse's crypt setup:** supporters are never frozen (a slowed Elena can't stay within
heal range of her partner), and the priest curses a partner that is outrunning her. Kill order is
supporter first, then whatever is nearest. His warrior's splash/single weapon swap is what
`getWarriorMainhand` already does under the pull strategies.

**When the tanker is down, nobody fights (`escapeCrypt`, 2026-11-15).** The tanker counts as down
when it is dead in view, publishes `rip`, or its party entry is in another instance (respawned and
walking back). Followers then hold fire: a boss on us is kited to the entrance through the same
`dragToSpot` anchor (`cryptPlan.isEscape`), one on an ally is kept in front of us from its far side
(`holdBehindCryptBoss`), otherwise we wait at the entrance. Before this they walked to the dead
tanker's last party position, straight into whatever killed it; a simulated run wiped that way
every time. The tanker's state now comes from its published info (`isDungeonTankerDown`), not
`parent.party`, whose position lags.

**Nobody follows a leader; the party shares a gather point (2026-11-18).** Trailing the tanker
stood everyone at the entrance whenever it was out of sight (`parent.party` gave a stale spot or
none), and `parkAt` on it every 1ms loop got the warrior disconnected for move spam. Now any
character, of any role, publishes the spot it picked for itself (`setDungeonGoal`: nest, junction,
boss box, its target, a drag or retreat spot), and whoever can't see the tanker walks to the
freshest one (`gatherInDungeon`), else roams on its own and publishes that. Shared by all four
dungeons in 57. Out of sight of the tanker, near a crypt boss (`walkCryptAlone`):
- on me: back off to a clear junction;
- on an ally close by: stand behind it (`holdBehindCryptBoss`), `CRYPT.behindGap` off;
- free and in the tanker's published `wanted`: stand at its back (`standBehindCryptBoss`) and make
  it the gather point, so the party gathers on the find instead of lapping past it.

**Aggro, from `node/server.js` (checked 2026-11-18).** Natural aggro (around line 15288) only
registers an untargeted boss, in a 32px grid hash; each player checks the 3x3 cells around it, so
roughly 32-64px. It also needs us within the boss's range and `is_in_front` (within ±45° of
`monster.angle`, its movement heading, which the client receives too). `rage` is just the chance
to lock on. So a boss's back is safe at any gap, and 300 was never the number. Anger (line 14288)
retargets to a random live, visible player in its radius each cooldown; `cryptBossDps` prices it
as one hit on the worst-off member per cooldown, since the holder takes it straight back. A boss
left unhit for 20s drops its target with chance `1 - rage * 0.99`, so crypt bosses (rage 1) don't.

**Doors (`transport`, strategic_smart_move.21.js).** The server's `is_door_close` takes 40px from
the door's own-side spawn (`door[6]`) or from its box, not its centre. The crypt's exit centre is
106px from its spawn and outside the walkable area, so the old 100px centre check walked there,
failed, and threw before ever emitting `transport`: everyone stood at the crypt entrance retrying
every ~13s. The walk now goes to the door's spawn, and a failed walk still tries the door.

**Patrol shuffle.** Everyone walks `getCryptPatrolStop`'s lap in order first. Only after a full lap
with nothing does each character take its `partyMems` share of the junctions, every other one
walking it backwards; a second empty lap ends the search. The lap gained `2168,136`, inside
Spike's room ~200px off his box (past his 147 range; natural aggro also needs ~64px in front):
coverage 72% to 100% of the walkable crypt at ±700x500 vision, 91% at ±500x300. Re-run the grid
coverage check if the crypt's geometry changes.

**One boss map, in the run record (2026-11-18).** Every boss in sight (no distance check; whatever
the server sends) is written into our own `cryptRun:<name>` record (`sightings`, once a second via
`publishCryptKit`), and `readDungeonRun` merges the party's records newest-first. The tanker also
writes its `wanted` there. The per-character `cryptSightings` info is gone.

**Hunt order.** Among bosses in sight (`byCryptFightOrder`): a supporter first, then the lowest hp%,
then `CRYPT.bossOrder` (Lestat, Lucinda, Bill, Angel, Orlok, Marceline, the old script's order).
The hp% step keeps a hurt boss ahead of a fresh higher-ranked one that walks into view, so the
party doesn't switch mid-kill. Out of sight, the walk goes to the first known sighting in
`bossOrder`. Only bosses the party can hold and kill are hunted. Elena is left out of the list, since she goes first anyway; Spike is last.

**Elena, from `node/server.js`.** With no focus she takes the first humanoid boss within 300 that
has none (line 14375); she walks to it when >40 away at no more than its speed +4, and drops it past
380 (lines 1843, 14104). Every 0.8s she heals 66k to her focus if within 120 of her, else herself
(line 14195; poison cuts it). Kiting her partner on an orbit around her kept it outside 120, so she
always healed herself and never became killable. The tanker now parks on her (`withParkSpot`)
holding the partner still, and the party hits her once her heal is on it.

**Only the whole party calls a run done (`isWholeDungeonPartyHere`, 2026-11-18).** `wanted` and the
dungeon judgements use the party in view. After the three reconnected, the priest (tanker and
healer, so `isReady` alone) was back in the crypt first; alone nothing was killable in time, so
`wanted` came out empty, the run closed as "cleared" with `leftAt`, and `startNextDungeonRun` never
resumes a `leftAt` visit: they moved on to the next pre-opened instance. The server keeps the old
one (an empty instance is only paused; only solo ones are destroyed). The crypt's "cleared" and
"nothing left to fight", and `giveUpDungeonFight`, now wait for every member in view.

**Stranded in a closed run's instance (2026-11-18).** A run closed with Marceline at level 5 left
alive (kept, `leftAt`), and `startNextDungeonRun` started the next pre-opened crypt 1ms later. The
strategy only checked `character.map`, so the priest and warrior stayed in the old instance,
reset their memory to the new id and wrote the old instance's facts into the new run's records
(`isMinionsSwept`, Marceline's sighting, a7/a1 gone); the mage died, respawned and entered the new
one alone, and with the party never in view together neither run could close. Every dungeon
strategy (crypt, spider, tomb, dark mage) now calls `leaveStaleDungeonInstance` right after its
map check: off the run's instance it walks out by the door, before anything is noted or
written, and the next tick enters the run by name. The server's `leave` only works from jail,
cyberland or solo instances (`cant_escape` otherwise), so it is the door, not `leave()`; each
dungeon map's only door leads back to `dungeon.door`.

**Ripening chosen bosses instead of aging the whole crypt (2026-11-18).** A boss's level
multiplies every item's drop chance (`share × luckm × level`) and its gold, while its hp grows by
half its base per level and its attack by 12.5% (capped at level 12), so drops per fight-second
only reach ~2L/(L+1): waiting pays per key, not per hour. The old `ageMs` (8.2h, for Lestat L3)
aged every boss, and Marceline (unholdable even at L1 on our kit) and Angel (L1 only) came out of
reach, which kept every run open with her alive. Now `DUNGEON_OPENING.crypt` has no `ageMs` and
`autoOpen: 2` (one running, one ready, so a waiting instance can't age), and
`ripenLevels` (Lestat 6, ~50h; Bill 4, ~21h, the hold model allowing him up to 5 with his
poison) names the bosses left alive. A growing boss is out of `wanted` (see the growing angerers below), so the first visit kills the rest and closes kept with
`bossAges`. `startNextDungeonRun` resumes a kept visit once a boss it left below its ripen level
has reached it (`isDungeonVisitRipe`); the resumed run stores an age at or past the target, so a
ripe boss we still can't take is not resumed again.

What is kept is each boss's idle age on the server's timer (`getCryptBossAge`; `bossAgeAt` and
`bossLevelAt` convert between age and level), not
its level: storing a whole level and timing the next one from the close threw away its progress
into the level, and the sim (scratchpad `cryptsim/sim.js`, the real 57 + 16 in a vm) had Lestat
killed up to a day after he ripened. The age is the instance's age (or the kept one, grown since),
pinned by a sighting into its level's span; a boss seen behind the timer (it only runs while the
boss has no target, plus ±50s jitter per level) is put `CRYPT.ripenRetryMs` short of its next
level, so it is tried again 30 min on rather than a whole level later. In the sim: on time, held
bosses die 0.2-0.3h after ripening with no wasted return; 1% behind, ~30% of returns are 30-min
retries. Ten percent behind (not a server rate: targeted time is minutes) degrades into a retry
every 30 min. A kill of one of ours levels a boss ahead, which a sighting lifts the age to.
Returns go oldest-first, so a fresh instance can wait while ripe returns stack (sim: ~2h max).

**Ripen slack (2026-11-24, the user's call).** Returns for Lestat at 7 found him at 6: the model
runs ahead whenever an unseen aggro restarted his climb. So a kept visit is resumed only
`DUNGEON.ripenWaitMs` (2h) past the modelled ripen age, and in the run a ripening boss is
already killed `DUNGEON.ripenKillSlack` (1) level under its target, never under
`DUNGEON.ripenKillMinLevel` (2). Both apply to every
`ripenLevels` boss.

**Growing angerers (2026-11-19; the lure and dodge were dropped 2026-11-21 for "don't care, scare").** Lestat and Bill both
have `anger` (radius 300, cooldown 8s) and roam. Server facts (node/server.js): anger picks a
random player inside its radius when its timer runs out, skipped while the boss is `is_disabled`
(stunned, fingered, stoned, deepfreezed, sleeping; crypt bosses have no `sleeping` ability, so
that never happens). The timer lives in `monster.s.anger` (`ability: true`) and is sent with the
boss; the client counts it down and drops it at 0 until the refresh, so a missing timer reads as
due. `roam` is a random walk over the whole map, so a boss parked anywhere drifts back.
Levelling only runs with no target, and `target_player` and `stop_pursuit` both set
`last_level` to now ±50s, so any aggro (anger, hit, lure, scare) restarts the climb to the next
level; levels already gained stay. The user accepted that cost: on a first run the climb is
cheap next to the whole ripen.
- No party retreat: growing bosses are left out of `planCryptFight`, trip stops and the
  busy-boss wait. Whoever one lands on scares it off (the tanker too).
- Nobody aims at a growing boss: `isCryptBossLeftToGrow` feeds `isHandsOffMob` (was `isCaveFriendly`,
  the hands-off check every target, taunt, shot and en-route picker already filters on), plus
  `shouldAttack`, so nothing chases or taunts it; AoE (cleave, cburst) may still graze it, being
  far from lethal (the user's call).
- A boss done growing is a threat once it is on us, or one of us is inside its anger radius or
  its natural aggro reach (`CRYPT.aggroReach`, 64), in either phase.
- A sighting of one targeted stores `aggroAt`, so `getCryptBossAge` restarts its age at its
  level's floor from then (still capped `ripenRetryMs` short of the next level), and the kept
  `bossAges` time the return from the reset rather than ahead of it.
Empty instances keep levelling (`pause_instance` only sets a flag the level timer never reads);
a server restart loses the instance, and entering it then fails `invalid`, which drops the
visit. Visits kept before 2026-11-18 carry no `bossAges` and are never resumed.

**The rogue for Spike (2026-11-18, the user's call; reworked 2026-11-21).** Spike's 18.7M hp is a
rogue job. Once the minions are done and the tanker targets one of `CRYPT.rogueBosses` (`a1`),
it latches `isRogueTurn` in its run record, and `pickPartyMembers` picks the `cryptRogue` preset
(warrior, priest, rogue) while that run is under way on our realm and a rogue boss is still
alive; the merchant's `deployCharacters` then shuts the mage down and deploys the rogue. The
latch is needed because `wanted` is judged on the party in view: mid-swap the mage's freeze is
gone and Spike could drop out of `wanted`, flipping the roster back. Not latched during the vbat
phase, so a Spike wandering onto the sweep doesn't swap the mage out early. The priest still
tanks: `assignRoles` makes them tanker in the crypt. Spike is last in `CRYPT.bossOrder` and is
never walked to Elena: a boss with spawns skips the supporter bait, and so does any boss while
Elena has no live sighting.

**The rogue no longer walks the crypt smoked (2026-11-24, the user's call).** Invis slowed it to
max(speed×0.6, speed−25) (server `is_invis`) and hid it from the party, so `fight.party` and
`isWholeDungeonPartyHere` lost it mid-trip. It now walks in plain; invis stays only on the attack.

**The hold model judges the gear the tank would wear (2026-11-18).** `wanted` and the hold checks
read the holder's live armor and resistance, so a boss out of view was judged against whatever
the priest wore for the last fight: Marceline (physical) came out unholdable at level 1 while the
priest was in Spike's (magical) gear, though they would meet her in ~700 armor. Once per
instance the tanker runs `pickTankGear`'s own score (damage taken per heal) against a
level 1 boss of each damage type through `pickGearByScore`, and publishes the projected armor and
resistance as `cryptGuard`; `cryptBossDps` judges the holder at the better of that and what it
wears (`guardedCryptHolder`). Heal output still comes from `healerHps`' peak, not the projected
set.

**`wanted` judges a sighted boss at its sighted level (2026-11-18).** `getWantedCryptBosses` used
`agedBoss` only, while `planCryptFight` judges the live entity. Instances wait hours in the
merchant's backlog and the server's levelling has a ±50s jitter and an `accel` factor the age
model lacks, so the model said level ~3 while she was 5: wanted, never holdable, a retreat and
re-hunt loop until two empty laps closed the run. The age model is now only the fallback for a
boss nobody has seen (`leveledBoss` builds the stats for a known level).

**Spike's bats.** His `nerfedbat` spawns land beside whoever damaged him and go for that player,
so they crowd his hitters. Everyone engages him pinned (`isSpawnPinned`), so the class target
pick never swaps to a bat; the bats die to the splash. The tanker orbits him at
`CRYPT.batOrbitRate` (0.4 of its range) instead of its usual kite, keeping him in the middle of
the party and its splash. Bats still on the tanker once no boss is on it (Spike dead or off it)
are scared off (2026-11-18); with Spike on it they are left to the splash, since the server's
scare drops every monster targeting the caster, Spike included, and he would go to whoever hits
him next.

**Goal kinds (`setDungeonGoal`).** `fight` (a boss being hit, or one on an ally) outranks `found`
(a boss waited at) outranks `walk`. A follower out of the tanker's view joins a `fight` before
holding at a free boss it sees itself, walking past it, so a warrior no longer parks behind an idle
Spike or Orlok while the priest fights Bill elsewhere.

**Who is in a fight (`planCryptFight`).** Abilities are armed at spawn (line 13610) and tick with or
without a target, so an idle boss still angers (random player in its radius, Lestat and Bill) and
keeps its auras up. Natural aggro needs ~64px in front. So a boss joins the hold check only when it
is on us, or has anger with one of us in its radius; one merely within 300 does not. That is what
makes Elena a free hit beside an idle partner without anger.

**Scares split by role.** Damage dealers scare whatever is on them. The tanker scares zappers, and
bosses only when `canHoldCryptBosses` says it can't hold them, so it no longer scares off a boss
the plan just chose because raw dps ignored the freeze and kite credit.

**Stop checks on every crypt walk.** A boss on one of us ends a follow, nest, patrol or entrance
walk. The retreat walk ignores the bosses it is backing off from (`isCryptBlocked`), or it stops
on its first step and never leaves.

## The kite steps around idle monsters' aggro (`isAggroSpot`, basic_function_kiting.47.js, 2026-11-15)

The server aggros an idle monster onto a player through a 32px grid: the monster sits in one cell,
and only players in that cell or the 8 around it are checked (32–64px per axis, depending on where
the cell edges fall). Of those, only a player within 45° of the monster's `angle` gets it
(`is_in_front`), and only within its attack range, which for bosses like Franky (948) or
Mr. Green (620) never limits anything. `angle` is the direction it last walked
(`calculate_vxy`) or attacked (`direction_logic`), and the client keeps the same field on
`parent.entities`. The server compares the raw difference, without wrapping around ±180°, and so does
`isAggroSpot`. A monster with no `angle` yet counts as facing us.

`resolveDestination` now takes an orbit spot only when it is both reachable and clear of that rule
for every idle aggressive monster other than the kite target, sweeping around the orbit as it
already did for walls. If no clear spot is reachable it falls back to the plain orbit spot. This
was a rogue circling Franky or Mr. Green and walking through the front of another boss.

**No partners in a cave or crypt party (2026-11-15).** The 10s party loop (basic_function.7.js) already
left an `earth*` party and stopped asking to join one while `isPreparingCave`. It now does the same
for the whole cave run (`isCaveUnderway()`, so a member respawning mid-run doesn't rejoin
the partners) and while a crypt run is open on this realm (`isCryptRunHere`). The partners are
welcome again once we are off on a hop or event, since `isCryptRunHere` reads the crypt's realm.

**The caracAL mover enters our crypt by name (strategic_smart_move.21.js, 2026-11-15).** In G the
crypt door is keyed (`["crypt", 0, 2, "key", "cryptkey"]` on the cave map), so ALPathfinder plans an
`enter` segment carrying `key: "cryptkey"`, and the mover ran it as `enter("crypt")`. That
either threw "needs a cryptkey" for a fighter without one, or spent its key on a brand new
instance. Only the native mover (advance_smart_move.20.js) passed the name. The `enter` step now
enters `cryptInstance` when `isCryptRunHere()`, which needs no key. If the server answers
`transport_cant_invalid`, the instance is gone and the run is closed (`isCryptGone`).
The merchant opens crypts with his own `smart_move` + `enter("crypt")` and is unaffected.

## The merchant banks on bank_u, entering each floor at its door (`getBankFloorEntry`, 2026-11-15)

The server checks only that a pack's floor (`bank_packs[pack][0]`) is the map we stand on, never
the distance, so any spot on a floor reaches all its packs. `goToBankFloor` therefore aims for the
spawn the door it walks through opens onto, rather than the middle of the floor: a hop between
floors ends the moment the door transports us. The floors run `bank` → `bank_b` → `bank_u`
(`BANK_FLOORS` maps each to the map whose door leads down into it). Walking down, or in from town,
we land at the door from the floor above (main's door → `bank` (0, -37), `bank_b` (-264, -412),
`bank_u` (0, -41)); walking up, at the door from the floor below (`bank` (1, -436), `bank_b`
(-104, -171)). Spawn indices come from the doors in `G.maps`, so a moved door follows by itself.

`bank_u` holds `items24`–`items47`. `DEFAULT_AVOID_MAPS` keeps it out of fighters' paths only, so
the merchant may also route through it, including its `level2` door. Every store pass now visits
all three floors, adding a `bank_b` ↔ `bank_u` round trip per bank loop. There is no personal pack any more:
`IGNORE_BANK_SLOTS` is only `gold` (2026-11-30, `items24` was the only free space left).

## Failstack fodder from the bank (`FAILSTACK_POOL`, merchant_grace.56.js, 2026-11-15)

Checked against the server's `socket.on("upgrade")` in `node/server.js`. The pity counters
`p.ugrace[n]` / `S.ugrace[n]` are keyed by the target level alone. Any upgradeable item that
fails at N adds +1 at N and N-1, and when 8 ≤ N ≤ 15 another +1 at N-1, +2 at N-2 and +2 at N-3
(realm +3). The item's name, grade and value never enter it. Any success at N zeroes N. A
fodder's own chance comes from its base grade (`D.upgrades[igrade][N]`). So for a stack at N,
any spare copy sitting at exactly N-1 is as good as a helmet climbed there.

`listPoolFodder` takes copies at N-1, grade ≤ 1 at that level, that are vendor gear or in the
`bunny` / `holidays` / `wanderers` sets. It skips locked, titled, craft-ingredient,
merchant-gear and `UPGRADE_CONFIG` items, and the slot being upgraded. Each line gives only what
it holds above `getKeepThreshold`. A pool copy is priced at `item_value` (its sale price, the
only other thing it would ever earn) plus its scroll. A helmet is priced at the full climb.
`pickFailstackFodder` takes the lower gold per fail. Against live `G` 18285, gloves/shoes/wshoes
already beat a fresh helmet from a +6 stack. The gap grows fast: a helmet climbed for a +9 stack
costs ~1.7m, while a spare gloves +8 costs ~250k. Grade ≤ 1 runs out by +9 for these sets, so
+10 stacks still buy helmets.

A pool copy in the bank is not reachable from the tick (the bank refuses upgrades), so
`runFailstackStep` waits, and `retrievedBankItemToUpgrade` pulls up to `FAILSTACK_POOL.pull`
copies right after craft ingredients while `isFailstacking()`. While the stack runs,
`isHeldFailstackFodder` keeps every eligible N-1 copy in the bag (store routine, purge, and
`findAndUpgrade` all skip it), except `failstackSlot`, the item the stack is for. A wanderers +6
can be both. After `FAILSTACK_HOLD_MS` without a step, leftovers go back through the normal
store pass.

Leveling vendor items ahead of time to stock the bank saves no gold: that is the same climb a
helmet pays on demand. Only copies that come in from loot are cheap, and the purge already sells
vendor gear below `PURGE_GEAR_LEVEL` (8) once the bank is full, keeping the +8s, which are the
valuable ones (+9 stacks).

**Requests to the bank loop outlive the hold (`bankRequests`, same day).** The first version pulled
fodder only while `isFailstacking()`, a 60s hold the upgrade tick refreshes. Inside the bank the
tick cannot refresh it (`planGraceStep` returns at `isInBank()` first), and the pull is the bank
loop's last step, so a visit over 60s pulled nothing and the stack waited on a bank copy for good,
with every other upgrade queued behind it. A stack whose fodder is banked now leaves
`bankRequests.fodderLevel` standing for `BANK_REQUEST_MS` (10 min); the pull and the bag hold both
read it. Primlings work the same way: `planGraceStep` no longer stops whenever one is banked (with
`items24` visible that was always), it plans first and waits only when the chosen send uses one,
leaving `requestPrimling()` for the bank loop to bring out with the scrolls. A rare compound set
waiting on its primling asks the same way. `isPoolFodder` also skips `IGNORE` names, which the
sets and vendor test would otherwise take (`supermittens`, `carrotsword`, `staff`, `blade`).

**Helmets only (2026-12-08).** In play the pool lost gold: `item_value` is the NPC sale price,
far under what bunny/wanderers/xmas copies and leveled vendor gear fetch from players, so the
pick burned them as "cheap" fails. The pool is now leveled helmets alone (bag or bank), still
priced at `item_value` + scroll against a bought climb. Helmet is the right vendor fodder: every
vendor upgradable shares grades 7/9/10/12, so equal fail chances, and helmet is the cheapest
(3.2k; gloves 3.4k, mace 3.7k). The keep-threshold filter went with the sets: `getKeepThreshold`
reads `KEEP_THRESHOLD.helmet` (3, the slot type) for the item named `helmet`, which would hold
back the first three. Helmets are in `IGNORE`, so `isPoolFodder` matches the name directly.

**The helmet's fail chance moves with the stack (`getFailstackCost`, 2026-12-08).** The helmet
upgrades at the same target level, so it reads the same `ugrace[N]` counters as the item, plus its
own igrace (+1 at grade 0). The old cost held its fail chance at `1 - base`; at +6 a 9-fail stack
then priced at ~246 helmet tries against ~382 real, at +7 ~91 vs ~117 (live `G` 18327). Now the
counter grace is `graceNum - floorGraceNum`, each depth's helmet chance comes from
`modelUpgradeChance`, and attempts build as `(attempts + 1) / fail(k)`, a success restarting the
run. The lookahead also clamps counter grace at 9 (`min(3, p/4.5) + min(6, S/3)`): `S.ugrace` is
shared with every player on the server, so fails past its cap add nothing.
`modelUpgradeChance` now also clamps at 1: the server's cap `min(base + 0.24, base * 2)` passes 1
for a 98% helmet, which made its fail chance negative and every +2..+4 stack look free.

**Stat feed (`getStatFeed`, 2026-12-08).** In the server's `pscroll` branch an offering adds
`item.grace += 1`, where the scroll-less offering branch adds 0.5. So on an item with `def.stat`
(vattire, supermittens, mshield, fury, starkillers) a feed sends the stat scroll too, at
`[1, 10, 100, 1000][grade]` scrolls (8k each; 100 = 800k at grade 2) on top of the primling.
The scroll sets `item.stat_type`, so only the scroll matching the item's current type is used,
and an item with no type yet keeps the plain feed. Only str/int/dex are sold; any other type
needs the stack in the bank.

## A computer in the bank waits, it does not walk (2026-11-15)

`canUseNpcsRemotely()` is false inside the bank even with a computer, since the bank refuses every
trade. `getExchangeNpc` and `craft()` read that as "no computer" and walked to the NPC: every
`fetchExchangeStock` for seashells or leather ended at the fisherman or the leather merchant, and
every craft that pulled an ingredient from the bank ended at the craft spot. Both now ask
`haveAComputer()`. In the bank with one they do nothing that tick: `exchangeSomething` already
skips there, `craft()` returns, and the tick's idle `moveHome` walks the merchant out, where the
computer reaches the NPC from wherever he stands.

## Keyed dungeons beyond the crypt (`dungeon_fighter_strat.57.js`, 2026-11-16)

**One bookkeeping for every keyed dungeon, the crypt included.** `DUNGEONS` is read from G: the
door is the spot the server measures `enter` from (`G.maps[from].spawns[door[6]]`, within 120),
bosses are the `respawn: -1` packs plus phase chains (`respawn_as`). Storage keys are
`${id}Visits`, `${id}Instance`, `${id}Run:<name>`; with id `crypt` they are the
crypt's old keys, so crypts already ageing carry over. One run at a time across all dungeons:
`startNextDungeonRun` starts the oldest ready visit of any dungeon (the user's call: "equal with
the crypt"). Kills are ledgered for every dungeon by the one `death` listener.

**Opening (`DUNGEON_OPENING`, the user's call 2026-11-16).** Spider Den and Tomb: autoOpen 2;
the Dark Mage's lair 0/0 (hardest). `autoOpen` caps instances open and not finished (waiting +
running) per dungeon, so with no age one waits while one runs. For the crypt this is a change: its
cap used to count only the ageing ones. Always the merchant opens; bosses don't attack until hit
(the user), so standing in the instance is safe.

**Server facts the model leans on** (GitHub server.js, which lags live):
- Untargeted, non-stationary monsters level in every instance (same formula as the crypt), so the
  Tomb and the lair are run at once. Spider queens are `stationary`: never level (`bossAgeAt`).
- `anger` / `deepfreeze` / `warpstomp` pick a random player within their radius (300/300/160 for
  xmagex, 100 for gpurplepro). Whoever can do their job from outside it (range x 0.95 past the
  radius + 40; the healer also needs the boss's range on top) is not a victim; everyone else is,
  and the boss is judged on the worst victim, as the crypt's anger is.
- `warpstomp` is skipped while a `fieldgen0` monster is within 300 of the boss. The item
  (`type: "spawner"`, 2M) is used through `equip(num)` and spawns at our feet; 6400 hp with degen
  60/200ms, so it lasts ~21s. The tanker deploys one when a warpstomper on it is within 200 and
  its last one has expired or is out of reach (tracked by our own record; the generator is `hide`
  and may not be in `parent.entities`). `canDampen` (holder publishes `hasFieldgen`) drops
  warpstomp from the retarget radius. The aura also dampens us: no blink/town within 300.
- `burn` (gredpro, attr0 100, unlimited): intensity becomes kept/1.5 + hit, settling at
  hit / (1 - scale/1.5) per second, ~3x the hit; `firesistance` both resists it (chance) and scales it.
- `multi_burn` (xmagefi) hits everyone in the instance within 480 for 4000; `multi_freeze`
  (gbluepro) everyone in its points within 480 for 800. Both charged on every party member.
- `poisonous` (xmagen) poisons on hit: heals on the victim land at 25% (`healm`), resisted by
  `pnresistance`. Every condition with a `defense` is resisted with chance stat/100.
- `deepfreezed`: 12s of nothing, every 6s on a random player within 300. A healer inside it loses
  its share of the freezes (`getHealShare`).
- `tangle` on ggreenpro has no handler on GitHub (only `mtangle`); either way it only slows its
  target, which is the tank.
- Queen spawns (spiders) land on damagers within 400, like the crypt's. All xmage phases are `immune`.

**Counters, as for the crypt.** Snowball freeze on any non-immune boss on us (`freezeDungeonBoss`,
frequency x0.3; credited via each character's published `freezeUptime`), field generator on
warpstompers, priest absorb only what it heals through (`canAbsorbInDungeon`, the crypt keeps
`canAbsorbInCrypt`), splash for fighting adds (pull strategies, as the crypt does), and attacks
only with the healer up (`shouldAttack`). Gear counters, not automated: firesistance vs gredpro and
multi_burn (elixirfires 30, orboffire 15, candleboots 15, groundingstrap 15), fzresistance vs
deepfreeze (elixirfzres 30, orboffrost 15), pnresistance vs xmagen (elixirpnres 30, orbofplague
15), phresistance vs warpstomp stun (orbofresolve 15). The Tomb drops all four orbs at 100%.

**Flow, common to the three fights.** Without tanker and healer in view nobody fights: scare what is on
us, wait at the entrance. The tanker leads to each fight and everyone hits on their own logic: the
priest's absorb or the warrior's taunt takes the boss back (the user, 2026-11-17). A follower only
waits for the tanker to open when one boss hit would take `burstShare` of its max hp, since it
takes that hit before the take-back lands (`engageDungeonBoss`; red queen, xmagex). Bosses on us we can't hold send
everyone back to the entrance; nothing left to hold closes the run, kept with its kills
(`giveUpDungeonFight`). A kept run is never started again and its key is spent, so the close is
slow on purpose: kill time is summed over the members in view and alive, and one damage dealer
dead or out of sight for a tick pushed `killS` past `maxKillS`. Only the tanker closes, and only
after the verdict has held for `giveUpAfterMs` of consecutive ticks; until then everyone waits at
the entrance.
`checkDungeon(id)` prints the odds per boss for the party in view, before opening keys.

### Warpstomp, field generators and the lair's stock (2026-11-16)

- **Warpstomp deals no damage.** It picks a random player within its `radius` (100 gpurplepro,
  160 xmagex), retargets onto them and magiports there; the landing stuns everyone within 160 for
  1500ms (hard-coded, the G `stun` is unused), resisted by phresistance. So it costs heals, not hp:
  a healer within radius + 160 of the boss loses 1.5s per cooldown (18.75% vs gpurplepro, 37.5% vs
  xmagex) unless a field generator holds the stomp (`getHealShare`).
- `deepfreeze` also hits for 1200 pure (`G.skills.deepfreeze.damage`), now in `dungeonBossDps`.
- **The lair needs field generators in stock** (`DUNGEON_OPENING.darkMage.needs`, the user's call):
  the bank as last cached plus every online character's published `dungeonStock`. Neither the
  merchant opens nor a fighter starts the run below it. `fieldgen0` does not stack, one per slot,
  so the tanker takes what fits (`DUNGEON.freeSlots` kept free): it waits at the door up to
  `supplyPatienceMs` and asks the merchant (`dungeon_item`, delivered from the bank a slot at a
  time); anyone else in the party carrying some hands it over. Both inventory dumps keep it.
  Past the patience the tanker shelves the run (`shelveDungeonRun`: back among the waiting
  visits, retried after `supplyRetryMs`) rather than going in short, which judged the mage
  unholdable and closed the run for good. With nothing left in the bank or on our other
  characters it shelves after `supplyGraceMs` instead (the user, 2026-11-17): the instance stays
  in `${id}Visits` for later and the party moves on to another dungeon or the farm. The grace
  covers an item in flight, out of the bank cache but not yet in the merchant's published stock.
- **A heal keeps a generator up** (the user). Heals land on monsters through the same path as
  ghost heals, mitigated by its 1600 resistance at half (~35% lands): a 1900 heal outpaces the 300/s
  degen. The priest heals one under `fieldHealAt` once none of us needs a heal (`getFieldToHeal`).
  The tanker counts a generator in view as cover, and only falls back to its ~21s estimate when it
  sees none.
- **Sales keep what a dungeon needs** (`getDungeonKeeps`, merchant_bank.17.js, the user's call).
  `fieldgen0` stays in `SALE_ABLE`, but the bag sweep and `purgeBank` (which pulls bank saleables
  out to sell) both spend one budget per item: the dungeon need less what our other online
  characters carry, protected in the bank first, then in the bag. Only the surplus sells. Without
  it the purge sold the bank's generators and the sweep sold the ones pulled for the tanker.
  `runBankStoreRoutine` spends the bag budget the same way (2026-11-18): it used to skip every
  `shouldSellItem` outright, so the kept generators were neither sold nor banked and sat in the bag.

### One strategy file per dungeon (2026-11-17, the user's calls)

Like the crypt (16), each dungeon file owns its whole fight tick in its chain step; 57 holds only
what they share. A fight holding several bosses at once is judged together (`canFightDungeonGroup`
sums their dps against the heal).
- **Spider Den (58):** queens all join once one is hit (the user), so one fight that is never
  split (`planSpiderDenFight`), highest `attack` first (spiderr > spiderbl > spiderbr), always under the pull strategies; whoever
  but the tanker gathers `scareAddsAt` spawned spiders scares.
- **Tomb (59):** frost alone, then fire + nature together, then darkness last (`TOMB.order`); a pair
  we can't hold together is fought one at a time. Within a fight the tanker opens on the first
  boss, drags it to an idle one out of `TOMB.tagReach` with the franky drag
  (`getDungeonKiteAnchor` in `resolveKiteTarget`), tags it on arrival, then hits in group order.
  Fire is the one dragged: a tangle on the tanker would slow a drag the other way.
- **Dark Mage (61):** each phase alone. The field generator only goes down in a warpstomp phase
  (xmagex). While the lair runs, `pickPartyMembers` takes the `darkMage` preset (warrior, priest,
  rogue; live events still win), and the party waits at the door until all of it is on the realm.
- The field generator is in `parent.entities` (the user confirmed), so the tanker's cover check
  reads it there; the lifetime estimate is gone.

## Dungeon kills, debug logs and ripen targets (2026-11-20)

- **Kills come from the party kill log, written by the priest alone.** The server sends every kill
  to the killer's party as a `game_log` with phrase `server.kill.*` and `phrase_args.{player,monster}`
  (`kill_monster` -> `party_emit`, node/server.js), wherever each member stands. Only `PRIEST`
  records: it maps the monster's display name back to an mtype (`MTYPE_BY_NAME`, dungeon types
  only) and credits the run only when the killer's `in` (from `getCharacterInfo`, else
  `parent.party`) is the current instance. Keys are `<killer>:<time>`; readers only count values.
  The old `game.on("death")` needed the mob in view and dropped kills by anyone outside the current
  run. Merchants are left out of `party_to_client`, so a merchant kill may never be credited.
- **Debug output is `dungeonLog` only** (`console.warn`, gated by `DUNGEON.debug`). The game's
  `log()` writes to the in-game window and never reaches caracAL's logs. Lifecycle lines: `opened`
  (merchant), `starting`, `shelving`, `closing ... done|instance gone|kept`; crypt adds `nest swept`
  with the recorded vbat count, the tanker's `wanted` list, and `close` with every living boss's
  modelled level, growing flag and last sighting (`describeCryptLeft`).
- **Ripen targets are Lestat 7, Bill 5** (the user's call). Bill is `poisonous`: heals on a poisoned
  target land at 25%, potions at 50%, and `pnresistance` is rolled per hit (server_functions.js
  `add_condition`), so a 5s poison under ~7 Bill hits is avoided only at about `r^7`, not `r` as
  `poisonHealShare` models. Measured hold margin at Bill L4 was ~1.2-1.4x.
- **A kept visit is ripe only for a boss that was below target when left and has reached it since**
  (`isDungeonVisitRipe`). A run that re-enters and closes with that boss alive at or above target
  takes the visit out of rotation for that boss; it waits on the others.
- **caracAL storage is per-process with async IPC sync** (`ipcStorage.js`). Every character
  rewrites the whole `cryptVisits` array from its own copy, so concurrent closes can lose updates.

## Full bag, full bank (2026-11-30)

- **The server crafts into a full bag** when one ingredient stack is used up exactly
  (`socket.on("craft")`: `quantity == i[0]` sets `space`, skipping `can_add_item`). `craft()` skips
  its 4-free-slot guard in that case, so the x0–x8 letters turn into an xbox instead of jamming 9 slots.
- **`purgeBank` sells the bag's own purgeables first.** Its retrieve batch is `esize - 1`, empty
  with a full bag, so the loop used to break before any sale.
- **`PURGE_SETS` maps set → level sold below.** `holidays` keeps +9 and up (worth trading); it left
  `FAILSTACK_POOL`. Merchant gear (mshield, warmscarf) is never purged. `PURGE_SET_KEEP` spares
  set items with G value ≥ 150k (orboftemporal, jinglebell, ringhs, mearring, sweaterhs → wintercoat)
  and fighter or farm picks named outright (candycanesword impact swap, pinkie, ecape).

## Reindeer rescue and warrior gear by fight model (2026-11-30)

Server facts (`node/logic/reindeer_rescue.js`, `commence_attack` / `complete_attack` in `server.js`):

- **Every player hit on the Reindeer (`rudolph`, any `rescue` mob) is a heal**, from any class and
  skill: `info.heal = true`, `info.procs = false`. So no crit, critdamage, explosion/blast splash,
  lifesteal, manasteal, burn/poison/freeze/stun/weave, rogue stack, curse/hex/mark amp or combo.
  Heal = attack × skill multiplier × 0.9–1.1 × `damage_multiplier((defense − pierce) / 2)`; its armor
  and resistance are 0, so piercing gives a small bonus (+5% at 100, capped at +32%). That is
  `healMitigation`. Our `miss` still applies. Any non-heal hit on it is `shielded` (nearby splash
  does nothing).
- **Contribution is the hp actually restored** (`points`: `-net`, overheal not counted). The bar is
  4M, spawns at 8%, drains 0.025%/s, floors at 3%. Full hp issues the cooperative award: drops roll
  with each player's own `luckm` at that moment, by `points^0.65` share.
- `isRescueMob` gates this in every class model (mage, rogue, ranger, warrior). `isNearPayout`
  flips the luck window for a rescue mob to "missing hp ≤ min(15%, 300k)"; the old "hp ≤ 300k" put
  luck on while it sat frozen, the opposite end of the bar.

**Warrior gear (`warriorFightModel`, `pickWarriorGear`).** Replaces the hand-written picks. Weapons as
pairs (one-handers with an offhand weapon or empty; two-handers alone), with the class mainhand,
doublehand and offhand frequency modifiers; then the other slots greedily around the pair. Damage =
landed hits with crits capped at the target's hp, explosion splash over the cluster, burn procs
(`burnProcDps`, now in the core). Semi-tank: while mobs hit him, the score adds the hp saved per
second — the drop in `avgDmgTaken` over the worn gear, plus lifesteal (hit damage × lifesteal%, which
the server also draws from splash hits) capped at what he loses. Not on a `1hp` target (2026-12-01):
its dps is hits per second (~2–3), so a few hp/s of armor beat rapier's +60 frequency and he wore
the basher on snowman. Pins: luck/xp over everything but
the mainhand, `xmace` in whichever hand scores best on `STUN_FOCUS_LIST` (the server sums `stun`
over every slot), `paleclaw` while a cleave lands. The cleave swap is
unchanged. Dropped: the blaster set, the weak-mob luck set, the crypt-tank pieces, snring/vattire.
Not modelled: mp (attacks cost him little), cleave and stomp in the dps.

**A `1hp` target takes `frequency` dps in `calculateDamage` (2026-12-17).** It used to return the
plain dps, so `shouldWearLuckGear` read a full-hp snowman (1200 hp) as dying within 2 seconds and
kept luck gear on all fight. For the warrior that pinned `mshield` in the offhand, which rules out
every two-hander, so he swung fireblade + mshield instead of rapier. Luck gear now waits for
`isNearPayout` (15% hp).

**Adds don't turn luck gear on beside a co-op boss (2026-12-17).** A crabx (4200 hp) targeting us
always read as about to die, and crabxx spawns one a second, so luck gear and `mshield` stayed on
all fight. `shouldWearLuckGear` skips the types in a visible `cooperative` mob's `G` `spawns`; other
mobs still count, so a grinch walking by doesn't cost the farm its luck. `crabx` is not in
`EQUIP_IGNORE_MOBS` because it is also farmed.

**On a co-op boss the warrior's luck comes from the boss's payout zone only (2026-12-17).**
Snowman's arctic bees (1600 hp, aggro) are map mobs, not `G` `spawns`, so the add filter missed
them and any bee on the warrior pinned luck + `mshield` at full snowman hp, ruling out rapier.
`calculateWarriorItems` reads `isNearPayout(target)` instead of `shouldWearLuckGear` while
`target.cooperative`: dps gear until 15%, the full luck set after. Other classes keep the shared
rule; their luck gear costs nothing on a boss.

## A bank pack's array ends at its last item; banking strips `v` and `m` (2026-12-01)

A newly opened pack is created as `[]` and grows only as far as its last item, so `items24` came
back with 4 entries and its 38 free slots counted as none: `bank_u` looked full and a marked
`gem1` stayed in the bag. `forEachBankSlot` walks `BANK_PACK_SIZE` (42, the server's `str` bound)
and treats the missing tail as empty. The server's bank `swap` also deletes `v` (pvp mark) and `m`
from the copy it stores, so a marked bag stack merges into an existing bank stack
(`isStackMergeable` no longer checks them).

## A launch that throws after early login reloads the character (caracAL, 2026-12-09)

After a hop, the game's `welcome` handler ran `launch_game()` → `create_map()` → `draw()` →
`position_map()` with `map` still `null` and threw (`game "welcome" handler threw TypeError ...
reading 'real_x'`). caracAL's `run_game_code` only logs it. Seen once (14:29, warrior + priest):
afterwards the warrior swung ~1/5 of its attack speed, the server rejected swings at up to 275 px,
the priest healed from 244 px, while every gate in our scripts read healthy. A restart cleared it.

- caracAL's early login (`early_login: true`, CharacterThread.js) sets `game_loaded`, sends
  `"loaded"` and `log_in` *before* the original `launch_game()`. A throw there still logs the
  character in, and `new_game_logic` on `"start"` clears the 30 s `reload_task`, so a half-built
  client plays on. Without early login the client's own login waits on `game_loaded` and the
  reload heals it.
- Fix (caracAL): the wrapper catches a throw from the original `launch_game()` after an early
  login and calls `extensions.deploy()`, the same reload the 30 s timer uses.
- Not a script-side check: early login forces `game_loaded = true` before the crash, `map` exists
  again by `"start"`, and `draws` never moves under caracAL (`pause()` after start).
- Why `map` was `null` there is unexplained: `create_map()` only skips building it when `paused`
  (set only after `"start"`) or on a no_graphics generated map.
