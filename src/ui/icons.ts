/** Icone SVG in linea (tratto 1.6, 20×20). */
const svg = (body: string, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  upload: svg('<path d="M10 13V3.5M6.5 7 10 3.5 13.5 7"/><path d="M3.5 12.5v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-2.5"/>', 22),
  file: svg('<path d="M11.5 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7z"/><path d="M11.5 2.5V7H16"/>'),
  copy: svg('<rect x="6.5" y="6.5" width="10" height="10" rx="1.5"/><path d="M13.5 6.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v7A1.5 1.5 0 0 0 5 13.5h1.5"/>'),
  check: svg('<path d="m4.5 10.5 3.5 3.5 7.5-8"/>'),
  download: svg('<path d="M10 3.5V13M6.5 9.5 10 13l3.5-3.5"/><path d="M3.5 16.5h13"/>'),
  close: svg('<path d="m5 5 10 10M15 5 5 15"/>'),
  alert: svg('<path d="M10 3 2.5 16.5h15z"/><path d="M10 8.5v3.5M10 14.4v.1"/>'),
  info: svg('<circle cx="10" cy="10" r="7.5"/><path d="M10 9v5M10 6.4v.1"/>'),
  error: svg('<circle cx="10" cy="10" r="7.5"/><path d="m7.3 7.3 5.4 5.4M12.7 7.3l-5.4 5.4"/>'),
  shield: svg('<path d="M10 2.5 4 5v4.5c0 3.8 2.6 6.6 6 8 3.4-1.4 6-4.2 6-8V5z"/><path d="m7.5 10 2 2 3.5-3.5"/>'),
  search: svg('<circle cx="8.5" cy="8.5" r="5"/><path d="m12.5 12.5 4 4"/>'),
  plus: svg('<path d="M10 4.5v11M4.5 10h11"/>'),
  trash: svg('<path d="M4 5.5h12M8 5.5V4h4v1.5M5.5 5.5l.7 10.5a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-10.5"/>'),
  arrowUp: svg('<path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9"/>'),
  arrowDown: svg('<path d="M10 4.5v11M5.5 11l4.5 4.5 4.5-4.5"/>'),
  schema: svg('<path d="M3.5 4.5h5v4h-5zM11.5 11.5h5v4h-5zM6 8.5v5.5h5.5"/>'),
  reset: svg('<path d="M4 10a6 6 0 1 0 1.8-4.3"/><path d="M4 3.5v3h3"/>'),
  sample: svg('<rect x="2.5" y="4.5" width="15" height="11" rx="1.5"/><path d="M2.5 8h15M6.5 4.5V8M10.5 4.5V8M14.5 4.5V8"/>'),
};
