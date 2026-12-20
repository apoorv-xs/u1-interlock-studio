import JSZip from 'jszip'
import type { GeneratedBody, InterlockParams } from './geometry'
import { generateInterlockAssembly, disposeAssembly } from './geometry'
import type { ToolheadSlot } from './materials'

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function serializeObjectXml(body: GeneratedBody, objectId: number): string {
  const pos = body.geometry.getAttribute('position')
  if (!pos) {
    throw new Error(`Geometry missing position attribute for ${body.name}`)
  }
  const index = body.geometry.getIndex()

  const verticesXml: string[] = []
  for (let i = 0; i < pos.count; i++) {
    // Convert Three.js Y-up (X, Y, Z) -> 3MF / OrcaSlicer Z-up (X, -Z, Y)
    const x = pos.getX(i).toFixed(4)
    const y = (-pos.getZ(i)).toFixed(4)
    const z = pos.getY(i).toFixed(4)
    verticesXml.push(`          <vertex x="${x}" y="${y}" z="${z}" />`)
  }

  const trianglesXml: string[] = []
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      trianglesXml.push(
        `          <triangle v1="${index.getX(i)}" v2="${index.getX(i + 1)}" v3="${index.getX(i + 2)}" />`
      )
    }
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      trianglesXml.push(`          <triangle v1="${i}" v2="${i + 1}" v3="${i + 2}" />`)
    }
  }

  return [
    `    <object id="${objectId}" name="${escapeXml(body.name)}" type="model">`,
    '      <mesh>',
    '        <vertices>',
    verticesXml.join('\n'),
    '        </vertices>',
    '        <triangles>',
    trianglesXml.join('\n'),
    '        </triangles>',
    '      </mesh>',
    '    </object>',
  ].join('\n')
}

export async function buildMultiExtruder3mf(
  bodies: GeneratedBody[],
  toolheads: ToolheadSlot[],
  title = 'U1 Interlock Studio Assembly'
): Promise<Uint8Array> {
  if (bodies.length === 0) {
    throw new Error('Cannot export an empty 3MF assembly')
  }

  const zip = new JSZip()

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
  <Default Extension="config" ContentType="text/xml" />
</Types>
`

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`

  const objectsXml = bodies.map((b, i) => serializeObjectXml(b, i + 1)).join('\n')
  const itemsXml = bodies.map((_, i) => `    <item objectid="${i + 1}" />`).join('\n')

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Title">${escapeXml(title)}</metadata>
  <metadata name="Application">U1 Interlock Studio v1.0 (Snapmaker U1)</metadata>
  <metadata name="CreationDate">2026-12-20</metadata>
  <resources>
${objectsXml}
  </resources>
  <build>
${itemsXml}
  </build>
</model>
`

  // Snapmaker Orca / OrcaSlicer extruder mapping config
  const settingsObjectsXml = bodies
    .map((b, i) => {
      const slot = toolheads.find((t) => t.id === b.toolheadId) ?? toolheads[0]
      const matLabel = slot ? slot.material : 'PLA'
      const extruderId = b.toolheadId
      return [
        `  <object id="${i + 1}">`,
        `    <metadata key="name" value="${escapeXml(b.name)}" />`,
        `    <metadata key="extruder" value="${extruderId}" />`,
        `    <metadata key="material_hint" value="${escapeXml(matLabel)}" />`,
        `    <part id="${i + 1}" subtype="normal_part">`,
        `      <metadata key="name" value="${escapeXml(b.name)}" />`,
        `      <metadata key="extruder" value="${extruderId}" />`,
        '    </part>',
        '  </object>',
      ].join('\n')
    })
    .join('\n')

  const modelSettingsXml = `<?xml version="1.0" encoding="UTF-8"?>
<config>
${settingsObjectsXml}
  <plate>
    <metadata key="plater_id" value="1" />
    <metadata key="plater_name" value="Snapmaker U1 Plate 1" />
  </plate>
</config>
`

  zip.file('[Content_Types].xml', contentTypesXml)
  zip.file('_rels/.rels', relsXml)
  zip.file('3D/3dmodel.model', modelXml)
  zip.file('Metadata/model_settings.config', modelSettingsXml)

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}

export function triggerDownload(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function buildValidationCoupon3mf(toolheads: ToolheadSlot[]): Promise<Uint8Array> {
  const params: InterlockParams = {
    model: 'coupon',
    interlockType: 'dovetail',
    splitAxis: 'X',
    splitPosition: 0.5,
    interlockCount: 3,
    interlockDepthMm: 5.5,
    clearanceMm: 0.1,
  }
  const asm = generateInterlockAssembly(params)
  try {
    return await buildMultiExtruder3mf(asm.bodies, toolheads, 'U1 15-Min PLA+TPU Bond Test Coupon')
  } finally {
    disposeAssembly(asm)
  }
}
