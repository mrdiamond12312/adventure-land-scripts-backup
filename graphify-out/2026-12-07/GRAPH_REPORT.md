# Graph Report - adventure-land-scripts-backup  (2026-12-07)

## Corpus Check
- 67 files · ~201,607 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 5 file(s) not represented in the graph (top: (none) 5)

## Summary
- 1794 nodes · 3565 edges · 82 communities (63 shown, 19 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 160 edges (avg confidence: 0.84)
- Token cost: 392,176 input · 0 output

## Graph Freshness
- Built from commit: `af6f3a4d`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Merchant Bank Storage
- dungeon_fighter_strat.57.js
- Combat Calc & Roles
- Cave Run Strategy
- merchant_frenzinesss.100.js
- mitigation
- Crypt Fight
- Daily Event Bosses
- Realm Data & Home Window
- strategic_smart_move.21.js
- Mage Gear & Skills
- Upgrade Grace Planning
- Kiting & Targeting
- ProjectileManagement
- Core Config Helpers
- Merchant Home & Stand
- Upgrade & Compound
- growth_tracker.34.js
- Live Events & Witch Gather
- merchant_exchange.23.js
- StrategicSmartMove Class
- Impact Swap & Leases
- Cavalry Oneeye Tagging
- Priest Skills
- Party Plan & Deploy
- Rogue Fight Model
- Ranger Skills
- dungeonLog
- server_hop.14.js
- basic_function_loop.45.js
- merchant_gear.43.js
- item_info
- Warrior Cleave
- Rogue Skills
- Crafting
- Fighter targeting chain (selectFightTarget order)
- Respawn & Midas Loot
- Crypt Backup Copy
- drainPendingSurges
- Debug Checks
- Priest Gear
- basic_function_trips.46.js
- pickTankGear
- merchant_lucky_slot_finder.30.js
- Home Server Settling
- merchant_luring.24.js
- Bosses before the Witch (HOP_RULES / planHop)
- special_mob_fighter_strat.28.js
- Ranger Gear & Cupid
- calculateDamage
- merchant_service.19.js
- getHealShare
- Farming Strategy
- Per-skill loops (runSkillLoop canUse/cast/whileMoving)
- character_info.55.js
- Realm fatigue and home-drop hopping
- Bank Sort Utility
- judgeDungeonBosses
- Store & Roaming NPCs
- Manual Cave Report
- Action Loop Timing
- Manual Base Script
- Manual Follow Script
- basic_warrior.9.js
- getAlliedNames
- engageDungeonBoss
- waitForDungeonParty
- merchant_scout.29.js
- kaansoral/adventureland_mongodb server source
- The crypt run is judged, not listed (crypt_fighter_strat.16.js)
- getRaceCandidates
- sendableQuantity

## God Nodes (most connected - your core abstractions)
1. `StrategicSmartMove` - 34 edges
2. `useCryptStrategy()` - 27 edges
3. `startMerchantLoops()` - 20 edges
4. `runBankStoreRoutine()` - 17 edges
5. `getImpactSwapIns()` - 17 edges
6. `fightCaveRun()` - 17 edges
7. `caveLog()` - 16 edges
8. `maybeImpactSwap()` - 15 edges
9. `item_info()` - 15 edges
10. `calculateDamage()` - 15 edges

## Surprising Connections (you probably didn't know these)
- `Lantern shield's shelter as a swap-in skill (useShelter)` --references--> `useShelter()`  [EXTRACTED]
  REFERENCE.md → strategic_fn.11.js
- `Midas loot as a trip sets off (lootBeforeTrip)` --references--> `lootBeforeTrip()`  [EXTRACTED]
  REFERENCE.md → basic_function_loot.48.js
- `Handing a seasonal boss to leeches (getBaitedBoss)` --references--> `getBaitedBoss()`  [EXTRACTED]
  REFERENCE.md → strategic_fn.11.js
- `Witch's Cipher gathering (getWitchGatherPlan)` --references--> `getWitchGatherPlan()`  [EXTRACTED]
  REFERENCE.md → basic_function_events.53.js
- `Per-tick gear selection from whole inventory` --references--> `equipBatch()`  [EXTRACTED]
  README.md → strategic_fn.11.js

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Dual-environment script loading** — claude_load_code, claude_caracal_load_scripts, claude_parent_caracal_environment_switch, claude_keep_loader_branches_in_sync, claude_code_slot_loading_model [EXTRACTED 1.00]
- **Fighter targeting chain strats** — cave_fighter_strat_15, daily_event_fighter_strat_26, crypt_fighter_strat_16, spider_den_fighter_strat_58, tomb_fighter_strat_59, dark_mage_fighter_strat_61, special_mob_fighter_strat_28, farming_fighter_strat_27 [EXTRACTED 1.00]
- **Logic moved from basic_* into shared files** — readme_per_tick_gear_selection, readme_skill_loops, readme_movement_rewrite, readme_pull_strategy_monster_stacking, readme_server_hopping [EXTRACTED 1.00]
- **Impact-time weapon swaps (candy, paleclaw, piercing, leases)** — reference_candy_cane_swap, reference_rogue_cane_quickstab, reference_paleclaw_warrior, reference_piercing_swap, reference_impact_swap_leases [EXTRACTED 1.00]
- **Keyed dungeon runs (crypt, spider den, tomb, dark mage)** — reference_keyed_dungeons, reference_crypt_strategy, reference_crypt_ripening, reference_field_generator, reference_dungeon_per_file, reference_dungeon_kill_log [EXTRACTED 1.00]
- **Witch's Cipher gathering, brewing and hop flow** — reference_witch_gathering, reference_witch_brewing, reference_witch_first_stalled_board, reference_early_hop, reference_hop_rules [EXTRACTED 1.00]

## Communities (82 total, 19 thin omitted)

### Community 0 - "Merchant Bank Storage"
Cohesion: 0.06
Nodes (75): assignDrainSlots(), BAG_SUPPLY_TYPES, BAG_WORK_TYPES, BANK_FLOORS, bankLoop(), bankSchedule, bankStoreRoutine(), buildStackDrain() (+67 more)

### Community 1 - "dungeon_fighter_strat.57.js"
Cohesion: 0.11
Nodes (18): describeDungeon(), DUNGEON, DUNGEON_GOAL_RANK, DUNGEON_MAPS, DUNGEON_NEED_ITEMS, DUNGEON_OPENING, DUNGEONS, dungeonState (+10 more)

### Community 2 - "Combat Calc & Roles"
Cohesion: 0.04
Nodes (52): assignRoles(), averageCritFactor(), BOOSTERS, burnProcDps(), burnRivals, castMpCost(), castOnAttackCooldown(), critMultiplier() (+44 more)

### Community 3 - "Cave Run Strategy"
Cohesion: 0.07
Nodes (67): approachCave(), blinkToDarkMageRange(), buyFromCaveShop(), canResumeCaveRun(), CAVE_ITEMS_TO_SKIP, CAVE_OPTIONS_TO_REFUSE, CAVE_PARTY, CAVE_ROGUE_RESCUES (+59 more)

### Community 4 - "merchant_frenzinesss.100.js"
Cohesion: 0.05
Nodes (49): FARMS, farmSpotCache, getAnchorSpot(), getFarm(), resolveFarm(), acquireEventDuty(), BOSS_CONFIGS, canSnipe() (+41 more)

### Community 5 - "mitigation"
Cohesion: 0.13
Nodes (20): avgDmgTaken(), avgPartyDmgTaken(), burnIntensityCap(), canOneShotWithWeapon(), effectiveAttackWith(), explosionScore(), fightBurnDps(), getRelevantPiercing() (+12 more)

### Community 6 - "Crypt Fight"
Cohesion: 0.10
Nodes (60): baitCryptSupporter(), byCryptBossOrder(), byCryptFightOrder(), canAbsorbInCrypt(), canHoldCryptBosses(), closeCryptRun(), CRYPT, CRYPT_JUNCTION (+52 more)

### Community 7 - "Daily Event Bosses"
Cohesion: 0.05
Nodes (56): ABTESTING_PATROL, ABTESTING_ROLE_WEIGHT, bossTracks, CRABXX_FETCH_MOVE_OPTIONS, EVENT_FIGHTS, fetchCrabxx(), fightAbtesting(), fightCrabxx() (+48 more)

### Community 8 - "Realm Data & Home Window"
Cohesion: 0.07
Nodes (35): fitsBeforeHomeWindow(), getEarlyHopTarget(), getFighterSnipeSighting(), getForeignEventStayMs(), getHomeRealmStatus(), getHomeSettleEvents(), getHopSnipeSighting(), getLiveWitchRounds() (+27 more)

### Community 9 - "strategic_smart_move.21.js"
Cohesion: 0.06
Nodes (30): ALIA_FROM_POSITION, ALIA_POSITION, CRYPT_DOOR, mageBlink(), oldAdvanceSmartMove(), resetSmartMove(), Fighter exception escape scripts (jail, stuck, path_not_found), Cancellable smart-move sessions with blink/magiport (+22 more)

### Community 10 - "Mage Gear & Skills"
Cohesion: 0.07
Nodes (39): aimAt(), getEnergizeBuffee(), getMageCast(), getReflectionBuffee(), inRange(), mainLoop(), planFight(), startSkillLoops() (+31 more)

### Community 11 - "Upgrade Grace Planning"
Cohesion: 0.10
Nodes (37): bankRequests, compoundHoldSince, countPrimlings(), estimateGraceNum(), FAILSTACK_POOL, findFodderSlot(), getBaseUpgradeChance(), getClimbCost() (+29 more)

### Community 12 - "Kiting & Targeting"
Cohesion: 0.08
Nodes (42): advanceOrbitAngle(), applyMicroRotation(), arrivedDragBossIds, BOSS_DRAG_ROUTES, canStackWith(), countStrangerRogues(), dragResumeDistance(), dragToSpot() (+34 more)

### Community 13 - "ProjectileManagement"
Cohesion: 0.11
Nodes (13): damageTypeOf(), getBaitedBoss(), getHealPower(), getHpAfterPending(), getNearestBaitBoss(), getPlayersToHeal(), isBossLeech(), isBossOutsider() (+5 more)

### Community 14 - "Core Config Helpers"
Cohesion: 0.06
Nodes (18): BAG_SHARE, CAVE_SIDES_TO_LEAVE, CM_BUBBLE_TYPES, CODE_SLOTS, DEFAULT_HOME_SERVER, get_tracktrix_data(), getMaxScore(), HOME_SERVERS (+10 more)

### Community 15 - "Merchant Home & Stand"
Cohesion: 0.07
Nodes (46): canUseNpcsRemotely(), claimStandSpot(), CRAFT_TABLE, craftWatch, distanceToSpot(), DUTY, findStandSpot(), FIXED_MAIN_NPCS (+38 more)

### Community 16 - "Upgrade & Compound"
Cohesion: 0.12
Nodes (36): activateMassProduction(), canSpareCompound(), canSpareUpgrade(), COMPOUND_MAX_LEVEL, compoundInv(), countCompoundableCopies(), countKeyAtOrAbove(), ensureOffering() (+28 more)

### Community 17 - "growth_tracker.34.js"
Cohesion: 0.18
Nodes (20): classifyBurst(), getAccountedPermanents(), getGroupLive(), getGrowthGroupOf(), getGrowthGroups(), getSwingKills(), getWasteCause(), growthDamageRank() (+12 more)

### Community 18 - "Live Events & Witch Gather"
Cohesion: 0.07
Nodes (38): canAnniversaryVisit(), canBrewWitchCipher(), canWitchDayBrewOn(), doorWalkRetryAt, getAnniversaryEvent(), getDoorFront(), getFighterWitchPlan(), getKnockLimitKey() (+30 more)

### Community 19 - "merchant_exchange.23.js"
Cohesion: 0.11
Nodes (30): canPullFromBank(), canSpareExchange(), countExchangeInBag(), EXCHANGE_QUEUE, exchangeFrom(), exchangeSomething(), fetchExchangeStock(), getActiveExchangeEntry() (+22 more)

### Community 21 - "Impact Swap & Leases"
Cohesion: 0.13
Nodes (33): Per-tick gear selection from whole inventory, buildEquipPromises(), canSwapUntilImpact(), canWieldTwoHanded(), classWeaponModifier(), countWaitingGear(), dropEquipLease(), equipBatch() (+25 more)

### Community 22 - "Cavalry Oneeye Tagging"
Cohesion: 0.16
Nodes (27): assertCavalryAlive(), callCavalry(), canHoldCavalryMob(), cavalryCentreGap(), cavalryCooldownMs(), cavalryOneeyeLoop(), clearCavalryCallGap(), getCavalryCandidates() (+19 more)

### Community 23 - "Priest Skills"
Cohesion: 0.15
Nodes (20): curseMpFloor(), curseValue(), getAbsorbGambleTarget(), getAbsorbTarget(), getCurseTarget(), getHealee(), getNextAction(), getZapTarget() (+12 more)

### Community 24 - "Party Plan & Deploy"
Cohesion: 0.15
Nodes (23): BUFFER_VISIT, bufferVisit, deployCharacterOnce(), deployCharacters(), DYNAMIC_PARTY_PRESETS, dynamicParty(), fitPartyRoster(), followPartyPlan() (+15 more)

### Community 25 - "Rogue Fight Model"
Cohesion: 0.11
Nodes (13): calculateRogueItems(), calculateRogueItemsCached(), followUpFor(), isRogueBurnTarget(), lastRogueGear, lastRoguePicks, meetsRequirements(), pickRogueGear() (+5 more)

### Community 26 - "Ranger Skills"
Cohesion: 0.19
Nodes (25): aimAt(), firePlan(), getActionPlan(), getCupidPlan(), getEmergencyHealee(), getHuntersMarkTarget(), getPotentialTargets(), getRangerCast() (+17 more)

### Community 27 - "dungeonLog"
Cohesion: 0.21
Nodes (18): approachDungeon(), closeDungeonRun(), dungeonLog(), getActiveDungeonVisit(), getDungeonInstance(), getDungeonVisits(), getRunningDungeonId(), giveUpDungeonFight() (+10 more)

### Community 28 - "server_hop.14.js"
Cohesion: 0.11
Nodes (18): Server hopping for bosses, FATIGUE_EXEMPT_BOSSES, getExemptHopTarget(), HOP_BOSSES, HOP_REGIONS, HOP_RULES, hopAlone(), hopAloneTo() (+10 more)

### Community 29 - "basic_function_loop.45.js"
Cohesion: 0.06
Nodes (28): isHandsOffMob(), getKissTarget(), getLoopInterval(), hasCosmeticSkill(), INTERVAL_BREAKPOINTS, kissedAt, leadSkillTimeout(), ms_to_next_skill() (+20 more)

### Community 30 - "merchant_gear.43.js"
Cohesion: 0.21
Nodes (14): calculateMerchantEquipments(), canWarpTo(), findSpareWarpVest(), getAttackWeaponReach(), getBestQuiver(), getCarriedItems(), getMaxAttackWeaponRange(), getMerchantAmulet() (+6 more)

### Community 31 - "item_info"
Cohesion: 0.22
Nodes (13): dexFrequency(), findOwnedItems(), gearStatDelta(), getMaxBlastRadius(), getOwnedItemInfo(), getWornGear(), hasLuck(), item_info() (+5 more)

### Community 32 - "Warrior Cleave"
Cohesion: 0.13
Nodes (27): calculateWarriorItems(), canAffordSwap(), CLEAVE_SLOTS, getCleaveWeapon(), getPaleclawTailMs(), getPortalMobToHold(), getPortingMobToStun(), getSafeCleaveWeapon() (+19 more)

### Community 33 - "Rogue Skills"
Cohesion: 0.21
Nodes (19): aimAt(), castFollowUp(), damageCastMpFloor(), damageCastMpReserve(), damagePerMp(), getDamageSkills(), getFollowUp(), getFollowUpAttackSkill() (+11 more)

### Community 34 - "Crafting"
Cohesion: 0.18
Nodes (17): BUYABLE, countCraftStock(), countCraftStockNeeded(), countInventoryAtLevel(), countItemsAtLevel(), countSpareAtLevel(), craft(), craftLevelTargets (+9 more)

### Community 35 - "Fighter targeting chain (selectFightTarget order)"
Cohesion: 0.18
Nodes (10): Fighter targeting chain (selectFightTarget order), useDarkMageStrategy(), isDungeonBossOnUs(), planSpiderDenFight(), SPIDER_DEN, useSpiderDenStrategy(), planTombFights(), planTombTick() (+2 more)

### Community 36 - "Respawn & Midas Loot"
Cohesion: 0.14
Nodes (21): canOpenChest(), chestLootingLimit(), commitHarakiri(), DESIRED_POTIONS, handle_death(), isChestInMidasReach(), isFighterInMyInstance(), isMidasLootDue() (+13 more)

### Community 37 - "Crypt Backup Copy"
Cohesion: 0.18
Nodes (16): CRYPT_JUNCTION, CRYPT_STARTING_LOCATION, DEFEATABLE_BOSSES, getNearestJunction(), handleBossPhase(), handleClassSkills(), handleCombatReactions(), handlePriestSkills() (+8 more)

### Community 38 - "drainPendingSurges"
Cohesion: 0.19
Nodes (13): awaitTemporalSurgeTimes(), drainPendingSurges(), dropPendingSurge(), estimateRespawnMs(), hasTemporalOrb(), isAssignedAsTanker(), isWorthSurging(), monsterRespawnMs() (+5 more)

### Community 39 - "Debug Checks"
Cohesion: 0.21
Nodes (8): checkAttacks(), checkBossDamage(), checkEnergize(), checkFrequency(), checkPiercingSwap(), checkShotGaps(), debugChecks, runDebugCheck()

### Community 40 - "Priest Gear"
Cohesion: 0.29
Nodes (13): calculatePriestItems(), getPriestAmulet(), getPriestGearPicks(), getPriestMainhand(), getPriestOffhand(), getPriestOrb(), isEnemyPlayer(), isPartyQuickKilling() (+5 more)

### Community 41 - "basic_function_trips.46.js"
Cohesion: 0.26
Nodes (9): abandonTrip(), advanceSmartMove(), isOnTrip(), isTripHeld(), lockInventory(), magiportMp(), magiportReserveMp(), sortInv() (+1 more)

### Community 42 - "pickTankGear"
Cohesion: 0.12
Nodes (23): calculateHeal(), conditionFrequencyScale(), fireballDamage(), fitsSlot(), frenzyFrequency(), gearAbilityWith(), getGearCopies(), getGearSlots() (+15 more)

### Community 43 - "merchant_lucky_slot_finder.30.js"
Cohesion: 0.15
Nodes (23): exportLuckySlotTally(), findProbeItemSlot(), getLeakSafeProduction(), getLuckySlotExport(), getLuckySlotPosterior(), getLuckyUpgradeSlot(), getNextProbeSlot(), getUpgradeDurationMs() (+15 more)

### Community 44 - "Home Server Settling"
Cohesion: 0.22
Nodes (8): getBeanSpot(), getHomeServer(), getHomeSetRetryDelay(), isAtHomeServer(), isHomeUnset(), settleHome(), travelling(), useHomeSettingStrategy()

### Community 45 - "merchant_luring.24.js"
Cohesion: 0.11
Nodes (20): aggroEnt(), assertEntLureAlive(), dragEnt(), ensureDartgun(), ENT_AIM_POINT, ENT_FIRST_ANCHOR, getEntLureDestination(), getEntToPickUp() (+12 more)

### Community 47 - "special_mob_fighter_strat.28.js"
Cohesion: 0.33
Nodes (10): CONTESTED_SPECIAL_MOB_IDS, forgetSpecialMobSighting(), getScoutReports(), getSpecialMobInVision(), getSpecialMobSighting(), isLeftToOthers(), isTakenBySomeoneElse(), reportSpecialMobInSight() (+2 more)

### Community 48 - "Ranger Gear & Cupid"
Cohesion: 0.33
Nodes (9): calculateRangerItems(), chooseBowForSplashing(), equipRangerItems(), getCupidHealees(), isNegligibleMob(), isSafeToShoot(), pickBestBow(), RANGER_INV_ITEMS (+1 more)

### Community 49 - "calculateDamage"
Cohesion: 0.11
Nodes (18): adaptStrategyToParty(), calculateDamage(), getStrategyMob(), hasUntargetedMonsterAround(), haveFormidableMonsterAroundTarget(), incomingDamageAmp(), isNearPayout(), isRescueMob() (+10 more)

### Community 50 - "merchant_service.19.js"
Cohesion: 0.12
Nodes (23): isOwnedCharacter(), Cross-character coordination over code-messages (cm), biggestStackSlot(), canServeInPlace(), collectPartyLoot(), deliverItems(), deliverPotions(), deliverStock() (+15 more)

### Community 51 - "getHealShare"
Cohesion: 0.35
Nodes (11): burnDps(), canAbsorbInDungeon(), canFightDungeonGroup(), canHoldDungeonBosses(), dungeonBossDps(), getBossVictims(), getDungeonFight(), getDungeonOdds() (+3 more)

### Community 52 - "Farming Strategy"
Cohesion: 0.22
Nodes (9): calculateRangeRate(), selectFightTarget(), getFarmSpot(), getFarmTarget(), getOwnTarget(), isFarmMob(), isPartyEngaged(), lastEngagementAt (+1 more)

### Community 54 - "character_info.55.js"
Cohesion: 0.36
Nodes (7): characterInfoCache, characterStatus(), getCharacterInfo(), lastStatus, publishCharacterInfo(), publishCharacterStatus(), stackRoomOf()

### Community 57 - "Bank Sort Utility"
Cohesion: 0.60
Nodes (4): getPacksOnThisFloor(), order, sleep(), sort_all_bank()

### Community 58 - "judgeDungeonBosses"
Cohesion: 0.25
Nodes (8): bossAgeAt(), bossLevelAt(), getDungeonKillS(), isDungeonVisitRipe(), judgeDungeonBosses(), keptBossAge(), leveledBoss(), readDungeonRun()

### Community 59 - "Store & Roaming NPCs"
Cohesion: 0.47
Nodes (6): getCurrentServer(), getRoamingNpcSpot(), noteRoamingNpcs(), readStore(), syncKaneFromAldata(), updateStoreEntry()

### Community 60 - "Manual Cave Report"
Cohesion: 0.70
Nodes (4): reportCave(), reportCaveEntities(), reportLoop(), reportMap()

### Community 72 - "basic_warrior.9.js"
Cohesion: 0.28
Nodes (11): aimAt(), getOffTankTauntTarget(), getTauntTarget(), getWarriorCast(), getWarriorHeldMobs(), IMPACT_SWAP_WEAPON_ALLOW_LIST, inRange(), mainLoop() (+3 more)

### Community 73 - "getAlliedNames"
Cohesion: 0.40
Nodes (5): getAlliedNames(), getCavePartyInView(), getMyCharacters(), isCaveMobAwake(), isMonsterEngaged()

### Community 74 - "engageDungeonBoss"
Cohesion: 0.29
Nodes (8): canKeepAway(), dampenDungeonBoss(), engageDungeonBoss(), freezeDungeonBoss(), getFieldGenerators(), getFieldToHeal(), getRetargetRadius(), isDungeonMap()

### Community 75 - "waitForDungeonParty"
Cohesion: 0.38
Nodes (7): clearDungeonGoal(), gatherInDungeon(), getDungeonGatherPoint(), isDungeonTankerDown(), setDungeonGoal(), waitForDungeonParty(), walkToDungeonBoss()

### Community 76 - "merchant_scout.29.js"
Cohesion: 0.48
Nodes (6): isSightedSince(), merchantScoutingLoop(), MINI_BOSSES_TO_SCOUT, SCOUT_CONFIG, scoutSweep(), updateScoutInfo()

### Community 80 - "getRaceCandidates"
Cohesion: 0.33
Nodes (6): byHopPriority(), getRaceCandidates(), hopPriority(), isHopCandidate(), isWorthHopping(), trackedBossTypes()

### Community 81 - "sendableQuantity"
Cohesion: 0.67
Nodes (3): excessSnowballs(), sendableQuantity(), shareBagWithPartner()

## Knowledge Gaps
- **8 isolated node(s):** `Leader sends party invites (partyMems[0])`, `Server hopping for bosses`, `adventureland_mongodb server repo`, `graphify usage rules`, `Ranger cupid party healing` (+3 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 387 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **19 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `The crypt run is judged, not listed (crypt_fighter_strat.16.js)` connect `The crypt run is judged, not listed (crypt_fighter_strat.16.js)` to `Fighter targeting chain (selectFightTarget order)`, `Crypt Fight`, `Daily Event Bosses`, `Kiting & Targeting`, `kaansoral/adventureland_mongodb server source`, `Cavalry Oneeye Tagging`, `Crabxx targeting keys off the shell`?**
  _High betweenness centrality (0.088) - this node is a cross-community bridge._
- **Are the 18 inferred relationships involving `startMerchantLoops()` (e.g. with `basic_merchant.5.js` and `getLoopInterval()`) actually correct?**
  _`startMerchantLoops()` has 18 INFERRED edges - model-reasoned connections that need verification._
- **What connects `Leader sends party invites (partyMems[0])`, `Server hopping for bosses`, `adventureland_mongodb server repo` to the rest of the system?**
  _8 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Merchant Bank Storage` be split into smaller, more focused modules?**
  _Cohesion score 0.05700852189244784 - nodes in this community are weakly interconnected._
- **Why does `startMerchantLoops()` connect `Merchant Home & Stand` to `Merchant Bank Storage`, `merchant_frenzinesss.100.js`, `merchant_scout.29.js`, `merchant_luring.24.js`, `Upgrade & Compound`, `merchant_service.19.js`, `Cavalry Oneeye Tagging`, `basic_function_loop.45.js`?**
  _High betweenness centrality (0.086) - this node is a cross-community bridge._
- **Should `dungeon_fighter_strat.57.js` be split into smaller, more focused modules?**
  _Cohesion score 0.11462450592885376 - nodes in this community are weakly interconnected._
- **Should `Combat Calc & Roles` be split into smaller, more focused modules?**
  _Cohesion score 0.03964194373401535 - nodes in this community are weakly interconnected._