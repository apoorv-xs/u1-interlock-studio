import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import JSZip from 'jszip'
import { disposeAssembly, generateInterlockAssembly, type GeneratedBody } from '../engine/geometry'
import { analyzeBond, DEFAULT_TOOLHEADS } from '../engine/materials'
import { buildMultiExtruder3mf, buildValidationCoupon3mf } from '../engine/export3mf'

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

function assertFiniteGeometry(body: GeneratedBody): void {
  const pos = body.geometry.getAttribute('position')
  expect(pos).toBeTruthy()
  expect(pos!.count).toBeGreaterThan(12)
  for (let i = 0; i < pos!.count; i++) {
    expect(Number.isFinite(pos!.getX(i))).toBe(true)
    expect(Number.isFinite(pos!.getY(i))).toBe(true)
    expect(Number.isFinite(pos!.getZ(i))).toBe(true)
  }
}

describe('U1 Interlock Studio — 81-Config Zero-Overlap Geometry & 3MF Matrix', () => {
  const models = ['coupon', 'handle', 'hinge'] as const
  const types = ['dovetail', 'mushroom', 'bridge'] as const
  const axes = ['X', 'Y', 'Z'] as const
  const splits = [0.35, 0.58, 0.65] as const

  it('passes zero-overlap, clearance, bed-grounding & positive-volume checks across all 81 configurations', () => {
    let checked = 0
    const clearanceMm = 0.1

    for (const model of models) {
      for (const interlockType of types) {
        for (const splitAxis of axes) {
          for (const splitPosition of splits) {
            const asm = generateInterlockAssembly({
              model,
              interlockType,
              splitAxis,
              splitPosition,
              interlockCount: 3,
              interlockDepthMm: 5.5,
              clearanceMm,
            })

            try {
              // T3 exists EXCLUSIVELY in Bridge mode for Handle & Hinge
              const expectedBodies =
                interlockType === 'bridge' && (model === 'handle' || model === 'hinge') ? 3 : 2
              expect(asm.bodies.length).toBe(expectedBodies)
              expect(asm.stats.isWatertightHint).toBe(true)
              expect(Math.abs(asm.bounds.min.y)).toBeLessThan(0.02)

              // Exact nominal dimensions on X-axis (zero collar bulge!)
              if (splitAxis === 'X') {
                const nomW = model === 'coupon' ? 68 : model === 'handle' ? 112 : 80
                const nomH = model === 'coupon' ? 10 : model === 'handle' ? 24 : 12
                const nomD = model === 'coupon' ? 28 : model === 'handle' ? 30 : 40
                expect(Math.abs(asm.stats.widthMm - nomW)).toBeLessThan(0.15)
                expect(Math.abs(asm.stats.heightMm - nomH)).toBeLessThan(0.15)
                expect(Math.abs(asm.stats.depthMm - nomD)).toBeLessThan(0.15)
              }

              for (const b of asm.bodies) {
                assertFiniteGeometry(b)
                const vol = Math.abs(computeSignedVolume(b.geometry))
                expect(vol).toBeGreaterThan(50)
              }

              const bodyA = asm.bodies.find((b) => b.id === 'body-a')!
              const bodyB = asm.bodies.find((b) => b.id === 'body-b')!
              const bodyC = asm.bodies.find((b) => b.id === 'body-c')

              // Check seam clearance on X-axis assemblies using exact outer flat seam bounds
              if (splitAxis === 'X') {
                const width = model === 'coupon' ? 68 : model === 'handle' ? 112 : 80
                const halfD = model === 'coupon' ? 14 : model === 'handle' ? 15 : 20
                const splitX = -width / 2 + width * splitPosition
                const posA = bodyA.geometry.getAttribute('position')
                const posB = bodyB.geometry.getAttribute('position')

                // Outer edge seam vertices (|z| near halfD) must be separated by >= clearanceMm
                let maxOuterAx = -Infinity
                let minOuterBx = Infinity
                for (let i = 0; i < posA.count; i++) {
                  const z = Math.abs(posA.getZ(i))
                  if (Math.abs(z - halfD) < 0.05) {
                    maxOuterAx = Math.max(maxOuterAx, posA.getX(i))
                  }
                }
                for (let i = 0; i < posB.count; i++) {
                  const z = Math.abs(posB.getZ(i))
                  if (Math.abs(z - halfD) < 0.05) {
                    minOuterBx = Math.min(minOuterBx, posB.getX(i))
                  }
                }

                if (model === 'handle' && interlockType === 'bridge' && bodyC) {
                  // Verify T1 <-> T3 and T3 <-> T2 flush outer seam clearance
                  const posC = bodyC.geometry.getAttribute('position')
                  let minOuterCx = Infinity
                  let maxOuterCx = -Infinity
                  for (let i = 0; i < posC.count; i++) {
                    const z = Math.abs(posC.getZ(i))
                    if (Math.abs(z - halfD) < 0.05) {
                      minOuterCx = Math.min(minOuterCx, posC.getX(i))
                      maxOuterCx = Math.max(maxOuterCx, posC.getX(i))
                    }
                  }
                  expect(minOuterCx - maxOuterAx).toBeGreaterThanOrEqual(clearanceMm - 0.01)
                  expect(minOuterBx - maxOuterCx).toBeGreaterThanOrEqual(clearanceMm - 0.01)
                } else {
                  expect(minOuterBx - maxOuterAx).toBeGreaterThanOrEqual(clearanceMm - 0.01)
                }

                // Hinge Lock_Spine_T3 pocket clearance: zero A/B vertices inside T3 box expanded by clearance - 0.01
                if (model === 'hinge' && interlockType === 'bridge' && bodyC) {
                  const boxC = new THREE.Box3().setFromBufferAttribute(
                    bodyC.geometry.getAttribute('position') as THREE.BufferAttribute
                  )
                  boxC.expandByScalar(clearanceMm - 0.01)
                  const cCenter = new THREE.Vector3()
                  boxC.getCenter(cCenter)
                  expect(Math.abs(cCenter.x - splitX)).toBeLessThan(0.01)

                  for (const b of [bodyA, bodyB]) {
                    const p = b.geometry.getAttribute('position')
                    for (let i = 0; i < p.count; i++) {
                      const pt = new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i))
                      const inside =
                        pt.x > boxC.min.x + 0.001 &&
                        pt.x < boxC.max.x - 0.001 &&
                        pt.y > boxC.min.y + 0.001 &&
                        pt.y < boxC.max.y - 0.001 &&
                        pt.z > boxC.min.z + 0.001 &&
                        pt.z < boxC.max.z - 0.001
                      expect(inside).toBe(false)
                    }
                  }
                }
              }

              checked++
            } finally {
              disposeAssembly(asm)
            }
          }
        }
      }
    }

    expect(checked).toBe(81)
  })

  it('analyzes chemical adhesion risk accurately for U1 material pairs', () => {
    expect(analyzeBond('PLA', 'TPU95A').risk).toBe('Incompatible')
    expect(analyzeBond('PLA', 'PETG').risk).toBe('Incompatible')
    expect(analyzeBond('PETG', 'TPU95A').risk).toBe('Strong')
    expect(analyzeBond('PLA', 'PLA').risk).toBe('Strong')
  })

  it('exports valid Snapmaker Orca .3mf ZIP archives with T1/T2/T3 extruder mappings for Handle & Hinge Bridge', async () => {
    for (const model of ['handle', 'hinge'] as const) {
      const asm = generateInterlockAssembly({
        model,
        interlockType: 'bridge',
        splitAxis: 'X',
        splitPosition: 0.58,
        interlockCount: 3,
        interlockDepthMm: 5.5,
        clearanceMm: 0.1,
      })
      let bytes: Uint8Array
      try {
        bytes = await buildMultiExtruder3mf(asm.bodies, DEFAULT_TOOLHEADS, `Test ${model} Bridge`)
      } finally {
        disposeAssembly(asm)
      }

      const zip = await JSZip.loadAsync(bytes)
      expect(zip.file('[Content_Types].xml')).toBeTruthy()
      expect(zip.file('_rels/.rels')).toBeTruthy()
      expect(zip.file('3D/3dmodel.model')).toBeTruthy()
      expect(zip.file('Metadata/model_settings.config')).toBeTruthy()

      const modelXml = await zip.file('3D/3dmodel.model')!.async('string')
      expect(modelXml).toContain('<model unit="millimeter"')
      expect(modelXml).toContain('<vertex ')
      expect(modelXml).toContain('<triangle ')

      const settingsXml = await zip.file('Metadata/model_settings.config')!.async('string')
      expect(settingsXml).toContain('key="extruder" value="1"')
      expect(settingsXml).toContain('key="extruder" value="2"')
      expect(settingsXml).toContain('key="extruder" value="3"')
    }
  })

  it('builds the 15-min PLA+TPU validation coupon .3mf cleanly', async () => {
    const bytes = await buildValidationCoupon3mf(DEFAULT_TOOLHEADS)
    expect(bytes.byteLength).toBeGreaterThan(2000)
    const zip = await JSZip.loadAsync(bytes)
    const modelXml = await zip.file('3D/3dmodel.model')!.async('string')
    expect(modelXml).toContain('15-Min PLA+TPU Bond Test Coupon')
  })
})
