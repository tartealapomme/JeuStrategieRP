import { describe, expect, it } from 'vitest'
import { buildUnitCodeMap } from './unitCodes'

describe('buildUnitCodeMap', () => {
  it('numérote les unités d’un joueur', () => {
    const codes = buildUnitCodeMap(
      1,
      [{ id: 'c-a', owner: 1, territoryId: 't1', iconId: 'city', gold: 0, grain: 0 }],
      [
        { id: 's-b', owner: 1, territoryId: 't1', iconId: 's', carriedGold: 0, carriedGrain: 0 },
        { id: 's-a', owner: 1, territoryId: 't2', iconId: 's', carriedGold: 0, carriedGrain: 0 },
      ],
      [],
      [],
    )
    expect(codes.get('c-a')).toBe('1.1')
    expect(codes.get('s-a')).toBe('1.2')
    expect(codes.get('s-b')).toBe('1.3')
  })
})
