const TITLES = ['Domaine']
const ROOTS = [
  'Aigrefort',
  'Aubeciel',
  'Aubeterre',
  'Boisclair',
  'Brumecourt',
  'Castelune',
  'Corval',
  'Drakemont',
  'Eperval',
  'Fauconnier',
  'Froideselve',
  'Givrebois',
  'Hauterive',
  'Lancebrune',
  'Loupemont',
  'Lunegrise',
  'Morneval',
  'Noirval',
  'Ormebrume',
  'Riveclaire',
]
const QUALIFIERS = [
  'aux Trois Tours',
  'de la Lande Grise',
  'de la Porte d Argent',
  'de la Roche Haute',
  'de l Aube Rouge',
  'de l Arc de Pierre',
  'de l Ecu Brise',
  'des Brumes Longues',
  'des Corbeaux',
  'des Hauts Murs',
  'des Mille Chenes',
  'des Vents Froids',
  'du Cerf Blanc',
  'du Croissant Noir',
  'du Fleuve d Or',
  'du Guet d Ambre',
  'du Lys Sombre',
  'du Vieux Pont',
  'sous la Couronne',
  'sur l Eperon',
]

function buildFantasyTerritoryNames() {
  const names: string[] = []
  for (const title of TITLES) {
    for (const root of ROOTS) {
      for (const qualifier of QUALIFIERS) {
        names.push(`${title} de ${root} ${qualifier}`)
        if (names.length >= 400) return names
      }
    }
  }
  return names
}

export const MEDIEVAL_TERRITORY_NAMES = buildFantasyTerritoryNames()
