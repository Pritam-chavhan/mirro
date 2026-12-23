// Hand-drawn-ish stroke icons, 20px grid. Kept inline so there's no icon dependency.
const PATHS = {
  cursor: 'M5 3l10 6-4.5 1.2L8.8 15z',
  hand: 'M7 10V5.5a1.3 1.3 0 0 1 2.6 0V9m0-4.2V4a1.3 1.3 0 0 1 2.6 0v5m0-3.6a1.3 1.3 0 0 1 2.6 0V11c0 3.3-2.2 6-5.6 6-2.4 0-3.7-1.2-5-3.2L3 11.2a1.2 1.2 0 0 1 2-1.4L7 12',
  sticky: 'M4 4h12v8l-4 4H4zM12 16v-4h4',
  rect: 'M3.5 5.5h13v9h-13z',
  ellipse: 'M10 4.5c3.9 0 7 2.5 7 5.5s-3.1 5.5-7 5.5S3 13 3 10s3.1-5.5 7-5.5z',
  text: 'M5 5h10M10 5v11M7.5 16h5',
  arrow: 'M4 16L16 4m0 0h-6m6 0v6',
  frame: 'M6 3v14M14 3v14M3 6h14M3 14h14',
  undo: 'M7 6L3.5 9.5 7 13M4 9.5h8a4.5 4.5 0 0 1 0 9H9',
  redo: 'M13 6l3.5 3.5L13 13m3-3.5H8a4.5 4.5 0 0 0 0 9h3',
  trash: 'M4 6h12M8 6V4h4v2m-6 0l.7 10h6.6L14 6',
  front: 'M7 7h9v9H7zM4 13V4h9',
  comment: 'M4 4h12v9H9l-4 3v-3H4z',
  sparkle: 'M10 3l1.6 4.4L16 9l-4.4 1.6L10 15l-1.6-4.4L4 9l4.4-1.6zM15.5 13.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z',
  history: 'M3.5 10a6.5 6.5 0 1 0 2-4.7M3.5 3.5v3h3M10 6.5V10l2.5 1.5',
  bell: 'M6 8a4 4 0 0 1 8 0c0 4 1.5 5 1.5 5h-11S6 12 6 8zM8.5 16a1.6 1.6 0 0 0 3 0',
  download: 'M10 3v10m0 0l-4-4m4 4l4-4M4 16h12',
  close: 'M5 5l10 10M15 5L5 15',
  wifiOff: 'M3 3l14 14M8.5 14.5a2 2 0 0 1 3 0M6 11.5a5.5 5.5 0 0 1 3-1.4M3 8.5a9.5 9.5 0 0 1 3.3-2M13 10.6a5.6 5.6 0 0 1 1 .9M11 6.1a9.5 9.5 0 0 1 6 2.4',
  mic: 'M10 3a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0v-4A2.5 2.5 0 0 1 10 3zM5.5 9.5a4.5 4.5 0 0 0 9 0M10 14v3',
  timer: 'M10 5.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM10 8.5v3l2 1.2M8 2.5h4M10 2.5v3',
  play: 'M6 4l10 6-10 6z',
  link: 'M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.8.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.8-.8',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}
