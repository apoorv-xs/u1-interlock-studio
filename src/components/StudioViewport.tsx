import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { GeneratedAssembly, InterlockParams, SplitAxis } from '../engine/geometry'
import type { ToolheadSlot } from '../engine/materials'
import { MATERIALS } from '../engine/materials'
import { ViewportFallback2D } from './ViewportFallback2D'

interface StudioViewportProps {
  assembly: GeneratedAssembly | null
  toolheads: ToolheadSlot[]
  params: InterlockParams
  splitAxis: SplitAxis
  explodeFactor: number // 0 to 1
  clipPosition: number // 0 to 1 (1 = fully visible)
  wireframe: boolean
  xray: boolean
}

function createSafeRenderer(): THREE.WebGLRenderer | null {
  try {
    const testCanvas = document.createElement('canvas')
    const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl')
    if (!gl) return null
  } catch {
    return null
  }

  const attempts: THREE.WebGLRendererParameters[] = [
    { antialias: true, powerPreference: 'high-performance' },
    { antialias: false, failIfMajorPerformanceCaveat: false },
  ]
  for (const opts of attempts) {
    try {
      return new THREE.WebGLRenderer(opts)
    } catch {
      // Try next fallback configuration
    }
  }
  return null
}

export function StudioViewport({
  assembly,
  toolheads,
  params,
  splitAxis,
  explodeFactor,
  clipPosition,
  wireframe,
  xray,
}: StudioViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const groupRef = useRef<THREE.Group | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const clipPlaneRef = useRef<THREE.Plane>(new THREE.Plane(new THREE.Vector3(0, 0, -1), 1000))
  const meshesRef = useRef<Array<{ id: string; toolheadId: number; mesh: THREE.Mesh }>>([])
  const [webglUnavailable, setWebglUnavailable] = useState(false)

  // 1. Initialize Three.js Studio Scene once
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const renderer = createSafeRenderer()
    if (!renderer) {
      setWebglUnavailable(true)
      return
    }

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#12161c')
    scene.fog = new THREE.FogExp2('#12161c', 0.0022)
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(
      36,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.5,
      1200
    )
    camera.position.set(78, 56, 86)

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(container.clientWidth, container.clientHeight)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.localClippingEnabled = true
    rendererRef.current = renderer
    container.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.06
    controls.target.set(0, 10, 0)
    controls.minDistance = 28
    controls.maxDistance = 320
    controls.maxPolarAngle = Math.PI * 0.49
    controls.update()

    // Balanced industrial studio lighting (warm key + cool rim + gentle fill)
    const hemi = new THREE.HemisphereLight('#c8d4e0', '#181c22', 0.24)
    scene.add(hemi)

    const key = new THREE.DirectionalLight('#ffe4c4', 2.25)
    key.position.set(85, 120, 75)
    key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    key.shadow.camera.near = 10
    key.shadow.camera.far = 320
    const d = 110
    key.shadow.camera.left = -d
    key.shadow.camera.right = d
    key.shadow.camera.top = d
    key.shadow.camera.bottom = -d
    key.shadow.bias = -0.0005
    key.shadow.normalBias = 0.08
    scene.add(key)

    const rim = new THREE.DirectionalLight('#8ec5db', 0.9)
    rim.position.set(-90, 58, -80)
    scene.add(rim)

    // Snapmaker U1 270x270 mm reference build plate grid
    const plateGeo = new THREE.PlaneGeometry(270, 270)
    plateGeo.rotateX(-Math.PI / 2)
    const plateMat = new THREE.MeshStandardMaterial({
      color: '#181d25',
      roughness: 0.82,
      metalness: 0.14,
    })
    const plate = new THREE.Mesh(plateGeo, plateMat)
    plate.position.y = -0.15
    plate.receiveShadow = true
    scene.add(plate)

    const grid = new THREE.GridHelper(270, 27, '#344150', '#202833')
    grid.position.y = -0.05
    scene.add(grid)

    const borderPts = [
      new THREE.Vector3(-135, 0, -135),
      new THREE.Vector3(135, 0, -135),
      new THREE.Vector3(135, 0, 135),
      new THREE.Vector3(-135, 0, 135),
      new THREE.Vector3(-135, 0, -135),
    ]
    const borderGeo = new THREE.BufferGeometry().setFromPoints(borderPts)
    const borderMat = new THREE.LineBasicMaterial({ color: '#47596d', transparent: true, opacity: 0.65 })
    const borderLine = new THREE.Line(borderGeo, borderMat)
    scene.add(borderLine)

    const group = new THREE.Group()
    scene.add(group)
    groupRef.current = group

    let rafId = 0
    const renderLoop = () => {
      rafId = requestAnimationFrame(renderLoop)
      controls.update()
      renderer.render(scene, camera)
    }
    renderLoop()

    const handleResize = () => {
      if (!container) return
      const w = Math.max(1, container.clientWidth)
      const h = Math.max(1, container.clientHeight)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }
    const ro = new ResizeObserver(handleResize)
    ro.observe(container)

    return () => {
      cancelAnimationFrame(rafId)
      ro.disconnect()
      controls.dispose()
      plateGeo.dispose()
      plateMat.dispose()
      borderGeo.dispose()
      borderMat.dispose()
      grid.geometry.dispose()
      if (Array.isArray(grid.material)) {
        grid.material.forEach((m) => m.dispose())
      } else {
        grid.material.dispose()
      }
      renderer.dispose()
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement)
      }
      sceneRef.current = null
      groupRef.current = null
      rendererRef.current = null
    }
  }, [])

  // 2. Rebuild mesh instances when assembly changes
  useEffect(() => {
    const group = groupRef.current
    if (!group) return

    // Dispose previous materials cleanly (geometries owned by App state lifecycle)
    for (const entry of meshesRef.current) {
      group.remove(entry.mesh)
      if (Array.isArray(entry.mesh.material)) {
        entry.mesh.material.forEach((m) => m.dispose())
      } else {
        entry.mesh.material.dispose()
      }
    }
    meshesRef.current = []

    if (!assembly) return

    for (const body of assembly.bodies) {
      const slot = toolheads.find((t) => t.id === body.toolheadId) ?? toolheads[0]
      const matSpec = slot ? MATERIALS[slot.material] : MATERIALS.PLA
      const color = slot ? slot.colorHex : matSpec.colorHex

      const mat = new THREE.MeshStandardMaterial({
        color,
        roughness: matSpec.roughness,
        metalness: matSpec.metalness,
        clippingPlanes: [clipPlaneRef.current],
        clipShadows: true,
        side: THREE.DoubleSide,
        wireframe,
        transparent: xray,
        opacity: xray ? 0.52 : 1.0,
      })

      const mesh = new THREE.Mesh(body.geometry, mat)
      mesh.castShadow = !xray
      mesh.receiveShadow = true
      group.add(mesh)
      meshesRef.current.push({ id: body.id, toolheadId: body.toolheadId, mesh })
    }
  }, [assembly, toolheads, wireframe, xray])

  // 3. Apply live Exploded View along the TRUE non-locking extrusion axis (zero wall clipping!)
  // Note: Three.js is Y-up (print-bed Z = Three.js Y).
  // - Split X or Z -> extrusion/slide axis is Three.js +Y (vertical lift out of pockets)
  // - Split Y      -> rotateZ(90°) puts extrusion axis on Three.js X (horizontal slide out of pockets)
  useEffect(() => {
    const heightMm = assembly?.stats.heightMm ?? 24
    const widthMm = assembly?.stats.widthMm ?? 24
    // Scale so 40% Exploded View clears the full extrusion height (~1.05x) cleanly
    const liftY = explodeFactor * Math.max(heightMm * 2.6, 32)
    const slideX = explodeFactor * Math.max(widthMm * 2.6, 32)
    const isBridgeThreeBody = params.interlockType === 'bridge' && meshesRef.current.length === 3

    for (const entry of meshesRef.current) {
      let shouldSlide = false
      if (isBridgeThreeBody) {
        // Bridge mode (T1, T3, T2): keep T1 & T2 anchored on plate; slide T3 cleanly out of both pockets
        shouldSlide = entry.id === 'body-c'
      } else {
        // Dovetail / T-Anchor (2 bodies): keep T1 anchored; slide T2 cleanly along the extrusion axis
        shouldSlide = entry.id === 'body-b'
      }

      if (!shouldSlide) {
        entry.mesh.position.set(0, 0, 0)
      } else if (splitAxis === 'Y') {
        entry.mesh.position.set(slideX, 0, 0)
      } else {
        entry.mesh.position.set(0, liftY, 0)
      }
    }

    // Clipping plane sweeps across Z (front-to-back) to reveal internal dovetail/anchor teeth
    const constant = clipPosition >= 0.99 ? 1000 : -24 + clipPosition * 48
    clipPlaneRef.current.constant = constant
  }, [explodeFactor, clipPosition, splitAxis, assembly, params.interlockType])

  if (webglUnavailable) {
    return (
      <ViewportFallback2D
        assembly={assembly}
        toolheads={toolheads}
        params={params}
        explodeFactor={explodeFactor}
      />
    )
  }

  return (
    <div
      ref={containerRef}
      className="viewport-canvas-wrap"
      aria-label="Interactive 3D Interlock Preview Viewport"
    />
  )
}
