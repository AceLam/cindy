export const styles = `
:root {
  color-scheme: light dark;
  --surface: light-dark(#f8f8f6, #1f1f1e);
  --surface-elevated: light-dark(#fff, #2c2c2a);
  --surface-hover: light-dark(#ecece9, #393937);
  --surface-chip: light-dark(#e7eee9, #263d34);
  --text-primary: light-dark(#262626, #ededeb);
  --text-secondary: light-dark(#676764, #aeaea7);
  --border-default: light-dark(#dfdfda, #3c3c3a);
  --accent: light-dark(#126147, #8ad7b5);
  --on-accent: light-dark(#fff, #132f24);
  --notice: light-dark(#9c451b, #ffb08a);
  font: 14px/1.55 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  color: var(--text-primary); background: var(--surface);
}
* { box-sizing: border-box }
body, h1, p, pre { margin: 0 }
body { min-width: 300px; -webkit-font-smoothing: antialiased }
[hidden], .mobile, .notice:empty, .options:empty, .live:empty { display:none !important }
button, input, select, textarea { color: inherit; font: inherit; border: 0; background: transparent; min-width: 0 }
button, .line, .spread, .page-top, .toolbar, .tools, .identity, .brand, .detail-top, .options, .filters, .meta, .search, .row-action {
  display:flex; align-items:center; gap:9px;
}
button { cursor:pointer; border-radius:9px; padding:8px 12px; line-height:1.45; font-weight:500; justify-content:center }
button:disabled { cursor:default; color:var(--text-secondary) }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible {
  outline:2px solid var(--accent); outline-offset:1px
}
button:not(:disabled):hover { background:var(--surface-hover) }
button[aria-pressed=true], button[aria-current=true] { background:var(--surface-chip); color:var(--accent) }
button.icon-only { padding:7px; flex-shrink:0 }
.accent, .send, .new-task, .accent:not(:disabled):hover, .send:not(:disabled):hover, .new-task:hover {
  background:var(--accent); color:var(--on-accent)
}
.send:disabled, .accent:disabled { background:var(--surface-hover) }
input, textarea, select { padding:7px 10px; border-radius:7px }
textarea { resize:none }
svg { width:18px; height:18px; flex:none; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round }
small, time, .quiet { font-size:13px }
.muted, small, time, .quiet, .empty, .meta, .send-state { color:var(--text-secondary) }
time { white-space:nowrap; font-variant-numeric:tabular-nums }
strong { font-weight:600 }
.ellipsis { display:block; overflow:hidden; min-width:0; text-overflow:ellipsis; white-space:nowrap }
.spread, .page-top { justify-content:space-between }
.notice { padding:10px 14px; color:var(--notice); font-size:13px; overflow-wrap:anywhere }
.center { text-align:center; padding:36px 12px }
.empty { display:flex; flex-direction:column; align-items:center; gap:8px; padding: min(12vh,112px) 16px; text-align:center }
.empty strong { color:var(--text-primary); font-size:16px }
.empty svg { width:35px; height:35px; stroke-width:1.3; margin-bottom:8px }
.picker { min-height:100dvh; padding:0 clamp(18px,5vw,64px) 60px }
.page-top { height:80px }
.brand { font-size:21px; font-weight:650; letter-spacing:-.7px }
.brand svg, .glyph-box { background:var(--accent); color:var(--on-accent); padding:7px; border-radius:10px; width:34px; height:34px }
.chooser { max-width:612px; margin:clamp(48px,13vh,170px) auto 0 }
.kicker { color:var(--accent); font-size:13px; font-weight:650; letter-spacing:.03em; margin-bottom:6px }
h1 { font-size:clamp(25px,4vw,32px); font-weight:600; letter-spacing:-.03em }
.chooser p { margin-top:4px }
.device-list { margin-top:26px; border-block:1px solid var(--border-default) }
.device-row { width:100%; padding:20px 12px; gap:15px; border-radius:0; text-align:left }
.device-row + .device-row { border-top:1px solid var(--border-default) }
.glyph-box { color:var(--text-primary); display:grid; place-items:center; width:44px; height:44px; flex:none; background:var(--surface-elevated); border:1px solid var(--border-default) }
.glyph-box svg { width:24px; height:24px }
.device-meta { flex:1; min-width:0; display:grid; gap:3px }
.device-row strong { font-size:16px }
.row-action { flex:none; font-size:13px }
.row-action:has(.dot) { color:var(--accent) }
.dot { display:inline-block; width:7px; height:7px; border-radius:100%; background:var(--accent); flex:none }
.workspace, .detail, .sidebar, .file-pane { display:flex; flex-direction:column; min-height:0; min-width:0 }
.workspace { height:100dvh; overflow:hidden }
.interrupted .dot { background:var(--notice) }
.interrupted .columns, .interrupted .tools, .interrupted .provider-panel { opacity:.65 }
.recovery { justify-content:center; background:var(--surface-chip); color:var(--notice); padding:8px 14px; font-size:13px }
.toolbar { border-bottom:1px solid var(--border-default); min-height:62px; padding:9px 22px; gap:18px }
.tools { flex:1; min-width:0; gap:4px; overflow-x:auto }
.tools button { white-space:nowrap; flex-shrink:0 }
.identity { max-width:30%; min-width:0; font-size:15px; padding-right:18px; border-right:1px solid var(--border-default) }
.columns { flex:1; min-height:0; display:grid; grid-template-columns:clamp(250px,24vw,330px) minmax(0,1fr) }
.sidebar { padding:18px 14px 0; gap:14px; border-right:1px solid var(--border-default) }
.new-task { flex:1 }
.search { background:var(--surface-elevated); border:1px solid var(--border-default); padding-left:10px; border-radius:9px; gap:0; color:var(--text-secondary) }
.search input { width:100%; color:var(--text-primary) }
.filters { gap:5px }
.filters button { padding:5px 11px; font-size:13px; flex:1 }
.tasks, .entries, .thread, .source { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain }
.tasks { padding-bottom:24px }
.task { width:100%; display:grid; grid-template-columns:minmax(0,1fr); text-align:left; padding:12px; gap:6px; margin-bottom:3px }
.task small, .task time { font-size:12px; font-weight:400 }
.detail { background:var(--surface-elevated) }
.detail-top { padding:14px 24px; min-height:60px; border-bottom:1px solid var(--border-default) }
.detail-top strong { font-size:16px }
.options { padding:12px 20px; flex-wrap:wrap }
select { max-width:100%; background:var(--surface); flex:1; border:1px solid var(--border-default) }
.thread { scroll-padding-bottom:20px }
.log, .live, .editor { width:min(100%,820px); margin-inline:auto; padding:10px 28px }
.earlier { margin:auto }
.message { margin-block:22px; min-width:0 }
.meta { margin-bottom:6px; font-size:12px }
.meta strong { color:var(--text-primary); font-size:13px }
.meta time { font-size:12px }
.meta button.copy { padding:3px }
.copy svg { width:14px; height:14px }
.body, .live { white-space:pre-wrap; word-break:break-word; line-height:1.8; font-size:15px }
.user { margin-left:auto; max-width:92%; width:fit-content }
.user .meta { justify-content:flex-end }
.user .body { padding:10px 16px; border-radius:15px 15px 4px 15px; background:var(--surface-chip) }
.error .body { color:var(--notice) }
.work { color:var(--text-secondary); font-size:13px; margin:8px 0 }
summary { cursor:pointer }
pre, .source { font:13px/1.65 ui-monospace,monospace; tab-size:2 }
pre { background:var(--surface); border:1px solid var(--border-default); padding:14px; border-radius:9px; overflow:auto; max-height:52vh }
.editor { padding-bottom:max(18px,env(safe-area-inset-bottom)) }
.compose { border:1px solid var(--border-default); background:var(--surface); border-radius:16px; padding:8px 12px 10px }
.compose:focus-within { border-color:var(--accent) }
.compose textarea { display:block; width:100%; min-height:56px; max-height:27vh; padding:5px; outline:0; field-sizing:content }
.send { border-radius:50% }
.send-state { flex:1; font-size:12px }
.file-pane { flex:1; padding:0 20px 16px }
.path, .path input, .create-file input, .file-top strong { flex:1; min-width:0 }
.path input, .create-file input, .source { background:var(--surface) }
.file-top { padding:14px 0 }
.entry { width:100%; text-align:left; padding:11px; border-bottom:1px solid var(--border-default); border-radius:0 }
.entry span { flex:1 }
.entry svg { color:var(--accent) }
.source { padding:14px; white-space:pre; border:1px solid var(--border-default); resize:none }
.provider-panel { display:flex; flex-direction:column; flex:1; min-height:0; background:var(--surface-elevated) }
.provider-panel .detail-top strong { flex:1 }
.provider-scroll { flex:1; overflow:auto; overscroll-behavior:contain }
.provider-body { width:min(100%,680px); margin:auto; padding:clamp(20px,5vw,52px) 22px 60px }
.provider-destination { color:var(--accent); margin-bottom:6px }
.provider-destination span { flex:none }
.provider-body .notice { padding:10px 0 }
.provider-status:not(:empty) { margin:18px 0; color:var(--accent); font-weight:600; overflow-wrap:anywhere }
.provider-content h2 { margin:26px 0 6px; font-size:15px }
.provider-row { gap:10px; min-height:58px; padding:9px 0; border-bottom:1px solid var(--border-default) }
.provider-start { flex:none; background:var(--surface-chip); color:var(--accent) }
.provider-name { display:grid; min-width:0; gap:4px }
.provider-login-row, .provider-response, .provider-code { margin:14px 0; flex-wrap:wrap }
.provider-login-row small { overflow-wrap:anywhere }
.provider-login { background:var(--accent); color:var(--on-accent); border-radius:9px; padding:9px 15px; text-decoration:none }
.provider-login:focus-visible { outline:2px solid var(--accent); outline-offset:3px }
.provider-code code { font-size:20px; letter-spacing:.05em; overflow-wrap:anywhere; user-select:all }
.provider-response input { flex:1 1 250px; background:var(--surface); border:1px solid var(--border-default); padding:10px 12px }
.provider-cancel { margin-top:14px }
.header-actions { gap:6px; min-width:0 }
.account-badge { max-width:220px; color:var(--text-secondary); font-size:13px; padding-right:4px }
.account-panel { margin-top:18px; border:1px solid var(--border-default); border-radius:12px; background:var(--surface-elevated); overflow:hidden }
.account-panel-top { padding:10px 12px 10px 16px; border-bottom:1px solid var(--border-default) }
.account-list { display:flex; flex-direction:column }
.account-row { width:100%; padding:13px 16px; gap:12px; border-radius:0; text-align:left }
.account-row + .account-row { border-top:1px solid var(--border-default) }
.account-empty { padding:14px 16px; font-size:13px }
.account-panel-footer { border-top:1px solid var(--border-default); padding:6px 8px }
.account-logout { width:100%; justify-content:flex-start }
@media (max-width:760px) {
  .account-badge { display:none }
  .toolbar { flex-wrap:wrap; padding:9px 14px; gap:6px }
  .tools { order:3; flex-basis:100%; overflow-x:auto }
  .tools button { flex:1 0 auto; font-size:12px; flex-direction:column; gap:4px; padding:7px 3px }
  .tools svg { width:16px; height:16px }
  .identity { max-width:62%; border:0; padding:0 }
  .switch { margin-left:auto }
  .columns { display:flex }
  .columns > * { flex:1 }
  .mobile { display:flex !important }
  .workspace.viewing .sidebar, .workspace:not(.viewing) .detail { display:none }
  .detail-top { padding:10px 14px }
  .log, .live, .editor { padding-inline:15px }
  .chooser { margin-top:8vh }
  input, select, .compose textarea { font-size:16px }
  .file-pane { padding-inline:12px }
  .device-row { padding-inline:4px; gap:10px }
  .file-top { gap:6px }
  .file-top button { padding-inline:6px }
}
`;
