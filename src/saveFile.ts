import type {
  AftermathMarker,
  City,
  Colomb,
  ConstructionOrder,
  Farm,
  IconLibrary,
  PlayerFogMemory,
  PlayerOrderBatch,
  PendingBuildOrder,
  PendingColombMoveOrder,
  PendingFoundCityOrder,
  PendingMoveOrder,
  SaveFile,
  Soldier,
  Territory,
  TokenPositionOverrides,
} from './gameTypes'

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

function asFiniteNumber(value: unknown, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asString(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function asBoolean(value: unknown, fallback = false) {
  return typeof value === 'boolean' ? value : fallback
}

export function parseSaveFile(raw: unknown, fallbackIcons: IconLibrary): SaveFile | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>
  if (!Array.isArray(data.territories)) return null

  const icons = (data.icons as IconLibrary | undefined) ?? fallbackIcons
  const cities = asArray<City>(data.cities)
  const hasGameState = data.saveVersion === 2 || data.gameStarted === true || cities.length > 0

  return {
    saveVersion: 2,
    gameMode: data.gameMode === 'admin_controlled' ? 'admin_controlled' : 'classic',
    width: typeof data.width === 'number' ? data.width : 1000,
    height: typeof data.height === 'number' ? data.height : 650,
    backgroundImage: typeof data.backgroundImage === 'string' ? data.backgroundImage : null,
    territories: data.territories as Territory[],
    icons,
    password: typeof data.password === 'string' ? data.password : null,
    gameStarted: hasGameState ? Boolean(data.gameStarted) : false,
    playerCount: typeof data.playerCount === 'number' ? data.playerCount : 2,
    turnNumber: typeof data.turnNumber === 'number' ? data.turnNumber : 1,
    turnIndex: typeof data.turnIndex === 'number' ? data.turnIndex : 0,
    cities: hasGameState ? cities : [],
    soldiers: hasGameState ? asArray<Soldier>(data.soldiers) : [],
    farms: hasGameState ? asArray<Farm>(data.farms) : [],
    colombs: hasGameState ? asArray<Colomb>(data.colombs) : [],
    constructions: hasGameState ? asArray<ConstructionOrder>(data.constructions) : [],
    battleAftermath: hasGameState ? asArray<AftermathMarker>(data.battleAftermath) : [],
    fogMemoryByPlayer:
      hasGameState && data.fogMemoryByPlayer && typeof data.fogMemoryByPlayer === 'object'
        ? (data.fogMemoryByPlayer as Record<string, PlayerFogMemory>)
        : {},
    movedSoldiers: hasGameState ? asArray<string>(data.movedSoldiers) : [],
    playersSubmitted: hasGameState ? asArray<number>(data.playersSubmitted) : [],
    pendingOrdersByPlayer:
      hasGameState && data.pendingOrdersByPlayer && typeof data.pendingOrdersByPlayer === 'object'
        ? (data.pendingOrdersByPlayer as Record<string, PlayerOrderBatch>)
        : {},
    tokenPositionOverrides:
      hasGameState && data.tokenPositionOverrides && typeof data.tokenPositionOverrides === 'object'
        ? (data.tokenPositionOverrides as TokenPositionOverrides)
        : {},
    selectedSoldierIconId: typeof data.selectedSoldierIconId === 'string' ? data.selectedSoldierIconId : 'soldier-default',
    selectedCityIconId: typeof data.selectedCityIconId === 'string' ? data.selectedCityIconId : 'city-default',
    selectedColombIconId: typeof data.selectedColombIconId === 'string' ? data.selectedColombIconId : 'colomb-default',
    gameLaunchName: typeof data.gameLaunchName === 'string' ? data.gameLaunchName : 'Partie importée',
  }
}

export function sanitizeLoadedSaveFile(save: SaveFile): SaveFile {
  const seenTerritoryIds = new Set<string>()
  const territories: Territory[] = []
  for (const territory of asArray<Territory>(save.territories)) {
    const id = asString(territory?.id).trim()
    if (!id || seenTerritoryIds.has(id)) continue
    const points = asArray<{ x: unknown; y: unknown }>(territory?.points)
      .map((point) => ({ x: asFiniteNumber(point?.x), y: asFiniteNumber(point?.y) }))
      .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    if (points.length < 3) continue
    seenTerritoryIds.add(id)
    territories.push({
      id,
      name: asString(territory?.name).trim() || undefined,
      points,
      neighbors: asArray<string>(territory?.neighbors).filter((neighborId) => typeof neighborId === 'string' && neighborId !== id),
      spawn: asBoolean(territory?.spawn),
    })
  }

  const territoryIdSet = new Set(territories.map((territory) => territory.id))
  const cityById = new Set<string>()
  const soldierById = new Set<string>()
  const colombById = new Set<string>()

  const cities = asArray<City>(save.cities).filter((city) => {
    if (!city || typeof city.id !== 'string' || city.id.trim().length === 0) return false
    if (!territoryIdSet.has(city.territoryId)) return false
    if (cityById.has(city.id)) return false
    cityById.add(city.id)
    return true
  })

  const soldiers = asArray<Soldier>(save.soldiers).filter((soldier) => {
    if (!soldier || typeof soldier.id !== 'string' || soldier.id.trim().length === 0) return false
    if (!territoryIdSet.has(soldier.territoryId)) return false
    if (soldierById.has(soldier.id)) return false
    soldierById.add(soldier.id)
    return true
  })

  const farms = asArray<Farm>(save.farms).filter((farm) => farm && typeof farm.id === 'string' && territoryIdSet.has(farm.territoryId))

  const colombs = asArray<Colomb>(save.colombs).filter((colomb) => {
    if (!colomb || typeof colomb.id !== 'string' || colomb.id.trim().length === 0) return false
    if (!territoryIdSet.has(colomb.territoryId)) return false
    if (colombById.has(colomb.id)) return false
    colombById.add(colomb.id)
    return true
  })

  const constructions = asArray<ConstructionOrder>(save.constructions).filter(
    (order) => order && typeof order.id === 'string' && territoryIdSet.has(order.territoryId) && cityById.has(order.sourceCityId),
  )

  const battleAftermath = asArray<AftermathMarker>(save.battleAftermath).filter(
    (marker) => marker && typeof marker.id === 'string' && territoryIdSet.has(marker.territoryId),
  )

  const fogMemoryByPlayer: Record<string, PlayerFogMemory> = {}
  if (save.fogMemoryByPlayer && typeof save.fogMemoryByPlayer === 'object') {
    for (const [playerKey, memory] of Object.entries(save.fogMemoryByPlayer)) {
      if (!memory || typeof memory !== 'object') continue
      const cleaned: PlayerFogMemory = {}
      for (const [territoryId, intel] of Object.entries(memory)) {
        if (!territoryIdSet.has(territoryId)) continue
        if (!intel || typeof intel !== 'object') continue
        cleaned[territoryId] = intel
      }
      fogMemoryByPlayer[playerKey] = cleaned
    }
  }

  const pendingOrdersByPlayer: Record<string, PlayerOrderBatch> = {}
  if (save.pendingOrdersByPlayer && typeof save.pendingOrdersByPlayer === 'object') {
    for (const [playerKey, batch] of Object.entries(save.pendingOrdersByPlayer)) {
      const source = batch as Partial<PlayerOrderBatch> | undefined
      pendingOrdersByPlayer[playerKey] = {
        builds: asArray<PendingBuildOrder>(source?.builds).filter(
          (build) =>
            build &&
            typeof build.id === 'string' &&
            territoryIdSet.has(build.territoryId) &&
            cityById.has(build.sourceCityId),
        ),
        moves: asArray<PendingMoveOrder>(source?.moves).filter(
          (move) =>
            move &&
            typeof move.id === 'string' &&
            territoryIdSet.has(move.targetTerritoryId) &&
            soldierById.has(move.soldierId),
        ),
        colombMoves: asArray<PendingColombMoveOrder>(source?.colombMoves).filter(
          (move) =>
            move &&
            typeof move.id === 'string' &&
            territoryIdSet.has(move.targetTerritoryId) &&
            colombById.has(move.colombId),
        ),
        foundCities: asArray<PendingFoundCityOrder>(source?.foundCities).filter(
          (order) =>
            order &&
            typeof order.id === 'string' &&
            territoryIdSet.has(order.territoryId) &&
            colombById.has(order.colombId),
        ),
      }
    }
  }

  const movedSoldiers = asArray<string>(save.movedSoldiers).filter((id) => soldierById.has(id))
  const playersSubmitted = asArray<number>(save.playersSubmitted).filter((value) => Number.isFinite(value))

  return {
    ...save,
    territories,
    cities,
    soldiers,
    farms,
    colombs,
    constructions,
    battleAftermath,
    fogMemoryByPlayer,
    movedSoldiers,
    playersSubmitted,
    pendingOrdersByPlayer,
    tokenPositionOverrides:
      save.tokenPositionOverrides && typeof save.tokenPositionOverrides === 'object' ? save.tokenPositionOverrides : {},
  }
}

export function emptyGameFields(icons: IconLibrary): Pick<
  SaveFile,
  | 'gameMode'
  | 'password'
  | 'gameStarted'
  | 'playerCount'
  | 'turnNumber'
  | 'turnIndex'
  | 'cities'
  | 'soldiers'
  | 'farms'
  | 'colombs'
  | 'constructions'
  | 'battleAftermath'
  | 'fogMemoryByPlayer'
  | 'movedSoldiers'
  | 'selectedSoldierIconId'
  | 'selectedCityIconId'
  | 'selectedColombIconId'
  | 'gameLaunchName'
> {
  return {
    gameMode: 'classic',
    password: null,
    gameStarted: false,
    playerCount: 2,
    turnNumber: 1,
    turnIndex: 0,
    cities: [],
    soldiers: [],
    farms: [],
    colombs: [],
    constructions: [],
    battleAftermath: [],
    fogMemoryByPlayer: {},
    movedSoldiers: [],
    selectedSoldierIconId: icons.soldier[0]?.id ?? 'soldier-default',
    selectedCityIconId: icons.city[0]?.id ?? 'city-default',
    selectedColombIconId: icons.colomb[0]?.id ?? 'colomb-default',
    gameLaunchName: 'Partie 1',
  }
}
