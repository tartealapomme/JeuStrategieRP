import { describe, expect, it } from 'vitest'
import { computeResourceReservations, emptyOrderBatch } from './gameOrders'
import {
  canPlayerIssueOrders,
  currentPlayerFromTurnIndex,
  domainBuildingSlotsUsed,
  findFarmPayingCity,
  hasDraftOrders,
  shouldPreserveLocalDraft,
  viewerPlayerForOrders,
} from './gameRules'
import type { City, Farm, PlayerOrderBatch, Territory } from './gameTypes'

const territoryById: Record<string, Territory> = {
  t1: { id: 't1', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 10 }], neighbors: [], spawn: false },
  t2: { id: 't2', points: [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 25, y: 10 }], neighbors: [], spawn: false },
}

describe('hasDraftOrders', () => {
  it('détecte un brouillon non vide', () => {
    expect(hasDraftOrders(emptyOrderBatch())).toBe(false)
    expect(
      hasDraftOrders({
        builds: [
          {
            id: 'b1',
            owner: 1,
            kind: 'farm',
            territoryId: 't2',
            sourceCityId: 'c1',
            iconId: 'farm',
          },
        ],
        moves: [],
        colombMoves: [],
        foundCities: [],
      }),
    ).toBe(true)
  })
})

describe('shouldPreserveLocalDraft', () => {
  const draft: PlayerOrderBatch = {
    builds: [
      { id: 'b1', owner: 1, kind: 'farm', territoryId: 't2', sourceCityId: 'c1', iconId: 'farm' },
    ],
    moves: [],
    colombMoves: [],
    foundCities: [],
  }

  it('conserve le brouillon tant que le joueur est au tour et non validé', () => {
    expect(shouldPreserveLocalDraft(1, 1, new Set(), draft)).toBe(true)
  })

  it('abandonne le brouillon après validation', () => {
    expect(shouldPreserveLocalDraft(1, 1, new Set([1]), draft)).toBe(false)
  })

  it('abandonne le brouillon si ce n’est plus le tour du joueur', () => {
    expect(shouldPreserveLocalDraft(1, 2, new Set(), draft)).toBe(false)
  })
})

describe('domainBuildingSlotsUsed', () => {
  const cities: City[] = [
    { id: 'c1', owner: 1, territoryId: 't1', iconId: 'city', gold: 5, grain: 5 },
  ]
  const farms: Farm[] = [
    { id: 'f1', owner: 1, territoryId: 't1' },
    { id: 'f2', owner: 1, territoryId: 't1' },
  ]

  it('autorise plusieurs domaines agricoles sur la même case sans compter les troupes en formation', () => {
    expect(domainBuildingSlotsUsed('t1', cities, farms, [], emptyOrderBatch())).toBe(3)
    expect(
      domainBuildingSlotsUsed('t1', cities, farms, [], {
        builds: [
          { id: 'b1', owner: 1, kind: 'soldier', territoryId: 't1', sourceCityId: 'c1', iconId: 's' },
        ],
        moves: [],
        colombMoves: [],
        foundCities: [],
      }),
    ).toBe(3)
  })
})

describe('findFarmPayingCity', () => {
  it('tient compte des réservations d’ordres en brouillon', () => {
    const cities: City[] = [
      { id: 'c1', owner: 1, territoryId: 't1', iconId: 'city', gold: 5, grain: 5 },
    ]
    const draft: PlayerOrderBatch = {
      builds: [
        { id: 'b1', owner: 1, kind: 'farm', territoryId: 't2', sourceCityId: 'c1', iconId: 'farm' },
      ],
      moves: [],
      colombMoves: [],
      foundCities: [],
    }
    const reservations = computeResourceReservations(draft)
    expect(findFarmPayingCity(1, 't2', cities, territoryById, reservations)).toBeNull()
  })
})

describe('canPlayerIssueOrders', () => {
  it('refuse si le joueur a déjà validé', () => {
    expect(canPlayerIssueOrders(true, 2, 1, 1, 2, new Set([1]))).toBe(false)
  })

  it('autorise le joueur dont c’est le tour', () => {
    expect(canPlayerIssueOrders(true, 2, 0, 1, 1, new Set())).toBe(true)
  })
})

describe('viewerPlayerForOrders', () => {
  it('utilise le joueur actif en vue joueur', () => {
    expect(viewerPlayerForOrders('player', 2, 1)).toBe(2)
  })

  it('utilise le joueur courant en vue admin', () => {
    expect(viewerPlayerForOrders('admin', 2, 1)).toBe(1)
  })
})

describe('currentPlayerFromTurnIndex', () => {
  it('convertit l’index de tour', () => {
    expect(currentPlayerFromTurnIndex(0)).toBe(1)
    expect(currentPlayerFromTurnIndex(1)).toBe(2)
  })
})
