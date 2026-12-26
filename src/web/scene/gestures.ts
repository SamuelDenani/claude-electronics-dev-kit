/**
 * The Mac convention of 3D tools: two fingers orbit, Shift with two fingers pans, a pinch zooms. A mouse wheel zooms.
 * The browser sends all of them as `wheel`.
 */
export interface Wheel { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; deltaX: number; deltaMode: number; wheelDeltaY?: number }

/** A wheel clicks in whole notches of 120 and only one way. A finger does neither for long. */
export const fromMouseWheel = (e: Wheel): boolean =>
  e.deltaMode !== 0 || (e.deltaX === 0 && Boolean(e.wheelDeltaY) && e.wheelDeltaY! % 120 === 0);

export function gestureOf(e: Wheel, mouse: boolean): 'zoom' | 'pan' | 'orbit' {
  if (e.ctrlKey || e.metaKey) return 'zoom';
  if (e.shiftKey) return 'pan';
  return mouse ? 'zoom' : 'orbit';
}
