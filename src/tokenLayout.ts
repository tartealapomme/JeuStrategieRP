import type { City, Colomb, ConstructionOrder, Farm, Soldier, Territory } from './gameTypes'
import { TOKEN_RADIUS_RATIO } from './gameTypes'

export type Point = { x: number; y: number }

export type TokenEntityRef = { key: string; kind: 'city' | 'farm' | 'soldier' | 'colomb' | 'construction'; priority: number; layoutSeed?: number }

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function centerOf(points: Point[]) {
  const total = points.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), { x: 0, y: 0 })
  return { x: total.x / points.length, y: total.y / points.length }
}

function nearestPointOnSegment(point: Point, a: Point, b: Point) {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const apx = point.x - a.x
  const apy = point.y - a.y
  const ab2 = abx * abx + aby * aby
  if (ab2 === 0) return a
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / ab2))
  return { x: a.x + abx * t, y: a.y + aby * t }
}

function pointInPolygon(point: Point, polygon: Point[]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x
    const yi = polygon[i].y
    const xj = polygon[j].x
    const yj = polygon[j].y
    const intersect = yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi || 1e-9) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function minDistanceToPolygonEdges(point: Point, polygon: Point[]) {
  let minDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    minDistance = Math.min(minDistance, distance(point, nearestPointOnSegment(point, a, b)))
  }
  return minDistance
}

function nearestPointInsidePolygon(point: Point, polygon: Point[]) {
  if (pointInPolygon(point, polygon)) return point
  let best = polygon[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    const projected = nearestPointOnSegment(point, a, b)
    const dist = distance(point, projected)
    if (dist < bestDistance) {
      bestDistance = dist
      best = projected
    }
  }
  return best
}

export function territoryInteriorPoint(polygon: Point[]) {
  const centroid = centerOf(polygon)
  if (pointInPolygon(centroid, polygon) && minDistanceToPolygonEdges(centroid, polygon) > 2) {
    return centroid
  }
  let best = polygon[0]
  let bestClearance = -1
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    for (let step = 1; step <= 3; step += 1) {
      const t = step / 4
      const edgePoint = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      const candidate = {
        x: edgePoint.x + (centroid.x - edgePoint.x) * 0.45,
        y: edgePoint.y + (centroid.y - edgePoint.y) * 0.45,
      }
      if (!pointInPolygon(candidate, polygon)) continue
      const clearance = minDistanceToPolygonEdges(candidate, polygon)
      if (clearance > bestClearance) {
        bestClearance = clearance
        best = candidate
      }
    }
  }
  return best
}

export function constrainPointInsideTerritory(point: Point, polygon: Point[], margin: number) {
  if (polygon.length < 3) return point
  const interior = territoryInteriorPoint(polygon)
  let candidate = pointInPolygon(point, polygon) ? { ...point } : nearestPointInsidePolygon(point, polygon)
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (pointInPolygon(candidate, polygon) && minDistanceToPolygonEdges(candidate, polygon) >= margin) {
      return candidate
    }
    candidate = {
      x: candidate.x + (interior.x - candidate.x) * 0.22,
      y: candidate.y + (interior.y - candidate.y) * 0.22,
    }
  }
  if (pointInPolygon(interior, polygon)) return interior
  return nearestPointInsidePolygon(interior, polygon)
}

export function minTokenSeparation(tokenSize: number) {
  return tokenSize * TOKEN_RADIUS_RATIO * 2.2
}

export function listTokenEntitiesOnTerritory(
  territoryId: string,
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
  soldiers: Soldier[],
  colombs: Colomb[],
): TokenEntityRef[] {
  const entities: TokenEntityRef[] = []
  cities
    .filter((city) => city.territoryId === territoryId)
    .forEach((city) => entities.push({ key: `city:${city.id}`, kind: 'city', priority: 0 }))
  farms
    .filter((farm) => farm.territoryId === territoryId)
    .forEach((farm) => entities.push({ key: `farm:${farm.id}`, kind: 'farm', priority: 1, layoutSeed: farm.layoutSeed }))
  constructions
    .filter((order) => order.territoryId === territoryId)
    .forEach((order) => entities.push({ key: `construction:${order.id}`, kind: 'construction', priority: 2 }))
  soldiers
    .filter((soldier) => soldier.territoryId === territoryId)
    .forEach((soldier) => entities.push({ key: `soldier:${soldier.id}`, kind: 'soldier', priority: 3 }))
  colombs
    .filter((colomb) => colomb.territoryId === territoryId)
    .forEach((colomb) => entities.push({ key: `colomb:${colomb.id}`, kind: 'colomb', priority: 4 }))
  return entities.sort((a, b) => a.priority - b.priority || a.key.localeCompare(b.key))
}

function fallbackTokenPosition(
  territory: Territory,
  interior: Point,
  entityIndex: number,
  entity: TokenEntityRef,
  margin: number,
) {
  const seedAngle = (entity.layoutSeed ?? entityIndex * 0.41) * Math.PI * 2
  const angle = seedAngle + (entityIndex * Math.PI * 2) / Math.max(entitiesCountHint(entityIndex), 1)
  const radius = Math.max(margin * 0.35, 1.2)
  return constrainPointInsideTerritory(
    { x: interior.x + Math.cos(angle) * radius, y: interior.y + Math.sin(angle) * radius },
    territory.points,
    margin,
  )
}

function entitiesCountHint(entityIndex: number) {
  return Math.max(4, entityIndex + 1)
}

export function placeTokensWithoutOverlap(
  territory: Territory,
  entities: TokenEntityRef[],
  spread: number,
  margin: number,
  minSeparation: number,
): Map<string, Point> {
  if (entities.length === 0) return new Map()
  const interior = territoryInteriorPoint(territory.points)
  const clearance = minDistanceToPolygonEdges(interior, territory.points) - margin
  const positions = new Map<string, Point>()

  for (let entityIndex = 0; entityIndex < entities.length; entityIndex += 1) {
    const entity = entities[entityIndex]
    const placed = [...positions.values()]
    const seedAngle = (entity.layoutSeed ?? 0) * Math.PI * 2
    const baseAngle = (Math.PI * 2 * entityIndex) / Math.max(entities.length, 1) - Math.PI / 2 + seedAngle
    let chosen: Point | null = null
    let chosenScore = -1
    let bestOverlapCandidate: Point | null = null
    let bestOverlapScore = -1

    for (let ring = 0; ring < 10; ring += 1) {
      const radius = Math.max(margin, Math.min(clearance * 0.72, spread * (0.32 + ring * 0.16)))
      for (let step = 0; step < 16; step += 1) {
        const angle = baseAngle + (step * Math.PI * 2) / 16
        const candidate = constrainPointInsideTerritory(
          { x: interior.x + Math.cos(angle) * radius, y: interior.y + Math.sin(angle) * radius },
          territory.points,
          margin,
        )
        const nearest = placed.reduce((min, point) => Math.min(min, distance(point, candidate)), Number.POSITIVE_INFINITY)
        if (nearest >= minSeparation - 0.05) {
          if (nearest > chosenScore) {
            chosenScore = nearest
            chosen = candidate
          }
        } else if (nearest > bestOverlapScore) {
          bestOverlapScore = nearest
          bestOverlapCandidate = candidate
        }
      }
      if (chosen) break
    }

    const point =
      chosen ??
      bestOverlapCandidate ??
      fallbackTokenPosition(territory, interior, entityIndex, entity, margin)
    positions.set(entity.key, point)
  }

  return positions
}

export function buildTokenPositionMap(
  territories: Territory[],
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
  soldiers: Soldier[],
  colombs: Colomb[],
  tokenSize: number,
  spread: number,
  margin: number,
): Map<string, Point> {
  const minSeparation = minTokenSeparation(tokenSize)
  const map = new Map<string, Point>()
  for (const territory of territories) {
    const entities = listTokenEntitiesOnTerritory(territory.id, cities, farms, constructions, soldiers, colombs)
    const layout = placeTokensWithoutOverlap(territory, entities, spread, margin, minSeparation)
    layout.forEach((point, key) => map.set(key, point))
  }
  return map
}

export function buildKeyedPositionMap(
  territories: Territory[],
  keysByTerritory: Map<string, TokenEntityRef[]>,
  tokenSize: number,
  spread: number,
  margin: number,
): Map<string, Point> {
  const minSeparation = minTokenSeparation(tokenSize)
  const map = new Map<string, Point>()
  for (const territory of territories) {
    const entities = keysByTerritory.get(territory.id)
    if (!entities?.length) continue
    const layout = placeTokensWithoutOverlap(territory, entities, spread, margin, minSeparation)
    layout.forEach((point, key) => map.set(key, point))
  }
  return map
}

export function canPlaceEntityOnTerritory(
  territory: Territory,
  cities: City[],
  farms: Farm[],
  constructions: ConstructionOrder[],
  soldiers: Soldier[],
  colombs: Colomb[],
  pending: TokenEntityRef,
) {
  const entities = listTokenEntitiesOnTerritory(territory.id, cities, farms, constructions, soldiers, colombs)
  return !entities.some((entity) => entity.key === pending.key)
}
