import type {
  AftermathMarker,
  City,
  Colomb,
  ConstructionOrder,
  Farm,
  PendingMoveOrder,
  Soldier,
} from './gameTypes'

export type CombatEntityState = {
  soldiers: Soldier[]
  colombs: Colomb[]
  cities: City[]
  farms: Farm[]
  constructions: ConstructionOrder[]
}

export type CombatResolution = CombatEntityState & {
  aftermath: AftermathMarker[]
}

type PlannedMove = {
  move: PendingMoveOrder
  soldier: Soldier
  fromTerritoryId: string
}

function soldierMarker(soldier: Soldier, territoryId: string): AftermathMarker {
  return {
    id: `aftermath-soldier-${soldier.id}`,
    kind: 'soldier',
    territoryId,
    owner: soldier.owner,
    iconId: soldier.iconId,
  }
}

function colombMarker(colomb: Colomb): AftermathMarker {
  return {
    id: `aftermath-colomb-${colomb.id}`,
    kind: 'colomb',
    territoryId: colomb.territoryId,
    owner: colomb.owner,
    iconId: colomb.iconId,
  }
}

function cityMarker(city: City): AftermathMarker {
  return {
    id: `aftermath-city-${city.id}`,
    kind: 'city',
    territoryId: city.territoryId,
    owner: city.owner,
    iconId: city.iconId,
  }
}

function farmMarker(farm: Farm): AftermathMarker {
  return {
    id: `aftermath-farm-${farm.id}`,
    kind: 'farm',
    territoryId: farm.territoryId,
    owner: farm.owner,
    layoutSeed: farm.layoutSeed,
  }
}

function constructionMarker(order: ConstructionOrder): AftermathMarker {
  return {
    id: `aftermath-construction-${order.id}`,
    kind: 'construction',
    territoryId: order.territoryId,
    owner: order.owner,
    iconId: order.iconId,
    constructionKind: order.kind,
  }
}

function removeSoldiersFromGroups(
  soldiers: Soldier[],
  groups: Soldier[][],
  lossesPerGroup: number[],
): { soldiers: Soldier[]; aftermath: AftermathMarker[] } {
  const aftermath: AftermathMarker[] = []
  const removeIds = new Set<string>()
  groups.forEach((group, index) => {
    const sorted = [...group].sort((a, b) => a.id.localeCompare(b.id))
    const casualties = sorted.slice(0, lossesPerGroup[index])
    casualties.forEach((soldier) => {
      removeIds.add(soldier.id)
      aftermath.push(soldierMarker(soldier, soldier.territoryId))
    })
  })
  return {
    soldiers: soldiers.filter((soldier) => !removeIds.has(soldier.id)),
    aftermath,
  }
}

export function resolveCrossingMoves(
  soldiers: Soldier[],
  moves: PendingMoveOrder[],
): { movesToApply: PendingMoveOrder[]; aftermath: AftermathMarker[]; removedSoldierIds: Set<string> } {
  const plans: PlannedMove[] = []
  for (const move of moves) {
    const soldier = soldiers.find((item) => item.id === move.soldierId)
    if (!soldier) continue
    plans.push({ move, soldier, fromTerritoryId: soldier.territoryId })
  }

  const removedSoldierIds = new Set<string>()
  const aftermath: AftermathMarker[] = []

  for (let i = 0; i < plans.length; i += 1) {
    for (let j = i + 1; j < plans.length; j += 1) {
      const a = plans[i]
      const b = plans[j]
      if (a.soldier.owner === b.soldier.owner) continue
      if (a.fromTerritoryId !== b.move.targetTerritoryId) continue
      if (a.move.targetTerritoryId !== b.fromTerritoryId) continue
      if (!removedSoldierIds.has(a.soldier.id)) {
        removedSoldierIds.add(a.soldier.id)
        aftermath.push(soldierMarker(a.soldier, a.fromTerritoryId))
      }
      if (!removedSoldierIds.has(b.soldier.id)) {
        removedSoldierIds.add(b.soldier.id)
        aftermath.push(soldierMarker(b.soldier, b.fromTerritoryId))
      }
    }
  }

  const movesToApply = moves.filter((move) => !removedSoldierIds.has(move.soldierId))
  return { movesToApply, aftermath, removedSoldierIds }
}

function enemySoldiersOnTerritory(state: CombatEntityState, territoryId: string, allyOwner: number) {
  return state.soldiers.some((soldier) => soldier.territoryId === territoryId && soldier.owner !== allyOwner)
}

function resolveTroopFightOnTerritory(
  soldiers: Soldier[],
  onTerritory: Soldier[],
): { soldiers: Soldier[]; aftermath: AftermathMarker[] } {
  const owners = [...new Set(onTerritory.map((soldier) => soldier.owner))]
  if (owners.length < 2) return { soldiers, aftermath: [] }

  if (owners.length === 2) {
    const groups = owners.map((owner) => onTerritory.filter((soldier) => soldier.owner === owner))
    const losses = Math.min(groups[0].length, groups[1].length)
    return removeSoldiersFromGroups(soldiers, groups, [losses, losses])
  }

  const aftermath = onTerritory.map((soldier) => soldierMarker(soldier, soldier.territoryId))
  const removeIds = new Set(onTerritory.map((soldier) => soldier.id))
  return {
    soldiers: soldiers.filter((soldier) => !removeIds.has(soldier.id)),
    aftermath,
  }
}

export function resolveBattlesAfterMoves(state: CombatEntityState): CombatResolution {
  let soldiers = [...state.soldiers]
  let colombs = [...state.colombs]
  let cities = [...state.cities]
  let farms = [...state.farms]
  let constructions = [...state.constructions]
  const aftermath: AftermathMarker[] = []

  const territoryIds = new Set([
    ...soldiers.map((soldier) => soldier.territoryId),
    ...colombs.map((colomb) => colomb.territoryId),
  ])

  for (const territoryId of territoryIds) {
    let onTerritory = soldiers.filter((soldier) => soldier.territoryId === territoryId)
    const owners = new Set(onTerritory.map((soldier) => soldier.owner))

    if (owners.size >= 2) {
      const fight = resolveTroopFightOnTerritory(soldiers, onTerritory)
      soldiers = fight.soldiers
      aftermath.push(...fight.aftermath)
      onTerritory = soldiers.filter((soldier) => soldier.territoryId === territoryId)
    }

    if (onTerritory.length === 0) continue
    const ownersAfterFight = new Set(onTerritory.map((soldier) => soldier.owner))
    if (ownersAfterFight.size >= 2) continue

    const allyOwner = onTerritory[0].owner
    const allyCount = onTerritory.filter((soldier) => soldier.owner === allyOwner).length
    if (enemySoldiersOnTerritory({ soldiers, colombs, cities, farms, constructions }, territoryId, allyOwner)) {
      continue
    }

    const enemyColombs = colombs.filter(
      (colomb) => colomb.territoryId === territoryId && colomb.owner !== allyOwner,
    )
    if (allyCount >= 1 && enemyColombs.length > 0) {
      for (const colomb of enemyColombs) aftermath.push(colombMarker(colomb))
      colombs = colombs.filter((colomb) => !enemyColombs.some((item) => item.id === colomb.id))
    }

    const enemyFarms = farms.filter((farm) => farm.territoryId === territoryId && farm.owner !== allyOwner)
    if (allyCount >= 1 && enemyFarms.length > 0) {
      for (const farm of enemyFarms) aftermath.push(farmMarker(farm))
      farms = farms.filter((farm) => !enemyFarms.some((item) => item.id === farm.id))
    }

    const enemyCitySites = constructions.filter(
      (order) =>
        order.territoryId === territoryId &&
        order.owner !== allyOwner &&
        order.kind === 'city',
    )
    if (allyCount >= 1 && enemyCitySites.length > 0) {
      for (const order of enemyCitySites) aftermath.push(constructionMarker(order))
      constructions = constructions.filter((order) => !enemyCitySites.some((item) => item.id === order.id))
    }

    const otherEnemySites = constructions.filter(
      (order) =>
        order.territoryId === territoryId &&
        order.owner !== allyOwner &&
        order.kind !== 'soldier' &&
        order.kind !== 'city',
    )
    if (allyCount >= 1 && otherEnemySites.length > 0) {
      for (const order of otherEnemySites) aftermath.push(constructionMarker(order))
      constructions = constructions.filter((order) => !otherEnemySites.some((item) => item.id === order.id))
    }

    const enemyCities = cities.filter((city) => city.territoryId === territoryId && city.owner !== allyOwner)
    if (allyCount >= 2 && enemyCities.length > 0) {
      for (const city of enemyCities) aftermath.push(cityMarker(city))
      cities = cities.filter((city) => !enemyCities.some((item) => item.id === city.id))
    }
  }

  return { soldiers, colombs, cities, farms, constructions, aftermath }
}
