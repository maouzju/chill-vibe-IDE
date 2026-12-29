export const normalizeWorkspaceRoot = (path: string) => {
  const value = path.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  if (!value && path.trim().startsWith('/')) return '/'
  return /^[A-Za-z]:|^\/\//.test(value) ? value.toLowerCase() : value
}
