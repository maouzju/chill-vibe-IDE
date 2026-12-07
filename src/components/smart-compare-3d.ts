export type SmartCompare3DKind =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'cone'
  | 'torus'
  | 'octahedron'

export type Vec3 = readonly [number, number, number]

export type SmartCompare3DPart = {
  kind: SmartCompare3DKind
  pos: Vec3
  rot: Vec3
  scale: Vec3
  color: string
  emissive?: string
  opacity?: number
}

export type MeshTriangle = {
  a: Vec3
  b: Vec3
  c: Vec3
  color: string
  emissive?: string
  opacity: number
}

export type ProjectedFace = {
  points: readonly [readonly [number, number], readonly [number, number], readonly [number, number]]
  depth: number
  fillStyle: string
  strokeStyle: string
  opacity: number
}

const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]]
const cross = (u: Vec3, v: Vec3): Vec3 => [
  u[1] * v[2] - u[2] * v[1],
  u[2] * v[0] - u[0] * v[2],
  u[0] * v[1] - u[1] * v[0],
]
const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
const normalize = (v: Vec3): Vec3 => {
  const len = Math.hypot(v[0], v[1], v[2])
  return len > 1e-6 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 1, 0]
}

const parseHexRgb = (hex: string): readonly [number, number, number] => {
  const clean = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      Number.parseInt(clean[0]! + clean[0]!, 16),
      Number.parseInt(clean[1]! + clean[1]!, 16),
      Number.parseInt(clean[2]! + clean[2]!, 16),
    ]
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ]
  }
  return [148, 163, 184]
}

const clampByte = (value: number) => Math.max(0, Math.min(255, Math.round(value)))

const rotateEulerXyz = (v: Vec3, rot: Vec3): Vec3 => {
  const [rx, ry, rz] = rot
  let [x, y, z] = v

  if (rx !== 0) {
    const cx = Math.cos(rx)
    const sx = Math.sin(rx)
    const ny = y * cx - z * sx
    const nz = y * sx + z * cx
    y = ny
    z = nz
  }
  if (ry !== 0) {
    const cy = Math.cos(ry)
    const sy = Math.sin(ry)
    const nx = x * cy + z * sy
    const nz = -x * sy + z * cy
    x = nx
    z = nz
  }
  if (rz !== 0) {
    const cz = Math.cos(rz)
    const sz = Math.sin(rz)
    const nx = x * cz - y * sz
    const ny = x * sz + y * cz
    x = nx
    y = ny
  }

  return [x, y, z]
}

const transformVertex = (v: Vec3, part: SmartCompare3DPart): Vec3 => {
  const scaled: Vec3 = [v[0] * part.scale[0], v[1] * part.scale[1], v[2] * part.scale[2]]
  const rotated = rotateEulerXyz(scaled, part.rot)
  return [rotated[0] + part.pos[0], rotated[1] + part.pos[1], rotated[2] + part.pos[2]]
}

const pushQuad = (
  out: Array<readonly [Vec3, Vec3, Vec3]>,
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
  v3: Vec3,
) => {
  out.push([v0, v1, v2], [v0, v2, v3])
}

const buildUnitBox = (): Array<readonly [Vec3, Vec3, Vec3]> => {
  const h = 0.5
  const verts: Vec3[] = [
    [-h, -h, h],
    [h, -h, h],
    [h, h, h],
    [-h, h, h],
    [-h, -h, -h],
    [h, -h, -h],
    [h, h, -h],
    [-h, h, -h],
  ]
  const tris: Array<readonly [Vec3, Vec3, Vec3]> = []
  pushQuad(tris, verts[0]!, verts[1]!, verts[2]!, verts[3]!) // +Z
  pushQuad(tris, verts[5]!, verts[4]!, verts[7]!, verts[6]!) // -Z
  pushQuad(tris, verts[1]!, verts[5]!, verts[6]!, verts[2]!) // +X
  pushQuad(tris, verts[4]!, verts[0]!, verts[3]!, verts[7]!) // -X
  pushQuad(tris, verts[3]!, verts[2]!, verts[6]!, verts[7]!) // +Y
  pushQuad(tris, verts[4]!, verts[5]!, verts[1]!, verts[0]!) // -Y
  return tris
}

const buildUnitOctahedron = (): Array<readonly [Vec3, Vec3, Vec3]> => {
  const r = 0.5
  const top: Vec3 = [0, r, 0]
  const bot: Vec3 = [0, -r, 0]
  const ring: Vec3[] = [
    [r, 0, 0],
    [0, 0, r],
    [-r, 0, 0],
    [0, 0, -r],
  ]
  const tris: Array<readonly [Vec3, Vec3, Vec3]> = []
  for (let i = 0; i < 4; i += 1) {
    const a = ring[i]!
    const b = ring[(i + 1) % 4]!
    tris.push([top, b, a])
    tris.push([bot, a, b])
  }
  return tris
}

const buildUnitCylinder = (segments = 12): Array<readonly [Vec3, Vec3, Vec3]> => {
  const r = 0.5
  const h = 0.5
  const topCenter: Vec3 = [0, h, 0]
  const botCenter: Vec3 = [0, -h, 0]
  const tris: Array<readonly [Vec3, Vec3, Vec3]> = []
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2
    const a1 = ((i + 1) / segments) * Math.PI * 2
    const x0 = Math.cos(a0) * r
    const z0 = Math.sin(a0) * r
    const x1 = Math.cos(a1) * r
    const z1 = Math.sin(a1) * r
    const t0: Vec3 = [x0, h, z0]
    const t1: Vec3 = [x1, h, z1]
    const b0: Vec3 = [x0, -h, z0]
    const b1: Vec3 = [x1, -h, z1]
    pushQuad(tris, b1, b0, t0, t1)
    tris.push([topCenter, t1, t0])
    tris.push([botCenter, b0, b1])
  }
  return tris
}

const buildUnitCone = (segments = 12): Array<readonly [Vec3, Vec3, Vec3]> => {
  const r = 0.5
  const h = 0.5
  const apex: Vec3 = [0, h, 0]
  const botCenter: Vec3 = [0, -h, 0]
  const tris: Array<readonly [Vec3, Vec3, Vec3]> = []
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2
    const a1 = ((i + 1) / segments) * Math.PI * 2
    const b0: Vec3 = [Math.cos(a0) * r, -h, Math.sin(a0) * r]
    const b1: Vec3 = [Math.cos(a1) * r, -h, Math.sin(a1) * r]
    tris.push([apex, b1, b0])
    tris.push([botCenter, b0, b1])
  }
  return tris
}

const buildUnitSphere = (latSteps = 7, lonSteps = 12): Array<readonly [Vec3, Vec3, Vec3]> => {
  const r = 0.5
  const pointAt = (lat: number, lon: number): Vec3 => {
    const phi = (lat / latSteps) * Math.PI
    const theta = (lon / lonSteps) * Math.PI * 2
    const sinPhi = Math.sin(phi)
    return [r * sinPhi * Math.cos(theta), r * Math.cos(phi), r * sinPhi * Math.sin(theta)]
  }
  const tris: Array<readonly [Vec3, Vec3, Vec3]> = []
  for (let lat = 0; lat < latSteps; lat += 1) {
    for (let lon = 0; lon < lonSteps; lon += 1) {
      const p00 = pointAt(lat, lon)
      const p10 = pointAt(lat + 1, lon)
      const p11 = pointAt(lat + 1, lon + 1)
      const p01 = pointAt(lat, lon + 1)
      if (lat > 0) {
        tris.push([p00, p01, p11])
      }
      if (lat < latSteps - 1) {
        tris.push([p00, p11, p10])
      }
    }
  }
  return tris
}

const buildUnitTorus = (majorSegs = 14, minorSegs = 8): Array<readonly [Vec3, Vec3, Vec3]> => {
  const majorR = 0.36
  const minorR = 0.14
  const pointAt = (i: number, j: number): Vec3 => {
    const u = (i / majorSegs) * Math.PI * 2
    const v = (j / minorSegs) * Math.PI * 2
    const cosU = Math.cos(u)
    const sinU = Math.sin(u)
    const cosV = Math.cos(v)
    const sinV = Math.sin(v)
    const ringR = majorR + minorR * cosV
    return [ringR * cosU, minorR * sinV, ringR * sinU]
  }
  const tris: Array<readonly [Vec3, Vec3, Vec3]> = []
  for (let i = 0; i < majorSegs; i += 1) {
    for (let j = 0; j < minorSegs; j += 1) {
      const p00 = pointAt(i, j)
      const p10 = pointAt(i + 1, j)
      const p11 = pointAt(i + 1, j + 1)
      const p01 = pointAt(i, j + 1)
      pushQuad(tris, p00, p01, p11, p10)
    }
  }
  return tris
}

const unitPrimitiveCache: Record<SmartCompare3DKind, Array<readonly [Vec3, Vec3, Vec3]>> = {
  box: buildUnitBox(),
  octahedron: buildUnitOctahedron(),
  cylinder: buildUnitCylinder(),
  cone: buildUnitCone(),
  sphere: buildUnitSphere(),
  torus: buildUnitTorus(),
}

export const buildThreeModelTriangles = (parts: readonly SmartCompare3DPart[]): MeshTriangle[] => {
  const triangles: MeshTriangle[] = []
  for (const part of parts) {
    const baseTris = unitPrimitiveCache[part.kind] ?? unitPrimitiveCache.box
    const opacity = typeof part.opacity === 'number' && Number.isFinite(part.opacity)
      ? Math.max(0.1, Math.min(1, part.opacity))
      : 1
    for (const [va, vb, vc] of baseTris) {
      triangles.push({
        a: transformVertex(va, part),
        b: transformVertex(vb, part),
        c: transformVertex(vc, part),
        color: part.color,
        emissive: part.emissive,
        opacity,
      })
    }
  }
  return triangles
}

export const buildProjectedMeshFaces = (
  triangles: readonly MeshTriangle[],
  viewport: {
    width: number
    height: number
    yaw: number
    pitch: number
    zoom?: number
  },
): ProjectedFace[] => {
  if (triangles.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    return []
  }

  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity

  for (const tri of triangles) {
    for (const p of [tri.a, tri.b, tri.c]) {
      if (p[0] < minX) minX = p[0]
      if (p[1] < minY) minY = p[1]
      if (p[2] < minZ) minZ = p[2]
      if (p[0] > maxX) maxX = p[0]
      if (p[1] > maxY) maxY = p[1]
      if (p[2] > maxZ) maxZ = p[2]
    }
  }

  const centerX = (minX + maxX) * 0.5
  const centerY = (minY + maxY) * 0.5
  const centerZ = (minZ + maxZ) * 0.5
  const span = Math.max(0.001, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ))
  const normScale = 3.15 / span

  const cosY = Math.cos(viewport.yaw)
  const sinY = Math.sin(viewport.yaw)
  const cosP = Math.cos(viewport.pitch)
  const sinP = Math.sin(viewport.pitch)
  const cameraDist = 4.2 / (viewport.zoom ?? 1)
  const focal = Math.min(viewport.width, viewport.height) * 1.15
  const halfW = viewport.width * 0.5
  const halfH = viewport.height * 0.5

  const keyLight = normalize([0.55, 0.78, 0.62])
  const rimLight = normalize([-0.68, 0.35, -0.58])

  const toCamera = (p: Vec3): Vec3 => {
    const nx = (p[0] - centerX) * normScale
    const ny = (p[1] - centerY) * normScale
    const nz = (p[2] - centerZ) * normScale
    // Yaw around Y
    const rx = nx * cosY + nz * sinY
    const rz = -nx * sinY + nz * cosY
    // Pitch around X
    const ry = ny * cosP - rz * sinP
    const cz = ny * sinP + rz * cosP
    return [rx, ry, cz]
  }

  const faces: ProjectedFace[] = []

  for (const tri of triangles) {
    const a = toCamera(tri.a)
    const b = toCamera(tri.b)
    const c = toCamera(tri.c)

    const depthA = cameraDist - a[2]
    const depthB = cameraDist - b[2]
    const depthC = cameraDist - c[2]
    if (depthA <= 0.25 || depthB <= 0.25 || depthC <= 0.25) {
      continue
    }

    const normal = normalize(cross(sub(b, a), sub(c, a)))
    const centroid: Vec3 = [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3,
    ]
    const viewDir = normalize([-centroid[0], -centroid[1], cameraDist - centroid[2]])
    const facing = dot(normal, viewDir)
    if (facing <= -0.02) {
      continue
    }

    const pA: readonly [number, number] = [halfW + (a[0] / depthA) * focal, halfH - (a[1] / depthA) * focal]
    const pB: readonly [number, number] = [halfW + (b[0] / depthB) * focal, halfH - (b[1] / depthB) * focal]
    const pC: readonly [number, number] = [halfW + (c[0] / depthC) * focal, halfH - (c[1] / depthC) * focal]

    const key = Math.max(0, dot(normal, keyLight))
    const rim = Math.max(0, dot(normal, rimLight))
    const skyBounce = (normal[1] + 1) * 0.5
    const intensity = 0.44 + key * 0.5 + skyBounce * 0.12 + rim * 0.1

    const [r, g, bl] = parseHexRgb(tri.color)
    const [er, eg, eb] = tri.emissive ? parseHexRgb(tri.emissive) : [0, 0, 0]
    const emissiveGain = tri.emissive ? 0.32 : 0
    const fr = clampByte(r * intensity + er * emissiveGain)
    const fg = clampByte(g * intensity + eg * emissiveGain)
    const fb = clampByte(bl * intensity + eb * emissiveGain)

    faces.push({
      points: [pA, pB, pC],
      depth: (depthA + depthB + depthC) / 3,
      fillStyle: `rgb(${fr}, ${fg}, ${fb})`,
      strokeStyle: `rgba(${clampByte(fr * 0.88)}, ${clampByte(fg * 0.88)}, ${clampByte(fb * 0.88)}, 0.35)`,
      opacity: tri.opacity,
    })
  }

  faces.sort((left, right) => right.depth - left.depth)
  return faces
}
