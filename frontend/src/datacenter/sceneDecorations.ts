import { MathUtils } from 'three'
import type { DecorativeSceneObject, OverviewSceneProfile, RoomDigitalTwin, SceneQuality } from './types'

export type GraphicsCapabilities = {
  deviceMemoryGb: number | null
  logicalProcessors: number | null
  maxTextureSize: number | null
  webgl2: boolean
}

const vector = (x: number, y: number, z: number) => ({ x, y, z })

export function supportsHotAisleContainment(twin: RoomDigitalTwin) {
  const centerCode = twin.center.code.trim().toUpperCase()
  const floorCode = twin.floor.code.trim().toUpperCase().replace(/\s+/g, '')
  const floorName = twin.floor.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
  return (centerCode === 'DC-01' || centerCode === 'MAIN') && (floorCode === 'F-1' || floorCode === 'F1' || floorName === 'firstfloor')
}

export function resolveOverviewSceneProfile(requestedQuality: SceneQuality, capabilities: GraphicsCapabilities): OverviewSceneProfile {
  const constrained = capabilities.webgl2 === false ||
    (capabilities.deviceMemoryGb !== null && capabilities.deviceMemoryGb < 4) ||
    (capabilities.logicalProcessors !== null && capabilities.logicalProcessors < 4) ||
    (capabilities.maxTextureSize !== null && capabilities.maxTextureSize < 4096)
  const effectiveQuality: SceneQuality = requestedQuality === 'high' && constrained ? 'balanced' : requestedQuality
  return {
    requestedQuality,
    effectiveQuality,
    detailedAssets: effectiveQuality !== 'performance',
    shadows: effectiveQuality === 'high',
    postProcessing: effectiveQuality === 'high',
    environmentDetail: effectiveQuality === 'high' ? 'full' : effectiveQuality === 'balanced' ? 'standard' : 'minimal',
    fallbackReason: requestedQuality === 'high' && constrained ? 'High quality was reduced to protect this device\'s graphics context.' : null,
  }
}

/**
 * Creates non-semantic room dressing from calibrated room bounds. These objects
 * are never added to twin.objects, so they cannot affect inventory, collision,
 * search, allocation, or operational reporting.
 */
export function createOverviewDecorations(twin: RoomDigitalTwin): DecorativeSceneObject[] {
  const { roomWidthM: width, roomDepthM: depth, wallHeightM: wallHeight, doorWidthM, entranceX } = twin.calibration
  const objects: DecorativeSceneObject[] = []
  const coolingCount = MathUtils.clamp(Math.floor(width / 7), 2, 3)
  const coolingSpan = Math.max(4.5, width * .46)

  for (let index = 0; index < coolingCount; index += 1) {
    const ratio = coolingCount === 1 ? .5 : index / (coolingCount - 1)
    objects.push({
      id: `decor-cooling-${index + 1}`,
      kind: 'cooling_unit',
      position: vector(-coolingSpan / 2 + coolingSpan * ratio, 0, -depth / 2 + .86),
      scale: vector(Math.min(3.05, width * .18), Math.min(2.12, wallHeight * .69), 1.18),
      rotationY: 0,
      verified: false,
      interactive: false,
    })
  }

  // A perpendicular bank gives the cutaway a believable mechanical-services edge.
  // It remains illustrative and is intentionally kept outside the verified object graph.
  objects.push({
    id: 'decor-cooling-side',
    kind: 'cooling_unit',
    position: vector(width / 2 - .88, 0, -depth * .19),
    scale: vector(Math.min(2.65, depth * .15), Math.min(2.08, wallHeight * .68), 1.14),
    rotationY: -Math.PI / 2,
    verified: false,
    interactive: false,
  })

  const doorClearance = Math.max(doorWidthM * .8, .9)
  const fireX = MathUtils.clamp(entranceX - doorClearance, -width / 2 + .65, width / 2 - .65)
  objects.push({
    id: 'decor-fire-bank',
    kind: 'fire_suppression',
    position: vector(fireX, 0, depth / 2 - .5),
    scale: vector(.72, 1.08, .34),
    rotationY: Math.PI,
    verified: false,
    interactive: false,
  })

  ;[-1, 1].forEach((side, index) => objects.push({
    id: `decor-fence-${index + 1}`,
    kind: 'safety_fence',
    position: vector(side * (width / 2 - 1.05), 0, depth / 2 - 2.15),
    scale: vector(1.75, 1.65, .08),
    rotationY: 0,
    verified: false,
    interactive: false,
  }))

  twin.pods.forEach((pod, index) => {
    const podObjects = [...pod.rows.upper, ...pod.rows.lower]
    if (!podObjects.length) return
    const centerZ = podObjects.reduce((sum, item) => sum + item.position.z, 0) / podObjects.length
    const minX = Math.min(...podObjects.map(item => item.position.x - item.widthM / 2))
    const maxX = Math.max(...podObjects.map(item => item.position.x + item.widthM / 2))
    const top = Math.max(...podObjects.map(item => item.heightM)) + .34
    objects.push({
      id: `decor-tray-${index + 1}`,
      kind: 'cable_tray',
      position: vector((minX + maxX) / 2, top, centerZ),
      scale: vector(maxX - minX + .3, .13, twin.calibration.centralAisleM + 1.25),
      rotationY: 0,
      verified: false,
      interactive: false,
    })
  })

  return objects
}
