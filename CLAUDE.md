# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Automation ("bot") scripts for [Adventure Land — The Code MMORPG](https://adventure.land/), a game whose
official "CODE" editor lets players control a character with JavaScript running in-browser. The server-side
game logic these scripts play against lives at https://github.com/kaansoral/adventureland_mongodb (useful
for checking exact game mechanics/constants, e.g. `G` data or skill formulas, but is not part of this repo).

This repo is one git submodule inside a larger local project, `caracAL`, which is a Node/Electron-based
runner that can load and execute these same scripts headlessly (outside the real browser CODE editor) against
multiple accounts/characters at once. Do not assume access to or edit anything outside this folder — this
CLAUDE.md only covers the script sources here.

There is no build, lint, or test tooling in this folder — no `package.json`, bundler, or test runner. Files
are plain scripts written directly against the Adventure Land in-game API (`character`, `parent`, `G`,
`smart_move`, `use_skill`, `send_cm`, etc.) and, when run under `caracAL`, against that runner's shims.
Verifying a change means reading it carefully and/or running it against the game (via `caracAL` or by pasting
into a character's CODE slot) — there's nothing to `npm test`.

## Loading model — read this first

Every file's filename ends in `.<N>.js` where `N` is a **CODE slot number** (an Adventure Land CODE editor
slot). This is not decorative — `N` is how other scripts reference and load this file, both in-game and in
`caracAL`.

Scripts don't `require()`/`import` each other (`require("../config")` in `basic_function.7.js` is the one
exception, guarded in a `try/catch` since it only resolves under the `caracAL` runner, not in-browser).
Instead, every file that needs another file's functions/globals loads it dynamically at the top of the file,
in one of two equivalent forms depending on environment:

```js
if (parent.caracAL) {
  parent.caracAL.load_scripts([
    "adventure-land-scripts-backup/basic_function.7.js",
    "adventure-land-scripts-backup/other_class_msg_listener.8.js",
  ]);
} else {
  load_code(7); // native in-game CODE call, by slot number
  load_code(8);
}

// ...definitions...

mainLoop(); // started at the bottom of the file, in both environments
```

Both loaders are **synchronous**: everything pulled in, transitively, has finished evaluating by the
time the call returns, so no readiness handshake is needed. Entry scripts start their loops
unconditionally at the *bottom* of the file — at the top, module-scope `const`s declared further
down are still in the TDZ.

`load_code`/`load_scripts` execute the target file's top-level code into the *same* global scope — so
functions and `var`/`let` globals defined in a loaded file become directly available, unqualified, in the
loading file (e.g. `getTarget()`, `rangeRate`, `partyMems` are defined once in `basic_function.7.js` and used
everywhere else with no import). When editing a shared file, remember every loader transitively gets your
change; when adding a new shared helper, add it where the files that need it already load from, don't invent
a new load edge unless you also add the `load_scripts`/`load_code` call at every call site.

Because `caracAL` and the real in-game editor resolve slot numbers differently, **always keep both branches
of the `if (parent.caracAL) { load_scripts(...) } else { load_code(...) }` pattern in sync** — same set of
files/slots in both.

## File tree & dependency graph

Entry-point scripts are the ones actually pasted into a character's CODE slot in-game; everything else is a
shared library pulled in transitively.

```
basic_function.7.js          [SHARED — the core library]
  loaded by every fighter entry script AND merchant_upgrade.10.js;
  holds the hand-edited config, the party/server helpers, fight-target selection, and every
  piece of code that runs at load (slot loads, loop kick-offs, setIntervals), in order.
  Right after the config it loads its parts, definitions only, so everything below can use them:
    basic_function_loop.45.js    withTimeout/waitUntil/sleep, ms_to_next_skill, getLoopInterval,
                                 runLoop, the potion loop, cosmetic skills
    basic_function_trips.46.js   strategy-chain trips, advanceSmartMove, the inventory lock, sortInv
    basic_function_kiting.47.js  getTarget, boss drag routes, kite/orbit movement (hitAndRun)
    basic_function_loot.48.js    respawn and harakiri, potion stock, chests and midas looting
    basic_function_farms.54.js   the FARMS library, setCurrentFarm/getFarm (currentFarm falls back
                                 to defaultFarm), and getAnchorSpot — `at` / middle of `between`
                                 spawns / first `mtype` spawn, shared with the Witch gather spots
    basic_function_events.53.js  live events, rogue/ent-field deploys, boss HP ranking, crabxx,
                                 anniversary, Witch's Cipher, trick-or-treat (shared by fighters
                                 and the merchant, so not in daily_event_fighter_strat.26.js)
    character_info.55.js         live info shared between our characters (publishCharacterInfo,
                                 getCharacterInfo): sessionStorage under caracAL, the character's
                                 iframe in the browser, so readers don't branch
    debug_scripts.44.js          checks called by name from the Hub, results in console.warn
                                 (checkFrequency, checkAttacks, checkEnergize, checkPiercingSwap, checkBossDamage,
                                 checkShotGaps, checkRogueBurn, checkRogueWeapons, checkRealmMobs,
                                 checkDungeon)
  A part never runs code at load: a definition moved below a slot load would vanish for any
  file that slot pulls in. Merchant-only item lists live in their merchant modules
  (STORE_ABLE/SALE_ABLE/IGNORE in 17, BUYABLE in 18, DISMANTLE_LIST in 22).
  Then, based on class/config, it loads:
    strategic_fn.11.js           the shared core: damage/heal calc, mitigation, heal targeting,
                                 item_info and gear scoring (pickGearByScore, tank/heal/stat picks),
                                 equipBatch, the per-slot equip leases, and the impact swap
                                 (maybeImpactSwap: piercing, candy canes and paleclaw held until
                                 the hit lands, picked by value for every class),
                                 party roles, attack-loop helpers,
                                 temporal surge; calculateBestItems dispatches to the class files,
                                 which it loads, all six, at its bottom:
      mage_strat.38.js             weapon + gear scored together under the mp budget, cburst targeting
      warrior_strat.39.js          warrior gear, cleave planning, stomp
      ranger_strat.40.js           cupid, bow choice for splashing, splash safety, ranger gear
      priest_strat.41.js           priest gear rules over the heal and tank picks
      rogue_strat.42.js            the rogue fight model and its damage / boss-burn gear picks
      merchant_gear.43.js          dartgun reach, best quiver, merchant gear
                                 Cross-class references are only inside function bodies; helpers
                                 more than one class uses (burnIntensityCap, explosionScore,
                                 getMpIncome, useShelter, ...) stay in the core
    normal_strategy.12.js        \_ farming strategy variants, swapped via
    pull_strategy.13.js          /  changeToPullStrategies()/changeToNormalStrategies()
    growth_tracker.34.js         `grow` spawn groups: permanent vs temp spawns and group live counts;
                                 sortPullTargets ranks kills that waste a grow respawn last
                                 (fighters only, loaded with 12/13)
    party_plan.37.js             every character: the party presets (DYNAMIC_PARTY_PRESETS,
                                 dynamicParty), the hop owner's partyPlan (which realm the fighters
                                 belong on), realm heartbeats, deployCharacters, and each fighter
                                 following the plan and fitting its realm's roster; loaded before 25
    server_hop_utilities.25.js   the cross-realm ServerRealmData distributor, realm-fatigue hop
                                 policy, realm reach (isReachableRealm), the Witch's day
                                 (witchDay, isHomeWitchBrewDue) and the early hop's lineup checks
                                 (HOME_SERVER itself is config in 7); loaded just before 14, which
                                 consults it; its helpers read 14's config at call time
    server_hop.14.js             server-hopping automation (only if caracALconfig enables the character):
                                 the hop config (HOP_BOSSES, IGNORED_REALMS, ...), HOP_RULES — the
                                 priority list, each rule with its own config — and the hop itself
    cave_fighter_strat.15.js         \_ the fighter targeting chain, walked in this
    daily_event_fighter_strat.26.js   | order by selectFightTarget(); each one carries
    crypt_fighter_strat.16.js         | its own smart move and owns the tick or defers
    spider_den_fighter_strat.58.js    |
    tomb_fighter_strat.59.js          |
    dark_mage_fighter_strat.61.js     |
    special_mob_fighter_strat.28.js   |
    farming_fighter_strat.27.js      /
    dungeon_fighter_strat.57.js  what every keyed dungeon shares, the crypt included:
                                 DUNGEON_OPENING (autoOpen/ageMs/needs per dungeon), the DUNGEONS
                                 registry read from G, the visits / running instance / kill ledger
                                 under `${id}Visits`, `${id}Instance`, `${id}Run:<name>`, entering an
                                 open run by name, stock and supply, the boss hold/kill model, and
                                 the moves the dungeon fights share (isOurDungeonRun,
                                 approachDungeon, engageDungeonBoss, giveUpDungeonFight, ...).
                                 Each of 58/59/61 owns its whole fight tick, as 16 does; 16 keeps
                                 its own fight too. Loaded just before 58/59/61 and 16, for every
                                 character and the merchant
    taut_path.33.js              corner-to-corner same-map planner over G.geometry (both
                                 environments): the kite's wall detour, and smartMove's walking when
                                 passed useTautPath (kiting/engaging only)
    strategic_smart_move.21.js   \_ pathing layered on top of
    advance_smart_move.20.js     /  the native smart_move

other_class_msg_listener.8.js [SHARED] cross-class code-message (cm) listener, loaded alongside basic_function.7.js
                               by every fighter entry script

Fighter entry scripts (one pasted per character's CODE slot):
  basic_warrior.9.js    basic_priest.2.js    basic_mage.4.js
  basic_archer.3.js     basic_ranger.32.js   basic_rogue.31.js
  each: loads 7 + 8, then defines its own fight()/mainLoop() and class-specific skill rotation

Merchant entry script:
  basic_merchant.5.js    globals, moveHome, the per-concern loops (runErrand gates walks), duty watchdog, Ponty buying;
                          loads every module below, then
                          once home is settled, startMerchantLoops starts every loop on runLoop:
                          the chores (runChoreLoop) and syncBankData, bankLoop, lureMechaGnome,
                          dragEnt, cavalry, merchantAttackLoop, scouting (runSelfPacedLoop)
    merchant_upgrade.10.js   scrolls/offerings/massproduction, itemsHighestLevel,
                              compoundInv/upgradeInv (also loads basic_function.7.js — the ONLY
                              edge to slot 7 in the merchant graph, so it is listed first)
    merchant_bank.17.js      bankCache, floors, retrieve/store, bankStoreRoutine/bankLoop, syncBankData
    merchant_craft.18.js     craftLevelTargets registry, ingredient counting, craft()
    merchant_service.19.js   duty fulfillment for fighters' cm requests (potions, elixir, item pickup)
                              and dungeon opening (maybeOpenDungeon, per DUNGEON_OPENING)
    merchant_gathering.22.js equipBroom/shouldGoChilling, goFishing, goMining, dismantleSomething
    merchant_exchange.23.js  holidayExchange, exchangeSomething
    merchant_luring.24.js    lureMechaGnome, and the ent train (dragEnt and friends)
    merchant_frenzinesss.100.js  event/boss participation (merchantAttackLoop)
    merchant_lucky_slot_finder.30.js  hunts the hidden lucky upgrade slot from leaked rolls
                              (probeLuckySlot runs after an idle upgradeInv; exportLuckySlotTally)
    merchant_cavalry.35.js   tags level 3+ oneeyes from range and calls the cavalry on them
                              (cavalryOneeyeLoop; callCavalry keeps the account cooldown in set())
    merchant_grace.56.js     grace planning for listed upgrades: UPGRADE_CONFIG (item worth,
                              graceFromLevel), PRIMLING_VALUE, the server chance model, and the
                              feed / failstack / upgrade pick by gold per success (planGraceStep,
                              called from upgradeInv)
    merchant_witch.36.js     Witch's Cipher: publishes ingredient stock, stays with the gathering
                              party, brews (earlier rounds only strike a narrowing board; the
                              day's last round also spends what is left) (loaded before slot 100,
                              whose merchantStrategies names it)

  The merchant modules do not load each other: basic_merchant.5.js pulls them all in, and every
  cross-module reference is inside a function body, so it resolves at call time. Nothing in the repo
  loads the same file twice, so loader de-duplication is UNPROVEN — do not add a second edge to
  basic_function.7.js (its top-level consts would be redeclared).

Standalone / auxiliary (not wired into the load graph above, used directly or ad hoc):
  basic_with_regen.s.1.js   minimal regen-only script (note the "s.1" slot naming, distinct from "N")
  bank_sort.49.js           bank inventory sorting utility
  sort_inv.6.js             character inventory sorting utility
  crypt_strategy.16 - Copy.js  backup/scratch copy of crypt_fighter_strat.16.js — not loaded by anything
  archive.60.js             graveyard of commented-out/retired snippets, kept for reference only
```

## Conventions

- **Config lives at the top of `basic_function.7.js`.** Party roster (`partyMems`), per-character role
  constants (`MAGE`, `WARRIOR`, `PRIEST`, `RANGER`, `TANKER`, `HEALER`), the `CODE_SLOTS` map (character name
  → CODE slot), the farm (`defaultFarm`), and `desiredElixir` are all hand-edited here before
  (re)deploying scripts to a party. Farm spots and their mobs live in the `FARMS` library
  (`basic_function_farms.54.js`): add an entry there rather than commenting blocks in and out, and switch
  farms with `defaultFarm` (config) or `setCurrentFarm(name)` (runtime; no name falls back to the default).
  Everything reads the farm through `getFarm()` → `{ name, map, x, y, mobs, tanker, warriorHeld }`; a
  farm's pinned tanker and warrior-held mobs are entry fields, not globals.
- **Cross-character coordination happens over code-messages (`cm`)**, via `send_cm(targetName, { msg, ...})`
  / the `on_cm`-style listener in `other_class_msg_listener.8.js`. Message `msg` types already in use include
  `buff_mluck`, `inv_full`, `buy_potions`, `elixir`, `xptome`, `dc-harakiri` — reuse these rather than
  inventing near-duplicates when a fighter needs something from the merchant.
- **`parent.caracAL` is the environment switch.** Nearly every cross-file load, and some behavioral branches
  (e.g. server hopping only runs `if (!character.controller)` under native CODE), check
  `if (parent.caracAL) { ... } else { ... }` to pick between the `caracAL` runner's API and the native
  in-browser CODE API (`load_code`, ...). Preserve this branching in new code that needs to run in both
  environments — don't hard-code one path.
- **Filenames are `<descriptive_name>.<slot_number>.js`.** When adding a new shared/loadable script, pick an
  unused slot number consistent with `CODE_SLOTS`/existing `load_code` call sites, and update every loader
  that should pull it in (both the `load_scripts` array and the `load_code` fallback).
- **Comments are JSDoc blocks and short one-liners only.** Don't narrate an edit in a comment — no
  "unlike X", "we do this because the old version…", no multi-line prose explaining a change. If the
  *why* is non-obvious, it belongs in `REFERENCE.md`, not inline.
- Strategy swapping uses feature-flag-style globals rather than branching call sites: e.g.
  `currentStrategy` is reassigned by `changeToPullStrategies()` / `changeToNormalStrategies()`
  (`basic_function.7.js`), and callers check `currentStrategy === usePullStrategies`. Gear goes
  through `equipClassGear`, the pull-only skills through `usePullSkills`.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
