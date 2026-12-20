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

/**
 * Generates a 2D closed profile of Body A (left side, x < splitX) with outward
 * interlock teeth extending past x = splitX, and Body B (right side, x > splitX)
 * with matching precision cavities offset by `clearanceMm`.
 * Extruded vertically along Z (then rotated so height = Y in Three.js Y-up).
 */
function buildInterlockShapes2D(
  width: number,
  depth: number,
  params: InterlockParams
): { shapeA: THREE.Shape; shapeB: THREE.Shape; holesB: THREE.Path[] } {
  const halfW = width / 2
  const halfD = depth / 2
  const splitX = -halfW + width * THREE.MathUtils.clamp(params.splitPosition, 0.25, 0.75)

  const count = Math.max(1, Math.min(7, Math.round(params.interlockCount)))
  const rawDepth = THREE.MathUtils.clamp(params.interlockDepthMm, 1.5, Math.min(12, width * 0.28))
  const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)

  const marginD = Math.max(2.6, depth * 0.12)
  const usableD = Math.max(4, depth - marginD * 2)
  const slotPitch = usableD / count

  // Ensure crisp neck & head proportions relative to slot pitch
  const neckW = Math.min(slotPitch * 0.38, Math.max(2.2, slotPitch * 0.32))
  const headW = Math.min(slotPitch * 0.68, neckW * 1.65)
  const edgeOffset = params.model === 'handle' ? 3.2 : params.model === 'hinge' ? 2.0 : 1.6

  const pushProfileEdge = (
    shape: THREE.Shape | THREE.Path,
    startY: number,
    endY: number,
    isCavity: boolean
  ) => {
    const c = isCavity ? clear : 0
    const dir = endY >= startY ? 1 : -1
    const yStart = isCavity ? Math.min(startY, endY) : startY
    const yEnd = isCavity ? Math.max(startY, endY) : endY
    const stepCount = count

    for (let i = 0; i < stepCount; i++) {
      const idx = dir > 0 ? i : stepCount - 1 - i
      const cy = -halfD + marginD + slotPitch * (idx + 0.5)
      const nHalf = neckW / 2 + c
      const hHalf = headW / 2 + c
      const d = rawDepth + c

      if (params.interlockType === 'dovetail') {
        if (dir > 0) {
          shape.lineTo(splitX, cy - nHalf)
          shape.lineTo(splitX + d, cy - hHalf)
          shape.lineTo(splitX + d, cy + hHalf)
          shape.lineTo(splitX, cy + nHalf)
        } else {
          shape.lineTo(splitX, cy + nHalf)
          shape.lineTo(splitX + d, cy + hHalf)
          shape.lineTo(splitX + d, cy - hHalf)
          shape.lineTo(splitX, cy - nHalf)
        }
      } else if (params.interlockType === 'mushroom') {
        const stemLen = d * 0.52
        const capLen = d * 0.48
        if (dir > 0) {
          shape.lineTo(splitX, cy - nHalf * 0.85)
          shape.lineTo(splitX + stemLen, cy - nHalf * 0.85)
          shape.lineTo(splitX + stemLen, cy - hHalf)
          shape.lineTo(splitX + stemLen + capLen, cy - hHalf * 0.92)
          shape.lineTo(splitX + stemLen + capLen, cy + hHalf * 0.92)
          shape.lineTo(splitX + stemLen, cy + hHalf)
          shape.lineTo(splitX + stemLen, cy + nHalf * 0.85)
          shape.lineTo(splitX, cy + nHalf * 0.85)
        } else {
          shape.lineTo(splitX, cy + nHalf * 0.85)
          shape.lineTo(splitX + stemLen, cy + nHalf * 0.85)
          shape.lineTo(splitX + stemLen, cy + hHalf)
          shape.lineTo(splitX + stemLen + capLen, cy + hHalf * 0.92)
          shape.lineTo(splitX + stemLen + capLen, cy - hHalf * 0.92)
          shape.lineTo(splitX + stemLen, cy - hHalf)
          shape.lineTo(splitX + stemLen, cy - nHalf * 0.85)
          shape.lineTo(splitX, cy - nHalf * 0.85)
        }
      } else {
        // Perforated grip bridge tabs
        const tabD = d * 0.78
        if (dir > 0) {
          shape.lineTo(splitX, cy - hHalf * 0.78)
          shape.lineTo(splitX + tabD, cy - hHalf * 0.78)
          shape.lineTo(splitX + tabD, cy + hHalf * 0.78)
          shape.lineTo(splitX, cy + hHalf * 0.78)
        } else {
          shape.lineTo(splitX, cy + hHalf * 0.78)
          shape.lineTo(splitX + tabD, cy + hHalf * 0.78)
          shape.lineTo(splitX + tabD, cy - hHalf * 0.78)
          shape.lineTo(splitX, cy - hHalf * 0.78)
        }
      }
    }
    void yStart
    void yEnd
  }

  // Shape A (left body, toolhead 1) — CCW outer contour
  const shapeA = new THREE.Shape()
  shapeA.moveTo(-halfW + edgeOffset, -halfD)
  shapeA.lineTo(splitX, -halfD)
  pushProfileEdge(shapeA, -halfD, halfD, false)
  shapeA.lineTo(splitX, halfD)
  shapeA.lineTo(-halfW + edgeOffset, halfD)
  shapeA.quadraticCurveTo(-halfW, halfD, -halfW, halfD - edgeOffset)
  shapeA.lineTo(-halfW, -halfD + edgeOffset)
  shapeA.quadraticCurveTo(-halfW, -halfD, -halfW + edgeOffset, -halfD)

  // Shape B (right body, toolhead 2) — CCW outer contour with matching cavity
  const shapeB = new THREE.Shape()
  shapeB.moveTo(splitX, -halfD)
  shapeB.lineTo(halfW - edgeOffset, -halfD)
  shapeB.quadraticCurveTo(halfW, -halfD, halfW, -halfD + edgeOffset)
  shapeB.lineTo(halfW, halfD - edgeOffset)
  shapeB.quadraticCurveTo(halfW, halfD, halfW - edgeOffset, halfD)
  shapeB.lineTo(splitX, halfD)
  pushProfileEdge(shapeB, halfD, -halfD, true)
  shapeB.lineTo(splitX, -halfD)

  // Mounting / tensile holes for coupon and hinge models
  const holesB: THREE.Path[] = []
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

  // Perforated grip bridge stitch holes through Body B tabs for visual/mechanical realism
  if (params.interlockType === 'bridge') {
    for (let i = 0; i < count; i++) {
      const cy = -halfD + marginD + slotPitch * (i + 0.5)
      const hx = splitX + rawDepth * 0.38
      if (hx + 1.8 < halfW - 6) {
        const stitchHole = new THREE.Path()
        stitchHole.absarc(hx, cy, Math.max(1.1, Math.min(1.8, neckW * 0.25)), 0, Math.PI * 2, true)
        shapeA.holes.push(stitchHole)
        holesB.push(stitchHole)
      }
    }
  }

  return { shapeA, shapeB, holesB }
}

function extrudeBody(shape: THREE.Shape, heightMm: number, bevelMm: number): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(2, heightMm - bevelMm * 2),
    bevelEnabled: bevelMm > 0,
    bevelThickness: bevelMm,
    bevelSize: bevelMm * 0.75,
    bevelSegments: 2,
    curveSegments: 16,
  })
  // Rotate from XY extrusion (+Z) to Y-up print bed orientation
  geo.rotateX(-Math.PI / 2)
  geo.computeBoundingBox()
  if (geo.boundingBox) {
    // Sit cleanly on print bed Y = 0
    geo.translate(0, -geo.boundingBox.min.y, 0)
  }
  geo.computeVertexNormals()
  return geo
}

function applySplitAxisOrientation(geo: THREE.BufferGeometry, axis: SplitAxis): void {
  if (axis === 'X') return
  if (axis === 'Z') {
    geo.rotateY(Math.PI / 2)
  } else if (axis === 'Y') {
    // Tilt so interlock boundary runs horizontally along Y while remaining print-friendly
    geo.rotateZ(Math.PI / 2)
    geo.computeBoundingBox()
    if (geo.boundingBox) {
      geo.translate(0, -geo.boundingBox.min.y, 0)
    }
  }
  geo.computeVertexNormals()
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

  const { shapeA, shapeB } = buildInterlockShapes2D(baseDims.w, baseDims.d, params)
  const bevel = params.model === 'handle' ? 1.1 : 0.45

  const geoA = extrudeBody(shapeA, baseDims.h, bevel)
  const geoB = extrudeBody(shapeB, baseDims.h, bevel)

  applySplitAxisOrientation(geoA, params.splitAxis)
  applySplitAxisOrientation(geoB, params.splitAxis)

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

  // Optional reinforcement collar on Toolhead 3 for Handle & Hinge presets
  if (params.model === 'handle') {
    const collarGeo = new THREE.CylinderGeometry(baseDims.h * 0.56, baseDims.h * 0.56, 4.2, 24)
    collarGeo.rotateZ(Math.PI / 2)
    collarGeo.translate(
      -baseDims.w / 2 + baseDims.w * params.splitPosition,
      baseDims.h * 0.5,
      0
    )
    applySplitAxisOrientation(collarGeo, params.splitAxis)
    collarGeo.computeVertexNormals()
    bodies.push({
      id: 'body-c',
      name: 'Retainer_Collar_T3',
      toolheadId: 3,
      geometry: collarGeo,
    })
  } else if (params.model === 'hinge') {
    const pinGeo = new THREE.BoxGeometry(5.5, baseDims.h + 1.2, baseDims.d * 0.36)
    pinGeo.translate(
      -baseDims.w / 2 + baseDims.w * params.splitPosition + 0.5,
      (baseDims.h + 1.2) * 0.5,
      0
    )
    applySplitAxisOrientation(pinGeo, params.splitAxis)
    pinGeo.computeVertexNormals()
    bodies.push({
      id: 'body-c',
      name: 'Lock_Spine_T3',
      toolheadId: 3,
      geometry: pinGeo,
    })
  }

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
