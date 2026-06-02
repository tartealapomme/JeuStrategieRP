import type { City, Colomb, Farm, Soldier } from './gameTypes'

export function buildUnitCodeMap(
  player: number,
  cities: City[],
  soldiers: Soldier[],
  colombs: Colomb[],
  farms: Farm[],
): Map<string, string> {
  const codes = new Map<string, string>()
  let index = 1
  const stamp = (id: string) => {
    codes.set(id, `${player}.${index}`)
    index += 1
  }
  cities
    .filter((city) => city.owner === player)
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((city) => stamp(city.id))
  farms
    .filter((farm) => farm.owner === player)
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((farm) => stamp(farm.id))
  soldiers
    .filter((soldier) => soldier.owner === player)
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((soldier) => stamp(soldier.id))
  colombs
    .filter((colomb) => colomb.owner === player)
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((colomb) => stamp(colomb.id))
  return codes
}
