import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildGameSavePayload,
  deleteGameSession,
  endGameSession,
  fetchAvailableGames,
  fetchGameSession,
  joinGameSession,
  launchGameSession,
  fetchGameVersion,
  logPerfMetric,
  saveGameSession,
  type GameListing,
  type GameSessionResponse,
} from './gameSession'
import {
  cityResourcesAfterReservations,
  computeResourceReservations,
  emptyOrderBatch,
  normalizePendingOrdersByPlayer,
  applyConstructionCompletion,
  CITY_FOUND_TURNS,
  pendingBuildToConstruction,
  pendingFoundToConstruction,
  serializePendingOrdersByPlayer,
  tickConstructions,
} from './gameOrders'
import { resolveBattlesAfterMoves, resolveCrossingMoves } from './gameCombat'
import {
  normalizeFogMemoryByPlayer,
  refreshAllPlayersFogMemory,
  serializeFogMemoryByPlayer,
} from './fogMemory'
import { buildUnitCodeMap } from './unitCodes'
import { buildMoveArrow, moveArrowHeadPolygon } from './mapArrows'
import {
  canPlayerIssueOrders,
  currentPlayerFromTurnIndex,
  domainBuildingSlotsUsed,
  findFarmPayingCity,
  MAX_BUILDINGS_PER_DOMAIN,
  shouldPreserveLocalDraft,
  viewerPlayerForOrders,
} from './gameRules'
import { createTabId, GameSyncChannel } from './gameSync'
import { LoadingIndicator, LoadingSpinner } from './LoadingSpinner'
import { parseSaveFile, sanitizeLoadedSaveFile } from './saveFile'
import { MEDIEVAL_TERRITORY_NAMES } from './territoryNames'
import { persistTabPlayer, persistTabRole, persistLastGameId, readLastGameId, readTabPrefs } from './tabPrefs'
import type {
  City,
  Colomb,
  ConstructionKind,
  AftermathMarker,
  ConstructionOrder,
  DragToken,
  Farm,
  GameMode,
  GameSnapshot,
  IconAsset,
  IconLibrary,
  PlayerFogMemory,
  PlayerOrderBatch,
  PendingFoundCityOrder,
  PendingMoveOrder,
  PendingColombMoveOrder,
  PendingBuildOrder,
  Point,
  Role,
  SaveFile,
  Soldier,
  Territory,
  TokenPositionOverrides,
} from './gameTypes'
import { TOKEN_ICON_RATIO, TOKEN_RADIUS_RATIO } from './gameTypes'
import {
  buildKeyedPositionMap,
  buildTokenPositionMap,
  constrainPointInsideTerritory,
  territoryInteriorPoint,
  type TokenEntityRef,
} from './tokenLayout'

const width = 1000
const height = 650
const playerColors = ['#38bdf8', '#f472b6', '#34d399', '#f59e0b', '#c084fc', '#f87171', '#a3e635', '#60a5fa']
const MAX_ROYAUX_OR = 100
const MAX_RESERVE_GRAIN = 100
const SOLDIER_TRAIN_TURNS = 2
const SOLDIER_COST_GRAIN = 3
const FARM_BUILD_TURNS = 4
const FARM_COST_GOLD = 5
const COLOMB_TRAIN_TURNS = 3
const COLOMB_COST_GOLD = 10
const COLOMB_COST_GRAIN = 15

const BORDER_PRECISION = 1
const PERF_ENABLED = false

function keyOf(point: Point) {
  return `${Math.round(point.x)}:${Math.round(point.y)}`
}

function quantKeyOf(point: Point, precision = BORDER_PRECISION) {
  const q = (value: number) => Math.round(value / precision) * precision
  return `${q(point.x)}:${q(point.y)}`
}

function edgeKey(a: Point, b: Point) {
  const aKey = keyOf(a)
  const bKey = keyOf(b)
  return aKey < bKey ? `${aKey}|${bKey}` : `${bKey}|${aKey}`
}

function fuzzyEdgeKey(a: Point, b: Point, precision = BORDER_PRECISION) {
  const aKey = quantKeyOf(a, precision)
  const bKey = quantKeyOf(b, precision)
  return aKey < bKey ? `${aKey}|${bKey}` : `${bKey}|${aKey}`
}

type BoundaryAnchor = {
  territoryId: string
  edgeIndex: number
  vertexIndex: number
  t: number
  onVertex: boolean
  point: Point
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function dedupePoints(points: Point[]) {
  const dedup: Point[] = []
  for (const point of points) {
    const previous = dedup[dedup.length - 1]
    if (!previous || quantKeyOf(previous) !== quantKeyOf(point)) dedup.push(point)
  }
  return dedup
}

function resolveBoundaryAnchor(territory: Territory, point: Point, vertexThreshold: number, edgeThreshold: number): BoundaryAnchor | null {
  let bestVertex = -1
  let bestVertexDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < territory.points.length; i += 1) {
    const d = distance(point, territory.points[i])
    if (d < vertexThreshold && d < bestVertexDistance) {
      bestVertexDistance = d
      bestVertex = i
    }
  }
  if (bestVertex >= 0) {
    return {
      territoryId: territory.id,
      edgeIndex: bestVertex,
      vertexIndex: bestVertex,
      t: 0,
      onVertex: true,
      point: { ...territory.points[bestVertex] },
    }
  }

  let bestEdge = -1
  let bestProjection = point
  let bestEdgeDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < territory.points.length; i += 1) {
    const a = territory.points[i]
    const b = territory.points[(i + 1) % territory.points.length]
    const projected = nearestPointOnSegment(point, a, b)
    const d = distance(point, projected)
    if (d < edgeThreshold && d < bestEdgeDistance) {
      bestEdgeDistance = d
      bestEdge = i
      bestProjection = projected
    }
  }

  if (bestEdge < 0) return null

  const a = territory.points[bestEdge]
  const b = territory.points[(bestEdge + 1) % territory.points.length]
  const abLen = distance(a, b) || 1
  const t = distance(a, bestProjection) / abLen
  const vertexIndex = t <= 0.5 ? bestEdge : (bestEdge + 1) % territory.points.length

  return {
    territoryId: territory.id,
    edgeIndex: bestEdge,
    vertexIndex,
    t,
    onVertex: false,
    point: bestProjection,
  }
}

function snapToExistingBoundary(point: Point, territories: Territory[], vertexThreshold: number, edgeThreshold: number): BoundaryAnchor | null {
  let best: BoundaryAnchor | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const territory of territories) {
    const anchor = resolveBoundaryAnchor(territory, point, vertexThreshold, edgeThreshold)
    if (!anchor) continue
    const d = distance(point, anchor.point)
    if (d < bestDistance) {
      bestDistance = d
      best = anchor
    }
  }
  return best
}

function allBoundaryAnchors(point: Point, territories: Territory[], vertexThreshold: number, edgeThreshold: number): BoundaryAnchor[] {
  const anchors: BoundaryAnchor[] = []
  for (const territory of territories) {
    const anchor = resolveBoundaryAnchor(territory, point, vertexThreshold, edgeThreshold)
    if (anchor) anchors.push(anchor)
  }
  return anchors
}

function vertexBoundaryAnchor(territory: Territory, vertexIndex: number): BoundaryAnchor {
  return {
    territoryId: territory.id,
    edgeIndex: vertexIndex,
    vertexIndex,
    t: 0,
    onVertex: true,
    point: { ...territory.points[vertexIndex] },
  }
}

function borderChainLength(from: Point, chain: Point[], to: Point) {
  const points = [from, ...chain, to]
  let length = 0
  for (let i = 1; i < points.length; i += 1) length += distance(points[i - 1], points[i])
  return length
}

function chainAcrossSharedBorder(fromAnchor: BoundaryAnchor, toAnchor: BoundaryAnchor, territories: Territory[]): Point[] {
  const territoryA = territories.find((item) => item.id === fromAnchor.territoryId)
  const territoryB = territories.find((item) => item.id === toAnchor.territoryId)
  if (!territoryA || !territoryB) return []
  if (!territoriesSharePartialBorder(territoryA, territoryB)) return []

  const keysB = new Set(territoryB.points.map((point) => quantKeyOf(point)))
  const sharedKeys = territoryA.points.map((point) => quantKeyOf(point)).filter((key) => keysB.has(key))

  let bestChain: Point[] = []
  let bestLength = Number.POSITIVE_INFINITY

  for (const key of sharedKeys) {
    const indexA = territoryA.points.findIndex((point) => quantKeyOf(point) === key)
    const indexB = territoryB.points.findIndex((point) => quantKeyOf(point) === key)
    if (indexA < 0 || indexB < 0) continue
    const bridgeA = vertexBoundaryAnchor(territoryA, indexA)
    const bridgeB = vertexBoundaryAnchor(territoryB, indexB)
    const partA = perimeterVerticesBetweenAnchors(territoryA, fromAnchor, bridgeA)
    const partB = perimeterVerticesBetweenAnchors(territoryB, bridgeB, toAnchor)
    const chain = dedupePoints([...partA, { ...bridgeB.point }, ...partB])
    const chainLength = borderChainLength(fromAnchor.point, chain, toAnchor.point)
    if (chainLength < bestLength) {
      bestLength = chainLength
      bestChain = chain
    }
  }

  return bestChain
}

function perimeterVerticesBetweenAnchors(territory: Territory, from: BoundaryAnchor, to: BoundaryAnchor): Point[] {
  const n = territory.points.length
  if (from.edgeIndex === to.edgeIndex) return []

  const collect = (forward: boolean) => {
    const chain: Point[] = []
    let idx = from.vertexIndex
    for (let step = 0; step < n; step += 1) {
      idx = (idx + (forward ? 1 : -1) + n) % n
      if (idx === to.vertexIndex) break
      chain.push({ ...territory.points[idx] })
    }
    return chain
  }

  const forward = collect(true)
  const backward = collect(false)
  return forward.length <= backward.length ? forward : backward
}

function insertBorderChainBetweenPoints(from: Point, to: Point, territories: Territory[], vertexThreshold: number, edgeThreshold: number): Point[] {
  const fromAnchors = allBoundaryAnchors(from, territories, vertexThreshold, edgeThreshold)
  const toAnchors = allBoundaryAnchors(to, territories, vertexThreshold, edgeThreshold)
  if (fromAnchors.length === 0 || toAnchors.length === 0) return []

  let bestChain: Point[] = []
  let bestLength = Number.POSITIVE_INFINITY

  const consider = (chain: Point[]) => {
    const chainLength = borderChainLength(from, chain, to)
    if (chainLength < bestLength) {
      bestLength = chainLength
      bestChain = chain
    }
  }

  for (const fromAnchor of fromAnchors) {
    for (const toAnchor of toAnchors) {
      if (fromAnchor.territoryId !== toAnchor.territoryId) continue
      const territory = territories.find((item) => item.id === fromAnchor.territoryId)
      if (!territory) continue
      consider(perimeterVerticesBetweenAnchors(territory, fromAnchor, toAnchor))
    }
  }

  if (bestLength < Number.POSITIVE_INFINITY) return bestChain

  for (const fromAnchor of fromAnchors) {
    for (const toAnchor of toAnchors) {
      if (fromAnchor.territoryId === toAnchor.territoryId) continue
      consider(chainAcrossSharedBorder(fromAnchor, toAnchor, territories))
    }
  }

  return bestChain
}

function buildFuzzyEdgeMap(territories: Territory[]) {
  const map = new Map<string, string[]>()
  for (const territory of territories) {
    for (let i = 0; i < territory.points.length; i += 1) {
      const a = territory.points[i]
      const b = territory.points[(i + 1) % territory.points.length]
      const key = fuzzyEdgeKey(a, b)
      const list = map.get(key) ?? []
      if (!list.includes(territory.id)) list.push(territory.id)
      map.set(key, list)
    }
  }
  return map
}

function buildVertexOwnerMap(territories: Territory[]) {
  const map = new Map<string, string[]>()
  for (const territory of territories) {
    for (const point of territory.points) {
      const key = quantKeyOf(point)
      const list = map.get(key) ?? []
      if (!list.includes(territory.id)) list.push(territory.id)
      map.set(key, list)
    }
  }
  return map
}

function linkNeighbors(neighborMap: Map<string, Set<string>>, ids: string[]) {
  if (ids.length < 2) return
  ids.forEach((id) => {
    ids.forEach((other) => {
      if (id === other) return
      neighborMap.get(id)?.add(other)
    })
  })
}

function collectCandidateNeighborIds(
  candidate: Point[],
  edgeMap: Map<string, string[]>,
  vertexOwnerMap: Map<string, string[]>,
) {
  const neighbors = new Set<string>()
  for (let i = 0; i < candidate.length; i += 1) {
    const a = candidate[i]
    const b = candidate[(i + 1) % candidate.length]
    const edgeOwners = edgeMap.get(fuzzyEdgeKey(a, b)) ?? []
    edgeOwners.forEach((id) => neighbors.add(id))
    const vertexOwners = vertexOwnerMap.get(quantKeyOf(a)) ?? []
    vertexOwners.forEach((id) => neighbors.add(id))
  }
  return neighbors
}

function buildFuzzyNeighborMap(territories: Territory[]) {
  const neighborMap = new Map<string, Set<string>>()
  territories.forEach((territory) => neighborMap.set(territory.id, new Set(territory.neighbors)))
  const edgeMap = buildFuzzyEdgeMap(territories)
  for (const ids of edgeMap.values()) {
    linkNeighbors(neighborMap, ids)
  }
  const vertexOwnerMap = buildVertexOwnerMap(territories)
  for (const ids of vertexOwnerMap.values()) {
    linkNeighbors(neighborMap, ids)
  }
  return neighborMap
}

function appendTerritoryWithNeighbors(existing: Territory[], next: Territory, neighborIds: Set<string>) {
  const updated = existing.map((territory) => {
    if (!neighborIds.has(territory.id)) return territory
    const mergedNeighbors = new Set(territory.neighbors)
    mergedNeighbors.add(next.id)
    return { ...territory, neighbors: [...mergedNeighbors].sort() }
  })
  return [...updated, { ...next, neighbors: [...neighborIds].sort() }]
}

function territoriesSharePartialBorder(a: Territory, b: Territory) {
  for (let i = 0; i < a.points.length; i += 1) {
    const a1 = a.points[i]
    const a2 = a.points[(i + 1) % a.points.length]
    for (let j = 0; j < b.points.length; j += 1) {
      const b1 = b.points[j]
      const b2 = b.points[(j + 1) % b.points.length]
      if (fuzzyEdgeKey(a1, a2) === fuzzyEdgeKey(b1, b2)) return true
      const sharedVertices =
        quantKeyOf(a1) === quantKeyOf(b1) ||
        quantKeyOf(a1) === quantKeyOf(b2) ||
        quantKeyOf(a2) === quantKeyOf(b1) ||
        quantKeyOf(a2) === quantKeyOf(b2)
      if (sharedVertices) return true
    }
  }
  return false
}

function computeSeigneurieOwnership(cities: City[], territoryById: Record<string, Territory>, neighborMap: Map<string, Set<string>>) {
  const map = new Map<string, number>()
  for (const city of cities) {
    const anchor = territoryById[city.territoryId]
    if (!anchor) continue
    const neighborIds = [...(neighborMap.get(city.territoryId) ?? new Set<string>())]
    const claims = [city.territoryId, ...neighborIds]
    const uniqueClaims = [...new Set(claims)].filter((id) => territoryById[id])
    for (const territoryId of uniqueClaims) {
      const currentOwner = map.get(territoryId)
      if (territoryId === city.territoryId) {
        map.set(territoryId, city.owner)
        continue
      }
      if (currentOwner === undefined) {
        map.set(territoryId, city.owner)
        continue
      }
      if (currentOwner === city.owner) continue
    }
  }
  return map
}

function quantizePoint(point: Point, precision = BORDER_PRECISION) {
  const q = (value: number) => Math.round(value / precision) * precision
  return { x: q(point.x), y: q(point.y) }
}

function normalizePointOnMap(point: Point, territories: Territory[], vertexThreshold: number, edgeThreshold: number) {
  const anchor = snapToExistingBoundary(point, territories, vertexThreshold, edgeThreshold)
  if (anchor) return anchor.onVertex ? anchor.point : quantizePoint(anchor.point)
  return quantizePoint(point)
}

function expandDraftAlongBoundaries(
  points: Point[],
  territories: Territory[],
  vertexThreshold: number,
  edgeThreshold: number,
) {
  if (points.length < 2) return points
  const expanded: Point[] = [{ ...points[0] }]
  for (let i = 0; i < points.length - 1; i += 1) {
    const chain = insertBorderChainBetweenPoints(points[i], points[i + 1], territories, vertexThreshold, edgeThreshold)
    chain.forEach((vertex) => expanded.push(vertex))
    expanded.push({ ...points[i + 1] })
  }
  return dedupePoints(expanded)
}

function centerOf(points: Point[]) {
  const total = points.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), { x: 0, y: 0 })
  return { x: total.x / points.length, y: total.y / points.length }
}

function territoryLabelPlacement(points: Point[]) {
  const center = centerOf(points)
  const bounds = boundsOf(points)
  const maxWidth = Math.max(12, (bounds.maxX - bounds.minX) * 0.55)
  const maxHeight = Math.max(10, (bounds.maxY - bounds.minY) * 0.38)
  return { x: center.x, y: center.y, maxWidth, maxHeight }
}

function territoryLabelAnchorCandidates(points: Point[]) {
  const center = centerOf(points)
  const interior = territoryInteriorPoint(points)
  const bounds = boundsOf(points)
  const dx = Math.max(4, (bounds.maxX - bounds.minX) * 0.12)
  const dy = Math.max(4, (bounds.maxY - bounds.minY) * 0.12)
  const candidates: Point[] = [
    interior,
    center,
    { x: center.x, y: center.y - dy },
    { x: center.x, y: center.y + dy },
    { x: center.x - dx, y: center.y },
    { x: center.x + dx, y: center.y },
    { x: center.x - dx, y: center.y - dy },
    { x: center.x + dx, y: center.y - dy },
    { x: center.x - dx, y: center.y + dy },
    { x: center.x + dx, y: center.y + dy },
    { x: interior.x, y: interior.y - dy * 0.8 },
    { x: interior.x, y: interior.y + dy * 0.8 },
    { x: interior.x - dx * 0.8, y: interior.y },
    { x: interior.x + dx * 0.8, y: interior.y },
  ]
  const unique = new Set<string>()
  return candidates.filter((point) => {
    if (!pointInPolygon(point, points)) return false
    const key = `${Math.round(point.x * 10)}:${Math.round(point.y * 10)}`
    if (unique.has(key)) return false
    unique.add(key)
    return true
  })
}

function territoryDisplayName(territory: Territory) {
  const normalized = territory.name?.trim()
  if (normalized && !isPlaceholderTerritoryName(normalized, territory.id)) return normalized
  const fallback = fallbackTerritoryNameFromId(territory.id)
  return fallback
}

function buildLines(words: string[], lineCount: number) {
  if (lineCount <= 1 || words.length <= 1) return [words.join(' ')]
  const lines: string[] = []
  let start = 0
  for (let line = 0; line < lineCount; line += 1) {
    const remainingWords = words.length - start
    const remainingLines = lineCount - line
    const take = Math.max(1, Math.ceil(remainingWords / remainingLines))
    lines.push(words.slice(start, start + take).join(' '))
    start += take
  }
  return lines.filter((line) => line.length > 0)
}

function layoutTerritoryLabel(
  text: string,
  maxWidth: number,
  maxHeight: number,
  targetFontSize: number,
  minFontSize: number,
) {
  const words = text.split(/\s+/).filter((word) => word.length > 0)
  const estimateWidth = (value: string, fontSize: number) => value.length * fontSize * 0.56
  const maxLines = Math.min(4, Math.max(1, words.length))
  for (let fontSize = targetFontSize; fontSize >= minFontSize; fontSize -= 0.5) {
    const lineHeight = fontSize * 1.12
    for (let lineCount = 1; lineCount <= maxLines; lineCount += 1) {
      const lines = buildLines(words, lineCount)
      const longest = Math.max(...lines.map((line) => estimateWidth(line, fontSize)))
      const totalHeight = lineHeight * lines.length
      if (longest <= maxWidth && totalHeight <= maxHeight) {
        return { lines, fontSize, lineHeight, fits: true }
      }
    }
  }
  const fallbackSize = minFontSize
  const fallbackHeight = fallbackSize * 1.12
  const fallbackLines = buildLines(words, Math.min(4, Math.max(1, words.length)))
  return { lines: fallbackLines, fontSize: fallbackSize, lineHeight: fallbackHeight, fits: false }
}

function estimateTerritoryLabelLineWidth(line: string, fontSize: number) {
  return line.length * fontSize * 0.56
}

function labelLinesInsideTerritory(
  territoryPoints: Point[],
  centerX: number,
  centerY: number,
  lines: string[],
  fontSize: number,
  lineHeight: number,
) {
  if (lines.length === 0) return false
  const blockStartY = centerY - ((lines.length - 1) * lineHeight) / 2
  const cornerInsetScaleX = 0.88
  const approxHalfHeight = fontSize * 0.34
  const yTopInsetFactor = 0.92
  const yBottomInsetFactor = 0.92

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineY = blockStartY + i * lineHeight
    const halfWidth = (estimateTerritoryLabelLineWidth(line, fontSize) * cornerInsetScaleX) / 2
    const yTop = lineY - approxHalfHeight * yTopInsetFactor
    const yBottom = lineY + approxHalfHeight * yBottomInsetFactor
    const corners: Point[] = [
      { x: centerX - halfWidth, y: yTop },
      { x: centerX + halfWidth, y: yTop },
      { x: centerX - halfWidth, y: yBottom },
      { x: centerX + halfWidth, y: yBottom },
    ]
    for (const corner of corners) {
      if (!pointInPolygon(corner, territoryPoints)) return false
    }
  }

  return true
}

function computeViewportForTerritories(territories: Territory[]) {
  if (territories.length === 0) {
    return { center: { x: width / 2, y: height / 2 }, zoom: 1 }
  }
  const allPoints = territories.flatMap((territory) => territory.points)
  const bounds = boundsOf(allPoints)
  const contentWidth = Math.max(1, bounds.maxX - bounds.minX)
  const contentHeight = Math.max(1, bounds.maxY - bounds.minY)
  const center = { x: bounds.minX + contentWidth / 2, y: bounds.minY + contentHeight / 2 }
  const fitZoom = Math.min(width / contentWidth, height / contentHeight) * 0.92
  return { center, zoom: clamp(fitZoom, 0.6, 5) }
}

function resourceLabel(kind: 'gold' | 'grain') {
  return kind === 'gold' ? "Royaux d'or" : 'Réserve de grain'
}

function resourceIcon(kind: 'gold' | 'grain') {
  return kind === 'gold' ? '💰' : '🌾'
}

function isPlaceholderTerritoryName(name: string | undefined, territoryId: string) {
  if (!name) return true
  const normalized = name.trim()
  if (!normalized) return true
  if (normalized === territoryId) return true
  if (/^z\d+$/i.test(normalized)) return true
  if (/^(domaine|fief)\s+[a-z0-9-]+$/i.test(normalized)) return true
  return false
}

function fallbackTerritoryNameFromId(territoryId: string) {
  const digits = territoryId.match(/\d+/)?.[0]
  const index = digits ? Number(digits) - 1 : 0
  const bounded = Number.isFinite(index) && index >= 0 ? index : 0
  const picked = MEDIEVAL_TERRITORY_NAMES[bounded % MEDIEVAL_TERRITORY_NAMES.length]
  return picked ?? `Seigneurie de l Horizon ${bounded + 1}`
}

function ensureTerritoryNames(nextTerritories: Territory[]) {
  const used = new Set<string>()
  nextTerritories.forEach((territory) => {
    const normalized = territory.name?.trim()
    if (!normalized || isPlaceholderTerritoryName(normalized, territory.id)) return
    used.add(normalized)
  })
  let cursor = 0
  return nextTerritories.map((territory, index) => {
    const existing = territory.name?.trim()
    if (existing && !isPlaceholderTerritoryName(existing, territory.id)) return { ...territory, name: existing }
    while (cursor < MEDIEVAL_TERRITORY_NAMES.length && used.has(MEDIEVAL_TERRITORY_NAMES[cursor])) cursor += 1
    const chosen = MEDIEVAL_TERRITORY_NAMES[cursor] ?? `Seigneurie de l Horizon ${index + 1}`
    used.add(chosen)
    cursor += 1
    return { ...territory, name: chosen }
  })
}

function nextTerritoryName(existingTerritories: Territory[]) {
  const used = new Set(
    existingTerritories
      .map((territory) => territory.name?.trim())
      .filter((name): name is string => typeof name === 'string' && name.length > 0 && !/^(domaine|fief)\s+[a-z0-9-]+$/i.test(name)),
  )
  const available = MEDIEVAL_TERRITORY_NAMES.find((name) => !used.has(name))
  if (available) return available
  return `Seigneurie de l Horizon ${existingTerritories.length + 1}`
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function pickRandom<T>(items: T[]): T | null {
  if (items.length === 0) return null
  return items[Math.floor(Math.random() * items.length)]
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

function repatriateGrainToCitiesBatch(
  cities: City[],
  owner: number,
  amount: number,
  fromDomainId: string,
  territoryById: Record<string, Territory>,
) {
  const sorted = sortCitiesByDistanceFromDomain(owner, fromDomainId, cities, territoryById)
  let remaining = amount
  const next = cities.map((city) => ({ ...city }))
  for (const city of sorted) {
    if (remaining <= 0) break
    const target = next.find((item) => item.id === city.id)
    if (!target) continue
    const space = MAX_RESERVE_GRAIN - target.grain
    const add = Math.min(remaining, space)
    target.grain = clamp(target.grain + add, 0, MAX_RESERVE_GRAIN)
    remaining -= add
  }
  return next
}

function constructionKindLabel(kind: ConstructionKind) {
  if (kind === 'soldier') return 'Troupe de soldats'
  if (kind === 'farm') return 'Domaine agricole'
  if (kind === 'city') return 'Ville en construction'
  return 'Colomb'
}

function constructionPopupLine(kind: ConstructionKind, turnsLeft: number) {
  if (kind === 'farm') return `Domaine agricole · ${turnsLeft} mois`
  if (kind === 'soldier') return `Troupe · ${turnsLeft} mois`
  if (kind === 'city') return `Ville · ${turnsLeft} mois`
  return `Colomb · ${turnsLeft} mois`
}

function resolveTokenVisual(
  kind: 'city' | 'soldier' | 'colomb',
  iconId: string | undefined,
  iconById: Record<string, string>,
  library: IconLibrary,
): { icon?: string; emoji?: string } {
  const assets = kind === 'city' ? library.city : kind === 'soldier' ? library.soldier : library.colomb
  const fallbackEmoji = kind === 'city' ? '🏰' : kind === 'soldier' ? '⚔️' : '🕊️'
  const resolved = (iconId ? iconById[iconId] : undefined) ?? assets[0]?.dataUrl
  if (resolved && (resolved.startsWith('data:') || resolved.startsWith('http'))) return { icon: resolved }
  return { emoji: fallbackEmoji }
}

  type TokenGraphicProps = {
  x: number
  y: number
  tokenSize: number
  color: string
  icon?: string
  emoji?: string
  unitCode?: string
  pending?: boolean
  defeated?: boolean
  memorized?: boolean
  onPointerDown?: (event: React.PointerEvent<SVGElement>) => void
  onClick?: (event: React.MouseEvent<SVGElement>) => void
}

function TokenGraphic({
  x,
  y,
  tokenSize,
  color,
  icon,
  emoji,
  unitCode,
  pending,
  defeated,
  memorized,
  onPointerDown,
  onClick,
}: TokenGraphicProps) {
  const radius = tokenSize * TOKEN_RADIUS_RATIO
  const iconSize = tokenSize * TOKEN_ICON_RATIO
  return (
    <g
      transform={`translate(${x} ${y})`}
      className={
        [pending ? 'token-pending' : '', defeated ? 'token-defeated' : '', memorized ? 'token-memorized' : '']
          .filter(Boolean)
          .join(' ') || undefined
      }
      onPointerDown={onPointerDown}
      onClick={onClick}
      style={{ cursor: onClick ? 'pointer' : onPointerDown ? 'grab' : undefined }}
    >
      <circle
        r={radius}
        className={`token-circle ${pending ? 'token-circle-pending' : ''} ${defeated ? 'token-circle-defeated' : ''}`}
        style={{ fill: color }}
      />
      {icon ? (
        <image
          href={icon}
          x={-iconSize / 2}
          y={-iconSize / 2}
          width={iconSize}
          height={iconSize}
          preserveAspectRatio="xMidYMid meet"
          className={pending ? 'token-image-pending' : 'token-image'}
        />
      ) : null}
      {emoji ? (
        <text textAnchor="middle" dominantBaseline="central" className={pending ? 'token-emoji-pending' : 'token-emoji'} style={{ fontSize: iconSize }}>
          {emoji}
        </text>
      ) : null}
      {onPointerDown ? <circle r={radius} fill="transparent" onPointerDown={onPointerDown} /> : null}
      {defeated ? (
        <g className="token-defeat-mark" pointerEvents="none">
          <line x1={-radius * 0.72} y1={-radius * 0.72} x2={radius * 0.72} y2={radius * 0.72} />
          <line x1={radius * 0.72} y1={-radius * 0.72} x2={-radius * 0.72} y2={radius * 0.72} />
        </g>
      ) : null}
      {unitCode ? (
        <text
          y={radius + tokenSize * 0.22}
          textAnchor="middle"
          className="token-unit-code"
          style={{ fontSize: tokenSize * 0.28 }}
        >
          {unitCode}
        </text>
      ) : null}
    </g>
  )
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

function orientation(a: Point, b: Point, c: Point) {
  return (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y)
}

function onSegment(a: Point, b: Point, c: Point) {
  return Math.min(a.x, c.x) <= b.x && b.x <= Math.max(a.x, c.x) && Math.min(a.y, c.y) <= b.y && b.y <= Math.max(a.y, c.y)
}

function segmentsProperlyIntersect(a1: Point, a2: Point, b1: Point, b2: Point) {
  const o1 = orientation(a1, a2, b1)
  const o2 = orientation(a1, a2, b2)
  const o3 = orientation(b1, b2, a1)
  const o4 = orientation(b1, b2, a2)
  const eps = 1e-6
  if (Math.abs(o1) < eps && onSegment(a1, b1, a2)) return false
  if (Math.abs(o2) < eps && onSegment(a1, b2, a2)) return false
  if (Math.abs(o3) < eps && onSegment(b1, a1, b2)) return false
  if (Math.abs(o4) < eps && onSegment(b1, a2, b2)) return false
  return o1 * o2 < 0 && o3 * o4 < 0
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

function pointOnPolygonBoundary(point: Point, polygon: Point[]) {
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    const projected = nearestPointOnSegment(point, a, b)
    if (Math.hypot(projected.x - point.x, projected.y - point.y) < 0.8) return true
  }
  return false
}

function polygonsOverlap(a: Point[], b: Point[]) {
  for (let i = 0; i < a.length; i += 1) {
    const a1 = a[i]
    const a2 = a[(i + 1) % a.length]
    for (let j = 0; j < b.length; j += 1) {
      const b1 = b[j]
      const b2 = b[(j + 1) % b.length]
      if (segmentsProperlyIntersect(a1, a2, b1, b2)) return true
    }
  }
  if (a.some((point) => pointInPolygon(point, b) && !pointOnPolygonBoundary(point, b))) return true
  if (b.some((point) => pointInPolygon(point, a) && !pointOnPolygonBoundary(point, a))) return true
  return false
}

function nearestPointInsidePolygon(point: Point, polygon: Point[]) {
  if (pointInPolygon(point, polygon) || pointOnPolygonBoundary(point, polygon)) return point
  let best = polygon[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    const projected = nearestPointOnSegment(point, a, b)
    const dist = Math.hypot(projected.x - point.x, projected.y - point.y)
    if (dist < bestDistance) {
      best = projected
      bestDistance = dist
    }
  }
  return best
}

type Bounds = { minX: number; maxX: number; minY: number; maxY: number }

function boundsOf(points: Point[]): Bounds {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const point of points) {
    if (point.x < minX) minX = point.x
    if (point.x > maxX) maxX = point.x
    if (point.y < minY) minY = point.y
    if (point.y > maxY) maxY = point.y
  }
  return { minX, maxX, minY, maxY }
}

function boundsIntersect(a: Bounds, b: Bounds, padding = 0) {
  return !(a.maxX + padding < b.minX || b.maxX + padding < a.minX || a.maxY + padding < b.minY || b.maxY + padding < a.minY)
}

function boundsContainsPoint(bounds: Bounds, point: Point, padding = 0) {
  return (
    point.x >= bounds.minX - padding &&
    point.x <= bounds.maxX + padding &&
    point.y >= bounds.minY - padding &&
    point.y <= bounds.maxY + padding
  )
}

function runWhenIdle(task: () => void) {
  const idleApi = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
  }
  if (idleApi.requestIdleCallback) {
    idleApi.requestIdleCallback(() => task(), { timeout: 120 })
    return
  }
  window.setTimeout(task, 0)
}

function perfStart() {
  return performance.now()
}

function perfLog(label: string, start: number, details?: Record<string, unknown>) {
  if (!PERF_ENABLED) return
  const duration = performance.now() - start
  if (duration < 12) return
  void logPerfMetric(label, duration, details).catch(() => undefined)
  if (details) {
    console.info(`[perf] ${label}: ${duration.toFixed(1)}ms`, details)
    return
  }
  console.info(`[perf] ${label}: ${duration.toFixed(1)}ms`)
}

function App() {
  const initialTabPrefs = readTabPrefs()
  const boardRef = useRef<SVGSVGElement | null>(null)
  const [role, setRole] = useState<Role>(initialTabPrefs.role)
  const [activePlayer, setActivePlayer] = useState(initialTabPrefs.player)
  const [message, setMessage] = useState('Mode admin: crée des territoires')
  const [backgroundImage, setBackgroundImage] = useState<string | null>(null)
  const [territories, setTerritories] = useState<Territory[]>([])
  const [draftPoints, setDraftPoints] = useState<Point[]>([])
  const [isAddingTerritory, setIsAddingTerritory] = useState(false)
  const [selectedTerritoryId, setSelectedTerritoryId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [viewCenter, setViewCenter] = useState<Point>({ x: width / 2, y: height / 2 })
  const [dragStart, setDragStart] = useState<{ x: number; y: number; center: Point; moved: boolean } | null>(null)
  const [icons, setIcons] = useState<IconLibrary>({
    soldier: [{ id: 'soldier-default', label: 'Soldat', dataUrl: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="12" y="13" text-anchor="middle" dominant-baseline="middle" font-size="16">⚔️</text></svg>' }],
    city: [{ id: 'city-default', label: 'Ville', dataUrl: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="12" y="13" text-anchor="middle" dominant-baseline="middle" font-size="16">🏰</text></svg>' }],
    colomb: [{ id: 'colomb-default', label: 'Colomb', dataUrl: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="12" y="13" text-anchor="middle" dominant-baseline="middle" font-size="16">🕊️</text></svg>' }],
  })
  const [selectedSoldierIconId, setSelectedSoldierIconId] = useState('soldier-default')
  const [selectedCityIconId, setSelectedCityIconId] = useState('city-default')
  const [selectedColombIconId, setSelectedColombIconId] = useState('colomb-default')
  const [playerCount, setPlayerCount] = useState(2)
  const [gameStarted, setGameStarted] = useState(false)
  const [gameMode, setGameMode] = useState<GameMode>('classic')
  const [turnNumber, setTurnNumber] = useState(1)
  const [turnIndex, setTurnIndex] = useState(0)
  const [cities, setCities] = useState<City[]>([])
  const [soldiers, setSoldiers] = useState<Soldier[]>([])
  const [farms, setFarms] = useState<Farm[]>([])
  const [colombs, setColombs] = useState<Colomb[]>([])
  const [constructions, setConstructions] = useState<ConstructionOrder[]>([])
  const [battleAftermath, setBattleAftermath] = useState<AftermathMarker[]>([])
  const [fogMemoryByPlayer, setFogMemoryByPlayer] = useState<Record<number, PlayerFogMemory>>({})
  const [movedSoldiers, setMovedSoldiers] = useState<Set<string>>(new Set())
  const [draftOrders, setDraftOrders] = useState<PlayerOrderBatch>(() => emptyOrderBatch())
  const [pendingOrdersByPlayer, setPendingOrdersByPlayer] = useState<Record<number, PlayerOrderBatch>>({})
  const [playersSubmitted, setPlayersSubmitted] = useState<Set<number>>(new Set())
  const [tokenPositionOverrides, setTokenPositionOverrides] = useState<TokenPositionOverrides>({})
  const [isTerritoriesListOpen, setIsTerritoriesListOpen] = useState(false)
  const [tokenLayoutDrag, setTokenLayoutDrag] = useState<{ entityKey: string; territoryId: string } | null>(null)
  const [hoverTerritoryId, setHoverTerritoryId] = useState<string | null>(null)
  const [hoverConstructionId, setHoverConstructionId] = useState<string | null>(null)
  const [selectedMoveSoldierId, setSelectedMoveSoldierId] = useState<string | null>(null)
  const [selectedColombMoveId, setSelectedColombMoveId] = useState<string | null>(null)
  const [sessionVersion, setSessionVersion] = useState(0)
  const [sessionActive, setSessionActive] = useState(false)
  const [protectWithPassword, setProtectWithPassword] = useState(false)
  const [launchPassword, setLaunchPassword] = useState('')
  const [joinPassword, setJoinPassword] = useState('')
  const [joinAsPlayer, setJoinAsPlayer] = useState(initialTabPrefs.player)
  const [sessionJoined, setSessionJoined] = useState(false)
  const [activeGameId, setActiveGameId] = useState<string | null>(null)
  const [availableGames, setAvailableGames] = useState<GameListing[]>([])
  const [serverOnline, setServerOnline] = useState(false)
  const [gameLaunchName, setGameLaunchName] = useState('Partie 1')
  const [selectedJoinGameId, setSelectedJoinGameId] = useState<string | null>(null)
  const [isLaunching, setIsLaunching] = useState(false)
  const [isJoining, setIsJoining] = useState(false)
  const [isReconnecting, setIsReconnecting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isValidatingTerritory, setIsValidatingTerritory] = useState(false)
  const [isResolvingTurn, setIsResolvingTurn] = useState(false)
  const skipNextSaveRef = useRef(false)
  const applyingRemoteRef = useRef(false)
  const boardSyncedRef = useRef(false)
  const tabIdRef = useRef(createTabId())
  const syncChannelRef = useRef<GameSyncChannel | null>(null)
  const activeGameIdRef = useRef<string | null>(null)
  const sessionVersionRef = useRef(0)
  const gameStartedRef = useRef(false)
  const sessionJoinedRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const saveInFlightRef = useRef(false)
  const pendingSaveAfterFlightRef = useRef(false)
  const pullInFlightRef = useRef(false)
  const pollTimerRef = useRef<number | null>(null)
  const savingIndicatorTimerRef = useRef<number | null>(null)
  const playersSubmittedRef = useRef<Set<number>>(new Set())
  const playerCountRef = useRef(2)
  const draftOrdersRef = useRef<PlayerOrderBatch>(emptyOrderBatch())
  const activePlayerRef = useRef(initialTabPrefs.player)
  const roleRef = useRef<Role>(initialTabPrefs.role)
  const resolveInProgressRef = useRef(false)
  const buildSnapshotRef = useRef<() => GameSnapshot>(() => ({
    gameMode: 'classic',
    password: null,
    gameStarted: false,
    playerCount: 2,
    turnNumber: 1,
    turnIndex: 0,
    backgroundImage: null,
    territories: [],
    icons: { soldier: [], city: [], colomb: [] },
    cities: [],
    soldiers: [],
    farms: [],
    colombs: [],
    constructions: [],
    battleAftermath: [],
    fogMemoryByPlayer: {},
    movedSoldiers: [],
    playersSubmitted: [],
    pendingOrdersByPlayer: {},
    tokenPositionOverrides: {},
    selectedSoldierIconId: 'soldier-default',
    selectedCityIconId: 'city-default',
    selectedColombIconId: 'colomb-default',
  }))

  const selectedTerritory = territories.find((territory) => territory.id === selectedTerritoryId) ?? null

  useEffect(() => {
    setTerritories((prev) => {
      const next = ensureTerritoryNames(prev)
      const changed = next.some((territory, index) => territory.name !== prev[index]?.name)
      return changed ? next : prev
    })
  }, [])

  useEffect(() => {
    if (role === 'admin' && gameStarted) setIsTerritoriesListOpen(false)
  }, [role, gameStarted])
  const territoryGeometryKey = useMemo(
    () => territories.map((territory) => `${territory.id}:${territory.points.map((point) => quantKeyOf(point)).join(';')}`).join('|'),
    [territories],
  )
  const geometryTerritories = useMemo(
    () => territories.map((territory) => ({ id: territory.id, points: territory.points, neighbors: territory.neighbors, spawn: false })),
    [territoryGeometryKey],
  )
  const allVertices = useMemo(() => {
    const start = perfStart()
    const result = geometryTerritories.flatMap((territory) => territory.points)
    perfLog('allVertices', start, { territories: geometryTerritories.length })
    return result
  }, [geometryTerritories])
  const territoryBounds = useMemo(() => {
    const start = perfStart()
    const map = new Map<string, Bounds>()
    for (const territory of geometryTerritories) map.set(territory.id, boundsOf(territory.points))
    perfLog('territoryBounds', start, { territories: geometryTerritories.length })
    return map
  }, [geometryTerritories])
  const territoryEdgeMap = useMemo(() => {
    const start = perfStart()
    const map = buildFuzzyEdgeMap(geometryTerritories)
    perfLog('territoryEdgeMap', start, { territories: geometryTerritories.length, edges: map.size })
    return map
  }, [geometryTerritories])
  const territoryVertexOwnerMap = useMemo(() => {
    const start = perfStart()
    const map = buildVertexOwnerMap(geometryTerritories)
    perfLog('territoryVertexOwnerMap', start, { territories: geometryTerritories.length, vertices: map.size })
    return map
  }, [geometryTerritories])
  const existingSnapVertices = useMemo(() => {
    const start = perfStart()
    const map = new Map<string, Point>()
    for (const territory of geometryTerritories) {
      for (const point of territory.points) {
        const key = quantKeyOf(point)
        if (!map.has(key)) map.set(key, { ...point })
      }
    }
    const result = [...map.values()]
    perfLog('existingSnapVertices', start, { count: result.length })
    return result
  }, [geometryTerritories])
  const territoryById = useMemo(() => Object.fromEntries(territories.map((territory) => [territory.id, territory] as const)), [territories])
  const iconById = useMemo(
    () => Object.fromEntries([...icons.soldier, ...icons.city, ...icons.colomb].map((asset) => [asset.id, asset.dataUrl] as const)),
    [icons],
  )
  const spawnTerritories = territories.filter((territory) => territory.spawn)
  const playersInGame = useMemo(
    () => Array.from({ length: Math.max(0, playerCount) }, (_, index) => index + 1),
    [playerCount],
  )
  const currentPlayer = gameStarted ? playersInGame[turnIndex] : 1
  const fuzzyNeighborMap = useMemo(() => {
    const start = perfStart()
    const map = buildFuzzyNeighborMap(geometryTerritories)
    perfLog('fuzzyNeighborMap', start, { territories: geometryTerritories.length })
    return map
  }, [geometryTerritories])
  const ownershipMap = useMemo(
    () => computeSeigneurieOwnership(cities, territoryById, fuzzyNeighborMap),
    [cities, territoryById, fuzzyNeighborMap],
  )

  const playerVisibility = useMemo(() => {
    if (role !== 'player' || !gameStarted) return null
    const owned = new Set<string>()
    ownershipMap.forEach((owner, territoryId) => {
      if (owner === activePlayer) owned.add(territoryId)
    })
    const adjacent = new Set<string>()
    owned.forEach((territoryId) => {
      const neighbors = fuzzyNeighborMap.get(territoryId) ?? new Set<string>()
      neighbors.forEach((neighborId) => {
        if (!owned.has(neighborId)) adjacent.add(neighborId)
      })
    })
    const allyPresent = new Set<string>()
    soldiers.forEach((soldier) => {
      if (soldier.owner === activePlayer) allyPresent.add(soldier.territoryId)
    })
    colombs.forEach((colomb) => {
      if (colomb.owner === activePlayer) allyPresent.add(colomb.territoryId)
    })
    const revealed = new Set<string>([...owned, ...adjacent, ...allyPresent])
    const memory = fogMemoryByPlayer[activePlayer] ?? {}
    return { owned, adjacent, allyPresent, revealed, memory }
  }, [role, gameStarted, ownershipMap, activePlayer, fuzzyNeighborMap, soldiers, colombs, fogMemoryByPlayer])

  const planningConstructions = useMemo(() => {
    const canIssueForViewer = (viewer: number) => {
      if (!gameStarted || playersSubmitted.size >= playerCount) return false
      if (playersSubmitted.has(viewer)) return false
      const acting = role === 'player' ? activePlayer : currentPlayer
      return acting === viewer
    }
    const toConstruction = (batch: PlayerOrderBatch) => [
      ...batch.builds.map((order) => pendingBuildToConstruction(order)),
      ...batch.foundCities.map((order) => pendingFoundToConstruction(order)),
    ]
    if (role === 'admin') {
      const committed = Object.values(pendingOrdersByPlayer).flatMap((batch) => toConstruction(batch))
      return [...committed, ...toConstruction(draftOrders)]
    }
    const viewer = activePlayer
    const committed = pendingOrdersByPlayer[viewer] ?? emptyOrderBatch()
    const batch = canIssueForViewer(viewer) ? draftOrders : emptyOrderBatch()
    return [...toConstruction(committed), ...toConstruction(batch)]
  }, [role, activePlayer, currentPlayer, pendingOrdersByPlayer, draftOrders, playerCount, playersSubmitted, gameStarted])

  const plannedConstructionIds = useMemo(
    () => new Set(planningConstructions.map((order) => order.id)),
    [planningConstructions],
  )

  const layoutConstructions = useMemo(
    () => [...constructions, ...planningConstructions],
    [constructions, planningConstructions],
  )

  const ownQueuedMoveTargets = useMemo(() => {
    const canIssueForViewer = (viewer: number) => {
      if (!gameStarted || playersSubmitted.size >= playerCount) return false
      if (playersSubmitted.has(viewer)) return false
      const acting = role === 'player' ? activePlayer : currentPlayer
      return acting === viewer
    }
    if (role === 'admin') {
      return new Set(
        [...Object.values(pendingOrdersByPlayer).flatMap((batch) => batch.moves), ...draftOrders.moves].map(
          (move) => move.targetTerritoryId,
        ),
      )
    }
    const viewer = activePlayer
    const committed = pendingOrdersByPlayer[viewer]?.moves ?? []
    const moves = [...committed, ...(canIssueForViewer(viewer) ? draftOrders.moves : [])]
    return new Set(moves.map((move) => move.targetTerritoryId))
  }, [role, activePlayer, currentPlayer, pendingOrdersByPlayer, draftOrders.moves, playerCount, playersSubmitted, gameStarted])

  const edgeSegments = useMemo(() => {
    const start = perfStart()
    const map = new Map<string, { a: Point; b: Point }>()
    for (const territory of geometryTerritories) {
      for (let i = 0; i < territory.points.length; i += 1) {
        const a = territory.points[i]
        const b = territory.points[(i + 1) % territory.points.length]
        const key = fuzzyEdgeKey(a, b)
        if (!map.has(key)) map.set(key, { a, b })
      }
    }
    const result = [...map.values()]
    perfLog('edgeSegments', start, { segments: result.length })
    return result
  }, [geometryTerritories])

  const viewBoxWidth = width / zoom
  const viewBoxHeight = height / zoom
  const viewBoxX = clamp(viewCenter.x - viewBoxWidth / 2, 0, width - viewBoxWidth)
  const viewBoxY = clamp(viewCenter.y - viewBoxHeight / 2, 0, height - viewBoxHeight)
  const tokenSize = (18 * viewBoxWidth) / width
  const draftRadius = (4 * viewBoxWidth) / width
  const snapThreshold = (10 * viewBoxWidth) / width
  const edgeSnapThreshold = snapThreshold * 1.6
  const tokenSpacing = (24 * viewBoxWidth) / width
  const screenMapScale = viewBoxWidth / width

  function mapScreenUnits(screenPixels: number) {
    return screenPixels * screenMapScale
  }

  function tokenMargin() {
    return tokenSize * TOKEN_RADIUS_RATIO * 1.12
  }

  const tokenPositionMap = useMemo(
    () => {
      const start = perfStart()
      const result = buildTokenPositionMap(
        geometryTerritories,
        cities,
        farms,
        layoutConstructions,
        soldiers,
        colombs,
        tokenSize,
        tokenSpacing,
        tokenMargin(),
      )
      perfLog('tokenPositionMap', start, {
        territories: geometryTerritories.length,
        soldiers: soldiers.length,
        cities: cities.length,
      })
      return result
    },
    [geometryTerritories, cities, farms, layoutConstructions, soldiers, colombs, tokenSize, tokenSpacing],
  )

  const aftermathPositionMap = useMemo(() => {
    const keysByTerritory = new Map<string, TokenEntityRef[]>()
    battleAftermath.forEach((marker, index) => {
      const list = keysByTerritory.get(marker.territoryId) ?? []
      list.push({
        key: `aftermath:${marker.id}`,
        kind: marker.kind === 'farm' ? 'farm' : marker.kind === 'city' ? 'city' : 'soldier',
        priority: marker.kind === 'city' ? 0 : marker.kind === 'farm' ? 1 : 3,
        layoutSeed: index * 0.173,
      })
      keysByTerritory.set(marker.territoryId, list)
    })
    return buildKeyedPositionMap(territories, keysByTerritory, tokenSize, tokenSpacing, tokenMargin())
  }, [battleAftermath, territories, tokenSize, tokenSpacing])

  function buildSaveFile(): SaveFile {
    return {
      saveVersion: 2,
      width,
      height,
      gameLaunchName,
      ...buildGameSnapshot(),
    }
  }

  function buildGameSnapshot(): GameSnapshot {
    return {
      gameMode,
      password: protectWithPassword ? launchPassword.trim() || null : null,
      gameStarted,
      playerCount,
      turnNumber,
      turnIndex,
      backgroundImage,
      territories,
      icons,
      cities,
      soldiers,
      farms,
      colombs,
      constructions,
      battleAftermath,
      fogMemoryByPlayer: serializeFogMemoryByPlayer(fogMemoryByPlayer),
      movedSoldiers: [...movedSoldiers],
      playersSubmitted: [...playersSubmitted],
      pendingOrdersByPlayer: serializePendingOrdersByPlayer(pendingOrdersByPlayer),
      tokenPositionOverrides,
      selectedSoldierIconId,
      selectedCityIconId,
      selectedColombIconId,
    }
  }

  function applySaveFile(save: SaveFile) {
    const cleaned = sanitizeLoadedSaveFile(save)
    const namedTerritories = ensureTerritoryNames(cleaned.territories)
    const viewport = computeViewportForTerritories(namedTerritories)
    applyingRemoteRef.current = true
    skipNextSaveRef.current = true
    setBackgroundImage(cleaned.backgroundImage)
    setGameMode(cleaned.gameMode ?? 'classic')
    setTerritories(recalculateNeighbors(namedTerritories))
    setViewCenter(viewport.center)
    setZoom(viewport.zoom)
    setIcons(cleaned.icons)
    setPlayerCount(cleaned.playerCount)
    setGameStarted(cleaned.gameStarted)
    setTurnNumber(cleaned.turnNumber)
    setTurnIndex(cleaned.turnIndex)
    setCities(cleaned.cities)
    setSoldiers(cleaned.soldiers)
    setFarms(cleaned.farms)
    setColombs(cleaned.colombs)
    setConstructions(cleaned.constructions)
    setBattleAftermath(cleaned.battleAftermath ?? [])
    setFogMemoryByPlayer(normalizeFogMemoryByPlayer(cleaned.fogMemoryByPlayer))
    setMovedSoldiers(new Set(cleaned.movedSoldiers))
    setPlayersSubmitted(new Set(cleaned.playersSubmitted ?? []))
    setPendingOrdersByPlayer(normalizePendingOrdersByPlayer(cleaned.pendingOrdersByPlayer))
    setTokenPositionOverrides(cleaned.tokenPositionOverrides ?? {})
    setDraftOrders(emptyOrderBatch())
    setSelectedSoldierIconId(cleaned.selectedSoldierIconId)
    setSelectedCityIconId(cleaned.selectedCityIconId)
    setSelectedColombIconId(cleaned.selectedColombIconId)
    setGameLaunchName(cleaned.gameLaunchName)
    if (cleaned.password) {
      setProtectWithPassword(true)
      setLaunchPassword(cleaned.password)
    } else {
      setProtectWithPassword(false)
      setLaunchPassword('')
    }
    setDraftPoints([])
    setIsAddingTerritory(false)
    setSelectedMoveSoldierId(null)
    setSelectedTerritoryId(null)
    setSessionJoined(cleaned.gameStarted)
    setSessionActive(cleaned.gameStarted)
    if (!cleaned.gameStarted) {
      setActiveGameId(null)
    }
    window.setTimeout(() => {
      applyingRemoteRef.current = false
    }, 0)
  }

  buildSnapshotRef.current = buildGameSnapshot

  useEffect(() => {
    activeGameIdRef.current = activeGameId
    sessionVersionRef.current = sessionVersion
    gameStartedRef.current = gameStarted
    sessionJoinedRef.current = sessionJoined
    playersSubmittedRef.current = playersSubmitted
    playerCountRef.current = playerCount
    draftOrdersRef.current = draftOrders
    activePlayerRef.current = activePlayer
    roleRef.current = role
  }, [activeGameId, sessionVersion, gameStarted, sessionJoined, playersSubmitted, playerCount, draftOrders, activePlayer, role])

  const applyGameSnapshot = useCallback((snapshot: GameSnapshot) => {
    applySaveFile({
      saveVersion: 2,
      width,
      height,
      gameLaunchName,
      ...snapshot,
    })
  }, [gameLaunchName])

  const applyRemoteSnapshot = useCallback(
    (gameId: string, version: number, snapshot: GameSnapshot) => {
      if (gameId !== activeGameIdRef.current) return
      if (version <= sessionVersionRef.current) return
      if (applyingRemoteRef.current || resolveInProgressRef.current) return
      applyingRemoteRef.current = true
      skipNextSaveRef.current = true
      sessionVersionRef.current = version
      const remoteCurrentPlayer = currentPlayerFromTurnIndex(snapshot.turnIndex)
      const viewer = viewerPlayerForOrders(roleRef.current, activePlayerRef.current, remoteCurrentPlayer)
      const submitted = new Set(snapshot.playersSubmitted ?? [])
      const preserveDraft = shouldPreserveLocalDraft(viewer, remoteCurrentPlayer, submitted, draftOrdersRef.current)
      const savedDraft = preserveDraft
        ? {
            builds: [...draftOrdersRef.current.builds],
            moves: [...draftOrdersRef.current.moves],
            colombMoves: [...draftOrdersRef.current.colombMoves],
            foundCities: [...draftOrdersRef.current.foundCities],
          }
        : null
      startTransition(() => {
        setSessionVersion(version)
        applyGameSnapshot(snapshot)
        if (savedDraft) setDraftOrders(savedDraft)
        window.setTimeout(() => {
          applyingRemoteRef.current = false
        }, 0)
      })
    },
    [applyGameSnapshot],
  )

  const pullFromServer = useCallback(
    async (gameId: string, forceFull = false) => {
      if (pullInFlightRef.current || resolveInProgressRef.current) return
      pullInFlightRef.current = true
      try {
        if (!forceFull) {
          const meta = await fetchGameVersion(gameId)
          if (!meta.gameStarted || meta.version <= sessionVersionRef.current) return
        }
        const response = await fetchGameSession(gameId)
        if (!response.snapshot?.gameStarted) return
        applyRemoteSnapshot(gameId, response.version, response.snapshot)
      } catch {
        undefined
      } finally {
        pullInFlightRef.current = false
      }
    },
    [applyRemoteSnapshot],
  )

  const pollIntervalMs = useCallback(() => {
    if (!gameStartedRef.current) return 2500
    const submitted = playersSubmittedRef.current.size
    const count = playerCountRef.current
    if (submitted > 0 && submitted < count) return 300
    return 700
  }, [])

  const schedulePoll = useCallback(
    (gameId: string) => {
      if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = window.setTimeout(() => {
        pollTimerRef.current = null
        void pullFromServer(gameId).finally(() => {
          if (activeGameIdRef.current === gameId && gameStartedRef.current && sessionJoinedRef.current) {
            schedulePoll(gameId)
          }
        })
      }, pollIntervalMs())
    },
    [pollIntervalMs, pullFromServer],
  )

  const executeSave = useCallback(async () => {
    const gameId = activeGameIdRef.current
    if (!gameId || !gameStartedRef.current || !sessionJoinedRef.current) return
    if (applyingRemoteRef.current) return
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false
      return
    }
    if (saveInFlightRef.current) {
      pendingSaveAfterFlightRef.current = true
      return
    }

    saveInFlightRef.current = true
    if (savingIndicatorTimerRef.current === null) {
      savingIndicatorTimerRef.current = window.setTimeout(() => {
        savingIndicatorTimerRef.current = null
        setIsSaving(true)
      }, 180)
    }
    const versionAtSend = sessionVersionRef.current

    try {
      const snapshot = buildSnapshotRef.current()
      const payload = buildGameSavePayload(snapshot, !boardSyncedRef.current)
      const response = await saveGameSession(gameId, payload, versionAtSend)

      if (response.conflict && response.snapshot && response.version > versionAtSend) {
        applyRemoteSnapshot(gameId, response.version, response.snapshot)
      } else {
        setSessionVersion(response.version)
        sessionVersionRef.current = response.version
        boardSyncedRef.current = true
        syncChannelRef.current?.publishSnapshot(gameId, response.version, snapshot)
      }
    } catch {
      undefined
    } finally {
      saveInFlightRef.current = false
      if (savingIndicatorTimerRef.current !== null) {
        window.clearTimeout(savingIndicatorTimerRef.current)
        savingIndicatorTimerRef.current = null
      }
      setIsSaving(false)
      if (pendingSaveAfterFlightRef.current) {
        pendingSaveAfterFlightRef.current = false
        void executeSave()
      }
    }
  }, [applyRemoteSnapshot])

  const scheduleSave = useCallback(
    (immediate = false) => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        void executeSave()
      }, immediate ? 0 : 60)
    },
    [executeSave],
  )

  const persistGameToServer = useCallback(() => {
    scheduleSave(true)
  }, [scheduleSave])

  function completeSessionJoin(response: GameSessionResponse, preferredPlayer?: number) {
    if (!response.snapshot?.gameStarted) return
    applyingRemoteRef.current = true
    skipNextSaveRef.current = true
    applyGameSnapshot(response.snapshot)
    setSessionActive(true)
    setSessionVersion(response.version)
    sessionVersionRef.current = response.version
    setSessionJoined(true)
    setActiveGameId(response.gameId)
    activeGameIdRef.current = response.gameId
    boardSyncedRef.current = true
    setPlayerCount(response.snapshot.playerCount)
    const tabPrefs = readTabPrefs()
    const nextPlayer = clamp(preferredPlayer ?? tabPrefs.player, 1, response.snapshot.playerCount)
    setActivePlayer(nextPlayer)
    setJoinAsPlayer(nextPlayer)
    setRole(tabPrefs.role)
    persistTabPlayer(nextPlayer)
    persistTabRole(tabPrefs.role)
    if (response.gameId) setSelectedJoinGameId(response.gameId)
    persistLastGameId(response.gameId)
    window.setTimeout(() => {
      applyingRemoteRef.current = false
    }, 0)
  }

  async function refreshGamesList() {
    try {
      const games = await fetchAvailableGames()
      setAvailableGames(games)
      setServerOnline(true)
      if (games.length > 0) setSessionActive(true)
      return games
    } catch {
      setServerOnline(false)
      setAvailableGames([])
      return []
    }
  }

  function selectAdminView() {
    setRole('admin')
    persistTabRole('admin')
  }

  function selectPlayerView(player: number) {
    const next = clamp(player, 1, Math.max(1, playerCount))
    setRole('player')
    setActivePlayer(next)
    setJoinAsPlayer(next)
    persistTabRole('player')
    persistTabPlayer(next)
  }

  useEffect(() => {
    let cancelled = false
    setIsReconnecting(true)
    refreshGamesList()
      .then((games) => {
        if (cancelled) return
        const lastGameId = readLastGameId()
        if (!lastGameId) return
        const lastGame = games.find((game) => game.id === lastGameId)
        if (!lastGame?.gameStarted) {
          persistLastGameId(null)
          return
        }
        setPlayerCount(lastGame.playerCount)
        setJoinAsPlayer((prev) => clamp(prev, 1, lastGame.playerCount))
        setSelectedJoinGameId(lastGame.id)
        if (!lastGame.requiresPassword) {
          return fetchGameSession(lastGame.id).then((response) => {
            if (!cancelled) completeSessionJoin(response)
          })
        }
        setMessage('Partie en cours — rejoins depuis la liste en bas')
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setIsReconnecting(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const channel = new GameSyncChannel(tabIdRef.current, {
      onSnapshot: (gameId, version, snapshot) => {
        applyRemoteSnapshot(gameId, version, snapshot)
      },
      onRefreshRequest: (gameId) => {
        if (gameId === activeGameIdRef.current) void pullFromServer(gameId)
      },
    })
    syncChannelRef.current = channel
    return () => {
      channel.close()
      syncChannelRef.current = null
    }
  }, [applyRemoteSnapshot, pullFromServer])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      const gameId = activeGameIdRef.current
      if (!gameId || !gameStartedRef.current || !sessionJoinedRef.current) return
      void pullFromServer(gameId)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [pullFromServer])

  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshGamesList().catch(() => undefined)
    }, 10000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!activeGameId || !gameStarted || !sessionJoined) {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current)
        pollTimerRef.current = null
      }
      return undefined
    }
    void pullFromServer(activeGameId, true)
    schedulePoll(activeGameId)
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current)
        pollTimerRef.current = null
      }
    }
  }, [activeGameId, gameStarted, sessionJoined, pullFromServer, schedulePoll, playersSubmitted.size, playerCount])

  useEffect(() => {
    const node = boardRef.current
    if (!node) return
    const onWheel = (event: WheelEvent) => event.preventDefault()
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [])

  function recalculateNeighbors(nextTerritories: Territory[]) {
    const fuzzy = buildFuzzyNeighborMap(nextTerritories)
    return nextTerritories.map((territory) => ({
      ...territory,
      neighbors: [...(fuzzy.get(territory.id) ?? new Set<string>())].sort(),
    }))
  }

  function nearestSnapPoint(point: Point) {
    const boundary = snapToExistingBoundary(point, territories, snapThreshold, edgeSnapThreshold)
    if (boundary) return boundary.onVertex ? boundary.point : quantizePoint(boundary.point)
    let best: Point | null = null
    let bestDistance = Number.POSITIVE_INFINITY
    for (const vertex of allVertices) {
      const dist = distance(vertex, point)
      if (dist < snapThreshold && dist < bestDistance) {
        best = vertex
        bestDistance = dist
      }
    }
    if (best) return best
    return quantizePoint(point)
  }

  function adaptNewPolygon(points: Point[]) {
    let candidate = points.map((point) => ({ ...point }))
    const territoryWithBounds = territories.map((territory) => ({
      territory,
      bounds: territoryBounds.get(territory.id) ?? boundsOf(territory.points),
    }))
    for (let iteration = 0; iteration < 12; iteration += 1) {
      let changed = false
      candidate = candidate.map((point) => {
        let adjusted = point
        territoryWithBounds.forEach(({ territory, bounds }) => {
          if (!boundsContainsPoint(bounds, adjusted, 1)) return
          if (pointInPolygon(adjusted, territory.points) && !pointOnPolygonBoundary(adjusted, territory.points)) {
            adjusted = nearestPointInsidePolygon(adjusted, territory.points)
            changed = true
          }
        })
        const snapped = nearestSnapPoint(adjusted)
        if (keyOf(snapped) !== keyOf(point)) changed = true
        return snapped
      })
      const overlaps = territories.some((territory) => polygonsOverlap(candidate, territory.points))
      if (!changed && !overlaps) break
    }
    return candidate
  }

  function clientToSvg(event: React.MouseEvent<SVGSVGElement> | React.PointerEvent<SVGSVGElement>): Point | null {
    const svg = event.currentTarget
    const p = svg.createSVGPoint()
    p.x = event.clientX
    p.y = event.clientY
    const ctm = svg.getScreenCTM()
    if (!ctm) return null
    const t = p.matrixTransform(ctm.inverse())
    return { x: t.x, y: t.y }
  }

  function handleWheel(event: React.WheelEvent<SVGSVGElement>) {
    event.preventDefault()
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
    setZoom((prev) => clamp(prev * factor, 0.6, 5))
  }

  function handleBoardPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return
    setDragStart({ x: event.clientX, y: event.clientY, center: viewCenter, moved: false })
  }

  function panBoardFromPointer(event: React.PointerEvent<SVGSVGElement>) {
    if (!dragStart) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const rawDx = event.clientX - dragStart.x
    const rawDy = event.clientY - dragStart.y
    const moved = dragStart.moved || Math.hypot(rawDx, rawDy) > 4
    setViewCenter({
      x: clamp(dragStart.center.x - (rawDx * viewBoxWidth) / bounds.width, viewBoxWidth / 2, width - viewBoxWidth / 2),
      y: clamp(dragStart.center.y - (rawDy * viewBoxHeight) / bounds.height, viewBoxHeight / 2, height - viewBoxHeight / 2),
    })
    if (!dragStart.moved && moved) setDragStart({ ...dragStart, moved: true })
  }

  function addDraftPointAt(snapped: Point) {
    if (role !== 'admin' || gameStarted || !isAddingTerritory || isValidatingTerritory) return
    if (draftPoints.length >= 3 && distance(snapped, draftPoints[0]) <= tokenSpacing * 0.55) {
      validateTerritory()
      return
    }
    const last = draftPoints[draftPoints.length - 1]
    if (last && distance(snapped, last) < tokenSpacing * 0.35) return
    setDraftPoints((prev) => dedupePoints([...prev, snapped]))
  }

  function addDraftPointFromPointer(event: React.PointerEvent<SVGSVGElement>) {
    if (role !== 'admin' || gameStarted || !isAddingTerritory || isValidatingTerritory) return
    const point = clientToSvg(event)
    if (!point) return
    addDraftPointAt(nearestSnapPoint(point))
  }

  function handleExistingVertexClick(point: Point, event: React.PointerEvent<SVGCircleElement>) {
    event.stopPropagation()
    event.preventDefault()
    setDragStart(null)
    addDraftPointAt(point)
  }

  function handleBoardPointerUp(event: React.PointerEvent<SVGSVGElement>) {
    if (tokenLayoutDrag) {
      setTokenLayoutDrag(null)
      scheduleSave(true)
    }
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.classList.contains('existing-vertex-marker')) {
      setDragStart(null)
      return
    }
    if (dragStart && !dragStart.moved) addDraftPointFromPointer(event)
    setDragStart(null)
  }

  function validateTerritory() {
    if (isValidatingTerritory) return
    if (!isAddingTerritory) {
      setMessage('Active le mode ajout de territoire')
      return
    }
    if (draftPoints.length < 3) {
      setMessage('Il faut au moins 3 points')
      return
    }
    const validationStart = perfStart()
    setIsValidatingTerritory(true)
    window.requestAnimationFrame(() => {
      const fastPhaseStart = perfStart()
      let candidate = expandDraftAlongBoundaries(draftPoints, territories, snapThreshold, edgeSnapThreshold)
      const closingChain = insertBorderChainBetweenPoints(
        candidate[candidate.length - 1],
        candidate[0],
        territories,
        snapThreshold,
        edgeSnapThreshold,
      )
      candidate = dedupePoints([...candidate, ...closingChain])
      if (candidate.length < 3) {
        setMessage('Territoire invalide')
        setIsValidatingTerritory(false)
        perfLog('validateTerritory.invalidFast', validationStart)
        return
      }
      candidate = dedupePoints(candidate.map((point) => quantizePoint(point)))
      if (territories.length > 0) {
        const neighborIds = collectCandidateNeighborIds(candidate, territoryEdgeMap, territoryVertexOwnerMap)
        if (neighborIds.size === 0) {
          setMessage('Le territoire doit partager une frontière avec un territoire existant')
          setIsValidatingTerritory(false)
          perfLog('validateTerritory.notAdjacent', validationStart)
          return
        }
      }
      perfLog('validateTerritory.fastPhase', fastPhaseStart, { draftPoints: draftPoints.length, candidate: candidate.length })
      runWhenIdle(() => {
        const idlePhaseStart = perfStart()
        try {
          const hasOverlaps = (points: Point[]) => {
            const candidateBounds = boundsOf(points)
            return territories.some((territory) => {
              const territoryBoundsValue = territoryBounds.get(territory.id)
              if (territoryBoundsValue && !boundsIntersect(candidateBounds, territoryBoundsValue, 1)) return false
              return polygonsOverlap(points, territory.points)
            })
          }
          let overlaps = hasOverlaps(candidate)
          if (overlaps) {
            const repaired = dedupePoints(
              adaptNewPolygon(candidate).map((point) => normalizePointOnMap(point, territories, snapThreshold, edgeSnapThreshold)),
            )
            if (repaired.length < 3) {
              setMessage('Territoire invalide')
              perfLog('validateTerritory.invalidRepair', validationStart)
              return
            }
            candidate = repaired
            overlaps = hasOverlaps(candidate)
          }
          if (overlaps) {
            setMessage('Superposition trop importante, reprends le tracé')
            perfLog('validateTerritory.overlapRejected', validationStart)
            return
          }
          const id = `z${territories.length + 1}`
          const neighborIds = collectCandidateNeighborIds(candidate, territoryEdgeMap, territoryVertexOwnerMap)
          const territory: Territory = { id, name: nextTerritoryName(territories), points: candidate, neighbors: [], spawn: false }
          startTransition(() => {
            setTerritories((prev) => appendTerritoryWithNeighbors(prev, territory, neighborIds))
            setDraftPoints([])
            setSelectedTerritoryId(id)
            setMessage(`Territoire ${id} ajouté. Continue le tracé ou désactive le mode.`)
          })
          perfLog('validateTerritory.idlePhase', idlePhaseStart, { candidate: candidate.length })
          requestAnimationFrame(() => perfLog('validateTerritory.totalToPaint', validationStart, { territories: territories.length + 1 }))
        } finally {
          setIsValidatingTerritory(false)
        }
      })
    })
  }

  function removeLastDraftPoint() {
    setDraftPoints((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev))
  }

  function startAddTerritoryMode() {
    setIsAddingTerritory((prev) => {
      const next = !prev
      if (next) {
        setDraftPoints([])
        setMessage('Mode ajout actif: clique sur la carte pour poser les points')
      } else {
        setDraftPoints([])
        setMessage('Mode ajout désactivé')
      }
      return next
    })
  }

  function cancelAddTerritoryMode() {
    setIsAddingTerritory(false)
    setDraftPoints([])
    setMessage('Mode ajout désactivé')
  }

  function toggleSpawn(territoryId: string) {
    const toggleStart = perfStart()
    runWhenIdle(() => {
      startTransition(() => {
        setTerritories((prev) => prev.map((territory) => (territory.id === territoryId ? { ...territory, spawn: !territory.spawn } : territory)))
      })
      requestAnimationFrame(() => perfLog('toggleSpawn.toPaint', toggleStart, { territoryId }))
    })
  }

  function deleteTerritory(id: string) {
    setTerritories((prev) => recalculateNeighbors(prev.filter((territory) => territory.id !== id)))
    setCities((prev) => prev.filter((city) => city.territoryId !== id))
    setSoldiers((prev) => prev.filter((soldier) => soldier.territoryId !== id))
    setFarms((prev) => prev.filter((farm) => farm.territoryId !== id))
    setColombs((prev) => prev.filter((colomb) => colomb.territoryId !== id))
    setConstructions((prev) => prev.filter((order) => order.territoryId !== id))
    if (selectedTerritoryId === id) setSelectedTerritoryId(null)
  }

  function addIcon(type: keyof IconLibrary, event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const asset: IconAsset = { id: `${type}-${Date.now()}`, label: file.name.replace(/\.[^.]+$/, ''), dataUrl: String(reader.result) }
      setIcons((prev) => ({ ...prev, [type]: [...prev[type], asset] }))
    }
    reader.readAsDataURL(file)
    event.target.value = ''
  }

  function uploadBackground(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setBackgroundImage(String(reader.result))
    reader.readAsDataURL(file)
    event.target.value = ''
  }

  function downloadBoard() {
    const payload = buildSaveFile()
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = payload.gameStarted ? 'partie-strategie.json' : 'plateau-strategie.json'
    link.click()
    URL.revokeObjectURL(link.href)
    setMessage(payload.gameStarted ? 'Partie exportée (état complet)' : 'Plateau exporté')
  }

  function importBoard(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = parseSaveFile(JSON.parse(String(reader.result)), icons)
        if (!parsed) {
          setMessage('Fichier invalide')
          return
        }
        applySaveFile(parsed)
        setMessage(parsed.gameStarted ? 'Partie restaurée depuis le fichier' : 'Plateau importé')
      } catch {
        setMessage('Fichier non lisible')
      }
    }
    reader.readAsText(file)
    event.target.value = ''
  }

  async function endGame() {
    if (!gameStarted) return
    const endedGameId = activeGameId ?? selectedJoinGameId
    persistLastGameId(null)
    skipNextSaveRef.current = true
    boardSyncedRef.current = false
    setGameStarted(false)
    setCities([])
    setSoldiers([])
    setFarms([])
    setColombs([])
    setConstructions([])
    setBattleAftermath([])
    setFogMemoryByPlayer({})
    setDraftOrders(emptyOrderBatch())
    setPendingOrdersByPlayer({})
    setTokenPositionOverrides({})
    setPlayersSubmitted(new Set())
    setMovedSoldiers(new Set())
    setTurnNumber(1)
    setTurnIndex(0)
    setSelectedMoveSoldierId(null)
    setSelectedTerritoryId(null)
    setSessionJoined(false)
    setSessionActive(false)
    setActiveGameId(null)
    setSelectedJoinGameId(null)
    setMessage('Partie terminée — retour au mode édition')
    if (endedGameId) {
      try {
        await endGameSession(endedGameId)
      } catch {
        try {
          await deleteGameSession(endedGameId)
        } catch {
          undefined
        }
      }
    }
    refreshGamesList()
  }

  async function launchGame() {
    if (spawnTerritories.length < 2) {
      setMessage('Définis au moins 2 points de spawn')
      return
    }
    if (isLaunching) return
    const count = clamp(playerCount, 2, spawnTerritories.length)
    const shuffled = [...spawnTerritories].sort(() => Math.random() - 0.5)
    const selectedSpawns = shuffled.slice(0, count)
    const nextCities: City[] = selectedSpawns.map((territory, index) => ({
      id: `city-${Date.now()}-${index}`,
      owner: index + 1,
      territoryId: territory.id,
      iconId: selectedCityIconId,
      gold: 5,
      grain: 5,
    }))
    const neighborsAtStart = buildFuzzyNeighborMap(territories)
    const nextFarms: Farm[] = []
    nextCities.forEach((city) => {
      const neighborIds = [...(neighborsAtStart.get(city.territoryId) ?? new Set<string>())]
      const neighborCandidates = neighborIds.filter(
        (id) => id !== city.territoryId && !nextCities.some((otherCity) => otherCity.territoryId === id),
      )
      const candidates = neighborCandidates
      const farmTerritoryId = pickRandom(candidates)
      if (!farmTerritoryId) return
      nextFarms.push({
        id: `farm-${city.owner}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        owner: city.owner,
        territoryId: farmTerritoryId,
        layoutSeed: Math.random(),
      })
    })
    const password = protectWithPassword ? launchPassword.trim() || null : null
    const snapshot: GameSnapshot = {
      gameMode,
      password,
      gameStarted: true,
      playerCount: count,
      turnNumber: 1,
      turnIndex: 0,
      backgroundImage,
      territories,
      icons,
      cities: nextCities,
      soldiers: [],
      farms: nextFarms,
      colombs: [],
      constructions: [],
      battleAftermath: [],
      fogMemoryByPlayer: {},
      movedSoldiers: [],
      playersSubmitted: [],
      pendingOrdersByPlayer: {},
      tokenPositionOverrides: {},
      selectedSoldierIconId,
      selectedCityIconId,
      selectedColombIconId,
    }
    setIsLaunching(true)
    setTokenPositionOverrides({})
    skipNextSaveRef.current = true
    boardSyncedRef.current = false
    setPlayerCount(count)
    setCities(nextCities)
    setSoldiers([])
    setColombs([])
    setConstructions([])
    setBattleAftermath([])
    setFogMemoryByPlayer({})
    setFarms(nextFarms)
    setDraftOrders(emptyOrderBatch())
    setPendingOrdersByPlayer({})
    setPlayersSubmitted(new Set())
    setTurnIndex(0)
    setTurnNumber(1)
    setGameStarted(true)
    setSessionJoined(true)
    setSessionActive(true)
    setMovedSoldiers(new Set())
    setMessage('Partie lancée')
    setIsLaunching(false)

    try {
      const response = await launchGameSession(gameLaunchName.trim() || `Partie ${availableGames.length + 1}`, password, snapshot)
      setActiveGameId(response.gameId)
      activeGameIdRef.current = response.gameId
      setSessionVersion(response.version)
      sessionVersionRef.current = response.version
      boardSyncedRef.current = true
      skipNextSaveRef.current = true
      if (response.gameId) {
        setSelectedJoinGameId(response.gameId)
        persistLastGameId(response.gameId)
      }
      await refreshGamesList()
      setMessage(password ? 'Partie publiée (mot de passe requis pour rejoindre)' : 'Partie publiée')
    } catch {
      setMessage('Partie locale active (serveur indisponible)')
    }
  }

  async function joinSession(gameId?: string) {
    const targetId = gameId ?? selectedJoinGameId
    if (!targetId) {
      setMessage('Sélectionne une partie dans la liste en bas')
      return
    }
    if (isJoining) return
    const listing = availableGames.find((game) => game.id === targetId)
    setIsJoining(true)
    try {
      const response = await joinGameSession(targetId, listing?.requiresPassword ? joinPassword : null)
      if (!response.snapshot?.gameStarted) {
        setMessage('Aucune partie active')
        return
      }
      completeSessionJoin(response, joinAsPlayer)
      setMessage(`Connecté à ${listing?.name ?? 'la partie'} (${role === 'admin' ? 'admin' : `joueur ${joinAsPlayer}`})`)
    } catch (error) {
      if (error instanceof Error && error.message === 'wrong_password') {
        setMessage('Mot de passe incorrect')
        return
      }
      setMessage('Impossible de rejoindre la partie')
    } finally {
      setIsJoining(false)
    }
  }

  function actingPlayerNumber() {
    return role === 'player' ? activePlayer : currentPlayer
  }

  function playerOrderBatch(player: number): PlayerOrderBatch {
    if (playersSubmitted.has(player)) return pendingOrdersByPlayer[player] ?? emptyOrderBatch()
    if (player === actingPlayerNumber()) return draftOrders
    return emptyOrderBatch()
  }

  function canIssueOrders() {
    if (gameMode === 'admin_controlled' && role === 'player') return false
    return canPlayerIssueOrders(
      gameStarted,
      playerCount,
      playersSubmitted.size,
      actingPlayerNumber(),
      currentPlayer,
      playersSubmitted,
    )
  }

  function canAdminResolve() {
    return role === 'admin' && gameStarted && playersSubmitted.size >= playerCount
  }

  function isDomainInSeigneurie(territoryId: string, player: number) {
    return ownershipMap.get(territoryId) === player
  }

  function isDomainNeutral(territoryId: string) {
    return !ownershipMap.has(territoryId)
  }

  function isCurrentPlayerTurn() {
    return canIssueOrders()
  }

  function submitPlayerOrders(player: number) {
    setPendingOrdersByPlayer((prev) => ({ ...prev, [player]: draftOrders }))
    const nextSubmitted = new Set(playersSubmitted)
    nextSubmitted.add(player)
    setPlayersSubmitted(nextSubmitted)
    setDraftOrders(emptyOrderBatch())
    setSelectedMoveSoldierId(null)
    setSelectedColombMoveId(null)
    if (nextSubmitted.size >= playerCount) {
      setMessage(`Tous les joueurs ont validé (${nextSubmitted.size}/${playerCount}). Admin : appliquer les ordres.`)
    } else {
      const nextIndex = (turnIndex + 1) % playerCount
      setTurnIndex(nextIndex)
      setMessage(`Ordres du joueur ${player} enregistrés. Au tour du joueur ${playersInGame[nextIndex]}.`)
    }
    persistGameToServer()
  }

  function resolveAllPendingOrders() {
    if (isResolvingTurn) return
    setIsResolvingTurn(true)
    resolveInProgressRef.current = true
    const state = {
      cities: cities.map((city) => ({ ...city })),
      soldiers: soldiers.map((soldier) => ({ ...soldier })),
      farms: [...farms],
      colombs: [...colombs],
      constructions: [...constructions],
    }
    let combatAftermath: AftermathMarker[] = []

    const applyBuild = (build: PendingBuildOrder) => {
      const city = state.cities.find((item) => item.id === build.sourceCityId)
      if (!city) return
      if (build.kind === 'soldier') {
        if (city.grain < SOLDIER_COST_GRAIN) return
        city.grain = clamp(city.grain - SOLDIER_COST_GRAIN, 0, MAX_RESERVE_GRAIN)
      } else if (build.kind === 'farm') {
        if (city.gold < FARM_COST_GOLD) return
        city.gold = clamp(city.gold - FARM_COST_GOLD, 0, MAX_ROYAUX_OR)
      } else {
        if (city.gold < COLOMB_COST_GOLD || city.grain < COLOMB_COST_GRAIN) return
        city.gold = clamp(city.gold - COLOMB_COST_GOLD, 0, MAX_ROYAUX_OR)
        city.grain = clamp(city.grain - COLOMB_COST_GRAIN, 0, MAX_RESERVE_GRAIN)
      }
      state.constructions.push(pendingBuildToConstruction(build))
    }

    const applyFoundCity = (found: PendingFoundCityOrder) => {
      const colomb = state.colombs.find((item) => item.id === found.colombId)
      if (!colomb || colomb.territoryId !== found.territoryId) return
      if (state.cities.some((city) => city.territoryId === found.territoryId)) return
      const ownership = computeSeigneurieOwnership(state.cities, territoryById, fuzzyNeighborMap)
      const territoryOwner = ownership.get(found.territoryId)
      if (territoryOwner !== undefined && territoryOwner !== found.owner) return
      state.colombs = state.colombs.filter((item) => item.id !== found.colombId)
      state.constructions.push(pendingFoundToConstruction(found))
    }

    const applyMove = (move: PendingMoveOrder) => {
      const soldier = state.soldiers.find((item) => item.id === move.soldierId)
      if (!soldier) return
      if (!isNeighborTerritory(soldier.territoryId, move.targetTerritoryId)) return
      soldier.territoryId = move.targetTerritoryId
    }

    const applyColombMove = (move: PendingColombMoveOrder) => {
      const colomb = state.colombs.find((item) => item.id === move.colombId)
      if (!colomb) return
      if (!isNeighborTerritory(colomb.territoryId, move.targetTerritoryId)) return
      colomb.territoryId = move.targetTerritoryId
    }

    const allMoves: PendingMoveOrder[] = []
    for (let player = 1; player <= playerCount; player += 1) {
      const batch = pendingOrdersByPlayer[player] ?? emptyOrderBatch()
      allMoves.push(...batch.moves)
    }
    const crossing = resolveCrossingMoves(state.soldiers, allMoves)
    combatAftermath = [...crossing.aftermath]
    state.soldiers = state.soldiers.filter((soldier) => !crossing.removedSoldierIds.has(soldier.id))
    const crossingMovesAllowed = new Set(crossing.movesToApply.map((move) => move.soldierId))

    for (let player = 1; player <= playerCount; player += 1) {
      const batch = pendingOrdersByPlayer[player] ?? emptyOrderBatch()
      batch.builds.forEach(applyBuild)
      batch.foundCities.forEach(applyFoundCity)
      batch.moves.forEach((move) => {
        if (crossingMovesAllowed.has(move.soldierId)) applyMove(move)
      })
      batch.colombMoves.forEach(applyColombMove)
    }

    const afterCombat = resolveBattlesAfterMoves({
      soldiers: state.soldiers,
      colombs: state.colombs,
      cities: state.cities,
      farms: state.farms,
      constructions: state.constructions,
    })
    combatAftermath = [...combatAftermath, ...afterCombat.aftermath]
    state.soldiers = afterCombat.soldiers
    state.colombs = afterCombat.colombs
    state.cities = afterCombat.cities
    state.farms = afterCombat.farms
    state.constructions = afterCombat.constructions

    let nextCities = state.cities.map((city) => ({
      ...city,
      gold: clamp(city.gold + 1, 0, MAX_ROYAUX_OR),
      grain: clamp(city.grain + 1, 0, MAX_RESERVE_GRAIN),
    }))
    state.farms.forEach((farm) => {
      nextCities = repatriateGrainToCitiesBatch(nextCities, farm.owner, 1, farm.territoryId, territoryById)
    })

    const { completing, remaining } = tickConstructions(state.constructions)
    let entityState = {
      soldiers: [...state.soldiers],
      farms: [...state.farms],
      colombs: [...state.colombs],
      cities: nextCities,
    }
    for (const order of completing) {
      entityState = applyConstructionCompletion(order, entityState)
    }

    const nextOwnership = computeSeigneurieOwnership(entityState.cities, territoryById, fuzzyNeighborMap)
    const nextFogMemory = refreshAllPlayersFogMemory(
      fogMemoryByPlayer,
      playerCount,
      nextOwnership,
      fuzzyNeighborMap,
      entityState.soldiers,
      entityState.colombs,
      entityState.cities,
      entityState.farms,
      remaining,
    )

    startTransition(() => {
      setTurnNumber((turn) => turn + 1)
      setCities(entityState.cities)
      setSoldiers(entityState.soldiers)
      setFarms(entityState.farms)
      setColombs(entityState.colombs)
      setConstructions(remaining)
      setBattleAftermath(combatAftermath)
      setFogMemoryByPlayer(nextFogMemory)
      setPendingOrdersByPlayer({})
      setPlayersSubmitted(new Set())
      setDraftOrders(emptyOrderBatch())
      setMovedSoldiers(new Set())
      setTurnIndex(0)
      setMessage('Tous les ordres ont été appliqués. Les combats sur cases partagées ont été résolus. Nouveau mois — au tour du joueur 1.')
    })
    void executeSave().finally(() => {
      resolveInProgressRef.current = false
      setIsResolvingTurn(false)
    })
  }

  function endTurn() {
    if (!gameStarted) return
    if (canAdminResolve()) {
      resolveAllPendingOrders()
      return
    }
    const player = actingPlayerNumber()
    if (!canIssueOrders()) {
      if (gameMode === 'admin_controlled' && role === 'player') {
        setMessage("Mode observateur: seul l'admin peut donner des ordres.")
        return
      }
      if (playersSubmitted.has(player)) setMessage('Tes ordres sont déjà enregistrés pour ce mois.')
      else setMessage("Ce n'est pas ton tour")
      return
    }
    submitPlayerOrders(player)
  }

  function orderSoldierTraining() {
    if (!gameStarted || !selectedTerritory || !canIssueOrders()) return
    const player = actingPlayerNumber()
    const city = cities.find((item) => item.territoryId === selectedTerritory.id && item.owner === player)
    if (!city) {
      setMessage('Il faut une ville sur ce domaine')
      return
    }
    const reservations = computeResourceReservations(playerOrderBatch(player))
    if (cityResourcesAfterReservations(city, reservations).grain < SOLDIER_COST_GRAIN) {
      setMessage(`Pas assez de réserve de grain (coût: ${SOLDIER_COST_GRAIN})`)
      return
    }
    const orderId = `build-${Date.now()}`
    const order: PendingBuildOrder = {
      id: orderId,
      owner: player,
      kind: 'soldier',
      territoryId: selectedTerritory.id,
      sourceCityId: city.id,
      iconId: selectedSoldierIconId,
    }
    setDraftOrders((prev) => ({ ...prev, builds: [...prev.builds, order] }))
    setMessage(
      `Ordre planifié : former une troupe (${SOLDIER_TRAIN_TURNS} mois) — valide tes ordres pour les enregistrer`,
    )
  }

  function orderFarmConstruction() {
    if (!gameStarted || !selectedTerritory || !canIssueOrders()) return
    const player = actingPlayerNumber()
    const orders = playerOrderBatch(player)
    const reservations = computeResourceReservations(orders)
    if (!isDomainInSeigneurie(selectedTerritory.id, player)) {
      setMessage('Le domaine agricole doit être construit dans ta seigneurie')
      return
    }
    if (domainBuildingSlotsUsed(selectedTerritory.id, cities, farms, constructions, orders) >= MAX_BUILDINGS_PER_DOMAIN) {
      setMessage('Ce domaine possède déjà 3 bâtiments')
      return
    }
    const sourceCity = findFarmPayingCity(player, selectedTerritory.id, cities, territoryById, reservations)
    if (!sourceCity) {
      setMessage(`Pas assez de royaux d'or (coût: ${FARM_COST_GOLD})`)
      return
    }
    const orderId = `build-${Date.now()}`
    const order: PendingBuildOrder = {
      id: orderId,
      owner: player,
      kind: 'farm',
      territoryId: selectedTerritory.id,
      sourceCityId: sourceCity.id,
      iconId: 'farm',
    }
    setDraftOrders((prev) => ({ ...prev, builds: [...prev.builds, order] }))
    setMessage(`Ordre planifié : domaine agricole (${FARM_BUILD_TURNS} mois) — valide tes ordres pour les enregistrer`)
  }

  function orderColombTraining() {
    if (!gameStarted || !selectedTerritory || !canIssueOrders()) return
    const player = actingPlayerNumber()
    const city = cities.find((item) => item.territoryId === selectedTerritory.id && item.owner === player)
    if (!city) {
      setMessage('Il faut une ville sur ce domaine pour former un colomb')
      return
    }
    const reservations = computeResourceReservations(playerOrderBatch(player))
    const available = cityResourcesAfterReservations(city, reservations)
    if (available.gold < COLOMB_COST_GOLD || available.grain < COLOMB_COST_GRAIN) {
      setMessage(`Coût: ${COLOMB_COST_GOLD} royaux d'or et ${COLOMB_COST_GRAIN} réserve de grain`)
      return
    }
    const orderId = `build-${Date.now()}`
    const order: PendingBuildOrder = {
      id: orderId,
      owner: player,
      kind: 'colomb',
      territoryId: selectedTerritory.id,
      sourceCityId: city.id,
      iconId: selectedColombIconId,
    }
    setDraftOrders((prev) => ({ ...prev, builds: [...prev.builds, order] }))
    setMessage(`Ordre planifié : colomb (${COLOMB_TRAIN_TURNS} mois) — valide tes ordres pour les enregistrer`)
  }

  function territoryHasCityOrFoundation(territoryId: string, orders: PlayerOrderBatch) {
    if (cities.some((city) => city.territoryId === territoryId)) return true
    if (constructions.some((order) => order.territoryId === territoryId && order.kind === 'city')) return true
    if (orders.foundCities.some((order) => order.territoryId === territoryId)) return true
    return false
  }

  function foundCityWithColomb() {
    if (!gameStarted || !selectedTerritory || !canIssueOrders()) return
    const player = actingPlayerNumber()
    const colomb = colombs.find((item) => item.territoryId === selectedTerritory.id && item.owner === player)
    if (!colomb) {
      setMessage('Il faut un colomb sur ce domaine')
      return
    }
    if (!isDomainInSeigneurie(selectedTerritory.id, player) && !isDomainNeutral(selectedTerritory.id)) {
      setMessage('Impossible de fonder une ville sur un territoire ennemi')
      return
    }
    const orders = playerOrderBatch(player)
    if (territoryHasCityOrFoundation(selectedTerritory.id, orders)) {
      setMessage('Une ville existe déjà sur ce domaine ou est en cours de fondation')
      return
    }
    const order: PendingFoundCityOrder = {
      id: `found-${Date.now()}`,
      owner: player,
      colombId: colomb.id,
      territoryId: selectedTerritory.id,
      cityIconId: selectedCityIconId,
    }
    setDraftOrders((prev) => ({ ...prev, foundCities: [...prev.foundCities, order] }))
    setSelectedColombMoveId(null)
    setMessage(`Ordre planifié : fonder une ville (${CITY_FOUND_TURNS} mois, le colomb sera perdu) — valide tes ordres`)
  }

  function selectColombForMove(colombId: string, event: React.MouseEvent<SVGElement>) {
    event.stopPropagation()
    if (!gameStarted || !canIssueOrders()) return
    const colomb = colombs.find((item) => item.id === colombId)
    const player = actingPlayerNumber()
    if (!colomb || colomb.owner !== player) {
      setMessage("Ce n'est pas ton colomb")
      return
    }
    if (draftOrders.colombMoves.some((move) => move.colombId === colombId)) {
      setMessage('Ce colomb a déjà un ordre de déplacement')
      return
    }
    setSelectedMoveSoldierId(null)
    setSelectedColombMoveId(colombId)
    setMessage('Clique sur une case adjacente pour déplacer le colomb')
  }

  function moveColombToTerritory(colombId: string, targetTerritoryId: string) {
    const colomb = colombs.find((item) => item.id === colombId)
    if (!colomb) return false
    const player = actingPlayerNumber()
    if (!canIssueOrders() || colomb.owner !== player) {
      setMessage("Ce n'est pas ton tour")
      return false
    }
    if (draftOrders.colombMoves.some((move) => move.colombId === colomb.id)) {
      setMessage('Ce colomb a déjà un ordre de déplacement')
      return false
    }
    if (colomb.territoryId === targetTerritoryId) return false
    if (!isNeighborTerritory(colomb.territoryId, targetTerritoryId)) {
      setMessage('La case de destination doit être adjacente')
      return false
    }
    setDraftOrders((prev) => ({
      ...prev,
      colombMoves: [
        ...prev.colombMoves.filter((move) => move.colombId !== colomb.id),
        { id: `colomb-move-${Date.now()}`, colombId: colomb.id, targetTerritoryId },
      ],
    }))
    setSelectedColombMoveId(null)
    setMessage('Ordre planifié : déplacement du colomb — valide tes ordres')
    return true
  }

  function layoutPointForEntity(territoryId: string, entityKey: string) {
    const override = tokenPositionOverrides[entityKey]
    if (override) return tokenAnchor(territoryId, override)
    const point = tokenPositionMap.get(entityKey)
    if (!point) {
      const territory = territoryById[territoryId]
      return territory ? tokenAnchor(territoryId, territoryInteriorPoint(territory.points)) : { x: 0, y: 0 }
    }
    return tokenAnchor(territoryId, point)
  }

  function adminTokenLayoutPointerDown(entityKey: string, territoryId: string, event: React.PointerEvent<SVGElement>) {
    if (role !== 'admin') return
    event.stopPropagation()
    event.preventDefault()
    setDragStart(null)
    setTokenLayoutDrag({ entityKey, territoryId })
  }

  function handleBoardPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (tokenLayoutDrag) {
      const point = clientToSvg(event)
      if (!point) return
      const territory = territoryById[tokenLayoutDrag.territoryId]
      if (!territory) return
      const constrained = constrainPointInsideTerritory(point, territory.points, tokenMargin())
      setTokenPositionOverrides((prev) => ({ ...prev, [tokenLayoutDrag.entityKey]: constrained }))
      return
    }
    panBoardFromPointer(event)
  }

  function displayConstructionPosition(order: ConstructionOrder) {
    return layoutPointForEntity(order.territoryId, `construction:${order.id}`)
  }

  function displayTokenPosition(territoryId: string, kind: DragToken['kind'], id: string) {
    return layoutPointForEntity(territoryId, `${kind}:${id}`)
  }

  function collectVisibleMoveOrders(): PendingMoveOrder[] {
    if (!gameStarted) return []
    let moves: PendingMoveOrder[]
    if (role === 'admin') {
      const committed = Object.values(pendingOrdersByPlayer).flatMap((batch) => batch.moves)
      moves = canIssueOrders() ? [...committed, ...draftOrders.moves] : committed
    } else if (playersSubmitted.has(activePlayer)) {
      moves = pendingOrdersByPlayer[activePlayer]?.moves ?? []
    } else {
      moves = draftOrders.moves
    }
    if (role === 'player') {
      return moves.filter((move) => soldiers.find((item) => item.id === move.soldierId)?.owner === activePlayer)
    }
    return moves
  }

  function collectVisibleColombMoveOrders(): PendingColombMoveOrder[] {
    if (!gameStarted) return []
    let moves: PendingColombMoveOrder[]
    if (role === 'admin') {
      const committed = Object.values(pendingOrdersByPlayer).flatMap((batch) => batch.colombMoves)
      moves = canIssueOrders() ? [...committed, ...draftOrders.colombMoves] : committed
    } else if (playersSubmitted.has(activePlayer)) {
      moves = pendingOrdersByPlayer[activePlayer]?.colombMoves ?? []
    } else {
      moves = draftOrders.colombMoves
    }
    if (role === 'player') {
      return moves.filter((move) => colombs.find((item) => item.id === move.colombId)?.owner === activePlayer)
    }
    return moves
  }

  function selectSoldierForMove(soldierId: string, event: React.MouseEvent<SVGElement>) {
    event.stopPropagation()
    if (!gameStarted || !canIssueOrders()) return
    const soldier = soldiers.find((item) => item.id === soldierId)
    const player = actingPlayerNumber()
    if (!soldier || soldier.owner !== player) {
      setMessage("Ce n'est pas ta troupe")
      return
    }
    if (draftOrders.moves.some((move) => move.soldierId === soldierId)) {
      setMessage('Cette troupe a déjà un ordre de déplacement enregistré')
      return
    }
    setSelectedColombMoveId(null)
    setSelectedMoveSoldierId(soldierId)
    setMessage('Clique sur une case adjacente pour déplacer la troupe')
  }

  function tokenAnchor(territoryId: string, point: Point) {
    const territory = territoryById[territoryId]
    if (!territory) return point
    return constrainPointInsideTerritory(point, territory.points, tokenMargin())
  }

  function isNeighborTerritory(fromId: string, toId: string) {
    if (fromId === toId) return true
    return fuzzyNeighborMap.get(fromId)?.has(toId) ?? false
  }

  function moveSoldierToTerritory(soldierId: string, targetTerritoryId: string) {
    const soldier = soldiers.find((item) => item.id === soldierId)
    if (!soldier) return false
    const player = actingPlayerNumber()
    if (!canIssueOrders() || soldier.owner !== player) {
      setMessage("Ce n'est pas ton tour")
      return false
    }
    if (draftOrders.moves.some((move) => move.soldierId === soldier.id)) {
      setMessage('Cette troupe a déjà un ordre de déplacement enregistré')
      return false
    }
    if (soldier.territoryId === targetTerritoryId) {
      return false
    }
    if (!isNeighborTerritory(soldier.territoryId, targetTerritoryId)) {
      setMessage('La case de destination doit être adjacente')
      return false
    }
    const enemyOnTarget = soldiers.some((item) => item.territoryId === targetTerritoryId && item.owner !== player)
    if (enemyOnTarget) {
      setMessage('Ordre vers une case ennemie — combat possible à la résolution du mois')
    }
    setDraftOrders((prev) => ({
      ...prev,
      moves: [
        ...prev.moves.filter((move) => move.soldierId !== soldier.id),
        { id: `move-${Date.now()}`, soldierId: soldier.id, targetTerritoryId, attack: false },
      ],
    }))
    setSelectedMoveSoldierId(null)
    setMessage('Ordre planifié : déplacement — valide tes ordres pour les enregistrer')
    return true
  }

  function handleTerritorySelect(territoryId: string) {
    if (selectedColombMoveId && gameStarted && canIssueOrders()) {
      const colomb = colombs.find((item) => item.id === selectedColombMoveId)
      if (colomb?.territoryId === territoryId) {
        setSelectedTerritoryId(territoryId)
        return
      }
      if (moveColombToTerritory(selectedColombMoveId, territoryId)) {
        setSelectedTerritoryId(territoryId)
        return
      }
      return
    }
    if (selectedMoveSoldierId && gameStarted && canIssueOrders()) {
      const soldier = soldiers.find((item) => item.id === selectedMoveSoldierId)
      if (soldier?.territoryId === territoryId) {
        setSelectedTerritoryId(territoryId)
        return
      }
      if (moveSoldierToTerritory(selectedMoveSoldierId, territoryId)) {
        setSelectedTerritoryId(territoryId)
        return
      }
      return
    }
    setSelectedMoveSoldierId(null)
    setSelectedColombMoveId(null)
    setSelectedTerritoryId(territoryId)
  }

  function territoryOwner(territoryId: string) {
    return ownershipMap.get(territoryId) ?? null
  }

  function territoryVisibility(territoryId: string) {
    if (!playerVisibility) return 'full' as const
    if (playerVisibility.owned.has(territoryId)) return 'owned' as const
    if (playerVisibility.adjacent.has(territoryId)) return 'adjacent' as const
    if (playerVisibility.allyPresent.has(territoryId)) return 'explored' as const
    if (playerVisibility.memory[territoryId]) return 'memorized' as const
    return 'fog' as const
  }

  function isTerritoryRevealed(territoryId: string) {
    if (role !== 'player' || !gameStarted) return true
    return playerVisibility?.revealed.has(territoryId) ?? false
  }

  function canPlayerSeeUnitOnMap(territoryId: string) {
    return isTerritoryRevealed(territoryId)
  }

  function canPlayerSeeUnitDetails(owner: number, territoryId: string) {
    if (role !== 'player' || !gameStarted) return true
    if (owner !== activePlayer) return false
    return isTerritoryRevealed(territoryId)
  }

  function canShowAftermathMarker(marker: AftermathMarker) {
    const visibility = territoryVisibility(marker.territoryId)
    if (visibility === 'fog') return false
    if (visibility === 'memorized') return true
    return isTerritoryRevealed(marker.territoryId)
  }

  function displayAftermathPosition(marker: AftermathMarker) {
    const key = `aftermath:${marker.id}`
    const point = aftermathPositionMap.get(key)
    if (point) return tokenAnchor(marker.territoryId, point)
    return layoutPointForEntity(marker.territoryId, key)
  }

  function territoryHasDestroyedBuildingAftermath(territoryId: string, kind: AftermathMarker['kind']) {
    return battleAftermath.some((marker) => marker.territoryId === territoryId && marker.kind === kind)
  }

  function constructionIcon(order: ConstructionOrder) {
    if (order.kind === 'farm') return { emoji: '🌾' as const }
    if (order.kind === 'city') return resolveTokenVisual('city', order.iconId, iconById, icons)
    if (order.kind === 'soldier') return resolveTokenVisual('soldier', order.iconId, iconById, icons)
    return resolveTokenVisual('colomb', order.iconId, iconById, icons)
  }

  function aftermathVisuals(marker: AftermathMarker) {
    if (marker.kind === 'farm') return { emoji: '🌾' as const }
    if (marker.kind === 'city' || (marker.kind === 'construction' && marker.constructionKind === 'city')) {
      return resolveTokenVisual('city', marker.iconId ?? 'city-default', iconById, icons)
    }
    if (marker.kind === 'soldier' || (marker.kind === 'construction' && marker.constructionKind === 'soldier')) {
      return resolveTokenVisual('soldier', marker.iconId ?? 'soldier-default', iconById, icons)
    }
    if (marker.kind === 'colomb' || (marker.kind === 'construction' && marker.constructionKind === 'colomb')) {
      return resolveTokenVisual('colomb', marker.iconId ?? 'colomb-default', iconById, icons)
    }
    if (marker.kind === 'construction' && marker.constructionKind === 'farm') return { emoji: '🌾' as const }
    return resolveTokenVisual('colomb', marker.iconId, iconById, icons)
  }

  const unitMoveTargets = useMemo(() => {
    if (!gameStarted) return new Set<string>()
    const acting = role === 'player' ? activePlayer : currentPlayer
    if (playersSubmitted.has(acting) || playersSubmitted.size >= playerCount) return new Set<string>()
    if (selectedMoveSoldierId) {
      const soldier = soldiers.find((item) => item.id === selectedMoveSoldierId)
      if (soldier && soldier.owner === acting) {
        return new Set([...(fuzzyNeighborMap.get(soldier.territoryId) ?? [])])
      }
    }
    if (selectedColombMoveId) {
      const colomb = colombs.find((item) => item.id === selectedColombMoveId)
      if (colomb && colomb.owner === acting) {
        return new Set([...(fuzzyNeighborMap.get(colomb.territoryId) ?? [])])
      }
    }
    return new Set<string>()
  }, [
    selectedMoveSoldierId,
    selectedColombMoveId,
    soldiers,
    colombs,
    activePlayer,
    currentPlayer,
    role,
    gameStarted,
    playersSubmitted,
    playerCount,
    fuzzyNeighborMap,
  ])

  const unitCodesByPlayer = useMemo(() => {
    const map = new Map<number, Map<string, string>>()
    for (let player = 1; player <= playerCount; player += 1) {
      map.set(player, buildUnitCodeMap(player, cities, soldiers, colombs, farms))
    }
    return map
  }, [playerCount, cities, soldiers, colombs, farms])

  function unitCodeFor(entityId: string, owner: number) {
    return unitCodesByPlayer.get(owner)?.get(entityId)
  }

  function visibleUnitCode(entityId: string, owner: number) {
    if (role === 'player' && owner !== activePlayer) return undefined
    return unitCodeFor(entityId, owner)
  }

  const memorizedFogEntries = useMemo(() => {
    if (!playerVisibility) return []
    return Object.entries(playerVisibility.memory).filter(([territoryId]) => {
      if (playerVisibility.owned.has(territoryId)) return false
      if (playerVisibility.adjacent.has(territoryId)) return false
      if (playerVisibility.allyPresent.has(territoryId)) return false
      return true
    })
  }, [playerVisibility])

  const moveHighlightTerritories = useMemo(() => {
    const set = new Set(unitMoveTargets)
    ownQueuedMoveTargets.forEach((id) => set.add(id))
    collectVisibleMoveOrders().forEach((move) => set.add(move.targetTerritoryId))
    collectVisibleColombMoveOrders().forEach((move) => set.add(move.targetTerritoryId))
    return set
  }, [unitMoveTargets, ownQueuedMoveTargets, soldiers, colombs, draftOrders, pendingOrdersByPlayer, role, activePlayer, gameStarted, playersSubmitted, playerCount])

  const selectedTerritoryProductions = useMemo(() => {
    if (!selectedTerritoryId) return []
    const lines: string[] = []
    cities
      .filter((city) => city.territoryId === selectedTerritoryId && (role !== 'player' || city.owner === activePlayer))
      .forEach(() => lines.push('Ville — +1 royaux d\'or et +1 réserve de grain / mois'))
    farms
      .filter((farm) => farm.territoryId === selectedTerritoryId && (role !== 'player' || farm.owner === activePlayer))
      .forEach(() => lines.push('Domaine agricole — +1 réserve de grain / mois'))
    return lines
  }, [selectedTerritoryId, cities, farms, role, activePlayer])

  const draftDisplayPoints = useMemo(() => {
    if (draftPoints.length < 2) return draftPoints
    return expandDraftAlongBoundaries(draftPoints, territories, snapThreshold, edgeSnapThreshold)
  }, [draftPoints, territories, snapThreshold, edgeSnapThreshold])

  const draftLine = draftDisplayPoints.map((point) => `${point.x},${point.y}`).join(' ')
  const actingPlayer = role === 'player' ? activePlayer : currentPlayer
  const playerReadOnlyMode = gameMode === 'admin_controlled' && role === 'player'
  const monthNames = ['Janvier', 'Fevrier', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Aout', 'Septembre', 'Octobre', 'Novembre', 'Decembre']
  const currentMonthIndex = Math.max(0, (turnNumber - 1) % 12)
  const currentYear = Math.max(0, Math.floor((turnNumber - 1) / 12))
  const currentCalendarLabel = `${monthNames[currentMonthIndex]} an ${currentYear}`
  const actingOrders = playerOrderBatch(actingPlayer)
  const actingResourceReservations = useMemo(
    () => computeResourceReservations(actingOrders),
    [actingOrders.builds, actingOrders.moves, actingOrders.foundCities, actingPlayer, playersSubmitted, draftOrders, pendingOrdersByPlayer],
  )
  const selectedCity = selectedTerritory ? cities.find((city) => city.territoryId === selectedTerritory.id) ?? null : null
  const selectedCityForPlayer = selectedTerritory
    ? cities.find((city) => city.territoryId === selectedTerritory.id && city.owner === actingPlayer) ?? null
    : null
  const selectedCityResources = selectedCityForPlayer
    ? cityResourcesAfterReservations(selectedCityForPlayer, actingResourceReservations)
    : null
  const farmPayingCity = useMemo(
    () =>
      selectedTerritory && isDomainInSeigneurie(selectedTerritory.id, actingPlayer)
        ? findFarmPayingCity(actingPlayer, selectedTerritory.id, cities, territoryById, actingResourceReservations)
        : null,
    [selectedTerritory, actingPlayer, cities, territoryById, actingResourceReservations],
  )
  const selectedColombForPlayer = selectedTerritory
    ? colombs.find((colomb) => colomb.territoryId === selectedTerritory.id && colomb.owner === actingPlayer) ?? null
    : null
  const selectedDomainBuildingCount = selectedTerritory
    ? domainBuildingSlotsUsed(selectedTerritory.id, cities, farms, constructions, actingOrders)
    : 0
  const selectedTerritoryConstructions = selectedTerritoryId
    ? layoutConstructions.filter(
        (order) => order.territoryId === selectedTerritoryId && canPlayerSeeUnitDetails(order.owner, order.territoryId),
      )
    : []
  const selectedTerritoryRevealed =
    selectedTerritory &&
    (role !== 'player' || !gameStarted || isTerritoryRevealed(selectedTerritory.id))
  const selectedCityVisible =
    selectedCity && (role !== 'player' || !gameStarted || canPlayerSeeUnitDetails(selectedCity.owner, selectedCity.territoryId))
      ? selectedCity
      : null
  const hoverCityFromTerritory = hoverTerritoryId ? cities.find((city) => city.territoryId === hoverTerritoryId) ?? null : null
  const selectedTerritoryHasOwnInfo =
    Boolean(selectedCityVisible) || selectedTerritoryConstructions.length > 0 || selectedTerritoryProductions.length > 0
  const popupCity =
    role === 'admin' &&
    hoverCityFromTerritory &&
    canPlayerSeeUnitDetails(hoverCityFromTerritory.owner, hoverCityFromTerritory.territoryId) &&
    hoverTerritoryId !== selectedTerritoryId
      ? hoverCityFromTerritory
      : null

  return (
    <main className="app">
      <section className="panel">
        <div className="panel-scroll">
        <h1>Editeur / Partie</h1>

        <div className="group">
          <label>{playerReadOnlyMode ? 'Choix du joueur' : 'Vue de cet onglet'}</label>
          <div className="row view-switch">
            <button type="button" className={role === 'admin' ? 'active' : ''} onClick={selectAdminView}>
              Admin
            </button>
            {(gameStarted || sessionActive || availableGames.length > 0 ? playersInGame : []).map((player) => (
              <button
                key={`view-${player}`}
                type="button"
                className={role === 'player' && activePlayer === player ? 'active' : ''}
                onClick={() => selectPlayerView(player)}
              >
                Joueur {player}
              </button>
            ))}
          </div>
          {role === 'player' && gameStarted && sessionJoined && !playerReadOnlyMode && (
            <p className="message">
              Brouillard de guerre du joueur {activePlayer}
              {playerReadOnlyMode ? ' — mode observateur' : ''}
              {activePlayer === currentPlayer ? ' — c’est ton tour' : ''}
              {playersSubmitted.has(activePlayer) ? ' — ordres enregistrés, en attente des autres joueurs' : ''}
            </p>
          )}
          {availableGames.length > 0 && !sessionJoined && !playerReadOnlyMode && (
            <p className="message">Choisis ta vue puis rejoins une partie dans la liste en bas.</p>
          )}
          {(isReconnecting || isJoining || isResolvingTurn) && (
            <LoadingIndicator
              label={
                isReconnecting
                  ? 'Reconnexion à la partie…'
                  : isJoining
                    ? 'Connexion à la partie…'
                    : 'Application des ordres…'
              }
            />
          )}
          {isSaving && !isReconnecting && !isJoining && !isResolvingTurn && (
            <p className="message sync-hint">Synchronisation…</p>
          )}
          {!playerReadOnlyMode && <p className="message">{message}</p>}
        </div>

        <div className="group sticky-top">
          <label>{playerReadOnlyMode ? currentCalendarLabel : `Tour ${turnNumber} - Joueur ${currentPlayer}`}</label>
          {gameStarted && !playerReadOnlyMode && (
            <p className="message">
              Joueurs prêts : {playersSubmitted.size}/{playerCount}
              {draftOrders.builds.length +
                draftOrders.moves.length +
                draftOrders.colombMoves.length +
                draftOrders.foundCities.length >
              0
                ? ` — ${draftOrders.builds.length + draftOrders.moves.length + draftOrders.colombMoves.length + draftOrders.foundCities.length} ordre(s) local(aux), non envoyé(s) au serveur`
                : canIssueOrders()
                  ? ' — planifie tes ordres puis valide pour les envoyer'
                  : ''}
            </p>
          )}
          {gameStarted && !playerReadOnlyMode && (
            <button
              onClick={endTurn}
              disabled={
                isResolvingTurn ||
                isSaving ||
                playerReadOnlyMode ||
                (playersSubmitted.has(actingPlayerNumber()) && !canAdminResolve())
              }
            >
              {isResolvingTurn ? (
                <>
                  <LoadingSpinner size={14} />
                  En cours…
                </>
              ) : canAdminResolve() ? (
                'Appliquer tous les ordres'
              ) : playersSubmitted.has(actingPlayerNumber()) ? (
                'Ordres enregistrés'
              ) : playerReadOnlyMode ? (
                'Mode observateur'
              ) : (
                'Valider mes ordres'
              )}
            </button>
          )}
        </div>

        {role === 'admin' && (
          <>
            {!gameStarted && (
              <>
                <div className="group">
                  <label>Image de fond</label>
                  <input type="file" accept="image/*" onChange={uploadBackground} />
                </div>

                <div className="group">
                  <label>Construction territoires</label>
                  <div className="row">
                    <button className={isAddingTerritory ? 'active' : ''} onClick={startAddTerritoryMode}>
                      {isAddingTerritory ? 'Désactiver mode ajout' : 'Activer mode ajout'}
                    </button>
                    <button onClick={validateTerritory} disabled={!isAddingTerritory || isValidatingTerritory}>
                      {isValidatingTerritory ? (
                        <>
                          <LoadingSpinner size={14} />
                          Validation…
                        </>
                      ) : (
                        'Valider territoire'
                      )}
                    </button>
                    <button onClick={removeLastDraftPoint} disabled={!isAddingTerritory || isValidatingTerritory || draftPoints.length === 0}>
                      Retirer dernier point
                    </button>
                    <button onClick={cancelAddTerritoryMode} disabled={!isAddingTerritory || isValidatingTerritory}>
                      Annuler ajout
                    </button>
                  </div>
                </div>
              </>
            )}

            {selectedTerritory && (
              <div className="group">
                <label>Domaine sélectionné: {territoryDisplayName(selectedTerritory)} ({selectedTerritory.id})</label>
                {!gameStarted && (
                  <div className="row">
                    <button onClick={() => toggleSpawn(selectedTerritory.id)}>
                      {selectedTerritory.spawn ? 'Retirer spawn' : 'Définir spawn potentiel'}
                    </button>
                    <button className="danger" onClick={() => deleteTerritory(selectedTerritory.id)}>
                      Supprimer territoire sélectionné
                    </button>
                  </div>
                )}
              </div>
            )}

            {!gameStarted && (
              <>
                <div className="group">
                  <label>Chargement icônes</label>
                  <div className="compact-row">
                    <span>Soldat</span>
                    <input type="file" accept="image/*" onChange={(event) => addIcon('soldier', event)} />
                  </div>
                  <div className="compact-row">
                    <span>Ville</span>
                    <input type="file" accept="image/*" onChange={(event) => addIcon('city', event)} />
                  </div>
                  <div className="compact-row">
                    <span>Colomb</span>
                    <input type="file" accept="image/*" onChange={(event) => addIcon('colomb', event)} />
                  </div>
                </div>

                <div className="group">
                  <label>Sélection icônes</label>
                  <select value={selectedSoldierIconId} onChange={(event) => setSelectedSoldierIconId(event.target.value)}>
                    {icons.soldier.map((icon) => (
                      <option key={icon.id} value={icon.id}>
                        {icon.label}
                      </option>
                    ))}
                  </select>
                  <select value={selectedCityIconId} onChange={(event) => setSelectedCityIconId(event.target.value)}>
                    {icons.city.map((icon) => (
                      <option key={icon.id} value={icon.id}>
                        {icon.label}
                      </option>
                    ))}
                  </select>
                  <select value={selectedColombIconId} onChange={(event) => setSelectedColombIconId(event.target.value)}>
                    {icons.colomb.map((icon) => (
                      <option key={icon.id} value={icon.id}>
                        {icon.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            <div className="group">
              <label>Sauvegarde / export</label>
              <p className="message">
                {gameStarted
                  ? 'Exporte l’état complet : carte, icônes, joueurs, unités, tours.'
                  : 'Exporte la carte et les icônes. Lance une partie avant d’exporter l’état complet.'}
              </p>
              <div className="row">
                <button onClick={downloadBoard}>Exporter JSON</button>
                {!gameStarted && <input type="file" accept="application/json" onChange={importBoard} />}
              </div>
            </div>

            {gameStarted && (
              <div className="group">
                <label>Partie en cours</label>
                <button className="danger" onClick={endGame}>
                  Terminer la partie
                </button>
              </div>
            )}

            {!gameStarted && (
              <div className="group">
                <label>Lancement partie</label>
                <input
                  type="text"
                  placeholder="Nom de la partie"
                  value={gameLaunchName}
                  onChange={(event) => setGameLaunchName(event.target.value)}
                />
                <div className="row">
                  <label>Joueurs</label>
                  <input
                    type="number"
                    min={2}
                    max={Math.max(2, spawnTerritories.length)}
                    value={playerCount}
                    onChange={(event) =>
                      setPlayerCount(clamp(Number(event.target.value) || 2, 2, Math.max(2, spawnTerritories.length)))
                    }
                  />
                </div>
                <div className="row">
                  <label>Mode</label>
                  <select value={gameMode} onChange={(event) => setGameMode(event.target.value as GameMode)}>
                    <option value="classic">Classique (joueurs actifs)</option>
                    <option value="admin_controlled">Admin contrôle tout (joueurs observateurs)</option>
                  </select>
                </div>
                <label className="row">
                  <input type="checkbox" checked={protectWithPassword} onChange={(event) => setProtectWithPassword(event.target.checked)} />
                  Protéger par mot de passe
                </label>
                {protectWithPassword && (
                  <input
                    type="password"
                    placeholder="Mot de passe (optionnel)"
                    value={launchPassword}
                    onChange={(event) => setLaunchPassword(event.target.value)}
                  />
                )}
                <p>Spawns définis: {spawnTerritories.length}</p>
                <button onClick={launchGame} disabled={isLaunching || spawnTerritories.length < 2}>
                  {isLaunching ? 'Publication…' : 'Lancer la partie'}
                </button>
              </div>
            )}
          </>
        )}

        {role === 'admin' && (
          <div className="group territory-list">
            <details
              open={!gameStarted || isTerritoriesListOpen}
              onToggle={(event) => {
                if (!gameStarted) return
                const details = event.currentTarget as HTMLDetailsElement
                setIsTerritoriesListOpen(details.open)
              }}
            >
              <summary>Territoires ({territories.length})</summary>
              <div>
                {territories.map((territory) => (
                  <div
                    key={territory.id}
                    className={`territory-item ${selectedTerritoryId === territory.id ? 'selected' : ''}`}
                  >
                    <button className="territory-select" onClick={() => setSelectedTerritoryId(territory.id)}>
                      {territoryDisplayName(territory)} ({territory.id}) {territory.spawn ? '• spawn' : ''}
                    </button>
                  </div>
                ))}
              </div>
            </details>
          </div>
        )}

        {selectedMoveSoldierId && role === 'player' && gameStarted && (
          <div className="group">
            <label>Déplacement troupe</label>
            <p className="message">Clique sur une case adjacente en surbrillance pour déplacer la troupe.</p>
            <button onClick={() => setSelectedMoveSoldierId(null)}>Annuler</button>
          </div>
        )}

        {selectedColombMoveId && role === 'player' && gameStarted && (
          <div className="group">
            <label>Déplacement colomb</label>
            <p className="message">Clique sur une case adjacente en surbrillance pour déplacer le colomb.</p>
            <button onClick={() => setSelectedColombMoveId(null)}>Annuler</button>
          </div>
        )}

        {role === 'player' && gameStarted && (
          <div className="group">
            <label>Actions et coûts</label>
            <p className="message">
              Former une troupe: {SOLDIER_COST_GRAIN} grain, {SOLDIER_TRAIN_TURNS} mois
            </p>
            <p className="message">
              Former un colomb: {COLOMB_COST_GOLD} or, {COLOMB_COST_GRAIN} grain, {COLOMB_TRAIN_TURNS} mois
            </p>
            <p className="message">Construire un domaine agricole: {FARM_COST_GOLD} or, {FARM_BUILD_TURNS} mois</p>
            <p className="message">Fonder une ville: {CITY_FOUND_TURNS} mois</p>
            <p className="message">Déplacer une troupe/colomb: 1 domaine adjacent par ordre (distance 1)</p>
          </div>
        )}

        {role === 'player' && gameStarted && (
          <div className="group">
            <label>Lecture de la carte</label>
            <p className="message">Les zones de ta couleur representent ta seigneurie.</p>
            <p className="message">Les icones indiquent les batiments et les troupes.</p>
            <p className="message">Chaque case correspond a un domaine.</p>
          </div>
        )}

        {gameStarted && selectedTerritory && (role === 'admin' || !playerReadOnlyMode) && (
          <div className="group">
            <label>Phase de stratégie — domaine {selectedTerritory.id}</label>
            <p className="message">Bâtiments sur le domaine: {selectedDomainBuildingCount}/{MAX_BUILDINGS_PER_DOMAIN}</p>
            {!isCurrentPlayerTurn() && <p className="message">Ce n'est pas le tour de ce joueur.</p>}
            {selectedCityForPlayer && (
              <>
                <button
                  disabled={
                    !isCurrentPlayerTurn() || (selectedCityResources?.grain ?? 0) < SOLDIER_COST_GRAIN
                  }
                  onClick={orderSoldierTraining}
                >
                  Former une troupe ({SOLDIER_COST_GRAIN} réserve de grain, {SOLDIER_TRAIN_TURNS} mois)
                </button>
                <button
                  disabled={
                    !isCurrentPlayerTurn() ||
                    (selectedCityResources?.gold ?? 0) < COLOMB_COST_GOLD ||
                    (selectedCityResources?.grain ?? 0) < COLOMB_COST_GRAIN
                  }
                  onClick={orderColombTraining}
                >
                  Former un colomb ({COLOMB_COST_GOLD} or, {COLOMB_COST_GRAIN} grain, {COLOMB_TRAIN_TURNS} mois)
                </button>
              </>
            )}
            {isDomainInSeigneurie(selectedTerritory.id, actingPlayer) && (
              <button
                disabled={
                  !isCurrentPlayerTurn() ||
                  selectedDomainBuildingCount >= MAX_BUILDINGS_PER_DOMAIN ||
                  !farmPayingCity
                }
                onClick={orderFarmConstruction}
              >
                Construire un domaine agricole ({FARM_COST_GOLD} royaux d'or, {FARM_BUILD_TURNS} mois)
              </button>
            )}
            {selectedColombForPlayer && (
              <button
                disabled={
                  !isCurrentPlayerTurn() ||
                  territoryHasCityOrFoundation(selectedTerritory.id, actingOrders) ||
                  (!isDomainInSeigneurie(selectedTerritory.id, actingPlayer) &&
                    !isDomainNeutral(selectedTerritory.id))
                }
                onClick={foundCityWithColomb}
              >
                Fonder une ville avec le colomb ({CITY_FOUND_TURNS} mois)
              </button>
            )}
            {!selectedCityForPlayer && !selectedColombForPlayer && isDomainInSeigneurie(selectedTerritory.id, actingPlayer) && (
              <p className="message">Sélectionne un domaine avec ta ville pour former des unités.</p>
            )}
          </div>
        )}
        </div>

        {!playerReadOnlyMode && <div className="panel-footer">
          <div className="group games-footer">
            <div className="row games-footer-header">
              <label>Parties disponibles</label>
              <button type="button" onClick={() => refreshGamesList()}>
                Actualiser
              </button>
            </div>
            {!serverOnline && <p className="message">Serveur hors ligne — lance npm run dev</p>}
            {serverOnline && availableGames.length === 0 && (
              <p className="message">Aucune partie active. Lance une partie en mode admin.</p>
            )}
            {availableGames.map((game) => {
              const isConnected = activeGameId === game.id && sessionJoined
              const isSelected = selectedJoinGameId === game.id
              return (
                <div
                  key={game.id}
                  className={`game-item ${isConnected ? 'connected' : ''} ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedJoinGameId(game.id)
                    setPlayerCount(game.playerCount)
                    setJoinAsPlayer((prev) => clamp(prev, 1, game.playerCount))
                  }}
                >
                  <div className="game-item-info">
                    <strong>{game.name}</strong>
                    <span>
                      {game.playerCount} joueur{game.playerCount > 1 ? 's' : ''} · Tour {game.turnNumber} · Joueur{' '}
                      {game.turnIndex + 1}
                      {game.requiresPassword ? ' · 🔒' : ''}
                    </span>
                  </div>
                  {isConnected ? (
                    <span className="game-status">Connecté</span>
                  ) : (
                    <button
                      type="button"
                      disabled={isJoining}
                      onClick={(event) => {
                        event.stopPropagation()
                        setSelectedJoinGameId(game.id)
                        joinSession(game.id)
                      }}
                    >
                      {isJoining && selectedJoinGameId === game.id ? (
                        <>
                          <LoadingSpinner size={14} />
                          Connexion…
                        </>
                      ) : (
                        'Rejoindre'
                      )}
                    </button>
                  )}
                </div>
              )
            })}
            {selectedJoinGameId &&
              availableGames.find((game) => game.id === selectedJoinGameId)?.requiresPassword &&
              !(activeGameId === selectedJoinGameId && sessionJoined) && (
                <input
                  type="password"
                  placeholder="Mot de passe de la partie"
                  value={joinPassword}
                  onChange={(event) => setJoinPassword(event.target.value)}
                />
              )}
          </div>
        </div>}
      </section>

      <section className="map-wrap">
        <div className="map-frame">
          {(isReconnecting || isJoining || isResolvingTurn) && (
            <div className="loading-overlay">
              <div className="loading-overlay-card">
                <LoadingSpinner size={20} />
                <span>
                  {isReconnecting
                    ? 'Reconnexion…'
                    : isJoining
                      ? 'Connexion…'
                      : isValidatingTerritory
                        ? 'Validation…'
                        : 'Action…'}
                </span>
              </div>
            </div>
          )}
          <div className="turn-banner">{playerReadOnlyMode ? currentCalendarLabel : `Tour ${turnNumber} - Joueur ${currentPlayer}`}</div>
          <svg
            ref={boardRef}
            className="board"
            viewBox={`${viewBoxX} ${viewBoxY} ${viewBoxWidth} ${viewBoxHeight}`}
            onWheel={handleWheel}
            onPointerDown={handleBoardPointerDown}
            onPointerMove={handleBoardPointerMove}
            onPointerUp={handleBoardPointerUp}
            style={{
              cursor: tokenLayoutDrag
                ? 'grabbing'
                : role === 'admin' && !gameStarted && isAddingTerritory
                  ? 'crosshair'
                  : undefined,
            }}
          >
            <rect
              x={0}
              y={0}
              width={width}
              height={height}
              fill="#0f172a"
              className={role === 'admin' && !gameStarted && isAddingTerritory ? 'board-draft-surface' : undefined}
            />
            {backgroundImage && <image href={backgroundImage} x={0} y={0} width={width} height={height} opacity={0.58} />}

            <defs>
              <pattern id="fog-stripes" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="5" height="20" fill="#1e293b" fillOpacity={0.72} />
              </pattern>
            </defs>

            {territories.map((territory) => {
              const pointsString = territory.points.map((point) => `${point.x},${point.y}`).join(' ')
              const selected = selectedTerritoryId === territory.id
              const visibility = territoryVisibility(territory.id)
              const owner = territoryOwner(territory.id)
              const memoryIntel = playerVisibility?.memory[territory.id]
              const memoryOwner = memoryIntel?.territoryOwner ?? null
              const neutralTerritoryColor = '#94a3b8'
              const rememberedEnemyOwner =
                memoryOwner !== null && memoryOwner !== activePlayer ? memoryOwner : null
              let fillColor = '#ffffff'
              let fillOpacity = 0.18
              let useStripes = false
              if (visibility === 'full') {
                fillColor = owner ? playerColors[(owner - 1) % playerColors.length] : '#ffffff'
                fillOpacity = owner ? 0.28 : 0.18
              } else if (visibility === 'owned') {
                fillColor = owner ? playerColors[(owner - 1) % playerColors.length] : playerColors[(activePlayer - 1) % playerColors.length]
                fillOpacity = 0.32
              } else if (visibility === 'adjacent') {
                fillColor = owner ? playerColors[(owner - 1) % playerColors.length] : neutralTerritoryColor
                fillOpacity = owner ? 0.22 : 0.14
              } else if (visibility === 'explored') {
                fillColor = owner ? playerColors[(owner - 1) % playerColors.length] : neutralTerritoryColor
                fillOpacity = owner ? 0.3 : 0.22
              } else if (visibility === 'memorized') {
                useStripes = true
                fillColor = rememberedEnemyOwner
                  ? playerColors[(rememberedEnemyOwner - 1) % playerColors.length]
                  : neutralTerritoryColor
                fillOpacity = rememberedEnemyOwner ? 0.3 : 0.22
              } else {
                useStripes = true
                fillColor = neutralTerritoryColor
                fillOpacity = 0.2
              }
              const center = centerOf(territory.points)
              const baseLabelPlacement = territoryLabelPlacement(territory.points)
              const canShowTerritoryName = role === 'admin' || visibility !== 'fog'
              const rawLabelText = territoryDisplayName(territory)
              const minLabelFontSize = mapScreenUnits(3)
              const maxLabelFontSize = mapScreenUnits(9.5)
              const targetLabelFontSize = mapScreenUnits(7.8)
              const labelLayout = layoutTerritoryLabel(
                rawLabelText,
                baseLabelPlacement.maxWidth,
                baseLabelPlacement.maxHeight,
                clamp(targetLabelFontSize, minLabelFontSize, maxLabelFontSize),
                minLabelFontSize,
              )
              const labelPlacement = territoryLabelAnchorCandidates(territory.points).find((anchor) =>
                labelLayout.fits
                  ? labelLinesInsideTerritory(
                      territory.points,
                      anchor.x,
                      anchor.y,
                      labelLayout.lines,
                      labelLayout.fontSize,
                      labelLayout.lineHeight,
                    )
                  : false,
              )
              const showInlineLabel =
                canShowTerritoryName &&
                baseLabelPlacement.maxWidth >= minLabelFontSize * 4 &&
                Boolean(labelPlacement) &&
                labelLayout.lines.length > 0 &&
                labelLayout.lines[0].length >= 4
              const fogClass =
                visibility === 'fog' || visibility === 'memorized'
                  ? `territory-fog ${visibility === 'memorized' ? 'territory-fog-memorized' : ''}`
                  : ''
              const draftingTerritory = role === 'admin' && !gameStarted && isAddingTerritory
              return (
                <g
                  key={territory.id}
                  style={draftingTerritory ? { pointerEvents: 'none' } : undefined}
                  onClick={
                    draftingTerritory
                      ? undefined
                      : (event) => {
                          event.stopPropagation()
                          handleTerritorySelect(territory.id)
                        }
                  }
                  onMouseEnter={draftingTerritory ? undefined : () => setHoverTerritoryId(territory.id)}
                  onMouseLeave={
                    draftingTerritory
                      ? undefined
                      : () => setHoverTerritoryId((prev) => (prev === territory.id ? null : prev))
                  }
                >
                  <polygon
                    points={pointsString}
                    className={`territory-fill ${fogClass} ${moveHighlightTerritories.has(territory.id) ? 'territory-move-target' : ''} ${selected && role === 'admin' ? 'territory-selected-admin' : selected ? 'territory-selected' : ''}`}
                    style={useStripes ? { fill: fillColor, opacity: fillOpacity } : { fill: fillColor, opacity: fillOpacity }}
                  />
                  {showInlineLabel && (
                    <text
                      x={labelPlacement?.x ?? baseLabelPlacement.x}
                      y={labelPlacement?.y ?? baseLabelPlacement.y}
                      textAnchor="middle"
                      className={`territory-label ${visibility === 'memorized' ? 'territory-label-memorized' : ''}`}
                      style={{ fontSize: labelLayout.fontSize }}
                    >
                      {labelLayout.lines.map((line, index) => (
                        <tspan
                          key={`${territory.id}-label-line-${index}`}
                          x={labelPlacement?.x ?? baseLabelPlacement.x}
                          dy={index === 0 ? -((labelLayout.lines.length - 1) * labelLayout.lineHeight) / 2 : labelLayout.lineHeight}
                        >
                          {line}
                        </tspan>
                      ))}
                    </text>
                  )}
                  {useStripes ? (
                    <polygon points={pointsString} className={`territory-fog-overlay ${fogClass}`} fill="url(#fog-stripes)" />
                  ) : null}
                  {role === 'admin' && !gameStarted && territory.spawn && (
                    <g>
                      <circle cx={center.x} cy={center.y} r={tokenSize * 0.8} className="spawn-marker" />
                      <text x={center.x} y={center.y + 4} textAnchor="middle" className="spawn-text">
                        S
                      </text>
                    </g>
                  )}
                </g>
              )
            })}

            {edgeSegments.map((edge, index) => (
              <line key={`${edgeKey(edge.a, edge.b)}-${index}`} x1={edge.a.x} y1={edge.a.y} x2={edge.b.x} y2={edge.b.y} className="territory-border" />
            ))}

            {role === 'admin' && !gameStarted && isAddingTerritory && existingSnapVertices.length > 0 && (
              <g className="existing-vertices-layer">
                {existingSnapVertices.map((point) => (
                  <circle
                    key={quantKeyOf(point)}
                    cx={point.x}
                    cy={point.y}
                    r={draftRadius * 1.45}
                    className="existing-vertex-marker"
                    onPointerDown={(event) => handleExistingVertexClick(point, event)}
                  />
                ))}
              </g>
            )}

            {draftPoints.length > 0 && (
              <>
                <polyline points={draftLine} fill="none" stroke="#f59e0b" strokeWidth={2} />
                {draftPoints.map((point, index) => (
                  <circle key={`${point.x}-${point.y}-${index}`} cx={point.x} cy={point.y} r={draftRadius} className="draft-point" />
                ))}
              </>
            )}

            {collectVisibleMoveOrders().map((move) => {
              const soldier = soldiers.find((item) => item.id === move.soldierId)
              if (!soldier) return null
              if (role === 'player' && soldier.owner !== activePlayer) return null
              if (!canPlayerSeeUnitOnMap(soldier.territoryId)) return null
              const targetTerritory = territoryById[move.targetTerritoryId]
              if (!targetTerritory) return null
              const from = displayTokenPosition(soldier.territoryId, 'soldier', soldier.id)
              const to = tokenAnchor(move.targetTerritoryId, territoryInteriorPoint(targetTerritory.points))
              const arrow = buildMoveArrow(from, to, move.id, mapScreenUnits(14))
              return (
                <g key={`move-arrow-${move.id}`} className="move-order-arrow-group">
                  <line
                    x1={arrow.from.x}
                    y1={arrow.from.y}
                    x2={arrow.lineEnd.x}
                    y2={arrow.lineEnd.y}
                    className="move-order-arrow-line"
                  />
                  <polygon points={moveArrowHeadPolygon(arrow)} className="move-order-arrow-head" />
                </g>
              )
            })}

            {collectVisibleColombMoveOrders().map((move) => {
              const colomb = colombs.find((item) => item.id === move.colombId)
              if (!colomb) return null
              if (role === 'player' && colomb.owner !== activePlayer) return null
              if (!canPlayerSeeUnitOnMap(colomb.territoryId)) return null
              const targetTerritory = territoryById[move.targetTerritoryId]
              if (!targetTerritory) return null
              const from = displayTokenPosition(colomb.territoryId, 'colomb', colomb.id)
              const to = tokenAnchor(move.targetTerritoryId, territoryInteriorPoint(targetTerritory.points))
              const arrow = buildMoveArrow(from, to, move.id, mapScreenUnits(14))
              return (
                <g key={`colomb-arrow-${move.id}`} className="move-order-arrow-group">
                  <line
                    x1={arrow.from.x}
                    y1={arrow.from.y}
                    x2={arrow.lineEnd.x}
                    y2={arrow.lineEnd.y}
                    className="move-order-arrow-line"
                  />
                  <polygon points={moveArrowHeadPolygon(arrow)} className="move-order-arrow-head" />
                </g>
              )
            })}

            {memorizedFogEntries.flatMap(([territoryId, intel]) => {
              const territory = territoryById[territoryId]
              if (!territory) return []
              const anchor = tokenAnchor(territoryId, territoryInteriorPoint(territory.points))
              const markers = []
              if (intel.city && !territoryHasDestroyedBuildingAftermath(territoryId, 'city')) {
                const visuals = resolveTokenVisual('city', intel.city.iconId, iconById, icons)
                const tokenColor = playerColors[(intel.city.owner - 1) % playerColors.length]
                markers.push(
                  <TokenGraphic
                    key={`mem-city-${territoryId}`}
                    x={anchor.x}
                    y={anchor.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    icon={visuals.icon}
                    emoji={visuals.emoji}
                    memorized
                  />,
                )
              }
              if (intel.cityConstruction && !territoryHasDestroyedBuildingAftermath(territoryId, 'construction')) {
                const visuals = resolveTokenVisual('city', intel.cityConstruction.iconId, iconById, icons)
                const tokenColor = playerColors[(intel.cityConstruction.owner - 1) % playerColors.length]
                markers.push(
                  <TokenGraphic
                    key={`mem-site-${territoryId}`}
                    x={anchor.x}
                    y={anchor.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    icon={visuals.icon}
                    emoji={visuals.emoji}
                    memorized
                  />,
                )
              }
              if (intel.farm && !territoryHasDestroyedBuildingAftermath(territoryId, 'farm')) {
                const tokenColor = playerColors[(intel.farm.owner - 1) % playerColors.length]
                markers.push(
                  <TokenGraphic
                    key={`mem-farm-${territoryId}`}
                    x={anchor.x}
                    y={anchor.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    emoji="🌾"
                    memorized
                  />,
                )
              }
              return markers
            })}

            {cities.map((city) => {
              if (!canPlayerSeeUnitOnMap(city.territoryId)) return null
              const territory = territoryById[city.territoryId]
              if (!territory) return null
              const anchor = displayTokenPosition(city.territoryId, 'city', city.id)
              const visuals = resolveTokenVisual('city', city.iconId, iconById, icons)
              const tokenColor = playerColors[(city.owner - 1) % playerColors.length]
              const showCityReservePopup = playerReadOnlyMode && canPlayerSeeUnitDetails(city.owner, city.territoryId)
              const reservePopupWidth = mapScreenUnits(44)
              const reservePopupHeight = mapScreenUnits(16)
              const reserveIconFontSize = mapScreenUnits(9)
              const reserveValueFontSize = mapScreenUnits(8)
              return (
                <g key={city.id}>
                  <TokenGraphic
                    x={anchor.x}
                    y={anchor.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    icon={visuals.icon}
                    emoji={visuals.emoji}
                    unitCode={visibleUnitCode(city.id, city.owner)}
                    onPointerDown={
                      role === 'admin'
                        ? (event) => adminTokenLayoutPointerDown(`city:${city.id}`, city.territoryId, event)
                        : undefined
                    }
                  />
                  <g
                    className={`city-resource-icons ${showCityReservePopup ? 'city-resource-icons-visible' : ''}`}
                    transform={`translate(${anchor.x} ${anchor.y - tokenSize * 1.15})`}
                  >
                    {showCityReservePopup && (
                      <>
                        <rect
                          x={-reservePopupWidth / 2}
                          y={-reservePopupHeight / 2}
                          width={reservePopupWidth}
                          height={reservePopupHeight}
                          rx={mapScreenUnits(4)}
                          className="city-resource-popup-bg"
                        />
                        <text x={-mapScreenUnits(13)} y={mapScreenUnits(3)} textAnchor="middle" className="city-resource-icon" style={{ fontSize: reserveIconFontSize }}>
                          {resourceIcon('gold')}
                        </text>
                        <text x={-mapScreenUnits(5)} y={mapScreenUnits(3)} textAnchor="start" className="city-resource-value" style={{ fontSize: reserveValueFontSize }}>
                          {city.gold}
                        </text>
                        <text x={mapScreenUnits(6)} y={mapScreenUnits(3)} textAnchor="middle" className="city-resource-icon" style={{ fontSize: reserveIconFontSize }}>
                          {resourceIcon('grain')}
                        </text>
                        <text x={mapScreenUnits(14)} y={mapScreenUnits(3)} textAnchor="start" className="city-resource-value" style={{ fontSize: reserveValueFontSize }}>
                          {city.grain}
                        </text>
                      </>
                    )}
                  </g>
                </g>
              )
            })}

            {farms.map((farm) => {
              if (!canPlayerSeeUnitOnMap(farm.territoryId)) return null
              const territory = territoryById[farm.territoryId]
              if (!territory) return null
              const anchor = displayTokenPosition(farm.territoryId, 'farm', farm.id)
              const tokenColor = playerColors[(farm.owner - 1) % playerColors.length]
              return (
                <TokenGraphic
                  key={farm.id}
                  x={anchor.x}
                  y={anchor.y}
                  tokenSize={tokenSize}
                  color={tokenColor}
                  emoji="🌾"
                  unitCode={visibleUnitCode(farm.id, farm.owner)}
                  onPointerDown={
                    role === 'admin'
                      ? (event) => adminTokenLayoutPointerDown(`farm:${farm.id}`, farm.territoryId, event)
                      : undefined
                  }
                />
              )
            })}

            {colombs.map((colomb) => {
              if (!canPlayerSeeUnitOnMap(colomb.territoryId)) return null
              const territory = territoryById[colomb.territoryId]
              if (!territory) return null
              const anchor = displayTokenPosition(colomb.territoryId, 'colomb', colomb.id)
              const visuals = resolveTokenVisual('colomb', colomb.iconId, iconById, icons)
              const tokenColor = playerColors[(colomb.owner - 1) % playerColors.length]
              const acting = role === 'player' ? activePlayer : currentPlayer
              const canSelectForMove = canIssueOrders() && colomb.owner === acting
              const isSelected = selectedColombMoveId === colomb.id
              return (
                <g key={colomb.id}>
                  {isSelected && <circle cx={anchor.x} cy={anchor.y} r={tokenSize * 0.95} className="soldier-move-ring" />}
                  <TokenGraphic
                    x={anchor.x}
                    y={anchor.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    icon={visuals.icon}
                    emoji={visuals.emoji}
                    unitCode={visibleUnitCode(colomb.id, colomb.owner)}
                    onClick={canSelectForMove ? (event) => selectColombForMove(colomb.id, event) : undefined}
                    onPointerDown={
                      role === 'admin'
                        ? (event) => adminTokenLayoutPointerDown(`colomb:${colomb.id}`, colomb.territoryId, event)
                        : undefined
                    }
                  />
                </g>
              )
            })}

            {layoutConstructions.map((order) => {
              if (!canPlayerSeeUnitOnMap(order.territoryId)) return null
              const territory = territoryById[order.territoryId]
              if (!territory) return null
              const marker = displayConstructionPosition(order)
              const visuals = constructionIcon(order)
              const tokenColor = playerColors[(order.owner - 1) % playerColors.length]
              const turnsLabel = tokenAnchor(order.territoryId, { x: marker.x, y: marker.y - tokenMargin() * 0.55 })
              const isPlanned = plannedConstructionIds.has(order.id)
              return (
                <g
                  key={order.id}
                  className="construction-token"
                  onMouseEnter={() => setHoverConstructionId(order.id)}
                  onMouseLeave={() => setHoverConstructionId((prev) => (prev === order.id ? null : prev))}
                >
                  <TokenGraphic
                    x={marker.x}
                    y={marker.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    icon={visuals.icon}
                    emoji={visuals.emoji}
                    pending={isPlanned}
                    onPointerDown={
                      role === 'admin'
                        ? (event) => adminTokenLayoutPointerDown(`construction:${order.id}`, order.territoryId, event)
                        : undefined
                    }
                  />
                  <text
                    x={turnsLabel.x}
                    y={turnsLabel.y}
                    textAnchor="middle"
                    fontSize={mapScreenUnits(10)}
                    className="pending-turns-label"
                  >
                    {order.turnsLeft}
                  </text>
                </g>
              )
            })}

            {soldiers.map((soldier) => {
              if (!canPlayerSeeUnitOnMap(soldier.territoryId)) return null
              const territory = territoryById[soldier.territoryId]
              if (!territory) return null
              const anchor = displayTokenPosition(soldier.territoryId, 'soldier', soldier.id)
              const visuals = resolveTokenVisual('soldier', soldier.iconId, iconById, icons)
              const tokenColor = playerColors[(soldier.owner - 1) % playerColors.length]
              const isSelected = selectedMoveSoldierId === soldier.id
              const acting = role === 'player' ? activePlayer : currentPlayer
              const canSelectForMove = canIssueOrders() && soldier.owner === acting
              return (
                <g key={soldier.id}>
                  {isSelected && <circle cx={anchor.x} cy={anchor.y} r={tokenSize * 0.95} className="soldier-move-ring" />}
                  <TokenGraphic
                    x={anchor.x}
                    y={anchor.y}
                    tokenSize={tokenSize}
                    color={tokenColor}
                    icon={visuals.icon}
                    emoji={visuals.emoji}
                    unitCode={visibleUnitCode(soldier.id, soldier.owner)}
                    onClick={canSelectForMove ? (event) => selectSoldierForMove(soldier.id, event) : undefined}
                    onPointerDown={
                      role === 'admin'
                        ? (event) => adminTokenLayoutPointerDown(`soldier:${soldier.id}`, soldier.territoryId, event)
                        : undefined
                    }
                  />
                </g>
              )
            })}

            {battleAftermath.map((marker) => {
              if (!canShowAftermathMarker(marker)) return null
              const territory = territoryById[marker.territoryId]
              if (!territory) return null
              const anchor = displayAftermathPosition(marker)
              const visuals = aftermathVisuals(marker)
              const tokenColor = playerColors[(marker.owner - 1) % playerColors.length]
              return (
                <TokenGraphic
                  key={marker.id}
                  x={anchor.x}
                  y={anchor.y}
                  tokenSize={tokenSize}
                  color={tokenColor}
                  icon={visuals.icon}
                  emoji={visuals.emoji}
                  defeated
                  onPointerDown={
                    role === 'admin'
                      ? (event) => adminTokenLayoutPointerDown(`aftermath:${marker.id}`, marker.territoryId, event)
                      : undefined
                  }
                />
              )
            })}

            {hoverConstructionId &&
              (() => {
                const order = constructions.find((item) => item.id === hoverConstructionId)
                if (!order || !canPlayerSeeUnitDetails(order.owner, order.territoryId)) return null
                const marker = displayConstructionPosition(order)
                const boxWidth = mapScreenUnits(92)
                const lineHeight = mapScreenUnits(11)
                const padding = mapScreenUnits(6)
                const boxHeight = padding * 2 + lineHeight * 2
                return (
                  <g className="territory-construction-popup" transform={`translate(${marker.x} ${marker.y - tokenSize * 1.1})`}>
                    <rect
                      x={-boxWidth / 2}
                      y={-boxHeight / 2}
                      width={boxWidth}
                      height={boxHeight}
                      rx={mapScreenUnits(5)}
                      className="territory-construction-popup-bg"
                    />
                    <text
                      y={-boxHeight / 2 + padding + lineHeight * 0.72}
                      textAnchor="middle"
                      fontSize={mapScreenUnits(9)}
                      className="territory-construction-popup-title"
                    >
                      En cours
                    </text>
                    <text
                      y={-boxHeight / 2 + padding + lineHeight * 1.82}
                      textAnchor="middle"
                      fontSize={mapScreenUnits(8)}
                      className="territory-construction-popup-line"
                    >
                      {constructionPopupLine(order.kind, order.turnsLeft)}
                    </text>
                  </g>
                )
              })()}
                </svg>

          {popupCity && (
            <div className="city-popup">
              {role === 'admin' && <p>Ville joueur {popupCity.owner}</p>}
              {(role === 'admin' || popupCity.owner === activePlayer) && (
                <>
                  <p className="resource-line">
                    <span className="resource-icon" aria-hidden="true">
                      {resourceIcon('gold')}
                    </span>
                    <span className="resource-name">{resourceLabel('gold')}</span>: {popupCity.gold}/{MAX_ROYAUX_OR}
                  </p>
                  <p className="resource-line">
                    <span className="resource-icon" aria-hidden="true">
                      {resourceIcon('grain')}
                    </span>
                    <span className="resource-name">{resourceLabel('grain')}</span>: {popupCity.grain}/{MAX_RESERVE_GRAIN}
                  </p>
                </>
              )}
              {role === 'admin' && (
                <div className="row">
                  <button
                    onClick={() => {
                      setCities((prev) =>
                        prev.map((city) => (city.id === popupCity.id ? { ...city, gold: clamp(city.gold + 1, 0, MAX_ROYAUX_OR) } : city)),
                      )
                      scheduleSave(true)
                    }}
                  >
                    +1 or
                  </button>
                  <button
                    onClick={() => {
                      setCities((prev) =>
                        prev.map((city) =>
                          city.id === popupCity.id ? { ...city, grain: clamp(city.grain + 1, 0, MAX_RESERVE_GRAIN) } : city,
                        ),
                      )
                      scheduleSave(true)
                    }}
                  >
                    +1 grain
                  </button>
        </div>
              )}
            </div>
          )}

          {selectedTerritoryRevealed && (role === 'admin' || selectedTerritoryHasOwnInfo) && (
            <div className="city-popup territory-info-popup selected-popup">
              <p className="territory-info-title">{territoryDisplayName(selectedTerritory)} ({selectedTerritory.id})</p>
              {selectedCityVisible && (role === 'admin' || selectedCityVisible.owner === activePlayer) && (
                <>
                  {role === 'admin' && <p>Ville joueur {selectedCityVisible.owner}</p>}
                  {selectedCityVisible.id === selectedCityForPlayer?.id && selectedCityResources ? (
                    <>
                      <p className="resource-line">
                        <span className="resource-icon" aria-hidden="true">
                          {resourceIcon('gold')}
                        </span>
                        <span className="resource-name">{resourceLabel('gold')}</span>: {selectedCityResources.gold}/{MAX_ROYAUX_OR}
                        {selectedCityResources.gold !== selectedCityVisible.gold ? ` (réservés: ${selectedCityVisible.gold - selectedCityResources.gold})` : ''}
                      </p>
                      <p className="resource-line">
                        <span className="resource-icon" aria-hidden="true">
                          {resourceIcon('grain')}
                        </span>
                        <span className="resource-name">{resourceLabel('grain')}</span>: {selectedCityResources.grain}/{MAX_RESERVE_GRAIN}
                        {selectedCityResources.grain !== selectedCityVisible.grain
                          ? ` (réservés: ${selectedCityVisible.grain - selectedCityResources.grain})`
                          : ''}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="resource-line">
                        <span className="resource-icon" aria-hidden="true">
                          {resourceIcon('gold')}
                        </span>
                        <span className="resource-name">{resourceLabel('gold')}</span>: {selectedCityVisible.gold}/{MAX_ROYAUX_OR}
                      </p>
                      <p className="resource-line">
                        <span className="resource-icon" aria-hidden="true">
                          {resourceIcon('grain')}
                        </span>
                        <span className="resource-name">{resourceLabel('grain')}</span>: {selectedCityVisible.grain}/{MAX_RESERVE_GRAIN}
                      </p>
                    </>
                  )}
                </>
              )}
              {selectedTerritoryConstructions.length > 0 && (
                <div className="territory-info-constructions">
                  <p className="territory-info-subtitle">Créations en cours</p>
                  {selectedTerritoryConstructions.map((order) => (
                    <p key={order.id} className="territory-info-construction-line">
                      {constructionKindLabel(order.kind)} — {order.turnsLeft} mois restant{order.turnsLeft > 1 ? 's' : ''}
                    </p>
                  ))}
                </div>
              )}
              {selectedTerritoryProductions.length > 0 && (
                <div className="territory-info-constructions">
                  <p className="territory-info-subtitle">Productions</p>
                  {selectedTerritoryProductions.map((line) => (
                    <p key={line} className="territory-info-construction-line">
                      {line}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </main>
  )
}

export default App
