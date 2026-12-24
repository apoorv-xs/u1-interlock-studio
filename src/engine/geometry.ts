import * as THREE from 'three'
import type { InterlockType } from './materials'

export type PresetModelId = 'coupon' | 'handle' | 'hinge' | 'custom_part' | 'custom_stl'
export type CustomShapeId = 'box' | 'cylinder' | 'l_bracket' | 'flange' | 'enclosure'
export type SplitAxis = 'X' | 'Y' | 'Z'

export interface CustomPartSpec {
  shape: CustomShapeId
  lengthMm: number // X: 36 to 180
  widthMm: number // Z (plan depth): 24 to 120
  heightMm: number // Y (extrusion height): 6 to 64
  wallThicknessMm: number // clamped strictly below min(L, W, H) / 2
  mountingHoles: boolean
}

export const DEFAULT_CUSTOM_PART: CustomPartSpec = {
  shape: 'l_bracket',
  lengthMm: 92,
  widthMm: 44,
  heightMm: 16,
  wallThicknessMm: 5.5,
  mountingHoles: true,
}

export function clampWallThickness(spec: CustomPartSpec): number {
  const minDim = Math.min(spec.lengthMm, spec.widthMm, spec.heightMm)
  const maxSafeWall = Math.max(1.5, minDim * 0.45)
  return Number(THREE.MathUtils.clamp(spec.wallThicknessMm, 1.5, maxSafeWall).toFixed(1))
}

export interface InterlockParams {
  model: PresetModelId
  interlockType: InterlockType
  splitAxis: SplitAxis
  splitPosition: number // 0.25 to 0.75 normalized
  interlockCount: number // 1 to 7
  interlockDepthMm: number // 2 to 10 mm
  clearanceMm: number // 0.00 to 0.30 mm
  customPart?: CustomPartSpec
}

export interface GeneratedBody {
  id: string
  name: string
  toolheadId: 1 | 2 | 3 | 4
  geometry: THREE.BufferGeometry
}

export interface MeshStats {
  triangles: number
  vertices: number
  widthMm: number
  depthMm: number
  heightMm: number
  isWatertightHint: boolean
  boundaryEdges: number
}

export interface GeneratedAssembly {
  bodies: GeneratedBody[]
  stats: MeshStats
  bounds: THREE.Box3
}

const DEFAULT_DIMS: Record<PresetModelId, { w: number; h: number; d: number }> = {
  coupon: { w: 68, h: 10, d: 28 },
  handle: { w: 112, h: 24, d: 30 },
  hinge: { w: 80, h: 12, d: 40 },
  custom_part: { w: 92, h: 16, d: 44 },
  custom_stl: { w: 72, h: 20, d: 36 },
}

export interface HingePocketSpec {
  halfW: number
  halfD: number
  splitX: number
}

/**
 * Quantizes vertex positions at 1e-3 mm and counts undirected edges whose
 * incidence != 2. A value of 0 means strictly closed & watertight.
 */
export function countBoundaryEdges(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position')
  if (!pos || pos.count < 3) return 1
  const idx = geo.getIndex()
  const triCount = idx ? idx.count / 3 : pos.count / 3

  const quant = 1000
  const keyMap = new Map<string, number>()
  const getVid = (rawIdx: number): number => {
    const x = Math.round(pos.getX(rawIdx) * quant)
    const y = Math.round(pos.getY(rawIdx) * quant)
    const z = Math.round(pos.getZ(rawIdx) * quant)
    const k = `${x},${y},${z}`
    let id = keyMap.get(k)
    if (id === undefined) {
      id = keyMap.size
      keyMap.set(k, id)
    }
    return id
  }

  const edgeCounts = new Map<string, number>()
  const addEdge = (a: number, b: number) => {
    if (a === b) return
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    const ek = `${lo}:${hi}`
    edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1)
  }

  for (let i = 0; i < triCount; i++) {
    const i0 = idx ? idx.getX(i * 3) : i * 3
    const i1 = idx ? idx.getX(i * 3 + 1) : i * 3 + 1
    const i2 = idx ? idx.getX(i * 3 + 2) : i * 3 + 2
    const v0 = getVid(i0)
    const v1 = getVid(i1)
    const v2 = getVid(i2)
    if (v0 === v1 || v1 === v2 || v2 === v0) continue
    addEdge(v0, v1)
    addEdge(v1, v2)
    addEdge(v2, v0)
  }

  let bad = 0
  for (const c of edgeCounts.values()) {
    if (c !== 2) bad++
  }
  return bad
}

function computeSeamMetrics(width: number, depth: number, params: InterlockParams) {
  const halfW = width / 2
  const halfD = depth / 2
  const splitX = -halfW + width * THREE.MathUtils.clamp(params.splitPosition, 0.25, 0.75)
  const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)

  const rightHoleMargin = params.model === 'coupon' ? 14.5 : params.model === 'hinge' ? 13.5 : 3.5
  const maxSafeDepth = Math.max(1.5, Math.min(12, width * 0.28, halfW - splitX - rightHoleMargin))
  const rawDepth = THREE.MathUtils.clamp(params.interlockDepthMm, 1.5, maxSafeDepth)

  return { halfW, halfD, splitX, clear, rawDepth }
}

/**
 * Computes tooth center-Y positions & safe widths guaranteeing crisp flare
 * (true 16.5 deg trapezoidal dovetails) and strictly positive wall clearance.
 */
function computeToothLayout(
  depth: number,
  params: InterlockParams,
  clear: number,
  rawDepth: number,
  hingePocket: HingePocketSpec | null
) {
  const count = Math.max(1, Math.min(7, Math.round(params.interlockCount)))
  const marginD = Math.max(2.2, depth * 0.08)
  const toothCenters: number[] = []
  let slotPitch = Math.max(4, (depth - marginD * 2) / count)

  if (hingePocket) {
    const pocketClearY = hingePocket.halfD + clear + 1.4
    const bandTopMax = depth / 2 - marginD
    const bandHeight = Math.max(2.4, bandTopMax - pocketClearY)
    const perSide = Math.max(1, Math.floor(count / 2))
    slotPitch = bandHeight / perSide
    for (let i = 0; i < perSide; i++) toothCenters.push(-bandTopMax + slotPitch * (i + 0.5))
    for (let i = 0; i < perSide; i++) toothCenters.push(pocketClearY + slotPitch * (i + 0.5))
  } else {
    const usableD = Math.max(4, depth - marginD * 2)
    slotPitch = usableD / count
    for (let i = 0; i < count; i++) toothCenters.push(-depth / 2 + marginD + slotPitch * (i + 0.5))
  }

  const maxAllowedHead = Math.max(1.8, slotPitch - clear * 2 - 0.9)

  const flarePerSide = rawDepth * Math.tan((16.5 * Math.PI) / 180)
  let neckW: number
  let headW: number
  if (params.interlockType === 'dovetail') {
    headW = Math.min(maxAllowedHead, Math.max(2.6, slotPitch * 0.78))
    const targetNeck = Math.min(headW / 1.48, headW - flarePerSide * 1.15)
    neckW = Math.max(1.2, Math.min(headW * 0.70, targetNeck))
    if (headW / neckW < 1.38) {
      neckW = Math.max(1.1, headW / 1.45)
    }
  } else {
    neckW = Math.min(slotPitch * 0.36, maxAllowedHead * 0.56, Math.max(1.2, slotPitch * 0.30))
    headW = Math.min(maxAllowedHead, Math.max(neckW * 1.55, neckW + 1.0))
  }

  return { toothCenters, neckW, headW, marginD }
}

function buildStandardInterlockShapes(
  width: number,
  depth: number,
  params: InterlockParams
): { shapeA: THREE.Shape; shapeB: THREE.Shape; splitX: number; hingePocket: HingePocketSpec | null } {
  const { halfW, halfD, splitX, clear, rawDepth } = computeSeamMetrics(width, depth, params)
  const splitA = splitX - clear / 2
  const splitB = splitX + clear / 2

  const useHingePocket = params.model === 'hinge' && params.interlockType === 'bridge'
  const hingePocket: HingePocketSpec | null = useHingePocket
    ? { halfW: 2.2, halfD: Math.max(4.0, Math.min(depth * 0.16, 6.2)), splitX }
    : null

  const edgeOffset = params.model === 'handle' ? 3.2 : params.model === 'hinge' ? 2.0 : 1.6
  const { toothCenters, neckW, headW } = computeToothLayout(depth, params, clear, rawDepth, hingePocket)

  const getToothVerts = (cy: number, isCavity: boolean): Array<[number, number]> => {
    const seamX = isCavity ? splitB : splitA
    const nHalf = neckW / 2 + (isCavity ? clear : 0)
    const hHalf = headW / 2 + (isCavity ? clear : 0)
    const tipX = splitA + rawDepth + (isCavity ? clear : 0)

    if (params.interlockType === 'dovetail') {
      return [
        [seamX, cy - nHalf],
        [tipX, cy - hHalf],
        [tipX, cy + hHalf],
        [seamX, cy + nHalf],
      ]
    } else if (params.interlockType === 'mushroom') {
      const len = Math.max(1.2, tipX - seamX)
      const stemX = seamX + len * 0.50
      return [
        [seamX, cy - nHalf * 0.85],
        [stemX, cy - nHalf * 0.85],
        [stemX, cy - hHalf],
        [tipX, cy - hHalf * 0.92],
        [tipX, cy + hHalf * 0.92],
        [stemX, cy + hHalf],
        [stemX, cy + nHalf * 0.85],
        [seamX, cy + nHalf * 0.85],
      ]
    } else {
      const tabHalf = hHalf * 0.78
      const tabTipX = splitA + rawDepth * 0.82 + (isCavity ? clear : 0)
      return [
        [seamX, cy - tabHalf],
        [tabTipX, cy - tabHalf],
        [tabTipX, cy + tabHalf],
        [seamX, cy + tabHalf],
      ]
    }
  }

  const pushInterlockEdge = (shape: THREE.Shape, dir: 1 | -1, isCavity: boolean) => {
    const seamX = isCavity ? splitB : splitA
    const pocketMinY = hingePocket ? -(hingePocket.halfD + clear) : 0
    const pocketMaxY = hingePocket ? hingePocket.halfD + clear : 0
    const pocketWallX = hingePocket
      ? isCavity
        ? splitX + hingePocket.halfW + clear
        : splitX - hingePocket.halfW - clear
      : seamX

    const lower = toothCenters.filter((y) => y < 0).sort((a, b) => a - b)
    const upper = toothCenters.filter((y) => y >= 0).sort((a, b) => a - b)

    if (dir === 1) {
      for (const cy of lower) {
        for (const [vx, vy] of getToothVerts(cy, isCavity)) shape.lineTo(vx, vy)
      }
      if (hingePocket) {
        shape.lineTo(seamX, pocketMinY)
        shape.lineTo(pocketWallX, pocketMinY)
        shape.lineTo(pocketWallX, pocketMaxY)
        shape.lineTo(seamX, pocketMaxY)
      }
      for (const cy of upper) {
        for (const [vx, vy] of getToothVerts(cy, isCavity)) shape.lineTo(vx, vy)
      }
    } else {
      for (let i = upper.length - 1; i >= 0; i--) {
        const cy = upper[i]
        if (cy === undefined) continue
        const verts = getToothVerts(cy, isCavity)
        for (let j = verts.length - 1; j >= 0; j--) {
          const pt = verts[j]
          if (pt) shape.lineTo(pt[0], pt[1])
        }
      }
      if (hingePocket) {
        shape.lineTo(seamX, pocketMaxY)
        shape.lineTo(pocketWallX, pocketMaxY)
        shape.lineTo(pocketWallX, pocketMinY)
        shape.lineTo(seamX, pocketMinY)
      }
      for (let i = lower.length - 1; i >= 0; i--) {
        const cy = lower[i]
        if (cy === undefined) continue
        const verts = getToothVerts(cy, isCavity)
        for (let j = verts.length - 1; j >= 0; j--) {
          const pt = verts[j]
          if (pt) shape.lineTo(pt[0], pt[1])
        }
      }
    }
  }

  const shapeA = new THREE.Shape()
  shapeA.moveTo(-halfW + edgeOffset, -halfD)
  shapeA.lineTo(splitA, -halfD)
  pushInterlockEdge(shapeA, 1, false)
  shapeA.lineTo(splitA, halfD)
  shapeA.lineTo(-halfW + edgeOffset, halfD)
  shapeA.quadraticCurveTo(-halfW, halfD, -halfW, halfD - edgeOffset)
  shapeA.lineTo(-halfW, -halfD + edgeOffset)
  shapeA.quadraticCurveTo(-halfW, -halfD, -halfW + edgeOffset, -halfD)

  const shapeB = new THREE.Shape()
  shapeB.moveTo(splitB, -halfD)
  shapeB.lineTo(halfW - edgeOffset, -halfD)
  shapeB.quadraticCurveTo(halfW, -halfD, halfW, -halfD + edgeOffset)
  shapeB.lineTo(halfW, halfD - edgeOffset)
  shapeB.quadraticCurveTo(halfW, halfD, halfW - edgeOffset, halfD)
  shapeB.lineTo(splitB, halfD)
  pushInterlockEdge(shapeB, -1, true)
  shapeB.lineTo(splitB, -halfD)

  if (params.model === 'coupon') {
    const holeA = new THREE.Path()
    holeA.absarc(-halfW + 10, 0, 3.2, 0, Math.PI * 2, true)
    shapeA.holes.push(holeA)

    const holeB = new THREE.Path()
    holeB.absarc(halfW - 10, 0, 3.2, 0, Math.PI * 2, true)
    shapeB.holes.push(holeB)
  } else if (params.model === 'hinge') {
    for (const sy of [-1, 1]) {
      const ha = new THREE.Path()
      ha.absarc(-halfW + 9, sy * (halfD - 9), 2.8, 0, Math.PI * 2, true)
      shapeA.holes.push(ha)

      const hb = new THREE.Path()
      hb.absarc(halfW - 9, sy * (halfD - 9), 2.8, 0, Math.PI * 2, true)
      shapeB.holes.push(hb)
    }
  }

  return { shapeA, shapeB, splitX, hingePocket }
}

/**
 * Flush nominal-envelope 3-body Bridge assembly:
 * - T1 occupies x <= splitX - coreHalfW - clear
 * - T3 (Bridge_Core_T3) sits strictly centered at splitX with double-sided dovetail tabs
 * - T2 occupies x >= splitX + coreHalfW + clear
 */
function buildHandleBridgeShapes(
  width: number,
  depth: number,
  params: InterlockParams
): { shapeA: THREE.Shape; shapeB: THREE.Shape; shapeC: THREE.Shape; bridgeCoreHalfW: number; splitX: number } {
  const { halfW, halfD, splitX, clear, rawDepth } = computeSeamMetrics(width, depth, params)
  const coreHalfW = 2.6
  const tabLen = Math.max(2.0, Math.min(rawDepth * 0.72, 6.2))
  const edgeOffset = Math.min(3.2, halfD * 0.25)

  const aSeamX = splitX - coreHalfW - clear
  const bSeamX = splitX + coreHalfW + clear
  const cLeftX = splitX - coreHalfW
  const cRightX = splitX + coreHalfW

  const { toothCenters, neckW, headW } = computeToothLayout(
    depth,
    { ...params, interlockType: 'dovetail' },
    clear,
    tabLen,
    null
  )

  const emitTabsLeft = (shape: THREE.Shape, dir: 1 | -1, isCavity: boolean) => {
    const seamX = isCavity ? aSeamX : cLeftX
    const tipX = cLeftX - tabLen - (isCavity ? clear : 0)
    const nHalf = neckW / 2 + (isCavity ? clear : 0)
    const hHalf = headW / 2 + (isCavity ? clear : 0)

    const ordered = dir === 1 ? toothCenters : [...toothCenters].reverse()
    for (const cy of ordered) {
      if (dir === 1) {
        shape.lineTo(seamX, cy - nHalf)
        shape.lineTo(tipX, cy - hHalf)
        shape.lineTo(tipX, cy + hHalf)
        shape.lineTo(seamX, cy + nHalf)
      } else {
        shape.lineTo(seamX, cy + nHalf)
        shape.lineTo(tipX, cy + hHalf)
        shape.lineTo(tipX, cy - hHalf)
        shape.lineTo(seamX, cy - nHalf)
      }
    }
  }

  const emitTabsRight = (shape: THREE.Shape, dir: 1 | -1, isCavity: boolean) => {
    const seamX = isCavity ? bSeamX : cRightX
    const tipX = cRightX + tabLen + (isCavity ? clear : 0)
    const nHalf = neckW / 2 + (isCavity ? clear : 0)
    const hHalf = headW / 2 + (isCavity ? clear : 0)

    const ordered = dir === 1 ? toothCenters : [...toothCenters].reverse()
    for (const cy of ordered) {
      if (dir === 1) {
        shape.lineTo(seamX, cy - nHalf)
        shape.lineTo(tipX, cy - hHalf)
        shape.lineTo(tipX, cy + hHalf)
        shape.lineTo(seamX, cy + nHalf)
      } else {
        shape.lineTo(seamX, cy + nHalf)
        shape.lineTo(tipX, cy + hHalf)
        shape.lineTo(tipX, cy - hHalf)
        shape.lineTo(seamX, cy - nHalf)
      }
    }
  }

  const shapeA = new THREE.Shape()
  shapeA.moveTo(-halfW + edgeOffset, -halfD)
  shapeA.lineTo(aSeamX, -halfD)
  emitTabsLeft(shapeA, 1, true)
  shapeA.lineTo(aSeamX, halfD)
  shapeA.lineTo(-halfW + edgeOffset, halfD)
  shapeA.quadraticCurveTo(-halfW, halfD, -halfW, halfD - edgeOffset)
  shapeA.lineTo(-halfW, -halfD + edgeOffset)
  shapeA.quadraticCurveTo(-halfW, -halfD, -halfW + edgeOffset, -halfD)

  const shapeB = new THREE.Shape()
  shapeB.moveTo(bSeamX, -halfD)
  shapeB.lineTo(halfW - edgeOffset, -halfD)
  shapeB.quadraticCurveTo(halfW, -halfD, halfW, -halfD + edgeOffset)
  shapeB.lineTo(halfW, halfD - edgeOffset)
  shapeB.quadraticCurveTo(halfW, halfD, halfW - edgeOffset, halfD)
  shapeB.lineTo(bSeamX, halfD)
  emitTabsRight(shapeB, -1, true)
  shapeB.lineTo(bSeamX, -halfD)

  const shapeC = new THREE.Shape()
  shapeC.moveTo(cLeftX, -halfD)
  shapeC.lineTo(cRightX, -halfD)
  emitTabsRight(shapeC, 1, false)
  shapeC.lineTo(cRightX, halfD)
  shapeC.lineTo(cLeftX, halfD)
  emitTabsLeft(shapeC, -1, false)
  shapeC.lineTo(cLeftX, -halfD)

  return { shapeA, shapeB, shapeC, bridgeCoreHalfW: coreHalfW, splitX }
}

/**
 * Builds a single continuous, zero-internal-seam L-Bracket upright arm joined cleanly
 * to the left flat face `x = armRightX` of `baseGeo` (height `h`, depth `d`).
 * Omits the shared `y ∈ [0, h]` interface on BOTH solids so slicers see ONE unbroken
 * connected manifold shell with continuous infill across the corner.
 */
function buildUnifiedLBracketGeo(
  baseGeo: THREE.BufferGeometry,
  halfW: number,
  armRightX: number,
  halfD: number,
  baseH: number,
  wingH: number
): THREE.BufferGeometry {
  const nn = baseGeo.index ? baseGeo.toNonIndexed() : baseGeo.clone()
  const srcPos = nn.getAttribute('position') as THREE.BufferAttribute
  const tris: number[] = []

  const eps = 1e-3
  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number
  ) => {
    tris.push(ax, ay, az, bx, by, bz, cx, cy, cz)
  }

  // Keep every triangle of baseGeo EXCEPT the flat left wall at x == armRightX
  const srcCount = srcPos.count / 3
  for (let i = 0; i < srcCount; i++) {
    const x0 = srcPos.getX(i * 3)
    const x1 = srcPos.getX(i * 3 + 1)
    const x2 = srcPos.getX(i * 3 + 2)
    if (
      Math.abs(x0 - armRightX) < eps &&
      Math.abs(x1 - armRightX) < eps &&
      Math.abs(x2 - armRightX) < eps
    ) {
      continue // Omit hidden shared interface
    }
    pushTri(
      x0, srcPos.getY(i * 3), srcPos.getZ(i * 3),
      x1, srcPos.getY(i * 3 + 1), srcPos.getZ(i * 3 + 1),
      x2, srcPos.getY(i * 3 + 2), srcPos.getZ(i * 3 + 2)
    )
  }
  nn.dispose()

  const xL = -halfW
  const xR = armRightX
  const zF = halfD
  const zB = -halfD
  const y0 = 0
  const y1 = baseH
  const y2 = wingH

  // Upright arm exterior faces (outward CCW winding), omitting the inner x=xR [y0..y1] seam
  // Left wall (x = xL, normal -X): 2 bands so vertices at y=y1 match front/back walls (zero T-junctions!)
  pushTri(xL, y0, zB, xL, y0, zF, xL, y1, zF)
  pushTri(xL, y0, zB, xL, y1, zF, xL, y1, zB)
  pushTri(xL, y1, zB, xL, y1, zF, xL, y2, zF)
  pushTri(xL, y1, zB, xL, y2, zF, xL, y2, zB)
  // Upper right wall (x = xR, y in [y1..y2], normal +X)
  pushTri(xR, y1, zF, xR, y1, zB, xR, y2, zB)
  pushTri(xR, y1, zF, xR, y2, zB, xR, y2, zF)
  // Top face (y = y2, normal +Y)
  pushTri(xL, y2, zF, xR, y2, zF, xR, y2, zB)
  pushTri(xL, y2, zF, xR, y2, zB, xL, y2, zB)
  // Bottom face (y = y0, normal -Y)
  pushTri(xL, y0, zB, xR, y0, zB, xR, y0, zF)
  pushTri(xL, y0, zB, xR, y0, zF, xL, y0, zF)
  // Front wall (z = zF, normal +Z): lower + upper bands so edge at y=y1 matches baseGeo cleanly
  pushTri(xL, y0, zF, xR, y0, zF, xR, y1, zF)
  pushTri(xL, y0, zF, xR, y1, zF, xL, y1, zF)
  pushTri(xL, y1, zF, xR, y1, zF, xR, y2, zF)
  pushTri(xL, y1, zF, xR, y2, zF, xL, y2, zF)
  // Back wall (z = zB, normal -Z): lower + upper bands
  pushTri(xR, y0, zB, xL, y0, zB, xL, y1, zB)
  pushTri(xR, y0, zB, xL, y1, zB, xR, y1, zB)
  pushTri(xR, y1, zB, xL, y1, zB, xL, y2, zB)
  pushTri(xR, y1, zB, xL, y2, zB, xR, y2, zB)

  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3))
  out.computeBoundingBox()
  out.computeVertexNormals()
  return out
}

/**
 * Analytic 5-shape Custom Part Builder feeding directly into Dovetail, T-Anchor, and Bridge.
 * Every shape is a SINGLE continuous, zero-internal-coplanar-seam manifold solid
 * (100% synchronous and WASM-free; boundaryEdges = 0).
 */
function buildCustomPartBodies(params: InterlockParams): GeneratedBody[] {
  const spec = params.customPart ?? DEFAULT_CUSTOM_PART
  const w = THREE.MathUtils.clamp(spec.lengthMm, 36, 180)
  const d = THREE.MathUtils.clamp(spec.widthMm, 24, 120)
  const h = THREE.MathUtils.clamp(spec.heightMm, 6, 64)
  const wall = clampWallThickness({ ...spec, lengthMm: w, widthMm: d, heightMm: h })
  const halfW = w / 2
  const halfD = d / 2
  const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)

  const safeSplitParams: InterlockParams = {
    ...params,
    model: 'custom_part',
    splitPosition: THREE.MathUtils.clamp(params.splitPosition, 0.32, 0.68),
  }

  const addHole = (shape: THREE.Shape, cx: number, cy: number, r: number) => {
    const hole = new THREE.Path()
    hole.absarc(cx, cy, Math.max(1.2, r), 0, Math.PI * 2, true)
    shape.holes.push(hole)
  }

  // L-Bracket: build Body A's base shifted right of armRightX with flat left wall x = armRightX,
  // then stitch the upright arm cleanly as a SINGLE unbroken manifold solid (zero internal seam!).
  if (spec.shape === 'l_bracket') {
    const wingThick = Math.max(wall, 5.0)
    const wingH = Math.max(h + 8, Math.min(h * 2.1, 48))
    const armRightX = -halfW + wingThick
    const baseW = w - wingThick

    const makeBaseWithArm = (): GeneratedBody[] => {
      const localParams: InterlockParams = {
        ...safeSplitParams,
        splitPosition: THREE.MathUtils.clamp(
          ((-halfW + w * safeSplitParams.splitPosition) - armRightX) / Math.max(12, baseW),
          0.3,
          0.72
        ),
      }
      const xShift = wingThick / 2

      if (params.interlockType === 'bridge') {
        const { shapeA, shapeB, shapeC } = buildHandleBridgeShapes(baseW, d, localParams)
        const baseHalfW = baseW / 2
        const coreHalfW = 2.6
        const splitX = -baseHalfW + baseW * THREE.MathUtils.clamp(localParams.splitPosition, 0.3, 0.72)
        const aSeamX = splitX - coreHalfW - clear
        // Keep strictly the right-side interlock seam pts (exclude left rounded corner)
        const pts = shapeA.getPoints(16)
        const firstSeam = pts.findIndex((p) => p.x >= aSeamX - 0.01 && Math.abs(p.y + halfD) < 0.05)
        const lastSeam = (() => {
          for (let i = pts.length - 1; i >= 0; i--) {
            const p = pts[i]
            if (p && p.x >= aSeamX - 0.01 && Math.abs(p.y - halfD) < 0.05) return i
          }
          return -1
        })()
        const flatBaseA = new THREE.Shape()
        flatBaseA.moveTo(-baseHalfW, -halfD)
        if (firstSeam >= 0 && lastSeam > firstSeam) {
          for (let i = firstSeam; i <= lastSeam; i++) {
            const p = pts[i]
            if (p) flatBaseA.lineTo(p.x, p.y)
          }
        } else {
          flatBaseA.lineTo(aSeamX, -halfD)
          flatBaseA.lineTo(aSeamX, halfD)
        }
        flatBaseA.lineTo(-baseHalfW, halfD)
        flatBaseA.lineTo(-baseHalfW, -halfD)
        if (spec.mountingHoles) {
          const r = Math.min(2.6, d * 0.075)
          addHole(shapeB, baseHalfW - Math.max(r + 3, 8.5), -(halfD - Math.max(r + 3, 7)), r)
          addHole(shapeB, baseHalfW - Math.max(r + 3, 8.5), halfD - Math.max(r + 3, 7), r)
        }
        const baseGeoA = extrudeExactBody(flatBaseA, h)
        baseGeoA.translate(xShift, 0, 0)
        const unifiedA = buildUnifiedLBracketGeo(baseGeoA, halfW, armRightX, halfD, h, wingH)
        baseGeoA.dispose()

        const geoB = extrudeExactBody(shapeB, h)
        geoB.translate(xShift, 0, 0)
        const geoC = extrudeExactBody(shapeC, h)
        geoC.translate(xShift, 0, 0)
        return [
          { id: 'body-a', name: 'Custom_l_bracket_T1', toolheadId: 1, geometry: unifiedA },
          { id: 'body-b', name: 'Custom_l_bracket_T2', toolheadId: 2, geometry: geoB },
          { id: 'body-c', name: 'Custom_l_bracket_Bridge_T3', toolheadId: 3, geometry: geoC },
        ]
      }

      const { shapeA, shapeB } = buildStandardInterlockShapes(baseW, d, localParams)
      const baseHalfW = baseW / 2
      const splitX = -baseHalfW + baseW * THREE.MathUtils.clamp(localParams.splitPosition, 0.3, 0.72)
      const splitA = splitX - clear / 2
      const pts = shapeA.getPoints(16)
      const firstSeam = pts.findIndex((p) => p.x >= splitA - 0.01 && Math.abs(p.y + halfD) < 0.05)
      const lastSeam = (() => {
        for (let i = pts.length - 1; i >= 0; i--) {
          const p = pts[i]
          if (p && p.x >= splitA - 0.01 && Math.abs(p.y - halfD) < 0.05) return i
        }
        return -1
      })()
      const flatBaseA = new THREE.Shape()
      flatBaseA.moveTo(-baseHalfW, -halfD)
      if (firstSeam >= 0 && lastSeam > firstSeam) {
        for (let i = firstSeam; i <= lastSeam; i++) {
          const p = pts[i]
          if (p) flatBaseA.lineTo(p.x, p.y)
        }
      } else {
        flatBaseA.lineTo(splitA, -halfD)
        flatBaseA.lineTo(splitA, halfD)
      }
      flatBaseA.lineTo(-baseHalfW, halfD)
      flatBaseA.lineTo(-baseHalfW, -halfD)

      if (spec.mountingHoles) {
        const r = Math.min(2.6, d * 0.075)
        const my = halfD - Math.max(r + 3, 7)
        addHole(shapeB, baseHalfW - Math.max(r + 3, 8.5), -my, r)
        addHole(shapeB, baseHalfW - Math.max(r + 3, 8.5), my, r)
      }

      const baseGeoA = extrudeExactBody(flatBaseA, h)
      baseGeoA.translate(xShift, 0, 0)
      const unifiedA = buildUnifiedLBracketGeo(baseGeoA, halfW, armRightX, halfD, h, wingH)
      baseGeoA.dispose()

      const geoB = extrudeExactBody(shapeB, h)
      geoB.translate(xShift, 0, 0)
      return [
        { id: 'body-a', name: 'Custom_l_bracket_T1', toolheadId: 1, geometry: unifiedA },
        { id: 'body-b', name: 'Custom_l_bracket_T2', toolheadId: 2, geometry: geoB },
      ]
    }

    return makeBaseWithArm()
  }

  // Box & Flange: single continuous extruded manifold solids (zero coplanar glued rings!)
  if (spec.shape === 'box' || spec.shape === 'flange') {
    if (params.interlockType === 'bridge') {
      const { shapeA, shapeB, shapeC, splitX } = buildHandleBridgeShapes(w, d, safeSplitParams)
      if (spec.mountingHoles) {
        const r = spec.shape === 'flange' ? Math.min(3.8, d * 0.095) : Math.min(2.6, d * 0.075)
        const mx = Math.max(r + 3, Math.min(10, (halfW - Math.abs(splitX)) * 0.35))
        const my = halfD - Math.max(r + 3, 7)
        addHole(shapeA, -halfW + mx, -my, r)
        addHole(shapeA, -halfW + mx, my, r)
        addHole(shapeB, halfW - mx, -my, r)
        addHole(shapeB, halfW - mx, my, r)
      }
      return [
        { id: 'body-a', name: `Custom_${spec.shape}_T1`, toolheadId: 1, geometry: extrudeExactBody(shapeA, h) },
        { id: 'body-b', name: `Custom_${spec.shape}_T2`, toolheadId: 2, geometry: extrudeExactBody(shapeB, h) },
        { id: 'body-c', name: `Custom_${spec.shape}_Bridge_T3`, toolheadId: 3, geometry: extrudeExactBody(shapeC, h) },
      ]
    }

    const { shapeA, shapeB } = buildStandardInterlockShapes(w, d, safeSplitParams)
    if (spec.mountingHoles) {
      const r = spec.shape === 'flange' ? Math.min(3.8, d * 0.095) : Math.min(2.6, d * 0.075)
      const mx = Math.max(r + 3, 8.5)
      const my = halfD - Math.max(r + 3, 7)
      addHole(shapeA, -halfW + mx, -my, r)
      addHole(shapeA, -halfW + mx, my, r)
      addHole(shapeB, halfW - mx, -my, r)
      addHole(shapeB, halfW - mx, my, r)
    }
    return [
      { id: 'body-a', name: `Custom_${spec.shape}_T1`, toolheadId: 1, geometry: extrudeExactBody(shapeA, h) },
      { id: 'body-b', name: `Custom_${spec.shape}_T2`, toolheadId: 2, geometry: extrudeExactBody(shapeB, h) },
    ]
  }

  // Cylinder/Sleeve & Enclosure/Case: single continuous hollow manifold solids (zero coplanar lip!)
  const isCylinder = spec.shape === 'cylinder'
  const outerR = Math.min(halfD, halfW * 0.92)
  const capW = isCylinder ? outerR * 2 : w
  const capD = isCylinder ? outerR * 2 : d
  const cHalfW = capW / 2
  const cHalfD = capD / 2
  const splitX = -cHalfW + capW * THREE.MathUtils.clamp(safeSplitParams.splitPosition, 0.35, 0.65)
  const rawDepth = THREE.MathUtils.clamp(params.interlockDepthMm, 2.0, Math.min(8, cHalfW * 0.25))

  if (params.interlockType === 'bridge') {
    const { shapeA, shapeB, shapeC } = buildHandleBridgeShapes(capW, capD, safeSplitParams)
    const coreHalfW = 2.6
    const tabLen = Math.max(2.0, Math.min(rawDepth * 0.72, 6.2))
    const aLimitX = splitX - coreHalfW - clear - tabLen - 2.0
    const bLimitX = splitX + coreHalfW + clear + tabLen + 2.0
    const availA = Math.max(0, aLimitX - (-cHalfW + 2.0))
    const availB = Math.max(0, cHalfW - 2.0 - bLimitX)
    const r = Math.max(1.8, Math.min(cHalfD - wall, Math.min(availA, availB) * 0.42))
    if ((isCylinder || spec.shape === 'enclosure') && availA > r * 2 + 1.5 && availB > r * 2 + 1.5) {
      addHole(shapeA, (-cHalfW + 2.0 + aLimitX) / 2, 0, r)
      addHole(shapeB, (bLimitX + cHalfW - 2.0) / 2, 0, r)
    }
    return [
      { id: 'body-a', name: `Custom_${spec.shape}_T1`, toolheadId: 1, geometry: extrudeExactBody(shapeA, h) },
      { id: 'body-b', name: `Custom_${spec.shape}_T2`, toolheadId: 2, geometry: extrudeExactBody(shapeB, h) },
      { id: 'body-c', name: `Custom_${spec.shape}_Bridge_T3`, toolheadId: 3, geometry: extrudeExactBody(shapeC, h) },
    ]
  }

  const { shapeA, shapeB } = buildStandardInterlockShapes(capW, capD, {
    ...safeSplitParams,
    interlockDepthMm: rawDepth,
  })

  if (spec.mountingHoles || isCylinder) {
    const cavityR = Math.max(2.4, Math.min(cHalfD - wall, cHalfW * 0.24))
    const cxA = -cHalfW * 0.55
    const cxB = cHalfW * 0.55
    if (isCylinder) {
      addHole(shapeA, cxA, 0, cavityR * 0.72)
      addHole(shapeB, cxB, 0, cavityR * 0.72)
    } else {
      const pad = Math.max(2.0, wall)
      const aRight = splitX - clear / 2 - pad
      if (aRight - (-cHalfW + pad) > 4 && capD - pad * 2 > 4) {
        const innerA = new THREE.Path()
        innerA.moveTo(-cHalfW + pad, -cHalfD + pad)
        innerA.lineTo(-cHalfW + pad, cHalfD - pad)
        innerA.lineTo(aRight, cHalfD - pad)
        innerA.lineTo(aRight, -cHalfD + pad)
        innerA.lineTo(-cHalfW + pad, -cHalfD + pad)
        shapeA.holes.push(innerA)
      }
      const bLeft = splitX + clear / 2 + rawDepth + pad
      if (cHalfW - pad - bLeft > 4 && capD - pad * 2 > 4) {
        const innerB = new THREE.Path()
        innerB.moveTo(bLeft, -cHalfD + pad)
        innerB.lineTo(bLeft, cHalfD - pad)
        innerB.lineTo(cHalfW - pad, cHalfD - pad)
        innerB.lineTo(cHalfW - pad, -cHalfD + pad)
        innerB.lineTo(bLeft, -cHalfD + pad)
        shapeB.holes.push(innerB)
      }
    }
  }

  return [
    { id: 'body-a', name: `Custom_${spec.shape}_T1`, toolheadId: 1, geometry: extrudeExactBody(shapeA, h) },
    { id: 'body-b', name: `Custom_${spec.shape}_T2`, toolheadId: 2, geometry: extrudeExactBody(shapeB, h) },
  ]
}

function extrudeExactBody(shape: THREE.Shape, heightMm: number): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(2, heightMm),
    bevelEnabled: false,
    curveSegments: 16,
  })
  geo.rotateX(-Math.PI / 2)
  geo.computeVertexNormals()
  return geo
}

function orientAssembly(bodies: GeneratedBody[], axis: SplitAxis): void {
  for (const b of bodies) {
    if (axis === 'Z') {
      b.geometry.rotateY(Math.PI / 2)
    } else if (axis === 'Y') {
      b.geometry.rotateZ(Math.PI / 2)
    }
  }

  const union = new THREE.Box3()
  for (const b of bodies) {
    b.geometry.computeBoundingBox()
    if (b.geometry.boundingBox) union.union(b.geometry.boundingBox)
  }

  const shiftY = Number.isFinite(union.min.y) ? -union.min.y : 0
  for (const b of bodies) {
    if (shiftY !== 0) b.geometry.translate(0, shiftY, 0)
    b.geometry.computeBoundingBox()
    b.geometry.computeVertexNormals()
  }
}

export function generateInterlockAssembly(
  params: InterlockParams,
  customBounds?: THREE.Vector3
): GeneratedAssembly {
  const baseDims = customBounds
    ? {
        w: THREE.MathUtils.clamp(customBounds.x, 36, 180),
        h: THREE.MathUtils.clamp(customBounds.y, 6, 64),
        d: THREE.MathUtils.clamp(customBounds.z, 18, 120),
      }
    : DEFAULT_DIMS[params.model]

  const bodies: GeneratedBody[] = []

  if (params.model === 'custom_part') {
    bodies.push(...buildCustomPartBodies(params))
  } else if (params.model === 'handle' && params.interlockType === 'bridge') {
    const { shapeA, shapeB, shapeC } = buildHandleBridgeShapes(baseDims.w, baseDims.d, params)
    bodies.push(
      { id: 'body-a', name: 'Handle_Core_T1', toolheadId: 1, geometry: extrudeExactBody(shapeA, baseDims.h) },
      { id: 'body-b', name: 'Handle_Grip_T2', toolheadId: 2, geometry: extrudeExactBody(shapeB, baseDims.h) },
      { id: 'body-c', name: 'Bridge_Core_T3', toolheadId: 3, geometry: extrudeExactBody(shapeC, baseDims.h) }
    )
  } else {
    const { shapeA, shapeB, hingePocket } = buildStandardInterlockShapes(baseDims.w, baseDims.d, params)
    bodies.push(
      {
        id: 'body-a',
        name: params.model === 'coupon' ? 'Body_A_RigidCore' : params.model === 'handle' ? 'Handle_Core_T1' : 'Mount_Flange_T1',
        toolheadId: 1,
        geometry: extrudeExactBody(shapeA, baseDims.h),
      },
      {
        id: 'body-b',
        name: params.model === 'coupon' ? 'Body_B_FlexGrip' : params.model === 'handle' ? 'Handle_Grip_T2' : 'Flex_Seal_T2',
        toolheadId: 2,
        geometry: extrudeExactBody(shapeB, baseDims.h),
      }
    )

    if (hingePocket) {
      const pinGeo = new THREE.BoxGeometry(hingePocket.halfW * 2, baseDims.h, hingePocket.halfD * 2)
      pinGeo.translate(hingePocket.splitX, baseDims.h / 2, 0)
      bodies.push({
        id: 'body-c',
        name: 'Lock_Spine_T3',
        toolheadId: 3,
        geometry: pinGeo,
      })
    }
  }

  orientAssembly(bodies, params.splitAxis)

  const bounds = new THREE.Box3()
  let triangles = 0
  let vertices = 0
  let boundaryEdges = 0
  for (const b of bodies) {
    b.geometry.computeBoundingBox()
    if (b.geometry.boundingBox) bounds.union(b.geometry.boundingBox)
    const idx = b.geometry.getIndex()
    const pos = b.geometry.getAttribute('position')
    if (pos) {
      vertices += pos.count
      triangles += idx ? idx.count / 3 : pos.count / 3
    }
    boundaryEdges += countBoundaryEdges(b.geometry)
  }

  const size = new THREE.Vector3()
  bounds.getSize(size)

  return {
    bodies,
    bounds,
    stats: {
      triangles: Math.round(triangles),
      vertices: Math.round(vertices),
      widthMm: Number(size.x.toFixed(1)),
      heightMm: Number(size.y.toFixed(1)),
      depthMm: Number(size.z.toFixed(1)),
      isWatertightHint: boundaryEdges === 0 && triangles > 0 && vertices >= 4 && size.x > 0 && size.y > 0 && size.z > 0,
      boundaryEdges,
    },
  }
}

export function parseStlDimensions(buffer: ArrayBuffer): THREE.Vector3 {
  const dv = new DataView(buffer)
  const isBinary = buffer.byteLength >= 84 && dv.getUint32(80, true) * 50 + 84 === buffer.byteLength

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  if (isBinary) {
    const triCount = dv.getUint32(80, true)
    let offset = 84
    for (let i = 0; i < triCount; i++) {
      offset += 12
      for (let v = 0; v < 3; v++) {
        const x = dv.getFloat32(offset, true)
        const y = dv.getFloat32(offset + 4, true)
        const z = dv.getFloat32(offset + 8, true)
        offset += 12
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (z < minZ) minZ = z
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
        if (z > maxZ) maxZ = z
      }
      offset += 2
    }
  } else {
    const text = new TextDecoder().decode(buffer)
    const re = /vertex\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const x = Number(m[1])
      const y = Number(m[2])
      const z = Number(m[3])
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
  }

  if (!Number.isFinite(minX)) {
    return new THREE.Vector3(72, 20, 36)
  }
  return new THREE.Vector3(
    Math.max(10, maxX - minX),
    Math.max(4, maxZ - minZ),
    Math.max(10, maxY - minY)
  )
}

export function disposeAssembly(assembly: GeneratedAssembly | null): void {
  if (!assembly) return
  for (const b of assembly.bodies) {
    b.geometry.dispose()
  }
}
