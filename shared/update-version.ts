export function parseVersionTag(tag: string): string | null {
  const stripped = tag.startsWith('v') ? tag.slice(1) : tag
  return /^\d+\.\d+\.\d+$/.test(stripped) ? stripped : null
}

export function isNewerVersion(latest: string, current: string): boolean {
  const candidate = parseVersionTag(latest)
  const installed = parseVersionTag(current)
  if (!candidate || !installed) return false
  const [a1, a2, a3] = candidate.split('.').map(Number)
  const [b1, b2, b3] = installed.split('.').map(Number)
  if (a1 !== b1) return a1 > b1
  if (a2 !== b2) return a2 > b2
  return a3 > b3
}
