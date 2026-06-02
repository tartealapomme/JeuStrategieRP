import { describe, expect, it } from 'vitest'
import { applyConstructionCompletion, tickConstructions } from './gameOrders'
import type { ConstructionOrder } from './gameTypes'

describe('tickConstructions', () => {
  it('sépare chantiers terminés et en cours', () => {
    const constructions: ConstructionOrder[] = [
      {
        id: 'b1',
        owner: 1,
        kind: 'farm',
        territoryId: 't1',
        sourceCityId: 'c1',
        iconId: 'farm',
        turnsLeft: 1,
      },
      {
        id: 'b2',
        owner: 1,
        kind: 'soldier',
        territoryId: 't1',
        sourceCityId: 'c1',
        iconId: 's',
        turnsLeft: 3,
      },
    ]
    const { completing, remaining } = tickConstructions(constructions)
    expect(completing).toHaveLength(1)
    expect(completing[0].id).toBe('b1')
    expect(remaining).toHaveLength(1)
    expect(remaining[0].turnsLeft).toBe(2)
  })
})

describe('applyConstructionCompletion', () => {
  it('crée une ferme à la fin du chantier', () => {
    const order: ConstructionOrder = {
      id: 'build-1',
      owner: 1,
      kind: 'farm',
      territoryId: 't2',
      sourceCityId: 'c1',
      iconId: 'farm',
      turnsLeft: 0,
    }
    const next = applyConstructionCompletion(order, { soldiers: [], farms: [], colombs: [], cities: [] })
    expect(next.farms).toHaveLength(1)
    expect(next.farms[0].id).toBe('farm-build-1')
    expect(next.farms[0].territoryId).toBe('t2')
  })

  it('ne duplique pas une unité déjà créée', () => {
    const order: ConstructionOrder = {
      id: 'build-2',
      owner: 1,
      kind: 'soldier',
      territoryId: 't1',
      sourceCityId: 'c1',
      iconId: 's',
      turnsLeft: 0,
    }
    const existing = {
      soldiers: [
        {
          id: 'soldier-build-2',
          owner: 1,
          territoryId: 't1',
          iconId: 's',
          carriedGold: 0,
          carriedGrain: 0,
        },
      ],
      farms: [],
      colombs: [],
      cities: [],
    }
    const next = applyConstructionCompletion(order, existing)
    expect(next.soldiers).toHaveLength(1)
  })
})
