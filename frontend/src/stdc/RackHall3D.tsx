import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Billboard, Clone, ContactShadows, Edges, Line, Merged, OrbitControls, OrthographicCamera, PerspectiveCamera, PointerLockControls, Text, useGLTF } from '@react-three/drei'
import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Group, InstancedMesh, Object3D } from 'three'
import { ACESFilmicToneMapping, Box3, Color, DoubleSide, MathUtils, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PCFShadowMap, Quaternion, Raycaster, SRGBColorSpace, Vector2, Vector3 } from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { createPremiumTwin } from './sceneLayout'
import { createOverviewDecorations, resolveOverviewSceneProfile, supportsHotAisleContainment, type GraphicsCapabilities } from './sceneDecorations'
import { getCameraRight } from './controls'
import type { ArcadeSessionState, DecorativeSceneObject, DigitalTwinObject, RoomDigitalTwin, ScenePerformanceBudget, ScenePerformanceSample, SceneQuality, TwinFilters, TwinVisualMode } from './types'
import { IncidentFlightCamera, IncidentTargetMarker, type IncidentTargetData } from './IncidentTarget'

const EMPTY_RACK_IDS:string[]=[]
const RECOMMENDATION_COLOR = '#aee5c4'
const CONFIRMED_COLOR = '#5eb989'
export const OVERVIEW_HIGH_PERFORMANCE_BUDGET: ScenePerformanceBudget = { targetFps: 60, minimumOnePercentFps: 45, maximumDrawCalls: 100, maximumInitialAssetBytes: 20 * 1024 * 1024, maximumDevicePixelRatio: 1.5 }

type ViewerMode = 'overview' | 'explore'
type RackCutawayItem = { id: string; start_u: number; u: number; category: string; watts: number; name: string }
type RackCutawayConfig = { rackId: string; rackUnits: number; items: RackCutawayItem[] }

type Props = {
  twin: RoomDigitalTwin
  mode: ViewerMode
  quality?: SceneQuality
  visualMode?: TwinVisualMode
  filters?: TwinFilters
  selected?: DigitalTwinObject | null
  allocation?: { selectedRackIds:string[]; eligibleRackIds:string[]; recommendedRackIds?:string[]; recommendedLabels?:Record<string,string>; confirmedLabels?:Record<string,string>; dimIneligible?:boolean; onToggle:(item:DigitalTwinObject)=>void; onAttempt?:(item:DigitalTwinObject,eligible:boolean,selected:boolean)=>void }
  heatmapMode?: boolean
  rackPowerMap?: Record<string, number>
  rackConfigs?: Record<string, RackCutawayConfig>
  cameraFocusRackIds?: string[]
  cameraPresetKey?: string | number
  cameraLocked?: boolean
  cameraPaused?: boolean
  cleanFocus?: boolean
  onGraphicsUnavailable?: () => void
  arcadeActive?: boolean
  arcadePaused?: boolean
  mouseSensitivity?: number
  exploreFov?: number
  headBob?: boolean
  arcadeMuted?: boolean
  reducedArcadeEffects?: boolean
  arcadeDifficulty?: 'story' | 'standard' | 'containment'
  arcadeMasterVolume?: number
  arcadeEffectsVolume?: number
  incidentData?: IncidentTargetData | null
  onIncidentArrive?: () => void
  onSelect: (item: DigitalTwinObject) => void
  onFocus?: (item: DigitalTwinObject | null) => void
  onArcadeButton?: () => void
  onArcadeStats?: (state: ArcadeSessionState) => void
}

const STATUS_COLOR: Record<string, string> = { operational: '#19b43b', available: '#3c9ee8', reserved: '#f4a600', maintenance: '#a855f7', issue: '#ef2b2d' }
const RACK_CABINET = new MeshPhysicalMaterial({ color: '#111a20', metalness: .88, roughness: .2, clearcoat: .65, clearcoatRoughness: .24 })
const RACK_SELECTED = new MeshPhysicalMaterial({ color: '#263d4b', metalness: .86, roughness: .18, clearcoat: .72, clearcoatRoughness: .2 })
const RACK_FRONT = new MeshStandardMaterial({ color: '#050b0f', metalness: .78, roughness: .34 })
const RACK_INSET = new MeshStandardMaterial({ color: '#0a141a', metalness: .65, roughness: .7 })
const RACK_SERVER = new MeshStandardMaterial({ color: '#12222b', metalness: .9, roughness: .25 })
const RACK_HANDLE = new MeshStandardMaterial({ color: '#8a969d', metalness: 1, roughness: .16 })
const RACK_LED: Record<string, MeshStandardMaterial> = Object.fromEntries(Object.entries(STATUS_COLOR).map(([status, color]) => [status, new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 3, toneMapped: false })]))
const RACK_LED_SELECTED = new MeshStandardMaterial({ color: '#45ff94', emissive: '#20e878', emissiveIntensity: 4, toneMapped: false })
const HOLO_CABINET = new MeshPhysicalMaterial({ color: '#052d38', emissive: '#063b46', emissiveIntensity: .9, metalness: .75, roughness: .24, transparent: true, opacity: .94 })
const HOLO_FRONT = new MeshStandardMaterial({ color: '#071c25', emissive: '#0a5b63', emissiveIntensity: .75, metalness: .6, roughness: .3 })
const HOLO_INSET = new MeshStandardMaterial({ color: '#021319', emissive: '#07333d', emissiveIntensity: .72, metalness: .4, roughness: .45 })

class ModelErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { console.warn('Digital-twin detail model failed; using procedural fallback.', error) }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

function detectGraphicsCapabilities(): GraphicsCapabilities {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return { deviceMemoryGb: null, logicalProcessors: null, maxTextureSize: null, webgl2: false }
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2')
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return {
    deviceMemoryGb: typeof memory === 'number' ? memory : null,
    logicalProcessors: navigator.hardwareConcurrency || null,
    maxTextureSize: context ? Number(context.getParameter(context.MAX_TEXTURE_SIZE)) : null,
    webgl2: Boolean(context),
  }
}

function matches(item: DigitalTwinObject, filters?: TwinFilters) {
  if (!filters) return true
  const query = filters.query.trim().toLowerCase()
  return (filters.pod === 'all' || item.podCode === filters.pod) &&
    (filters.customer === 'all' || (item.customer ?? 'Unassigned') === filters.customer) &&
    (filters.status === 'all' || item.status === filters.status) &&
    (!query || `${item.label} ${item.externalCode} ${item.customer ?? ''}`.toLowerCase().includes(query))
}

function LicensedRackModel({ item, selected, hovered }: { item: DigitalTwinObject; selected: boolean; hovered: boolean }) {
  const { scene } = useGLTF('/models/server-rack.glb')
  const fit = useMemo(() => {
    const bounds = new Box3().setFromObject(scene)
    const size = bounds.getSize(new Vector3())
    const center = bounds.getCenter(new Vector3())
    const scale = Math.min(item.widthM / Math.max(size.x, .001), item.heightM / Math.max(size.y, .001), item.depthM / Math.max(size.z, .001))
    return { center, scale }
  }, [item.depthM, item.heightM, item.widthM, scene])

  return <group>
    <group scale={fit.scale} position={[-fit.center.x * fit.scale, -fit.center.y * fit.scale, -fit.center.z * fit.scale]}>
      <Clone object={scene} castShadow receiveShadow />
    </group>
    <mesh position={[item.widthM * .34, .05, item.depthM / 2 + .025]} scale={[.025, item.heightM * .68, .018]}>
      <boxGeometry args={[1, 1, 1]} />
      <primitive object={selected || hovered ? RACK_LED_SELECTED : (RACK_LED[item.status] ?? RACK_LED.operational)} attach="material" />
    </mesh>
    <mesh position={[0, item.heightM / 2 + .04, 0]}>
      <cylinderGeometry args={[.052, .052, .026, 16]} />
      <primitive object={selected || hovered ? RACK_LED_SELECTED : (RACK_LED[item.status] ?? RACK_LED.operational)} attach="material" />
    </mesh>
    {(selected || hovered) && <mesh scale={[item.widthM + .045, item.heightM + .045, item.depthM + .045]}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color={selected ? '#ffd24a' : STATUS_COLOR[item.status] ?? '#19b43b'} transparent opacity={.12} depthWrite={false} />
    </mesh>}
  </group>
}

function RackModel({ item, selected, hovered, dimmed, quality, mode, holographic }: { item: DigitalTwinObject; selected: boolean; hovered: boolean; dimmed: boolean; quality: SceneQuality; mode: ViewerMode; holographic: boolean }) {
  // The licensed GLB is intentionally reserved for the inspected cabinet. Rendering it
  // 117 times costs several million triangles and hundreds of material draw calls.
  // The room therefore uses the lightweight, interaction-equivalent cabinet system;
  // Selection swaps in the high-fidelity licensed asset. Hover keeps the stable
  // procedural hit target so fast pointer movement cannot strand hover state.
  if (selected && quality !== 'performance') return <group>
    <ModelErrorBoundary fallback={<ProceduralRackModel item={item} selected={selected} hovered={hovered} quality="high" />}>
      <Suspense fallback={<ProceduralRackModel item={item} selected={selected} hovered={hovered} quality="performance" />}>
        <LicensedRackModel item={item} selected={selected} hovered={hovered} />
      </Suspense>
    </ModelErrorBoundary>
    {dimmed && <RackDimmer item={item}/>}
  </group>
  return <group>
    <ProceduralRackModel item={item} selected={selected} hovered={hovered} quality={quality} holographic={holographic} />
    {mode === 'overview' && <mesh position={[0, item.heightM / 2 + .05, 0]}><sphereGeometry args={[.035, 12, 12]} /><primitive object={selected ? RACK_LED_SELECTED : (RACK_LED[item.status] ?? RACK_LED.operational)} attach="material" /></mesh>}
    {dimmed && <RackDimmer item={item}/>}
  </group>
}

function RackDimmer({item}:{item:DigitalTwinObject}){
  return <mesh scale={[item.widthM+.035,item.heightM+.035,item.depthM+.035]}>
    <boxGeometry args={[1,1,1]}/><meshBasicMaterial color="#dce5e8" transparent opacity={.065} depthWrite={false}/>
  </mesh>
}

function ProceduralRackModel({ item, selected, hovered, quality, holographic = false }: { item: DigitalTwinObject; selected: boolean; hovered: boolean; quality: SceneQuality; holographic?: boolean }) {
  const bladeCount = quality === 'high' ? 5 : quality === 'balanced' ? 3 : 1
  return <group>
    <mesh castShadow={quality === 'high'} receiveShadow scale={[item.widthM, item.heightM, item.depthM]}><boxGeometry args={[1, 1, 1]} /><primitive object={selected || hovered ? RACK_SELECTED : holographic ? HOLO_CABINET : RACK_CABINET} attach="material" /></mesh>
    <mesh position={[0, 0, item.depthM / 2 + .011]} scale={[item.widthM * .9, item.heightM * .92, .026]}><boxGeometry args={[1, 1, 1]} /><primitive object={holographic ? HOLO_FRONT : RACK_FRONT} attach="material" /></mesh>
    <mesh position={[0, 0, item.depthM / 2 + .029]} scale={[item.widthM * .78, item.heightM * .83, .014]}><boxGeometry args={[1, 1, 1]} /><primitive object={holographic ? HOLO_INSET : RACK_INSET} attach="material" /></mesh>
    {Array.from({ length: bladeCount }, (_, index) => <mesh key={index} position={[0, -item.heightM * .25 + index * (item.heightM * .5 / Math.max(1, bladeCount - 1)), item.depthM / 2 + .04]} scale={[item.widthM * .69, quality === 'performance' ? .22 : .12, .025]}><boxGeometry args={[1, 1, 1]} /><primitive object={RACK_SERVER} attach="material" /></mesh>)}
    {quality !== 'performance' && [-1, 1].map(side => <mesh key={side} position={[side * item.widthM * .42, 0, item.depthM / 2 + .052]}><cylinderGeometry args={[.018, .018, item.heightM * .7, 8]} /><primitive object={RACK_HANDLE} attach="material" /></mesh>)}
    <mesh position={[item.widthM * .28, 0, item.depthM / 2 + .058]} scale={[.025, item.heightM * .62, .012]}><boxGeometry args={[1, 1, 1]} /><primitive object={selected ? RACK_LED_SELECTED : (RACK_LED[item.status] ?? RACK_LED.operational)} attach="material" /></mesh>
    <mesh position={[0, item.heightM / 2 + .038, 0]}><cylinderGeometry args={[.055, .055, .028, 16]} /><primitive object={selected ? RACK_LED_SELECTED : (RACK_LED[item.status] ?? RACK_LED.operational)} attach="material" /></mesh>
  </group>
}

function RackHoverHighlight({ item }: { item: DigitalTwinObject }) {
  const glow = useRef<Group>(null)
  useFrame(({ clock }) => { if (glow.current) { const pulse = 1 + (Math.sin(clock.elapsedTime * 6) + 1) * .025; glow.current.scale.set(pulse, pulse, pulse) } })
  const color = item.status === 'reserved' ? '#ffb000' : item.status === 'available' ? '#3da9ff' : item.status === 'issue' ? '#ff4242' : '#43ff83'
  return <group ref={glow}>
    <mesh scale={[item.widthM + .09, item.heightM + .09, item.depthM + .09]}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color={color} transparent opacity={.13} depthWrite={false} toneMapped={false} />
      <Edges color={color} lineWidth={2.4} />
    </mesh>
    <mesh position={[0, -item.heightM / 2 + .018, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[Math.max(item.widthM, item.depthM) * .56, Math.max(item.widthM, item.depthM) * .73, 32]} />
      <meshBasicMaterial color={color} transparent opacity={.72} depthWrite={false} toneMapped={false} />
    </mesh>
    <pointLight position={[0, 0, item.depthM * .7]} color={color} intensity={1.8} distance={2.6} />
  </group>
}

function PremiumInRowUnit({ item, dimmed }: { item: DigitalTwinObject; dimmed: boolean }) {
  const opacity = dimmed ? .22 : 1
  return <group>
    <mesh castShadow receiveShadow scale={[item.widthM, item.heightM, item.depthM]}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color="#d7e0e4" metalness={.54} roughness={.28} clearcoat={.62} transparent opacity={opacity} /></mesh>
    <mesh position={[0, 0, item.depthM / 2 + .018]} scale={[item.widthM * .82, item.heightM * .84, .025]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#1d2930" metalness={.7} roughness={.42} transparent opacity={opacity} /></mesh>
    {Array.from({ length: 10 }, (_, index) => <mesh key={index} position={[-item.widthM * .31 + (index % 2) * item.widthM * .62, -item.heightM * .34 + Math.floor(index / 2) * item.heightM * .17, item.depthM / 2 + .038]} scale={[item.widthM * .18, .018, .012]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#8ca2ab" metalness={.75} roughness={.3} transparent opacity={opacity} /></mesh>)}
    <mesh position={[0, item.heightM * .34, item.depthM / 2 + .045]} scale={[item.widthM * .45, item.heightM * .1, .015]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#0c392b" emissive="#22c475" emissiveIntensity={.55} transparent opacity={opacity} /></mesh>
  </group>
}

function PremiumPowerCabinet({ item, dimmed }: { item: DigitalTwinObject; dimmed: boolean }) {
  const opacity = dimmed ? .22 : 1
  return <group>
    <mesh castShadow receiveShadow scale={[item.widthM, item.heightM, item.depthM]}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color="#313b40" metalness={.82} roughness={.24} clearcoat={.45} transparent opacity={opacity} /></mesh>
    <mesh position={[0, 0, item.depthM / 2 + .018]} scale={[item.widthM * .88, item.heightM * .9, .024]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#11191d" metalness={.7} roughness={.45} transparent opacity={opacity} /></mesh>
    {Array.from({ length: 12 }, (_, index) => <mesh key={index} position={[-item.widthM * .3 + (index % 3) * item.widthM * .3, -item.heightM * .31 + Math.floor(index / 3) * item.heightM * .2, item.depthM / 2 + .04]}><circleGeometry args={[.035, 12]} /><meshStandardMaterial color={index % 5 === 0 ? '#ffb323' : '#d3dde0'} emissive={index % 5 === 0 ? '#ff9a00' : '#25323a'} emissiveIntensity={.7} transparent opacity={opacity} /></mesh>)}
    <mesh position={[item.widthM * .35, 0, item.depthM / 2 + .052]} scale={[.028, item.heightM * .72, .015]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#d69619" metalness={.58} roughness={.3} transparent opacity={opacity} /></mesh>
  </group>
}

function PremiumPatchFrame({ item, dimmed }: { item: DigitalTwinObject; dimmed: boolean }) {
  const opacity = dimmed ? .22 : 1
  return <group>
    <mesh castShadow receiveShadow scale={[item.widthM, item.heightM, item.depthM]}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color="#242f35" metalness={.78} roughness={.3} clearcoat={.42} transparent opacity={opacity} /></mesh>
    {Array.from({ length: 9 }, (_, index) => <group key={index} position={[0, -item.heightM * .36 + index * item.heightM * .09, item.depthM / 2 + .025]}>
      <mesh scale={[item.widthM * .77, .055, .018]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#0d171c" metalness={.66} roughness={.42} transparent opacity={opacity} /></mesh>
      {[-.26, -.13, 0, .13, .26].map((x, port) => <mesh key={port} position={[x * item.widthM, 0, .014]}><circleGeometry args={[.012, 8]} /><meshBasicMaterial color={port % 2 ? '#42d5da' : '#58d887'} transparent opacity={opacity} toneMapped={false} /></mesh>)}
    </group>)}
  </group>
}

function PremiumOperationalEquipment({ item, dimmed }: { item: DigitalTwinObject; dimmed: boolean }) {
  if (item.kind === 'inrow') return <PremiumInRowUnit item={item} dimmed={dimmed} />
  if (item.kind === 'pdpm') return <PremiumPowerCabinet item={item} dimmed={dimmed} />
  return <PremiumPatchFrame item={item} dimmed={dimmed} />
}

function Equipment({ item, selected, selectionNumber, recommended, recommendedLabel, confirmedLabel, badgeIndex = 0, hovered, dimmed, mode, quality, holographic, onSelect, onHover }: { item: DigitalTwinObject; selected: boolean; selectionNumber?:number; recommended?:boolean; recommendedLabel?:string; confirmedLabel?:string; badgeIndex?:number; hovered: boolean; dimmed: boolean; mode: ViewerMode; quality: SceneQuality; holographic: boolean; onSelect: (item: DigitalTwinObject) => void; onHover: (code: string, active: boolean) => void }) {
  const hoverOn = (event: { stopPropagation: () => void }) => { event.stopPropagation(); onHover(item.externalCode, true) }
  const hoverOff = (event: { stopPropagation: () => void }) => { event.stopPropagation(); onHover(item.externalCode, false) }
  const staggerY = (badgeIndex % 3) * 0.62
  if (item.kind === 'rack_space') {
    const ghostH = Math.max(1.85, item.heightM || 2.0)
    const accent = confirmedLabel ? CONFIRMED_COLOR : RECOMMENDATION_COLOR
    return <group position={[item.position.x, .012, item.position.z]} rotation={[0, item.rotationY, 0]} userData={{ twinItem: item }} onClick={event => { event.stopPropagation(); onSelect(item) }} onPointerOver={hoverOn} onPointerMove={hoverOn} onPointerOut={hoverOff}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[item.widthM + (recommended || selected ? .14 : 0), item.depthM + (recommended || selected ? .14 : 0)]} /><meshBasicMaterial color={recommended || selected ? accent : '#dcefff'} transparent opacity={recommended || selected ? .92 : dimmed ? .16 : .82} toneMapped={!(recommended || selected)} /></mesh>
      {(recommended || selected) && <>
        <mesh position={[0, ghostH / 2, 0]} scale={[item.widthM, ghostH, item.depthM]}>
          <boxGeometry args={[1, 1, 1]} />
          <meshBasicMaterial color={accent} transparent opacity={selected ? .28 : .2} depthWrite={false} toneMapped={false} />
          <Edges color={accent} lineWidth={2.6} />
        </mesh>
        <mesh position={[0, .028, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[Math.max(item.widthM, item.depthM) * .64, Math.max(item.widthM, item.depthM) * .8, 36]} />
          <meshBasicMaterial color={accent} transparent opacity={.85} depthWrite={false} toneMapped={false} />
        </mesh>
        <SuggestedBadge label={confirmedLabel || recommendedLabel || 'Selected'} sublabel={item.externalCode} y={ghostH + .55 + staggerY} color={accent} />
      </>}
      {hovered && !recommended && !selected && <RackLabel item={item} mode={mode} selectionNumber={selectionNumber}/>}
    </group>
  }
  if (item.kind !== 'rack') {
    const equipmentColor = item.kind === 'inrow' ? '#126c83' : item.kind === 'pdpm' ? '#ad7200' : '#526675'
    return <group position={[item.position.x, item.heightM / 2, item.position.z]} rotation={[0, item.rotationY, 0]} userData={{ twinItem: item }}>
      {mode === 'overview' && !holographic && quality !== 'performance' ? <PremiumOperationalEquipment item={item} dimmed={dimmed} /> : <>
        <mesh castShadow receiveShadow scale={[item.widthM, item.heightM, item.depthM]}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color={equipmentColor} metalness={.78} roughness={.24} clearcoat={.5} transparent opacity={dimmed ? .2 : 1} /></mesh>
        <mesh position={[0, 0, item.depthM / 2 + .012]} scale={[item.widthM * .72, item.heightM * .68, .025]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#0a151b" emissive={item.kind === 'inrow' ? '#0d9c61' : '#d58a00'} emissiveIntensity={.42} /></mesh>
        {Array.from({ length: 8 }, (_, index) => <mesh key={index} position={[(index % 2 ? 1 : -1) * item.widthM * .2, -.45 + Math.floor(index / 2) * .28, item.depthM / 2 + .032]}><circleGeometry args={[.04, 16]} /><meshStandardMaterial color="#101b20" metalness={.65} roughness={.55} /></mesh>)}
      </>}
    </group>
  }
  return <group position={[item.position.x, item.heightM / 2, item.position.z]} rotation={[0, item.rotationY, 0]} userData={{ twinItem: item }} onClick={event => { event.stopPropagation(); onSelect(item) }} onPointerOver={hoverOn} onPointerMove={hoverOn} onPointerOut={hoverOff}>
    <RackModel item={item} selected={selected} hovered={hovered} dimmed={dimmed} quality={quality} mode={mode} holographic={holographic} />
    {hovered && !selected && <RackHoverHighlight item={item}/>}
    {recommended && !selected && <RecommendationPulse item={item} label={recommendedLabel} staggerY={staggerY}/>}
    {selected && <FocusPulse item={item}/>}
    {selected && confirmedLabel && <SuggestedBadge label={confirmedLabel} sublabel={`CONFIRMED · ${item.externalCode}`} y={item.heightM / 2 + .78 + staggerY} color={CONFIRMED_COLOR} />}
    {(hovered || (selected && !confirmedLabel)) && <RackLabel item={item} mode={mode} selectionNumber={selectionNumber}/>}
  </group>
}

function SuggestedBadge({ label, sublabel, y, color }: { label: string; sublabel?: string; y: number; color: string }) {
  const width = Math.max(1.5, Math.min(2.45, Math.max(label.length, (sublabel?.length || 0) * .72) * .1 + .38))
  return <Billboard position={[0, y, 0]}>
    <mesh position={[0, 0, -.025]} scale={[width, .5, .03]} renderOrder={12}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color="#071f18" transparent opacity={.96} depthTest={false} />
      <Edges color={color} lineWidth={2} />
    </mesh>
    <Text position={[0, .085, .015]} renderOrder={13} fontSize={.14} color={color} anchorX="center" anchorY="middle" maxWidth={width - .18} material-depthTest={false}>{label}</Text>
    {sublabel && <Text position={[0, -.105, .015]} renderOrder={13} fontSize={.095} color="#e2f7f0" anchorX="center" anchorY="middle" maxWidth={width - .18} material-depthTest={false}>{sublabel}</Text>}
  </Billboard>
}

function RackLabel({ item, mode, selectionNumber }: { item: DigitalTwinObject; mode: ViewerMode; selectionNumber?:number }) {
  const title=selectionNumber?`SELECTED ${selectionNumber} · ${item.label}`:item.label
  const subtitle=item.customer??item.status.toUpperCase()
  return <Billboard position={[0, item.heightM / 2 + .5, 0]}>
    <mesh position={[0,0,-.025]} scale={[Math.max(1.35,Math.min(2.25,title.length*.105)),.56,.045]}><boxGeometry args={[1,1,1]}/><meshPhysicalMaterial color="#082b22" metalness={.45} roughness={.28} transparent opacity={.96}/></mesh>
    <mesh position={[-Math.max(.5,Math.min(.94,title.length*.047)),.095,.012]}><circleGeometry args={[.055,16]}/><meshBasicMaterial color="#35ed85" toneMapped={false}/></mesh>
    <Text position={[.06,.105,.015]} fontSize={mode === 'explore' ? .14 : .17} color="#f4fffa" anchorX="center" anchorY="middle" maxWidth={2.15}>{title}</Text>
    <Text position={[0,-.13,.015]} fontSize={mode === 'explore' ? .1 : .115} color="#65e9a5" anchorX="center" anchorY="middle" maxWidth={2.15}>{subtitle}</Text>
  </Billboard>
}

function heatColor(kw: number): Color {
  if (kw >= 8) return new Color('#ef4444')
  if (kw >= 6) return new Color('#f59e0b')
  if (kw >= 3) return new Color('#22c55e')
  return new Color('#38bdf8')
}

const CUTAWAY_COLORS: Record<string, string> = {
  compute: '#2dd4bf',
  storage: '#818cf8',
  accelerator: '#f59e0b',
  network: '#38bdf8',
  ups: '#f87171',
  power: '#fb923c',
}

function RackCutawayStack({ item, config }: { item: DigitalTwinObject; config: RackCutawayConfig }) {
  const usableH = item.heightM * 0.88
  const rackUnits = Math.max(1, config.rackUnits || 42)
  const unitH = usableH / rackUnits
  const baseY = -usableH / 2
  const frontZ = item.depthM / 2 + 0.045
  return <group name="rack-cutaway-stack">
    <mesh position={[0, 0, frontZ - 0.015]} scale={[item.widthM * 0.92, usableH + 0.04, 0.02]}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color="#0b1214" transparent opacity={0.92} />
      <Edges color="#91c7a8" lineWidth={1.6} />
    </mesh>
    {config.items.map(part => {
      if (!part.start_u || !part.u) return null
      const h = Math.max(unitH * part.u * 0.86, 0.028)
      const y = baseY + (part.start_u - 1 + part.u / 2) * unitH
      const color = CUTAWAY_COLORS[part.category] || '#94a3b8'
      return <group key={part.id} position={[0, y, frontZ]}>
        <mesh scale={[item.widthM * 0.82, h, 0.022]}>
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial color="#182226" emissive={color} emissiveIntensity={0.45} metalness={0.5} roughness={0.35} />
        </mesh>
        <mesh position={[item.widthM * 0.34, 0, 0.014]}>
          <boxGeometry args={[0.028, h * 0.55, 0.01]} />
          <meshBasicMaterial color={color} toneMapped={false} />
        </mesh>
      </group>
    })}
  </group>
}

function RackFleetOverlays({ racks, filters, selected, allocation, hoveredCode, cleanFocus = false, heatmapMode = false, rackPowerMap = {} }: { racks: DigitalTwinObject[]; filters?: TwinFilters; selected?: DigitalTwinObject | null; allocation?: Props['allocation']; hoveredCode: string | null; cleanFocus?: boolean; heatmapMode?: boolean; rackPowerMap?: Record<string, number> }) {
  const bars = useRef<InstancedMesh>(null)
  const beacons = useRef<InstancedMesh>(null)
  const dimmers = useRef<InstancedMesh>(null)
  const statusColors = useMemo(() => Object.fromEntries(Object.entries(STATUS_COLOR).map(([status, value]) => [status, new Color(value)])), [])
  const mutedColor = useMemo(() => new Color('#2e3c42'), [])
  useLayoutEffect(() => {
    if (!bars.current || !beacons.current || !dimmers.current) return
    const matrix = new Matrix4(), rotation = new Quaternion(), position = new Vector3(), scale = new Vector3(), offset = new Vector3()
    const up = new Vector3(0, 1, 0)
    racks.forEach((item, index) => {
      const allocationSelected = Boolean(item.rackId && allocation?.selectedRackIds.includes(item.rackId))
      const allocationRecommended = Boolean(item.rackId && allocation?.recommendedRackIds?.includes(item.rackId))
      const allocationEligible = Boolean(item.rackId && allocation?.eligibleRackIds.includes(item.rackId))
      const itemSelected = allocationSelected || selected?.externalCode === item.externalCode
      const highlighted = itemSelected || allocationRecommended
      const hovered = hoveredCode === item.externalCode
      const dimmed = !heatmapMode && (!matches(item, filters) || (cleanFocus && !highlighted && !hovered) || (allocation ? (allocation.dimIneligible !== false && !allocationEligible && !allocationSelected) : Boolean(selected && !itemSelected)))
      const kw = rackPowerMap[item.externalCode] ?? (item.status === 'operational' ? 4.2 : item.status === 'reserved' ? 5.0 : 0.8)
      const color = heatmapMode
        ? heatColor(kw)
        : allocationSelected
          ? new Color('#38bdf8')
          : allocationRecommended || hovered
            ? new Color('#25f59c')
            : cleanFocus
              ? mutedColor
              : (statusColors[item.status] ?? statusColors.operational)
      rotation.setFromAxisAngle(up, item.rotationY)
      offset.set(item.widthM * .34, 0, item.depthM / 2 + .028).applyQuaternion(rotation)
      position.set(item.position.x + offset.x, item.heightM / 2, item.position.z + offset.z)
      scale.set(heatmapMode ? .045 : .025, item.heightM * (heatmapMode ? .86 : .68), heatmapMode ? .024 : .018)
      matrix.compose(position, rotation, scale)
      bars.current!.setMatrixAt(index, matrix)
      bars.current!.setColorAt(index, color)

      position.set(item.position.x, item.heightM + (heatmapMode ? Math.min(0.65, 0.08 + kw * 0.05) : .04), item.position.z)
      scale.set(
        heatmapMode ? Math.max(1.2, item.widthM * 8.5) : (cleanFocus && !highlighted && !hovered ? .001 : 1),
        heatmapMode ? Math.max(0.8, kw * 1.4) : (cleanFocus && !highlighted && !hovered ? .001 : 1),
        heatmapMode ? Math.max(1.2, item.depthM * 8.5) : (cleanFocus && !highlighted && !hovered ? .001 : 1),
      )
      matrix.compose(position, rotation, scale)
      beacons.current!.setMatrixAt(index, matrix)
      beacons.current!.setColorAt(index, color)

      position.set(item.position.x, item.heightM / 2, item.position.z)
      scale.set(dimmed ? item.widthM + .035 : 0, dimmed ? item.heightM + .035 : 0, dimmed ? item.depthM + .035 : 0)
      matrix.compose(position, rotation, scale)
      dimmers.current!.setMatrixAt(index, matrix)
    })
    for (const mesh of [bars.current, beacons.current, dimmers.current]) {
      mesh.instanceMatrix.needsUpdate = true
      if(mesh.instanceColor)mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
    }
  }, [allocation, cleanFocus, filters, heatmapMode, hoveredCode, mutedColor, rackPowerMap, racks, selected, statusColors])
  if (racks.length === 0) return null
  return <group key={`${racks.length}-${heatmapMode ? 'heat' : 'std'}`} name="rack-fleet-overlays">
    <instancedMesh ref={bars} args={[undefined, undefined, racks.length]} renderOrder={3}><boxGeometry args={[1, 1, 1]} /><meshBasicMaterial vertexColors toneMapped={false} /></instancedMesh>
    <instancedMesh ref={beacons} args={[undefined, undefined, racks.length]} renderOrder={heatmapMode ? 5 : 3}><cylinderGeometry args={[.052, .052, .026, 12]} /><meshBasicMaterial vertexColors toneMapped={false} transparent={heatmapMode} opacity={heatmapMode ? 0.58 : 1} depthWrite={!heatmapMode} /></instancedMesh>
    <instancedMesh ref={dimmers} args={[undefined, undefined, racks.length]} renderOrder={2}><boxGeometry args={[1, 1, 1]} /><meshBasicMaterial color={cleanFocus ? '#dde6e8' : '#dce5e8'} transparent opacity={cleanFocus ? .26 : .065} depthWrite={false} /></instancedMesh>
  </group>
}

function DetailedRackFleet({ twin, filters, selected, allocation, hoveredCode, cleanFocus = false, heatmapMode = false, rackPowerMap = {}, rackConfigs = {}, onSelect, onHover }: { twin: RoomDigitalTwin; filters?: TwinFilters; selected?: DigitalTwinObject | null; allocation?: Props['allocation']; hoveredCode: string | null; cleanFocus?: boolean; heatmapMode?: boolean; rackPowerMap?: Record<string, number>; rackConfigs?: Record<string, RackCutawayConfig>; onSelect: (item: DigitalTwinObject) => void; onHover: (code: string, active: boolean) => void }) {
  const { scene } = useGLTF('/models/server-rack.glb')
  const asset = useMemo(() => {
    scene.updateMatrixWorld(true)
    const bounds = new Box3().setFromObject(scene)
    const size = bounds.getSize(new Vector3())
    const center = bounds.getCenter(new Vector3())
    const meshes: Mesh[] = []
    const transforms: Array<{ position: Vector3; quaternion: Quaternion; scale: Vector3 }> = []
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return
      const position = new Vector3(), quaternion = new Quaternion(), scale = new Vector3()
      object.updateWorldMatrix(true, false)
      object.matrixWorld.decompose(position, quaternion, scale)
      meshes.push(object)
      transforms.push({ position, quaternion, scale })
    })
    return { meshes, transforms, size, center }
  }, [scene])
  const racks = useMemo(() => twin.objects.filter(item => item.kind === 'rack'), [twin.objects])

  return <><Merged key={racks.length} meshes={asset.meshes} limit={Math.max(1, racks.length)} frames={1} castShadow receiveShadow>
    {(...instances) => <>{racks.map(item => {
      const allocationSelected = Boolean(item.rackId && allocation?.selectedRackIds.includes(item.rackId))
      const allocationEligible = Boolean(item.rackId && allocation?.eligibleRackIds.includes(item.rackId))
      const selectionNumber = item.rackId ? allocation?.selectedRackIds.indexOf(item.rackId) ?? -1 : -1
      const recommended = Boolean(item.rackId && allocation?.recommendedRackIds?.includes(item.rackId))
      const recommendedIdx = item.rackId ? (allocation?.recommendedRackIds?.indexOf(item.rackId) ?? -1) : -1
      const staggerY = recommendedIdx >= 0 ? (recommendedIdx % 3) * 0.62 : 0
      const recommendedLabel = item.rackId ? allocation?.recommendedLabels?.[item.rackId] : undefined
      const confirmedLabel = item.rackId ? allocation?.confirmedLabels?.[item.rackId] : undefined
      const itemSelected = allocationSelected || selected?.externalCode === item.externalCode
      const hovered = hoveredCode === item.externalCode
      const fit = Math.min(item.widthM / Math.max(asset.size.x, .001), item.heightM / Math.max(asset.size.y, .001), item.depthM / Math.max(asset.size.z, .001))
      const choose = (clicked: DigitalTwinObject) => {
        if (!allocation) return onSelect(clicked)
        allocation.onAttempt?.(clicked, allocationEligible, allocationSelected)
        if (clicked.rackId && (allocationEligible || allocationSelected)) allocation.onToggle(clicked)
      }
      return <group key={item.externalCode} position={[item.position.x, item.heightM / 2, item.position.z]} rotation={[0, item.rotationY, 0]} userData={{ twinItem: item }} onClick={event => { event.stopPropagation(); choose(item) }} onPointerOver={event => { event.stopPropagation(); onHover(item.externalCode, true) }} onPointerMove={event => { event.stopPropagation(); onHover(item.externalCode, true) }} onPointerOut={event => { event.stopPropagation(); onHover(item.externalCode, false) }}>
        <group scale={fit} position={[-asset.center.x * fit, -asset.center.y * fit, -asset.center.z * fit]}>
          {instances.map((RackInstance, index) => {
            const transform = asset.transforms[index]
            return <RackInstance key={index} position={transform.position} quaternion={transform.quaternion} scale={transform.scale} />
          })}
        </group>
        {itemSelected && <mesh scale={[item.widthM + .09, item.heightM + .09, item.depthM + .09]}>
          <boxGeometry args={[1,1,1]}/><meshBasicMaterial color={confirmedLabel ? '#38bdf8' : '#28f083'} transparent opacity={.12} depthWrite={false} toneMapped={false}/><Edges color={confirmedLabel ? '#38bdf8' : '#25ef80'} lineWidth={3}/>
        </mesh>}
        {hovered && !itemSelected && <RackHoverHighlight item={item} />}
        {recommended && !itemSelected && <RecommendationPulse item={item} label={recommendedLabel} staggerY={staggerY} />}
        {itemSelected && <FocusPulse item={item} />}
        {itemSelected && confirmedLabel && <SuggestedBadge label={confirmedLabel} sublabel={`CONFIRMED · ${item.externalCode}`} y={item.heightM / 2 + .78 + staggerY} color="#38bdf8" />}
        {selected?.externalCode === item.externalCode && rackConfigs[item.externalCode] && <RackCutawayStack item={item} config={rackConfigs[item.externalCode]} />}
        {(hovered || (itemSelected && !confirmedLabel)) && <RackLabel item={item} mode="overview" selectionNumber={selectionNumber >= 0 ? selectionNumber + 1 : undefined} />}
      </group>
    })}</>}
  </Merged><RackFleetOverlays racks={racks} filters={filters} selected={selected} allocation={allocation} hoveredCode={hoveredCode} cleanFocus={cleanFocus} heatmapMode={heatmapMode} rackPowerMap={rackPowerMap}/></>
}

function RecommendationPulse({item, label, staggerY = 0}:{item:DigitalTwinObject; label?:string; staggerY?:number}){
  return <group>
    <mesh scale={[item.widthM + .1, item.heightM + .1, item.depthM + .1]}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color={RECOMMENDATION_COLOR} transparent opacity={.14} depthWrite={false} toneMapped={false} />
      <Edges color={RECOMMENDATION_COLOR} lineWidth={2.8} />
    </mesh>
    <mesh position={[0, -item.heightM / 2 + .022, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[Math.max(item.widthM, item.depthM) * .64, Math.max(item.widthM, item.depthM) * .8, 36]} />
      <meshBasicMaterial color={RECOMMENDATION_COLOR} transparent opacity={.9} depthWrite={false} toneMapped={false} />
    </mesh>
    <SuggestedBadge label={label || 'Suggested'} sublabel={item.externalCode} y={item.heightM / 2 + .78 + staggerY} color={RECOMMENDATION_COLOR} />
  </group>
}

function Wall({ position, size, premium = false }: { position: [number, number, number]; size: [number, number, number]; premium?: boolean }) {
  return <group position={position}>
    <mesh receiveShadow castShadow scale={size}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color={premium ? '#cbd3d6' : '#d9e0e3'} roughness={premium ? .68 : .72} metalness={premium ? .08 : .08} clearcoat={premium ? .08 : 0} /></mesh>
    {premium && <mesh position={[0, -size[1] / 2 + .12, size[2] > size[0] ? -.11 : .11]} scale={[Math.max(.14, size[0] * .98), .16, Math.max(.14, size[2] * .98)]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#8b969a" metalness={.54} roughness={.35} /></mesh>}
  </group>
}

function RaisedFloor({ width, depth, holographic, quality }: { width: number; depth: number; holographic: boolean; quality: SceneQuality }) {
  const size = Math.max(width, depth)
  return <group>
    <mesh receiveShadow position={[0, -.11, 0]} scale={[width + .72, .22, depth + .72]}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color={holographic ? '#04151d' : '#aeb8bc'} metalness={holographic ? .48 : .12} roughness={.62} clearcoat={quality === 'high' ? .1 : .06} /></mesh>
    <mesh receiveShadow rotation={[-Math.PI / 2, 0, 0]} position={[0, .006, 0]}><planeGeometry args={[width, depth]} /><meshPhysicalMaterial color={holographic ? '#061d28' : '#cfd7da'} emissive={holographic ? '#052536' : '#000000'} emissiveIntensity={holographic ? .7 : 0} metalness={holographic ? .45 : .08} roughness={quality === 'high' ? .58 : .64} clearcoat={quality === 'high' ? .12 : .06} clearcoatRoughness={.7} /></mesh>
    <gridHelper args={[size, Math.max(12, Math.round(size / .6)), new Color(holographic ? '#19a98e' : '#89969b'), new Color(holographic ? '#0b554b' : '#b4bec1')]} position={[0, .012, 0]} scale={[width / size, 1, depth / size]} />
  </group>
}

type BoxInstanceTransform = { position: [number, number, number]; scale: [number, number, number]; rotationY?: number }

function InstancedBoxes({ instances, color, metalness, roughness, castShadow = false, receiveShadow = false, name }: { instances: BoxInstanceTransform[]; color: string; metalness: number; roughness: number; castShadow?: boolean; receiveShadow?: boolean; name?: string }) {
  const mesh = useRef<InstancedMesh>(null)
  useLayoutEffect(() => {
    if (!mesh.current) return
    const matrix = new Matrix4(), position = new Vector3(), rotation = new Quaternion(), scale = new Vector3(), up = new Vector3(0, 1, 0)
    instances.forEach((instance, index) => {
      position.fromArray(instance.position)
      rotation.setFromAxisAngle(up, instance.rotationY ?? 0)
      scale.fromArray(instance.scale)
      matrix.compose(position, rotation, scale)
      mesh.current!.setMatrixAt(index, matrix)
    })
    mesh.current.instanceMatrix.needsUpdate = true
    mesh.current.computeBoundingSphere()
  }, [instances])
  if (!instances.length) return null
  return <instancedMesh key={instances.length} ref={mesh} args={[undefined, undefined, instances.length]} castShadow={castShadow} receiveShadow={receiveShadow} name={name}>
    <boxGeometry args={[1, 1, 1]} />
    <meshStandardMaterial color={color} metalness={metalness} roughness={roughness} />
  </instancedMesh>
}

function CoolingUnit({ object, cleanFocus = false }: { object: DecorativeSceneObject; cleanFocus?: boolean }) {
  const { scale } = object
  const grilleSlats = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: 13 }, (_, index) => ({ position: [-scale.x * .41 + index * scale.x * .068, scale.y * .26, scale.z / 2 + .016], scale: [.018, scale.y * .38, .015] })), [scale.x, scale.y, scale.z])
  return <group position={[object.position.x, 0, object.position.z]} rotation={[0, object.rotationY, 0]}>
    <mesh castShadow receiveShadow position={[0, scale.y / 2, 0]} scale={[scale.x, scale.y, scale.z]}><boxGeometry args={[1, 1, 1]} /><meshPhysicalMaterial color="#aeb8bc" metalness={.72} roughness={.23} clearcoat={.58} /></mesh>
    <mesh position={[0, .08, 0]} scale={[scale.x * 1.04, .16, scale.z * 1.04]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#39464b" metalness={.78} roughness={.28} /></mesh>
    <mesh position={[0, scale.y * .51, 0]} scale={[scale.x * .94, .075, scale.z * .92]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#5c686d" metalness={.8} roughness={.22} /></mesh>
    {[-.32, 0, .32].map(x => <group key={x} position={[x * scale.x, scale.y + .055, 0]} rotation={[-Math.PI / 2, 0, 0]}><mesh><cylinderGeometry args={[scale.z * .22, scale.z * .22, .055, 28]} /><meshStandardMaterial color="#172126" metalness={.82} roughness={.24} /></mesh><mesh position={[0,.005,0]}><torusGeometry args={[scale.z*.15,.018,8,24]}/><meshStandardMaterial color="#7c888d" metalness={.88} roughness={.21}/></mesh>{[0, Math.PI / 3, Math.PI * 2 / 3].map(angle => <mesh key={angle} rotation={[0, 0, angle]} scale={[scale.z * .3, .026, .028]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#637075" metalness={.82} roughness={.25} /></mesh>)}</group>)}
    {[-.25,.25].map(x=><mesh key={x} position={[x*scale.x,scale.y*.48,scale.z/2+.012]} scale={[.018,scale.y*.82,.018]}><boxGeometry args={[1,1,1]}/><meshStandardMaterial color="#7c878b" metalness={.8} roughness={.27}/></mesh>)}
    <InstancedBoxes instances={grilleSlats} color="#56646a" metalness={.7} roughness={.32} name="cooling-grille-slats" />
    <mesh position={[0, scale.y * .37, scale.z / 2 + .027]} scale={[scale.x * .78, .032, .018]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#1b9c61" emissive="#22ba71" emissiveIntensity={cleanFocus ? .2 : .8} toneMapped={cleanFocus} /></mesh>
    {!cleanFocus && <Billboard position={[0, scale.y + .62, .04]} follow lockX={false} lockY={false} lockZ={false}>
      <mesh position={[0,0,-.025]} scale={[1.72,.56,.05]}><boxGeometry args={[1,1,1]}/><meshPhysicalMaterial color="#102a24" metalness={.44} roughness={.3} transparent opacity={.94}/></mesh>
      <Text position={[0,.09,.01]} fontSize={.17} color="#f4fffa" anchorX="center" anchorY="middle">MECHANICAL COOLING</Text>
      <Text position={[0,-.13,.01]} fontSize={.115} color="#58dfa1" anchorX="center" anchorY="middle">ILLUSTRATIVE POSITION</Text>
    </Billboard>}
  </group>
}

function SafetyFence({ object }: { object: DecorativeSceneObject }) {
  const { scale } = object
  const verticals = useMemo<BoxInstanceTransform[]>(() => [
    ...[-1, 0, 1].map(column => ({ position: [column * scale.x / 2, scale.y / 2, 0] as [number, number, number], scale: [.055, scale.y, .055] as [number, number, number] })),
    ...Array.from({ length: 9 }, (_, index) => ({ position: [-scale.x / 2 + (index + .5) * scale.x / 9, scale.y / 2, 0] as [number, number, number], scale: [.014, scale.y, .025] as [number, number, number] })),
  ], [scale.x, scale.y])
  const horizontals = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: 11 }, (_, index) => ({ position: [0, .1 + index * (scale.y - .18) / 10, 0], scale: [scale.x, .014, .025] })), [scale.x, scale.y])
  return <group position={[object.position.x, 0, object.position.z]} rotation={[0, object.rotationY, 0]}>
    <InstancedBoxes instances={verticals} color="#303a3f" metalness={.74} roughness={.32} name="fence-verticals" />
    <InstancedBoxes instances={horizontals} color="#303a3f" metalness={.72} roughness={.34} name="fence-horizontals" />
  </group>
}

function FireSuppressionBank({ object }: { object: DecorativeSceneObject }) {
  return <group position={[object.position.x, 0, object.position.z]} rotation={[0, object.rotationY, 0]}>
    {[-.22, 0, .22].map((x, index) => <group key={x} position={[x, .46, 0]}><mesh castShadow><cylinderGeometry args={[.12, .14, .78, 20]} /><meshPhysicalMaterial color="#bf241f" metalness={.62} roughness={.3} clearcoat={.48} /></mesh><mesh position={[0, .43, 0]}><cylinderGeometry args={[.055, .055, .1, 12]} /><meshStandardMaterial color="#41494c" metalness={.82} roughness={.25} /></mesh><mesh position={[0, .22, .125]} rotation={[0, 0, -.35 + index * .35]}><torusGeometry args={[.07, .012, 8, 20]} /><meshStandardMaterial color="#ebd8b8" /></mesh></group>)}
  </group>
}

function CableTray({ object }: { object: DecorativeSceneObject }) {
  const { scale } = object
  const crossbars = Math.max(4, Math.floor(scale.x / .8))
  const rails = useMemo<BoxInstanceTransform[]>(() => [-1, 1].map(side => ({ position: [0, 0, side * scale.z * .42], scale: [scale.x, .065, .055] })), [scale.x, scale.z])
  const rungs = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: crossbars }, (_, index) => ({ position: [-scale.x / 2 + (index + .5) * scale.x / crossbars, -.015, 0], scale: [.04, .04, scale.z * .84] })), [crossbars, scale.x, scale.z])
  return <group position={[object.position.x, object.position.y, object.position.z]}>
    <InstancedBoxes instances={rails} color="#647176" metalness={.86} roughness={.22} name="cable-tray-rails" />
    <InstancedBoxes instances={rungs} color="#899398" metalness={.82} roughness={.24} name="cable-tray-rungs" />
    {[-.12, .12].map(offset => <mesh key={offset} position={[0, .06, offset]} scale={[scale.x * .94, .035, .035]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color={offset < 0 ? '#b99826' : '#3e788a'} metalness={.55} roughness={.36} /></mesh>)}
  </group>
}

function ContainmentDoor({ x, aisleWidth, height, outward }: { x: number; aisleWidth: number; height: number; outward: -1 | 1 }) {
  const panelWidth = Math.max(.5, aisleWidth / 2 - .06)
  const glassColor = '#b9e5e7'
  const frameColor = '#34484e'
  return <group position={[x, 0, 0]} name="illustrative-containment-door">
    {[-1, 1].map(side => <group key={side}>
      <mesh position={[0, height / 2, side * aisleWidth / 4]} scale={[.045, height - .12, panelWidth]} castShadow>
        <boxGeometry args={[1, 1, 1]} />
        <meshPhysicalMaterial color={glassColor} transparent opacity={.19} roughness={.2} metalness={0} clearcoat={.08} clearcoatRoughness={.7} depthWrite={false} side={DoubleSide} />
      </mesh>
      <mesh position={[outward * .052, height * .48, side * .09]} scale={[.025, .38, .035]}>
        <boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#829398" metalness={.9} roughness={.2} />
      </mesh>
    </group>)}
    {[-1, 0, 1].map(post => <mesh key={post} position={[0, height / 2, post * aisleWidth / 2]} scale={[.075, height, .075]} castShadow><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color={frameColor} metalness={.72} roughness={.27} /></mesh>)}
    <mesh position={[0, height, 0]} scale={[.075, .09, aisleWidth + .08]} castShadow><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color={frameColor} metalness={.72} roughness={.27} /></mesh>
    <mesh position={[0, .06, 0]} scale={[.09, .12, aisleWidth + .08]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#718086" metalness={.76} roughness={.3} /></mesh>
  </group>
}

function HotAisleContainment({ twin, cleanFocus = false }: { twin: RoomDigitalTwin; cleanFocus?: boolean }) {
  const enclosures = useMemo(() => twin.pods.flatMap(pod => {
    const upper = pod.rows.upper.filter(item => item.kind !== 'rack_space')
    const lower = pod.rows.lower.filter(item => item.kind !== 'rack_space')
    const items = [...upper, ...lower]
    if (!upper.length || !lower.length || !items.length) return []
    const minX = Math.min(...items.map(item => item.position.x - item.widthM / 2))
    const maxX = Math.max(...items.map(item => item.position.x + item.widthM / 2))
    const upperZ = upper.reduce((sum, item) => sum + item.position.z, 0) / upper.length
    const lowerZ = lower.reduce((sum, item) => sum + item.position.z, 0) / lower.length
    const centerZ = (upperZ + lowerZ) / 2
    const rackHeight = Math.max(...items.map(item => item.heightM))
    return [{ code: pod.code, minX, maxX, centerZ, rackHeight, aisleWidth: twin.calibration.centralAisleM }]
  }), [twin])
  return <group name="illustrative-hot-aisle-containment" userData={{ verified: false, interactive: false }}>
    {enclosures.map(enclosure => {
      const length = enclosure.maxX - enclosure.minX
      const centerX = (enclosure.minX + enclosure.maxX) / 2
      const roofY = enclosure.rackHeight + .13
      const doorHeight = enclosure.rackHeight + .08
      const bayCount = Math.max(3, Math.ceil(length / 1.45))
      const roofFrames: BoxInstanceTransform[] = Array.from({ length: bayCount + 1 }, (_, index) => ({ position: [enclosure.minX + index * length / bayCount, roofY + .025, 0], scale: [.065, .08, enclosure.aisleWidth + .16] }))
      return <group key={enclosure.code} position={[0, 0, enclosure.centerZ]}>
        <mesh position={[centerX, roofY, 0]} scale={[length + .16, .045, enclosure.aisleWidth + .14]} receiveShadow>
          <boxGeometry args={[1, 1, 1]} />
          <meshPhysicalMaterial color="#bde9ea" transparent opacity={.2} roughness={.24} metalness={0} clearcoat={.06} clearcoatRoughness={.75} depthWrite={false} side={DoubleSide} />
        </mesh>
        {[-1, 1].map(side => <mesh key={side} position={[centerX, roofY + .02, side * enclosure.aisleWidth / 2]} scale={[length + .22, .075, .075]} castShadow><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#35494f" metalness={.72} roughness={.27} /></mesh>)}
        <InstancedBoxes instances={roofFrames} color="#53676d" metalness={.68} roughness={.3} castShadow name="containment-roof-frames" />
        <ContainmentDoor x={enclosure.minX - .08} aisleWidth={enclosure.aisleWidth} height={doorHeight} outward={-1} />
        <ContainmentDoor x={enclosure.maxX + .08} aisleWidth={enclosure.aisleWidth} height={doorHeight} outward={1} />
        <mesh position={[centerX, .018, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[length, enclosure.aisleWidth * .82]} />
          <meshBasicMaterial color="#e9a33b" transparent opacity={.055} depthWrite={false} />
        </mesh>
        {!cleanFocus && <Text rotation={[-Math.PI / 2, 0, 0]} position={[centerX, .026, 0]} fontSize={.17} color="#80561e" anchorX="center" anchorY="middle">HOT AISLE · {enclosure.code}</Text>}
      </group>
    })}
  </group>
}

function PerimeterInfrastructure({ width, depth, height }: { width: number; depth: number; height: number }) {
  const backSections=Math.max(5,Math.floor(width/2.7))
  const sideSections=Math.max(5,Math.floor(depth/2.7))
  const backPanels = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: backSections }, (_, index) => ({ position: [-width / 2 + (index + .5) * width / backSections, height * .53, -depth / 2 + .12], scale: [width / backSections - .08, height * .72, .045] })), [backSections, depth, height, width])
  const backSeams = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: backSections }, (_, index) => ({ position: [-width / 2 + (index + .5) * width / backSections, height * .53, -depth / 2 + .155], scale: [width / backSections - .16, .025, .025] })), [backSections, depth, height, width])
  const sidePanels = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: sideSections }, (_, index) => ({ position: [-width / 2 + .12, height * .53, -depth / 2 + (index + .5) * depth / sideSections], scale: [depth / sideSections - .08, height * .72, .045], rotationY: Math.PI / 2 })), [depth, height, sideSections, width])
  const sideSeams = useMemo<BoxInstanceTransform[]>(() => Array.from({ length: sideSections }, (_, index) => ({ position: [-width / 2 + .155, height * .53, -depth / 2 + (index + .5) * depth / sideSections], scale: [depth / sideSections - .16, .025, .025], rotationY: Math.PI / 2 })), [depth, height, sideSections, width])
  return <group name="illustrative-perimeter-infrastructure" userData={{verified:false,interactive:false}}>
    <InstancedBoxes instances={backPanels} color="#c4cbcd" metalness={.35} roughness={.42} name="back-wall-panels" />
    <InstancedBoxes instances={backSeams} color="#7d888c" metalness={.75} roughness={.25} name="back-wall-seams" />
    <InstancedBoxes instances={sidePanels} color="#c4cbcd" metalness={.35} roughness={.42} name="side-wall-panels" />
    <InstancedBoxes instances={sideSeams} color="#7d888c" metalness={.75} roughness={.25} name="side-wall-seams" />
    {[-.16,.02,.2].map((offset,index)=><mesh key={`pipe-back-${offset}`} position={[0,height*(.73+offset*.14),-depth/2+.22+index*.08]} scale={[width*.9,.055,.055]}><boxGeometry args={[1,1,1]}/><meshStandardMaterial color={index===1?'#4f8794':'#6d777b'} metalness={.84} roughness={.22}/></mesh>)}
    {[-.12,.12].map((offset,index)=><mesh key={`pipe-side-${offset}`} position={[-width/2+.22+index*.08,height*(.77+offset*.12),0]} scale={[.055,.055,depth*.87]}><boxGeometry args={[1,1,1]}/><meshStandardMaterial color={index?'#b29431':'#69777d'} metalness={.8} roughness={.25}/></mesh>)}
    {Array.from({length:5},(_,index)=><group key={`wall-light-${index}`} position={[-width*.36+index*width*.18,height*.78,-depth/2+.31]}>
      <mesh scale={[.55,.055,.08]}><boxGeometry args={[1,1,1]}/><meshStandardMaterial color="#fff4d8" emissive="#ffdca2" emissiveIntensity={1.05} toneMapped={false}/></mesh>
      <pointLight position={[0,-.25,.38]} color="#ffd7a0" intensity={.55} distance={2.8}/>
    </group>)}
  </group>
}

function OverviewDecor({ twin, quality, cleanFocus = false }: { twin: RoomDigitalTwin; quality: SceneQuality; cleanFocus?: boolean }) {
  const objects = useMemo(() => createOverviewDecorations(twin), [twin])
  if (quality === 'performance') return null
  return <group name="decorative-room-context" userData={{ verified: false, interactive: false }}>
    <PerimeterInfrastructure width={twin.calibration.roomWidthM} depth={twin.calibration.roomDepthM} height={twin.calibration.wallHeightM}/>
    {supportsHotAisleContainment(twin) && <HotAisleContainment twin={twin} cleanFocus={cleanFocus}/>}
    {objects.map(object => {
      if (object.kind === 'cooling_unit') return <CoolingUnit key={object.id} object={object} cleanFocus={cleanFocus} />
      if (object.kind === 'safety_fence') return <SafetyFence key={object.id} object={object} />
      if (object.kind === 'fire_suppression') return <FireSuppressionBank key={object.id} object={object} />
      return <CableTray key={object.id} object={object} />
    })}
  </group>
}

function CeilingDetails({ width, depth, height, quality }: { width: number; depth: number; height: number; quality: SceneQuality }) {
  const columns = Math.max(4, Math.floor(width / 3.5)), rows = Math.max(5, Math.floor(depth / 3.5))
  return <group>
    {Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) => {
      const x = -width / 2 + (column + .5) * width / columns
      const z = -depth / 2 + (row + .5) * depth / rows
      return <group key={`${row}-${column}`} position={[x, height - .12, z]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}><planeGeometry args={[2.15, .32]} /><meshStandardMaterial color="#ecfff1" emissive="#d9ffe4" emissiveIntensity={quality === 'performance' ? .5 : 1.5} toneMapped={false} /></mesh>
      </group>
    }))}
    {[-1, 1].map(side => <mesh key={side} position={[side * width * .25, height - .35, 0]} scale={[.18, .18, depth * .82]}><boxGeometry args={[1, 1, 1]} /><meshStandardMaterial color="#697780" metalness={.72} roughness={.3} /></mesh>)}
    {quality !== 'performance' && <>
      <pointLight position={[-width * .22, height - .7, -depth * .2]} color="#d8f7ff" intensity={4.2} distance={Math.max(width, depth) * .55} decay={2} />
      <pointLight position={[width * .22, height - .7, depth * .2]} color="#e4ffe9" intensity={3.5} distance={Math.max(width, depth) * .55} decay={2} />
    </>}
  </group>
}

function FocusPulse({ item }: { item: DigitalTwinObject }) {
  const group = useRef<Group>(null)
  useFrame(({ clock }) => { if (group.current) { const scale = 1 + (Math.sin(clock.elapsedTime * 5) + 1) * .09; group.current.scale.set(scale, scale, scale) } })
  const color = item.status === 'issue' ? '#ff3636' : item.status === 'reserved' ? '#ffb000' : item.status === 'available' ? '#39a9ff' : '#3cff75'
  return <group ref={group} position={[0, -item.heightM / 2 + .025, 0]} rotation={[-Math.PI / 2, 0, 0]}>
    <mesh><ringGeometry args={[Math.max(item.widthM, item.depthM) * .58, Math.max(item.widthM, item.depthM) * .67, 32]} /><meshBasicMaterial color={color} transparent opacity={.8} toneMapped={false} /></mesh>
  </group>
}

function HoloScan({ width, depth }: { width: number; depth: number }) {
  const scan = useRef<Group>(null)
  useFrame(({ clock }) => { if (scan.current) scan.current.position.z = -depth / 2 + ((clock.elapsedTime * 2.6) % depth) })
  return <group ref={scan} position={[0, .035, 0]}>
    <mesh rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[width * .94, .1]} /><meshBasicMaterial color="#49ff91" transparent opacity={.6} toneMapped={false} /></mesh>
    <pointLight color="#1aff75" intensity={1.1} distance={3} />
  </group>
}

function CustomerBeams({ items, height }: { items: DigitalTwinObject[]; height: number }) {
  const target = new Vector3(0, height * .77, 0)
  return <group>{items.slice(0, 32).map(item => <Line key={item.externalCode} points={[[item.position.x, item.heightM + .05, item.position.z], target]} color="#4dff9d" transparent opacity={.5} lineWidth={1.2} />)}</group>
}

function OverviewPostProcessing() {
  const { gl, scene, camera, size } = useThree()
  const composer = useMemo(() => {
    if (size.width < 2 || size.height < 2) return null
    try {
      const pipeline = new EffectComposer(gl)
      pipeline.addPass(new RenderPass(scene, camera))
      const aoScale = .67
      const ambientOcclusion = new GTAOPass(scene, camera, Math.max(1, Math.floor(size.width * aoScale)), Math.max(1, Math.floor(size.height * aoScale)))
      const resizeAmbientOcclusion = ambientOcclusion.setSize.bind(ambientOcclusion)
      ambientOcclusion.setSize = (width: number, height: number) => resizeAmbientOcclusion(Math.max(1, Math.floor(width * aoScale)), Math.max(1, Math.floor(height * aoScale)))
      ambientOcclusion.blendIntensity = .72
      ambientOcclusion.updateGtaoMaterial({ radius: .34, distanceExponent: 1.45, thickness: 1.25, distanceFallOff: .76, samples: 12, screenSpaceRadius: false })
      ambientOcclusion.updatePdMaterial({ radius: 4, radiusExponent: 1.5, rings: 2, samples: 8 })
      pipeline.addPass(ambientOcclusion)
      // Keep bloom above the luminance reached by walls and floor so orbiting into a
      // specular angle cannot turn the whole hall into a white veil. Only LEDs and
      // explicitly emissive indicators cross this threshold.
      pipeline.addPass(new UnrealBloomPass(new Vector2(size.width, size.height), .045, .18, 2.65))
      pipeline.addPass(new OutputPass())
      return pipeline
    } catch {
      return null
    }
  }, [camera, gl, scene, size.height, size.width])
  useEffect(() => {
    if (!composer || size.width < 2 || size.height < 2) return
    try {
      composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
      composer.setSize(size.width, size.height)
    } catch {
      // Fall back to direct gl.render in useFrame
    }
  }, [composer, size.height, size.width])
  useEffect(() => () => { try { composer?.dispose() } catch { /* ignore */ } }, [composer])
  useFrame((_, delta) => {
    if (!composer) {
      gl.render(scene, camera)
      return
    }
    try {
      composer.render(delta)
    } catch {
      gl.render(scene, camera)
    }
  }, 1)
  return null
}

function overviewCamera(roomWidthM: number, roomDepthM: number, compact: boolean) {
  const span = Math.max(roomWidthM,roomDepthM)
  const direction = new Vector3(.92, .86, 1.05).normalize()
  const target = new Vector3(0, .35, 0)
  return {
    target,
    position: target.clone().add(direction.multiplyScalar(Math.max(24, span * 1.55))),
    zoom: MathUtils.clamp((compact ? 520 : 880) / Math.max(span, 1), compact ? 6 : 7, compact ? 29 : 48),
  }
}

function OverviewCameraDirector({ twin, selected, focusItems = [], presetKey, compact, paused = false, reducedMotion = false, hasCutawayFocus = false }: { twin: RoomDigitalTwin; selected?: DigitalTwinObject | null; focusItems?:DigitalTwinObject[]; presetKey?:string|number; compact: boolean; paused?: boolean; reducedMotion?: boolean; hasCutawayFocus?: boolean }) {
  const { camera, controls, invalidate, size } = useThree()
  const target = useRef(new Vector3(0, 0, 0))
  const {roomWidthM, roomDepthM, wallHeightM}=twin.calibration
  const defaultView = useMemo(() => {
    const view = overviewCamera(roomWidthM, roomDepthM, compact)
    const normal = view.position.clone().sub(view.target).normalize()
    const right = new Vector3(0, 1, 0).cross(normal).normalize()
    const up = normal.clone().cross(right)
    let horizontal = 0
    let vertical = 0
    for (const x of [-roomWidthM / 2, roomWidthM / 2]) for (const z of [-roomDepthM / 2, roomDepthM / 2]) {
      for (const y of [0, wallHeightM]) {
        const point = new Vector3(x, y, z).sub(view.target)
        horizontal = Math.max(horizontal, Math.abs(point.dot(right)))
        vertical = Math.max(vertical, Math.abs(point.dot(up)))
      }
    }
    const zoom = .88 * Math.min(size.width / (2 * horizontal), size.height / (2 * vertical))
    return { ...view, zoom: Math.max(1, zoom) }
  }, [compact, roomWidthM, roomDepthM, wallHeightM, size.width, size.height])
  // Refresh status/customer data without moving the user's camera. Focus only
  // changes when identity, geometry or an explicit camera command changes.
  const focusKey=JSON.stringify((focusItems.length?focusItems:selected?[selected]:[]).map(item=>({id:item.id,x:item.position.x,z:item.position.z})))
  const goal = useRef(defaultView.position.clone())
  const goalZoom=useRef(defaultView.zoom)
  const transitionRemaining = useRef(0)
  useEffect(() => { if (!paused) invalidate() }, [invalidate, paused, focusKey, presetKey, defaultView])
  useEffect(() => {
    const items=JSON.parse(focusKey) as {id:string;x:number;z:number}[]
    if(!items.length){target.current.copy(defaultView.target);goal.current.copy(defaultView.position);goalZoom.current=defaultView.zoom;transitionRemaining.current=.85;return}
    const centerX=items.reduce((sum,item)=>sum+item.x,0)/items.length,centerZ=items.reduce((sum,item)=>sum+item.z,0)/items.length
    const span=Math.max(2,...items.map(item=>Math.max(Math.abs(item.x-centerX),Math.abs(item.z-centerZ))*2))
    target.current.set(centerX,.4,centerZ)
    const direction=defaultView.position.clone().sub(defaultView.target).normalize()
    goal.current.copy(target.current).add(direction.multiplyScalar(Math.max(18,Math.max(roomWidthM,roomDepthM)*1.2)))
    goalZoom.current=MathUtils.clamp(
      hasCutawayFocus ? Math.max(defaultView.zoom * 1.9, 44) : Math.max(defaultView.zoom*1.16,145/(span+3.2)),
      defaultView.zoom,
      hasCutawayFocus ? 62 : 50,
    )
    transitionRemaining.current = .85
  }, [defaultView,focusKey,hasCutawayFocus,presetKey,roomDepthM,roomWidthM])
  useFrame((_, delta) => {
    if (paused || transitionRemaining.current <= 0) return
    const elapsed = Math.min(delta, .05)
    transitionRemaining.current -= elapsed
    const strength = reducedMotion || transitionRemaining.current <= 0 ? 1 : 1 - Math.exp(-elapsed * 5.5)
    if (reducedMotion) transitionRemaining.current = 0
    camera.position.lerp(goal.current, strength)
    if('zoom' in camera){camera.zoom=MathUtils.lerp(camera.zoom,goalZoom.current,strength);camera.updateProjectionMatrix()}
    const orbit = controls as { target?: Vector3; update?: () => void } | undefined
    orbit?.target?.lerp(target.current, strength)
    orbit?.update?.()
    if (transitionRemaining.current > 0) invalidate()
  })
  return null
}

function OverviewKeyboardPan() {
  const { camera, controls, invalidate } = useThree()
  const pressed = useRef(new Set<string>())
  const forward = useRef(new Vector3())
  const right = useRef(new Vector3())
  const movement = useRef(new Vector3())
  const up = useRef(new Vector3(0, 1, 0))

  useEffect(() => {
    const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.matches('input, textarea, select, button') || target.isContentEditable)
    const down = (event: KeyboardEvent) => {
      if (isTyping(event.target) || !['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(event.code)) return
      pressed.current.add(event.code)
      event.preventDefault()
      invalidate()
    }
    const upKey = (event: KeyboardEvent) => {
      pressed.current.delete(event.code)
      invalidate()
    }
    const clear = () => pressed.current.clear()
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', upKey)
    window.addEventListener('blur', clear)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', upKey); window.removeEventListener('blur', clear) }
  }, [invalidate])

  useFrame((_, delta) => {
    if (!pressed.current.size) return
    const orbit = controls as { target?: Vector3; update?: () => void } | undefined
    if (!orbit?.target) return
    forward.current.subVectors(orbit.target, camera.position).setY(0)
    if (forward.current.lengthSq() < .0001) camera.getWorldDirection(forward.current).setY(0)
    forward.current.normalize()
    right.current.crossVectors(forward.current, up.current).normalize()
    movement.current.set(0, 0, 0)
    if (pressed.current.has('KeyW')) movement.current.add(forward.current)
    if (pressed.current.has('KeyS')) movement.current.sub(forward.current)
    if (pressed.current.has('KeyD')) movement.current.add(right.current)
    if (pressed.current.has('KeyA')) movement.current.sub(right.current)
    if (!movement.current.lengthSq()) return
    const speed = 10 * delta * Math.max(.55, 22 / Math.max(1, camera.zoom))
    movement.current.normalize().multiplyScalar(speed)
    camera.position.add(movement.current)
    orbit.target.add(movement.current)
    orbit.update?.()
    invalidate()
  })
  return null
}

function GraphicsContextMonitor({ onLost, onRestored, onRecreate }: { onLost: () => void; onRestored: () => void; onRecreate: () => void }) {
  const { gl } = useThree()
  useEffect(() => {
    let recoveryTimer: number | null = null
    const scheduleRecreate = () => {
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
      recoveryTimer = window.setTimeout(onRecreate, 900)
    }
    const lost = (event: Event) => {
      event.preventDefault()
      onLost()
      scheduleRecreate()
    }
    const restored = () => {
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
      recoveryTimer = null
      onRestored()
    }
    const canvas = gl.domElement
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restored)
    if (gl.getContext().isContextLost()) { onLost(); scheduleRecreate() }
    else onRestored()
    return () => {
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
    }
  }, [gl, onLost, onRecreate, onRestored])
  return null
}

function StaticShadowMap({ revision }: { revision: string }) {
  const { gl, invalidate } = useThree()
  useEffect(() => {
    const previousAutoUpdate = gl.shadowMap.autoUpdate
    gl.shadowMap.autoUpdate = false
    gl.shadowMap.needsUpdate = true
    invalidate()
    return () => { gl.shadowMap.autoUpdate = previousAutoUpdate; gl.shadowMap.needsUpdate = true }
  }, [gl, invalidate, revision])
  return null
}

function ScenePerformanceProbe({ onSample }: { onSample: (sample: ScenePerformanceSample) => void }) {
  const { gl } = useThree()
  const windowSample = useRef({ elapsed: 0, frames: 0, frameMs: 0 })
  useFrame((_, delta) => {
    const sample = windowSample.current
    sample.elapsed += delta
    sample.frames += 1
    sample.frameMs += delta * 1000
    if (sample.elapsed < .5) return
    onSample({
      fps: sample.frames / sample.elapsed,
      frameMs: sample.frameMs / sample.frames,
      drawCalls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      geometries: gl.info.memory.geometries,
      textures: gl.info.memory.textures,
    })
    windowSample.current = { elapsed: 0, frames: 0, frameMs: 0 }
  })
  return null
}

function Room({ twin, mode, quality, filters, selected, allocation, hoveredCode, visualMode, cleanFocus = false, heatmapMode = false, rackPowerMap = {}, rackConfigs = {}, onSelect, onHover, onClearHover }: { twin: RoomDigitalTwin; mode: ViewerMode; quality: SceneQuality; filters?: TwinFilters; selected?: DigitalTwinObject | null; allocation?:Props['allocation']; hoveredCode: string | null; visualMode: TwinVisualMode; cleanFocus?: boolean; heatmapMode?: boolean; rackPowerMap?: Record<string, number>; rackConfigs?: Record<string, RackCutawayConfig>; onSelect: (item: DigitalTwinObject) => void; onHover: (code: string, active: boolean) => void; onClearHover: () => void }) {
  const c = twin.calibration, w = c.roomWidthM, d = c.roomDepthM, h = c.wallHeightM, door = c.doorWidthM, doorX = c.entranceX
  const lowerLeftLength = doorX + w / 2 - door / 2, lowerRightLength = w / 2 - doorX - door / 2
  const holographic = visualMode === 'holographic', selectedCustomer = filters?.customer && filters.customer !== 'all' ? filters.customer : null
  const customerItems = selectedCustomer ? twin.objects.filter(item => item.kind === 'rack' && item.customer === selectedCustomer) : []
  const detailedRackFleet = mode === 'overview' && !holographic && quality === 'high'
  const racks = detailedRackFleet ? twin.objects.filter(item => item.kind === 'rack') : []
  const renderObject = (item: DigitalTwinObject) => {
    const allocationSelected=Boolean(item.rackId&&allocation?.selectedRackIds.includes(item.rackId)),allocationEligible=Boolean(item.rackId&&allocation?.eligibleRackIds.includes(item.rackId)),selectionNumber=item.rackId?allocation?.selectedRackIds.indexOf(item.rackId)??-1:-1,recommended=Boolean(item.rackId&&allocation?.recommendedRackIds?.includes(item.rackId)),recommendedIdx=item.rackId?allocation?.recommendedRackIds?.indexOf(item.rackId)??-1:-1,recommendedLabel=item.rackId?allocation?.recommendedLabels?.[item.rackId]:undefined,confirmedLabel=item.rackId?allocation?.confirmedLabels?.[item.rackId]:undefined
    return <Equipment key={item.externalCode} item={item} selected={allocationSelected||selected?.externalCode === item.externalCode} selectionNumber={selectionNumber>=0?selectionNumber+1:undefined} recommended={recommended} recommendedLabel={recommendedLabel} confirmedLabel={confirmedLabel} badgeIndex={Math.max(0, recommendedIdx)} hovered={hoveredCode === item.externalCode} dimmed={!matches(item, filters) || (cleanFocus && !allocationSelected && !recommended && selected?.externalCode !== item.externalCode) || (allocation?(allocation.dimIneligible !== false&&!allocationEligible&&!allocationSelected):Boolean(selected && selected.externalCode !== item.externalCode))} mode={mode} quality={quality} holographic={holographic} onSelect={allocation?clicked=>{allocation.onAttempt?.(clicked,allocationEligible,allocationSelected);if(clicked.rackId&&(allocationEligible||allocationSelected))allocation.onToggle(clicked)}:onSelect} onHover={onHover} />
  }
  return <group onPointerMove={onClearHover}>
    {mode === 'overview' && !holographic ? <RaisedFloor width={w} depth={d} holographic={false} quality={quality} /> : <>
      <mesh receiveShadow rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[w, d]} /><meshPhysicalMaterial color={holographic ? '#041b28' : '#929da3'} emissive={holographic ? '#052536' : '#000000'} emissiveIntensity={holographic ? .72 : 0} roughness={.66} metalness={holographic ? .48 : .12} clearcoat={.25} /></mesh>
      <gridHelper args={[Math.max(w, d), Math.round(Math.max(w, d) * 2), new Color(holographic ? '#148b77' : '#59666d'), new Color(holographic ? '#0a423e' : '#aeb8bd')]} position={[0, .008, 0]} />
    </>}
    <Wall premium={mode === 'overview' && !holographic} position={[0, h / 2, -d / 2]} size={[w, h, .18]} /><Wall premium={mode === 'overview' && !holographic} position={[-w / 2, h / 2, 0]} size={[.18, h, d]} />
    {mode === 'explore' && <><Wall position={[w / 2, h / 2, 0]} size={[.18, h, d]} />
      {lowerLeftLength > 0 && <Wall position={[-w / 2 + lowerLeftLength / 2, h / 2, d / 2]} size={[lowerLeftLength, h, .18]} />}{lowerRightLength > 0 && <Wall position={[doorX + door / 2 + lowerRightLength / 2, h / 2, d / 2]} size={[lowerRightLength, h, .18]} />}</>}
    <group position={[doorX, 0, d / 2]}><mesh position={[-door / 2, .04, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[door * .8, door * .82, 32, 1, 0, Math.PI / 2]} /><meshBasicMaterial color="#17252d" /></mesh></group>
    {mode === 'explore' && <CeilingDetails width={w} depth={d} height={h} quality={quality} />}
    {mode === 'overview' && !holographic && <OverviewDecor twin={twin} quality={quality} cleanFocus={cleanFocus} />}
    {twin.pods.map(pod => { const podObjects = [...pod.rows.upper, ...pod.rows.lower], z = podObjects.reduce((sum, item) => sum + item.position.z, 0) / podObjects.length; return <group key={pod.code}><Text rotation={[-Math.PI / 2, 0, 0]} position={[-w / 2 + .72, .025, z]} fontSize={.34} color={holographic ? '#55ffb1' : '#08151e'} anchorX="center" anchorY="middle">{pod.code}</Text>{holographic && <mesh position={[0,.022,z]} scale={[w - c.perimeterM * 2, .02, c.centralAisleM + 2.4]}><boxGeometry args={[1,1,1]}/><meshBasicMaterial color="#17d783" transparent opacity={.07}/></mesh>}</group> })}
    {(detailedRackFleet?twin.objects.filter(item=>item.kind!=='rack'):twin.objects).map(renderObject)}
    {detailedRackFleet&&<ModelErrorBoundary fallback={<>{racks.map(renderObject)}</>}><Suspense fallback={<>{racks.map(renderObject)}</>}><DetailedRackFleet twin={twin} filters={filters} selected={selected} allocation={allocation} hoveredCode={hoveredCode} cleanFocus={cleanFocus} heatmapMode={heatmapMode} rackPowerMap={rackPowerMap} rackConfigs={rackConfigs} onSelect={onSelect} onHover={onHover}/></Suspense></ModelErrorBoundary>}
    {holographic && <HoloScan width={w} depth={d}/>} {selectedCustomer && <CustomerBeams items={customerItems} height={h}/>}
    {mode === 'explore' && <group position={[-w / 2 + .12, 1.12, -d * .22]} rotation={[0, Math.PI / 2, 0]} userData={{ arcadeButton: true }}>
      <mesh castShadow><cylinderGeometry args={[.12, .12, .07, 24]} /><meshStandardMaterial color="#680000" metalness={.65} roughness={.24} emissive="#d00000" emissiveIntensity={2.4} toneMapped={false} /></mesh>
      <pointLight color="#ff0000" intensity={2} distance={1.2} />
    </group>}
  </group>
}

function ExploreController({ twin, arcadeActive, arcadePaused, mouseSensitivity, headBob, onFocus, onSelect, onArcadeButton }: { twin: RoomDigitalTwin; arcadeActive: boolean; arcadePaused: boolean; mouseSensitivity: number; headBob: boolean; onFocus?: (item: DigitalTwinObject | null) => void; onSelect: (item: DigitalTwinObject) => void; onArcadeButton?: () => void }) {
  const { camera, scene, gl } = useThree()
  const pressed = useRef(new Set<string>()), focused = useRef<DigitalTwinObject | null>(null), buttonFocused = useRef(false), raycaster = useMemo(() => new Raycaster(), []), center = useMemo(() => new Vector2(0, 0), []), lastFocus = useRef<string | null>(null), velocity = useRef(new Vector3()), bobTime = useRef(0), handlers = useRef({ onSelect, onArcadeButton }), arcadeActiveRef = useRef(arcadeActive)
  useEffect(() => { handlers.current = { onSelect, onArcadeButton } }, [onArcadeButton, onSelect])
  useEffect(() => { arcadeActiveRef.current = arcadeActive }, [arcadeActive])
  useEffect(() => {
    camera.position.set(twin.calibration.entranceX, 1.68, twin.calibration.entranceZ - 1.35); camera.lookAt(0, 1.42, 0)
    velocity.current.set(0, 0, 0); bobTime.current = 0
  }, [camera, twin.id, twin.calibration.entranceX, twin.calibration.entranceZ])
  useEffect(() => {
    const activeKeys = pressed.current
    const down = (event: KeyboardEvent) => {
      activeKeys.add(event.code)
      if (event.code === 'KeyE') {
        if (buttonFocused.current && !arcadeActiveRef.current) handlers.current.onArcadeButton?.()
        else if (focused.current && !arcadeActiveRef.current) handlers.current.onSelect(focused.current)
      }
    }
    const up = (event: KeyboardEvent) => activeKeys.delete(event.code)
    window.addEventListener('keydown', down); window.addEventListener('keyup', up)
    return () => { activeKeys.clear(); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [])
  useFrame((_, delta) => {
    if (!arcadePaused) {
      const forward = new Vector3(); camera.getWorldDirection(forward); forward.y = 0; forward.normalize()
      const right = getCameraRight(forward), desired = new Vector3()
      if (pressed.current.has('KeyW') || pressed.current.has('ArrowUp')) desired.add(forward)
      if (pressed.current.has('KeyS') || pressed.current.has('ArrowDown')) desired.sub(forward)
      if (pressed.current.has('KeyD') || pressed.current.has('ArrowRight')) desired.add(right)
      if (pressed.current.has('KeyA') || pressed.current.has('ArrowLeft')) desired.sub(right)
      const gamepad = navigator.getGamepads?.()[0]
      if (gamepad) {
        const axisX = Math.abs(gamepad.axes[0] ?? 0) > .14 ? gamepad.axes[0] : 0, axisY = Math.abs(gamepad.axes[1] ?? 0) > .14 ? gamepad.axes[1] : 0
        desired.addScaledVector(right, axisX).addScaledVector(forward, -axisY)
        const lookX = Math.abs(gamepad.axes[2] ?? 0) > .12 ? gamepad.axes[2] : 0, lookY = Math.abs(gamepad.axes[3] ?? 0) > .12 ? gamepad.axes[3] : 0
        camera.rotation.order = 'YXZ'; camera.rotation.y -= lookX * delta * 1.8 * mouseSensitivity; camera.rotation.x = MathUtils.clamp(camera.rotation.x - lookY * delta * 1.5 * mouseSensitivity, -1.42, 1.42)
      }
      const speed = pressed.current.has('ShiftLeft') || pressed.current.has('ShiftRight') || Boolean(gamepad?.buttons[0]?.pressed) ? 4.8 : 2.5
      if (desired.lengthSq()) desired.normalize().multiplyScalar(speed)
      velocity.current.lerp(desired, 1 - Math.exp(-delta * (desired.lengthSq() ? 12 : 8)))
      const movement = velocity.current.clone().multiplyScalar(delta), c = twin.calibration, radius = .28
      const tryMove = (axis: 'x' | 'z') => {
        const next = camera.position.clone(); next[axis] += movement[axis]
        next.x = MathUtils.clamp(next.x, -c.roomWidthM / 2 + radius, c.roomWidthM / 2 - radius)
        next.z = MathUtils.clamp(next.z, -c.roomDepthM / 2 + radius, c.roomDepthM / 2 - radius)
        const blocked = twin.objects.some(item => item.kind !== 'rack_space' && Math.abs(next.x - item.position.x) < item.widthM / 2 + radius && Math.abs(next.z - item.position.z) < item.depthM / 2 + radius)
        if (!blocked) camera.position[axis] = next[axis]
      }
      tryMove('x'); tryMove('z')
      const crouched = pressed.current.has('KeyC'), eyeHeight = crouched ? 1.18 : 1.68
      if (headBob && desired.lengthSq() > .05) { bobTime.current += delta * (speed > 3 ? 10 : 7); camera.position.y = eyeHeight + Math.sin(bobTime.current) * .025 } else camera.position.y = MathUtils.lerp(camera.position.y, eyeHeight, Math.min(1, delta * 10))
    }
    raycaster.setFromCamera(center, camera)
    const intersections = raycaster.intersectObjects(scene.children, true)
    buttonFocused.current = intersections.some(hit => {
      let object: Object3D | null = hit.object
      while (object && !object.userData.arcadeButton) object = object.parent
      return Boolean(object?.userData.arcadeButton) && hit.distance < 2.2
    })
    const hit = intersections.find(entry => {
      let object: Object3D | null = entry.object
      while (object && !object.userData.twinItem) object = object.parent
      return Boolean(object?.userData.twinItem) && entry.distance < 4.8
    })
    let item: DigitalTwinObject | null = null
    if (hit) { let object: Object3D | null = hit.object; while (object && !object.userData.twinItem) object = object.parent; item = object?.userData.twinItem ?? null }
    focused.current = item
    if (item?.externalCode !== lastFocus.current) { lastFocus.current = item?.externalCode ?? null; onFocus?.(item) }
  })
  useEffect(() => {
    const click = () => { if (document.pointerLockElement === gl.domElement && focused.current && !arcadeActiveRef.current) handlers.current.onSelect(focused.current) }
    window.addEventListener('mousedown', click); return () => window.removeEventListener('mousedown', click)
  }, [gl])
  return <PointerLockControls selector="#enter-explore" pointerSpeed={mouseSensitivity} />
}

export function RackHall3D({ twin, mode, quality = 'balanced', visualMode = 'standard', filters, selected, allocation, heatmapMode = false, rackPowerMap = {}, rackConfigs = {}, cameraFocusRackIds=EMPTY_RACK_IDS, cameraPresetKey, cameraLocked = false, cameraPaused = false, cleanFocus = false, onGraphicsUnavailable, arcadeActive = false, arcadePaused = false, mouseSensitivity = 1, exploreFov = 67, headBob = true, arcadeMuted = true, reducedArcadeEffects = true, arcadeDifficulty = 'standard', arcadeMasterVolume = .72, arcadeEffectsVolume = .72, incidentData = null, onIncidentArrive, onSelect, onFocus, onArcadeButton, onArcadeStats }: Props) {
  const sceneTwin = useMemo(() => createPremiumTwin(twin), [twin])
  const sceneSelected=selected?sceneTwin.objects.find(item=>item.id===selected.id)??null:null
  const incidentRack=incidentData?sceneTwin.objects.find(item=>item.id===incidentData.rack.id):undefined
  const sceneIncident=incidentData&&incidentRack?{...incidentData,rack:incidentRack}:null
  const cameraFocusItems=useMemo(()=>sceneTwin.objects.filter(item=>Boolean(item.rackId&&cameraFocusRackIds.includes(item.rackId))),[cameraFocusRackIds,sceneTwin.objects])
  const compactOverview = typeof window !== 'undefined' && window.innerWidth < 760
  const capabilities = useMemo(detectGraphicsCapabilities, [])
  const sceneProfile = useMemo(() => resolveOverviewSceneProfile(quality, capabilities), [capabilities, quality])
  const {roomWidthM,roomDepthM}=sceneTwin.calibration
  const overviewView = useMemo(() => overviewCamera(roomWidthM,roomDepthM,compactOverview), [compactOverview,roomWidthM,roomDepthM])
  const [contextLost, setContextLost] = useState(false)
  useEffect(() => { if (contextLost) onGraphicsUnavailable?.() }, [contextLost, onGraphicsUnavailable])
  const [safeGraphics, setSafeGraphics] = useState(false)
  const [rendererGeneration, setRendererGeneration] = useState(0)
  const [hoveredCode, setHoveredCode] = useState<string | null>(null)
  const [performanceSample, setPerformanceSample] = useState<ScenePerformanceSample | null>(null)
  const showPerformanceOverlay = import.meta.env.DEV && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('twinPerf') === '1'
  const handleHover = useCallback((code: string, active: boolean) => setHoveredCode(current => active ? code : current === code ? null : current), [])
  useEffect(() => { if (mode !== 'overview') return; document.body.style.cursor = hoveredCode ? 'pointer' : ''; return () => { document.body.style.cursor = '' } }, [hoveredCode, mode])
  const effectiveQuality: SceneQuality = safeGraphics ? 'performance' : mode === 'overview' ? sceneProfile.effectiveQuality : quality
  const dpr: [number, number] = effectiveQuality === 'performance' || incidentData ? [1, 1.1] : effectiveQuality === 'high' ? [1, 1.5] : [1, 1.25]
  const reducedMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const sceneBackdrop = arcadeActive ? '#070708' : visualMode === 'holographic' ? '#020b18' : mode === 'explore' ? '#111b21' : '#292b2d'
  const handleContextLost = useCallback(() => { setSafeGraphics(true); setContextLost(true) }, [])
  const handleContextRestored = useCallback(() => {
    setContextLost(false)
    setSafeGraphics(false)
  }, [])
  const recreateRenderer = useCallback(() => {
    setSafeGraphics(false)
    setContextLost(false)
    setRendererGeneration(value => value + 1)
  }, [])
  const cameraSettings = useMemo(() => mode === 'overview'
    ? { position: overviewView.position.toArray() as [number, number, number], zoom: overviewView.zoom, near: .1, far: 180 }
    : { position: [sceneTwin.calibration.entranceX, 1.68, sceneTwin.calibration.entranceZ - 1.35] as [number, number, number], fov: exploreFov, near: .05, far: 110 }, [exploreFov, mode, overviewView, sceneTwin.calibration.entranceX, sceneTwin.calibration.entranceZ])
  return <div className={`rack-hall-canvas ${mode} quality-${quality}`} onPointerLeave={() => setHoveredCode(null)}>
    <Canvas key={rendererGeneration} frameloop={incidentData || mode === 'explore' ? 'always' : 'demand'} onPointerMissed={() => setHoveredCode(null)} fallback={<div className="twin-webgl-fallback"><strong>WebGL unavailable</strong><p>Switch to the accessible rack list to inspect verified data.</p></div>} shadows={effectiveQuality === 'high' && !incidentData} dpr={dpr} camera={cameraSettings} onCreated={({gl})=>{gl.shadowMap.type=PCFShadowMap}} gl={{ antialias: effectiveQuality !== 'performance', powerPreference: 'high-performance', toneMapping: ACESFilmicToneMapping, toneMappingExposure: mode === 'overview' && visualMode === 'standard' ? .94 : mode === 'explore' ? 1.08 : 1.15, outputColorSpace: SRGBColorSpace }}>
      <GraphicsContextMonitor onLost={handleContextLost} onRestored={handleContextRestored} onRecreate={recreateRenderer}/>
      {showPerformanceOverlay && <ScenePerformanceProbe onSample={setPerformanceSample}/>}
      {mode === 'overview' && visualMode === 'standard' && effectiveQuality === 'high' && !incidentData && <StaticShadowMap revision={`${sceneTwin.id}:${effectiveQuality}:${rendererGeneration}`}/>}
      {mode === 'overview' && !incidentData && <OrthographicCamera makeDefault position={overviewView.position.toArray()} zoom={overviewView.zoom} near={.1} far={180}/>}
      {mode === 'overview' && incidentData && <PerspectiveCamera makeDefault position={[0, 4, sceneTwin.calibration.roomDepthM * .4]} fov={56} near={.08} far={140}/>}
      <color attach="background" args={[sceneBackdrop]} /><fog attach="fog" args={[sceneBackdrop, mode === 'overview' && visualMode === 'standard' ? 95 : 28, mode === 'overview' && visualMode === 'standard' ? 190 : 78]} />
      <ambientLight intensity={arcadeActive ? .18 : visualMode === 'holographic' ? .62 : mode === 'explore' ? .5 : .34} /><hemisphereLight args={[visualMode === 'holographic' ? '#22ddad' : '#e8f2f5', '#46504f', arcadeActive ? .22 : visualMode === 'holographic' ? .88 : mode === 'explore' ? .65 : .56]} /><directionalLight position={[10, 18, 12]} intensity={arcadeActive ? .4 : visualMode === 'holographic' ? 1.15 : mode === 'overview' ? 1.45 : 2} color={visualMode === 'holographic' ? '#75ffe4' : '#fffaf0'} castShadow={effectiveQuality === 'high'} shadow-mapSize={[2048, 2048]} shadow-bias={-.00018} />
      {mode === 'overview' && visualMode === 'standard' && <directionalLight position={[-12, 9, -7]} intensity={.32} color="#bfe3ee" />}
      {arcadeActive && <><pointLight position={[0, 2.8, 0]} color="#7a0000" intensity={reducedArcadeEffects ? 2.8 : 5} distance={22} /><pointLight position={[sceneTwin.calibration.entranceX, 2.3, sceneTwin.calibration.entranceZ - 2]} color="#004c37" intensity={reducedArcadeEffects ? 2.2 : 4} distance={12} /></>}
      <Room twin={sceneTwin} mode={mode} quality={effectiveQuality} filters={filters} selected={selected} allocation={allocation} hoveredCode={hoveredCode} visualMode={visualMode} cleanFocus={cleanFocus} heatmapMode={heatmapMode} rackPowerMap={rackPowerMap} rackConfigs={rackConfigs} onSelect={onSelect} onHover={handleHover} onClearHover={() => setHoveredCode(null)} />
      {sceneIncident && <IncidentTargetMarker incident={sceneIncident} />}
      {effectiveQuality === 'high' && !incidentData && <ContactShadows position={[0, .015, 0]} opacity={mode === 'explore' ? .42 : .28} scale={Math.max(sceneTwin.calibration.roomWidthM, sceneTwin.calibration.roomDepthM)} blur={2.4} far={4} frames={1} />}
      {sceneIncident ? (
        <IncidentFlightCamera incident={sceneIncident} reducedMotion={reducedMotion} onArrive={onIncidentArrive} />
      ) : mode === 'overview' ? (
        <><OrbitControls makeDefault enabled={!cameraLocked} target={overviewView.target.toArray()} minPolarAngle={.62} maxPolarAngle={1.3} minZoom={4} maxZoom={65} enableDamping={!cameraLocked && !reducedMotion} dampingFactor={.08} /><OverviewCameraDirector twin={sceneTwin} compact={compactOverview} selected={sceneSelected} focusItems={cameraFocusItems} presetKey={cameraPresetKey} paused={cameraPaused} reducedMotion={reducedMotion} hasCutawayFocus={Boolean(sceneSelected && rackConfigs[sceneSelected.externalCode])}/>{!cameraLocked && <OverviewKeyboardPan/>}</>
      ) : (
        <ExploreController twin={sceneTwin} arcadeActive={arcadeActive} arcadePaused={arcadePaused} mouseSensitivity={mouseSensitivity} headBob={headBob} onFocus={onFocus} onSelect={onSelect} onArcadeButton={onArcadeButton} />
      )}
      {mode === 'overview' && visualMode === 'standard' && effectiveQuality === 'high' && !incidentData && (
        <ModelErrorBoundary fallback={null}>
          <OverviewPostProcessing />
        </ModelErrorBoundary>
      )}
    </Canvas>
    {!safeGraphics && mode === 'overview' && sceneProfile.fallbackReason && <div className="twin-quality-fallback" role="status">Balanced rendering active · device protection</div>}
    {showPerformanceOverlay && performanceSample && <output className="twin-performance-overlay" aria-label="Digital twin rendering performance"><b>{Math.round(performanceSample.fps)} FPS</b><span>{performanceSample.frameMs.toFixed(1)} ms</span><span>{performanceSample.drawCalls} calls</span><span>{Math.round(performanceSample.triangles / 1000)}k tris</span><span>{performanceSample.textures} tex</span></output>}
    {contextLost&&<div className="twin-webgl-fallback recovering" role="status"><span/><strong>Restoring 3D renderer</strong><p>The scene switched to its protected graphics profile. Your selected rack and current workflow remain unchanged.</p><button onClick={recreateRenderer}>Restore now</button></div>}
  </div>
}
