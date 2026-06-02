export type Point = { x: number; y: number }
export type Role = 'admin' | 'player'
export type GameMode = 'classic' | 'admin_controlled'

export type Territory = {
  id: string
  name?: string
  points: Point[]
  neighbors: string[]
  spawn: boolean
}

export type IconAsset = {
  id: string
  label: string
  dataUrl: string
}

export type IconLibrary = {
  soldier: IconAsset[]
  city: IconAsset[]
  colomb: IconAsset[]
}

export type City = {
  id: string
  owner: number
  territoryId: string
  iconId: string
  gold: number
  grain: number
}

export type Soldier = {
  id: string
  owner: number
  territoryId: string
  iconId: string
  carriedGold: number
  carriedGrain: number
}

export type Farm = {
  id: string
  owner: number
  territoryId: string
  layoutSeed?: number
}

export type Colomb = {
  id: string
  owner: number
  territoryId: string
  iconId: string
}

export type PendingBuildOrder = {
  id: string
  owner: number
  kind: ConstructionKind
  territoryId: string
  sourceCityId: string
  iconId: string
}

export type PendingMoveOrder = {
  id: string
  soldierId: string
  targetTerritoryId: string
  attack: boolean
}

export type PendingColombMoveOrder = {
  id: string
  colombId: string
  targetTerritoryId: string
}

export type PendingFoundCityOrder = {
  id: string
  owner: number
  colombId: string
  territoryId: string
  cityIconId: string
}

export type PlayerOrderBatch = {
  builds: PendingBuildOrder[]
  moves: PendingMoveOrder[]
  colombMoves: PendingColombMoveOrder[]
  foundCities: PendingFoundCityOrder[]
}

export type ConstructionKind = 'soldier' | 'farm' | 'colomb' | 'city'

export type AftermathMarkerKind = 'soldier' | 'colomb' | 'city' | 'farm' | 'construction'

export type FogMemoryIntel = {
  territoryOwner: number | null
  city?: { owner: number; iconId: string }
  farm?: { owner: number }
  cityConstruction?: { owner: number; iconId: string }
}

export type PlayerFogMemory = Record<string, FogMemoryIntel>

export type AftermathMarker = {
  id: string
  kind: AftermathMarkerKind
  territoryId: string
  owner: number
  iconId?: string
  constructionKind?: ConstructionKind
  layoutSeed?: number
}

export type ConstructionOrder = {
  id: string
  owner: number
  kind: ConstructionKind
  territoryId: string
  sourceCityId: string
  turnsLeft: number
  iconId: string
}

export type DragToken = {
  kind: 'city' | 'soldier' | 'farm' | 'colomb'
  id: string
}

export type BoardData = {
  width: number
  height: number
  backgroundImage: string | null
  territories: Territory[]
  icons: IconLibrary
}

export type SaveFile = BoardData & {
  saveVersion: 2
  gameMode: GameMode
  password: string | null
  gameStarted: boolean
  playerCount: number
  turnNumber: number
  turnIndex: number
  cities: City[]
  soldiers: Soldier[]
  farms: Farm[]
  colombs: Colomb[]
  constructions: ConstructionOrder[]
  battleAftermath: AftermathMarker[]
  fogMemoryByPlayer: Record<string, PlayerFogMemory>
  movedSoldiers: string[]
  playersSubmitted: number[]
  pendingOrdersByPlayer: Record<string, PlayerOrderBatch>
  tokenPositionOverrides: TokenPositionOverrides
  selectedSoldierIconId: string
  selectedCityIconId: string
  selectedColombIconId: string
  gameLaunchName: string
}

export type TokenPositionOverrides = Record<string, Point>

export type GameSnapshot = {
  gameMode: GameMode
  password: string | null
  gameStarted: boolean
  playerCount: number
  turnNumber: number
  turnIndex: number
  backgroundImage: string | null
  territories: Territory[]
  icons: IconLibrary
  cities: City[]
  soldiers: Soldier[]
  farms: Farm[]
  colombs: Colomb[]
  constructions: ConstructionOrder[]
  battleAftermath: AftermathMarker[]
  fogMemoryByPlayer: Record<string, PlayerFogMemory>
  movedSoldiers: string[]
  playersSubmitted: number[]
  pendingOrdersByPlayer: Record<string, PlayerOrderBatch>
  tokenPositionOverrides: TokenPositionOverrides
  selectedSoldierIconId: string
  selectedCityIconId: string
  selectedColombIconId: string
}

export const TOKEN_RADIUS_RATIO = 0.62
export const TOKEN_ICON_RATIO = 0.72
