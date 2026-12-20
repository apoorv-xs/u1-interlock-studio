import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { disposeAssembly, generateInterlockAssembly } from '../engine/geometry'
import { analyzeBond, DEFAULT_TOOLHEADS } from '../engine/materials'
import { buildMultiExtruder3mf, buildValidationCoupon3mf } from '../engine/export3mf'

describe('U1 Interlock Studio geometry & 3MF export', () => {
  it('generates valid non-zero triangles and clean dimensions across presets & interlock types', () => {
    const models = ['coupon', 'handle', 'hinge'] as const
    const types = ['dovetail', 'mushroom', 'bridge'] as const

    for (const model of models) {
      for (const interlockType of types) {
        const asm = generateInterlockAssembly({
          model,
          interlockType,
          splitAxis: 'X',
          splitPosition: 0.5,
          interlockCount: 3,
          interlockDepthMm: 5.5,
          clearanceMm: 0.1,
        })
        try {
          expect(asm.bodies.length).toBeGreaterThanOrEqual(2)
          expect(asm.stats.triangles).toBeGreaterThan(100)
          expect(asm.stats.widthMm).toBeGreaterThan(30)
          expect(asm.stats.heightMm).toBeGreaterThan(5)
          expect(asm.stats.depthMm).toBeGreaterThan(15)
          expect(asm.stats.isWatertightHint).toBe(true)
        } finally {
          disposeAssembly(asm)
        }
      }
    }
  })

  it('analyzes chemical adhesion risk accurately for U1 material pairs', () => {
    expect(analyzeBond('PLA', 'TPU95A').risk).toBe('Incompatible')
    expect(analyzeBond('PLA', 'PETG').risk).toBe('Incompatible')
    expect(analyzeBond('PETG', 'TPU95A').risk).toBe('Strong')
    expect(analyzeBond('PLA', 'PLA').risk).toBe('Strong')
  })

  it('exports a valid Snapmaker Orca .3mf ZIP archive with extruder mappings T1..T4', async () => {
    const asm = generateInterlockAssembly({
      model: 'handle',
      interlockType: 'dovetail',
      splitAxis: 'X',
      splitPosition: 0.5,
      interlockCount: 3,
      interlockDepthMm: 5.5,
      clearanceMm: 0.1,
    })
    let bytes: Uint8Array
    try {
      bytes = await buildMultiExtruder3mf(asm.bodies, DEFAULT_TOOLHEADS, 'Test Handle')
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
  })

  it('builds the 15-min PLA+TPU validation coupon .3mf cleanly', async () => {
    const bytes = await buildValidationCoupon3mf(DEFAULT_TOOLHEADS)
    expect(bytes.byteLength).toBeGreaterThan(2000)
    const zip = await JSZip.loadAsync(bytes)
    const modelXml = await zip.file('3D/3dmodel.model')!.async('string')
    expect(modelXml).toContain('15-Min PLA+TPU Bond Test Coupon')
  })
})
