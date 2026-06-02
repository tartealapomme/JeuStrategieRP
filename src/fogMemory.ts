import type {
  City,
  Colomb,
  ConstructionOrder,
  Farm,
  FogMemoryIntel,
  PlayerFogMemory,
  Soldier,
} from './gameTypes'

export function emptyPlayerFogMemory(): PlayerFogMemory {
  return {}
}

export function snapshotTerritoryIntel(
  territoryId: string,
  ownershipMap: Map<string, number>,
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
): FogMemoryIntel {
  const territoryOwner = ownershipMap.get(territoryId) ?? null
  const city = cities.find((item) => item.territoryId === territoryId)
  const farm = farms.find((item) => item.territoryId === territoryId)
  const citySite = constructions.find((item) => item.territoryId === territoryId && item.kind === 'city')
  const intel: FogMemoryIntel = { territoryOwner }
  if (city) intel.city = { owner: city.owner, iconId: city.iconId }
  if (farm) intel.farm = { owner: farm.owner }
  if (citySite) intel.cityConstruction = { owner: citySite.owner, iconId: citySite.iconId }
  return intel
}

export function buildSeigneurieSets(
  player: number,
  ownershipMap: Map<string, number>,
  neighborMap: Map<string, Set<string>>,
): { owned: Set<string>; adjacent: Set<string> } {
  const owned = new Set<string>()
  ownershipMap.forEach((owner, territoryId) => {
    if (owner === player) owned.add(territoryId)
  })
  const adjacent = new Set<string>()
  owned.forEach((territoryId) => {
    const neighbors = neighborMap.get(territoryId) ?? new Set<string>()
    neighbors.forEach((neighborId) => {
      if (!owned.has(neighborId)) adjacent.add(neighborId)
    })
  })
  return { owned, adjacent }
}

function allyUnitTerritories(player: number, soldiers: Soldier[], colombs: Colomb[]) {
  const set = new Set<string>()
  soldiers.forEach((soldier) => {
    if (soldier.owner === player) set.add(soldier.territoryId)
  })
  colombs.forEach((colomb) => {
    if (colomb.owner === player) set.add(colomb.territoryId)
  })
  return set
}

function isDeepFogTerritory(territoryId: string, owned: Set<string>, adjacent: Set<string>) {
  return !owned.has(territoryId) && !adjacent.has(territoryId)
}

function pruneIntelToWorld(
  intel: FogMemoryIntel,
  territoryId: string,
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
): FogMemoryIntel | null {
  const next: FogMemoryIntel = { territoryOwner: intel.territoryOwner }
  const city = cities.find((item) => item.territoryId === territoryId)
  if (intel.city && city && city.owner === intel.city.owner) {
    next.city = { owner: city.owner, iconId: city.iconId }
  }
  const farm = farms.find((item) => item.territoryId === territoryId)
  if (intel.farm && farm && farm.owner === intel.farm.owner) {
    next.farm = { owner: farm.owner }
  }
  const site = constructions.find((item) => item.territoryId === territoryId && item.kind === 'city')
  if (intel.cityConstruction && site && site.owner === intel.cityConstruction.owner) {
    next.cityConstruction = { owner: site.owner, iconId: site.iconId }
  }
  if (!next.city && !next.farm && !next.cityConstruction && next.territoryOwner === null) return null
  return next
}

export function refreshPlayerFogMemory(
  player: number,
  memory: PlayerFogMemory,
  ownershipMap: Map<string, number>,
  neighborMap: Map<string, Set<string>>,
  soldiers: Soldier[],
  colombs: Colomb[],
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
): PlayerFogMemory {
  const { owned, adjacent } = buildSeigneurieSets(player, ownershipMap, neighborMap)
  const allyOn = allyUnitTerritories(player, soldiers, colombs)
  const next: PlayerFogMemory = { ...memory }

  for (const territoryId of allyOn) {
    if (!isDeepFogTerritory(territoryId, owned, adjacent)) continue
    next[territoryId] = snapshotTerritoryIntel(territoryId, ownershipMap, cities, farms, constructions)
  }

  for (const territoryId of Object.keys(next)) {
    if (allyOn.has(territoryId)) continue
    if (owned.has(territoryId) || adjacent.has(territoryId)) {
      delete next[territoryId]
      continue
    }
    const pruned = pruneIntelToWorld(next[territoryId], territoryId, cities, farms, constructions)
    if (!pruned) delete next[territoryId]
    else next[territoryId] = pruned
  }

  return next
}

export function refreshAllPlayersFogMemory(
  fogMemoryByPlayer: Record<number, PlayerFogMemory>,
  playerCount: number,
  ownershipMap: Map<string, number>,
  neighborMap: Map<string, Set<string>>,
  soldiers: Soldier[],
  colombs: Colomb[],
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
): Record<number, PlayerFogMemory> {
  const next: Record<number, PlayerFogMemory> = {}
  for (let player = 1; player <= playerCount; player += 1) {
    next[player] = refreshPlayerFogMemory(
      player,
      fogMemoryByPlayer[player] ?? emptyPlayerFogMemory(),
      ownershipMap,
      neighborMap,
      soldiers,
      colombs,
      cities,
      farms,
      constructions,
    )
  }
  return next
}

export function normalizeFogMemoryByPlayer(
  raw: Record<string, PlayerFogMemory> | undefined,
): Record<number, PlayerFogMemory> {
  if (!raw) return {}
  const map: Record<number, PlayerFogMemory> = {}
  for (const [key, memory] of Object.entries(raw)) {
    const player = Number(key)
    if (!Number.isFinite(player) || player < 1) continue
    map[player] = memory && typeof memory === 'object' ? memory : {}
  }
  return map
}

export function serializeFogMemoryByPlayer(map: Record<number, PlayerFogMemory>): Record<string, PlayerFogMemory> {
  return Object.fromEntries(Object.entries(map).map(([player, memory]) => [String(player), memory]))
}
