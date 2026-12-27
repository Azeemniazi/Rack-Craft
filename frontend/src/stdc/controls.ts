import { Vector3 } from 'three'

export function getCameraRight(forward: Vector3, up = new Vector3(0, 1, 0)) {
  return new Vector3().crossVectors(forward, up).normalize()
}
