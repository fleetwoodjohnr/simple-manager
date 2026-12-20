import { useRef, useState } from 'react'
import type { DesktopChange, DesktopWidgets, WidgetRect } from '../../shared/ipc-types'
import { settlePosition, settleResize, setLayoutTuning } from '../../../packaging/gnome-extension/studio/layoutLogic.js'
import { Btn, Card, cx, inputCls } from '../ui'

type Layout = WidgetRect[]
function geometry({ x, y, width, height, monitor }: WidgetRect) {
  return { x, y, width, height, monitor }
}
type Drag = { start: Layout; x: number; y: number; resize: boolean; index: number; scale: number; pointer: number }

export function WidgetCanvas({
  data,
  send,
  busy,
  grid,
  snap
}: {
  data: DesktopWidgets
  send: (change: DesktopChange, message: string) => Promise<void>
  busy: boolean
  grid: number
  snap: number
}) {
  const [selected, select] = useState(0)
  const [steps, setSteps] = useState<Layout[]>(() => [data.widgets.map(geometry)])
  const [cursor, seek] = useState(0)
  const [live, setLive] = useState<Layout | null>(null)
  const drag = useRef<Drag | null>(null)
  const board = useRef<HTMLDivElement>(null)
  const layout = live ?? steps[cursor]
  const current = layout[selected]
  if (!current) return null
  const changes = layout.flatMap((after, i) =>
    JSON.stringify(after) === JSON.stringify(steps[0][i]) ? [] : [{ id: data.widgets[i].id, before: steps[0][i], after }]
  )
  const bounds = { x: 0, y: 0, width: window.screen.width, height: window.screen.height }
  const commit = (next: Layout) => {
    if (JSON.stringify(next) === JSON.stringify(steps[cursor])) return
    const stack = [...steps.slice(0, cursor + 1), next]
    if (stack.length > 80) stack.splice(1, 1)
    setSteps(stack)
    seek(stack.length - 1)
  }
  function move(start: Layout, i: number, dx: number, dy: number, resize: boolean) {
    const w = start[i]
    let { x, y, width, height } = w
    const peers = start.filter((p, j) => i !== j && data.widgets[j].enabled && w.monitor === p.monitor)
    setLayoutTuning({ grid, snap_distance: snap })
    if (resize) {
      ;[x, y, width, height] = settleResize(bounds, x, y, width + dx, height + dy, 1, 1, peers)
    } else {
      ;[x, y] = settlePosition(bounds, x + dx, y + dy, width, height, peers)
    }
    return start.map((p, j) => (j === i ? { ...p, x, y, width, height } : p))
  }
  return (
    <Card
      title="Arrange widgets"
      className="mb-3"
      actions={
        <div className="flex gap-1">
          <Btn size="sm" disabled={!cursor || busy} onClick={() => seek(cursor - 1)}>
            Undo
          </Btn>
          <Btn size="sm" disabled={cursor === steps.length - 1 || busy} onClick={() => seek(cursor + 1)}>
            Redo
          </Btn>
          <Btn
            variant="primary"
            size="sm"
            disabled={busy || !changes.length || !!live}
            onClick={() => void send({ op: 'widget-geometry', changes }, 'Widget layout saved.')}
          >
            Apply layout ({changes.length})
          </Btn>
        </div>
      }
    >
      <p className="mb-2 text-xs text-text-2">
        Drag to move or use the corner to resize. Arrow keys move the selected card. Shift + arrows resize it. Grid {grid} px. Preview uses this screen’s
        dimensions ({bounds.width} × {bounds.height}).
      </p>
      <div
        ref={board}
        className="relative isolate touch-none overflow-hidden rounded-lg bg-linear-to-br from-indigo-950 via-indigo-800 to-fuchsia-800"
        style={{ aspectRatio: bounds.width + '/' + bounds.height }}
      >
        {layout.map((w, i) => {
          const widget = data.widgets[i]
          if (w.monitor !== current.monitor || !widget.enabled) return null
          return (
            <button
              key={widget.id}
              disabled={busy}
              aria-label={'Position ' + widget.title + ' ' + (i + 1) + (widget.locked ? ' (locked)' : '')}
              aria-pressed={selected === i}
              className={cx(
                widget.locked ? 'cursor-not-allowed' : 'cursor-move',
                'absolute touch-none overflow-hidden rounded-lg border bg-slate-950/75 text-xs text-white shadow-lg',
                selected === i ? 'z-10 border-white ring-2 ring-sky-300' : 'border-white/40'
              )}
              style={{
                left: (w.x / bounds.width) * 100 + '%',
                top: (w.y / bounds.height) * 100 + '%',
                width: (w.width / bounds.width) * 100 + '%',
                height: (w.height / bounds.height) * 100 + '%'
              }}
              onFocus={() => select(i)}
              onKeyDown={(e) => {
                const delta: Record<string, number[]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }
                const d = delta[e.key]
                if (!d || widget.locked) return
                e.preventDefault()
                const step = Math.max(grid, snap + 1)
                commit(move(layout, i, d[0] * step, d[1] * step, e.shiftKey))
              }}
              onPointerDown={(e) => {
                select(i)
                if (e.button !== 0 || drag.current || widget.locked) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = {
                  start: layout,
                  x: e.clientX,
                  y: e.clientY,
                  resize: !!(e.target as HTMLElement).closest('[data-resize]'),
                  index: i,
                  scale: bounds.width / board.current!.clientWidth,
                  pointer: e.pointerId
                }
              }}
              onPointerMove={(e) => {
                const d = drag.current
                if (d?.pointer !== e.pointerId) return
                setLive(move(d.start, d.index, (e.clientX - d.x) * d.scale, (e.clientY - d.y) * d.scale, d.resize))
              }}
              onPointerUp={(e) => {
                if (drag.current?.pointer !== e.pointerId) return
                if (live) commit(live)
                setLive(null)
                drag.current = null
              }}
              onLostPointerCapture={() => {
                drag.current = null
                setLive(null)
              }}
            >
              {widget.title}
              <span data-resize className="absolute right-0 bottom-0 size-5 cursor-se-resize border-r-4 border-b-4 border-white" />
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <select aria-label="Selected widget" className={cx(inputCls, 'max-w-44')} value={selected} onChange={(e) => select(Number(e.target.value))}>
          {data.widgets.map((w, i) => (
            <option key={w.id} value={i}>
              {i + 1}. {w.title}
              {w.enabled ? '' : ' (hidden)'}
            </option>
          ))}
        </select>
        <select
          aria-label="Layout display"
          className={cx(inputCls, 'max-w-40')}
          value={current.monitor}
          disabled={busy}
          onChange={(e) => commit(layout.map((p, i) => (i === selected ? { ...p, monitor: e.target.value === '0' ? 0 : e.target.value } : p)))}
        >
          <option value="0">Main display</option>
          {data.monitors.map((m) => (
            <option key={m}>{m}</option>
          ))}
          {current.monitor !== 0 && !data.monitors.includes(String(current.monitor)) && <option value={current.monitor}>Disconnected</option>}
        </select>
        <span className="tabular-nums text-text-2" aria-live="polite">
          X {current.x} · Y {current.y} · {current.width} × {current.height}
        </span>
        <Btn size="sm" disabled={busy || !changes.length} onClick={() => seek(0)}>
          Discard layout
        </Btn>
      </div>
      {changes.length > 0 && (
        <p className="mt-2 text-xs text-text-2">
          Save the layout before changing other widget settings. Reloading the widget list discards pending positions.
        </p>
      )}
    </Card>
  )
}
