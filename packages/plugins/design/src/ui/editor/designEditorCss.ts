/**
 * The Design canvas editor's stylesheet (hosted frame).
 *
 * Colours are the viewer's theme roles (`--happier-plugin-color-*`, projected into every hosted frame); type sizes
 * come from plugin-ui's type scale, the one owner of Happier's type metrics; the frame paints in its own tokens. The
 * selection is the platform's selection blue; the agent is ink. Floating chrome (tool pill, floating panels, menus)
 * takes the floating material; everything in flow (band, rails, artboards) keeps the flat ink edge.
 */
import {
  HAPPIER_BUTTON_METRICS,
  HAPPIER_FIELD_BOX_GEOMETRY,
  HAPPIER_FOCUS_RING_V1,
  HAPPIER_PAGE_METRICS,
  HAPPIER_SEGMENTED_GEOMETRY,
  HAPPIER_SLIDER_METRICS,
  HAPPIER_SWITCH_METRICS,
  HAPPIER_TYPE_SCALE,
  HAPPIER_TYPE_WEIGHT,
} from '@happier-dev/plugin-ui';

import { DESIGN_FRAME_PAPER } from '../../render/renderDesignFrame.js';

const type = (role: keyof typeof HAPPIER_TYPE_SCALE) =>
  `--dce-${role}-size:${HAPPIER_TYPE_SCALE[role].fontSize}px;--dce-${role}-line:${HAPPIER_TYPE_SCALE[role].lineHeight}px;`;
const seg = HAPPIER_SEGMENTED_GEOMETRY;
const field = HAPPIER_FIELD_BOX_GEOMETRY;
const slider = HAPPIER_SLIDER_METRICS;
const switchBox = HAPPIER_SWITCH_METRICS.default;
/**
 * Control geometry from plugin-ui's control metrics (the owners Happier's React controls and the hosted HTML kit
 * read): buttons and fields at the control height and radius, the segmented track and its segments, the dense
 * inspector field at the chip density, the slider and the switch. Exposed as custom properties so every Design
 * stylesheet (editor, parts, systems) draws its controls from the same numbers.
 */
const controls = [
  `--dce-control-h:${HAPPIER_PAGE_METRICS.controlHeightPx}px;--dce-control-r:${field.radiusPx}px;`,
  `--dce-btn-pad-x:var(--happier-plugin-spacing-large,12px);--dce-btn-disabled:${HAPPIER_BUTTON_METRICS.disabledOpacity};`,
  `--dce-seg-pad:${seg.trackPaddingPx}px;--dce-seg-r:${seg.trackRadiusPx.default}px;--dce-seg-item-r:${seg.segmentRadiusPx.default}px;`,
  `--dce-seg-item-h:${seg.labelSlotPx.default + seg.segmentPaddingVerticalPx.default * 2}px;--dce-seg-item-px:${seg.segmentPaddingHorizontalPx}px;`,
  `--dce-seg-c-r:${seg.trackRadiusPx.compact}px;--dce-seg-c-item-r:${seg.segmentRadiusPx.compact}px;`,
  `--dce-seg-c-item-h:${seg.labelSlotPx.compact + seg.segmentPaddingVerticalPx.compact * 2}px;--dce-seg-disabled:${seg.disabledOpacity};`,
  `--dce-field-h:${field.chipHeightPx}px;--dce-field-pl:${field.chipPaddingLeftPx}px;--dce-field-pr:${field.chipPaddingRightPx}px;--dce-field-gap:${field.chipGapPx}px;`,
  `--dce-slider-track:${slider.trackHeightPx}px;--dce-slider-thumb:${slider.thumbSizePx}px;--dce-slider-ring:${slider.thumbRingWidthPx}px;`,
  `--dce-switch-w:${switchBox.trackWidth}px;--dce-switch-h:${switchBox.trackHeight}px;--dce-switch-thumb:${switchBox.thumbSize}px;--dce-switch-pad:${switchBox.padding}px;`,
  `--dce-switch-travel:${switchBox.trackWidth - switchBox.thumbSize - switchBox.padding * 2}px;`,
  `--dce-focus-w:${HAPPIER_FOCUS_RING_V1.widthPx}px;--dce-focus-gap:${HAPPIER_FOCUS_RING_V1.gapPx}px;`,
].join('');

export const DESIGN_EDITOR_CSS = `
.dce{--dce-sheet-medium:56;${type('label')}${type('body')}${type('meta')}${type('micro')}${controls}
--dce-regular:${HAPPIER_TYPE_WEIGHT.regular};--dce-medium:${HAPPIER_TYPE_WEIGHT.medium};--dce-semi:${HAPPIER_TYPE_WEIGHT.semiBold};
--dce-text:var(--happier-plugin-color-text,#1C1C1E);--dce-text2:var(--happier-plugin-color-secondary-text,#6C6C70);--dce-text3:var(--happier-plugin-color-muted-text,#99999D);
--dce-base:var(--happier-plugin-color-surface,#fff);--dce-canvas:var(--happier-plugin-color-canvas,#F5F5F5);--dce-float:var(--dce-base);
--dce-divider:var(--happier-plugin-color-divider,rgba(0,0,0,.06));--dce-border:var(--happier-plugin-color-border,rgba(0,0,0,.07));
--dce-sel:var(--happier-plugin-color-blue,#007AFF);--dce-accent:var(--happier-plugin-color-accent,#1C1C1E);--dce-on-accent:var(--happier-plugin-color-on-accent,#fff);
--dce-row-sel:color-mix(in srgb,var(--dce-text) 5.5%,transparent);--dce-field:color-mix(in srgb,var(--dce-text) 5%,transparent);
--dce-dot:color-mix(in srgb,var(--dce-text) 12%,transparent);
--dce-rim:0 0 0 1px color-mix(in srgb,var(--dce-text) 8%,transparent),0 14px 40px rgba(0,0,0,.14),0 4px 12px rgba(0,0,0,.06);
--dce-handle:var(--dce-base);
--dce-mark:var(--happier-plugin-color-focus,var(--dce-sel));--dce-well:color-mix(in srgb,var(--dce-text) 4%,var(--dce-base));--dce-input:var(--dce-base);
--dce-font:var(--happier-plugin-text-body-family,system-ui),system-ui,sans-serif;--dce-mono:var(--happier-plugin-text-code-family,ui-monospace),ui-monospace,monospace;
--dce-ease:cubic-bezier(.2,0,0,1);
position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;overflow:hidden;background:var(--dce-base);color:var(--dce-text);
font-family:var(--dce-font);font-size:var(--dce-body-size);line-height:var(--dce-body-line);-webkit-font-smoothing:antialiased;user-select:none}
/* On light a floating surface is the page's white, held by its edge and shadow; on dark it stands one step above the page. */
/* On dark the floating rim is a lighter top corner over a deeper shadow; on light, a breath darker edge (DESIGN.md Materials). */
.dce[data-appearance=dark]{--dce-well:var(--dce-canvas);--dce-input:var(--dce-canvas);--dce-float:var(--happier-plugin-color-elevated-surface,var(--dce-base));--dce-rim:inset 0 1px 0 color-mix(in srgb,var(--dce-text) 9%,transparent),0 0 0 1px color-mix(in srgb,var(--dce-text) 11%,transparent),0 16px 44px rgba(0,0,0,.5),0 4px 12px rgba(0,0,0,.3)}
.dce[data-appearance=dark] .dce-seg button.on,.dce[data-appearance=dark] .dce-dir button.on{background:var(--dce-float);box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dce-text) 8%,transparent),0 1px 2px rgba(0,0,0,.32)}
/* On a dark floating surface the track sinks to the page and the thumb rises above the surface. */
.dce[data-appearance=dark] :is(.dce-flt,.dce-sheet) .dce-seg{background:var(--dce-base)}
.dce[data-appearance=dark] :is(.dce-flt,.dce-sheet) .dce-seg button.on{background:color-mix(in srgb,var(--dce-text) 8%,var(--dce-float))}
.dce *{box-sizing:border-box}
:where(.dce) button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;text-align:inherit}
.dce .mono{font-family:var(--dce-mono)}
.dce-ib{width:28px;height:28px;border-radius:8px;display:inline-grid;place-items:center;color:var(--dce-text2);flex:none}
.dce-ib:hover{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-ib.on{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-dv{width:1px;height:18px;background:var(--dce-divider);flex:none}
.dce-btn{display:inline-flex;align-items:center;gap:6px;height:var(--dce-control-h);padding:0 var(--dce-btn-pad-x);border-radius:var(--dce-control-r);font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-medium);white-space:nowrap}
.dce-btn svg{width:16px;height:16px}
.dce-btn.ghost:hover{background:var(--dce-row-sel)}
.dce-btn.secondary{box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-btn.primary{background:var(--dce-accent);color:var(--dce-on-accent);font-weight:var(--dce-semi)}
.dce-btn:disabled{opacity:var(--dce-btn-disabled);cursor:default}
.dce-seg{display:flex;padding:var(--dce-seg-pad);border-radius:var(--dce-seg-r);background:var(--happier-plugin-color-control,var(--dce-field))}
.dce-lockseg .dce-seg button{display:block;flex:1 1 auto;min-width:0;text-align:center;padding:0 4px;overflow:hidden;text-overflow:ellipsis}
.dce-seg button:disabled{opacity:var(--dce-seg-disabled);cursor:default}
.dce-seg button{flex:1;height:var(--dce-seg-item-h);padding:0 var(--dce-seg-item-px);border-radius:var(--dce-seg-item-r);color:var(--dce-text2);font-size:var(--dce-body-size);display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap}
.dce-seg button.on{background:var(--dce-base);color:var(--dce-text);font-weight:var(--dce-semi);box-shadow:0 1px 2px rgba(0,0,0,.08),0 0 0 .5px rgba(0,0,0,.04)}
.dce-seg button em{font-style:normal;color:var(--dce-text3);font-weight:var(--dce-regular);font-variant-numeric:tabular-nums}
.dce button:focus-visible{outline:var(--dce-focus-w) solid var(--happier-plugin-color-focus,var(--dce-sel));outline-offset:var(--dce-focus-gap)}
.dce-sh{display:flex;align-items:center;justify-content:space-between;height:28px;padding:0 2px 0 8px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-semi);color:var(--dce-text2)}
.dce-sh .dce-ib{width:24px;height:24px}
.dce-sh .dce-ib svg{width:14px;height:14px}
.dce-hr{height:1px;background:var(--dce-divider);margin:8px 4px}
.dce-repo-notice{display:flex;align-items:start;justify-content:space-between;flex:none;flex-wrap:wrap;gap:8px 16px;padding:8px 12px;border-bottom:1px solid var(--dce-divider);background:var(--dce-base);color:var(--dce-text)}
.dce-repo-notice.line{align-items:center}
.dce-repo-notice.line .dce-btn{margin-inline:-8px;padding:0 8px;font-size:var(--dce-body-size)}
.dce-repo-notice p,.dce-repo-notice ul{margin:2px 0;color:var(--dce-text2)}
.dce-repo-notice ul{max-height:120px;overflow:auto;padding-inline-start:20px;overflow-wrap:anywhere;user-select:text}
.dce-repo-notice input{display:block;width:100%;margin-top:4px;padding:5px 8px;color:inherit;background:var(--dce-field);border:1px solid var(--dce-border);border-radius:var(--dce-control-r);font:inherit}
.dce-repo-notice-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dce-touch .dce-repo-notice{position:absolute;inset:calc(env(safe-area-inset-top,0px) + 72px) 12px auto;z-index:6;max-height:45%;overflow:auto;border:1px solid var(--dce-divider);border-radius:var(--dce-control-r)}
/* a notice that asks for a decision (lab design-studio-v2-1204 · repo conflict): a floating card with an amber edge, above the
   selection and its size (.dce-ov) and under menus and sheets */
.dce-repo-notice.caution,.dce-touch .dce-repo-notice.caution{align-items:center;gap:8px 12px;margin:12px;padding:10px 10px 10px 14px;border:0;border-radius:12px;background:var(--dce-float);box-shadow:inset 3px 0 0 var(--happier-plugin-color-attention,#C77700),var(--dce-rim)}
.dce-repo-notice.caution>svg{flex:none;align-self:flex-start;color:var(--happier-plugin-color-attention,#C77700)}
.dce-repo-notice.caution>[role=alert]{flex:1 1 300px;min-width:0;overflow-wrap:anywhere}
.dce-repo-notice.caution .dce-repo-notice-actions{margin-left:auto}
.dce-repo-notice.caution summary{width:max-content;max-width:100%;color:var(--dce-text2);cursor:pointer}
.dce-touch .dce-repo-notice.caution{align-items:start;margin:0}
.dce-touch .dce-repo-notice.caution>[role=alert]{flex-basis:calc(100% - 40px)}
.dce-touch .dce-repo-notice.caution .dce-repo-notice-actions{flex:1 0 100%}
.dce-touch .dce-repo-notice.caution .dce-btn{flex:1 1 auto;height:auto;min-height:40px;justify-content:center;white-space:normal;text-align:center}
.dce-touch .dce-repo-notice.caution summary{padding:6px 0}
@supports (anchor-name:--a){
.dce-studio .dce-canvas{anchor-name:--dce-canvas}
.dce-studio:has(.dce-canvas) .dce-repo-notice.over{position:absolute;z-index:6;inset:calc(anchor(--dce-canvas top) + 14px) calc(anchor(--dce-canvas right) + 16px) auto calc(anchor(--dce-canvas left) + 16px);margin:0;max-height:45%;overflow:auto}
}
.dce-touch[data-main-page] .dce-ttop{position:relative;inset:auto;flex:none;padding:12px calc(12px + var(--dce-ttop-end,0px)) 12px 12px;border-bottom:1px solid var(--dce-divider)}
/* a repo-backed Work's checkout (lab design-studio-v2-1204 7 · Repo-backed): the folder beside the title, the
   acknowledged save and Commit… in the band; on a phone the title's second line and a strip under the header */
.dce-checkout-identity{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;max-width:440px;height:28px;padding:0 10px;border-radius:14px;background:var(--dce-field);color:var(--dce-text2);font-size:var(--dce-meta-size);white-space:nowrap;overflow:hidden}
.dce-checkout-identity svg{flex:none;height:28px}
.dce-checkout-identity b{flex:1000 1 56px;max-width:max-content;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-checkout-identity code{flex:1 1 48px;max-width:max-content;min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--dce-mono);font-size:var(--dce-micro-size)}
.dce-checkout-identity>span{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-checkout-group{display:inline-flex;align-items:center;gap:4px;flex:none}
.dce-checkout-status{display:inline-flex;align-items:center;gap:5px;margin-right:4px;color:var(--dce-text2);font-size:var(--dce-meta-size);white-space:nowrap}
.dce-checkout-status code{color:var(--dce-text);font-family:var(--dce-mono);font-size:var(--dce-micro-size)}
.dce-checkout-status[data-state=unsaved]{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-checkout-strip{position:absolute;inset:calc(env(safe-area-inset-top,0px) + 68px) 12px auto;z-index:6;display:flex;align-items:center;gap:8px;pointer-events:none}
.dce-checkout-strip > *{pointer-events:auto}
.dce-checkout-strip .sp{flex:1}
.dce-checkout-strip .dce-checkout-identity,.dce-checkout-strip .dce-checkout-status,.dce-checkout-strip .dce-btn{height:32px;margin:0;padding:0 12px;border-radius:16px;background:var(--dce-float);box-shadow:var(--dce-rim)}
.dce-checkout-strip .dce-checkout-identity{padding-inline:6px}
.dce-touch:has(.dce-checkout-strip) .dce-repo-notice{top:calc(env(safe-area-inset-top,0px) + 112px)}
.dce-store-compare-page{flex:1;min-height:0;overflow:auto;padding:24px 16px}
.dce-store-compare{max-width:1136px;margin-inline:auto;min-width:0;container-type:inline-size}
.dce-store-compare h2{margin:0 0 20px;font-size:var(--dce-body-size);font-weight:var(--dce-semi)}
.dce-store-compare h3{margin:0 0 8px;color:var(--dce-text);font-size:var(--dce-body-size);font-weight:600}
.dce-store-compare-side{min-width:0;padding:16px;background:var(--dce-canvas);border:1px solid var(--dce-divider);border-radius:var(--dce-control-r)}
.dce-store-compare-side.single{padding:6px}
.dce-store-compare-canvas{--bg:var(--dce-base);--fg:var(--dce-text);--fg3:var(--dce-text3);--fill:var(--dce-canvas);--line:var(--dce-divider);--focus:var(--happier-plugin-color-focus,var(--dce-sel))}
.dce-store-compare-guidelines{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;user-select:text}
.dce-store-compare-details{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:24px;margin-top:8px}
.dce-store-compare-details section{min-width:0}
.dce-store-compare-details p{margin:2px 0;color:var(--dce-text2)}
.dce-store-compare-details ul{margin:0;padding:0;list-style:none}
.dce-store-compare-details li + li{border-top:1px solid var(--dce-divider);margin-top:8px;padding-top:8px}
.dce-store-compare-details strong{color:var(--dce-text);font-weight:600}
.dce-store-compare-kind,.dce-store-compare-conflict{color:var(--dce-text2);font-size:var(--dce-meta-size);font-weight:600}
.dce-store-compare-apply{align-self:start;padding:16px;border:1px solid var(--dce-divider);border-radius:var(--dce-control-r)}
.dce-store-compare-footer{display:flex;align-items:center;gap:8px;margin-top:12px}
.dce-store-compare-footer p{flex:1;min-width:0;font-size:var(--dce-meta-size)}
.dce-store-compare-footer-buttons{display:flex;flex:none;gap:8px;margin-left:auto}
@container (max-width:640px){
  .dce-store-compare-details{grid-template-columns:minmax(0,1fr)}
  .dce-store-compare-footer{flex-wrap:wrap}
  .dce-store-compare-footer p{flex-basis:100%}
}

/* header band (Studio): title, linked Session, presence, Share, Export / Code */
.dce-studio{container-type:inline-size}
.dce-band{height:56px;flex:none;display:flex;align-items:center;gap:8px;padding:0 calc(12px + var(--dce-ttop-end,0px)) 0 10px;border-bottom:1px solid var(--dce-divider);min-width:0;overflow:hidden}
.dce-band .sp{flex:1}
.dce-band .dce-btn{flex:none}
/* The title is the first to shorten; every action keeps its place. */
.dce-band>.dce-crumbw:has(>.dce-title){flex:0 1 auto;min-width:0}
/* The Project chip gives way before the title: its folder, then its name, shortens with dots, and a word with no room for
   them wraps under the chip's one visible line, which leaves the glyph (its tooltip and accessible name carry both). */
.dce-band>.dce-checkout-identity{flex:0 100000 auto;flex-wrap:wrap;align-content:flex-start;gap:0 6px;min-width:34px;line-height:28px}
/* the Machine this plugin runs on, drawn by Studio for the host (a canvas page has no host header) */
/* With room it keeps its width (the title gives way first) up to 240px; a longer name ends in an ellipsis after the glyph, and the
   button's title and accessible name carry it whole. A button is a flex box, so the words sit in their own clipping span. */
.dce-band .dce-btn.dce-machine{flex:none;max-width:240px;color:var(--dce-text2)}
.dce-machine svg{flex:none}
.dce-machine-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-machine-note{color:var(--dce-text3)}
.dce-machine-note::before{content:'·';margin:0 4px}
.dce-title{display:inline-flex;align-items:center;gap:4px;min-width:0;padding:0 4px;font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi);white-space:nowrap}
.dce-title > span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-title svg{width:12px;height:12px;color:var(--dce-text3);flex:none}
button.dce-title{height:32px;max-width:min(360px,40vw);padding:0 6px 0 8px;border-radius:8px;color:var(--dce-text)}
button.dce-title:hover,button.dce-title[aria-expanded=true]{background:var(--dce-row-sel)}
button.dce-title:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
/* The row with every word (title, Machine chip, Edit with an agent, History, Share, Play, Export / Code) needs about 1200px.
   Below that the rarer actions move into "…" and the Machine chip keeps only its glyph. */
@container (width < 1240px){
  .dce-band .dce-btn.dce-machine{width:var(--dce-control-h);padding:0;gap:0;justify-content:center;font-size:0}
}
/* A waiting proposal adds about 290px, so the other words give way sooner. */
@container (width < 1540px){
  .dce-band:has(.dce-propchip) .dce-btn.ghost:has(> svg){width:var(--dce-control-h);padding:0;gap:0;justify-content:center;font-size:0}
}
/* Beside an open chat the notice keeps only its action. */
@container (width < 860px){
  .dce-band .dce-propchip .full{display:none}
  .dce-band .dce-propchip .short{display:inline}
}
/* A repository design adds its Project chip, save state and Commit, so its glyph actions drop their words with the first fold. */
@container (width < 1240px){
  .dce-band:has(.dce-checkout-group) .dce-btn.ghost:has(> svg){width:var(--dce-control-h);padding:0;gap:0;justify-content:center;font-size:0}
  .dce-band .dce-checkout-revision{display:none}
}
/* Below the band's full width (title, Undo and redo, Edit with an agent, Share, More, Play, Export / Code: about 860px),
   a ghost action with a glyph keeps only the glyph; its words stay its accessible name. */
@container (width < 880px){
  .dce-band .dce-btn.ghost:has(> svg){width:var(--dce-control-h);padding:0;gap:0;justify-content:center;font-size:0}
}
.dce input[type=file][hidden],.dce .dce-tools[hidden]{display:none}
.dce-spin{width:9px;height:9px;border-radius:50%;border:1.5px solid color-mix(in srgb,var(--dce-text) 25%,transparent);border-top-color:var(--dce-text);animation:dce-spin 1s linear infinite}
@keyframes dce-spin{to{transform:rotate(360deg)}}
.dce-pres{display:inline-flex;align-items:center;margin-right:4px}
.dce-av{width:24px;height:24px;border-radius:12px;display:grid;place-items:center;font-size:9px;font-weight:var(--dce-semi);color:#fff;box-shadow:0 0 0 2px var(--dce-base)}
.dce-av + .dce-av{margin-left:-6px}

.dce-main{flex:1;min-height:0;display:flex;position:relative}
/* rails: in flow, paper, flat ink edge; resizable from the inner edge */
.dce-rail{position:relative;flex:none;background:var(--dce-base);display:flex;flex-direction:column;min-height:0;overflow:hidden}
.dce-rail.l{border-right:1px solid var(--dce-divider);padding:10px 8px 0}
.dce-rail.r{border-left:1px solid var(--dce-divider)}
.dce-rail.r.dce-rail-strip{width:40px;align-items:center;gap:6px;padding:10px 4px}
.dce-railhead{display:flex;align-items:center;gap:4px;margin:0 2px 8px}
.dce-railhead .dce-seg{flex:1}
.dce-railtitle{flex:1;padding:0 6px;font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dce-grab{position:absolute;top:0;bottom:0;width:9px;cursor:col-resize;z-index:3;display:grid;place-items:center}
.dce-grab.l{right:-5px}.dce-grab.r{left:-5px}
.dce-grab i{width:3px;height:28px;border-radius:2px;background:transparent;transition:background-color 120ms var(--dce-ease)}
.dce-grab:hover i,.dce-grab.on i{background:color-mix(in srgb,var(--dce-text) 22%,transparent)}
.dce-pg,.dce-lr{display:flex;align-items:center;gap:6px;height:28px;padding:0 8px;border-radius:8px;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text);white-space:nowrap;width:100%;text-align:left}
.dce-pg .g,.dce-lr .g{width:16px;height:16px;display:grid;place-items:center;color:var(--dce-text2);flex:none}
.dce-pg .g svg,.dce-lr .g svg{width:14px;height:14px}
.dce-pg .t,.dce-lr .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-pg .m{color:var(--dce-text3);font-size:var(--dce-meta-size);font-variant-numeric:tabular-nums}
.dce-pg.on{background:var(--dce-row-sel);font-weight:var(--dce-medium)}
.dce-pg:hover:not(.on),.dce-lr:hover:not(.on){background:color-mix(in srgb,var(--dce-text) 3.5%,transparent)}
.dce-lr{--dce-lr-step:14px;--dce-indent:calc(4px + var(--d) * var(--dce-lr-step));padding-left:var(--dce-indent);gap:4px}
.dce-lr.on{background:color-mix(in srgb,var(--dce-sel) 13%,transparent);font-weight:var(--dce-medium)}
.dce-lr.hov{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-sel) 45%,transparent)}
.dce-lr[data-dce-drop]::after{content:'';position:absolute;pointer-events:none;z-index:1;top:calc(var(--dce-drop-top) - 1px);left:var(--dce-indent);right:4px;height:2px;border-radius:1px;background:var(--dce-sel)}
.dce-lr[data-dce-drop=inside]{box-shadow:inset 0 0 0 1.5px var(--dce-sel)}
.dce-lr[data-dce-drop=inside]::after{left:calc(var(--dce-indent) + var(--dce-lr-step))}
.dce-lr .car{width:14px;height:14px;display:grid;place-items:center;color:var(--dce-text3);flex:none}
.dce-lr .car svg{width:11px;height:11px;transition:transform 120ms var(--dce-ease)}
.dce-lr .car.open svg{transform:rotate(90deg)}
.dce-lr .g{margin-right:2px}
.dce-lr .ag{display:grid;place-items:center;width:16px;height:16px}
.dce-gv{position:absolute;inset:0;pointer-events:none}
.dce-gv .line{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.dce-gv line{stroke:var(--dce-base);stroke-width:3}
.dce-gv line.hit{stroke:transparent;stroke-width:14;pointer-events:stroke;cursor:copy}
.dce-gv .h{position:absolute;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:6px;background:var(--dce-base);box-shadow:0 0 0 1.5px var(--dce-sel),0 1px 3px rgba(0,0,0,.25);pointer-events:auto;cursor:grab;touch-action:none}
.dce-gv .h.stop{width:10px;height:10px;margin:-5px 0 0 -5px;background:var(--dce-sel)}
.dce-lr .lk{position:absolute;left:calc(var(--d) * var(--dce-lr-step,14px) - 3px);top:0;width:7px;height:50%;border:solid var(--dce-text3);border-width:0 0 1px 1px;border-bottom-left-radius:3px}
.dce-lr .mk{display:grid;place-items:center;width:16px;height:16px;color:var(--dce-text2)}
.dce-lr .ag i{width:6px;height:6px;border-radius:3px;background:var(--dce-text);animation:dce-dot 1.2s ease-in-out infinite alternate}
.dce-layers{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding-bottom:12px;scrollbar-width:thin}
.dce-layers .win{position:relative}
.dce-empty{padding:8px;color:var(--dce-text3)}

/* canvas: calm dot field; the world is one transformed layer */
.dce-canvas{position:relative;flex:1;min-width:0;overflow:hidden;background-color:var(--dce-canvas);background-image:radial-gradient(circle,var(--dce-dot) 1px,transparent 1.3px);background-size:20px 20px;background-position:10px 10px;touch-action:none;outline:none}
.dce-canvas[data-tool=hand]{cursor:grab}
.dce-canvas.play{background-image:none}
.dce-canvas-empty{position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);width:max-content;max-width:calc(100% - 32px);text-wrap:balance;display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center;z-index:4}
.dce-canvas-empty b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dce-canvas-empty span{color:var(--dce-text2);margin-bottom:8px}
.dce-world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
.dce-fr{position:absolute}
.dce-frb{position:absolute;inset:0;border-radius:3px;overflow:hidden;background:${DESIGN_FRAME_PAPER};box-shadow:0 0 0 calc(1px / var(--z,1)) color-mix(in srgb,var(--dce-text) 9%,transparent),0 calc(1px / var(--z,1)) calc(3px / var(--z,1)) rgba(0,0,0,.05)}
.dce-fr.pulse .dce-frb{box-shadow:0 0 0 calc(1.5px / var(--z,1)) color-mix(in srgb,var(--dce-text) 45%,transparent),0 0 0 calc(7px / var(--z,1)) color-mix(in srgb,var(--dce-text) 7%,transparent);animation:dce-breathe 1.6s var(--dce-ease) infinite alternate}
@keyframes dce-breathe{to{box-shadow:0 0 0 calc(1.5px / var(--z,1)) color-mix(in srgb,var(--dce-text) 30%,transparent),0 0 0 calc(11px / var(--z,1)) color-mix(in srgb,var(--dce-text) 3%,transparent)}}
/* A frame label is as wide as its frame is on screen: the name ellipsizes, then "X is editing" folds to its dot, and the size gives way to the name. */
.dce-frl{position:absolute;left:0;bottom:100%;display:flex;align-items:baseline;gap:6px;white-space:nowrap;padding-bottom:6px;transform:scale(calc(1 / var(--z,1)));transform-origin:0 100%;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);pointer-events:none;width:calc(var(--fw,9999) * var(--z,1) * 1px);overflow:hidden;container-type:inline-size}
.dce-frl svg{width:12px;height:12px;align-self:center;color:var(--dce-text3);flex:none}
.dce-frl b{font-weight:var(--dce-semi);color:var(--dce-text);min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-frl > span{color:var(--dce-text3);font-variant-numeric:tabular-nums;flex:none}
.dce-frl .ed{display:inline-flex;align-items:center;gap:4px;color:var(--dce-text2);margin-left:4px;min-width:0}
.dce-frl .ed em{font-style:normal;overflow:hidden;text-overflow:ellipsis}
@container (max-width:300px){.dce-frl .ed em{display:none}}
@container (max-width:144px){.dce-frl > span{display:none}}
.dce-frl .ed i{width:6px;height:6px;border-radius:3px;background:var(--dce-text);animation:dce-dot 1.2s ease-in-out infinite alternate}
@keyframes dce-dot{to{opacity:.25}}
.dce-link{position:absolute;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:12px;display:grid;place-items:center;background:var(--dce-base);color:var(--dce-text2);box-shadow:0 0 0 1px var(--dce-border);transform:scale(calc(1 / var(--z,1)))}
.dce-link svg{width:13px;height:13px}
.dce .dce-addvp{position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(4px / var(--z,1));border:calc(1.5px / var(--z,1)) dashed color-mix(in srgb,var(--dce-text) 22%,transparent);border-radius:calc(6px / var(--z,1));color:var(--dce-text3)}
.dce-addvp > div{display:flex;flex-direction:column;align-items:center;gap:4px;transform:scale(calc(1 / var(--z,1)));font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);white-space:nowrap;width:calc(var(--sw,300) * var(--z,1) * 1px);overflow:hidden;container-type:inline-size}
.dce-addvp > div > span:last-child{max-width:100%;overflow:hidden;text-overflow:ellipsis}
@container (max-width:110px){.dce-addvp > div > span:last-child{display:none}}
@container (max-width:72px){.dce-addvp b{display:none}}
.dce-addvp b{font-weight:var(--dce-medium);color:var(--dce-text2)}
.dce-addvp .pl{width:24px;height:24px;border-radius:12px;display:grid;place-items:center;box-shadow:0 0 0 1px var(--dce-border)}
.dce-addvp svg{width:14px;height:14px}
/* overlays: viewport pixels, painted from the store without React */
.dce-ov{position:absolute;left:0;top:0;pointer-events:none;z-index:5}
.dce-selbox{position:absolute;left:0;top:0;border:1.5px solid var(--dce-sel);border-radius:2px;pointer-events:none;display:none}
.dce-snap-guide{display:none;position:absolute;pointer-events:none;background:var(--dce-sel);z-index:1}
.dce-selbox[data-feedback] em{top:auto;bottom:calc(100% + 6px)}
.dce-selbox.twin{border-style:dashed;border-color:color-mix(in srgb,var(--dce-sel) 70%,transparent)}
.dce-selbox .h{position:absolute;width:7px;height:7px;background:var(--dce-handle);border:1.5px solid var(--dce-sel);border-radius:1px;pointer-events:auto}
.dce-canvas[data-readonly] .dce-selbox .h{display:none}
.dce-selbox .h::after{content:'';position:absolute;inset:-12px}
.dce-selbox .h.nw{left:-4px;top:-4px;cursor:nwse-resize}.dce-selbox .h.ne{right:-4px;top:-4px;cursor:nesw-resize}
.dce-selbox .h.sw{left:-4px;bottom:-4px;cursor:nesw-resize}.dce-selbox .h.se{right:-4px;bottom:-4px;cursor:nwse-resize}
.dce-selbox em{position:absolute;left:50%;top:calc(100% + 6px);transform:translateX(-50%);background:var(--dce-sel);color:#fff;font:600 9px/14px var(--dce-font);font-style:normal;padding:0 5px;border-radius:3px;white-space:nowrap;font-variant-numeric:tabular-nums}
.dce-marq{position:absolute;display:none;border:1px solid var(--dce-sel);background:color-mix(in srgb,var(--dce-sel) 8%,transparent);pointer-events:none}
/* AgentCursor (plugin-ui copresence vocabulary): ring line = ink, casing = base; the hand and the agent's plate */
.dce-ring{position:absolute;border-radius:6px;border:1.5px solid var(--dce-text);box-shadow:0 0 0 2px var(--dce-base),inset 0 0 0 1.5px var(--dce-base);pointer-events:none;display:none;transition:left 420ms var(--dce-ease),top 420ms var(--dce-ease),width 420ms var(--dce-ease),height 420ms var(--dce-ease)}
.dce-hand{position:absolute;display:none;align-items:flex-start;pointer-events:none;transition:left 420ms var(--dce-ease),top 420ms var(--dce-ease)}
.dce-hand svg{filter:drop-shadow(0 1px 2px rgba(0,0,0,.25))}
.dce-hand .plate{margin:12px 0 0 -2px;min-width:22px;height:22px;padding:0 6px;border-radius:11px;display:grid;place-items:center;background:var(--dce-base);box-shadow:0 0 0 1.5px var(--dce-text),0 2px 6px rgba(0,0,0,.18);font-size:var(--dce-micro-size);font-weight:var(--dce-semi);white-space:nowrap}
@media (prefers-reduced-motion:reduce){.dce-fr.pulse .dce-frb,.dce-frl .ed i,.dce-lr .ag i{animation:none}.dce-ring,.dce-hand{transition:opacity 120ms linear}}

/* floating chrome: tool pill, menus, focus chip, floating panels */
/* A floating menu sets its own weight: one opened from a section heading (Effects +) would otherwise be semibold. */
.dce-flt{position:absolute;z-index:20;background:var(--dce-float);box-shadow:var(--dce-rim);font-weight:var(--dce-regular)}
/* the one popover menu (DesignMenu, level crumbs): anchored under its trigger */
.dce-crumbw{position:relative;display:inline-flex;align-items:center}
.dce-lmenu{z-index:26;top:calc(100% + 4px);left:0;width:232px;padding:4px;border-radius:12px;display:flex;flex-direction:column;gap:1px}
.dce-menuhead{display:flex;align-items:center;justify-content:space-between;height:28px;padding-left:2px;font-size:var(--dce-body-size)}
.dce-menuhead b{font-weight:var(--dce-semi)}
.dce-lmenu .h{padding:6px 10px 4px;font-size:var(--dce-meta-size);color:var(--dce-text3);font-weight:var(--dce-medium)}
/* A menu that scrolls keeps every row at its own height: a shrunk row would let its second line take the next row's press. */
.dce-mi2{display:flex;flex-shrink:0;align-items:center;gap:8px;height:30px;padding:0 10px;border-radius:8px;font-size:var(--dce-label-size);text-align:left}
.dce-mi2:hover,.dce-mi2.on{background:var(--dce-row-sel)}
.dce-mi2 .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-mi2 .c{color:var(--dce-text3);font-size:var(--dce-meta-size)}
.dce-mi2 .dce-mit{display:flex;flex-direction:column;min-width:0}
.dce-mit b{font-weight:var(--dce-medium);overflow:hidden;text-overflow:ellipsis}
.dce-mit em{font-style:normal;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);overflow:hidden;text-overflow:ellipsis}
.dce-mi2:has(.dce-mit){height:auto;min-height:30px;padding-top:6px;padding-bottom:6px;align-items:flex-start}
.dce-mi2:has(.dce-mit)>svg{margin-top:2px}
.dce-mi2 svg{color:var(--dce-text3);flex:none}
@media (pointer:coarse){.dce-mi2,.dce-mi2:has(.dce-mit){min-height:44px}}
.dce-mi2:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:-2px}
/* the Studio title's menu: one row per thing to do with the Work; Rename and Project open in its place */
.dce-workmenu{width:300px;padding:6px;gap:2px}
.dce-workrows{display:flex;flex-direction:column}
.dce-workrows .dce-mi2{gap:12px;padding:8px 10px}
.dce-workrows .dce-mi2>svg{margin-top:2px;color:var(--dce-text2)}
.dce-workrows .dce-mit b{font-weight:var(--dce-semi)}
.dce-workrows .dce-mit :is(b,em){white-space:normal;overflow-wrap:anywhere}
.dce-workname{display:flex;flex-direction:column;gap:2px;margin:0;padding:0 0 4px}
.dce-workname .dce-f{height:var(--dce-control-h);margin:0 4px;border-radius:var(--dce-control-r);font-size:var(--dce-label-size)}
.dce-workname .dce-f:focus-within{box-shadow:0 0 0 var(--dce-focus-w) color-mix(in srgb,var(--dce-sel) 45%,transparent)}
.dce-workprojects{display:flex;flex-direction:column;gap:1px;max-height:264px;overflow:auto}
.dce-worknote{display:flex;align-items:center;gap:8px;min-height:30px;padding:0 10px;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dce-worknote .dce-btn{height:24px;padding:0 8px;margin-left:auto}
/* the same menu as the phone's bottom sheet: one scroll, full-width rows a finger can press */
.dce-worksheet{display:flex;flex-direction:column;gap:2px;margin:0 -8px;overflow:auto;padding-bottom:calc(16px + env(safe-area-inset-bottom,0px))}
.dce-worksheet>*{flex:none}
.dce-worksheet .h{padding:8px 12px 4px;font-size:var(--dce-meta-size);color:var(--dce-text3);font-weight:var(--dce-medium)}
.dce-worksheet .dce-workname .dce-f{height:44px;margin:0 8px;font-size:16px}
.dce-worksheet .dce-workprojects{max-height:none;overflow:visible}
.dce-worksheet .dce-mi2{height:auto;min-height:44px;padding:0 12px;gap:12px}
.dce-worksheet .dce-workrows .dce-mi2{padding:12px}
.dce-worksheet .dce-worknote{min-height:44px;padding:0 12px}
.dce-worksheet .dce-worknote .dce-btn{height:44px}
.dce-thread.dce-history-popover{right:16px;top:16px;width:320px;max-width:calc(100% - 32px);max-height:calc(100% - 32px);padding:0;overflow:auto}
.dce-history-pane{display:flex;flex-direction:column;flex:1;min-height:0}
.dce-history-head{display:flex;align-items:center;justify-content:space-between;padding:12px 10px 0 16px}
.dce-history-head b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi)}
.dce-history{display:flex;flex-direction:column;gap:8px;padding:8px 12px 12px;min-height:0;overflow:auto}
.dce-sheet .dce-history{padding:0;overflow:visible}
.dce-history p{margin:0 4px 4px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-history-err{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:12px;border-radius:10px;background:color-mix(in srgb,var(--happier-plugin-color-red,#FF3B30) 9%,transparent);font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-history-err b{font-weight:var(--dce-semi)}
.dce-history-err span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-history-err .dce-btn{margin-top:4px}
.dce-history-list{display:flex;flex-direction:column;gap:2px}
.dce-ver{position:relative;display:flex;align-items:center;gap:10px;width:100%;min-height:50px;padding:8px 8px 8px 4px;border-radius:8px;text-align:left}
.dce-ver:hover:not(:disabled){background:color-mix(in srgb,var(--dce-text) 3.5%,transparent)}
.dce-ver.on{background:var(--dce-row-sel)}
.dce-ver .dot{position:relative;z-index:1;flex:none;width:9px;height:9px;margin:0 4px;border-radius:5px;background:var(--dce-base);box-shadow:inset 0 0 0 1.5px var(--dce-text3)}
.dce-ver:first-child .dot{background:var(--dce-text);box-shadow:none}
.dce-ver.on:not(:first-child) .dot{background:var(--dce-sel);box-shadow:0 0 0 3px color-mix(in srgb,var(--dce-sel) 30%,transparent)}
.dce-ver + .dce-ver::before{content:'';position:absolute;left:12px;top:-19px;width:1.5px;height:30px;background:var(--dce-divider)}
.dce-ver .x{flex:1;min-width:0;display:flex;flex-direction:column;font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-ver .x b{font-weight:var(--dce-medium);font-variant-numeric:tabular-nums}
.dce-ver .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);overflow-wrap:anywhere}
.dce-ver .dce-av{flex:none;width:20px;height:20px;border-radius:10px;font-size:8px;box-shadow:none;background:var(--dce-text2)}
.dce-history-preview{position:absolute;inset:0;z-index:15;overflow:auto;container-type:size;background-color:var(--dce-canvas);background-image:radial-gradient(circle,var(--dce-dot) 1px,transparent 1.3px);background-size:20px 20px}
/* Every picture fits the room the page gives: whole between the side paddings, and on a phone above the sheet. */
.dce-history-frames{--pic-h:290px;display:flex;align-items:flex-start;gap:38px;width:max-content;margin:0 auto;padding:76px 36px 36px}
.dce-history-frames figure{margin:0;display:flex;flex-direction:column;gap:6px}
.dce-history-frames .pic{--pic-w:min(var(--pic-h) * var(--ratio),100cqw - 72px);width:var(--pic-w);height:calc(var(--pic-w) / var(--ratio))}
.dce-history-frames figcaption{display:flex;gap:6px;max-width:calc(100cqw - 72px);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);white-space:nowrap}
.dce-history-frames figcaption b{min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:var(--dce-semi);color:var(--dce-text)}
.dce-history-bar{left:50%;top:14px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;height:44px;max-width:calc(100% - 16px);padding:0 6px 0 16px;border-radius:22px;font-size:var(--dce-body-size);white-space:nowrap}
.dce-history-bar b{font-weight:var(--dce-semi)}
.dce-history-bar .by{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dce-text2)}
.dce-history-bar .dce-btn{height:32px;border-radius:16px;flex:none}
.dce-history-at{right:12px;top:var(--dce-touch-top,72px);display:flex;align-items:center;height:36px;padding:0 14px;border-radius:18px;font-size:var(--dce-body-size);font-weight:var(--dce-medium)}
.dce-history-foot{position:sticky;bottom:0;z-index:2;padding:12px 0 calc(12px + env(safe-area-inset-bottom,0px));background:var(--dce-float)}
.dce-history-foot .dce-btn{width:100%;height:48px;justify-content:center;border-radius:24px}
.dce-touch .dce-history-frames{--top:calc(var(--dce-touch-top,72px) + 48px);--pic-h:clamp(96px,(100 - var(--dce-sheet-medium)) * 1cqh - var(--top) - 36px,250px);gap:16px;padding-top:var(--top)}
.dce-tools{left:50%;bottom:16px;transform:translateX(-50%);height:48px;border-radius:24px;display:flex;align-items:center;gap:2px;padding:0 6px}
.dce-tools .tb{position:relative;width:36px;height:36px;border-radius:18px;display:grid;place-items:center;color:var(--dce-text)}
.dce-tools .tb:hover:not(.on){background:var(--dce-row-sel)}
.dce-tools .tb svg{width:18px;height:18px}
.dce-tools .tb.on{background:var(--dce-text);color:var(--dce-base)}
.dce-tools .dce-dv{margin:0 6px;height:20px}
.dce-tools .dce-zoomctl{margin:0 2px 0 0}
.dce-tools .dce-zoomctl .dce-ib{width:30px;height:30px;border-radius:15px}
.dce-tools .dce-zoomctl .fit{height:30px;padding:0 6px 0 8px;border-radius:15px;font-size:var(--dce-body-size);font-weight:var(--dce-medium);color:var(--dce-text)}
.dce-tools.compact{height:40px;border-radius:20px;bottom:12px}
.dce-tools.compact .tb{width:32px;height:32px}
.dce-tools.compact .tb svg{width:16px;height:16px}
.dce-menu{position:absolute;left:50%;bottom:calc(100% + 10px);transform:translateX(-50%);width:320px;padding:4px;border-radius:14px;display:flex;flex-direction:column;gap:2px}
.dce-mi{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;text-align:left;width:100%}
.dce-mi:hover,.dce-mi.on{background:var(--dce-row-sel)}
.dce-mi .g{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;color:var(--dce-text2);box-shadow:inset 0 0 0 1px var(--dce-border);flex:none}
.dce-mi .g svg{width:16px;height:16px}
.dce-mi .t{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-mi b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-medium)}
.dce-mi em{font-style:normal;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-kbd{min-width:20px;height:20px;padding:0 5px;border-radius:5px;display:inline-grid;place-items:center;font:500 11px/1 var(--dce-font);color:var(--dce-text2);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-focus{left:16px;top:16px;height:36px;border-radius:18px;display:flex;align-items:center;gap:8px;padding:0 14px 0 8px;font-size:var(--dce-body-size);font-weight:var(--dce-medium)}
.dce-panel{border-radius:14px;display:flex;flex-direction:column;overflow:hidden;min-width:200px;min-height:180px}
.dce-panel .bar{display:flex;align-items:center;gap:6px;height:36px;padding:0 6px 0 4px;cursor:grab;flex:none}
.dce-panel .bar b{flex:1;font-size:var(--dce-body-size);font-weight:var(--dce-semi)}
.dce-panel .bar .gr{color:var(--dce-text3);display:grid;place-items:center;width:20px}
.dce-panel .body{flex:1;min-height:0;overflow:auto;padding:0 8px 8px;scrollbar-width:thin;display:flex;flex-direction:column}
.dce-panel .rsz{position:absolute;right:2px;bottom:2px;width:16px;height:16px;color:var(--dce-text3);cursor:nwse-resize;display:grid;place-items:center}
.dce-pinzone{position:absolute;top:8px;bottom:8px;width:284px;border:1.5px dashed color-mix(in srgb,var(--dce-text) 25%,transparent);border-radius:12px;display:grid;place-items:center;color:var(--dce-text2);font-size:var(--dce-meta-size);z-index:15;pointer-events:none}

/* Inspector body */
.dce-ins{display:flex;flex-direction:column;min-height:0;height:100%;font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-ih{display:flex;align-items:center;gap:10px;padding:12px 10px 10px 16px}
.dce-ih .g{width:20px;height:20px;display:grid;place-items:center;color:var(--dce-text2);flex:none}
.dce-ih .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-ih b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-ih .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-itabs{margin:0 16px 4px}
.dce-ibody{flex:1;min-height:0;overflow-y:auto;padding:0 16px 16px;scrollbar-width:thin}
.dce-sec{padding:10px 0 12px;border-bottom:1px solid var(--dce-divider);display:flex;flex-direction:column;gap:8px}
.dce-sec:last-child{border-bottom:0}
.dce-sec > .dce-sh{padding:0;height:24px;color:var(--dce-text)}
.dce-sec > .dce-sh .n{color:var(--dce-text3);font-weight:var(--dce-regular);font-variant-numeric:tabular-nums}
.dce-row2{display:flex;align-items:center;gap:8px;min-width:0}
.dce-row2.wrap{flex-wrap:wrap;gap:6px}
.dce-grid2{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dce-f{display:flex;align-items:center;gap:var(--dce-field-gap);height:var(--dce-field-h);min-width:0;padding:0 var(--dce-field-pr) 0 var(--dce-field-pl);border-radius:var(--dce-seg-c-r);background:var(--dce-field);font-variant-numeric:tabular-nums;color:var(--dce-text);white-space:nowrap}
.dce-f > i,.dce-value-field i{font-style:normal;color:var(--dce-text3);display:grid;place-items:center;font-size:var(--dce-meta-size);min-width:12px}
.dce-f > i svg,.dce-value-field i svg{width:13px;height:13px}
.dce-f input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;color:inherit;padding:0;user-select:text;text-overflow:ellipsis}
.dce-f:focus-within{box-shadow:inset 0 0 0 1.5px var(--dce-sel);background:var(--dce-base)}
/* a value field: this box keeps the width and height, the shared field in it draws the rest */
.dce-value-field,.dce-value-field:focus-within{padding:0;background:none;box-shadow:none}
.dce-value-field input{font-size:inherit!important}
.dce-f > svg{width:12px;height:12px;color:var(--dce-text3);flex:none}
.dce-param-row{width:100%;font-size:var(--dce-body-size);text-align:left}
.dce-param-row > span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-param-row:hover{background:var(--dce-row-sel)}
.dce-param{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 8px}
.dce-param>:not(.half){grid-column:1/-1}
.dce-param .dce-fld{min-width:0}
.dce-param .dce-lbl{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-regular);color:var(--dce-text2)}
.dce-param select.dce-fbox{padding-right:28px}
.dce-param .dce-fbox{height:var(--dce-field-h);padding:0 8px;border-radius:var(--dce-seg-c-r);background-color:var(--dce-field);box-shadow:none;font-size:var(--dce-body-size);user-select:text}
.dce-param textarea.dce-fbox{height:72px;padding:6px 8px;resize:vertical}
.dce-param-check{display:flex;flex-direction:row-reverse;justify-content:space-between;align-items:center;gap:12px;min-height:24px}
.dce-param-check i{display:block;font-style:normal;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
/* The form's own checkbox, drawn as the editor's switch. */
.dce-param-check input{appearance:none;position:relative;flex:none;width:var(--dce-switch-w);height:var(--dce-switch-h);margin:0;border-radius:calc(var(--dce-switch-h) / 2);background:var(--happier-plugin-color-control,var(--dce-field));box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-param-check input::before{content:"";position:absolute;top:var(--dce-switch-pad);left:var(--dce-switch-pad);width:var(--dce-switch-thumb);height:var(--dce-switch-thumb);border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform 160ms var(--dce-ease)}
.dce-param-check input:checked{background:var(--dce-sel);box-shadow:none}
.dce-param-check input:checked::before{transform:translateX(var(--dce-switch-travel))}
.dce-param-check input:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:2px}
.dce-param-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding-top:4px}
.dce-param-actions .dce-btn{height:var(--dce-field-h);padding:0 10px;font-size:var(--dce-body-size)}
.dce-f > i .sw,.dce-value-field i .sw{display:block;width:12px;height:12px;border-radius:3px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 20%,transparent)}
.dce-size{position:relative}
.dce-size .v{flex:none}
.dce-size em{flex:1;min-width:0;font-style:normal;color:var(--dce-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-size.hug em:not(:empty)::before{content:'· '}
.dce-size.fill em,.dce-size.fixed em{display:none}
.dce-sizepick{display:grid;place-items:center;width:16px;height:var(--dce-field-h);color:var(--dce-text3);flex:none}
.dce-sizepick:disabled{cursor:default}
/* Fill and Hug have nothing to type: the whole field opens the sizing menu, as Fixed's chevron does. */
.dce-size:not(.fixed) > .dce-crumbw{position:absolute;inset:0}
.dce-size:not(.fixed) .dce-sizepick{width:100%;justify-items:end;padding-right:var(--dce-field-pr)}
.dce-sizemenu{width:132px}.dce-f.num{width:76px;flex:none}
.dce-f.num input{text-align:right}
.dce-row2 .dce-f:not(.num){flex:1}
.dce-tok{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--dce-border);color:var(--dce-text);white-space:nowrap;flex:1;min-width:0}
.dce-tok > i{width:12px;height:12px;border-radius:3px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 20%,transparent);flex:none}
.dce-tok > svg{width:12px;height:12px;color:var(--dce-text3);flex:none}
.dce-tok .mono{overflow:hidden;text-overflow:ellipsis;font-size:var(--dce-meta-size)}
.dce-eye{width:24px;height:24px;display:grid;place-items:center;color:var(--dce-text3);flex:none}
.dce-eye svg{width:14px;height:14px}
/* Icon toggles: the compact segmented track and segments. */
.dce-dir{display:flex;padding:var(--dce-seg-pad);border-radius:var(--dce-seg-c-r);background:var(--happier-plugin-color-control,var(--dce-field))}
.dce-dir button{width:30px;height:calc(var(--dce-seg-c-item-h) + 4px);border-radius:var(--dce-seg-c-item-r);display:grid;place-items:center;color:var(--dce-text2)}
.dce-dir button:disabled{opacity:var(--dce-seg-disabled);cursor:default}
.dce-dir button.on{background:var(--dce-base);color:var(--dce-text);box-shadow:0 1px 2px rgba(0,0,0,.08)}
.dce-dir svg{width:14px;height:14px}
.dce-align{width:52px;height:28px;flex:none;display:grid;grid-template-columns:repeat(3,1fr);place-items:center;border-radius:6px;background:var(--dce-field);padding:3px 6px}
.dce-align i{width:3px;height:3px;border-radius:2px;background:var(--dce-text3)}
.dce-align i.on{width:8px;height:4px;background:var(--dce-sel)}
.dce-sc{display:flex;align-items:center;gap:8px;height:26px}
.dce-sc .sw{width:16px;height:16px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 16%,transparent);flex:none}
.dce-sc .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:var(--dce-meta-size)}
.dce-sc .c{color:var(--dce-text3);font-variant-numeric:tabular-nums;font-size:var(--dce-meta-size)}
.dce-sc .mk{color:var(--dce-text2);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--dce-text) 30%,transparent);text-underline-offset:2px;font-size:var(--dce-meta-size)}
.dce-css{display:flex;flex-direction:column;gap:2px;padding:8px;border-radius:6px;background:var(--dce-field);font-family:var(--dce-mono);font-size:var(--dce-meta-size);line-height:22px}
.dce-css .r{display:flex;justify-content:space-between;gap:12px;min-width:0}
.dce-css .p{color:var(--dce-text2);flex:none}
.dce-css .v{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-toks{display:flex;flex-direction:column;margin:0 -6px}
.dce-tr{display:flex;align-items:center;gap:8px;height:28px;padding:0 6px;border-radius:6px}
.dce-tr:hover{background:var(--dce-row-sel)}
.dce-tr .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:var(--dce-meta-size)}
.dce-tr .v{color:var(--dce-text3);font-size:var(--dce-meta-size)}
.dce-tr .sw{width:16px;height:16px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 16%,transparent);flex:none}
.dce-code{margin:0;padding:12px;border-radius:8px;background:var(--dce-field);font-family:var(--dce-mono);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);white-space:pre;overflow:auto;user-select:text;max-height:420px}
.dce-none{color:var(--dce-text3)}

/* Details pane chrome: compact header over the same editor */
.dce-dhead{display:flex;align-items:center;gap:8px;height:44px;padding:0 10px 0 12px;flex:none;border-bottom:1px solid var(--dce-divider)}
.dce-dhead .facts{flex:1;min-width:0;display:flex;align-items:baseline;gap:6px;white-space:nowrap;overflow:hidden}
.dce-dhead .facts b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dce-dhead .facts span{font-size:var(--dce-meta-size);color:var(--dce-text3);overflow:hidden;text-overflow:ellipsis}
.dce-dhead .dce-btn{height:28px;padding:0 8px;font-size:var(--dce-body-size)}
.dce-drawer{position:absolute;top:8px;bottom:8px;z-index:18;border-radius:14px;display:flex;flex-direction:column;overflow:hidden}
.dce-drawer.l{left:8px;width:248px;padding:8px 6px 0}
/* Details: the Inspector is a column in flow beside the canvas, edged by a hairline like the Studio rail */
.dce-dcol{flex:none;width:284px;min-height:0;display:flex;flex-direction:column;background:var(--dce-base);border-left:1px solid var(--dce-divider);overflow:hidden}
.dce-edits{display:inline-flex;align-items:center;gap:5px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);white-space:nowrap}
.dce-edits svg{color:var(--dce-text3)}
.dce-zoomctl{display:inline-flex;align-items:center;gap:2px;margin-left:4px}
.dce-zoomctl .fit{display:inline-flex;align-items:center;gap:2px;min-width:52px;height:24px;padding:0 4px 0 6px;border-radius:8px;justify-content:center;font-size:var(--dce-meta-size);color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dce-zoomctl .fit svg{opacity:.6;flex:none}
.dce-zoommenu{width:148px}
.dce-zoomctl .fit:hover{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-find{display:flex;align-items:center;gap:6px;height:30px;margin:0 2px 8px;padding:0 4px 0 8px;border-radius:8px;background:var(--dce-field);color:var(--dce-text3)}
.dce-find:focus-within{box-shadow:inset 0 0 0 1px var(--dce-sel)}
.dce-find input{flex:1;min-width:0;height:100%;border:0;outline:0;background:none;color:var(--dce-text);font:inherit;font-size:var(--dce-body-size);user-select:text}
.dce-find input::placeholder{color:var(--dce-text3)}
.dce-find .dce-ib{width:20px;height:20px}
.dce-sharemenu{width:296px}
.dce-sharemenu .dce-mi em{white-space:normal}
.dce-zoomctl .dce-ib{width:24px;height:24px}
.dce-zoomctl .dce-ib svg{width:14px;height:14px}
/* Studio Insert, row actions, token and format pickers: one menu row (.dce-mi2) in every DesignMenu */
.dce-tools .tb[aria-expanded=true]{background:var(--dce-row-sel)}
.dce-lmenu .dce-hr{display:block;margin:4px 6px}
.dce-mi2 .dce-kbd{margin-left:auto}
.dce-mi2:disabled{opacity:var(--dce-btn-disabled);cursor:default;background:none}
.dce-mi2.danger,.dce-mi2.danger svg{color:var(--happier-plugin-color-red,#FF3B30)}
.dce-mi2 .sw{width:14px;height:14px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 20%,transparent);flex:none}
.dce-rowmenu{width:192px}
@media (pointer:fine){.dce-rowmenu .dce-mi2{padding-inline-start:7px}}
.dce-tokmenu{width:240px;max-height:320px;overflow-y:auto;scrollbar-width:thin}
.dce-sec .dce-crumbw:has(> .dce-fillrow){display:flex}
.dce-fillline > .dce-crumbw{flex:1;min-width:0}
.dce-fillrow{flex:1;display:flex;align-items:center;gap:8px;min-width:0;height:var(--dce-field-h);padding:0 var(--dce-field-pr) 0 var(--dce-field-pl);border-radius:var(--dce-seg-c-r);background:var(--dce-field);color:var(--dce-text);text-align:left}
.dce-fillrow:hover:not(:disabled){background:var(--dce-row-sel)}
.dce-fillrow[aria-expanded=true]{box-shadow:inset 0 0 0 1.5px var(--dce-sel);background:var(--dce-base)}
.dce-fillrow .sw{width:16px;height:16px;border-radius:4px;flex:none;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 20%,transparent)}
.dce-fillrow .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-fillpop{width:248px;padding:10px;gap:8px}
.dce-fill{display:flex;flex-direction:column;gap:10px}
.dce-fillkinds button{padding:0 6px;font-size:var(--dce-meta-size)}
.dce-filltok{display:flex;flex-direction:column;gap:1px;max-height:240px;overflow-y:auto;scrollbar-width:thin}
.dce-gbar{position:relative;height:16px;margin:4px 8px;border-radius:8px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 12%,transparent);cursor:copy;touch-action:none}
.dce-gbar .st{position:absolute;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:9px;box-shadow:0 0 0 2px var(--dce-base),0 0 0 3px color-mix(in srgb,var(--dce-text) 25%,transparent),0 1px 3px rgba(0,0,0,.25);cursor:grab;touch-action:none}
.dce-gbar .st:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
.dce-gangle{display:flex;align-items:center;gap:6px}
.dce-gangle .dce-f{width:64px;flex:none}
.dce-dial{position:relative;width:30px;height:30px;flex:none;border-radius:15px;background:var(--dce-field);box-shadow:inset 0 0 0 1px var(--dce-border);cursor:grab;touch-action:none}
.dce-dial::after{content:'';position:absolute;left:14px;top:4px;width:2px;height:11px;border-radius:1px;background:var(--dce-text);transform-origin:1px 11px;transform:rotate(var(--a,0deg))}
.dce-dial:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
.dce-gpresets{display:flex;gap:2px}
.dce-gpresets button{height:24px;padding:0 4px;border-radius:6px;font-size:var(--dce-meta-size);color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dce-gpresets button:hover,.dce-gpresets button.on{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-stops{display:flex;flex-direction:column;gap:4px}
.dce-stop{display:grid;grid-template-columns:minmax(0,1fr) 52px 24px;gap:4px;align-items:center}
.dce-stop .dce-fpick{min-width:0}
.dce-stop > .dce-ib{width:24px;height:24px}
/* Wide enough for the longest format beside its file name; a parameter's longer key shortens instead of scrolling sideways. */
.dce-fmtmenu{width:304px;max-height:360px;overflow:hidden auto;scrollbar-width:thin}
.dce-fmtmenu .dce-mi2{width:100%}
.dce-fmtmenu .dce-mi2 .t{flex:1 1 auto}
.dce-fmtmenu .dce-mi2 .c{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-dlmenu{width:248px}
/* Export / Code holds code, previews and checks, not a file list: the lab popover's width, inside the window. */
.dce-exportmenu{width:min(640px,calc(100vw - 24px))}
/* One panel at a time: an open comment waits, its typed reply kept, while Export / Code stands over its place. */
.dce:has(.dce-exportmenu) .dce-thread{display:none}
.dce-playbar{left:50%;bottom:16px;transform:translateX(-50%);height:36px;border-radius:18px;display:flex;align-items:center;gap:8px;padding:0 8px 0 14px;font-size:var(--dce-body-size)}
.dce-playbar:has(> .dce-ib){padding-left:4px}
.dce-playbar b{font-weight:var(--dce-semi);max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-fpick{display:flex;align-items:center;gap:2px;min-width:0}
.dce-fpick > .dce-f{flex:1}
.dce-colwell{position:relative;flex:none}
.dce-colwell .sw{width:14px;height:14px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 24%,transparent)}
.dce-colwell input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:0;padding:0}
.dce-colwell:focus-within{box-shadow:0 0 0 2px var(--dce-sel)}
/* A field that leads with its swatch opens the colour picker from that swatch; it doesn't stand beside it a second time. */
.dce-fpick,.dce-fx-color{position:relative}
.dce-f:has(i .sw) + .dce-colwell{position:absolute;left:0;top:0;bottom:0;width:calc(var(--dce-field-pl) + 12px + var(--dce-field-gap));height:auto;border-radius:var(--dce-seg-c-r)}
.dce-f:has(i .sw) + .dce-colwell .sw{display:none}
.dce-imgacts{display:flex;flex-wrap:wrap;gap:6px}
.dce-imgacts .dce-btn{flex:1 0 auto;justify-content:center;padding:0 10px;font-size:var(--dce-body-size)}
.dce-tokpick{width:24px;height:24px}
.dce-crumbw:has(> .dce-fmtpick){flex:1;min-width:76px}
.dce-fmtpick{width:100%;cursor:pointer;text-align:left}
.dce-fmtpick .v{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-lr .act{display:none;flex:none;margin-left:auto}
.dce-lr:hover .act,.dce-lr.on .act,.dce-lr .act:focus-within,.dce-lr .act:has([aria-expanded=true]){display:inline-flex}
.dce-lr .act + .eye{margin-left:0}
.dce-lr .act .dce-ib{width:22px;height:22px;border-radius:6px}
.dce-lr .act .dce-ib svg{width:14px;height:14px}
/* The Grading histogram uses .dce-hist and would paint this group as a 44px chart. */
.dce-undo{display:inline-flex;align-items:center;gap:2px;flex:none}
.dce-ib:disabled{opacity:var(--dce-btn-disabled);cursor:default;background:none;color:var(--dce-text2)}
`;
