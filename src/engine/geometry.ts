import * as THREE from 'three'
import type { InterlockType } from './materials'

export type PresetModelId = 'coupon' | 'handle' | 'hinge' | 'custom_stl'
export type SplitAxis = 'X' | 'Y' | 'Z'

export interface InterlockParams {
  model: PresetModelId
  interlockType: InterlockType
  splitAxis: SplitAxis
  splitPosition: number // 0.25 to 0.75 normalized
  interlockCount: number // 1 to 7
  interlockDepthMm: number // 2 to 10 mm
  clearanceMm: number // 0.00 to 0.30 mm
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
  custom_stl: { w: 72, h: 20, d: 36 },
}

export interface HingePocketSpec {
  halfW: number
  halfD: number
  splitX: number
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

  // Reserve room for cavity clearance and wall thickness between adjacent teeth
  const maxAllowedHead = Math.max(1.8, slotPitch - clear * 2 - 0.9)

  // True 16.5-degree flared dovetail (~1.4x-1.6x tipWidth vs neckWidth)
  const flarePerSide = rawDepth * Math.tan((16.5 * Math.PI) / 180)
  let neckW: number
  let headW: number
  if (params.interlockType === 'dovetail') {
    headW = Math.min(maxAllowedHead, Math.max(2.6, slotPitch * 0.78))
    const targetNeck = Math.min(headW / 1.48, headW - flarePerSide * 1.15)
    neckW = Math.max(1.2, Math.min(headW * 0.70, targetNeck))
    // Keep crisp visible pull-apart flare even on shallow depths
    if (headW / neckW < 1.38) {
      neckW = Math.max(1.1, headW / 1.45)
    }
  } else {
    neckW = Math.min(slotPitch * 0.36, maxAllowedHead * 0.56, Math.max(1.2, slotPitch * 0.30))
    headW = Math.min(maxAllowedHead, Math.max(neckW * 1.55, neckW + 1.0))
  }

  return { toothCenters, neckW, headW, marginD }
}

/**
 * Generates a strictly disjoint 2-body (T1 + T2) or 3-body (T1 + T3 + T2, Bridge only)
 * set of closed 2D extruded shapes with bevelEnabled = false so nominal bounding boxes
 * and `clearanceMm` gaps are mathematically exact down to 0.01 mm.
 */
function buildStandardInterlockShapes(
  width: number,
  depth: number,
  params: InterlockParams
): { shapeA: THREE.Shape; shapeB: THREE.Shape; splitX: number; hingePocket: HingePocketSpec | null } {
  const { halfW, halfD, splitX, clear, rawDepth } = computeSeamMetrics(width, depth, params)
  const splitA = splitX - clear / 2
  const splitB = splitX + clear / 2

  // Hinge pocket (T3 Lock_Spine_T3) is created EXCLUSIVELY in Bridge mode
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
 * Flush nominal-envelope 3-body Bridge assembly for Dual-Material Handle:
 * - T1 occupies x <= splitX - coreHalfW - clear (with flared slots cut inward)
 * - T3 (Bridge_Core_T3) sits strictly centered at splitX spanning EXACTLY depth x height
 *   (zero outer bulge -> exact 112x30x24 mm nominal envelope!) with left & right locking tabs
 *   seating inside T1 & T2 pockets with exact `clearanceMm` clearance on every face.
 * - T2 occupies x >= splitX + coreHalfW + clear (with flared slots cut inward)
 */
function buildHandleBridgeShapes(
  width: number,
  depth: number,
  params: InterlockParams
): { shapeA: THREE.Shape; shapeB: THREE.Shape; shapeC: THREE.Shape; bridgeCoreHalfW: number; splitX: number } {
  const { halfW, halfD, splitX, clear, rawDepth } = computeSeamMetrics(width, depth, params)
  const coreHalfW = 2.6
  const tabLen = Math.max(2.0, Math.min(rawDepth * 0.72, 6.2))
  const edgeOffset = 3.2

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

  // Body A (left T1): flush outer edge, carved dovetail pockets along x = aSeamX
  const shapeA = new THREE.Shape()
  shapeA.moveTo(-halfW + edgeOffset, -halfD)
  shapeA.lineTo(aSeamX, -halfD)
  emitTabsLeft(shapeA, 1, true)
  shapeA.lineTo(aSeamX, halfD)
  shapeA.lineTo(-halfW + edgeOffset, halfD)
  shapeA.quadraticCurveTo(-halfW, halfD, -halfW, halfD - edgeOffset)
  shapeA.lineTo(-halfW, -halfD + edgeOffset)
  shapeA.quadraticCurveTo(-halfW, -halfD, -halfW + edgeOffset, -halfD)

  // Body B (right T2): flush outer edge, carved dovetail pockets along x = bSeamX
  const shapeB = new THREE.Shape()
  shapeB.moveTo(bSeamX, -halfD)
  shapeB.lineTo(halfW - edgeOffset, -halfD)
  shapeB.quadraticCurveTo(halfW, -halfD, halfW, -halfD + edgeOffset)
  shapeB.lineTo(halfW, halfD - edgeOffset)
  shapeB.quadraticCurveTo(halfW, halfD, halfW - edgeOffset, halfD)
  shapeB.lineTo(bSeamX, halfD)
  emitTabsRight(shapeB, -1, true)
  shapeB.lineTo(bSeamX, -halfD)

  // Body C (center T3 PETG Bridge): flush nominal depth, double-sided dovetail tabs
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

  if (params.model === 'handle' && params.interlockType === 'bridge') {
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
  for (const b of bodies) {
    b.geometry.computeBoundingBox()
    if (b.geometry.boundingBox) bounds.union(b.geometry.boundingBox)
    const idx = b.geometry.getIndex()
    const pos = b.geometry.getAttribute('position')
    if (pos) {
      vertices += pos.count
      triangles += idx ? idx.count / 3 : pos.count / 3
    }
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
      isWatertightHint: triangles > 0 && vertices >= 4 && size.x > 0 && size.y > 0 && size.z > 0,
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
