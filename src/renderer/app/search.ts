// Command palette matching: plain phrases ("free up storage") find the right place without exact names.
export interface Searchable {
  label: string
  keywords: string[]
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const STOP = new Set(['my', 'the', 'a', 'an', 'to', 'for', 'is', 'of', 'all', 'i', 'can', 'how', 'do', 'what'])

/** 0 = no match; higher is better. */
export function score(query: string, item: Searchable): number {
  const q = norm(query)
  if (!q) return 1
  const label = norm(item.label)
  const keys = item.keywords.map(norm)
  if (label === q) return 100
  if (label.startsWith(q)) return 90
  if (keys.includes(q)) return 85
  if (label.includes(q)) return 70
  if (keys.some((k) => k.startsWith(q) || q.startsWith(k))) return 60
  // Words of the query that appear somewhere in the label or keywords.
  const words = q.split(' ').filter((w) => !STOP.has(w))
  const hay = [label, ...keys].join(' ')
  const hits = words.filter((w) => hay.includes(w)).length
  if (hits && hits === words.length) return 40 + Math.min(hits, 10)
  // At least half the words ("install vlc" → Applications, from "install firefox").
  if (hits && hits * 2 >= words.length) return 20 + Math.min(hits, 10)
  return 0
}

export function rank<T extends Searchable>(query: string, items: T[]): T[] {
  return items
    .map((item, i) => ({ item, s: score(query, item), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item)
}
