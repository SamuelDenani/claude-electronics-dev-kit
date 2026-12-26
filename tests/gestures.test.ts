import { describe, expect, it } from 'vitest';
import { fromMouseWheel, gestureOf, type Wheel } from '../src/web/scene/gestures.js';

const wheel = (over: Partial<Wheel>): Wheel => ({ ctrlKey: false, metaKey: false, shiftKey: false, deltaX: 0, deltaMode: 0, ...over });
const read = (e: Wheel) => gestureOf(e, fromMouseWheel(e));

describe('wheel events on a Mac', () => {
  it('orbit with two fingers, pan with Shift, zoom with a pinch', () => {
    expect(read(wheel({ deltaX: -4, wheelDeltaY: 9 }))).toBe('orbit');
    expect(read(wheel({ wheelDeltaY: -12 }))).toBe('orbit');
    expect(read(wheel({ shiftKey: true, deltaX: 30 }))).toBe('pan');
    expect(read(wheel({ ctrlKey: true, wheelDeltaY: 120 }))).toBe('zoom');
  });
  it('zoom with a mouse wheel', () => {
    expect(read(wheel({ wheelDeltaY: -120 }))).toBe('zoom');
    expect(read(wheel({ deltaMode: 1 }))).toBe('zoom');
  });
});
