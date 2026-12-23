import { isReflectionPrompt } from '../shared/reflection.js'

// 只保存字符组合的哈希位，不存会话原文。中文常用两字词，英文和代码也可以搜任意子串。
// 筛选允许少量误中，候选仍需原文核验；缺失旧索引时由目录维护分批补建。
const mix = (a: number, b: number, c: number) => {
  let h = Math.imul(a + 1, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35) ^ Math.imul(c + 1, 0x27d4eb2f)
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  return (h ^ (h >>> 15)) >>> 0
}

export const buildContentIndex = (messages: readonly { content?: unknown }[]) => {
  const size = messages.reduce((n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0), 0)
  const bits = Buffer.alloc(Math.min(32768, Math.max(256, 2 ** Math.ceil(Math.log2(size)))))
  const mask = bits.length - 1
  const add = (hash: number) => {
    const i = (hash >>> 3) & mask
    bits[i] = bits[i]! | (1 << (hash & 7))
  }
  for (const message of messages) {
    if (typeof message?.content !== 'string' || isReflectionPrompt(message)) continue
    const text = message.content.toLocaleLowerCase()
    let prev = -1
    let older = -1
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      add(mix(-1,-1,c))
      if (i) add(mix(-1,prev,c))
      if (i > 1) add(mix(older,prev,c))
      older = prev
      prev = c
    }
  }
  return bits.toString('base64')
}

export const queryHashes = (query: string) => {
  const hashes: number[] = []
  for (let i = 0; i < Math.min(query.length, 64); i++) {
    const c = query.charCodeAt(i)
    hashes.push(mix(-1,-1,c))
    if (i) hashes.push(mix(-1,query.charCodeAt(i-1),c))
    if (i > 1) hashes.push(mix(query.charCodeAt(i-2),query.charCodeAt(i-1),c))
  }
  return hashes.reverse()
}

export const possibleHit = (signature: string | undefined, hashes: number[]) => {
  if (!signature) return false
  // 对 base64 直接寻址，不在每次输入时解码整个索引。
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const length = Math.floor(signature.length * 3 / 4) - (signature.endsWith('==') ? 2 : signature.endsWith('=') ? 1 : 0)
  return hashes.every(hash => {
    const bit = (((hash >>> 3) & (length - 1)) << 3) + 7 - (hash & 7)
    return (alphabet.indexOf(signature[Math.floor(bit / 6)]!) & (1 << (5 - bit % 6))) !== 0
  })
}
