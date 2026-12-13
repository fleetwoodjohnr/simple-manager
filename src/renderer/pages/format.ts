/** Decimal units, as the GNOME and macOS file managers show them. */
export function bytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000
    i++
  }
  return `${i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}

export function duration(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const part = (v: number, unit: string) => `${v} ${unit}${v === 1 ? '' : 's'}`
  if (d) return `${part(d, 'day')}, ${part(h, 'hour')}`
  if (h) return `${part(h, 'hour')}, ${part(m, 'minute')}`
  return part(m, 'minute')
}
