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

/**
 * Compute safe seam & depth limits so teeth never clip right edges or mounting holes.
 */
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
 * Builds two strictly disjoint 2D closed contours (shapeA on left, shapeB on right)
 * with zero bevel inflation so `clearanceMm` is mathematically exact at every seam edge.
 *
 * For `hinge`: carves a centered rectangular pocket [splitX - pinHalfW - clear, splitX + pinHalfW + clear]
 * x [-pinHalfD - clear, +pinHalfD + clear] out of BOTH shapeA and shapeB so Lock_Spine_T3 fits
 * cleanly inside with exact `clearanceMm` clearance on all 4 sides and zero volume overlap.
 */
function buildInterlockShapes2D(
  width: number,
  depth: number,
  params: InterlockParams
): { shapeA: THREE.Shape; shapeB: THREE.Shape; splitX: number; hingePocket: HingePocketSpec | null } {
  const { halfW, halfD, splitX, clear, rawDepth } = computeSeamMetrics(width, depth, params)
  const splitA = splitX - clear / 2
  const splitB = splitX + clear / 2

  const isHinge = params.model === 'hinge'
  const pinHalfW = 2.2
  const pinHalfD = Math.max(4.0, Math.min(depth * 0.16, 6.2))
  const hingePocket: HingePocketSpec | null = isHinge
    ? { halfW: pinHalfW, halfD: pinHalfD, splitX }
    : null

  const count = Math.max(1, Math.min(7, Math.round(params.interlockCount)))
  const marginD = Math.max(2.6, depth * 0.12)
  const edgeOffset = params.model === 'handle' ? 3.2 : params.model === 'hinge' ? 2.0 : 1.6

  // Build tooth center-Y positions that respect the hinge center pocket cleanly
  const toothCenters: number[] = []
  let slotPitch = Math.max(4, (depth - marginD * 2) / count)
  if (isHinge && hingePocket) {
    const pocketClearY = hingePocket.halfD + clear + 1.4
    // Allocate teeth cleanly in upper & lower bands outside the central T3 pocket
    const bandTopMax = halfD - marginD
    const bandTopMin = pocketClearY
    const bandHeight = Math.max(2.4, bandTopMax - bandTopMin)
    const perSide = Math.max(1, Math.floor(count / 2))
    const lowerCount = perSide
    const upperCount = perSide
    slotPitch = bandHeight / Math.max(1, perSide)

    for (let i = 0; i < lowerCount; i++) {
      toothCenters.push(-bandTopMax + slotPitch * (i + 0.5))
    }
    for (let i = 0; i < upperCount; i++) {
      toothCenters.push(bandTopMin + slotPitch * (i + 0.5))
    }
  } else {
    const usableD = Math.max(4, depth - marginD * 2)
    slotPitch = usableD / count
    for (let i = 0; i < count; i++) {
      toothCenters.push(-halfD + marginD + slotPitch * (i + 0.5))
    }
  }

  // Ensure crisp neck & head proportions strictly inside slotPitch with clearance margin
  const maxAllowedHead = Math.max(1.4, slotPitch - clear * 2 - 1.2)
  const neckW = Math.min(slotPitch * 0.36, maxAllowedHead * 0.58, Math.max(1.2, slotPitch * 0.30))
  const headW = Math.min(maxAllowedHead, Math.max(neckW * 1.45, neckW + 0.8))

  // Emit tooth polygon points along +Y direction (for shapeA we use exact base, for shapeB we offset outward by clear)
  const getToothVerts = (cy: number, isCavity: boolean): Array<[number, number]> => {
    const seamX = isCavity ? splitB : splitA
    // Clearance between A's tooth and B's cavity wall on left/right/top/bottom
    const nHalf = neckW / 2 + (isCavity ? clear : 0)
    const hHalf = headW / 2 + (isCavity ? clear : 0)
    // Tooth extends from splitA to splitA + rawDepth; cavity extends from splitB to splitA + rawDepth + clear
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
      const stemX = seamX + len * 0.52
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
      // Bridge tab (clean stepped rectangular finger tab, uniform clearance on all 3 faces)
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
      // Traverse bottom (-halfD) -> top (+halfD)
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
      // Traverse top (+halfD) -> bottom (-halfD)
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

  // Shape A (left body, toolhead 1) — CCW outer contour, ends strictly at x = splitA
  const shapeA = new THREE.Shape()
  shapeA.moveTo(-halfW + edgeOffset, -halfD)
  shapeA.lineTo(splitA, -halfD)
  pushInterlockEdge(shapeA, 1, false)
  shapeA.lineTo(splitA, halfD)
  shapeA.lineTo(-halfW + edgeOffset, halfD)
  shapeA.quadraticCurveTo(-halfW, halfD, -halfW, halfD - edgeOffset)
  shapeA.lineTo(-halfW, -halfD + edgeOffset)
  shapeA.quadraticCurveTo(-halfW, -halfD, -halfW + edgeOffset, -halfD)

  // Shape B (right body, toolhead 2) — CCW outer contour, starts strictly at x = splitB
  const shapeB = new THREE.Shape()
  shapeB.moveTo(splitB, -halfD)
  shapeB.lineTo(halfW - edgeOffset, -halfD)
  shapeB.quadraticCurveTo(halfW, -halfD, halfW, -halfD + edgeOffset)
  shapeB.lineTo(halfW, halfD - edgeOffset)
  shapeB.quadraticCurveTo(halfW, halfD, halfW - edgeOffset, halfD)
  shapeB.lineTo(splitB, halfD)
  pushInterlockEdge(shapeB, -1, true)
  shapeB.lineTo(splitB, -halfD)

  // Mounting / tensile holes (only if strictly inside each body well away from seam)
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
 * Exact dimensional extrusion: bevelEnabled = false so XY mating seams honor
 * `clearanceMm` exactly with zero outward bevel inflation.
 */
function extrudeExactBody(shape: THREE.Shape, heightMm: number): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(2, heightMm),
    bevelEnabled: false,
    curveSegments: 16,
  })
  // Rotate from XY extrusion (+Z) to Y-up print bed orientation
  geo.rotateX(-Math.PI / 2)
  geo.computeVertexNormals()
  return geo
}

/**
 * Builds a hollow external rounded-rectangle collar sleeve wrapping tightly around
 * the handle cross-section (height x depth) with exact `clearanceMm` inner clearance
 * so T3 never penetrates T1 or T2 at any split position or interlock geometry.
 */
function buildHollowHandleCollar(
  splitX: number,
  heightMm: number,
  depthMm: number,
  clearanceMm: number
): THREE.BufferGeometry {
  const collarThicknessX = 5.4
  const wallMm = 2.2
  const innerHalfZ = depthMm / 2 + clearanceMm + 0.08
  const innerHalfY = heightMm / 2 + clearanceMm + 0.08
  const outerHalfZ = innerHalfZ + wallMm
  const outerHalfY = innerHalfY + wallMm
  const outerR = 3.2
  const innerR = 1.4

  const roundedRect = (hw: number, hh: number, r: number, isHole: boolean) => {
    const p = isHole ? new THREE.Path() : new THREE.Shape()
    p.moveTo(-hw + r, -hh)
    p.lineTo(hw - r, -hh)
    p.quadraticCurveTo(hw, -hh, hw, -hh + r)
    p.lineTo(hw, hh - r)
    p.quadraticCurveTo(hw, hh, hw - r, hh)
    p.lineTo(-hw + r, hh)
    p.quadraticCurveTo(-hw, hh, -hw, hh - r)
    p.lineTo(-hw, -hh + r)
    p.quadraticCurveTo(-hw, -hh, -hw + r, -hh)
    return p
  }

  const outer = roundedRect(outerHalfZ, outerHalfY, outerR, false) as THREE.Shape
  const innerHole = roundedRect(innerHalfZ, innerHalfY, innerR, true) as THREE.Path
  outer.holes.push(innerHole)

  const geo = new THREE.ExtrudeGeometry(outer, {
    depth: collarThicknessX,
    bevelEnabled: false,
    curveSegments: 16,
  })
  // Center along extrusion axis Z, then rotate so sleeve wraps around the X axis
  geo.translate(0, 0, -collarThicknessX / 2)
  geo.rotateY(Math.PI / 2)
  // Align vertically to handle center (Y = heightMm / 2) and horizontally to splitX
  geo.translate(splitX, heightMm / 2, 0)
  geo.computeVertexNormals()
  return geo
}

/**
 * Apply Split Axis orientation across ALL bodies as a single unified assembly so
 * every part keeps exact concentric alignment and sits cleanly on print bed Y = 0.
 */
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

  const { shapeA, shapeB, splitX, hingePocket } = buildInterlockShapes2D(baseDims.w, baseDims.d, params)
  const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)

  const geoA = extrudeExactBody(shapeA, baseDims.h)
  const geoB = extrudeExactBody(shapeB, baseDims.h)

  const bodies: GeneratedBody[] = [
    {
      id: 'body-a',
      name: params.model === 'coupon' ? 'Body_A_RigidCore' : params.model === 'handle' ? 'Handle_Core_T1' : 'Mount_Flange_T1',
      toolheadId: 1,
      geometry: geoA,
    },
    {
      id: 'body-b',
      name: params.model === 'coupon' ? 'Body_B_FlexGrip' : params.model === 'handle' ? 'Handle_Grip_T2' : 'Flex_Seal_T2',
      toolheadId: 2,
      geometry: geoB,
    },
  ]

  // True non-overlapping Toolhead 3 reinforcement body
  if (params.model === 'handle') {
    const collarGeo = buildHollowHandleCollar(splitX, baseDims.h, baseDims.d, clear)
    bodies.push({
      id: 'body-c',
      name: 'Retainer_Collar_T3',
      toolheadId: 3,
      geometry: collarGeo,
    })
  } else if (params.model === 'hinge' && hingePocket) {
    // Centered rectangular spine seated inside the carved T1/T2 pocket with exact clearanceMm on all 4 sides
    const pinGeo = new THREE.BoxGeometry(hingePocket.halfW * 2, baseDims.h, hingePocket.halfD * 2)
    pinGeo.translate(hingePocket.splitX, baseDims.h / 2, 0)
    bodies.push({
      id: 'body-c',
      name: 'Lock_Spine_T3',
      toolheadId: 3,
      geometry: pinGeo,
    })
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

/**
 * Lightweight binary & ASCII STL dimension extractor so users can upload
 * their own .stl part and automatically size the split-plane interlock assembly.
 */
export function parseStlDimensions(buffer: ArrayBuffer): THREE.Vector3 {
  const dv = new DataView(buffer)
  const isBinary = buffer.byteLength >= 84 && dv.getUint32(80, true) * 50 + 84 === buffer.byteLength

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  if (isBinary) {
    const triCount = dv.getUint32(80, true)
    let offset = 84
    for (let i = 0; i < triCount; i++) {
      offset += 12 // normal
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
      offset += 2 // attribute byte count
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
