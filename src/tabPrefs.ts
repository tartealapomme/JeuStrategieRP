import type { Role } from './gameTypes'

const ROLE_KEY = 'jeustrategie-role'
const PLAYER_KEY = 'jeustrategie-player'
const LAST_GAME_KEY = 'jeustrategie-last-game'

export function readLastGameId() {
  return window.sessionStorage.getItem(LAST_GAME_KEY)
}

export function persistLastGameId(gameId: string | null) {
  if (gameId) window.sessionStorage.setItem(LAST_GAME_KEY, gameId)
  else window.sessionStorage.removeItem(LAST_GAME_KEY)
}

export function readTabPrefs() {
  const params = new URLSearchParams(window.location.search)
  const roleParam = params.get('role')
  const playerParam = params.get('player')
  const storedRole = window.sessionStorage.getItem(ROLE_KEY)
  const storedPlayer = Number(window.sessionStorage.getItem(PLAYER_KEY) ?? '1')

  let role: Role = 'admin'
  if (roleParam === 'player' || roleParam === 'admin') role = roleParam
  else if (storedRole === 'player' || storedRole === 'admin') role = storedRole

  let player = Number.isFinite(storedPlayer) && storedPlayer >= 1 ? storedPlayer : 1
  if (playerParam) {
    const parsed = Number(playerParam)
    if (Number.isFinite(parsed) && parsed >= 1) player = parsed
  }

  return { role, player }
}

export function persistTabRole(role: Role) {
  window.sessionStorage.setItem(ROLE_KEY, role)
}

export function persistTabPlayer(player: number) {
  window.sessionStorage.setItem(PLAYER_KEY, String(player))
}
