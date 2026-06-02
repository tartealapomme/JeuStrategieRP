import type {
  City,
  Colomb,
  ConstructionKind,
  ConstructionOrder,
  Farm,
  PendingFoundCityOrder,
  PlayerOrderBatch,
  PendingBuildOrder,
  Soldier,
} from './gameTypes'

export const BUILD_COSTS = {
  soldierGrain: 3,
  farmGold: 5,
  colombGold: 10,
  colombGrain: 15,
} as const

export type ResourceReservation = { gold: number; grain: number }

export function computeResourceReservations(batch: PlayerOrderBatch): Map<string, ResourceReservation> {
  const map = new Map<string, ResourceReservation>()
  const add = (cityId: string, gold: number, grain: number) => {
    const existing = map.get(cityId) ?? { gold: 0, grain: 0 }
    map.set(cityId, { gold: existing.gold + gold, grain: existing.grain + grain })
  }
  for (const build of batch.builds) {
    if (build.kind === 'soldier') add(build.sourceCityId, 0, BUILD_COSTS.soldierGrain)
    else if (build.kind === 'farm') add(build.sourceCityId, BUILD_COSTS.farmGold, 0)
    else if (build.kind === 'colomb') add(build.sourceCityId, BUILD_COSTS.colombGold, BUILD_COSTS.colombGrain)
  }
  return map
}

export function cityResourcesAfterReservations(city: City, reservations: Map<string, ResourceReservation>) {
  const reserved = reservations.get(city.id) ?? { gold: 0, grain: 0 }
  return { gold: city.gold - reserved.gold, grain: city.grain - reserved.grain }
}

export function emptyOrderBatch(): PlayerOrderBatch {
  return { builds: [], moves: [], colombMoves: [], foundCities: [] }
}

export const CITY_FOUND_TURNS = 5

export function turnsLeftForBuildKind(kind: ConstructionKind) {
  if (kind === 'city') return CITY_FOUND_TURNS
  if (kind === 'farm') return 4
  if (kind === 'colomb') return 3
  return 2
}

export function pendingFoundToConstruction(order: PendingFoundCityOrder): ConstructionOrder {
  return {
    id: order.id,
    owner: order.owner,
    kind: 'city',
    territoryId: order.territoryId,
    sourceCityId: order.colombId,
    iconId: order.cityIconId,
    turnsLeft: CITY_FOUND_TURNS,
  }
}

export function pendingBuildToConstruction(order: PendingBuildOrder): ConstructionOrder {
  return {
    id: order.id,
    owner: order.owner,
    kind: order.kind,
    territoryId: order.territoryId,
    sourceCityId: order.sourceCityId,
    iconId: order.iconId,
    turnsLeft: turnsLeftForBuildKind(order.kind),
  }
}

export function normalizePendingOrdersByPlayer(
  raw: Record<string, PlayerOrderBatch> | undefined,
): Record<number, PlayerOrderBatch> {
  if (!raw) return {}
  const map: Record<number, PlayerOrderBatch> = {}
  for (const [key, batch] of Object.entries(raw)) {
    const player = Number(key)
    if (!Number.isFinite(player) || player < 1) continue
    map[player] = {
      builds: Array.isArray(batch.builds) ? batch.builds : [],
      moves: Array.isArray(batch.moves) ? batch.moves : [],
      colombMoves: Array.isArray(batch.colombMoves) ? batch.colombMoves : [],
      foundCities: Array.isArray(batch.foundCities) ? batch.foundCities : [],
    }
  }
  return map
}

export function serializePendingOrdersByPlayer(map: Record<number, PlayerOrderBatch>): Record<string, PlayerOrderBatch> {
  return Object.fromEntries(Object.entries(map).map(([player, batch]) => [String(player), batch]))
}

export function applyConstructionCompletion(
  order: ConstructionOrder,
  entities: { soldiers: Soldier[]; farms: Farm[]; colombs: Colomb[]; cities: City[] },
): { soldiers: Soldier[]; farms: Farm[]; colombs: Colomb[]; cities: City[] } {
  if (order.kind === 'city') {
    const id = `city-${order.id}`
    if (entities.cities.some((city) => city.id === id || city.territoryId === order.territoryId)) {
      return entities
    }
    return {
      soldiers: entities.soldiers,
      farms: entities.farms,
      colombs: entities.colombs,
      cities: [
        ...entities.cities,
        {
          id,
          owner: order.owner,
          territoryId: order.territoryId,
          iconId: order.iconId,
          gold: 0,
          grain: 0,
        },
      ],
    }
  }
  if (order.kind === 'soldier') {
    const id = `soldier-${order.id}`
    if (entities.soldiers.some((soldier) => soldier.id === id)) return entities
    return {
      soldiers: [
        ...entities.soldiers,
        {
          id,
          owner: order.owner,
          territoryId: order.territoryId,
          iconId: order.iconId,
          carriedGold: 0,
          carriedGrain: 0,
        },
      ],
      farms: entities.farms,
      colombs: entities.colombs,
      cities: entities.cities,
    }
  }
  if (order.kind === 'farm') {
    const id = `farm-${order.id}`
    if (entities.farms.some((farm) => farm.id === id)) return entities
    return {
      soldiers: entities.soldiers,
      farms: [
        ...entities.farms,
        { id, owner: order.owner, territoryId: order.territoryId, layoutSeed: Math.random() },
      ],
      colombs: entities.colombs,
      cities: entities.cities,
    }
  }
  const id = `colomb-${order.id}`
  if (entities.colombs.some((colomb) => colomb.id === id)) return entities
  return {
    soldiers: entities.soldiers,
    farms: entities.farms,
    colombs: [
      ...entities.colombs,
      { id, owner: order.owner, territoryId: order.territoryId, iconId: order.iconId },
    ],
    cities: entities.cities,
  }
}

export function tickConstructions(constructions: ConstructionOrder[]) {
  const afterTick = constructions.map((order) => ({ ...order, turnsLeft: order.turnsLeft - 1 }))
  return {
    completing: afterTick.filter((order) => order.turnsLeft <= 0),
    remaining: afterTick.filter((order) => order.turnsLeft > 0),
  }
}

export function resolveMutualTerritoryCombats(soldiers: Soldier[]): Soldier[] {
  const byTerritory = new Map<string, Soldier[]>()
  for (const soldier of soldiers) {
    const list = byTerritory.get(soldier.territoryId) ?? []
    list.push(soldier)
    byTerritory.set(soldier.territoryId, list)
  }
  const remove = new Set<string>()
  for (const group of byTerritory.values()) {
    const byOwner = new Map<number, Soldier[]>()
    for (const soldier of group) {
      const list = byOwner.get(soldier.owner) ?? []
      list.push(soldier)
      byOwner.set(soldier.owner, list)
    }
    if (byOwner.size < 2) continue
    const onePerCamp = [...byOwner.values()].every((list) => list.length === 1)
    if (onePerCamp) group.forEach((soldier) => remove.add(soldier.id))
  }
  return soldiers.filter((soldier) => !remove.has(soldier.id))
}
