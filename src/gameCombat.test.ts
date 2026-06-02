import { describe, expect, it } from 'vitest'
import { resolveBattlesAfterMoves, resolveCrossingMoves } from './gameCombat'
import type { City, ConstructionOrder, Farm, Soldier } from './gameTypes'

const soldier = (id: string, owner: number, territoryId: string): Soldier => ({
  id,
  owner,
  territoryId,
  iconId: 's',
  carriedGold: 0,
  carriedGrain: 0,
})

describe('resolveCrossingMoves', () => {
  it('tue les deux troupes sur leur case de départ lors d’un croisement', () => {
    const soldiers = [soldier('a', 1, 't1'), soldier('b', 2, 't2')]
    const moves = [
      { id: 'm1', soldierId: 'a', targetTerritoryId: 't2', attack: false },
      { id: 'm2', soldierId: 'b', targetTerritoryId: 't1', attack: false },
    ]
    const result = resolveCrossingMoves(soldiers, moves)
    expect(result.removedSoldierIds).toEqual(new Set(['a', 'b']))
    expect(result.movesToApply).toHaveLength(0)
    expect(result.aftermath).toHaveLength(2)
    expect(result.aftermath.map((item) => item.territoryId).sort()).toEqual(['t1', 't2'])
  })
})

describe('resolveBattlesAfterMoves', () => {
  it('annihile deux troupes ennemies isolées sur la même case', () => {
    const state = {
      soldiers: [soldier('a', 1, 't1'), soldier('b', 2, 't1')],
      colombs: [],
      cities: [] as City[],
      farms: [] as Farm[],
      constructions: [] as ConstructionOrder[],
    }
    const result = resolveBattlesAfterMoves(state)
    expect(result.soldiers).toHaveLength(0)
    expect(result.aftermath).toHaveLength(2)
  })

  it('laisse une troupe alliée survivante quand deux alliés affrontent un ennemi', () => {
    const state = {
      soldiers: [soldier('a', 1, 't1'), soldier('b', 1, 't1'), soldier('c', 2, 't1')],
      colombs: [],
      cities: [] as City[],
      farms: [] as Farm[],
      constructions: [] as ConstructionOrder[],
    }
    const result = resolveBattlesAfterMoves(state)
    expect(result.soldiers).toHaveLength(1)
    expect(result.soldiers[0].owner).toBe(1)
    expect(result.aftermath).toHaveLength(2)
    expect(result.aftermath.some((item) => item.id === 'aftermath-soldier-c')).toBe(true)
  })

  it('détruit une ferme ennemie avec une seule troupe alliée', () => {
    const state = {
      soldiers: [soldier('a', 1, 't1')],
      colombs: [],
      cities: [] as City[],
      farms: [{ id: 'f1', owner: 2, territoryId: 't1' }],
      constructions: [] as ConstructionOrder[],
    }
    const result = resolveBattlesAfterMoves(state)
    expect(result.farms).toHaveLength(0)
    expect(result.aftermath).toHaveLength(1)
  })

  it('nécessite deux troupes pour détruire une ville construite', () => {
    const withOne = {
      soldiers: [soldier('a', 1, 't1')],
      colombs: [],
      cities: [{ id: 'c1', owner: 2, territoryId: 't1', iconId: 'city', gold: 0, grain: 0 }],
      farms: [] as Farm[],
      constructions: [] as ConstructionOrder[],
    }
    expect(resolveBattlesAfterMoves(withOne).cities).toHaveLength(1)

    const withTwo = {
      ...withOne,
      soldiers: [soldier('a', 1, 't1'), soldier('b', 1, 't1')],
    }
    expect(resolveBattlesAfterMoves(withTwo).cities).toHaveLength(0)
  })

  it('détruit une ferme après combat s’il reste une troupe alliée', () => {
    const state = {
      soldiers: [soldier('a', 1, 't1'), soldier('b', 1, 't1'), soldier('c', 2, 't1')],
      colombs: [],
      cities: [] as City[],
      farms: [{ id: 'f1', owner: 2, territoryId: 't1' }],
      constructions: [] as ConstructionOrder[],
    }
    const result = resolveBattlesAfterMoves(state)
    expect(result.soldiers).toHaveLength(1)
    expect(result.farms).toHaveLength(0)
    expect(result.cities).toHaveLength(0)
  })

  it('détruit ville et ferme après combat s’il reste deux troupes alliées', () => {
    const state = {
      soldiers: [
        soldier('a', 1, 't1'),
        soldier('b', 1, 't1'),
        soldier('d', 1, 't1'),
        soldier('c', 2, 't1'),
      ],
      colombs: [],
      cities: [{ id: 'c1', owner: 2, territoryId: 't1', iconId: 'city', gold: 0, grain: 0 }],
      farms: [{ id: 'f1', owner: 2, territoryId: 't1' }],
      constructions: [] as ConstructionOrder[],
    }
    const result = resolveBattlesAfterMoves(state)
    expect(result.soldiers).toHaveLength(2)
    expect(result.farms).toHaveLength(0)
    expect(result.cities).toHaveLength(0)
    expect(result.aftermath.some((item) => item.kind === 'city')).toBe(true)
    expect(result.aftermath.some((item) => item.kind === 'farm')).toBe(true)
  })

  it('détruit un colomb ennemi avec une troupe alliée', () => {
    const state = {
      soldiers: [soldier('a', 1, 't1')],
      colombs: [{ id: 'co1', owner: 2, territoryId: 't1', iconId: 'c' }],
      cities: [] as City[],
      farms: [] as Farm[],
      constructions: [] as ConstructionOrder[],
    }
    const result = resolveBattlesAfterMoves(state)
    expect(result.colombs).toHaveLength(0)
    expect(result.aftermath.some((item) => item.kind === 'colomb')).toBe(true)
  })
})
