import type { City, ConstructionOrder, Farm, PendingBuildOrder, PlayerOrderBatch, Role, Territory } from './gameTypes'
import { BUILD_COSTS, cityResourcesAfterReservations, type ResourceReservation } from './gameOrders'

export const MAX_BUILDINGS_PER_DOMAIN = 3

type Point = { x: number; y: number }

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function centerOf(points: Point[]) {
  const total = points.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), { x: 0, y: 0 })
  return { x: total.x / points.length, y: total.y / points.length }
}

function sortCitiesByDistanceFromDomain(
  owner: number,
  domainId: string,
  cities: City[],
  territoryById: Record<string, Territory>,
) {
  const domain = territoryById[domainId]
  if (!domain) return []
  const domainCenter = centerOf(domain.points)
  return cities
    .filter((city) => city.owner === owner)
    .map((city) => {
      const cityTerritory = territoryById[city.territoryId]
      const cityCenter = cityTerritory ? centerOf(cityTerritory.points) : domainCenter
      return { city, distance: distance(domainCenter, cityCenter) }
    })
    .sort((a, b) => a.distance - b.distance)
    .map((item) => item.city)
}

export function countBuildingsOnDomain(territoryId: string, cities: City[], farms: Farm[]) {
  const citiesCount = cities.filter((city) => city.territoryId === territoryId).length
  const farmsCount = farms.filter((farm) => farm.territoryId === territoryId).length
  return citiesCount + farmsCount
}

function isBuildingConstructionKind(kind: ConstructionOrder['kind']) {
  return kind === 'farm' || kind === 'colomb' || kind === 'city'
}

function isBuildingPendingKind(kind: PendingBuildOrder['kind']) {
  return kind === 'farm' || kind === 'colomb'
}

export function domainBuildingSlotsUsed(
  territoryId: string,
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
  orders: PlayerOrderBatch,
) {
  const pendingSites = orders.builds.filter(
    (order) => order.territoryId === territoryId && isBuildingPendingKind(order.kind),
  ).length
  const pendingCities = orders.foundCities.filter((order) => order.territoryId === territoryId).length
  const activeSites = constructions.filter(
    (order) => order.territoryId === territoryId && isBuildingConstructionKind(order.kind),
  ).length
  return countBuildingsOnDomain(territoryId, cities, farms) + pendingSites + pendingCities + activeSites
}

export function findFarmPayingCity(
  player: number,
  domainId: string,
  cities: City[],
  territoryById: Record<string, Territory>,
  reservations: Map<string, ResourceReservation>,
) {
  return (
    sortCitiesByDistanceFromDomain(player, domainId, cities, territoryById).find(
      (city) => cityResourcesAfterReservations(city, reservations).gold >= BUILD_COSTS.farmGold,
    ) ?? null
  )
}

export function hasDraftOrders(batch: PlayerOrderBatch) {
  return (
    batch.builds.length > 0 ||
    batch.moves.length > 0 ||
    batch.colombMoves.length > 0 ||
    batch.foundCities.length > 0
  )
}

export function currentPlayerFromTurnIndex(turnIndex: number) {
  return turnIndex + 1
}

export function canPlayerIssueOrders(
  gameStarted: boolean,
  playerCount: number,
  playersSubmittedCount: number,
  player: number,
  currentPlayer: number,
  playersSubmitted: ReadonlySet<number>,
): boolean {
  if (!gameStarted) return false
  if (playersSubmittedCount >= playerCount) return false
  if (playersSubmitted.has(player)) return false
  return player === currentPlayer
}

export function shouldPreserveLocalDraft(
  viewerPlayer: number,
  currentPlayer: number,
  playersSubmitted: ReadonlySet<number>,
  draft: PlayerOrderBatch,
) {
  if (!hasDraftOrders(draft)) return false
  if (playersSubmitted.has(viewerPlayer)) return false
  if (viewerPlayer !== currentPlayer) return false
  return true
}

export function viewerPlayerForOrders(role: Role, activePlayer: number, currentPlayer: number) {
  return role === 'player' ? activePlayer : currentPlayer
}
