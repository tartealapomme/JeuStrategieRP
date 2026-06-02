import type { GameSnapshot } from './gameTypes'

export type GameListing = {
  id: string
  name: string
  playerCount: number
  turnNumber: number
  turnIndex: number
  requiresPassword: boolean
  gameStarted: boolean
  createdAt: number
  version: number
}

export type GameSessionResponse = {
  gameId: string | null
  active: boolean
  requiresPassword: boolean
  version: number
  snapshot: GameSnapshot | null
}

export async function fetchAvailableGames(): Promise<GameListing[]> {
  const response = await fetch('/api/games')
  if (!response.ok) throw new Error('games_unavailable')
  const body = (await response.json()) as { games: GameListing[] }
  return body.games ?? []
}

export async function fetchGameSession(gameId?: string | null): Promise<GameSessionResponse> {
  const response = await fetch(gameId ? `/api/games/${gameId}` : '/api/game')
  if (!response.ok) throw new Error('session_unavailable')
  return response.json() as Promise<GameSessionResponse>
}

export type GameVersionResponse = {
  gameId: string
  version: number
  gameStarted: boolean
}

export async function fetchGameVersion(gameId: string): Promise<GameVersionResponse> {
  const response = await fetch(`/api/games/${gameId}/version`)
  if (!response.ok) throw new Error('version_unavailable')
  return response.json() as Promise<GameVersionResponse>
}

export async function launchGameSession(
  name: string,
  password: string | null,
  snapshot: GameSnapshot,
): Promise<GameSessionResponse> {
  const response = await fetch('/api/games/launch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password, snapshot }),
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error ?? 'launch_failed')
  }
  return response.json() as Promise<GameSessionResponse>
}

export async function joinGameSession(gameId: string, password: string | null): Promise<GameSessionResponse> {
  const response = await fetch(`/api/games/${gameId}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error ?? 'join_failed')
  }
  return response.json() as Promise<GameSessionResponse>
}

export type SaveGameResult = GameSessionResponse & { conflict: boolean }

export async function saveGameSession(
  gameId: string,
  snapshot: Partial<GameSnapshot>,
  version: number,
): Promise<SaveGameResult> {
  const response = await fetch(`/api/games/${gameId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ snapshot, version }),
  })
  const body = (await response.json()) as GameSessionResponse
  if (response.status === 409) {
    return { ...body, conflict: true }
  }
  if (!response.ok) throw new Error('save_failed')
  return { ...body, conflict: false }
}

export async function deleteGameSession(gameId: string): Promise<void> {
  const response = await fetch(`/api/games/${gameId}`, { method: 'DELETE' })
  if (!response.ok && response.status !== 404) throw new Error('delete_failed')
}

export async function endGameSession(gameId: string): Promise<void> {
  const response = await fetch(`/api/games/${gameId}/end`, { method: 'POST' })
  if (!response.ok && response.status !== 404) throw new Error('end_failed')
}

export type GameSavePayload = Partial<GameSnapshot>

export async function logPerfMetric(label: string, durationMs: number, details?: Record<string, unknown>): Promise<void> {
  const response = await fetch('/api/perf-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, durationMs, details }),
  })
  if (!response.ok) throw new Error('perf_log_failed')
}

export function buildGameSavePayload(snapshot: GameSnapshot, includeBoard: boolean): GameSavePayload {
  if (includeBoard) return snapshot
  return {
    gameMode: snapshot.gameMode,
    password: snapshot.password,
    gameStarted: snapshot.gameStarted,
    playerCount: snapshot.playerCount,
    turnNumber: snapshot.turnNumber,
    turnIndex: snapshot.turnIndex,
    cities: snapshot.cities,
    soldiers: snapshot.soldiers,
    farms: snapshot.farms,
    colombs: snapshot.colombs,
    constructions: snapshot.constructions,
    battleAftermath: snapshot.battleAftermath ?? [],
    fogMemoryByPlayer: snapshot.fogMemoryByPlayer ?? {},
    movedSoldiers: snapshot.movedSoldiers,
    playersSubmitted: snapshot.playersSubmitted,
    pendingOrdersByPlayer: snapshot.pendingOrdersByPlayer,
    tokenPositionOverrides: snapshot.tokenPositionOverrides,
    selectedSoldierIconId: snapshot.selectedSoldierIconId,
    selectedCityIconId: snapshot.selectedCityIconId,
    selectedColombIconId: snapshot.selectedColombIconId,
  }
}
