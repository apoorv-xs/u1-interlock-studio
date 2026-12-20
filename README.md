# U1 Interlock Studio

Browser-native **multi-material mechanical interlock generator & Snapmaker Orca `.3mf` exporter** built for the **Snapmaker U1** (4-toolhead printer). Zero backend, zero installs, 60 FPS interactive Three.js viewport.

**Live App (GitHub Pages):** https://apoorv-xs.github.io/u1-interlock-studio/

## Why This Exists

On 4-toolhead prints, popular polymer pairs such as **PLA + TPU 95A** or **PLA + PETG** barely bond chemically and peel apart under shear. U1 Interlock Studio generates watertight **mechanical interlocks** directly across the material split boundary and exports a ready-to-slice multi-extruder `.3mf` archive that maps bodies to **T1–T4** automatically in Snapmaker Orca / OrcaSlicer.

## Features

- **3 Watertight Parametric U1 Models** + **Custom `.STL` Upload:**
  - *15-Min Bond Test Coupon* (`68×28×10 mm`) — fast hardware verification print for U1 owners.
  - *Ergonomic Dual-Material Handle* (`112×30×24 mm`) — rigid T1 core + flexible T2 grip + T3 retainer collar.
  - *Living-Hinge Mount* (`80×40×12 mm`) — rigid flanges + flexible center seal + T3 lock spine.
- **3 Mechanical Interlock Profiles:**
  - **Dovetail Ribs** (trapezoidal undercut lock)
  - **Mushroom / T-Anchor Pins** (embedded T-head anchor)
  - **Perforated Grip Bridges** (through-hole mechanical stitch)
- **Real-Time Engineering Controls:** Split axis (`X`/`Y`/`Z`), split position (`25–75%`), interlock count (`1–7`), depth (`2–10 mm`), and radial clearance tolerance (`0.00–0.30 mm`).
- **4-Toolhead Material Matrix & Bond Risk Analyzer:** Assign `PLA`, `PETG`, `TPU 95A`, `ABS/ASA`, or `PVA/BVOH` to `T1–T4` with instant chemical adhesion scoring (`Strong` / `Weak` / `Incompatible`) and one-click interlock + clearance recommendations.
- **Interactive 60 FPS Inspection:** Live **Exploded View** slider, **Cross-Section Clipping Plane** slider, **Wireframe / X-Ray** toggles, and real-time mesh telemetry (triangles, vertices, bounding box in mm).

## `.3mf` Multi-Extruder Schema (Snapmaker Orca / OrcaSlicer)

Every exported `.3mf` is a standards-compliant DEFLATE ZIP archive containing:

```text
[Content_Types].xml
_rels/.rels
3D/3dmodel.model               # Multi-object watertight meshes (Z-up mm)
Metadata/model_settings.config # <metadata key="extruder" value="1..4" /> mappings
```

When opened in **Snapmaker Orca / OrcaSlicer**, each object is imported as part of the assembly with its exact `extruder` toolhead (`T1`–`T4`) pre-assigned.

## Snapmaker Orca Import Steps

1. Click **Export Multi-Extruder .3mf** (or **15-Min Test Coupon .3mf**).
2. Open **Snapmaker Orca** → drag and drop the `.3mf` onto the 270×270 mm plate.
3. Click **Yes** if prompted to load as a single object with multiple parts.
4. Verify Filament `T1`–`T3` assignments match your loaded spools, slice, and print!

## Clearance Parameter Guide

| Material Pair | Chemical Risk | Suggested Interlock | Suggested Gap |
|---|---|---|---|
| PLA ↔ TPU 95A | Incompatible | Dovetail | `0.10 mm` |
| PLA ↔ PETG | Incompatible | T-Anchor | `0.12 mm` |
| ABS/ASA ↔ PLA | Incompatible | Dovetail | `0.15 mm` |
| ABS/ASA ↔ PETG | Weak | Bridge | `0.12 mm` |
| PETG ↔ TPU 95A | Strong | Bridge | `0.05 mm` |

## Local Development

```bash
npm install
npm test        # Vitest geometry + .3mf ZIP/XML verification
npm run build   # Strict TypeScript check + Vite production bundle
```

## License

MIT © 2026 Apoorv A S — https://apoorv.qzz.io
