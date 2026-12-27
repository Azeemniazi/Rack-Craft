import { Billboard, Line, Text } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import { MathUtils, Mesh, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import type { DigitalTwinObject } from './types'

export type IncidentTargetData = { rack: DigitalTwinObject; severity?: 'warning' | 'critical'; message?: string; alertCode?: string; sourceTimestamp?: string }

export function IncidentTargetMarker({ incident }: { incident: IncidentTargetData }) {
  const pulse = useRef<Mesh>(null)
  const color = incident.severity === 'warning' ? '#f5b832' : '#ef5a5a'
  const top = incident.rack.heightM + .28
  useFrame(({ clock }) => { if (pulse.current) pulse.current.scale.setScalar(1 + Math.sin(clock.elapsedTime * 2.8) * .08) })
  return <group position={[incident.rack.position.x, 0, incident.rack.position.z]}>
    <Line points={[[0, .04, 0], [0, top, 0]]} color={color} lineWidth={1} transparent opacity={.45}/>
    <Billboard position={[0, top, 0]}>
      <mesh ref={pulse}><ringGeometry args={[.26, .3, 48]}/><meshBasicMaterial color={color} transparent opacity={.88} toneMapped={false}/></mesh>
      <mesh><circleGeometry args={[.055, 24]}/><meshBasicMaterial color={color} toneMapped={false}/></mesh>
      <Text position={[0, .46, 0]} fontSize={.16} color="#f8fbfa" outlineColor="#071a16" outlineWidth={.018} anchorX="center">{incident.rack.externalCode}</Text>
      <Text position={[0, .27, 0]} fontSize={.095} color={color} outlineColor="#071a16" outlineWidth={.012} anchorX="center">{incident.alertCode ?? 'ACTIVE ALERT'}</Text>
    </Billboard>
  </group>
}

const lookCamera = new PerspectiveCamera()
const desiredPosition = new Vector3(), desiredTarget = new Vector3(), desiredQuaternion = new Quaternion()

export function IncidentFlightCamera({ incident, reducedMotion = false, onArrive }: { incident: IncidentTargetData; reducedMotion?: boolean; onArrive?: () => void }) {
  const { camera } = useThree()
  const elapsed = useRef(0), arrived = useRef(false), start = useRef(new Vector3())
  const {id,rotationY,heightM,depthM}=incident.rack
  const {x,z}=incident.rack.position
  const route = useMemo(() => {
    const normal = new Vector3(Math.sin(rotationY), 0, Math.cos(rotationY)).normalize()
    const focus = new Vector3(x, Math.max(.9,heightM*.52), z)
    return { focus, approach: focus.clone().addScaledVector(normal, Math.max(2.25,depthM*3.2)).add(new Vector3(0, .2, 0)) }
  }, [rotationY,heightM,depthM,x,z])
  useEffect(() => { elapsed.current = 0; arrived.current = false; start.current.copy(camera.position) }, [camera,route,id,incident.alertCode])
  useFrame((_, rawDelta) => {
    if (arrived.current) return
    const delta = Math.min(rawDelta, 1 / 20)
    elapsed.current += reducedMotion ? 5 : delta
    const t = MathUtils.clamp(elapsed.current / (reducedMotion ? .01 : 2.8), 0, 1)
    const clearance = Math.max(start.current.y, route.approach.y, 3.25)
    if (t < .42) {
      const phase = MathUtils.smoothstep(t / .42, 0, 1)
      desiredPosition.set(MathUtils.lerp(start.current.x, route.approach.x, phase * .55), MathUtils.lerp(start.current.y, clearance, phase), MathUtils.lerp(start.current.z, route.approach.z, phase * .55))
    } else {
      const phase = MathUtils.smoothstep((t - .42) / .58, 0, 1)
      desiredPosition.set(MathUtils.lerp(start.current.x + (route.approach.x - start.current.x) * .55, route.approach.x, phase), MathUtils.lerp(clearance, route.approach.y, phase), MathUtils.lerp(start.current.z + (route.approach.z - start.current.z) * .55, route.approach.z, phase))
    }
    camera.position.lerp(desiredPosition, Math.min(1, delta * 10))
    desiredTarget.copy(route.focus); lookCamera.position.copy(camera.position); lookCamera.lookAt(desiredTarget); desiredQuaternion.copy(lookCamera.quaternion)
    camera.quaternion.slerp(desiredQuaternion, Math.min(1, delta * 8))
    if (camera instanceof PerspectiveCamera) { camera.fov = MathUtils.damp(camera.fov, 46, 5, delta); camera.updateProjectionMatrix() }
    if (t >= 1 && camera.position.distanceTo(route.approach) < .12) { arrived.current = true; camera.position.copy(route.approach); camera.lookAt(route.focus); onArrive?.() }
  })
  return null
}
