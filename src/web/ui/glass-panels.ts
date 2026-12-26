import type { GlassPanel } from '../scene/glass.js';

type Look = Pick<GlassPanel, 'bezel' | 'frost' | 'tint'>;

/** Looks by purpose. Panels people read are frosted and dark; the lens is clear. */
const LOOKS: Record<string, Look> = {
  panel: { bezel: 30, frost: 3, tint: 0.6 },
  bar: { bezel: 22, frost: 2.4, tint: 0.46 },
  callout: { bezel: 17, frost: 2.6, tint: 0.74 },
  lens: { bezel: 26, frost: 0, tint: 0 },
};

/** Reads the glass from the page itself: any element with data-glass is drawn as glass where it stands. */
export function readPanels(root: HTMLElement): GlassPanel[] {
  const panels: GlassPanel[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('[data-glass]')) {
    const opacity = Number(el.dataset.opacity ?? 1);
    if (opacity <= 0.01 || el.hidden) continue;
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const look = LOOKS[el.dataset.glass!] ?? LOOKS.panel!;
    // Sizes in CSS do not include `zoom`; the rectangle on screen does.
    const style = getComputedStyle(el);
    const scale = Number(style.zoom) || 1;
    const [x, y, zoom] = (el.dataset.lens ?? '').split(',').map(Number);
    panels.push({
      x: r.left, y: r.top, w: r.width, h: r.height, opacity, ...look, bezel: look.bezel * scale,
      radius: (parseFloat(style.borderTopLeftRadius) || 0) * scale,
      lens: zoom ? { x: x!, y: y!, zoom } : undefined,
    });
  }
  return panels;
}
