import * as THREE from 'three'
import type { Manifold, CrossSection, ManifoldToplevel } from 'manifold-3d'
import type { GeneratedAssembly, GeneratedBody, InterlockParams, SplitAxis } from './geometry'
import { countBoundaryEdges } from './geometry'

let manifoldPromise: Promise<ManifoldToplevel> | null = null

async function getManifold(): Promise<ManifoldToplevel> {
  if (!manifoldPromise) {
    manifoldPromise = (async () => {
      const { default: Module } = await import('manifold-3d')
      const maybeNode = (globalThis as { process?: { versions?: { node?: string } } }).process
      const isNode = typeof maybeNode?.versions?.node === 'string'

      let wasm: ManifoldToplevel
      if (isNode) {
        wasm = await Module()
      } else {
        const wasmAsset = await import('manifold-3d/manifold.wasm?url')
        wasm = await Module({
          locateFile: () => wasmAsset.default,
        })
      }
      wasm.setup()
      return wasm
    })()
  }
  return manifoldPromise
}

export interface StlCsgResult {
  usedCsg: true
  assembly: GeneratedAssembly
  sourceTriangles: number
  sourceVolumeMm3: number
}

export interface StlCsgFallback {
  usedCsg: false
  assembly: null
  reason: string
}

export function parseStlTriangles(buffer: ArrayBuffer): Float32Array {
  const dv = new DataView(buffer)
  const isBinary =
    buffer.byteLength >= 84 && dv.getUint32(80, true) * 50 + 84 === buffer.byteLength

  if (isBinary) {
    const triCount = dv.getUint32(80, true)
    const out = new Float32Array(triCount * 9)
    let inOff = 84
    let outOff = 0
    for (let i = 0; i < triCount; i++) {
      inOff += 12 // skip face normal
      for (let v = 0; v < 3; v++) {
        // STL is Z-up; map to Three.js Y-up: (x, y, z) -> (x, z, -y)
        const x = dv.getFloat32(inOff, true)
        const y = dv.getFloat32(inOff + 4, true)
        const z = dv.getFloat32(inOff + 8, true)
        inOff += 12
        out[outOff++] = x
        out[outOff++] = z
        out[outOff++] = -y
      }
      inOff += 2 // attribute byte count
    }
    return out
  }

  const text = new TextDecoder().decode(buffer)
  const re =
    /vertex\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/gi
  const coords: number[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const x = Number(m[1])
    const y = Number(m[2])
    const z = Number(m[3])
    // STL Z-up -> Three.js Y-up: (x, y, z) -> (x, z, -y)
    coords.push(x, z, -y)
  }
  const usable = Math.floor(coords.length / 9) * 9
  return new Float32Array(coords.slice(0, usable))
}

export function weldVerticesToMesh(
  positions: Float32Array,
  tolerance = 1e-4
): { vertProperties: Float32Array; triVerts: Uint32Array } {
  const invTol = 1 / Math.max(tolerance, 1e-6)
  const map = new Map<string, number>()
  const verts: number[] = []
  const indices: number[] = []

  const triCount = Math.floor(positions.length / 9)
  for (let t = 0; t < triCount; t++) {
    const base = t * 9
    const triIdx: [number, number, number] = [0, 0, 0]
    for (let v = 0; v < 3; v++) {
      const x = positions[base + v * 3] ?? 0
      const y = positions[base + v * 3 + 1] ?? 0
      const z = positions[base + v * 3 + 2] ?? 0
      const key = `${Math.round(x * invTol)}_${Math.round(y * invTol)}_${Math.round(z * invTol)}`
      let idx = map.get(key)
      if (idx === undefined) {
        idx = verts.length / 3
        map.set(key, idx)
        verts.push(x, y, z)
      }
      triIdx[v] = idx
    }
    // Skip degenerate zero-area triangles
    if (triIdx[0] !== triIdx[1] && triIdx[1] !== triIdx[2] && triIdx[0] !== triIdx[2]) {
      indices.push(triIdx[0], triIdx[1], triIdx[2])
    }
  }

  return {
    vertProperties: new Float32Array(verts),
    triVerts: new Uint32Array(indices),
  }
}

function manifoldToBufferGeometry(solid: Manifold): THREE.BufferGeometry {
  const mesh = solid.getMesh()
  const vertCount = mesh.numVert
  const stride = mesh.numProp
  const pos = new Float32Array(vertCount * 3)
  for (let i = 0; i < vertCount; i++) {
    pos[i * 3] = mesh.vertProperties[i * stride] ?? 0
    pos[i * 3 + 1] = mesh.vertProperties[i * stride + 1] ?? 0
    pos[i * 3 + 2] = mesh.vertProperties[i * stride + 2] ?? 0
  }
  const indexed = new THREE.BufferGeometry()
  indexed.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  indexed.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1))
  const geo = indexed.toNonIndexed()
  indexed.dispose()
  geo.computeBoundingBox()
  geo.computeVertexNormals()
  return geo
}

function buildToothProfile2D(
  width: number,
  depth: number,
  params: InterlockParams,
  isCavity: boolean
): Array<[number, number]> {
  const halfW = width / 2
  const halfD = depth / 2
  const splitX = -halfW + width * THREE.MathUtils.clamp(params.splitPosition, 0.25, 0.75)
  const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)
  const splitEdge = isCavity ? splitX + clear / 2 : splitX - clear / 2

  const maxSafeDepth = Math.max(1.5, Math.min(12, width * 0.28, halfW - splitX - 2.0))
  const rawDepth = THREE.MathUtils.clamp(params.interlockDepthMm, 1.5, maxSafeDepth)

  const count = Math.max(1, Math.min(7, Math.round(params.interlockCount)))
  const marginD = Math.max(1.8, depth * 0.08)
  const usableD = Math.max(4, depth - marginD * 2)
  const slotPitch = usableD / count
  const toothCenters: number[] = []
  for (let i = 0; i < count; i++) {
    toothCenters.push(-halfD + marginD + slotPitch * (i + 0.5))
  }

  const maxAllowedHead = Math.max(1.6, slotPitch - clear * 2 - 0.8)
  const flarePerSide = rawDepth * Math.tan((16.5 * Math.PI) / 180)
  let neckW: number
  let headW: number
  if (params.interlockType === 'dovetail') {
    headW = Math.min(maxAllowedHead, Math.max(2.4, slotPitch * 0.78))
    const targetNeck = Math.min(headW / 1.48, headW - flarePerSide * 1.15)
    neckW = Math.max(1.1, Math.min(headW * 0.7, targetNeck))
    if (headW / neckW < 1.38) neckW = Math.max(1.0, headW / 1.45)
  } else {
    neckW = Math.min(slotPitch * 0.36, maxAllowedHead * 0.56, Math.max(1.1, slotPitch * 0.3))
    headW = Math.min(maxAllowedHead, Math.max(neckW * 1.55, neckW + 1.0))
  }

  const pad = Math.max(width, depth) * 0.6 + 10
  const poly: Array<[number, number]> = [
    [-halfW - pad, -halfD - pad],
    [splitEdge, -halfD - pad],
  ]

  for (const cy of toothCenters) {
    const nHalf = neckW / 2 + (isCavity ? clear : 0)
    const hHalf = headW / 2 + (isCavity ? clear : 0)
    const tipX = splitX - clear / 2 + rawDepth + (isCavity ? clear : 0)

    if (params.interlockType === 'dovetail') {
      poly.push([splitEdge, cy - nHalf])
      poly.push([tipX, cy - hHalf])
      poly.push([tipX, cy + hHalf])
      poly.push([splitEdge, cy + nHalf])
    } else if (params.interlockType === 'mushroom') {
      const len = Math.max(1.2, tipX - splitEdge)
      const stemX = splitEdge + len * 0.5
      poly.push([splitEdge, cy - nHalf * 0.85])
      poly.push([stemX, cy - nHalf * 0.85])
      poly.push([stemX, cy - hHalf])
      poly.push([tipX, cy - hHalf * 0.92])
      poly.push([tipX, cy + hHalf * 0.92])
      poly.push([stemX, cy + hHalf])
      poly.push([stemX, cy + nHalf * 0.85])
      poly.push([splitEdge, cy + nHalf * 0.85])
    } else {
      const tabHalf = hHalf * 0.78
      const tabTipX = splitX - clear / 2 + rawDepth * 0.82 + (isCavity ? clear : 0)
      poly.push([splitEdge, cy - tabHalf])
      poly.push([tabTipX, cy - tabHalf])
      poly.push([tabTipX, cy + tabHalf])
      poly.push([splitEdge, cy + tabHalf])
    }
  }

  poly.push([splitEdge, halfD + pad])
  poly.push([-halfW - pad, halfD + pad])
  return poly
}

function buildBridgeKey2D(
  width: number,
  depth: number,
  params: InterlockParams,
  offsetMm: number
): Array<[number, number]> {
  const halfW = width / 2
  const halfD = depth / 2
  const splitX = -halfW + width * THREE.MathUtils.clamp(params.splitPosition, 0.25, 0.75)
  const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)
  const coreHalfW = Math.max(1.8, Math.min(3.2, width * 0.04))
  const maxSafeDepth = Math.max(1.8, Math.min(6.2, width * 0.14))
  const tabLen = Math.max(1.8, Math.min(params.interlockDepthMm * 0.72, maxSafeDepth))

  const count = Math.max(1, Math.min(7, Math.round(params.interlockCount)))
  const marginD = Math.max(1.8, depth * 0.08)
  const usableD = Math.max(4, depth - marginD * 2)
  const slotPitch = usableD / count
  const toothCenters: number[] = []
  for (let i = 0; i < count; i++) {
    toothCenters.push(-halfD + marginD + slotPitch * (i + 0.5))
  }

  const maxAllowedHead = Math.max(1.6, slotPitch - clear * 2 - 0.8)
  const headW = Math.min(maxAllowedHead, Math.max(2.4, slotPitch * 0.74))
  const neckW = Math.max(1.0, headW / 1.45)

  const cLeft = splitX - coreHalfW - offsetMm
  const cRight = splitX + coreHalfW + offsetMm
  const nHalf = neckW / 2 + offsetMm
  const hHalf = headW / 2 + offsetMm
  const yPad = Math.max(depth, 10) * 0.6 + 8

  const poly: Array<[number, number]> = [
    [cLeft, -halfD - yPad],
    [cRight, -halfD - yPad],
  ]

  for (const cy of toothCenters) {
    poly.push([cRight, cy - nHalf])
    poly.push([cRight + tabLen, cy - hHalf])
    poly.push([cRight + tabLen, cy + hHalf])
    poly.push([cRight, cy + nHalf])
  }

  poly.push([cRight, halfD + yPad])
  poly.push([cLeft, halfD + yPad])

  for (let i = toothCenters.length - 1; i >= 0; i--) {
    const cy = toothCenters[i]
    if (cy === undefined) continue
    poly.push([cLeft, cy + nHalf])
    poly.push([cLeft - tabLen, cy + hHalf])
    poly.push([cLeft - tabLen, cy - hHalf])
    poly.push([cLeft, cy - nHalf])
  }

  return poly
}

/**
 * Rotates a manifold built in the local X-split frame into Three.js Y-up space
 * so `splitAxis` aligns cleanly with the user's chosen axis.
 */
function rotateToLocalSplit(solid: Manifold, axis: SplitAxis): Manifold {
  if (axis === 'Z') {
    return solid.rotate([0, -90, 0])
  }
  if (axis === 'Y') {
    return solid.rotate([0, 0, -90])
  }
  return solid
}

function rotateFromLocalSplit(solid: Manifold, axis: SplitAxis): Manifold {
  if (axis === 'Z') {
    return solid.rotate([0, 90, 0])
  }
  if (axis === 'Y') {
    return solid.rotate([0, 0, 90])
  }
  return solid
}

function ensureManifoldClean(list: Array<Manifold | CrossSection | null | undefined>) {
  for (const item of list) {
    if (!item) continue
    try {
      item.delete()
    } catch {
      // Ignore already-deleted WASM handle
    }
  }
}

/**
 * Splits an arbitrary uploaded binary/ASCII STL using real manifold-3d WASM CSG booleans
 * along the active splitAxis & splitPosition with flared dovetail / T-anchor / 3-body Bridge keys.
 * Returns `{ usedCsg: false, reason }` if the uploaded STL is non-manifold or invalid.
 */
export async function splitStlWithManifoldCsg(
  buffer: ArrayBuffer,
  params: InterlockParams
): Promise<StlCsgResult | StlCsgFallback> {
  const rawPositions = parseStlTriangles(buffer)
  if (rawPositions.length < 36) {
    return {
      usedCsg: false,
      assembly: null,
      reason: 'Non-manifold STL detected: fewer than 4 triangles found. Using bounding-box proxy.',
    }
  }

  const wasm = await getManifold()
  const { Mesh, Manifold, CrossSection } = wasm

  const welded = weldVerticesToMesh(rawPositions, 1e-4)
  if (welded.triVerts.length < 12) {
    return {
      usedCsg: false,
      assembly: null,
      reason: 'Non-manifold STL detected: degenerate mesh topology. Using bounding-box proxy.',
    }
  }

  const temps: Array<Manifold | CrossSection | null> = []
  try {
    const inputMesh = new Mesh({
      numProp: 3,
      vertProperties: welded.vertProperties,
      triVerts: welded.triVerts,
    })

    let baseSolid: Manifold
    try {
      baseSolid = new Manifold(inputMesh)
    } catch {
      return {
        usedCsg: false,
        assembly: null,
        reason: 'Non-manifold STL detected: open edges or inverted normals. Using bounding-box proxy.',
      }
    }
    temps.push(baseSolid)

    if (baseSolid.status() !== 'NoError' || baseSolid.volume() <= 0) {
      return {
        usedCsg: false,
        assembly: null,
        reason: `Non-manifold STL detected (${baseSolid.status()}). Using bounding-box proxy.`,
      }
    }

    const sourceVolumeMm3 = baseSolid.volume()
    const sourceTriangles = Math.round(welded.triVerts.length / 3)

    // Center X/Z at origin and ground Y >= 0 in Three.js Y-up space
    const bb = baseSolid.boundingBox()
    const cx = (bb.min[0] + bb.max[0]) / 2
    const cz = (bb.min[2] + bb.max[2]) / 2
    const centered = baseSolid.translate([-cx, -bb.min[1], -cz])
    temps.push(centered)

    // Rotate into local X-split frame so we reuse exact 2D tooth math across X, Y, and Z axes
    const aligned = rotateToLocalSplit(centered, params.splitAxis)
    temps.push(aligned)

    const abb = aligned.boundingBox()
    const width = Math.max(8, abb.max[0] - abb.min[0])
    const height = Math.max(4, abb.max[1] - abb.min[1])
    const depth = Math.max(8, abb.max[2] - abb.min[2])
    const acx = (abb.min[0] + abb.max[0]) / 2
    const acz = (abb.min[2] + abb.max[2]) / 2
    const localSolid = aligned.translate([-acx, -abb.min[1], -acz])
    temps.push(localSolid)

    const extrudeH = height + 4
    const extrudeOffsetY = -2

    const extrudeXZ = (poly: Array<[number, number]>): Manifold => {
      const cs = new CrossSection([poly])
      temps.push(cs)
      const raw = cs.extrude(extrudeH, 0, 0, 1, false)
      temps.push(raw)
      // CrossSection XY extrudes along +Z; rotate -90 deg about X so XY lies in XZ and height lies along +Y
      const rot = raw.rotate([-90, 0, 0])
      temps.push(rot)
      const shifted = rot.translate([0, extrudeOffsetY, 0])
      temps.push(shifted)
      return shifted
    }

    const bodies: GeneratedBody[] = []

    if (params.interlockType === 'bridge') {
      const clear = THREE.MathUtils.clamp(params.clearanceMm, 0, 0.3)
      const coreHalfW = Math.max(1.8, Math.min(3.2, width * 0.04))
      const splitX = -width / 2 + width * THREE.MathUtils.clamp(params.splitPosition, 0.25, 0.75)

      const keyPoly = buildBridgeKey2D(width, depth, params, 0)
      const keyCutterPoly = buildBridgeKey2D(width, depth, params, clear)
      const keySolid = extrudeXZ(keyPoly)
      const keyCutter = extrudeXZ(keyCutterPoly)

      const pad = Math.max(width, depth) + 20
      const leftBoxRaw = Manifold.cube([pad, extrudeH, pad], false)
      temps.push(leftBoxRaw)
      const leftBox = leftBoxRaw.translate([splitX - coreHalfW - clear - pad, extrudeOffsetY, -pad / 2])
      temps.push(leftBox)

      const rightBoxRaw = Manifold.cube([pad, extrudeH, pad], false)
      temps.push(rightBoxRaw)
      const rightBox = rightBoxRaw.translate([splitX + coreHalfW + clear, extrudeOffsetY, -pad / 2])
      temps.push(rightBox)

      const rawA = localSolid.intersect(leftBox).subtract(keyCutter)
      const rawB = localSolid.intersect(rightBox).subtract(keyCutter)
      const rawC = localSolid.intersect(keySolid)
      temps.push(rawA, rawB, rawC)

      const parts: Array<{ id: string; name: string; th: 1 | 2 | 3; m: Manifold }> = [
        { id: 'body-a', name: 'STL_Core_T1', th: 1, m: rawA },
        { id: 'body-b', name: 'STL_Grip_T2', th: 2, m: rawB },
        { id: 'body-c', name: 'STL_Bridge_T3', th: 3, m: rawC },
      ]

      for (const p of parts) {
        if (p.m.volume() <= 0.1) {
          return {
            usedCsg: false,
            assembly: null,
            reason: `Split produced an empty ${p.name} body; adjust split position or interlock depth.`,
          }
        }
        const shifted = p.m.translate([acx, abb.min[1], acz])
        const world = rotateFromLocalSplit(shifted, params.splitAxis)
        temps.push(shifted, world)
        bodies.push({
          id: p.id,
          name: p.name,
          toolheadId: p.th,
          geometry: manifoldToBufferGeometry(world),
        })
      }
    } else {
      const cutterA = extrudeXZ(buildToothProfile2D(width, depth, params, false))
      const cutterB = extrudeXZ(buildToothProfile2D(width, depth, params, true))

      const rawA = localSolid.intersect(cutterA)
      const rawB = localSolid.subtract(cutterB)
      temps.push(rawA, rawB)

      if (rawA.volume() <= 0.1 || rawB.volume() <= 0.1) {
        return {
          usedCsg: false,
          assembly: null,
          reason: 'Split position lies outside the STL volume; move Split Position toward 50%.',
        }
      }

      const shiftedA = rawA.translate([acx, abb.min[1], acz])
      const shiftedB = rawB.translate([acx, abb.min[1], acz])
      const worldA = rotateFromLocalSplit(shiftedA, params.splitAxis)
      const worldB = rotateFromLocalSplit(shiftedB, params.splitAxis)
      temps.push(shiftedA, shiftedB, worldA, worldB)

      bodies.push(
        {
          id: 'body-a',
          name: 'STL_Core_T1',
          toolheadId: 1,
          geometry: manifoldToBufferGeometry(worldA),
        },
        {
          id: 'body-b',
          name: 'STL_Grip_T2',
          toolheadId: 2,
          geometry: manifoldToBufferGeometry(worldB),
        }
      )
    }

    // Re-ground output assembly strictly onto Y = 0
    const bounds = new THREE.Box3()
    for (const b of bodies) {
      b.geometry.computeBoundingBox()
      if (b.geometry.boundingBox) bounds.union(b.geometry.boundingBox)
    }
    const minY = Number.isFinite(bounds.min.y) ? bounds.min.y : 0
    if (Math.abs(minY) > 1e-4) {
      for (const b of bodies) {
        b.geometry.translate(0, -minY, 0)
        b.geometry.computeBoundingBox()
      }
      bounds.translate(new THREE.Vector3(0, -minY, 0))
    }

    let triangles = 0
    let vertices = 0
    let boundaryEdges = 0
    for (const b of bodies) {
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
      usedCsg: true,
      sourceTriangles,
      sourceVolumeMm3,
      assembly: {
        bodies,
        bounds,
        stats: {
          triangles: Math.round(triangles),
          vertices: Math.round(vertices),
          widthMm: Number(size.x.toFixed(1)),
          heightMm: Number(size.y.toFixed(1)),
          depthMm: Number(size.z.toFixed(1)),
          isWatertightHint: boundaryEdges === 0 && triangles > 0 && size.x > 0 && size.y > 0 && size.z > 0,
          boundaryEdges,
        },
      },
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      usedCsg: false,
      assembly: null,
      reason: `Non-manifold STL detected (${msg}). Using bounding-box proxy.`,
    }
  } finally {
    ensureManifoldClean(temps)
  }
}
