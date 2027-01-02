import { themeTokenCss } from './theme.ts'

const AUTO_TOKENS = themeTokenCss('auto')
const DARK_TOKENS = themeTokenCss('dark')

/**
 * Host-side styles for the tool cards and catalog components. Injected once
 * as a <style> element by the client plugin (removed on unload). All colors
 * come from the host's design tokens with sane fallbacks.
 */
export const STYLES = `
.diui{
  ${AUTO_TOKENS}
  background:var(--ui-bg);
  color:var(--ui-text);
  font-family:var(--ui-font);
  font-size:var(--dsh-content-font-size,14px);
  line-height:1.5;
  overflow-wrap:anywhere;
  box-sizing:border-box;
}
:is(:root[style*="color-scheme:dark"],:root[style*="color-scheme: dark"],[data-theme=dark],[data-color-scheme=dark],[data-ds-theme=dark],.dark) .diui,.diui:is([data-theme=dark],[data-color-scheme=dark],[data-ds-theme=dark],.dark){
  color-scheme:dark;
  ${DARK_TOKENS}
}
@media (prefers-color-scheme:dark){
  :root:not([style*="color-scheme:light"]):not([style*="color-scheme: light"]):not([data-theme=light]):not([data-color-scheme=light]):not([data-ds-theme=light]) .diui:not([data-theme=light]):not([data-color-scheme=light]):not([data-ds-theme=light]){
    color-scheme:dark;
    ${DARK_TOKENS}
  }
}
.diui-shell{border:1px solid var(--ui-border);border-radius:var(--ui-radius);overflow:clip;margin:8px 0;background:var(--ui-bg);max-width:100%;container-type:inline-size;box-shadow:none}
.diui-shell-head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:8px 12px;color:var(--ui-muted);font-size:12px;min-height:32px}
.diui-shell:has(.diui-shell-body) .diui-shell-head{border-bottom:1px solid var(--ui-border)}
.diui-shell-icon{color:var(--ui-muted);font-size:13px;line-height:1}
.diui-shell-title{font-weight:500;color:var(--ui-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 auto}
.diui-shell-status{margin-left:auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:60%}
.diui-shell-actions{display:inline-flex;gap:8px;margin-left:auto}
.diui-shell-status+.diui-shell-actions{margin-left:0}
.diui-head-button{font:inherit;font-size:12px;font-weight:500;border:1px solid var(--ui-border);background:var(--ui-bg);color:var(--ui-text);border-radius:6px;padding:2px 8px;cursor:pointer;transition:background .15s,border-color .15s}
.diui-head-button:hover:not(:disabled){border-color:color-mix(in srgb,var(--ui-text) 22%,transparent);background:var(--ui-surface);color:var(--ui-text)}
.diui-head-button:disabled{opacity:.55;cursor:default}
.diui-head-button:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}
.diui-shell-notice{padding:8px 12px;font-size:12px;color:var(--ui-warning);background:var(--ui-surface);border-bottom:1px solid var(--ui-border)}
.diui-shell[data-plain]{border:0;border-radius:0;box-shadow:none;background:transparent;margin:0}
.diui-shell[data-plain] .diui-shell-head{padding-left:0;padding-right:0}
.diui-shell[data-plain] .diui-shell-body{background:transparent}
.diui-shell[data-state=error] .diui-shell-icon{color:var(--ui-error)}
.diui-shell[data-state=stopped] .diui-shell-icon{color:var(--ui-warning)}
.diui-error-count{color:var(--ui-error)}
.diui-shell-body{position:relative}
.diui-dots{display:inline-flex;gap:3px}
.diui-dots i{width:4px;height:4px;border-radius:50%;background:var(--ui-accent);animation:diui-blink 1.2s infinite ease-in-out}
.diui-dots i:nth-child(2){animation-delay:.2s}.diui-dots i:nth-child(3){animation-delay:.4s}
@keyframes diui-blink{0%,80%,100%{opacity:.25}40%{opacity:1}}
.diui-frame{display:block;width:100%;border:0;background:transparent;transition:height .18s ease;color-scheme:normal}
.diui-lib .diui-frame{transition:none}
.diui-src-preview{opacity:.7}
.diui-shimmer{height:28px;border-radius:var(--ui-radius);background:linear-gradient(90deg,var(--ui-surface) 25%,color-mix(in srgb,var(--ui-border) 55%,var(--ui-surface)) 50%,var(--ui-surface) 75%);background-size:200% 100%;animation:diui-shimmer 1.6s infinite linear}
@keyframes diui-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
.diui-blueprint{min-width:0}
.diui-blueprint:not([data-blueprint=settled]){contain:layout style}
.diui-blueprint[data-blueprint=skeleton]{padding:16px;display:flex;flex-direction:column;gap:12px;box-sizing:border-box}
.diui-blueprint-wire{display:flex;flex-direction:column;gap:10px;flex:1 1 auto}
.diui-blueprint-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.diui-blueprint-card{display:block;height:60px;border:1px solid color-mix(in srgb,var(--ui-border) 65%,transparent);border-radius:var(--ui-radius)}
.diui-blueprint-block{display:block;height:72px;border:1px solid color-mix(in srgb,var(--ui-border) 65%,transparent);border-radius:var(--ui-radius)}
.diui-blueprint-line{display:block;height:12px;border-radius:6px}
.diui-blueprint-stage{display:block;flex:1 1 auto;min-height:96px;border:1px dashed color-mix(in srgb,var(--ui-border) 85%,transparent);border-radius:var(--ui-radius)}
.diui-blueprint-bar{display:flex;align-items:center;gap:8px;padding:8px 16px 12px;border-top:1px solid color-mix(in srgb,var(--ui-border) 65%,transparent)}
.diui-blueprint-track{position:relative;flex:0 0 48px;height:4px;border-radius:4px;overflow:hidden;background:var(--ui-surface);border:1px solid color-mix(in srgb,var(--ui-border) 65%,transparent)}
.diui-blueprint-track::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,var(--ui-accent),transparent);background-size:200% 100%;animation:diui-shimmer 1.4s infinite linear}
.diui-blueprint-text{color:var(--ui-muted);font-size:12.5px;line-height:1.4}
.diui-blueprint-slot{min-height:48px;height:100%;border:1px solid color-mix(in srgb,var(--ui-border) 55%,transparent);box-sizing:border-box}
@container (max-width:360px){.diui-blueprint[data-blueprint=skeleton]{padding:12px}.diui-blueprint-row{grid-template-columns:minmax(0,1fr)}.diui-blueprint-bar{padding:8px 12px 10px}}
.diui-problem{padding:12px;color:var(--ui-muted);display:flex;flex-wrap:wrap;gap:8px;align-items:baseline}
.diui-problem-detail{flex-basis:100%;margin:0;white-space:pre-wrap;font-size:12px;max-height:240px;overflow:auto;background:var(--ui-surface);padding:8px 12px;border-radius:var(--ui-radius)}
.diui-link{border:0;background:none;color:var(--ui-accent);cursor:pointer;padding:0;font:inherit}
.diui-render{padding:16px;display:flex;flex-direction:column;gap:16px}
.diui-render>.diui-card:only-child{border:0;padding:0;background:transparent}
.diui-stack{display:flex;flex-direction:column;min-width:0}
.diui-stack[data-direction=horizontal]{flex-direction:row}
.diui-stack[data-direction=horizontal]>*{flex:1 1 0;min-width:0}
.diui-stack[data-direction=horizontal]>.diui-badge,.diui-stack[data-direction=horizontal]>.diui-action{flex:0 0 auto}
.diui-grid{display:grid;gap:12px;grid-template-columns:repeat(var(--diui-cols),minmax(0,1fr))}
@container (max-width:560px){.diui-grid{grid-template-columns:repeat(min(2,var(--diui-cols)),minmax(0,1fr))}.diui-stack[data-direction=horizontal]{flex-wrap:wrap}.diui-stack[data-direction=horizontal]>*{flex-basis:100%}.diui-stack[data-direction=horizontal]>.diui-badge,.diui-stack[data-direction=horizontal]>.diui-action{flex-basis:auto}.diui-render{padding:12px}}
@container (max-width:360px){.diui-grid{grid-template-columns:minmax(0,1fr)}}
.diui-card{border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);padding:16px;background:var(--ui-surface);min-width:0}
.diui-card-head{margin-bottom:12px}
.diui-card-title{margin:0;font-size:14px;font-weight:500;letter-spacing:-.01em}
.diui-card-subtitle{margin:4px 0 0;color:var(--ui-muted);font-size:13px}
.diui-card-foot{margin-top:12px;color:var(--ui-muted);font-size:12px}
.diui-text{margin:0}
.diui-text[data-variant=title]{font-size:18px;font-weight:600;letter-spacing:-.015em;line-height:1.35}
.diui-text[data-variant=heading]{font-size:15px;font-weight:500;letter-spacing:-.01em}
.diui-text[data-variant=caption]{font-size:12px;color:var(--ui-muted)}
.diui-text[data-tone=muted]{color:var(--ui-muted)}
.diui-text[data-tone=success]{color:var(--ui-success)}
.diui-text[data-tone=warning]{color:var(--ui-warning)}
.diui-text[data-tone=error]{color:var(--ui-error)}
.diui-text[data-tone=info]{color:var(--ui-accent)}
.diui-code-inline{font-family:var(--ui-mono);font-size:.92em;background:var(--ui-surface);padding:0 4px;border-radius:4px}
.diui-code{margin:0;padding:12px;border-radius:var(--ui-radius);background:var(--ui-surface);border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);overflow:auto;overflow-wrap:normal;font-family:var(--ui-mono);font-size:12.5px}
.diui-alert{border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-left:2px solid var(--ui-accent);background:var(--ui-surface);padding:12px 16px;border-radius:var(--ui-radius)}
.diui-alert[data-tone=success]{border-left-color:var(--ui-success)}
.diui-alert[data-tone=warning]{border-left-color:var(--ui-warning)}
.diui-alert[data-tone=error]{border-left-color:var(--ui-error)}
.diui-alert[data-tone=muted],.diui-alert[data-tone=default]{border-left-color:var(--ui-muted)}
.diui-alert-title{display:block;font-weight:500;margin-bottom:4px}
.diui-badge{display:inline-flex;align-items:center;align-self:flex-start;width:fit-content;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;font-size:12px;font-weight:500;line-height:1.4;padding:2px 8px;border-radius:6px;border:1px solid transparent;background:color-mix(in srgb,var(--ui-text) 7%,var(--ui-bg));color:var(--ui-muted)}
.diui-badge[data-tone=success]{color:var(--ui-success);background:color-mix(in srgb,var(--ui-success) 8%,var(--ui-bg))}
.diui-badge[data-tone=warning]{color:var(--ui-warning);background:color-mix(in srgb,var(--ui-warning) 8%,var(--ui-bg))}
.diui-badge[data-tone=error]{color:var(--ui-error);background:color-mix(in srgb,var(--ui-error) 8%,var(--ui-bg))}
.diui-badge[data-tone=info]{color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 8%,var(--ui-bg))}
.diui-divider{border:0;border-top:1px solid var(--ui-border);margin:4px 0;width:100%}
.diui-stat{border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);padding:12px 16px;background:var(--ui-bg);min-width:0}
.diui-stat-label{color:var(--ui-muted);font-size:12px}
.diui-stat-value{font-size:22px;font-weight:500;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.3;overflow-wrap:anywhere}
.diui-stat-delta{font-size:12px;color:var(--ui-muted)}
.diui-stat-delta[data-trend=up]{color:var(--ui-success)}
.diui-stat-delta[data-trend=down]{color:var(--ui-error)}
.diui-stat-hint{font-size:12px;color:var(--ui-muted)}
.diui-progress-label{display:flex;justify-content:space-between;font-size:12px;color:var(--ui-muted);margin-bottom:4px}
.diui-progress-track{height:6px;border-radius:6px;background:var(--ui-surface);border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);overflow:hidden}
.diui-progress-bar{height:100%;background:var(--ui-accent);transition:width .3s}
.diui-progress[data-tone=success] .diui-progress-bar{background:var(--ui-success)}
.diui-progress[data-tone=warning] .diui-progress-bar{background:var(--ui-warning)}
.diui-progress[data-tone=error] .diui-progress-bar{background:var(--ui-error)}
.diui-list{margin:0;padding-left:20px}
.diui-table-wrap{overflow:auto;max-height:480px;border:1px solid var(--ui-border);border-radius:var(--ui-radius)}
.diui-table{border-collapse:collapse;width:100%;font-size:13px}
.diui-table caption{caption-side:top;text-align:left;padding:8px 12px;color:var(--ui-muted);font-size:12px}
.diui-table th,.diui-table td{padding:8px 12px;border-bottom:1px solid var(--ui-border);text-align:left;vertical-align:top}
.diui-table th{position:sticky;top:0;background:var(--ui-surface);font-weight:500;font-size:12px;color:var(--ui-muted);white-space:nowrap;overflow-wrap:normal;z-index:1}
.diui-table [data-numeric]{text-align:right;font-variant-numeric:tabular-nums}
.diui-table tbody tr:last-child td{border-bottom:0}
.diui-table tbody tr:hover{background:var(--ui-surface)}
.diui-th-button{border:0;background:none;font:inherit;color:inherit;cursor:pointer;padding:0}
.diui-diff{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-diff-summary{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;font-size:12px;color:var(--ui-muted)}
.diui-diff-summary strong{color:var(--ui-text);font-size:13px}
.diui-diff-add{color:var(--ui-success);font-variant-numeric:tabular-nums}
.diui-diff-del{color:var(--ui-error);font-variant-numeric:tabular-nums}
.diui-diff-file{border:1px solid var(--ui-border);border-radius:var(--ui-radius);overflow:hidden}
.diui-diff-head{display:flex;align-items:center;gap:8px;width:100%;border:0;background:var(--ui-surface);color:var(--ui-text);font:inherit;font-size:12px;padding:8px 12px;cursor:pointer;text-align:left}
.diui-diff-head .diui-badge,.diui-diff-head .diui-diff-add,.diui-diff-head .diui-diff-del{white-space:nowrap;flex-shrink:0}
.diui-diff-head:focus-visible,.diui-tree-toggle:focus-visible,.diui-diff-skip:focus-visible,.diui-json-copy:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.diui-diff-path{font-family:var(--ui-mono);overflow-wrap:anywhere;flex:1 1 auto;min-width:0}
.diui-diff-body{overflow:auto;max-height:520px;font-family:var(--ui-mono);font-size:12px;line-height:1.5}
.diui-diff-line{display:grid;grid-template-columns:auto auto 1.4em 1fr;min-width:max-content}
.diui-diff-line[data-op="+"]{background:color-mix(in srgb,var(--ui-success) 14%,transparent)}
.diui-diff-line[data-op="-"]{background:color-mix(in srgb,var(--ui-error) 14%,transparent)}
.diui-diff-no{color:var(--ui-muted);text-align:right;padding:0 6px;min-width:3.2em;font-variant-numeric:tabular-nums;user-select:none;border-right:1px solid var(--ui-border)}
.diui-diff-sign{text-align:center;user-select:none;color:var(--ui-muted)}
.diui-diff-text{white-space:pre;overflow-wrap:normal;padding-right:12px;font:inherit;background:none}
.diui-diff-gap,.diui-diff-skip{display:block;width:100%;text-align:left;border:0;padding:2px 10px;font:inherit;font-family:var(--ui-font);font-size:12px;color:var(--ui-muted);background:color-mix(in srgb,var(--ui-accent) 6%,var(--ui-bg))}
.diui-diff-skip{cursor:pointer}
.diui-diff-skip:hover{color:var(--ui-accent)}
.diui-tree,.diui-json{font-size:13px;min-width:0}
.diui-tree-title{margin:0 0 8px;font-size:14px;font-weight:500}
.diui-tree ul,.diui-json ul{list-style:none;margin:0;padding-left:16px}
.diui-tree>ul,.diui-json>ul{padding-left:0}
.diui-tree-row,.diui-json-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:1px 0}
.diui-tree-toggle{border:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer;display:inline-flex;align-items:center;gap:4px;text-align:left}
.diui-caret{display:inline-block;width:1em;color:var(--ui-muted)}
.diui-tree-file{padding-left:1.25em;overflow-wrap:anywhere}
.diui-tree-count,.diui-tree-note{font-size:11px;color:var(--ui-muted)}
.diui-tree-row[data-status=deleted] .diui-tree-file{text-decoration:line-through;color:var(--ui-muted)}
.diui-json{font-family:var(--ui-mono);font-size:12px}
.diui-json-key{color:var(--ui-accent)}
.diui-json-value{overflow-wrap:anywhere}
.diui-json-value[data-type=string]{color:var(--ui-success)}
.diui-json-value[data-type=number]{color:var(--ui-warning)}
.diui-json-value[data-type=boolean],.diui-json-value[data-type=null]{color:var(--ui-error)}
.diui-json-summary{color:var(--ui-muted)}
.diui-json-close{padding-left:1.25em}
.diui-json-row{position:relative}
.diui-json-tools{display:inline-flex;gap:4px;position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.diui-json-row:hover .diui-json-tools,.diui-json-row:focus-within .diui-json-tools{position:static;width:auto;height:auto;overflow:visible;clip-path:none}
@media (hover:none){.diui-json-tools{position:static;width:auto;height:auto;overflow:visible;clip-path:none}}
.diui-json-copy{border:1px solid var(--ui-border);background:var(--ui-bg);color:var(--ui-muted);border-radius:4px;font:inherit;font-size:10px;padding:0 4px;cursor:pointer;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diui-datagrid{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-table-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.diui-table-export{display:inline-flex;flex-wrap:wrap;gap:8px;margin-left:auto}
.diui-chart-block{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-chart-block>.diui-table-export{margin-left:0}
.diui-input{font:inherit;font-size:13px;color:var(--ui-text);background:var(--ui-bg);border:1px solid var(--ui-border);border-radius:6px;padding:4px 8px;min-width:0}
.diui-table-tools input[type=search]{flex:1 1 160px;max-width:280px}
.diui-input:focus-visible,.diui-th-button:focus-visible,.diui-chart-svg:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}
.diui-filter-row th{font-weight:400;padding:4px 8px;top:auto;position:static}
.diui-filter-row .diui-input{width:100%;min-width:72px;font-size:12px;padding:4px 8px}
.diui-range-filter{display:flex;gap:4px}
.diui-pager{display:flex;align-items:center;justify-content:flex-end;gap:8px;font-size:12px;color:var(--ui-muted)}
@media (pointer:coarse){.diui-button,.diui-input,.diui-th-button{min-height:36px}}
.diui-empty{color:var(--ui-muted);text-align:center;padding:16px}
.diui-chart{margin:0;min-width:0}
.diui-chart-title{font-weight:500;font-size:13px;margin-bottom:4px}
.diui-chart-svg{width:100%;height:auto;display:block}
.diui-chart-svg text{fill:var(--ui-muted);font-size:12px;font-variant-numeric:tabular-nums}
.diui-chart-svg .diui-axis-label{fill:var(--ui-text);font-size:12px}
.diui-chart-svg .diui-cell-value{fill:var(--ui-text);font-size:10px;pointer-events:none}
.diui-chart-svg .diui-cell-value[data-strong]{fill:#fff}
.diui-heatmap-scroll{overflow-x:auto;max-width:100%;-webkit-overflow-scrolling:touch}
.diui-colorbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;font-size:12px;font-variant-numeric:tabular-nums;color:var(--ui-muted);margin-top:4px}
.diui-colorbar>i{display:inline-block;width:120px;height:8px;border-radius:4px;border:1px solid var(--ui-border)}
.diui-colorbar-missing{display:inline-flex;align-items:center;gap:4px;margin-left:8px}
.diui-colorbar-missing b{display:inline-block;width:10px;height:10px;border:1px solid var(--ui-border);background:repeating-linear-gradient(45deg,var(--ui-muted) 0 1.5px,transparent 1.5px 4px);opacity:.7}
.diui-grid line,.diui-chart-svg .diui-grid{stroke:var(--ui-border);stroke-width:1}
.diui-chart-svg .diui-axis-zero{stroke:var(--ui-muted);stroke-width:1}
.diui-slice{stroke:var(--ui-bg);stroke-width:2}
.diui-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:12px;color:var(--ui-muted)}
.diui-legend-item{display:inline-flex;align-items:center;gap:6px;border:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer}
.diui-legend-item[data-off]{opacity:.4}
.diui-legend-item i{width:10px;height:10px;border-radius:2px;display:inline-block}
.diui-photo,.diui-gallery{margin:0;min-width:0;display:flex;flex-direction:column;gap:6px}
.diui-photo-open{display:block;width:100%;padding:0;border:0;background:none;cursor:zoom-in;border-radius:var(--ui-radius);overflow:hidden}
.diui-photo-open:focus-visible,.diui-lightbox button:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
.diui-photo-img{display:block;width:100%;max-height:480px;border-radius:var(--ui-radius);background:var(--ui-surface)}
.diui-photo-img[data-status=loading],.diui-gallery-img[data-status=loading]{min-height:120px;animation:diui-pulse 1.4s ease-in-out infinite}
@keyframes diui-pulse{50%{opacity:.6}}
.diui-photo-caption{display:flex;flex-wrap:wrap;gap:2px 10px;font-size:12px;color:var(--ui-muted)}
.diui-photo-credit a{color:inherit}
.diui-photo-fallback{display:flex;flex-direction:column;justify-content:center;gap:4px;min-height:120px;padding:12px;border:1px dashed var(--ui-border);border-radius:var(--ui-radius);background:var(--ui-surface);font-size:13px;overflow-wrap:anywhere;box-sizing:border-box}
.diui-photo-fallback[data-pending=true],.diui-video-fallback[data-pending=true],.diui-audio-fallback[data-pending=true]{border-style:solid;border-color:color-mix(in srgb,var(--ui-border) 60%,transparent);background:linear-gradient(90deg,var(--ui-surface) 25%,color-mix(in srgb,var(--ui-border) 42%,var(--ui-surface)) 50%,var(--ui-surface) 75%);background-size:200% 100%;animation:diui-shimmer 1.8s infinite linear}
.diui-photo-fallback-alt{color:var(--ui-text)}
.diui-photo-fallback-why{font-size:12px;color:var(--ui-muted)}
.diui-gallery-grid{list-style:none;margin:0;padding:0;display:grid;gap:8px;grid-template-columns:repeat(var(--diui-cols),minmax(0,1fr))}
@container (max-width:560px){.diui-gallery-grid{grid-template-columns:repeat(min(2,var(--diui-cols)),minmax(0,1fr))}}
.diui-gallery-item{display:flex;flex-direction:column;gap:4px;min-width:0}
.diui-gallery-img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;background:var(--ui-surface)}
.diui-gallery-item .diui-photo-fallback{aspect-ratio:4/3;min-height:0}
.diui-gallery-caption{font-size:12px;color:var(--ui-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diui-lightbox{border:0;padding:0;margin:auto;max-width:min(96vw,1200px);max-height:94vh;background:var(--ui-bg);color:var(--ui-text);border-radius:var(--ui-radius);box-shadow:0 12px 40px rgba(0,0,0,.35)}
.diui-lightbox::backdrop{background:rgba(0,0,0,.72)}
.diui-lightbox-body{display:flex;flex-direction:column;gap:8px;padding:12px}
.diui-lightbox-bar{display:flex;align-items:center;gap:12px;font-size:12px;color:var(--ui-muted)}
.diui-lightbox-bar a{color:var(--ui-accent)}
.diui-lightbox-close{margin-left:auto;font:inherit;font-size:16px;width:32px;height:32px;border:0;border-radius:50%;background:var(--ui-surface);color:var(--ui-text);cursor:pointer}
.diui-lightbox-stage{position:relative;display:flex;align-items:center;justify-content:center;min-width:min(80vw,320px)}
.diui-lightbox-img{display:block;max-width:100%;max-height:80vh;object-fit:contain;border-radius:var(--ui-radius)}
.diui-lightbox-step{position:absolute;top:50%;transform:translateY(-50%);width:40px;height:40px;border:0;border-radius:50%;background:color-mix(in srgb,var(--ui-bg) 85%,transparent);color:var(--ui-text);font-size:24px;line-height:1;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.2)}
.diui-lightbox-step[data-dir=prev]{left:6px}
.diui-lightbox-step[data-dir=next]{right:6px}
.diui-video{margin:0;min-width:0;display:flex;flex-direction:column;gap:6px}
.diui-video-stage{position:relative;width:100%;max-height:70vh;border-radius:var(--ui-radius);overflow:hidden;background:#000}
.diui-video-stage:has(.diui-video-fallback){background:var(--ui-surface)}
.diui-video-player,.diui-video-frame,.diui-video-facade,.diui-video-fallback{position:absolute;inset:0;width:100%;height:100%;border:0;display:block}
.diui-video-facade{padding:0;cursor:pointer;background:linear-gradient(135deg,#1f2937,#111827);color:#fff;font:inherit}
.diui-video-facade[data-provider=youtube]{background:linear-gradient(135deg,#3a0d0d,#111)}
.diui-video-facade[data-provider=bilibili]{background:linear-gradient(135deg,#0b3d55,#111)}
.diui-video-facade img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.85}
.diui-video-play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:64px;height:64px;border-radius:50%;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;font-size:24px;padding-left:4px;box-sizing:border-box}
.diui-video-facade:hover .diui-video-play{background:var(--ui-accent)}
.diui-video-facade:focus-visible{outline:3px solid var(--ui-accent);outline-offset:-3px}
.diui-video-note{position:absolute;left:8px;bottom:8px;right:8px;font-size:12px;text-align:left;text-shadow:0 1px 2px #000}
.diui-video-fallback{display:flex;flex-direction:column;justify-content:center;align-items:center;gap:4px;padding:12px;text-align:center;font-size:13px;border:1px dashed var(--ui-border);border-radius:var(--ui-radius);box-sizing:border-box}
.diui-video-open{margin-left:auto;color:var(--ui-accent)}
.diui-map{margin:0;min-width:0;display:flex;flex-direction:column;gap:6px}
.diui-map-stage{position:relative;overflow:hidden;border:1px solid var(--ui-border);border-radius:var(--ui-radius);background:color-mix(in srgb,var(--ui-accent) 9%,var(--ui-bg));cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}
.diui-map-stage[data-dragging]{cursor:grabbing}
.diui-map-stage:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}
.diui-map-base,.diui-map-overlay,.diui-map-tiles{position:absolute;inset:0;display:block}
.diui-map-tile{position:absolute;max-width:none;pointer-events:none}
.diui-map-land{fill:color-mix(in srgb,var(--ui-text) 10%,var(--ui-bg));stroke:color-mix(in srgb,var(--ui-text) 28%,var(--ui-bg));stroke-width:.8;stroke-linejoin:round}
.diui-map-graticule{fill:none;stroke:var(--ui-border);stroke-width:1}
.diui-map-route{fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
.diui-map-route[data-dashed]{stroke-dasharray:7 6}
.diui-map-route-halo{fill:none;stroke:var(--ui-bg);stroke-width:6;stroke-linecap:round;stroke-linejoin:round;opacity:.8}
.diui-map-marker{cursor:pointer}
.diui-map-marker circle{stroke:#fff;stroke-width:2}
.diui-map-marker[data-selected] circle{stroke:var(--ui-text);stroke-width:2.5}
.diui-map-marker text{font-size:12px;fill:var(--ui-text);paint-order:stroke;stroke:var(--ui-bg);stroke-width:3px;stroke-linejoin:round}
.diui-map-controls{position:absolute;top:8px;left:8px;display:flex;flex-direction:column;gap:4px}
.diui-map-button{font:inherit;font-size:16px;line-height:1;width:30px;height:30px;border:1px solid var(--ui-border);border-radius:6px;background:var(--ui-bg);color:var(--ui-text);cursor:pointer;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.diui-map-button:hover:not(:disabled){border-color:var(--ui-accent);color:var(--ui-accent)}
.diui-map-button:disabled{opacity:.45;cursor:default}
.diui-map-button:focus-visible,.diui-map-item:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}
.diui-map-attrib,.diui-map-scale{position:absolute;bottom:4px;font-size:10px;line-height:1.4;color:var(--ui-text);background:color-mix(in srgb,var(--ui-bg) 80%,transparent);padding:1px 6px;border-radius:4px;pointer-events:none}
.diui-map-attrib{right:4px;max-width:70%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:auto}
.diui-map-scale{left:4px;display:flex;align-items:center;gap:6px}
.diui-map-scale span{display:inline-block;height:6px;border:1.5px solid var(--ui-text);border-top:0}
.diui-map-hint{margin:0;font-size:12px;color:var(--ui-muted)}
.diui-map-notice{margin:0;font-size:12px;color:var(--ui-warning)}
.diui-map-detail{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;padding:8px 12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-surface)}
.diui-map-detail>div{flex-basis:100%}
.diui-map-coords{font-size:12px;color:var(--ui-muted);font-variant-numeric:tabular-nums}
.diui-map-list{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px;max-height:160px;overflow:auto}
.diui-map-item{display:inline-flex;align-items:center;gap:8px;font:inherit;font-size:12px;border:1px solid var(--ui-border);background:var(--ui-bg);color:var(--ui-text);border-radius:6px;padding:4px 8px;cursor:pointer}
.diui-map-item[aria-pressed=true]{border-color:var(--ui-accent);color:var(--ui-accent)}
.diui-map-item i{width:8px;height:8px;border-radius:50%;display:inline-block}
@media (pointer:coarse){.diui-map-button{width:38px;height:38px}.diui-map-item{min-height:32px}}
.diui-tabs{min-width:0}
.diui-tablist{display:flex;gap:4px;border-bottom:1px solid var(--ui-border);margin-bottom:12px;overflow-x:auto}
.diui-tab{border:0;background:none;font:inherit;font-size:13px;font-weight:500;color:var(--ui-muted);padding:8px 12px;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap;overflow-wrap:normal}
.diui-tab[aria-selected=true]{color:var(--ui-text);border-bottom-color:var(--ui-text)}
.diui-button{font:inherit;font-size:13px;font-weight:500;line-height:1.4;border:1px solid var(--ui-border);background:var(--ui-bg);color:var(--ui-text);border-radius:6px;padding:4px 12px;min-height:28px;max-width:100%;min-width:0;overflow-wrap:anywhere;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s}
.diui-button:hover:not(:disabled){border-color:color-mix(in srgb,var(--ui-text) 22%,transparent);background:var(--ui-surface)}
.diui-button[data-variant=primary],.diui-choice-submit{background:var(--ui-text);border-color:var(--ui-text);color:var(--ui-bg)}
.diui-button[data-variant=primary]:hover:not(:disabled),.diui-choice-submit:hover:not(:disabled){background:var(--ui-text);border-color:var(--ui-text);opacity:.88}
.diui-button:disabled{opacity:.55;cursor:default}
.diui-button:focus-visible,.diui-tab:focus-visible,.diui-field input:focus-visible,.diui-field select:focus-visible,.diui-field textarea:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}
.diui-action{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;max-width:100%;min-width:0}
.diui-note{font-size:12px;color:var(--ui-muted)}
.diui-choice-recommended{font-size:11px;font-weight:500;color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 8%,var(--ui-bg));border:1px solid transparent;border-radius:6px;padding:1px 8px}
.diui-choice-hint{font-size:12px;line-height:1.6;color:var(--ui-muted);overflow-wrap:anywhere}
.diui-choice-option input:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
.diui-choice fieldset{border:0;margin:0;padding:0;min-width:0}
.diui-form{display:flex;flex-direction:column;gap:12px}
.diui-choice{border:0;margin:0;padding:0;min-width:0;display:flex;flex-direction:column;gap:12px}
.diui-choice-question{padding:0;font-weight:500;font-size:15px;margin-bottom:4px}
.diui-choice-options{display:flex;flex-direction:column;gap:8px}
.diui-choice-option{display:flex;align-items:flex-start;gap:12px;padding:12px;min-width:0;max-width:100%;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);cursor:pointer;transition:border-color .15s,background .15s}
.diui-choice-option:hover{border-color:color-mix(in srgb,var(--ui-text) 22%,transparent);background:var(--ui-surface)}
.diui-choice-option[data-selected]{border-color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 6%,var(--ui-bg))}
.diui-choice fieldset:disabled .diui-choice-option{cursor:default}
.diui-choice fieldset:disabled .diui-choice-option:not([data-selected]){opacity:.55}
.diui-choice-option input{margin:3px 0 0;accent-color:var(--ui-accent);flex:none}
.diui-choice-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.diui-choice-label{min-width:0}
.diui-choice-desc{font-size:12px;color:var(--ui-muted)}
.diui-choice-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.diui-choice-group-footer{display:flex;flex-direction:column;gap:8px;padding:12px 16px;border-top:1px solid var(--ui-border);min-width:0}
.diui-tail>.diui-choice-group-footer{border:1px solid var(--ui-border);border-radius:var(--ui-radius);background:var(--ui-bg)}
.diui-tabpanel>.diui-choice-group-footer,.diui-remote>.diui-choice-group-footer{padding:12px 0 0;margin-top:12px}
.diui-choice-group-progress{font-size:12px;font-weight:500;color:var(--ui-muted);font-variant-numeric:tabular-nums}
.diui-form-title{margin:0;font-size:14px;font-weight:500}
.diui-field{display:flex;flex-direction:column;gap:4px;font-size:13px}
.diui-field[data-type=checkbox]{flex-direction:row-reverse;justify-content:flex-end;align-items:center;gap:8px}
.diui-field-label{color:var(--ui-muted)}
.diui-required{color:var(--ui-error)}
.diui-field input:not([type=checkbox]),.diui-field select,.diui-field textarea{font:inherit;color:var(--ui-text);background:var(--ui-bg);border:1px solid var(--ui-border);border-radius:6px;padding:8px 12px;width:100%;box-sizing:border-box}
.diui-form-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.diui-form-actions>button[type=submit]{width:auto;flex:0 0 auto}
.diui-tail{display:flex;flex-direction:column;gap:8px;margin-top:4px}
.diui-compose{display:flex;flex-direction:column;gap:16px;padding:4px 16px 16px}
.diui-compose>.diui-render{padding:0}
.diui-compose-widget-head{font-weight:500;font-size:13px;margin-bottom:8px}
.diui-compose-pointer{font-size:12px;color:var(--ui-muted);border:1px dashed var(--ui-border);border-radius:var(--ui-radius);padding:8px 12px}
.diui-compose-salvaged{display:flex;flex-direction:column;gap:12px;padding:12px 16px;border-bottom:1px solid var(--ui-border)}
.diui-md{font-size:14px;line-height:1.65;overflow-wrap:anywhere}
.diui-md>:first-child{margin-top:0}
.diui-md>:last-child{margin-bottom:0}
.diui-md h1,.diui-md h2,.diui-md h3,.diui-md h4{line-height:1.3;font-weight:500;letter-spacing:-.01em;margin:1.1em 0 .45em}
.diui-md h1{font-size:1.35em;font-weight:600}
.diui-md h2{font-size:1.2em}
.diui-md h3{font-size:1.08em}
.diui-md h4{font-size:1em}
.diui-md p,.diui-md ul,.diui-md ol,.diui-md blockquote,.diui-md table,.diui-md pre{margin:.6em 0}
.diui-md ul,.diui-md ol{padding-left:1.4em}
.diui-md li+li{margin-top:.2em}
.diui-md blockquote{margin-left:0;padding:4px 12px;border-left:2px solid var(--ui-border);color:var(--ui-muted)}
.diui-md code{font-family:var(--ui-mono);font-size:.92em;background:var(--ui-surface);padding:1px 4px;border-radius:4px}
.diui-md pre{padding:12px;border-radius:var(--ui-radius);background:var(--ui-surface);border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);overflow:auto}
.diui-md pre code{background:none;padding:0;font-size:12.5px}
.diui-md table{border-collapse:collapse;width:100%;font-size:13px;display:block;overflow:auto}
.diui-md th,.diui-md td{padding:8px 12px;border:1px solid var(--ui-border);text-align:left;vertical-align:top}
.diui-md th{background:var(--ui-surface);font-weight:500;font-size:12px;color:var(--ui-muted)}
.diui-md a{color:var(--ui-accent)}
.diui-md hr{border:0;border-top:1px solid var(--ui-border);margin:1em 0}
.diui-md img{max-width:100%}
@media (max-width:560px){.diui-compose{padding:2px 10px 10px}.diui-compose-salvaged{padding:8px 10px 10px}}
.diui-node-error{font-size:12px;color:var(--ui-error);border:1px dashed var(--ui-error);border-radius:var(--ui-radius);padding:6px 8px}
.diui-sort{margin-left:4px;opacity:.45;font-size:11px}
th[aria-sort] .diui-sort{opacity:1;color:var(--ui-accent)}
.diui-plot,.diui-chart{position:relative}
.diui-plot{margin:0;min-width:0}
.diui-plot-stage{position:relative}
.diui-chart-svg{touch-action:pan-y}
.diui-chart-svg .diui-hover-band{fill:var(--ui-text);opacity:.05}
.diui-chart-svg .diui-crosshair{stroke:var(--ui-muted);stroke-dasharray:3 3;stroke-width:1}
.diui-hover-dot{stroke:var(--ui-bg);stroke-width:2}
.diui-tooltip{position:absolute;top:6px;transform:translateX(-50%);pointer-events:none;background:var(--ui-bg);border:1px solid var(--ui-border);border-radius:var(--ui-radius);padding:4px 8px;font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,.12);white-space:nowrap;z-index:2;font-variant-numeric:tabular-nums}
.diui-tooltip i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px}
.diui-tooltip-head{font-weight:500;margin-bottom:4px}
.diui-legend-item[data-error]{color:var(--ui-error);text-decoration:underline dotted}
.diui-params{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px 16px;margin-top:12px;align-items:center}
.diui-param,.diui-range{display:flex;align-items:center;gap:12px;font-size:13px;min-width:0}
.diui-param-name{color:var(--ui-muted);min-width:2ch;white-space:nowrap}
.diui-param input,.diui-range input{flex:1;min-width:80px;accent-color:var(--ui-accent)}
.diui-param-value,.diui-range output{font-variant-numeric:tabular-nums;min-width:4ch;text-align:right;color:var(--ui-text)}
.diui-param-reset{justify-self:start;font-size:12px}
.diui-timeline{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.diui-timeline-item{position:relative;display:flex;gap:12px;padding-bottom:16px}
.diui-timeline-item:last-child{padding-bottom:0}
.diui-timeline-item::before{content:"";position:absolute;left:5px;top:16px;bottom:0;width:2px;background:var(--ui-border)}
.diui-timeline-item:last-child::before{display:none}
.diui-timeline-dot{flex:none;width:12px;height:12px;margin-top:4px;border-radius:50%;background:var(--ui-bg);border:2px solid var(--ui-muted)}
.diui-timeline-item[data-tone=success] .diui-timeline-dot{border-color:var(--ui-success)}
.diui-timeline-item[data-tone=warning] .diui-timeline-dot{border-color:var(--ui-warning)}
.diui-timeline-item[data-tone=error] .diui-timeline-dot{border-color:var(--ui-error)}
.diui-timeline-item[data-tone=muted] .diui-timeline-dot{border-color:var(--ui-border)}
.diui-timeline-body{flex:1 1 auto;min-width:0}
.diui-timeline-time{font-size:12px;color:var(--ui-muted)}
.diui-timeline-title{font-weight:500}
.diui-timeline-text{color:var(--ui-muted);font-size:13px}
.diui-lib{min-width:0}
.diui-lib-pending{display:flex;flex-direction:column;gap:6px}
.diui-lib-pending-status{font-size:12px;color:var(--ui-muted)}
.diui-button[aria-busy=true]{cursor:progress}
.diui-accordion{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-accordion-title,.diui-steps-title,.diui-kv-title,.diui-sources-title,.diui-followup-title,.diui-calendar-title{margin:0 0 4px;font-size:13px;font-weight:500}
.diui-accordion-item{border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-bg);overflow:hidden}
.diui-accordion-trigger{display:flex;align-items:center;gap:8px;width:100%;border:0;background:var(--ui-surface);color:var(--ui-text);font:inherit;padding:8px 12px;cursor:pointer;text-align:left}
.diui-accordion-trigger:hover{background:color-mix(in srgb,var(--ui-text) 4%,var(--ui-surface))}
.diui-accordion-trigger:focus-visible,.diui-segmented-btn:focus-visible,.diui-followup-chip:focus-visible,.diui-kv-copy:focus-visible,.diui-calendar-event:focus-visible,.diui-calendar-view-btn:focus-visible,.diui-switch:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.diui-accordion-head{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.diui-accordion-label{font-weight:500;font-size:13.5px}
.diui-accordion-sub{font-size:12px;color:var(--ui-muted)}
.diui-accordion-caret{color:var(--ui-muted);font-size:12px;transition:transform .15s}
.diui-accordion-item[data-open] .diui-accordion-caret{transform:rotate(90deg)}
.diui-accordion-panel{padding:12px;border-top:1px solid var(--ui-border);display:flex;flex-direction:column;gap:8px;font-size:13.5px}
.diui-accordion-panel[hidden]{display:none}
.diui-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-step{display:flex;align-items:flex-start;gap:12px;padding:12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-bg)}
.diui-step[data-status=active]{border-color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 6%,var(--ui-bg))}
.diui-step[data-status=done]{border-color:color-mix(in srgb,var(--ui-success) 45%,var(--ui-border))}
.diui-step[data-status=error]{border-color:var(--ui-error);background:color-mix(in srgb,var(--ui-error) 6%,var(--ui-bg))}
.diui-step-index{flex:none;width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:500;border:1.5px solid var(--ui-border);color:var(--ui-muted);background:var(--ui-surface)}
.diui-step[data-status=done] .diui-step-index{border-color:var(--ui-success);background:var(--ui-success);color:var(--ui-accent-text)}
.diui-step[data-status=active] .diui-step-index{border-color:var(--ui-accent);background:var(--ui-accent);color:var(--ui-accent-text)}
.diui-step[data-status=error] .diui-step-index{border-color:var(--ui-error);background:var(--ui-error);color:var(--ui-accent-text)}
.diui-step-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.diui-step-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.diui-step-title{font-weight:500;font-size:13.5px}
.diui-step-desc{font-size:12.5px;color:var(--ui-muted)}
.diui-kv{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-kv-grid{display:grid;gap:8px;grid-template-columns:repeat(var(--diui-kv-cols,2),minmax(0,1fr));margin:0}
@container (max-width:480px){.diui-kv-grid{grid-template-columns:minmax(0,1fr)}}
.diui-kv-item{padding:12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-bg);min-width:0;display:flex;flex-direction:column;gap:4px}
.diui-kv-key{font-size:12px;color:var(--ui-muted);margin:0}
.diui-kv-val-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:0}
.diui-kv-val{font-weight:500;font-size:13.5px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.diui-kv-item[data-tone=success] .diui-kv-val{color:var(--ui-success)}
.diui-kv-item[data-tone=warning] .diui-kv-val{color:var(--ui-warning)}
.diui-kv-item[data-tone=error] .diui-kv-val{color:var(--ui-error)}
.diui-kv-item[data-tone=info] .diui-kv-val{color:var(--ui-accent)}
.diui-kv-item[data-tone=muted] .diui-kv-val{color:var(--ui-muted)}
.diui-kv-hint{font-size:11.5px;color:var(--ui-muted)}
.diui-kv-copy{flex:none;border:1px solid var(--ui-border);background:var(--ui-surface);color:var(--ui-muted);border-radius:6px;font:inherit;font-size:11px;padding:2px 8px;cursor:pointer}
.diui-kv-copy:hover{color:var(--ui-text);border-color:color-mix(in srgb,var(--ui-text) 22%,transparent)}
.diui-empty-state{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:24px 16px;border:1px dashed var(--ui-border);border-radius:var(--ui-radius);background:var(--ui-surface)}
.diui-empty-state[data-tone=warning]{border-color:var(--ui-warning)}
.diui-empty-state[data-tone=error]{border-color:var(--ui-error)}
.diui-empty-state[data-tone=info]{border-color:var(--ui-accent)}
.diui-empty-state[data-tone=success]{border-color:var(--ui-success)}
.diui-empty-state-title{margin:0;font-size:14.5px;font-weight:500}
.diui-empty-state-desc{font-size:13px;color:var(--ui-muted);max-width:48ch}
.diui-empty-state-actions{margin-top:4px}
.diui-followup{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-followup-list{display:flex;flex-wrap:wrap;gap:8px}
.diui-followup-chip{display:inline-flex;align-items:center;gap:8px;font:inherit;font-size:12.5px;font-weight:500;border:1px solid var(--ui-border);background:var(--ui-bg);color:var(--ui-text);border-radius:6px;padding:4px 12px;cursor:pointer;text-align:left;max-width:100%;min-width:0;transition:background .15s,border-color .15s}
.diui-followup-chip:hover:not(:disabled){border-color:color-mix(in srgb,var(--ui-text) 22%,transparent);background:var(--ui-surface)}
.diui-followup-chip[data-sent]{border-color:var(--ui-accent);color:var(--ui-accent)}
.diui-followup-chip:disabled{opacity:.55;cursor:default}
.diui-sources{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-sources-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.diui-source-item{display:flex;align-items:baseline;gap:8px;padding:8px 12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-bg);font-size:12.5px}
.diui-source-idx{flex:none;font-size:11px;font-weight:500;color:var(--ui-muted);background:var(--ui-surface);border-radius:4px;padding:1px 6px;font-variant-numeric:tabular-nums}
.diui-source-body{flex:1 1 auto;min-width:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px}
.diui-source-link{color:var(--ui-accent);font-weight:500;text-decoration:none;overflow-wrap:anywhere}
.diui-source-link:hover{text-decoration:underline}
.diui-source-title{font-weight:500;overflow-wrap:anywhere}
.diui-source-tag{font-size:11.5px;color:var(--ui-muted);background:color-mix(in srgb,var(--ui-text) 7%,var(--ui-bg));border:1px solid transparent;border-radius:6px;padding:1px 8px;min-width:0;max-width:100%}
.diui-source-note{flex-basis:100%;font-size:12px;color:var(--ui-muted)}
.diui-segmented{display:flex;flex-direction:column;gap:4px;min-width:0}
.diui-segmented-label{font-size:12.5px;color:var(--ui-muted)}
.diui-segmented-track{display:inline-flex;flex-wrap:wrap;gap:2px;padding:3px;border-radius:var(--ui-radius);background:var(--ui-surface);border:1px solid var(--ui-border);align-self:flex-start;max-width:100%}
.diui-segmented-btn{font:inherit;font-size:12.5px;border:0;background:transparent;color:var(--ui-muted);border-radius:6px;padding:4px 12px;cursor:pointer;font-weight:500;min-width:0;max-width:100%}
.diui-segmented-btn[aria-checked=true],.diui-segmented-btn[aria-selected=true]{background:var(--ui-bg);color:var(--ui-text);box-shadow:0 1px 2px rgba(0,0,0,.06);font-weight:500}
.diui-choice-options[data-variant=chips]{flex-direction:row;flex-wrap:wrap;gap:8px}
.diui-choice-options[data-variant=chips] .diui-choice-option{padding:4px 12px;border-radius:6px;align-items:center}
.diui-field[data-type=switch]{flex-direction:row;justify-content:space-between;align-items:center;gap:12px}
.diui-switch{position:relative;width:38px;height:22px;border-radius:999px;border:1px solid var(--ui-border);background:var(--ui-surface);cursor:pointer;padding:0;flex:none;transition:background .15s}
.diui-switch[aria-checked=true]{background:var(--ui-accent);border-color:var(--ui-accent)}
.diui-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s;box-shadow:0 1px 2px rgba(0,0,0,.2)}
.diui-switch[aria-checked=true] .diui-switch-thumb{transform:translateX(16px)}
.diui-tags{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:4px 8px;border:1px solid var(--ui-border);border-radius:6px;background:var(--ui-bg)}
.diui-tags[data-duplicate=true]{border-color:var(--ui-warning)}
.diui-tag-chip{display:inline-flex;align-items:center;gap:4px;font-size:12px;padding:2px 8px;border-radius:6px;background:color-mix(in srgb,var(--ui-text) 7%,var(--ui-bg));border:1px solid transparent;min-width:0;max-width:100%}
.diui-tag-remove{border:0;background:none;color:var(--ui-muted);cursor:pointer;padding:0 2px;font:inherit;line-height:1}
.diui-tag-remove:hover{color:var(--ui-error)}
.diui-tags input.diui-tag-input{border:0;padding:2px 4px;flex:1 1 120px;min-width:80px;width:auto;background:transparent}
.diui-tags input.diui-tag-input:focus-visible{outline:none}
.diui-daterange{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px}
@container (max-width:420px){.diui-daterange{grid-template-columns:1fr}}
.diui-select-wrap{display:flex;flex-direction:column;gap:4px}
.diui-calendar{display:flex;flex-direction:column;gap:8px;min-width:0}
.diui-calendar-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.diui-calendar-tz{font-size:11.5px;color:var(--ui-muted);background:color-mix(in srgb,var(--ui-text) 7%,var(--ui-bg));border:1px solid transparent;border-radius:6px;padding:2px 8px}
.diui-calendar-views{display:inline-flex;gap:2px;padding:2px;border:1px solid var(--ui-border);border-radius:var(--ui-radius);background:var(--ui-surface)}
.diui-calendar-view-btn{font:inherit;font-size:12px;border:0;background:transparent;color:var(--ui-muted);padding:4px 8px;border-radius:6px;cursor:pointer}
.diui-calendar-view-btn[aria-pressed=true]{background:var(--ui-bg);color:var(--ui-text);font-weight:500}
.diui-calendar-grid{display:grid;grid-template-columns:48px repeat(var(--diui-cal-days,7),minmax(0,1fr));border:1px solid var(--ui-border);border-radius:var(--ui-radius);overflow:hidden;background:var(--ui-bg)}
.diui-calendar-head-cell{padding:8px 4px;text-align:center;font-size:11.5px;font-weight:500;color:var(--ui-muted);background:var(--ui-surface);border-bottom:1px solid var(--ui-border);border-left:1px solid var(--ui-border)}
.diui-calendar-allday-label{padding:4px;font-size:10.5px;color:var(--ui-muted);text-align:right;border-bottom:1px solid var(--ui-border);background:var(--ui-surface)}
.diui-calendar-allday-cell{padding:3px;border-left:1px solid var(--ui-border);border-bottom:1px solid var(--ui-border);display:flex;flex-direction:column;gap:2px;min-height:22px}
.diui-calendar-hours{display:flex;flex-direction:column;background:var(--ui-surface)}
.diui-calendar-hour-label{font-size:10.5px;color:var(--ui-muted);text-align:right;padding:0 4px;box-sizing:border-box;border-bottom:1px dashed var(--ui-border);font-variant-numeric:tabular-nums}
.diui-calendar-day-col{position:relative;border-left:1px solid var(--ui-border);background:repeating-linear-gradient(to bottom,transparent 0,transparent calc(var(--diui-cal-hour-h,36px) - 1px),var(--ui-border) calc(var(--diui-cal-hour-h,36px) - 1px),var(--ui-border) var(--diui-cal-hour-h,36px))}
.diui-calendar-event{position:absolute;box-sizing:border-box;border-radius:6px;padding:2px 4px;font:inherit;font-size:11px;line-height:1.25;text-align:left;overflow:hidden;cursor:pointer;border:1px solid currentColor;background:color-mix(in srgb,currentColor 14%,var(--ui-bg))}
.diui-calendar-event[data-selected]{outline:2px solid var(--ui-text);z-index:2}
.diui-calendar-event-title{font-weight:500;display:block;color:var(--ui-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diui-calendar-event-time{font-size:10px;color:var(--ui-muted);display:block;font-variant-numeric:tabular-nums}
.diui-calendar-allday-pill{border-radius:6px;padding:2px 6px;font:inherit;font-size:11px;text-align:left;cursor:pointer;border:1px solid currentColor;background:color-mix(in srgb,currentColor 14%,var(--ui-bg));color:var(--ui-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.diui-calendar-agenda{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.diui-calendar-agenda-item{display:flex;align-items:baseline;gap:12px;padding:8px 12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-bg);cursor:pointer;text-align:left;width:100%;font:inherit;color:var(--ui-text)}
.diui-calendar-agenda-item[data-selected]{border-color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 6%,var(--ui-bg))}
.diui-calendar-agenda-time{flex:none;font-size:12px;color:var(--ui-muted);font-variant-numeric:tabular-nums;min-width:110px}
.diui-calendar-detail{padding:12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-surface);font-size:12.5px;display:flex;flex-direction:column;gap:4px}
.diui-audio{margin:0;min-width:0;display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid color-mix(in srgb,var(--ui-border) 75%,transparent);border-radius:var(--ui-radius);background:var(--ui-surface)}
.diui-audio-player{width:100%;height:38px}
.diui-audio-fallback{display:flex;flex-direction:column;gap:2px;font-size:12.5px;padding:6px 0}
.diui-audio-fallback[data-pending=true]{padding:8px 10px;border:1px solid color-mix(in srgb,var(--ui-border) 60%,transparent);border-radius:var(--ui-radius)}
.diui-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.diui-prompt-bar{position:sticky;bottom:0;z-index:2;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 12px;border-top:1px solid var(--ui-border);background:color-mix(in srgb,var(--ui-accent) 5%,var(--ui-surface));box-shadow:0 -2px 8px color-mix(in srgb,var(--ui-text) 6%,transparent);font-size:12.5px;line-height:1.45;animation:diui-prompt-in .12s ease-out}
.diui-prompt-bar:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.diui-shell[data-plain] .diui-prompt-bar,.diui-remote-widget .diui-prompt-bar{border:1px solid var(--ui-border);border-radius:var(--ui-radius);margin-top:8px}
.diui-prompt-body{flex:1 1 200px;min-width:0;display:flex;align-items:baseline;gap:6px}
.diui-prompt-label{flex:none;font-size:11.5px;font-weight:500;color:var(--ui-muted);user-select:none}
.diui-prompt-text{flex:1 1 auto;min-width:0;color:var(--ui-text);white-space:pre-wrap;overflow-wrap:anywhere;max-height:120px;overflow-y:auto}
.diui-prompt-actions{flex:none;display:inline-flex;align-items:center;gap:6px;margin-left:auto}
.diui-prompt-actions .diui-button{min-height:28px;padding:3px 10px;font-size:12px}
.diui-prompt-cancel{background:transparent;border-color:transparent;color:var(--ui-muted)}
.diui-prompt-cancel:hover:not(:disabled){background:var(--ui-bg);border-color:var(--ui-border);color:var(--ui-text)}
@media (pointer:coarse){.diui-prompt-bar{gap:8px 10px;padding:10px 12px}.diui-prompt-actions{gap:8px}.diui-prompt-actions .diui-button{min-height:44px;min-width:44px;padding:8px 14px;font-size:13px}}
@keyframes diui-prompt-in{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.diui-dots i,.diui-shimmer,.diui-blueprint-track::after,.diui-photo-img,.diui-gallery-img,.diui-photo-fallback[data-pending=true],.diui-video-fallback[data-pending=true],.diui-audio-fallback[data-pending=true],.diui-prompt-bar{animation:none}.diui-frame,.diui-progress-bar,.diui-accordion-caret,.diui-switch,.diui-switch-thumb{transition:none}}
`
