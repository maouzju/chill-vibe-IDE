import { realpath, readdir, open } from 'node:fs/promises'
import path from 'node:path'
import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { BlockList, isIPv4 } from 'node:net'

const reserved = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16],
  ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3],
]) reserved.addSubnet(ip, bits)

async function download(url) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw Error('Public HTTPS only')
  let { address } = await lookup(url.hostname, { family: 4 })
  // Fake-IP proxies synthesize benchmarking addresses. Verify a public A record
  // separately and connect to it, never to the synthetic or a private address.
  if (/^198\.1[89]\./.test(address) && !/^[0-9.]+$/.test(url.hostname)) {
    const dns = await fetch('https://dns.google/resolve?type=A&name=' + encodeURIComponent(url.hostname),
      { redirect: 'error', signal: AbortSignal.timeout(6000) })
    const answers = (await dns.json()).Answer ?? []
    address = answers.find(row => row.type === 1 && isIPv4(row.data))?.data
    if (!address) throw Error('Public DNS unavailable')
  }
  if (reserved.check(address)) throw Error('Public addresses only')
  // Connect to the checked address, keeping the original TLS name. Never follow redirects.
  return new Promise((resolve, reject) => {
    const request = get(url, {
      agent: false, family: 4, lookup: (_, options, cb) => cb(null, address, 4),
      signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'ChillVibe/1.0', 'Accept-Encoding': 'identity' },
    }, response => {
      if (response.statusCode !== 200 || !/^(text\/|application\/(rss\+xml|xml|json|xhtml\+xml))/i.test(response.headers['content-type'] ?? '')) {
        response.destroy()
        reject(Error('Unsupported page or HTTP ' + response.statusCode))
        return
      }
      let text = ''
      response.setEncoding('utf8')
      response.on('data', part => {
        text += part
        if (text.length > 512000) {
          resolve(text.slice(0,512000))
          response.destroy()
        }
      })
      response.on('end', () => resolve(text))
      response.on('error', reject)
    })
    request.on('error', reject)
  })
}

function plain(html) {
  return html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]{1,2048}>/g, ' ').replaceAll('&amp;', '&').replaceAll('&quot;', '"')
    .replaceAll('&nbsp;', ' ').replace(/\s+/g, ' ').trim()
}

function denied(name) {
  return name.startsWith('.') || /^(node_modules|credentials|id_rsa|id_ed25519)(\.|$)|\.(pem|key|pfx)$/i.test(name)
}

export async function toolResult(tool, arg, web, offset = 0) {
  if (web && tool === 'web_search') {
    const rss = await download(new URL('https://www.bing.com/search?format=rss&q=' + encodeURIComponent(arg)))
    return [...rss.matchAll(/<item>([\s\S]+?)<\/item>/g)].slice(0,5)
      .map(([,item]) => plain(item.replace(/<description>[\s\S]*?<\/description>/g, ''))).join('\n') || 'No results'
  }
  if (web && tool === 'web_read') return plain(await download(new URL(arg))).slice(offset, offset + 6000)
  if (!['list','read','find'].includes(tool)) throw Error('Tool unavailable')
  const root = await realpath(process.cwd())
  const file = tool === 'find' ? '.' : arg
  if (path.isAbsolute(file) || /[:\0]/.test(file) || file.split(/[\\/]/).includes('..')) throw Error('Invalid path')
  const target = await realpath(path.resolve(root, file))
  const relative = path.relative(root, target)
  if (path.isAbsolute(relative) || relative.split(path.sep).some(denied)) throw Error('Outside allowed files')
  if (tool === 'read') {
    const handle = await open(target, 'r')
    try {
      if (!(await handle.stat()).isFile()) throw Error('Not a file')
      const data = Buffer.alloc(24576)
      const { bytesRead } = await handle.read(data, 0, data.length, offset)
      if (data.subarray(0,bytesRead).includes(0)) throw Error('Binary file')
      return data.toString('utf8',0,bytesRead)
    } finally { await handle.close() }
  }
  const queue = [target]
  const hits = []
  for (let i = 0; i < queue.length && i < 150 && hits.length < 150; i++) {
    const dir = queue[i]
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (denied(item.name) || item.isSymbolicLink()) continue
      const full = path.join(dir,item.name)
      if (tool === 'find' && item.isDirectory()) queue.push(full)
      if (tool === 'list' || item.name.toLowerCase().includes(arg.toLowerCase())) {
        hits.push(path.relative(root,full) + (item.isDirectory() ? '/' : ''))
        if (hits.length >= 150) break
      }
    }
  }
  return hits.join('\n') || '(empty)'
}
