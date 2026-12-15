declare module '*/studio/layoutLogic.js' {
  type Rect = { x: number; y: number; width: number; height: number }
  export function settlePosition(monitor: Rect, x: number, y: number, width: number, height: number, peers: Rect[]): [number, number]
  export function settleResize(
    monitor: Rect,
    x: number,
    y: number,
    width: number,
    height: number,
    horizontal: number,
    vertical: number,
    peers: Rect[]
  ): [number, number, number, number]
  export function setLayoutTuning(options: { grid: number; snap_distance: number }): void
}
