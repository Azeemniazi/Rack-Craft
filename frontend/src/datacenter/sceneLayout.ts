import { MathUtils } from 'three'
import type { DigitalTwinObject, DigitalTwinPod, RoomDigitalTwin } from './types'

const CENTRAL_AISLE_M = 2
const INTER_POD_AISLE_M = 2.8
const PERIMETER_M = 2
const ITEM_GAP_M = .12

function summarize(items: DigitalTwinObject[]) {
  const capacity = items.filter(item => item.kind === 'rack' || item.kind === 'rack_space')
  return {
    total: capacity.length,
    occupied: capacity.filter(item => item.status === 'operational' || item.status === 'issue').length,
    reserved: capacity.filter(item => item.status === 'reserved').length,
    available: capacity.filter(item => item.status === 'available').length,
  }
}

function positionLane(items: DigitalTwinObject[], centerZ: number, rowCode: 'UPPER' | 'LOWER') {
  const sorted = [...items].sort((a, b) => a.sequence - b.sequence || a.externalCode.localeCompare(b.externalCode, undefined, { numeric: true }))
  const totalWidth = sorted.reduce((sum, item) => sum + item.widthM, 0) + Math.max(0, sorted.length - 1) * ITEM_GAP_M
  let cursor = -totalWidth / 2
  return sorted.map(item => {
    const x = cursor + item.widthM / 2
    cursor += item.widthM + ITEM_GAP_M
    const rowOffset = CENTRAL_AISLE_M / 2 + item.depthM / 2
    return {
      ...item,
      position: { ...item.position, x, z: centerZ + (rowCode === 'UPPER' ? -rowOffset : rowOffset) },
      rotationY: rowCode === 'UPPER' ? 0 : Math.PI,
    }
  })
}

/**
 * Imported schematic rows can contain far more positions than a surveyed data center
 * pod. Split those long lanes into deterministic paired banks for rendering.
 * The source podCode, sequence, identity, status and metadata remain unchanged.
 */
function createSchematicTwin(twin: RoomDigitalTwin): RoomDigitalTwin {
  const laneLimit = MathUtils.clamp(Math.ceil(Math.sqrt(Math.max(1, twin.objects.length) * 3.5)), 12, 42)
  const staged = twin.pods.flatMap(pod => {
    const upper = [...pod.rows.upper].sort((a, b) => a.sequence - b.sequence)
    const lower = [...pod.rows.lower].sort((a, b) => a.sequence - b.sequence)
    const segmentCount = Math.max(1, Math.ceil(upper.length / laneLimit), Math.ceil(lower.length / laneLimit))
    return Array.from({ length: segmentCount }, (_, segmentIndex) => ({
      sourceCode: pod.code,
      visualCode: segmentCount === 1 ? pod.code : `${pod.code} · ${segmentIndex + 1}`,
      upper: upper.slice(segmentIndex * laneLimit, (segmentIndex + 1) * laneLimit),
      lower: lower.slice(segmentIndex * laneLimit, (segmentIndex + 1) * laneLimit),
    }))
  })
  const rackDepth = Math.max(1.05, ...twin.objects.filter(item => item.kind !== 'rack_space').map(item => item.depthM))
  const podPitch = CENTRAL_AISLE_M + rackDepth * 2 + INTER_POD_AISLE_M
  const pods: DigitalTwinPod[] = staged.map((segment, index) => {
    const centerZ = ((staged.length - 1) / 2 - index) * podPitch
    const upper = positionLane(segment.upper, centerZ, 'UPPER')
    const lower = positionLane(segment.lower, centerZ, 'LOWER')
    const items = [...upper, ...lower]
    return { code: segment.visualCode, summary: summarize(items), rows: { upper, lower } }
  })
  const objects = pods.flatMap(pod => [...pod.rows.upper, ...pod.rows.lower])
  const maxX = Math.max(1, ...objects.map(item => Math.abs(item.position.x) + item.widthM / 2))
  const maxZ = Math.max(1, ...objects.map(item => Math.abs(item.position.z) + item.depthM / 2))
  const roomWidthM = (maxX + PERIMETER_M) * 2
  const roomDepthM = (maxZ + PERIMETER_M) * 2
  return {
    ...twin,
    calibration: {
      ...twin.calibration,
      centralAisleM: CENTRAL_AISLE_M,
      interPodAisleM: INTER_POD_AISLE_M,
      perimeterM: PERIMETER_M,
      roomWidthM,
      roomDepthM,
      entranceX: roomWidthM / 2 - Math.max(1, twin.calibration.doorWidthM),
      entranceZ: roomDepthM / 2,
    },
    pods,
    objects,
  }
}

export function createPremiumTwin(twin: RoomDigitalTwin): RoomDigitalTwin {
  if (twin.layoutMode === 'schematic') return createSchematicTwin(twin)
  const rackDepth = Math.max(1.05, ...twin.objects.filter(item => item.kind !== 'rack_space').map(item => item.depthM))
  const podPitch = CENTRAL_AISLE_M + rackDepth * 2 + INTER_POD_AISLE_M
  const podIndex = new Map(twin.pods.map((pod, index) => [pod.code, index]))
  const transform = (item: DigitalTwinObject): DigitalTwinObject => {
    const index = podIndex.get(item.podCode) ?? 0
    const podCenterZ = ((twin.pods.length - 1) / 2 - index) * podPitch
    const rowOffset = CENTRAL_AISLE_M / 2 + item.depthM / 2
    return { ...item, position: { ...item.position, z: podCenterZ + (item.rowCode === 'UPPER' ? -rowOffset : rowOffset) } }
  }
  const pods: DigitalTwinPod[] = twin.pods.map(pod => ({
    ...pod,
    rows: { upper: pod.rows.upper.map(transform), lower: pod.rows.lower.map(transform) },
  }))
  const objects = pods.flatMap(pod => [...pod.rows.upper, ...pod.rows.lower])
  const maxX = Math.max(...objects.map(item => Math.abs(item.position.x) + item.widthM / 2))
  const maxZ = Math.max(...objects.map(item => Math.abs(item.position.z) + item.depthM / 2))
  const roomWidthM = (maxX + PERIMETER_M) * 2
  const roomDepthM = (maxZ + PERIMETER_M) * 2
  return {
    ...twin,
    calibration: {
      ...twin.calibration,
      centralAisleM: CENTRAL_AISLE_M,
      interPodAisleM: INTER_POD_AISLE_M,
      perimeterM: PERIMETER_M,
      roomWidthM,
      roomDepthM,
      entranceX: roomWidthM / 2 - Math.max(1, twin.calibration.doorWidthM),
      entranceZ: roomDepthM / 2,
    },
    pods,
    objects,
  }
}
