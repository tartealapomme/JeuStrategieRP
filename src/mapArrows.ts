import type { Point } from './gameTypes'

export type MoveArrow = {
  id: string
  from: Point
  lineEnd: Point
  tip: Point
  headLeft: Point
  headRight: Point
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function buildMoveArrow(from: Point, to: Point, id: string, headLength: number): MoveArrow {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = distance(from, to)
  const angle = Math.atan2(dy, dx)
  const shaftEnd =
    len > headLength * 1.5
      ? { x: to.x - Math.cos(angle) * headLength, y: to.y - Math.sin(angle) * headLength }
      : { x: from.x + dx * 0.5, y: from.y + dy * 0.5 }
  const headWidth = headLength * 0.55
  const headLeft = {
    x: shaftEnd.x - Math.cos(angle) * headLength + Math.sin(angle) * headWidth,
    y: shaftEnd.y - Math.sin(angle) * headLength - Math.cos(angle) * headWidth,
  }
  const headRight = {
    x: shaftEnd.x - Math.cos(angle) * headLength - Math.sin(angle) * headWidth,
    y: shaftEnd.y - Math.sin(angle) * headLength + Math.cos(angle) * headWidth,
  }
  return { id, from, lineEnd: shaftEnd, tip: to, headLeft, headRight }
}

export function moveArrowHeadPolygon(arrow: MoveArrow) {
  return `${arrow.tip.x},${arrow.tip.y} ${arrow.headLeft.x},${arrow.headLeft.y} ${arrow.headRight.x},${arrow.headRight.y}`
}
