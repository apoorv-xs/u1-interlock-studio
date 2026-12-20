export type MaterialId = 'PLA' | 'PETG' | 'TPU95A' | 'ABS_ASA' | 'PVA_BVOH'

export type InterlockType = 'dovetail' | 'mushroom' | 'bridge'

export type BondRisk = 'Strong' | 'Weak' | 'Incompatible'

export interface MaterialSpec {
  id: MaterialId
  label: string
  shortLabel: string
  nozzleTempC: number
  bedTempC: number
  colorHex: string
  roughness: number
  metalness: number
  description: string
}

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  PLA: {
    id: 'PLA',
    label: 'PLA (Rigid)',
    shortLabel: 'PLA',
    nozzleTempC: 210,
    bedTempC: 55,
    colorHex: '#d8cfc0',
    roughness: 0.42,
    metalness: 0.06,
    description: 'High stiffness, crisp dimensional accuracy, poor chemical bond to TPU & PETG.',
  },
  PETG: {
    id: 'PETG',
    label: 'PETG (Tough)',
    shortLabel: 'PETG',
    nozzleTempC: 240,
    bedTempC: 75,
    colorHex: '#4f8da6',
    roughness: 0.28,
    metalness: 0.08,
    description: 'Chemical & impact resistant; bonds well to TPU, peels cleanly from PLA.',
  },
  TPU95A: {
    id: 'TPU95A',
    label: 'TPU 95A (Flex)',
    shortLabel: 'TPU 95A',
    nozzleTempC: 228,
    bedTempC: 45,
    colorHex: '#d97a3a',
    roughness: 0.62,
    metalness: 0.02,
    description: 'Elastomeric grip/gasket filament; requires mechanical undercut locks with PLA.',
  },
  ABS_ASA: {
    id: 'ABS_ASA',
    label: 'ABS / ASA',
    shortLabel: 'ABS/ASA',
    nozzleTempC: 255,
    bedTempC: 95,
    colorHex: '#5a6370',
    roughness: 0.36,
    metalness: 0.12,
    description: 'High-temp UV-stable structural polymer; weak adhesion with PLA/PETG.',
  },
  PVA_BVOH: {
    id: 'PVA_BVOH',
    label: 'PVA / BVOH',
    shortLabel: 'PVA/BVOH',
    nozzleTempC: 205,
    bedTempC: 55,
    colorHex: '#7eb38a',
    roughness: 0.55,
    metalness: 0.0,
    description: 'Water-soluble breakaway/dissolvable support interface material.',
  },
}

export const MATERIAL_LIST: MaterialSpec[] = Object.values(MATERIALS)

export interface ToolheadSlot {
  id: 1 | 2 | 3 | 4
  name: string
  material: MaterialId
  colorHex: string
}

export const DEFAULT_TOOLHEADS: ToolheadSlot[] = [
  { id: 1, name: 'T1', material: 'PLA', colorHex: '#d8cfc0' },
  { id: 2, name: 'T2', material: 'TPU95A', colorHex: '#d97a3a' },
  { id: 3, name: 'T3', material: 'PETG', colorHex: '#4f8da6' },
  { id: 4, name: 'T4', material: 'PVA_BVOH', colorHex: '#7eb38a' },
]

export interface BondAnalysis {
  risk: BondRisk
  score: number
  recommendedInterlock: InterlockType
  recommendedClearanceMm: number
  summary: string
}

const PAIR_MAP: Record<string, BondAnalysis> = {
  'PLA|TPU95A': {
    risk: 'Incompatible',
    score: 18,
    recommendedInterlock: 'dovetail',
    recommendedClearanceMm: 0.1,
    summary: 'PLA and TPU 95A barely fuse chemically and peel under shear. Use dovetail ribs or T-anchors with 0.08–0.12 mm clearance.',
  },
  'PETG|PLA': {
    risk: 'Incompatible',
    score: 12,
    recommendedInterlock: 'mushroom',
    recommendedClearanceMm: 0.12,
    summary: 'PLA and PETG are classic non-bonding pairs (used as mutual support). Mechanical T-anchor pins are mandatory for structural parts.',
  },
  'ABS_ASA|PLA': {
    risk: 'Incompatible',
    score: 15,
    recommendedInterlock: 'dovetail',
    recommendedClearanceMm: 0.15,
    summary: 'Differential shrinkage and polymer incompatibility cause delamination. Use deep dovetails with generous 0.15 mm clearance.',
  },
  'ABS_ASA|PETG': {
    risk: 'Weak',
    score: 36,
    recommendedInterlock: 'bridge',
    recommendedClearanceMm: 0.12,
    summary: 'Partial surface tack only under high nozzle temp. Perforated grip bridges add reliable tensile retention.',
  },
  'ABS_ASA|TPU95A': {
    risk: 'Weak',
    score: 48,
    recommendedInterlock: 'dovetail',
    recommendedClearanceMm: 0.08,
    summary: 'Moderate peel strength depending on TPU shore hardness. Shallow dovetails eliminate edge lift on repeated flex.',
  },
  'PETG|TPU95A': {
    risk: 'Strong',
    score: 84,
    recommendedInterlock: 'bridge',
    recommendedClearanceMm: 0.05,
    summary: 'Strong chemical bond when printed warm. Light grip bridges provide belt-and-suspenders peel resistance.',
  },
  'PLA|PVA_BVOH': {
    risk: 'Incompatible',
    score: 10,
    recommendedInterlock: 'dovetail',
    recommendedClearanceMm: 0.2,
    summary: 'PVA/BVOH is intended as dissolvable support. Avoid interlocking permanently unless testing soluble joints.',
  },
}

export function analyzeBond(matA: MaterialId, matB: MaterialId): BondAnalysis {
  if (matA === matB) {
    return {
      risk: 'Strong',
      score: 96,
      recommendedInterlock: 'bridge',
      recommendedClearanceMm: 0.02,
      summary: `Same-polymer (${MATERIALS[matA].shortLabel}) weld achieves full interlayer fusion. Interlocks are optional for aesthetics or multi-color indexing.`,
    }
  }
  const key = [matA, matB].sort().join('|')
  const match = PAIR_MAP[key]
  if (match) return match
  return {
    risk: 'Weak',
    score: 40,
    recommendedInterlock: 'dovetail',
    recommendedClearanceMm: 0.12,
    summary: `Unverified bond between ${MATERIALS[matA].shortLabel} and ${MATERIALS[matB].shortLabel}. Defaulting to dovetail mechanical lock.`,
  }
}
