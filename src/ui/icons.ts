/** Inline SVG icons (2 px stroke, 20×20). */
const svg = (body: string, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  check: svg('<path d="m4.5 10.5 3.5 3.5 7.5-8"/>'),
  close: svg('<path d="m5 5 10 10M15 5 5 15"/>'),
  alert: svg('<path d="M10 3 2.5 16.5h15z"/><path d="M10 8.5v3.5M10 14.4v.1"/>'),
  info: svg('<circle cx="10" cy="10" r="7.5"/><path d="M10 9v5M10 6.4v.1"/>'),
  error: svg('<circle cx="10" cy="10" r="7.5"/><path d="m7.3 7.3 5.4 5.4M12.7 7.3l-5.4 5.4"/>'),
  shield: svg('<path d="M10 2.5 4 5v4.5c0 3.8 2.6 6.6 6 8 3.4-1.4 6-4.2 6-8V5z"/><path d="m7.5 10 2 2 3.5-3.5"/>'),
  search: svg('<circle cx="8.5" cy="8.5" r="5"/><path d="m12.5 12.5 4 4"/>'),
  plus: svg('<path d="M10 4.5v11M4.5 10h11"/>'),
  trash: svg('<path d="M4 5.5h12M8 5.5V4h4v1.5M5.5 5.5l.7 10.5a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-10.5"/>'),
  arrowDown: svg('<path d="M10 4.5v11M5.5 11l4.5 4.5 4.5-4.5"/>'),
  swap: svg('<path d="M3.5 7h12M12.5 3.5 16 7l-3.5 3.5M16.5 13h-12M7.5 9.5 4 13l3.5 3.5"/>'),
};
