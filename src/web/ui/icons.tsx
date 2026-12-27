import type { ReactNode } from 'react';

const Svg = ({ children, size = 22 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const PART_ICONS: Record<string, ReactNode> = {
  'nodemcu-v3': <Svg><rect x="6" y="2.5" width="12" height="19" rx="1.5" /><rect x="8.6" y="5" width="6.8" height="7" rx=".6" /><path d="M10 21.5v-2.4h4v2.4M4 6v0M4 9v0M4 12v0M4 15v0M20 6v0M20 9v0M20 12v0M20 15v0" /></Svg>,
  'breadboard-400': <Svg><rect x="4" y="2.5" width="16" height="19" rx="1.5" /><path d="M12 2.5v19M7.5 6v0M9.5 6v0M7.5 10v0M9.5 10v0M7.5 14v0M9.5 14v0M7.5 18v0M9.5 18v0M14.5 6v0M16.5 6v0M14.5 10v0M16.5 10v0M14.5 14v0M16.5 14v0M14.5 18v0M16.5 18v0" /></Svg>,
  potentiometer: <Svg><circle cx="12" cy="10" r="7" /><path d="M12 10V5.4M8 16.5V21M12 17v4M16 16.5V21" /></Svg>,
  resistor: <Svg><path d="M2 12h4M18 12h4" /><rect x="6" y="8.5" width="12" height="7" rx="2.4" /><path d="M9.4 8.5v7M12 8.5v7M14.6 8.5v7" /></Svg>,
  led: <Svg><path d="M7.5 14V9a4.5 4.5 0 0 1 9 0v5M6 14h12M10 14v7.5M14 14v5.5" /></Svg>,
  ldr: <Svg><circle cx="12" cy="9.5" r="6.5" /><path d="M8.6 7h6.8M15.4 9.5H8.6M8.6 12h6.8M10 16v5.5M14 16v5.5" /></Svg>,
  'dc-motor': <Svg><rect x="6.5" y="4" width="11" height="13" rx="2" /><path d="M12 4V1.5M9.5 17v4.5M14.5 17v4.5" /></Svg>,
  'relay-2ch': <Svg><rect x="3" y="3" width="18" height="18" rx="1.5" /><rect x="5.6" y="6" width="5.4" height="8" /><rect x="13" y="6" width="5.4" height="8" /><path d="M9 18v0M12 18v0M15 18v0" /></Svg>,
  'mains-plug': <Svg><path d="M9 2.5V7M15 2.5V7M7 7h10v5a5 5 0 0 1-10 0zM12 17v4.5" /></Svg>,
  'ac-fan-motor': <Svg><circle cx="12" cy="10" r="7.5" /><circle cx="12" cy="10" r="1.6" /><path d="M7.5 17v4.5M10.5 17.5v4M13.5 17.5v4M16.5 17v4.5" /></Svg>,
  'slide-switch': <Svg><rect x="4" y="9" width="16" height="7" rx="1.5" /><path d="M7.5 9V5h4v4M8 16v5M12 16v5M16 16v5" /></Svg>,
  'push-button': <Svg><rect x="6" y="6" width="12" height="12" rx="1.5" /><circle cx="12" cy="12" r="3.2" /><path d="M6 8.5H3M6 15.5H3M18 8.5h3M18 15.5h3" /></Svg>,
  fuse: <Svg><path d="M2 12h4M18 12h4M6 12h12" /><rect x="6" y="8.5" width="12" height="7" rx="1.5" /></Svg>,
  'usb-charger': <Svg><path d="M9 2.5V6M15 2.5V6" /><rect x="6" y="6" width="12" height="13" rx="2" /><path d="M9.5 15.5h5M12 19v2.5" /></Svg>,
  'pc-psu': <Svg><rect x="3" y="5" width="18" height="14" rx="1.5" /><circle cx="9.5" cy="12" r="4" /><path d="M16.5 9.5v0M16.5 12v0M16.5 14.5v0" /></Svg>,
};

export const CircuitIcon = () => <Svg><rect x="7" y="7" width="10" height="10" rx="1.5" /><path d="M3 10h4M3 14h4M17 10h4M17 14h4M10 3v4M14 3v4M10 17v4M14 17v4" /></Svg>;
export const PlugIcon = () => <Svg><path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5" /></Svg>;
export const DetailsIcon = () => <Svg><rect x="4" y="3.5" width="16" height="17" rx="2" /><path d="M8 8.5h8M8 12h8M8 15.5h5" /></Svg>;
export const FeedIcon = () => <Svg><path d="M9 6h11M9 12h11M9 18h11M4.5 6v0M4.5 12v0M4.5 18v0" /></Svg>;
export const PlayIcon = () => <Svg><path d="M8 5l11 7-11 7z" /></Svg>;
export const PenIcon = () => <Svg><path d="M4 20l1-4L16 5l3 3L8 19l-4 1zM13.5 7.5l3 3" /></Svg>;
export const UndoIcon = () => <Svg size={19}><path d="M8 5L4 9l4 4M4 9h9.5a5.5 5.5 0 0 1 0 11H9" /></Svg>;
export const RedoIcon = () => <Svg size={19}><path d="M16 5l4 4-4 4M20 9h-9.5a5.5 5.5 0 0 0 0 11H15" /></Svg>;
export const ChevronIcon = () => <Svg size={16}><path d="M6 9l6 6 6-6" /></Svg>;
export const TrashIcon = () => <Svg size={18}><path d="M4 7h16M10 7V4.5h4V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5" /></Svg>;
export const CloseIcon = () => <Svg size={18}><path d="M6 6l12 12M18 6L6 18" /></Svg>;
export const Mark = () => (
  <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
    <g fill="currentColor">
      {[3, 8, 13, 18, 23].map((y) => <circle key={`l${y}`} cx="3.5" cy={y} r="1.5" opacity={y === 3 ? 1 : 0.5} />)}
      {[3, 8, 13, 18, 23].map((y) => <circle key={`r${y}`} cx="22.5" cy={y} r="1.5" opacity=".5" />)}
    </g>
    <path d="M3.5 3C14 3 12 13 16.5 13" fill="none" stroke="var(--agent)" strokeWidth="2" strokeLinecap="round" />
    <circle cx="17" cy="13" r="2.6" fill="var(--agent)" />
  </svg>
);
