import { describe, expect, it } from 'vitest'
import { refreshPlayerFogMemory, snapshotTerritoryIntel } from './fogMemory'
import type { City, ConstructionOrder, Soldier } from './gameTypes'

describe('fogMemory', () => {
  it('mémorise une case explorée hors seigneurie', () => {
    const ownership = new Map<string, number>([['t1', 1], ['t2', 2], ['t3', 2]])
    const neighborMap = new Map<string, Set<string>>([
      ['t1', new Set(['t2'])],
      ['t2', new Set(['t1', 't3'])],
      ['t3', new Set(['t2'])],
    ])
    const soldiers: Soldier[] = [{ id: 's1', owner: 1, territoryId: 't3', iconId: 's', carriedGold: 0, carriedGrain: 0 }]
    const cities: City[] = [{ id: 'c2', owner: 2, territoryId: 't3', iconId: 'city', gold: 0, grain: 0 }]
    const memory = refreshPlayerFogMemory(1, {}, ownership, neighborMap, soldiers, [], cities, [], [])
    expect(memory.t3?.city?.owner).toBe(2)
    expect(memory.t3?.territoryOwner).toBe(2)
  })

  it('retire la ville mémorisée si elle est détruite', () => {
    const intel = snapshotTerritoryIntel('t2', new Map([['t2', 2]]), [], [], [])
    intel.city = { owner: 2, iconId: 'city' }
    const memory = refreshPlayerFogMemory(
      1,
      { t2: intel },
      new Map([['t1', 1]]),
      new Map([['t1', new Set()]]),
      [],
      [],
      [],
      [],
      [] as ConstructionOrder[],
    )
    expect(memory.t2?.city).toBeUndefined()
  })
})
