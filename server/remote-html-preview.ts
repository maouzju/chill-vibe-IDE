import { createHash } from 'node:crypto'

// The artifact runs in an opaque origin. Granting allow-same-origin to make its
// localStorage work would also give it the monitor's URL, DOM and stored settings.
// Instead expose one bounded string map per link and file on this browser.
export function renderRemoteHtmlPreview(html: string, file: string, token: string) {
  const bucket = createHash('sha256').update(token).update('\0').update(file).digest('hex')
  const body = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  return String.raw`<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="/preview/">
<style>body{margin:0}iframe{display:block;width:100%;height:100vh;height:100dvh;border:0}</style>
<iframe sandbox="allow-scripts allow-downloads" referrerpolicy="no-referrer" data-document="${body}"></iframe>
<script>
const frame = document.querySelector('iframe')
const bucket = 'preview:${bucket}'
let saved = '[]'
try { saved = localStorage.getItem(bucket) || '[]' } catch {}
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.origin !== 'null') return
  const data = event.data?.previewStorage
  if (typeof data !== 'string' || data.length > 262144) return
  try { localStorage.setItem(bucket, data) } catch {}
})
function installStorage(serialized, hash) {
  let items = new Map()
  try { items = new Map(JSON.parse(serialized)) } catch {}
  function save() {
    const previewStorage = JSON.stringify([...items])
    if (previewStorage.length > 262144) throw new DOMException('Storage full', 'QuotaExceededError')
    parent.postMessage({ previewStorage }, '*')
  }
  Object.defineProperty(window, 'localStorage', { value: {
    get length() { return items.size },
    key(i) { return [...items.keys()][i] ?? null },
    getItem(k) { return items.get(String(k)) ?? null },
    setItem(k, v) { items.set(String(k), String(v)); save() },
    removeItem(k) { items.delete(String(k)); save() },
    clear() { items.clear(); save() }
  }})
  if (hash) addEventListener('DOMContentLoaded', () => document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView())
}
const args = JSON.stringify([saved, location.hash]).replaceAll('<', '\\u003c')
const bridge = '<script>(' + installStorage.toString() + ')(...' + args + ')<\/script>'
const original = frame.dataset.document
frame.removeAttribute('data-document')
frame.srcdoc = original.replace(/^(?:\s*<!doctype\s+html\s*>)?/i, start => start + bridge)
</script>`
}
