import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  clampWallThickness,
  countBoundaryEdges,
  DEFAULT_CUSTOM_PART,
  disposeAssembly,
  generateInterlockAssembly,
  type CustomShapeId,
} from '../engine/geometry'
import { splitStlWithManifoldCsg } from '../engine/csgManifold'

function computeSignedVolume(geo: THREE.BufferGeometry): number {
  const pos = geo.getAttribute('position')
  if (!pos) return 0
  const idx = geo.getIndex()
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const cross = new THREE.Vector3()
  let sum = 0
  const triCount = idx ? idx.count / 3 : pos.count / 3
  for (let i = 0; i < triCount; i++) {
    const i0 = idx ? idx.getX(i * 3) : i * 3
    const i1 = idx ? idx.getX(i * 3 + 1) : i * 3 + 1
    const i2 = idx ? idx.getX(i * 3 + 2) : i * 3 + 2
    a.fromBufferAttribute(pos, i0)
    b.fromBufferAttribute(pos, i1)
    c.fromBufferAttribute(pos, i2)
    cross.crossVectors(b, c)
    sum += a.dot(cross) / 6
  }
  return sum
}

function makeBinaryBoxStl(sx: number, sy: number, sz: number): ArrayBuffer {
  const box = new THREE.BoxGeometry(sx, sy, sz)
  const nn = box.toNonIndexed()
  const pos = nn.getAttribute('position') as THREE.BufferAttribute
  const triCount = pos.count / 3
  const buf = new ArrayBuffer(84 + triCount * 50)
  const dv = new DataView(buf)
  dv.setUint32(80, triCount, true)
  let off = 84
  for (let i = 0; i < triCount; i++) {
    // normal (0,0,0) ignored by parser
    off += 12
    for (let v = 0; v < 3; v++) {
      const idx = i * 3 + v
      dv.setFloat32(off, pos.getX(idx), true)
      dv.setFloat32(off + 4, pos.getY(idx), true)
      dv.setFloat32(off + 8, pos.getZ(idx), true)
      off += 12
    }
    off += 2
  }
  nn.dispose()
  box.dispose()
  return buf
}

describe('U1 Interlock Studio v4 — Custom Part Builder & Manifold CSG', () => {
  it('clamps wallThicknessMm strictly below min(L, W, H) / 2', () => {
    const wall = clampWallThickness({
      shape: 'enclosure',
      lengthMm: 60,
      widthMm: 40,
      heightMm: 10,
      wallThicknessMm: 99,
      mountingHoles: true,
    })
    expect(wall).toBeLessThan(5)
    expect(wall).toBeGreaterThanOrEqual(1.5)
  })

  it('generates watertight positive-volume bodies across all 5 Custom Part shapes and 3 interlock types', () => {
    const shapes: CustomShapeId[] = ['box', 'cylinder', 'l_bracket', 'flange', 'enclosure']
    const types = ['dovetail', 'mushroom', 'bridge'] as const

    for (const shape of shapes) {
      for (const interlockType of types) {
        const asm = generateInterlockAssembly({
          model: 'custom_part',
          interlockType,
          splitAxis: 'X',
          splitPosition: 0.5,
          interlockCount: 3,
          interlockDepthMm: 5.5,
          clearanceMm: 0.1,
          customPart: {
            ...DEFAULT_CUSTOM_PART,
            shape,
          },
        })

        try {
          const expectedBodies = interlockType === 'bridge' ? 3 : 2
          expect(asm.bodies.length).toBe(expectedBodies)
          expect(asm.stats.boundaryEdges, `${shape}/${interlockType}`).toBe(0)
          expect(asm.stats.isWatertightHint, `${shape}/${interlockType}`).toBe(true)
          for (const b of asm.bodies) {
            expect(countBoundaryEdges(b.geometry)).toBe(0)
            expect(Math.abs(computeSignedVolume(b.geometry))).toBeGreaterThan(20)
          }
        } finally {
          disposeAssembly(asm)
        }
      }
    }
  })

  it('splits a real synthetic binary STL with manifold-3d WASM CSG (Dovetail + Bridge) with 0 boundary edges', async () => {
    const stl = makeBinaryBoxStl(80, 36, 18)

    for (const interlockType of ['dovetail', 'bridge'] as const) {
      const res = await splitStlWithManifoldCsg(stl, {
        model: 'custom_stl',
        interlockType,
        splitAxis: 'X',
        splitPosition: 0.5,
        interlockCount: 3,
        interlockDepthMm: 5.5,
        clearanceMm: 0.1,
      })

      expect(res.usedCsg).toBe(true)
      if (!res.usedCsg) continue

      try {
        expect(res.assembly.bodies.length).toBe(interlockType === 'bridge' ? 3 : 2)
        expect(res.assembly.stats.boundaryEdges).toBe(0)
        expect(res.assembly.stats.isWatertightHint).toBe(true)
        for (const b of res.assembly.bodies) {
          expect(countBoundaryEdges(b.geometry)).toBe(0)
          expect(Math.abs(computeSignedVolume(b.geometry))).toBeGreaterThan(100)
        }
      } finally {
        disposeAssembly(res.assembly)
      }
    }
  })

  it('falls back cleanly when given a broken/non-manifold STL buffer', async () => {
    const broken = new TextEncoder().encode(
      'solid broken\n' +
        'facet normal 0 0 1\nouter loop\n' +
        'vertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\n' +
        'endloop\nendfacet\nendsolid broken'
    ).buffer

    const res = await splitStlWithManifoldCsg(broken, {
      model: 'custom_stl',
      interlockType: 'dovetail',
      splitAxis: 'X',
      splitPosition: 0.5,
      interlockCount: 3,
      interlockDepthMm: 5.5,
      clearanceMm: 0.1,
    })

    expect(res.usedCsg).toBe(false)
    if (!res.usedCsg) {
      expect(res.reason).toContain('Non-manifold STL detected')
    }
  })
})
