import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { Download, Layers, Upload, Wrench, CheckCircle2, Eye, Box, AlertTriangle } from 'lucide-react'
import { StudioViewport } from './components/StudioViewport'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ViewportFallback2D } from './components/ViewportFallback2D'
import {
  clampWallThickness,
  DEFAULT_CUSTOM_PART,
  disposeAssembly,
  generateInterlockAssembly,
  parseStlDimensions,
  type CustomPartSpec,
  type CustomShapeId,
  type GeneratedAssembly,
  type InterlockParams,
  type PresetModelId,
  type SplitAxis,
} from './engine/geometry'
import {
  analyzeBond,
  DEFAULT_TOOLHEADS,
  MATERIAL_LIST,
  MATERIALS,
  type InterlockType,
  type MaterialId,
  type ToolheadSlot,
} from './engine/materials'
import {
  buildMultiExtruder3mf,
  buildValidationCoupon3mf,
  triggerDownload,
} from './engine/export3mf'

const PRESET_MODELS: Array<{ id: PresetModelId; name: string; meta: string }> = [
  { id: 'coupon', name: '15-Min Bond Test Coupon', meta: '68×28×10 mm · Fast hardware check' },
  { id: 'handle', name: 'Dual-Material Handle', meta: '112×30×24 mm · Rigid core + flex grip' },
  { id: 'hinge', name: 'Living-Hinge Mount', meta: '80×40×12 mm · Soft-seal flange' },
  { id: 'custom_part', name: 'Custom Part Builder', meta: '5 analytic shapes · Live mm sliders' },
]

const CUSTOM_SHAPES: Array<{ id: CustomShapeId; label: string }> = [
  { id: 'box', label: 'Box' },
  { id: 'cylinder', label: 'Cylinder' },
  { id: 'l_bracket', label: 'L-Bracket' },
  { id: 'flange', label: 'Flange' },
  { id: 'enclosure', label: 'Enclosure' },
]

const INTERLOCK_OPTIONS: Array<{ id: InterlockType; label: string }> = [
  { id: 'dovetail', label: 'Dovetail' },
  { id: 'mushroom', label: 'T-Anchor' },
  { id: 'bridge', label: 'Bridge' },
]

export default function App() {
  const [params, setParams] = useState<InterlockParams>({
    model: 'coupon',
    interlockType: 'dovetail',
    splitAxis: 'X',
    splitPosition: 0.5,
    interlockCount: 3,
    interlockDepthMm: 5.5,
    clearanceMm: 0.1,
    customPart: DEFAULT_CUSTOM_PART,
  })
  const [toolheads, setToolheads] = useState<ToolheadSlot[]>(DEFAULT_TOOLHEADS)
  const [customBounds, setCustomBounds] = useState<THREE.Vector3 | undefined>(undefined)
  const [customFileName, setCustomFileName] = useState<string>('')
  const [customStlBuffer, setCustomStlBuffer] = useState<ArrayBuffer | null>(null)
  const [csgAssembly, setCsgAssembly] = useState<GeneratedAssembly | null>(null)
  const [csgStatus, setCsgStatus] = useState<{ mode: 'idle' | 'running' | 'csg' | 'fallback'; message: string }>({
    mode: 'idle',
    message: '',
  })
  const [explodeFactor, setExplodeFactor] = useState<number>(0.36)
  const [clipPosition, setClipPosition] = useState<number>(1)
  const [wireframe, setWireframe] = useState<boolean>(false)
  const [xray, setXray] = useState<boolean>(false)
  const [toast, setToast] = useState<string>('')
  const [busy, setBusy] = useState<boolean>(false)

  const prevAsmRef = useRef<GeneratedAssembly | null>(null)
  const csgRunIdRef = useRef(0)

  const syncAssembly = useMemo(() => {
    return generateInterlockAssembly(
      params,
      params.model === 'custom_stl' ? customBounds : undefined
    )
  }, [params, customBounds])

  // Run true arbitrary STL manifold CSG splitting asynchronously whenever an STL is active
  useEffect(() => {
    if (params.model !== 'custom_stl' || !customStlBuffer) {
      setCsgAssembly(null)
      setCsgStatus({ mode: 'idle', message: '' })
      return
    }

    const runId = ++csgRunIdRef.current
    setCsgStatus({ mode: 'running', message: 'Splitting STL with manifold-3d WASM...' })

    ;(async () => {
      try {
        const { splitStlWithManifoldCsg } = await import('./engine/csgManifold')
        const res = await splitStlWithManifoldCsg(customStlBuffer, params)
        if (csgRunIdRef.current !== runId) {
          if (res.usedCsg) disposeAssembly(res.assembly)
          return
        }
        if (res.usedCsg) {
          setCsgAssembly((prev) => {
            if (prev && prev !== res.assembly) disposeAssembly(prev)
            return res.assembly
          })
          setCsgStatus({
            mode: 'csg',
            message: `Manifold CSG split (${res.sourceTriangles.toLocaleString()} source tris)`,
          })
        } else {
          setCsgAssembly((prev) => {
            if (prev) disposeAssembly(prev)
            return null
          })
          setCsgStatus({
            mode: 'fallback',
            message: res.reason,
          })
        }
      } catch (err) {
        if (csgRunIdRef.current !== runId) return
        setCsgAssembly((prev) => {
          if (prev) disposeAssembly(prev)
          return null
        })
        const msg = err instanceof Error ? err.message : String(err)
        setCsgStatus({
          mode: 'fallback',
          message: `Non-manifold STL detected: using bounding-box proxy (${msg})`,
        })
      }
    })()
  }, [
    customStlBuffer,
    params.model,
    params.interlockType,
    params.splitAxis,
    params.splitPosition,
    params.interlockCount,
    params.interlockDepthMm,
    params.clearanceMm,
  ])

  const assembly = params.model === 'custom_stl' && csgAssembly ? csgAssembly : syncAssembly

  useEffect(() => {
    if (prevAsmRef.current && prevAsmRef.current !== syncAssembly) {
      disposeAssembly(prevAsmRef.current)
    }
    prevAsmRef.current = syncAssembly
  }, [syncAssembly])

  useEffect(() => {
    return () => {
      disposeAssembly(prevAsmRef.current)
    }
  }, [])

  const t1 = toolheads[0] ?? DEFAULT_TOOLHEADS[0]!
  const t2 = toolheads[1] ?? DEFAULT_TOOLHEADS[1]!
  const bond = useMemo(() => analyzeBond(t1.material, t2.material), [t1.material, t2.material])

  const customPart = params.customPart ?? DEFAULT_CUSTOM_PART
  const clampedWall = clampWallThickness(customPart)
  const maxAllowedWall = Number(
    Math.max(1.5, Math.min(customPart.lengthMm, customPart.widthMm, customPart.heightMm) * 0.45).toFixed(1)
  )

  const updateCustomPart = (patch: Partial<CustomPartSpec>) => {
    setParams((p) => {
      const next: CustomPartSpec = { ...(p.customPart ?? DEFAULT_CUSTOM_PART), ...patch }
      next.wallThicknessMm = clampWallThickness(next)
      return { ...p, model: 'custom_part', customPart: next }
    })
  }

  const showToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(''), 2800)
  }

  const updateToolheadMaterial = (slotId: 1 | 2 | 3 | 4, material: MaterialId) => {
    const spec = MATERIALS[material]
    setToolheads((prev) =>
      prev.map((s) => (s.id === slotId ? { ...s, material, colorHex: spec.colorHex } : s))
    )
  }

  const applyRecommended = () => {
    setParams((p) => ({
      ...p,
      interlockType: bond.recommendedInterlock,
      clearanceMm: bond.recommendedClearanceMm,
    }))
    showToast(`Applied ${bond.recommendedInterlock} @ ${bond.recommendedClearanceMm.toFixed(2)} mm`)
  }

  const handleStlUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const buf = await file.arrayBuffer()
    const dims = parseStlDimensions(buf)
    setCustomBounds(dims)
    setCustomStlBuffer(buf)
    setCustomFileName(file.name)
    setParams((p) => ({ ...p, model: 'custom_stl' }))
    showToast(`Loaded ${file.name} (${dims.x.toFixed(0)}×${dims.z.toFixed(0)}×${dims.y.toFixed(0)} mm)`)
  }

  const handleExport3mf = async () => {
    setBusy(true)
    try {
      const bytes = await buildMultiExtruder3mf(
        assembly.bodies,
        toolheads,
        `U1 ${params.model} (${params.interlockType})`
      )
      triggerDownload(bytes, `u1-interlock-${params.model}-${params.interlockType}.3mf`)
      showToast(`Exported multi-extruder .3mf (${(bytes.byteLength / 1024).toFixed(1)} KiB)`)
    } finally {
      setBusy(false)
    }
  }

  const handleExportCoupon = async () => {
    setBusy(true)
    try {
      const bytes = await buildValidationCoupon3mf(toolheads)
      triggerDownload(bytes, 'u1-15min-pla-tpu-bond-coupon.3mf')
      showToast(`Downloaded 15-Min Coupon .3mf (${(bytes.byteLength / 1024).toFixed(1)} KiB)`)
    } finally {
      setBusy(false)
    }
  }

  const toolheadLabel = assembly.bodies.length >= 3 ? 'T1–T3' : 'T1–T2'

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Layers size={16} />
          </div>
          <div>
            <div className="brand-title">U1 Interlock Studio</div>
            <div className="brand-sub">Multi-Material Mechanical Lock &amp; .3MF Generator for Snapmaker U1</div>
          </div>
        </div>
        <div className="topbar-actions">
          <button className="btn" onClick={handleExportCoupon} disabled={busy}>
            <Box size={14} />
            15-Min Test Coupon .3mf
          </button>
          <button className="btn btn-primary" onClick={handleExport3mf} disabled={busy}>
            <Download size={14} />
            Export Multi-Extruder .3mf
          </button>
        </div>
      </header>

      <main className="workspace">
        {/* Left Sidebar: Model + Custom Part + Interlock Controls */}
        <aside className="sidebar">
          <section className="section">
            <h2 className="section-title">
              Parametric Model
              <span className="field-val">{assembly.bodies.length} bodies</span>
            </h2>
            <div className="preset-list">
              {PRESET_MODELS.map((m) => (
                <button
                  key={m.id}
                  className={`preset-btn ${params.model === m.id ? 'active' : ''}`}
                  onClick={() => setParams((p) => ({ ...p, model: m.id }))}
                >
                  <span className="preset-name">{m.name}</span>
                  <span className="preset-meta">{m.meta}</span>
                </button>
              ))}
            </div>

            {params.model === 'custom_part' && (
              <div className="custom-part-panel">
                <div className="shape-grid">
                  {CUSTOM_SHAPES.map((s) => (
                    <button
                      key={s.id}
                      className={`seg-btn ${customPart.shape === s.id ? 'active' : ''}`}
                      onClick={() => updateCustomPart({ shape: s.id })}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                {customPart.shape !== 'cylinder' && (
                  <div className="field">
                    <div className="field-row">
                      <span>Length (X)</span>
                      <span className="field-val">{customPart.lengthMm} mm</span>
                    </div>
                    <input
                      type="range"
                      min={36}
                      max={180}
                      step={2}
                      value={customPart.lengthMm}
                      onChange={(e) => updateCustomPart({ lengthMm: Number(e.target.value) })}
                    />
                  </div>
                )}

                <div className="field">
                  <div className="field-row">
                    <span>{customPart.shape === 'cylinder' ? 'Diameter (mm)' : 'Width (Z)'}</span>
                    <span className="field-val">{customPart.widthMm} mm</span>
                  </div>
                  <input
                    type="range"
                    min={24}
                    max={120}
                    step={2}
                    value={customPart.widthMm}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      updateCustomPart(
                        customPart.shape === 'cylinder'
                          ? { widthMm: val, lengthMm: val }
                          : { widthMm: val }
                      )
                    }}
                  />
                </div>

                <div className="field">
                  <div className="field-row">
                    <span>
                      {customPart.shape === 'l_bracket' ? 'Base Height (Y)' : 'Height (Y)'}
                    </span>
                    <span className="field-val">
                      {customPart.shape === 'l_bracket'
                        ? `${customPart.heightMm} mm · Total ${Math.max(customPart.heightMm + 8, Math.min(customPart.heightMm * 2.1, 48)).toFixed(1)} mm`
                        : `${customPart.heightMm} mm`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={6}
                    max={64}
                    step={1}
                    value={customPart.heightMm}
                    onChange={(e) => updateCustomPart({ heightMm: Number(e.target.value) })}
                  />
                </div>

                <div className="field">
                  <div className="field-row">
                    <span>Wall Thickness</span>
                    <span className="field-val">{clampedWall.toFixed(1)} mm</span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={maxAllowedWall}
                    step={0.5}
                    value={clampedWall}
                    onChange={(e) => updateCustomPart({ wallThicknessMm: Number(e.target.value) })}
                  />
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={customPart.mountingHoles}
                    onChange={(e) => updateCustomPart({ mountingHoles: e.target.checked })}
                  />
                  <span>Mounting holes</span>
                </label>
              </div>
            )}

            <label className="upload-label">
              <Upload size={13} />
              {customFileName ? `STL: ${customFileName}` : 'Upload Custom .STL'}
              <input type="file" accept=".stl" hidden onChange={handleStlUpload} />
            </label>

            {params.model === 'custom_stl' && csgStatus.mode === 'fallback' && (
              <div className="warn-banner" role="alert">
                <AlertTriangle size={13} />
                <span>{csgStatus.message}</span>
              </div>
            )}
            {params.model === 'custom_stl' && csgStatus.mode === 'csg' && (
              <div className="ok-banner">
                <CheckCircle2 size={13} />
                <span>{csgStatus.message}</span>
              </div>
            )}
            {params.model === 'custom_stl' && csgStatus.mode === 'running' && (
              <div className="hint-text">{csgStatus.message}</div>
            )}
          </section>

          <section className="section">
            <h2 className="section-title">
              Mechanical Interlock
              <Wrench size={13} color="#98a5b5" />
            </h2>
            <div className="segmented">
              {INTERLOCK_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  className={`seg-btn ${params.interlockType === opt.id ? 'active' : ''}`}
                  onClick={() => setParams((p) => ({ ...p, interlockType: opt.id }))}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="field">
              <div className="field-row">
                <span>Split Axis</span>
                <span className="field-val">{params.splitAxis}</span>
              </div>
              <div className="segmented">
                {(['X', 'Y', 'Z'] as SplitAxis[]).map((ax) => (
                  <button
                    key={ax}
                    className={`seg-btn ${params.splitAxis === ax ? 'active' : ''}`}
                    onClick={() => setParams((p) => ({ ...p, splitAxis: ax }))}
                  >
                    {ax}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <div className="field-row">
                <span>Split Position</span>
                <span className="field-val">{Math.round(params.splitPosition * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.25}
                max={0.75}
                step={0.01}
                value={params.splitPosition}
                onChange={(e) => setParams((p) => ({ ...p, splitPosition: Number(e.target.value) }))}
              />
            </div>

            <div className="field">
              <div className="field-row">
                <span>Interlock Count</span>
                <span className="field-val">{params.interlockCount}</span>
              </div>
              <input
                type="range"
                min={1}
                max={7}
                step={1}
                value={params.interlockCount}
                onChange={(e) => setParams((p) => ({ ...p, interlockCount: Number(e.target.value) }))}
              />
            </div>

            <div className="field">
              <div className="field-row">
                <span>Interlock Depth</span>
                <span className="field-val">{params.interlockDepthMm.toFixed(1)} mm</span>
              </div>
              <input
                type="range"
                min={2}
                max={10}
                step={0.5}
                value={params.interlockDepthMm}
                onChange={(e) => setParams((p) => ({ ...p, interlockDepthMm: Number(e.target.value) }))}
              />
            </div>

            <div className="field">
              <div className="field-row">
                <span title="Radial fit gap added to Body B cavity for clean multi-toolhead mating">
                  Clearance Tolerance
                </span>
                <span className="field-val">{params.clearanceMm.toFixed(2)} mm</span>
              </div>
              <input
                type="range"
                min={0}
                max={0.3}
                step={0.01}
                value={params.clearanceMm}
                onChange={(e) => setParams((p) => ({ ...p, clearanceMm: Number(e.target.value) }))}
              />
            </div>
          </section>
        </aside>

        {/* Center 60fps Three.js Studio Viewport */}
        <section className="viewport-pane">
          <div className="viewport-hud-top">
            <div className="hud-pill">
              <span>U1 Plate</span>
              <strong>270×270 mm</strong>
              <span>·</span>
              <span>{assembly.stats.widthMm}×{assembly.stats.depthMm}×{assembly.stats.heightMm} mm</span>
            </div>
            <div className="hud-pill">
              <CheckCircle2 size={13} color={assembly.stats.isWatertightHint ? '#5bbd8a' : '#d9645d'} />
              <strong>{assembly.stats.triangles.toLocaleString()} tris</strong>
              <span>·</span>
              <span>{assembly.stats.isWatertightHint ? 'Manifold ready' : 'Check mesh'}</span>
            </div>
          </div>

          <ErrorBoundary
            fallback={(err) => (
              <ViewportFallback2D
                assembly={assembly}
                toolheads={toolheads}
                params={params}
                explodeFactor={explodeFactor}
                reason={err?.message}
              />
            )}
          >
            <StudioViewport
              assembly={assembly}
              toolheads={toolheads}
              params={params}
              splitAxis={params.splitAxis}
              explodeFactor={explodeFactor}
              clipPosition={clipPosition}
              wireframe={wireframe}
              xray={xray}
            />
          </ErrorBoundary>

          <div className="viewport-hud-bottom">
            <div className="hud-slider">
              <div className="field-row">
                <span style={{ whiteSpace: 'nowrap' }}>
                  Exploded View{' '}
                  <span style={{ opacity: 0.72, fontSize: '10.5px' }}>
                    · Co-printed in-place · Locked on {params.splitAxis}
                  </span>
                </span>
                <span className="field-val">{Math.round(explodeFactor * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={explodeFactor}
                onChange={(e) => setExplodeFactor(Number(e.target.value))}
              />
            </div>
            <div className="hud-slider">
              <div className="field-row">
                <span>Cross-Section Clip</span>
                <span className="field-val">{clipPosition >= 0.99 ? 'Off' : `${Math.round(clipPosition * 100)}%`}</span>
              </div>
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.01}
                value={clipPosition}
                onChange={(e) => setClipPosition(Number(e.target.value))}
              />
            </div>
          </div>
        </section>

        {/* Right Sidebar: 4-Toolhead Matrix + Bond Risk Analyzer */}
        <aside className="sidebar sidebar-right">
          <section className="section">
            <h2 className="section-title">4-Toolhead Matrix</h2>
            {toolheads.map((slot) => (
              <div key={slot.id} className="toolhead-row">
                <span className="th-id">{slot.name}</span>
                <span className="swatch" style={{ background: slot.colorHex }} />
                <select
                  value={slot.material}
                  onChange={(e) => updateToolheadMaterial(slot.id, e.target.value as MaterialId)}
                  aria-label={`Toolhead ${slot.id} Material`}
                >
                  {MATERIAL_LIST.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} · {m.nozzleTempC}°C
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </section>

          <section className="section">
            <h2 className="section-title">
              Bond Risk (T1 ↔ T2)
              <span className={`risk-badge risk-${bond.risk}`}>{bond.risk}</span>
            </h2>
            <p className="hint-text">{bond.summary}</p>
            <div className="stat-grid">
              <div className="stat-box">
                <div className="stat-label">Chemical Score</div>
                <div className="stat-value">{bond.score}/100</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Suggested Gap</div>
                <div className="stat-value">{bond.recommendedClearanceMm.toFixed(2)} mm</div>
              </div>
            </div>
            <button className="btn" onClick={applyRecommended}>
              Apply {bond.recommendedInterlock} preset
            </button>
          </section>

          <section className="section">
            <h2 className="section-title">
              Viewport Inspection
              <Eye size={13} color="#98a5b5" />
            </h2>
            <div className="toggle-row">
              <button
                className={`seg-btn ${wireframe ? 'active' : ''}`}
                onClick={() => setWireframe((v) => !v)}
              >
                Wireframe
              </button>
              <button
                className={`seg-btn ${xray ? 'active' : ''}`}
                onClick={() => setXray((v) => !v)}
              >
                X-Ray
              </button>
            </div>
            <div className="stat-grid">
              <div className="stat-box">
                <div className="stat-label">Boundary Edges</div>
                <div className="stat-value" style={{ color: assembly.stats.boundaryEdges === 0 ? '#7cd4a6' : '#ef8a84' }}>
                  {assembly.stats.boundaryEdges}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Bodies / Heads</div>
                <div className="stat-value">{assembly.bodies.length} · {toolheadLabel}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Triangles</div>
                <div className="stat-value">{assembly.stats.triangles.toLocaleString()}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Nominal (mm)</div>
                <div className="stat-value" style={{ fontSize: '11.5px' }}>
                  {assembly.stats.widthMm}×{assembly.stats.depthMm}×{assembly.stats.heightMm}
                </div>
              </div>
            </div>
            <p className="hint-text">
              Exported <code>.3mf</code> includes <code>Metadata/model_settings.config</code> for instant extruder assignment in Snapmaker Orca / OrcaSlicer.
            </p>
          </section>
        </aside>
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
