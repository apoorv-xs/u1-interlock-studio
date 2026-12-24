import type { GeneratedAssembly, InterlockParams } from '../engine/geometry'
import type { ToolheadSlot } from '../engine/materials'

interface ViewportFallback2DProps {
  assembly: GeneratedAssembly | null
  toolheads: ToolheadSlot[]
  params: InterlockParams
  explodeFactor: number
  reason?: string
}

export function ViewportFallback2D({
  assembly,
  toolheads,
  params,
  explodeFactor,
  reason,
}: ViewportFallback2DProps) {
  const colorA = toolheads[0]?.colorHex ?? '#d8cfc0'
  const colorB = toolheads[1]?.colorHex ?? '#d97a3a'
  const sep = Math.round(explodeFactor * 54)
  const count = Math.max(1, Math.min(7, Math.round(params.interlockCount)))
  const usableH = 150
  const pitch = usableH / count
  const depthPx = Math.min(58, Math.max(22, params.interlockDepthMm * 7.2))

  // Build crisp SVG orthographic tooth paths
  let pathA = `M 120 75 L 340 75`
  let pathB = `M ${340 + sep} 75 L ${560 + sep} 75 L ${560 + sep} 265 L ${340 + sep} 265`

  for (let i = 0; i < count; i++) {
    const cy = 95 + pitch * (i + 0.5)
    const nH = Math.max(5, pitch * 0.16)
    const hH = params.interlockType === 'bridge' ? Math.max(6, pitch * 0.24) : Math.max(8, pitch * 0.29)
    pathA += ` L 340 ${cy - nH} L ${340 + depthPx} ${cy - hH} L ${340 + depthPx} ${cy + hH} L 340 ${cy + nH}`
  }
  pathA += ` L 340 265 L 120 265 Z`

  for (let i = count - 1; i >= 0; i--) {
    const cy = 95 + pitch * (i + 0.5)
    const nH = Math.max(5, pitch * 0.16) + 2
    const hH = (params.interlockType === 'bridge' ? Math.max(6, pitch * 0.24) : Math.max(8, pitch * 0.29)) + 2
    pathB += ` L ${340 + sep} ${cy + nH} L ${340 + sep + depthPx + 2} ${cy + hH} L ${340 + sep + depthPx + 2} ${cy - hH} L ${340 + sep} ${cy - nH}`
  }
  pathB += ` Z`

  return (
    <div
      className="viewport-canvas-wrap"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: 'radial-gradient(circle at 50% 42%, #1a212c 0%, #12161c 72%)',
      }}
    >
      <svg
        viewBox="0 0 740 340"
        style={{ width: '100%', maxWidth: '720px', height: 'auto' }}
        role="img"
        aria-label="2D Orthographic Interlock Blueprint"
      >
        <defs>
          <pattern id="bp-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(214,224,236,0.06)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect x="0" y="0" width="740" height="340" rx="10" fill="url(#bp-grid)" stroke="rgba(214,224,236,0.12)" />
        <path d={pathA} fill={colorA} fillOpacity="0.9" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="1.5" />
        <path d={pathB} fill={colorB} fillOpacity="0.9" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="1.5" />
        <circle cx="170" cy="170" r="14" fill="#12161c" stroke="rgba(255,255,255,0.2)" strokeWidth="1.5" />
        <circle cx={510 + sep} cy="170" r="14" fill="#12161c" stroke="rgba(255,255,255,0.2)" strokeWidth="1.5" />
        <text x="120" y="302" fill="#98a5b5" fontSize="12" fontFamily="JetBrains Mono, monospace">
          2D Ortho Preview ({params.interlockType === 'mushroom' ? 'T-Anchor' : params.interlockType === 'bridge' ? 'Bridge' : 'Dovetail'} · {count}× · {params.interlockDepthMm.toFixed(1)}mm depth · {params.clearanceMm.toFixed(2)}mm gap)
        </text>
        {assembly && (
          <text x="120" y="320" fill="#6d7a8a" fontSize="11" fontFamily="JetBrains Mono, monospace">
            {assembly.stats.widthMm}×{assembly.stats.depthMm}×{assembly.stats.heightMm} mm · {assembly.stats.triangles.toLocaleString()} tris
          </text>
        )}
      </svg>
      <p className="hint-text" style={{ marginTop: 10, textAlign: 'center', maxWidth: 480 }}>
        {reason || '3D WebGL is unavailable in this browser environment.'} Showing live 2D orthographic CAD preview — all interlock controls and Snapmaker Orca <code>.3mf</code> exports work identically.
      </p>
    </div>
  )
}
