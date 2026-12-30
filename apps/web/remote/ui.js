export const tr = (zh, en) => navigator.language?.toLowerCase().startsWith('zh') ? zh : en;

const glyphs = {
  desktop: 'M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 18v3m-4 0h8',
  tasks: 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-1 0-1-2V6q0-2 2-2ZM7 9h10M7 13h6',
  folder: 'M4 5h6l2 3h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  file: 'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4',
  terminal: 'M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM7 9l3 3-3 3m6 0h4',
  switch: 'M3 7h17l-4-4m5 14H4l4 4',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0Zm-2 5 6 6',
  plus: 'M12 4v16M4 12h16',
  back: 'M20 12H4m6-7-7 7 7 7',
  right: 'm10 6 6 6-6 6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  stop: 'M6 6h12v12H6Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  screen: 'M3 10V4h7m4 0h7v6m0 4v6h-7m-4 0H3v-6m5-2h8m-4-4v8',
  exit: 'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  copy: 'M8 8h12v13H8ZM4 16H3V3h12v1',
  providers: 'M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  external: 'M14 4h6v6M20 4 10 14M10 5H4v15h15v-6',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', glyphs[name]);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(path);
  return svg;
}

export function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.filter(value => value != null && value !== false));
  return node;
}

export function button(label, action, glyph, cls = '') {
  const node = el('button', cls, glyph && icon(glyph), cls.includes('icon-only') ? null : label);
  node.type = 'button';
  node.title = label;
  node.setAttribute('aria-label', label);
  node.addEventListener('click', action);
  return node;
}

export function field(placeholder, type = 'text') {
  const node = el('input');
  node.type = type;
  node.setAttribute('aria-label', placeholder);
  node.placeholder = placeholder;
  node.autocomplete = 'off';
  return node;
}

export function when(time) {
  const date = new Date(time);
  if (!time || Number.isNaN(date.valueOf())) return '';
  const today = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(navigator.language, today
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric' }).format(date);
}

export const folderName = path => path?.split(/[\\/]/).filter(Boolean).at(-1) || path || '';
export function empty(title, detail = '', glyph = 'tasks') {
  return el('div', 'empty', icon(glyph), el('strong', '', title), detail && el('p', '', detail));
}

export function problem(error) {
  switch (error?.code) {
    case 'DEVICE_LINK_CHANNEL_NOT_ALLOWED':
    case 'UNSUPPORTED_CAPABILITY': return tr('这台设备暂不支持此操作', 'This device does not support this action');
    case 'DEVICE_LINK_ACCESS_REVOKED':
    case 'PERMISSION_DENIED': return tr('设备已撤销访问权限', 'Device access was revoked');
    case 'DEVICE_LINK_TIMEOUT':
    case 'REMOTE_RESULT_UNKNOWN': return tr('对端未确认，请刷新后核对结果', 'No receipt from the device. Refresh to check the result.');
    case 'DEVICE_LINK_NOT_CONNECTED':
    case 'DEVICE_LINK_DEVICE_OFFLINE': return tr('设备已断开', 'Device disconnected');
    default: return tr('暂时无法完成操作，请检查设备连接', 'Could not complete the action. Check the connection.');
  }
}
