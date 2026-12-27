export type LayoutObjectKind = 'rack' | 'rack_space' | 'inrow' | 'pdpm' | 'patch_frame'
export type RackOperationalStatus = 'operational' | 'available' | 'reserved' | 'maintenance' | 'issue'

export type Vector3Record = { x: number; y: number; z: number }

export type DigitalTwinObject = {
  id: string
  rackId?: string | null
  externalCode: string
  label: string
  kind: LayoutObjectKind
  podCode: string
  rowCode: 'UPPER' | 'LOWER'
  sequence: number
  rackNumber: number | null
  status: RackOperationalStatus
  customer: string | null
  customerCode?: string | null
  widthM: number
  depthM: number
  heightM: number
  position: Vector3Record
  rotationY: number
  sourceCell: string
  rackType?: string | null
  capacityU?: number | null
  usedU?: number | null
  powerDrawKw?: number | null
  temperatureC?: number | null
  humidityPercent?: number | null
  networkPortsActive?: number | null
  notes?: string | null
  ownerName?: string | null
  hod?: string | null
  contactDetails?: string | null
  serviceable?: boolean
  verified: boolean
  source: string
  operationalSource?: string | null
  operationalUpdatedAt?: string | null
}

export type PodSummary = { total: number; reserved: number; occupied: number; available: number }
export type DigitalTwinPod = {
  code: string
  summary: PodSummary
  rows: { upper: DigitalTwinObject[]; lower: DigitalTwinObject[] }
}

export type RoomCalibration = {
  centralAisleM: number
  interPodAisleM: number
  perimeterM: number
  wallHeightM: number
  doorWidthM: number
  roomWidthM: number
  roomDepthM: number
  entranceX: number
  entranceZ: number
}

export type RoomDigitalTwin = {
  id: string
  schemaVersion: number
  center: { id?: string; code: string; name: string; city: string }
  floor: { id?: string; code: string; name: string }
  room: { id?: string; code: string; name: string }
  source: { fileName: string; sha256: string; sheets: string[] }
  layoutMode: 'surveyed' | 'schematic'
  calibration: RoomCalibration
  aggregate: PodSummary
  pods: DigitalTwinPod[]
  objects: DigitalTwinObject[]
}

export type RackInspection = DigitalTwinObject & {
  centerCode: string
  floorName: string
  roomName: string
}

export type TwinFilters = {
  pod: string
  customer: string
  status: string
  query: string
}

export type SceneQuality = 'performance' | 'balanced' | 'high'
export type TwinVisualMode = 'standard' | 'holographic'

export type OverviewSceneProfile = {
  requestedQuality: SceneQuality
  effectiveQuality: SceneQuality
  detailedAssets: boolean
  shadows: boolean
  postProcessing: boolean
  environmentDetail: 'minimal' | 'standard' | 'full'
  fallbackReason: string | null
}

export type DecorativeSceneObject = {
  id: string
  kind: 'cooling_unit' | 'electrical_cabinet' | 'safety_fence' | 'fire_suppression' | 'cable_tray'
  position: Vector3Record
  scale: Vector3Record
  rotationY: number
  verified: false
  interactive: false
}

export type AssetManifestEntry = {
  id: string
  objectKinds: LayoutObjectKind[]
  modelUrl: string | null
  generator: string | null
  author: string
  sourceUrl: string
  license: string
  licenseUrl: string
  lod: 'room' | 'inspection' | 'procedural'
  maxTextureSize: number | null
}

export type RackInstanceState = {
  objectId: string
  externalCode: string
  instanceIndex: number
  status: RackOperationalStatus
  dimmed: boolean
  selected: boolean
  hovered: boolean
}

export type RackRenderBatch = {
  key: string
  podCode: string
  rowCode: DigitalTwinObject['rowCode']
  items: DigitalTwinObject[]
  instances: RackInstanceState[]
}

export type ScenePerformanceBudget = {
  targetFps: number
  minimumOnePercentFps: number
  maximumDrawCalls: number
  maximumInitialAssetBytes: number
  maximumDevicePixelRatio: number
}

export type ScenePerformanceSample = {
  fps: number
  frameMs: number
  drawCalls: number
  triangles: number
  geometries: number
  textures: number
}

export type ExploreInputState = {
  forward: boolean
  backward: boolean
  left: boolean
  right: boolean
  sprint: boolean
}

export type FocusedRack = {
  item: DigitalTwinObject | null
  distanceM: number | null
}

export type ArcadeSessionState = {
  active: boolean
  paused: boolean
  phase: 'restore-a' | 'restore-b' | 'retrieve-rifle' | 'holdout' | 'retrieve-shotgun' | 'purge' | 'boss' | 'extraction' | 'endless' | 'complete' | 'failed'
  objective: string
  objectiveProgress: number
  objectiveTarget: number
  checkpoint: string
  wave: number
  score: number
  health: number
  weapon: 'pistol' | 'rifle' | 'shotgun'
  weaponLabel: string
  weaponState: 'ready' | 'firing' | 'reloading' | 'switching' | 'empty'
  ammo: number
  reserveAmmo: number
  kills: number
  enemies: number
  bossHealth: number | null
  damageFlash: number
  completed: boolean
  gameOver: boolean
}
