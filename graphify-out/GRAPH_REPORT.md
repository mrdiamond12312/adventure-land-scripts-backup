# Graph Report - adventure-land-scripts-backup  (2026-12-05)

## Corpus Check
- 67 files · ~197,141 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 2 file(s) not represented in the graph (top: (none) 2)

## Summary
- 1754 nodes · 3474 edges · 76 communities (56 shown, 20 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 152 edges (avg confidence: 0.84)
- Token cost: 392,176 input · 0 output

## Graph Freshness
- Built from commit: `c8315aa6`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Merchant Bank Storage
- dungeon_fighter_strat.57.js
- Combat Calc & Roles
- Cave Run Strategy
- merchant_frenzinesss.100.js
- basic_function_loop.45.js
- Crypt Fight
- Daily Event Bosses
- Realm Data & Home Window
- taut_path.33.js
- Mage Gear & Skills
- Upgrade Grace Planning
- Kiting & Targeting
- merchant_luring.24.js
- Core Config Helpers
- Merchant Home & Stand
- Upgrade & Compound
- merchant_service.19.js
- Live Events & Witch Gather
- merchant_gear.43.js
- StrategicSmartMove Class
- Impact Swap & Leases
- Cavalry Oneeye Tagging
- Priest Skills
- Party Plan & Deploy
- Rogue Fight Model
- Ranger Skills
- Fighter targeting chain (selectFightTarget order)
- server_hop.14.js
- basic_function_loop.45.js
- The crypt run is judged, not listed (crypt_fighter_strat.16.js)
- Projectiles & Heal Targets
- Warrior Cleave
- Rogue Skills
- Crafting
- item_info
- Respawn & Midas Loot
- Crypt Backup Copy
- advance_smart_move.20.js
- Debug Checks
- Priest Gear
- Temporal Surge
- Merchant duty lock (duty / takeDuty / releaseDuty)
- merchant_lucky_slot_finder.30.js
- Home Server Settling
- growth_tracker.34.js
- conditionFrequencyScale
- special_mob_fighter_strat.28.js
- Ranger Gear & Cupid
- strategic_smart_move.21.js
- merchant_gathering.22.js
- mitigation
- Farming Strategy
- Per-skill loops (runSkillLoop canUse/cast/whileMoving)
- Same-map walking corner to corner (getTautPath)
- Realm fatigue and home-drop hopping
- getPlayersToHeal
- Bank Sort Utility
- Fight Target Chain
- Store & Roaming NPCs
- Manual Cave Report
- Action Loop Timing
- Manual Base Script
- Manual Follow Script
- basic_warrior.9.js
- Merchant cm handler trust boundary (OPEN_DUTIES / OWNED_DUTIES)
- Bosses before the Witch (HOP_RULES / planHop)
- calculateDamage

## God Nodes (most connected - your core abstractions)
1. `StrategicSmartMove` - 34 edges
2. `useCryptStrategy()` - 27 edges
3. `runBankStoreRoutine()` - 17 edges
4. `fightCaveRun()` - 17 edges
5. `getImpactSwapIns()` - 17 edges
6. `caveLog()` - 16 edges
7. `calculateDamage()` - 16 edges
8. `maybeImpactSwap()` - 15 edges
9. `item_info()` - 15 edges
10. `planGraceStep()` - 14 edges

## Surprising Connections (you probably didn't know these)
- `Lantern shield's shelter as a swap-in skill (useShelter)` --references--> `useShelter()`  [EXTRACTED]
  REFERENCE.md → strategic_fn.11.js
- `Witch's Cipher gathering (getWitchGatherPlan)` --references--> `getWitchGatherPlan()`  [EXTRACTED]
  REFERENCE.md → basic_function_events.53.js
- `Warp vest (useWarp)` --references--> `useWarp()`  [EXTRACTED]
  REFERENCE.md → merchant_gear.43.js
- `Per-tick gear selection from whole inventory` --references--> `equipBatch()`  [EXTRACTED]
  README.md → strategic_fn.11.js
- `Equip batching vs penalty_cd (equipBatch)` --references--> `equipBatch()`  [EXTRACTED]
  REFERENCE.md → strategic_fn.11.js

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Dual-environment script loading** — claude_load_code, claude_caracal_load_scripts, claude_parent_caracal_environment_switch, claude_keep_loader_branches_in_sync, claude_code_slot_loading_model [EXTRACTED 1.00]
- **Fighter targeting chain strats** — cave_fighter_strat_15, daily_event_fighter_strat_26, crypt_fighter_strat_16, spider_den_fighter_strat_58, tomb_fighter_strat_59, dark_mage_fighter_strat_61, special_mob_fighter_strat_28, farming_fighter_strat_27 [EXTRACTED 1.00]
- **Logic moved from basic_* into shared files** — readme_per_tick_gear_selection, readme_skill_loops, readme_movement_rewrite, readme_pull_strategy_monster_stacking, readme_server_hopping [EXTRACTED 1.00]
- **Impact-time weapon swaps (candy, paleclaw, piercing, leases)** — reference_candy_cane_swap, reference_rogue_cane_quickstab, reference_paleclaw_warrior, reference_piercing_swap, reference_impact_swap_leases [EXTRACTED 1.00]
- **Keyed dungeon runs (crypt, spider den, tomb, dark mage)** — reference_keyed_dungeons, reference_crypt_strategy, reference_crypt_ripening, reference_field_generator, reference_dungeon_per_file, reference_dungeon_kill_log [EXTRACTED 1.00]
- **Witch's Cipher gathering, brewing and hop flow** — reference_witch_gathering, reference_witch_brewing, reference_witch_first_stalled_board, reference_early_hop, reference_hop_rules [EXTRACTED 1.00]

## Communities (76 total, 20 thin omitted)

### Community 0 - "Merchant Bank Storage"
Cohesion: 0.06
Nodes (75): assignDrainSlots(), BAG_SUPPLY_TYPES, BAG_WORK_TYPES, BANK_FLOORS, bankLoop(), bankSchedule, bankStoreRoutine(), buildStackDrain() (+67 more)

### Community 1 - "dungeon_fighter_strat.57.js"
Cohesion: 0.06
Nodes (70): approachDungeon(), bossAgeAt(), bossLevelAt(), burnDps(), canAbsorbInDungeon(), canFightDungeonGroup(), canHoldDungeonBosses(), canKeepAway() (+62 more)

### Community 2 - "Combat Calc & Roles"
Cohesion: 0.04
Nodes (51): adaptStrategyToParty(), assignRoles(), averageCritFactor(), BOOSTERS, burnProcDps(), burnRivals, castMpCost(), castOnAttackCooldown() (+43 more)

### Community 3 - "Cave Run Strategy"
Cohesion: 0.07
Nodes (67): approachCave(), blinkToDarkMageRange(), buyFromCaveShop(), canResumeCaveRun(), CAVE_ITEMS_TO_SKIP, CAVE_OPTIONS_TO_REFUSE, CAVE_PARTY, CAVE_ROGUE_RESCUES (+59 more)

### Community 4 - "merchant_frenzinesss.100.js"
Cohesion: 0.06
Nodes (48): FARMS, farmSpotCache, getAnchorSpot(), getFarm(), resolveFarm(), acquireEventDuty(), bossConfigs, canSnipe() (+40 more)

### Community 5 - "basic_function_loop.45.js"
Cohesion: 0.06
Nodes (30): isHandsOffMob(), Adventure Land - The Code MMORPG, adventureland_mongodb server repo, parent.caracAL.load_scripts, caracAL runner (Node/Electron headless), graphify usage rules, load_code (native in-game loader), canPullFromBank() (+22 more)

### Community 6 - "Crypt Fight"
Cohesion: 0.10
Nodes (60): baitCryptSupporter(), byCryptBossOrder(), byCryptFightOrder(), canAbsorbInCrypt(), canHoldCryptBosses(), closeCryptRun(), CRYPT, CRYPT_JUNCTION (+52 more)

### Community 7 - "Daily Event Bosses"
Cohesion: 0.05
Nodes (56): ABTESTING_PATROL, ABTESTING_ROLE_WEIGHT, bossTracks, CRABXX_FETCH_MOVE_OPTIONS, EVENT_FIGHTS, fetchCrabxx(), fightAbtesting(), fightCrabxx() (+48 more)

### Community 8 - "Realm Data & Home Window"
Cohesion: 0.07
Nodes (35): fitsBeforeHomeWindow(), getEarlyHopTarget(), getFighterSnipeSighting(), getForeignEventStayMs(), getHomeRealmStatus(), getHomeSettleEvents(), getLiveWitchRounds(), getRealmData() (+27 more)

### Community 9 - "taut_path.33.js"
Cohesion: 0.21
Nodes (12): buildTautMesh(), getTautMesh(), getTautPath(), getTautStep(), isTangentAt(), isTautStandable(), mergeCollinearLines(), searchTautWindow() (+4 more)

### Community 10 - "Mage Gear & Skills"
Cohesion: 0.08
Nodes (39): aimAt(), getEnergizeBuffee(), getMageCast(), getReflectionBuffee(), inRange(), mainLoop(), planFight(), startSkillLoops() (+31 more)

### Community 11 - "Upgrade Grace Planning"
Cohesion: 0.10
Nodes (37): bankRequests, compoundHoldSince, countPrimlings(), estimateGraceNum(), FAILSTACK_POOL, findFodderSlot(), getBaseUpgradeChance(), getClimbCost() (+29 more)

### Community 12 - "Kiting & Targeting"
Cohesion: 0.08
Nodes (41): advanceOrbitAngle(), applyMicroRotation(), arrivedDragBossIds, BOSS_DRAG_ROUTES, canStackWith(), countStrangerRogues(), dragResumeDistance(), dragToSpot() (+33 more)

### Community 13 - "merchant_luring.24.js"
Cohesion: 0.21
Nodes (19): aggroEnt(), assertEntLureAlive(), dragEnt(), ensureDartgun(), ENT_AIM_POINT, ENT_FIRST_ANCHOR, getEntLureDestination(), getEntToPickUp() (+11 more)

### Community 14 - "Core Config Helpers"
Cohesion: 0.06
Nodes (19): CAVE_SIDES_TO_LEAVE, CODE_SLOTS, DEFAULT_HOME_SERVER, get_tracktrix_data(), getAlliedNames(), getCavePartyInView(), getMaxScore(), getMyCharacters() (+11 more)

### Community 15 - "Merchant Home & Stand"
Cohesion: 0.06
Nodes (48): canUseNpcsRemotely(), claimStandSpot(), craftWatch, distanceToSpot(), DUTY, findStandSpot(), fishingLocation, FIXED_MAIN_NPCS (+40 more)

### Community 16 - "Upgrade & Compound"
Cohesion: 0.13
Nodes (35): activateMassProduction(), canSpareCompound(), canSpareUpgrade(), compoundInv(), countCompoundableCopies(), countKeyAtOrAbove(), ensureOffering(), ensureScroll() (+27 more)

### Community 17 - "merchant_service.19.js"
Cohesion: 0.16
Nodes (19): Cross-character coordination over code-messages (cm), biggestStackSlot(), canServeInPlace(), deliverItems(), deliverPotions(), deliverStock(), isMyMageOnline(), isMyPriestOnline() (+11 more)

### Community 18 - "Live Events & Witch Gather"
Cohesion: 0.07
Nodes (38): canAnniversaryVisit(), canBrewWitchCipher(), canWitchDayBrewOn(), doorWalkRetryAt, getAnniversaryEvent(), getDoorFront(), getFighterWitchPlan(), getKnockLimitKey() (+30 more)

### Community 19 - "merchant_gear.43.js"
Cohesion: 0.21
Nodes (14): calculateMerchantEquipments(), canWarpTo(), findSpareWarpVest(), getAttackWeaponReach(), getBestQuiver(), getCarriedItems(), getMaxAttackWeaponRange(), getMerchantAmulet() (+6 more)

### Community 21 - "Impact Swap & Leases"
Cohesion: 0.14
Nodes (30): Per-tick gear selection from whole inventory, buildEquipPromises(), canSwapUntilImpact(), canWieldTwoHanded(), countWaitingGear(), dropEquipLease(), equipBatch(), findInvBooster() (+22 more)

### Community 22 - "Cavalry Oneeye Tagging"
Cohesion: 0.16
Nodes (27): assertCavalryAlive(), callCavalry(), canHoldCavalryMob(), cavalryCentreGap(), cavalryCooldownMs(), cavalryOneeyeLoop(), clearCavalryCallGap(), getCavalryCandidates() (+19 more)

### Community 23 - "Priest Skills"
Cohesion: 0.15
Nodes (21): ABSORB_GAMBLE_MOBS, curseMpFloor(), curseValue(), getAbsorbGambleTarget(), getAbsorbTarget(), getCurseTarget(), getHealee(), getNextAction() (+13 more)

### Community 24 - "Party Plan & Deploy"
Cohesion: 0.19
Nodes (20): deployCharacterOnce(), deployCharacters(), DYNAMIC_PARTY_PRESETS, dynamicParty(), fitPartyRoster(), followPartyPlan(), getPartyPlan(), getPresetMembers() (+12 more)

### Community 25 - "Rogue Fight Model"
Cohesion: 0.11
Nodes (13): calculateRogueItems(), calculateRogueItemsCached(), followUpFor(), isRogueBurnTarget(), lastRogueGear, lastRoguePicks, meetsRequirements(), pickRogueGear() (+5 more)

### Community 26 - "Ranger Skills"
Cohesion: 0.19
Nodes (25): aimAt(), firePlan(), getActionPlan(), getCupidPlan(), getEmergencyHealee(), getHuntersMarkTarget(), getPotentialTargets(), getRangerCast() (+17 more)

### Community 27 - "Fighter targeting chain (selectFightTarget order)"
Cohesion: 0.22
Nodes (10): Fighter targeting chain (selectFightTarget order), useDarkMageStrategy(), isDungeonBossOnUs(), planSpiderDenFight(), SPIDER_DEN, useSpiderDenStrategy(), planTombFights(), planTombTick() (+2 more)

### Community 28 - "server_hop.14.js"
Cohesion: 0.10
Nodes (24): Server hopping for bosses, byHopPriority(), FATIGUE_EXEMPT_BOSSES, getExemptHopTarget(), getRaceCandidates(), HOP_BOSSES, HOP_REGIONS, HOP_RULES (+16 more)

### Community 29 - "basic_function_loop.45.js"
Cohesion: 0.21
Nodes (15): getKissTarget(), getLoopInterval(), hasCosmeticSkill(), INTERVAL_BREAKPOINTS, kissedAt, leadSkillTimeout(), ms_to_next_skill(), pickRestoreSkill() (+7 more)

### Community 31 - "Projectiles & Heal Targets"
Cohesion: 0.14
Nodes (13): calculateHeal(), classWeaponModifier(), damageTypeOf(), fitsMainhand(), getImpactSwapIns(), getRelevantPiercing(), healMitigation(), impactPiercingValue() (+5 more)

### Community 32 - "Warrior Cleave"
Cohesion: 0.13
Nodes (26): calculateWarriorItems(), canAffordSwap(), CLEAVE_SLOTS, getCleaveWeapon(), getPaleclawTailMs(), getPortalMobToHold(), getPortingMobToStun(), getSafeCleaveWeapon() (+18 more)

### Community 33 - "Rogue Skills"
Cohesion: 0.21
Nodes (19): aimAt(), castFollowUp(), damageCastMpFloor(), damageCastMpReserve(), damagePerMp(), getDamageSkills(), getFollowUp(), getFollowUpAttackSkill() (+11 more)

### Community 34 - "Crafting"
Cohesion: 0.18
Nodes (17): BUYABLE, countCraftStock(), countCraftStockNeeded(), countInventoryAtLevel(), countItemsAtLevel(), countSpareAtLevel(), craft(), craftLevelTargets (+9 more)

### Community 35 - "item_info"
Cohesion: 0.16
Nodes (21): dexFrequency(), fireballDamage(), fitsSlot(), gearStatDelta(), getGearCopies(), getGearSlots(), getNextPoisonTarget(), getWornGear() (+13 more)

### Community 36 - "Respawn & Midas Loot"
Cohesion: 0.22
Nodes (16): commitHarakiri(), desiredPotions, handle_death(), isChestInMidasReach(), isMonsterTargetingUs(), lootBeforeTrip(), lootCaveChests(), MIDAS_GEAR (+8 more)

### Community 37 - "Crypt Backup Copy"
Cohesion: 0.18
Nodes (16): CRYPT_JUNCTION, CRYPT_STARTING_LOCATION, DEFEATABLE_BOSSES, getNearestJunction(), handleBossPhase(), handleClassSkills(), handleCombatReactions(), handlePriestSkills() (+8 more)

### Community 38 - "advance_smart_move.20.js"
Cohesion: 0.20
Nodes (8): ALIA_FROM_POSITION, ALIA_POSITION, CRYPT_DOOR, mageBlink(), oldAdvanceSmartMove(), resetSmartMove(), Fighter exception escape scripts (jail, stuck, path_not_found), Cancellable smart-move sessions with blink/magiport

### Community 39 - "Debug Checks"
Cohesion: 0.21
Nodes (8): checkAttacks(), checkBossDamage(), checkEnergize(), checkFrequency(), checkPiercingSwap(), checkShotGaps(), debugChecks, runDebugCheck()

### Community 40 - "Priest Gear"
Cohesion: 0.29
Nodes (13): calculatePriestItems(), getPriestAmulet(), getPriestGearPicks(), getPriestMainhand(), getPriestOffhand(), getPriestOrb(), isEnemyPlayer(), isPartyQuickKilling() (+5 more)

### Community 41 - "Temporal Surge"
Cohesion: 0.19
Nodes (13): awaitTemporalSurgeTimes(), drainPendingSurges(), dropPendingSurge(), estimateRespawnMs(), hasTemporalOrb(), isAssignedAsTanker(), isWorthSurging(), monsterRespawnMs() (+5 more)

### Community 43 - "merchant_lucky_slot_finder.30.js"
Cohesion: 0.05
Nodes (39): abandonTrip(), advanceSmartMove(), isOnTrip(), isTripHeld(), lockInventory(), magiportMp(), magiportReserveMp(), sortInv() (+31 more)

### Community 44 - "Home Server Settling"
Cohesion: 0.22
Nodes (8): getBeanSpot(), getHomeServer(), getHomeSetRetryDelay(), isAtHomeServer(), isHomeUnset(), settleHome(), travelling(), useHomeSettingStrategy()

### Community 45 - "growth_tracker.34.js"
Cohesion: 0.18
Nodes (20): classifyBurst(), getAccountedPermanents(), getGroupLive(), getGrowthGroupOf(), getGrowthGroups(), getSwingKills(), getWasteCause(), growthDamageRank() (+12 more)

### Community 46 - "conditionFrequencyScale"
Cohesion: 0.29
Nodes (7): conditionFrequencyScale(), frenzyFrequency(), gearAbilityWith(), impactProcShots(), poisonFrequencyScale(), shotCycleMs(), wornFrenzyFrequency()

### Community 47 - "special_mob_fighter_strat.28.js"
Cohesion: 0.33
Nodes (10): CONTESTED_SPECIAL_MOB_IDS, forgetSpecialMobSighting(), getScoutReports(), getSpecialMobInVision(), getSpecialMobSighting(), isLeftToOthers(), isTakenBySomeoneElse(), reportSpecialMobInSight() (+2 more)

### Community 48 - "Ranger Gear & Cupid"
Cohesion: 0.33
Nodes (9): calculateRangerItems(), chooseBowForSplashing(), equipRangerItems(), getCupidHealees(), isNegligibleMob(), isSafeToShoot(), pickBestBow(), RANGER_INV_ITEMS (+1 more)

### Community 49 - "strategic_smart_move.21.js"
Cohesion: 0.17
Nodes (9): DEFAULT_AVOID_MAPS, getMonsterSpawns, MAGIPORT_IGNORE_LIST, PATHFINDER_MAP_DEFAULTS, pathfinderGetPath, preparePathfinder, SMART_MOVE_CONFIG, smartMove (+1 more)

### Community 50 - "merchant_gathering.22.js"
Cohesion: 0.27
Nodes (6): DISMANTLE_LIST, equipBroom(), goFishing(), goMining(), isGatherPreempted(), walkAndGather()

### Community 51 - "mitigation"
Cohesion: 0.21
Nodes (12): avgDmgTaken(), avgPartyDmgTaken(), burnIntensityCap(), canOneShotWithWeapon(), effectiveAttackWith(), explosionScore(), fightBurnDps(), healerHps() (+4 more)

### Community 52 - "Farming Strategy"
Cohesion: 0.43
Nodes (7): getFarmSpot(), getFarmTarget(), getOwnTarget(), isFarmMob(), isPartyEngaged(), lastEngagementAt, useFarmingStrategy()

### Community 56 - "getPlayersToHeal"
Cohesion: 0.22
Nodes (9): getBaitedBoss(), getHealPower(), getNearestBaitBoss(), getPlayersToHeal(), isBossLeech(), isBossOutsider(), isHoldingBait(), isUnhealedGhost() (+1 more)

### Community 57 - "Bank Sort Utility"
Cohesion: 0.60
Nodes (4): getPacksOnThisFloor(), order, sleep(), sort_all_bank()

### Community 59 - "Store & Roaming NPCs"
Cohesion: 0.47
Nodes (6): getCurrentServer(), getRoamingNpcSpot(), noteRoamingNpcs(), readStore(), syncKaneFromAldata(), updateStoreEntry()

### Community 60 - "Manual Cave Report"
Cohesion: 0.70
Nodes (4): reportCave(), reportCaveEntities(), reportLoop(), reportMap()

### Community 72 - "basic_warrior.9.js"
Cohesion: 0.28
Nodes (11): aimAt(), getOffTankTauntTarget(), getTauntTarget(), getWarriorCast(), getWarriorHeldMobs(), IMPACT_SWAP_WEAPON_ALLOW_LIST, inRange(), mainLoop() (+3 more)

### Community 75 - "calculateDamage"
Cohesion: 0.09
Nodes (23): calculateDamage(), getEnRouteTarget(), getPenaltyBudgetMs(), hasCourageFor(), hasSlowingAbility(), hasWatchoutAbility(), hpot1Regen(), isBaitHeld() (+15 more)

## Knowledge Gaps
- **8 isolated node(s):** `Leader sends party invites (partyMems[0])`, `Server hopping for bosses`, `Fighter exception escape scripts (jail, stuck, path_not_found)`, `Ranger cupid party healing`, `adventureland_mongodb server repo` (+3 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 376 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **20 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Town fallback walks inside the trip (walkOnMap)` connect `Same-map walking corner to corner (getTautPath)` to `strategic_smart_move.21.js`?**
  _High betweenness centrality (0.124) - this node is a cross-community bridge._
- **What connects `Leader sends party invites (partyMems[0])`, `Server hopping for bosses`, `Fighter exception escape scripts (jail, stuck, path_not_found)` to the rest of the system?**
  _8 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Merchant Bank Storage` be split into smaller, more focused modules?**
  _Cohesion score 0.05700852189244784 - nodes in this community are weakly interconnected._
- **Why does `Native town() settles on landing (useTownWithRetry)` connect `Same-map walking corner to corner (getTautPath)` to `Merchant Home & Stand`?**
  _High betweenness centrality (0.123) - this node is a cross-community bridge._
- **Should `dungeon_fighter_strat.57.js` be split into smaller, more focused modules?**
  _Cohesion score 0.062342342342342344 - nodes in this community are weakly interconnected._
- **Why does `The crypt run is judged, not listed (crypt_fighter_strat.16.js)` connect `The crypt run is judged, not listed (crypt_fighter_strat.16.js)` to `Crypt Fight`, `Daily Event Bosses`, `merchant_lucky_slot_finder.30.js`, `Kiting & Targeting`, `Cavalry Oneeye Tagging`?**
  _High betweenness centrality (0.079) - this node is a cross-community bridge._
- **Should `Combat Calc & Roles` be split into smaller, more focused modules?**
  _Cohesion score 0.03934871099050204 - nodes in this community are weakly interconnected._