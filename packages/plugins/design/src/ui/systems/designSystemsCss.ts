/**
 * The Design systems surfaces' stylesheet (Project Design tab, create dialog, checklist, Soul preview, registry).
 *
 * Built on the editor's root (`.dce`): its theme roles (`--dce-*` from `--happier-plugin-color-*`), buttons,
 * segmented control and icon buttons, so the pages read as one product with the canvas. Type metrics come from
 * plugin-ui's type scale and page geometry from its page metrics; colour in Happier chrome means state only.
 * Specimens (`.dsx`) are pictures of another design system: they paint only with that system's `--x-*` tokens.
 */
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { HAPPIER_TYPE_SCALE } from '@happier-dev/plugin-ui/presentation/typeScale';

const type = (role: keyof typeof HAPPIER_TYPE_SCALE) => {
  const step = HAPPIER_TYPE_SCALE[role];
  return `--dss-${role}-size:${step.fontSize}px;--dss-${role}-line:${step.lineHeight}px;--dss-${role}-track:${step.letterSpacing}px;`;
};
const m = HAPPIER_PAGE_METRICS;

export const DESIGN_SYSTEMS_CSS = `
.dce.dss{${type('display')}${type('title')}${type('heading')}${type('reading')}
--dss-amber:var(--happier-plugin-color-attention,#C77700);--dss-paper:var(--dce-base);--dss-sheet-r:${m.sheetRadiusPx}px;
--dss-cv:var(--dce-canvas);--dss-scrim:color-mix(in srgb,var(--dce-canvas) 50%,transparent);
display:block;overflow:auto;height:100%;user-select:auto;scrollbar-width:thin}
.dark .dce.dss{--dss-paper:color-mix(in srgb,var(--dce-text) 2.5%,var(--dce-base));--dss-scrim:rgba(0,0,0,.5)}
.dss .sp{flex:1}
.dss .dss-dim{color:var(--dce-text3);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dss .dce-btn.wide{width:100%;justify-content:center;height:44px}
.dss .dce-btn.off,.dss .dce-btn:disabled{opacity:.32;pointer-events:none}
.dss .dce-btn.secondary{background:var(--dce-base)}
.dss .dce-btn.primary svg,.dss .dce-btn.secondary svg,.dss .dce-btn.ghost svg{width:15px;height:15px}
.dss-k{font-size:var(--dce-meta-size);color:var(--dce-text3);padding:0 6px;border-radius:5px;box-shadow:inset 0 0 0 1px var(--dce-border);line-height:18px}
/* Switch: plugin-ui's switch metrics (sizes, via the editor's control properties) and the hosted-kit palette roles
   (track on = accent, off = control, thumb = on-accent). */
.dss-sw{position:relative;width:var(--dce-switch-w);height:var(--dce-switch-h);border-radius:calc(var(--dce-switch-h) / 2);background:var(--happier-plugin-color-control,color-mix(in srgb,var(--dce-text) 12%,transparent));flex:none;transition:background-color 160ms var(--dce-ease)}
.dss-sw::after{content:'';position:absolute;top:var(--dce-switch-pad);left:var(--dce-switch-pad);width:var(--dce-switch-thumb);height:var(--dce-switch-thumb);border-radius:50%;background:var(--dce-on-accent);box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform 160ms var(--dce-ease)}
.dss-sw[aria-checked=true]{background:var(--dce-accent)}
.dss-sw[aria-checked=true]::after{transform:translateX(var(--dce-switch-travel))}
.dss-err{color:var(--happier-plugin-color-danger,#D9443F);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}

/* ═══ source marks + provenance pills (Happier chrome; one mark per source kind) ═══ */
.dss-sq{width:14px;height:14px;border-radius:4px;flex:none;display:inline-grid;place-items:center;background:color-mix(in srgb,var(--dce-text) 8%,transparent);color:var(--dce-text2)}
.dss-sq svg{width:10px;height:10px}
.dss-marks{display:inline-flex;gap:3px}
.dss-badge{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px 0 6px;border-radius:13px;background:color-mix(in srgb,var(--dce-text) 5%,transparent);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);white-space:nowrap}
.dss-badge b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dss-badge > i{font-style:normal;color:var(--dce-text3)}
.dss-prov{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 8px 0 4px;border-radius:10px;background:color-mix(in srgb,var(--dce-text) 5%,transparent);font-size:var(--dce-micro-size);line-height:1;color:var(--dce-text2);white-space:nowrap;vertical-align:1px;margin-left:4px}
.dss-prov .dss-sq{width:12px;height:12px;border-radius:3px}
.dss-prov .dss-sq svg{width:8px;height:8px}
.dss-prov b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dss-lnk{display:inline-flex;align-items:center;gap:4px;color:var(--dce-text);font-weight:var(--dce-medium);font-size:var(--dce-body-size)}
.dss-lnk svg{width:14px;height:14px}

/* ═══ specimens: painted only with --x-* (a picture of the system) ═══ */
.dsx{font-family:var(--x-face);color:var(--x-ink);background:var(--x-bg);-webkit-font-smoothing:antialiased;font-size:13px;line-height:1.45;text-align:left;--x-sp:4px}
.dsx *{box-sizing:border-box}
.xs-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 12px;border-radius:var(--x-r);font-size:12px;font-weight:500;white-space:nowrap;flex:none}
.xs-btn svg{width:11px;height:11px}
.xs-btn.pri{background:var(--x-acc);color:var(--x-acc-ink)}
.xs-btn.sc{background:var(--x-raised);color:var(--x-ink);box-shadow:inset 0 0 0 1px var(--x-line)}
.xs-btn.gh{color:var(--x-ink2)}
.xs-btn.dan{color:var(--x-bad);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--x-bad) 40%,transparent)}
.xs-ib{width:24px;height:24px;display:grid;place-items:center;color:var(--x-ink2)}
.xs-av{width:18px;height:18px;border-radius:9px;display:inline-grid;place-items:center;color:#fff;font:600 8px/1 var(--x-face);font-style:normal;flex:none}
.xs-st{width:12px;height:12px;border-radius:6px;flex:none;display:inline-grid;place-items:center}
.xs-st.todo{box-shadow:inset 0 0 0 1.5px var(--x-ink3)}
.xs-st.prog{box-shadow:inset 0 0 0 1.5px var(--x-warn);background:conic-gradient(var(--x-warn) 0 50%,transparent 50%);background-clip:content-box;padding:3px}
.xs-st.rev{box-shadow:inset 0 0 0 1.5px var(--x-acc);background:conic-gradient(var(--x-acc) 0 75%,transparent 75%);background-clip:content-box;padding:3px}
.xs-st.done{background:var(--x-acc);color:var(--x-acc-ink)}
.xs-st.block{box-shadow:inset 0 0 0 1.5px var(--x-bad)}
.xs-st.block::after{content:'';width:6px;height:1.5px;background:var(--x-bad)}
.xs-app{display:grid;grid-template-columns:188px 1fr;height:100%;background:var(--x-bg)}
.xs-side{background:var(--x-panel);border-right:1px solid var(--x-line);padding:12px 10px;display:flex;flex-direction:column;gap:4px}
.xs-ws{display:flex;align-items:center;gap:7px;font-size:12.5px;padding:0 4px;height:26px}
.xs-ws b{font-weight:600;flex:1}
.xs-ws svg{color:var(--x-ink3)}
.dsx .lgo{width:16px;height:16px;border-radius:calc(var(--x-r) * .7);background:var(--x-acc);flex:none;display:inline-block}
.xs-srch{display:flex;align-items:center;gap:6px;height:26px;padding:0 7px;border-radius:var(--x-r);background:var(--x-raised);box-shadow:inset 0 0 0 1px var(--x-line);color:var(--x-ink3);font-size:12px;margin:2px 0 6px}
.xs-srch span{flex:1}
.xs-srch kbd{font:500 10px/14px var(--x-face);padding:0 4px;border-radius:3px;box-shadow:inset 0 0 0 1px var(--x-line)}
.xs-nav{display:flex;flex-direction:column;gap:1px}
.xs-nav span{display:flex;align-items:center;gap:8px;height:28px;padding:0 7px;border-radius:var(--x-r);color:var(--x-ink2);font-size:12.5px;font-weight:500}
.xs-nav span svg{color:var(--x-ink3)}
.xs-nav span.on{background:color-mix(in srgb,var(--x-ink) 7%,transparent);color:var(--x-ink)}
.xs-nav em{margin-left:auto;font-style:normal;font-size:11px;color:var(--x-ink3)}
.xs-sh{font-size:11px;font-weight:500;color:var(--x-ink3);padding:10px 7px 2px}
.xs-tm{width:8px;height:8px;border-radius:2px;flex:none}
.xs-main{min-width:0;display:flex;flex-direction:column}
.xs-hd{display:flex;align-items:center;gap:12px;height:44px;padding:0 16px;border-bottom:1px solid var(--x-line)}
.xs-hd b{font-size:13px;font-weight:600}
.xs-hd .sp,.xs-krow .sp{flex:1}
.xs-tabs{display:flex;gap:2px}
.xs-tabs i{font-style:normal;font-size:12px;font-weight:500;color:var(--x-ink2);padding:3px 9px;border-radius:var(--x-r)}
.xs-tabs i.on{color:var(--x-ink);box-shadow:inset 0 0 0 1px var(--x-line);background:var(--x-raised)}
.xs-list{padding:4px 0}
.xs-row{display:flex;align-items:center;gap:10px;height:36px;padding:0 16px;font-size:12.5px}
.xs-row.act{background:color-mix(in srgb,var(--x-ink) 4%,transparent)}
.xs-row .id{font-size:11.5px;color:var(--x-ink3);width:56px;flex:none;font-variant-numeric:tabular-nums}
.xs-row .t{flex:1;min-width:0;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.xs-row .d{width:44px;text-align:right;font-size:11.5px;color:var(--x-ink3);flex:none}
.xs-lbl{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:10px;box-shadow:inset 0 0 0 1px var(--x-line);font-size:11px;color:var(--x-ink2);flex:none}
.xs-lbl i{width:6px;height:6px;border-radius:3px;background:var(--x-acc)}
.xs-lbl.bad i{background:var(--x-bad)}
.xs-kit{padding:16px;display:flex;flex-direction:column;gap:14px;height:100%}
.xs-krow{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.xs-fld{flex:1;display:flex;flex-direction:column;gap:5px;min-width:0}
.xs-fld span{font-size:11px;font-weight:500;color:var(--x-ink2)}
.xs-fld b{height:32px;display:flex;align-items:center;justify-content:space-between;padding:0 10px;border-radius:var(--x-r);background:var(--x-raised);box-shadow:inset 0 0 0 1px var(--x-line);font-size:12.5px;font-weight:400;color:var(--x-ink)}
.xs-fld b.focus{box-shadow:inset 0 0 0 1px var(--x-acc),0 0 0 3px color-mix(in srgb,var(--x-acc) 22%,transparent);justify-content:flex-start}
.xs-fld .caret{width:1px;height:14px;background:var(--x-ink);margin-left:1px}
.xs-cb{width:16px;height:16px;border-radius:calc(var(--x-r) * .6);display:grid;place-items:center;flex:none;background:var(--x-acc);color:var(--x-acc-ink)}
.xs-sw{width:30px;height:18px;border-radius:9px;background:var(--x-acc);position:relative;flex:none}
.xs-sw i{position:absolute;top:2px;left:14px;width:14px;height:14px;border-radius:7px;background:var(--x-acc-ink);box-shadow:0 1px 2px rgba(0,0,0,.2)}
.xs-kt{white-space:nowrap;font-size:12px;color:var(--x-ink);margin-right:6px}
.xs-badge{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 7px;border-radius:calc(var(--x-r) * .8);font-size:11px;color:var(--x-ink2);box-shadow:inset 0 0 0 1px var(--x-line);flex:none}
.xs-badge .xs-st{width:10px;height:10px}
.xs-badge.ok .xs-st.done{background:var(--x-ok)}
.xs-card{border-radius:calc(var(--x-r) * 1.4);background:var(--x-raised);box-shadow:inset 0 0 0 1px var(--x-line);padding:14px;display:flex;flex-direction:column;gap:6px}
.xs-card .h{display:flex;align-items:center;justify-content:space-between;gap:8px}
.xs-card b{font-size:13.5px;font-weight:600}
.xs-card p{margin:0;font-size:12px;color:var(--x-ink2)}
.xs-card .f{display:flex;align-items:center;gap:6px}
.xs-card .m{font-size:11px;color:var(--x-ink3);margin-left:4px}
.xs-bar{flex:1;height:4px;border-radius:2px;background:var(--x-line);overflow:hidden}
.xs-bar i{display:block;height:100%;width:66%;background:var(--x-acc)}
.xs-type{padding:16px;height:100%;display:flex;flex-direction:column;gap:3px}
.xs-type .aa{font-weight:600;letter-spacing:-.025em;font-size:60px;line-height:.95}
.xs-type .fc{font-size:11px;color:var(--x-ink3);margin:2px 0 8px}
.xs-ts{display:grid;grid-template-columns:62px minmax(0,1fr);align-items:baseline;gap:8px;border-top:1px solid var(--x-line);padding:4px 0}
.xs-ts .n{font-size:10.5px;color:var(--x-ink3);white-space:nowrap}
.xs-ts .n em{font-style:normal;margin-left:4px}
.xs-ts .s{line-height:1.15;overflow-wrap:anywhere}
.xs-lad{padding:12px;height:100%;display:flex;flex-direction:column;gap:2px}
.xs-lad .st{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:center;gap:8px;min-height:28px;padding:4px 10px;border-radius:calc(var(--x-r) * .7);font-size:11px;font-weight:500;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--x-ink) 8%,transparent)}
.xs-lad .st em{font-style:normal;font-variant-numeric:tabular-nums;opacity:.8;text-align:right;overflow-wrap:anywhere}
.xs-lad .ac{display:flex;gap:10px;align-items:center;margin-top:auto;padding-top:8px}
.xs-lad .ac .swc{width:54px;height:54px;border-radius:var(--x-r);display:grid;place-items:center;font:600 20px/1 var(--x-face);background:var(--x-acc);color:var(--x-acc-ink);flex:none}
.xs-lad .ac .tx{display:grid;font-size:10.5px;line-height:1.3}
.xs-lad .ac b{font-weight:500;color:var(--x-ink2)}
.xs-lad .ac em{font-style:normal;font-weight:600;font-variant-numeric:tabular-nums;margin-bottom:3px}
.xs-cover{position:absolute;inset:0;padding:14px 16px;display:flex;flex-direction:column;gap:6px}
.xs-cover .tp{display:flex;align-items:flex-start;justify-content:space-between}
.xs-cover .aa{font-weight:600;letter-spacing:-.025em;font-size:44px;line-height:.95}
.xs-cover .sws{display:grid;grid-template-columns:repeat(5,12px);gap:3px;margin-top:4px}
.xs-cover .sws i{width:12px;height:12px;border-radius:6px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--x-ink) 14%,transparent)}
.xs-cover .ln{display:flex;flex-direction:column;gap:1px;margin-top:auto}
.xs-cover .ln b{font-weight:600;font-size:14px}
.xs-cover .ln span{font-size:11px;color:var(--x-ink2)}
.xs-cover .bt{display:flex;gap:6px}
.xs-cover .xs-btn{height:24px;padding:0 10px;font-size:11px}
.xs-strip{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:8px;box-shadow:inset 0 0 0 1px var(--x-line)}
.xs-strip .aa{font-weight:600;letter-spacing:-.025em;font-size:28px;line-height:1;flex:none}
.xs-strip .fc{display:flex;flex-direction:column;min-width:0;flex:none;width:130px}
.xs-strip .fc b{font-size:12px;font-weight:600}
.xs-strip .fc em{font-style:normal;font-size:11px;color:var(--x-ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.xs-strip .sws{display:flex;flex:1;height:26px;border-radius:calc(var(--x-r) * .8);overflow:hidden;box-shadow:inset 0 0 0 1px var(--x-line)}
.xs-strip .sws i{flex:1}
.xs-strip .xs-btn{height:26px;font-size:11.5px}
.xs-ph{position:relative;padding:14px 0 16px;min-height:100%}
.xs-mkt{display:flex;flex-direction:column;height:100%;background:var(--x-bg)}
.xs-mkn{display:flex;align-items:center;gap:16px;height:44px;padding:0 20px;font-size:12px;color:var(--x-ink2);border-bottom:1px solid var(--x-line)}
.xs-mkn b{color:var(--x-ink);font-weight:600;margin-right:6px}
.xs-mkn .sp{flex:1}
.xs-mkh{display:flex;flex-direction:column;align-items:center;gap:10px;padding:34px 24px 26px;text-align:center}
.xs-mkh h3{margin:0;font-size:28px;line-height:1.1;font-weight:600;letter-spacing:-.02em}
.xs-mkh p{margin:0;max-width:380px;color:var(--x-ink2)}
.xs-mkh .bt{display:flex;gap:8px;margin-top:6px}
.xs-mkf{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;padding:0 20px 20px}
.xs-mkf > div{display:flex;flex-direction:column;gap:4px;padding:12px;border-radius:var(--x-r);background:var(--x-panel);box-shadow:inset 0 0 0 1px var(--x-line);color:var(--x-ink2);font-size:11.5px}
.xs-mkf > div b{color:var(--x-ink);font-size:12.5px;font-weight:600}
.xs-mkf svg{color:var(--x-acc)}
.dss-board .bl .dce-seg{margin-left:auto}
.dss-board .bl .dce-seg button{height:22px;padding:0 10px;font-size:var(--dce-meta-size)}
.dss-board.phone-target .bd{display:grid;place-items:center;background:var(--dss-cv)}
/* The phone target is a phone-shaped screen (390 × 780 at 0.72) on its own taller stage, so its list ends at the screen, not mid-row at the App height */
.dss-board.app.phone-target .bd{height:600px}
.dss-board.phone-target .bd > .dsx{width:280px;height:560px;min-height:0;border-radius:28px;overflow:hidden;box-shadow:0 0 0 1px var(--dce-border)}
.dss-ask{display:flex;flex-direction:column;gap:8px;padding:10px 0 2px;border-top:1px solid var(--dce-divider);margin-top:8px}
.dss-ask .sg{display:flex;gap:6px;flex-wrap:wrap}
.dss-ask .sg button{height:26px;padding:0 10px;border-radius:13px;font-size:var(--dce-meta-size);box-shadow:inset 0 0 0 1px var(--dce-border);color:var(--dce-text2)}
.dss-ask .sg button:hover{color:var(--dce-text);background:var(--dce-row-sel)}
.dss-ask form{display:flex;align-items:center;gap:6px;padding:4px 4px 4px 0;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss-ask input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;color:inherit;padding:0 10px;height:28px}
.dss-ask .send{width:28px;height:28px;border-radius:14px;display:grid;place-items:center;background:var(--dce-text);color:var(--dce-base);flex:none}
.dss-ask .send:disabled{background:var(--dce-field);color:var(--dce-text3)}
.dss-ask .st{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.xs-phh{display:flex;align-items:center;padding:0 16px}
.xs-phh b{font-weight:600;letter-spacing:-.025em;font-size:22px;flex:1}
.xs-tabs.mob{padding:10px 16px 6px}
.xs-row.mob{height:auto;padding:10px 16px;align-items:flex-start;border-bottom:1px solid var(--x-line)}
.xs-row.mob .xs-st{margin-top:3px}
.xs-row.mob .x{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.xs-row.mob .t{font-size:14px}
.xs-row.mob .m{display:flex;gap:5px;font-size:12px;color:var(--x-ink3)}

/* ═══ the Project's Design tab ═══ */
.dss-col{max-width:${m.columnMaxWidthPx.wide}px;margin:0 auto;padding:24px 32px ${m.pagePaddingBottomPx}px}
.dss-sec + .dss-sec{margin-top:${m.sectionGapPx}px}
.dss-st{display:flex;flex-direction:column;gap:2px;margin-bottom:12px;padding:0 4px}
.dss-st .tt{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dss-system-actions{display:flex;flex-wrap:wrap;gap:8px}
.dss-st b{font-size:var(--dss-heading-size);line-height:var(--dss-heading-line);letter-spacing:var(--dss-heading-track);font-weight:var(--dce-semi)}
.dss-st > span{font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2)}
.dss-st .dss-lnk{padding:0 4px;height:28px;border-radius:7px}
.dss-sheet{background:var(--dss-paper);border-radius:var(--dss-sheet-r);box-shadow:0 0 0 1px var(--dce-border);overflow:hidden}
/* Design Home library */
.dss-home{container:design-library / inline-size}
/* the library is visual and spans the page (Design Lab library-all), not the reading column */
.dss:not(.ph) .dss-col.dss-home{max-width:none;padding:0 32px 40px}
.dss-home-actions{display:flex;align-items:center;gap:8px;padding-top:2px;flex:none}
/* a narrow desktop column moves Import and New design under the title rather than squeezing the line beside them */
.dss-home .dss-sh1{flex-wrap:wrap;row-gap:12px}
.dss-home .dss-sh1 .t{flex:1 1 280px}
/* toolbar (Design Lab library-all): search · filter chips · sort menu · grid/list, on one row */
.dss-home-toolbar{display:flex;align-items:center;gap:12px;padding-bottom:8px}
.dss-home-search{width:240px;flex:none;box-sizing:border-box;height:var(--dce-control-h);display:flex;align-items:center;gap:8px;padding:0 10px;border-radius:9px;color:var(--dce-text3);background:color-mix(in srgb,var(--dce-text) 4%,transparent);font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dss-home-search:focus-within{box-shadow:0 0 0 var(--dce-focus-w) color-mix(in srgb,var(--dce-sel) 45%,transparent)}
.dss-home-search svg{width:15px;height:15px;flex:none}
.dss-home-search input{flex:1;min-width:0;height:100%;padding:0;border:0;outline:0;background:none;font:inherit;color:var(--dce-text);user-select:text}
.dss-home-search input::placeholder{color:var(--dce-text3)}
.dss-home-search input::-webkit-search-cancel-button{-webkit-appearance:none}
.dss-home-filters{display:flex;flex-wrap:wrap;min-width:0;gap:4px}
.dss-home-chip{height:24px;display:inline-flex;align-items:center;gap:4px;padding:0 8px;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-border);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);white-space:nowrap;flex:none}
.dss-home-chip:hover{color:var(--dce-text);background:var(--dce-row-sel)}
.dss-home-chip em{font-style:normal;color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dss-home-chip[aria-pressed=true]{background:var(--dce-text);color:var(--dce-base);box-shadow:none;font-weight:var(--dce-medium)}
.dss-home-chip[aria-pressed=true] em{color:color-mix(in srgb,var(--dce-base) 65%,transparent)}
.dss-home-chip:focus-visible,.dss-home-sel:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
.dss-home-sel{height:30px;min-width:132px;display:inline-flex;align-items:center;justify-content:space-between;gap:8px;padding:0 10px 0 12px;border-radius:9px;background:var(--dce-float);box-shadow:inset 0 0 0 1px var(--dce-border),0 1px 1px rgba(0,0,0,.03);font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text);white-space:nowrap}
.dss-home-sel svg{width:14px;height:14px;color:var(--dce-text3);flex:none}
.dss-home-sel[aria-expanded=true]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 18%,transparent)}
.dss-home-sortmenu{width:184px}
.dss-home-toolbar .dce-seg{flex:none}
.dss-home-toolbar .dce-seg button{width:30px;height:var(--dce-seg-c-item-h);display:grid;place-items:center;border-radius:var(--dce-seg-c-item-r);color:var(--dce-text2)}
.dss-home-toolbar .dce-seg button svg{width:14px;height:14px}
.dss-home-sec{margin:0}
.dss-home .dss-sec + .dss-sec{margin-top:16px}
.dss-home .dss-sech{margin:24px 0 12px;font-size:var(--dce-label-size);line-height:var(--dce-label-line)}
.dss-home-banner{display:flex;align-items:center;gap:10px;min-height:44px;margin:0 0 12px;padding:6px 6px 6px 12px;border-radius:10px;background:color-mix(in srgb,var(--happier-plugin-color-danger,#D9443F) 8%,var(--dce-base));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--happier-plugin-color-danger,#D9443F) 22%,transparent);font-size:var(--dce-body-size);line-height:var(--dce-body-line);box-sizing:border-box}
.dss-home-banner[role=status]{background:color-mix(in srgb,var(--dce-text) 4%,var(--dce-base));box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss-home-banner > svg{width:16px;height:16px;flex:none;color:var(--happier-plugin-color-danger,#D9443F)}
.dss-home-banner[role=status] > svg{color:var(--dce-text3)}
.dss-home-banner > span{flex:1;min-width:0}
.dss-home-banner .dce-btn{height:30px;flex:none}
.dss-home-empty{display:flex;align-items:center;gap:12px;padding:16px;border-radius:12px;background:var(--dss-paper);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss-home-empty .g{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;flex:none;color:var(--dce-text2);background:color-mix(in srgb,var(--dce-text) 5%,transparent)}
.dss-home-empty .g svg{width:18px;height:18px}
.dss-home-empty .x{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dss-home-empty b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi)}
.dss-home-empty .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dss-home-empty .dce-btn{flex:none}
.dss-home-none{margin:0;padding:12px 0;color:var(--dce-text2);font-size:var(--dce-body-size)}
/* first run (Design Lab library-empty): one invitation instead of two empty sections */
.dss-home-invite{display:flex;flex-direction:column;align-items:center;text-align:center;padding:48px 0 32px}
.dss-home-invite h2{margin:24px 0 0;font-size:var(--dss-title-size);line-height:var(--dss-title-line);letter-spacing:var(--dss-title-track);font-weight:var(--dce-semi)}
.dss-home-invite p{margin:8px 0 0;max-width:440px;color:var(--dce-text2);font-size:var(--dss-reading-size);line-height:var(--dss-reading-line);text-wrap:pretty}
.dss-home-invite .acts{display:flex;gap:8px;margin-top:20px}
.dss-home-invite .art{position:relative;width:340px;height:150px;color:var(--dce-text)}
.dss-home-invite .art .f{position:absolute;border-radius:4px;background:var(--dce-base);box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 10%,transparent),0 6px 18px rgba(0,0,0,.06)}
.dss-home-invite .art .f1{left:30px;top:22px;width:190px;height:118px}
.dss-home-invite .art .f2{left:236px;top:10px;width:60px;height:126px}
.dss-home-invite .art .f i{position:absolute;left:14px;right:14px;height:4px;border-radius:2px;background:color-mix(in srgb,var(--dce-text) 10%,transparent)}
.dss-home-invite .art .f i.blk{top:52px;height:34px;border-radius:4px;background:color-mix(in srgb,var(--dce-text) 5%,transparent)}
.dss-home-invite .art .sk{position:absolute;left:0;top:0;overflow:visible}
.dss-home-invite .art .lbl{position:absolute;left:30px;top:4px;font-size:var(--dce-micro-size);line-height:var(--dce-micro-line);color:var(--dce-text3)}
.dss-home-card.sk{pointer-events:none}
.dss-home-card.sk .dss-home-cover{background:color-mix(in srgb,var(--dce-text) 4%,transparent);box-shadow:none}
.dss-home-card.sk i{display:block;height:10px;margin-top:6px;width:60%;border-radius:5px;background:color-mix(in srgb,var(--dce-text) 7%,transparent)}
.dss-home-card.sk i + i{width:40%;margin-top:4px}
.dss-home-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr));gap:24px 20px}
.dss-home-card{display:flex;flex-direction:column;align-items:stretch;gap:4px;min-width:0;text-align:left;color:var(--dce-text);border-radius:8px}
.dss-home-card[hidden]{display:none}
.dss-home-card:focus-visible{outline:2px solid var(--dce-sel);outline-offset:3px}
.dss-home-cover{position:relative;display:grid;place-items:center;aspect-ratio:16 / 10;border-radius:10px;overflow:hidden;
  background:radial-gradient(circle,var(--dce-dot) 1px,transparent 1.3px) 0 0 / 12px 12px var(--dss-cv);
  box-shadow:inset 0 0 0 1px var(--dce-border);color:var(--dce-text3);pointer-events:none}
.dss-home-card:hover .dss-home-cover{box-shadow:inset 0 0 0 1px var(--dce-sel)}
.dss-home-cover .dpc-preview{min-height:100%}
.dss-home-card > b{padding-top:4px;font-size:var(--dce-body-size);line-height:var(--dce-body-line);overflow-wrap:anywhere}
.dss-home-meta{display:block;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dss-home-meta span + span::before{content:'·';margin:0 6px;color:var(--dce-text3)}
.dss-home.list .dss-home-grid{grid-template-columns:1fr;gap:12px}
.dss-home.list .dss-home-card{display:grid;grid-template-columns:72px minmax(0,1fr);align-content:center;column-gap:12px}
.dss-home.list .dss-home-card[hidden]{display:none}
.dss-home.list .dss-home-cover{grid-row:span 2}
.dss-home.list .xs-cover .sws,.dss-home.list .xs-cover .ln,.dss-home.list .xs-cover .bt{display:none}
.dss-home.list .xs-cover .aa{font-size:20px}
@container design-library (width < 860px){
  .dss-home-toolbar{flex-wrap:wrap;row-gap:10px}
  .dss-home-search{order:-2;flex:1 1 auto;width:auto}
  .dss-home-toolbar .sp{display:none}
  .dss-home-filters{order:1;flex:1 1 100%;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -2px;padding:0 24px 0 2px;
    mask-image:linear-gradient(to right,#000 calc(100% - 24px),transparent);-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 24px),transparent)}
  .dss-home-filters::-webkit-scrollbar{display:none}
}
@container design-library (width < 560px){
  .dss-home .dss-home-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 12px}
  .dss-home.list .dss-home-grid{grid-template-columns:1fr}
  .dss-home-sel{min-width:0}
  .dss-home-empty{flex-wrap:wrap}
  .dss-home-empty .dce-btn{flex:1 1 100%;justify-content:center}
  .dss-home-invite{padding:32px 0 0}
  .dss-home-invite .art{transform:scale(.86);margin:-10px 0}
  .dss-home-invite .acts{flex-direction:column;align-self:stretch}
  .dss-home-invite .acts .dce-btn{justify-content:center;height:44px}
}
.dss-dsc{display:grid;grid-template-columns:340px minmax(0,1fr);grid-template-rows:1fr auto}
.dss-dsc .pic{grid-row:1 / 3;position:relative;background-color:var(--dss-cv);background-image:radial-gradient(circle,var(--dce-dot) .8px,transparent 1.1px);background-size:12px 12px;padding:16px;box-shadow:1px 0 0 var(--dce-divider)}
.dss-dsc .pic .bd{height:100%;min-height:218px;border-radius:6px;overflow:hidden;box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 9%,transparent),0 2px 8px rgba(0,0,0,.06);position:relative}
.dss-dsc .pic .bd > .xs-app{position:absolute;left:0;top:0;width:690px;height:490px;zoom:.45}
.dss-dsc > .bd{padding:16px 20px 12px;display:flex;flex-direction:column;gap:10px;min-width:0}
.dss-dsc .xs-strip{background:var(--dce-float);color:var(--dce-text);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss-dsc .xs-strip .fc em{color:var(--dce-text2)}
.dss-dsc .l1{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dss-dsc .l1 > b{font-size:var(--dss-heading-size);line-height:var(--dss-heading-line);font-weight:var(--dce-semi)}
.dss-dsc .l1 .dss-badge{height:24px}
.dss-dsc .l2{display:inline-flex;align-items:center;gap:4px;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dss-dsc .files{display:flex;gap:8px;flex-wrap:wrap}
.dss-file{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 8px;border-radius:8px;background:color-mix(in srgb,var(--dce-text) 4%,transparent);font-size:var(--dce-meta-size);white-space:nowrap}
.dss-file svg{width:14px;height:14px;color:var(--dce-text2)}
.dss-file em{font-style:normal;color:var(--dce-text3)}
.dss-dsc .share{display:flex;align-items:center;gap:6px;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dss-dsc .share > svg{width:15px;height:15px;flex:none}
.dss-dsc .share b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dss-dsc .acts{grid-column:2;display:flex;gap:4px;padding:10px 16px 12px 20px;box-shadow:0 -1px 0 var(--dce-divider)}
.dss-dsc .acts .secondary{margin-right:4px}
.dss-inh{display:flex;align-items:flex-start;gap:8px;margin-top:10px;padding:0 4px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dss-inh svg{width:14px;height:14px;flex:none;margin-top:1px;color:var(--dce-text3)}
.dss-bps{display:flex;flex-wrap:wrap;gap:8px}
.dss-bp{display:inline-flex;align-items:center;gap:10px;height:52px;padding:0 10px 0 14px;border-radius:var(--dss-sheet-r);background:var(--dss-paper);box-shadow:0 0 0 1px var(--dce-border)}
.dss-bp > svg{width:18px;height:18px;color:var(--dce-text2);flex:none}
.dss-bp .x{display:flex;flex-direction:column;line-height:1.2;min-width:56px}
.dss-bp .x b{font-size:var(--dce-label-size);font-weight:var(--dce-semi);font-variant-numeric:tabular-nums}
.dss-bp .x em{font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dss-bp .rm{width:22px;height:22px;margin-left:8px;border-radius:6px;display:grid;place-items:center;color:var(--dce-text3)}
.dss-bp .rm svg{width:13px;height:13px}
.dss-bp.add{background:transparent;box-shadow:none;border:1px dashed color-mix(in srgb,var(--dce-text) 20%,transparent);gap:6px;padding:0 16px 0 12px;font-size:var(--dce-body-size);color:var(--dce-text2)}
.dss-bp.add svg{width:15px;height:15px}
.dss-bp.add input{width:64px;border:0;outline:0;background:none;font:inherit;color:var(--dce-text);font-variant-numeric:tabular-nums}
.dss-bpnote{display:flex;align-items:center;gap:12px;margin-top:10px;padding:10px 12px 10px 14px;border-radius:var(--dss-sheet-r);background:color-mix(in srgb,var(--dce-text) 3%,transparent)}
.dss-bpnote .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dss-bpnote b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-medium)}
.dss-bpnote span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dss-row{display:flex;align-items:center;gap:${m.rowLeadingGapPx}px;min-height:${m.rowMinHeightPx}px;padding:0 ${m.rowPaddingHorizontalPx}px;width:100%;text-align:left}
.dss-row + .dss-row{box-shadow:0 -1px 0 var(--dce-divider)}
.dss-row .g{display:grid;color:var(--dce-text2);width:20px;place-items:center;flex:none}
.dss-row .g svg{width:20px;height:20px}
.dss-row .x{flex:1;min-width:0;display:flex;flex-direction:column;padding:${m.rowPaddingVerticalPx}px 0}
.dss-row .x b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-medium);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-row .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-row .cv{width:15px;height:15px;color:var(--dce-text3);flex:none}
.dss-row .th{position:relative;width:56px;height:38px;border-radius:6px;overflow:hidden;box-shadow:0 0 0 1px var(--dce-border);flex:none;margin:8px 0}
/* No thumbnail yet: the glyph stands on its own, no tile behind it (UI craft: no fill behind icons). */
.dss-row .th.none{display:grid;place-items:center;color:var(--dce-text3);background:none;box-shadow:none}
.dss-row .th.none svg{width:18px;height:18px}
.dss-row .th .xs-cover{inset:auto;left:0;top:0;width:140px;height:95px;zoom:.4}
.dss-row button.dss-row{padding:0}
.dss-newwork{display:flex;align-items:center;gap:8px;padding:8px 8px 8px ${m.rowPaddingHorizontalPx}px}
.dss-newwork .dce-f{flex:1;height:32px}
.dss-more{display:flex;justify-content:center;padding:8px}
.dss-empty{display:grid;grid-template-columns:300px minmax(0,1fr);align-items:center;gap:24px;padding:24px}
.dss-empty .art{position:relative;height:170px}
.dss-empty .art .c{position:absolute;width:190px;height:118px;border-radius:10px;overflow:hidden;box-shadow:0 0 0 1px var(--dce-border),0 8px 22px rgba(0,0,0,.12)}
.dss-empty .art .c0{left:0;top:34px;transform:rotate(-5deg)}
.dss-empty .art .c1{left:56px;top:8px;z-index:2}
.dss-empty .art .c2{left:108px;top:44px;transform:rotate(5deg);z-index:3}
.dss-empty .art .xs-cover{padding:10px 12px}
.dss-empty .art .xs-cover .aa{font-size:30px}
.dss-empty .art .xs-cover .ln span{display:none}
.dss-empty .art .xs-cover .xs-btn{height:20px;font-size:9px}
.dss-empty h3{margin:0;font-size:var(--dss-title-size);line-height:var(--dss-title-line);letter-spacing:var(--dss-title-track);font-weight:var(--dce-semi)}
.dss-empty p{margin:6px 0 0;font-size:var(--dss-reading-size);line-height:var(--dss-reading-line);color:var(--dce-text2)}
.dss-empty .acts{display:flex;gap:8px;margin-top:16px}
.dss-found{display:flex;align-items:center;gap:8px;margin-top:16px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb,var(--dce-text) 4%,transparent);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dss-found > svg{width:15px;height:15px;flex:none}

/* phones: the same sections, recomposed */
.dss.ph .dss-col{padding:20px 16px 120px}
.dss.ph .dss-dsc{grid-template-columns:1fr}
.dss.ph .dss-dsc .pic{grid-row:auto;box-shadow:0 1px 0 var(--dce-divider);padding:12px}
.dss.ph .dss-dsc .pic .bd{min-height:170px;height:170px}
.dss.ph .dss-dsc .pic .bd > .xs-app{zoom:.52;width:620px;height:330px}
.dss.ph .dss-dsc > .bd{padding:16px}
.dss.ph .dss-dsc .acts{grid-column:1;flex-direction:column;gap:8px;padding:12px 16px 16px}
.dss.ph .dss-dsc .acts .dce-btn{width:100%;justify-content:center;height:44px;margin:0}
.dss.ph .dss-dsc .acts .ghost{box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss.ph .xs-strip .fc,.dss.ph .xs-strip .xs-btn{display:none}
.dss.ph .dss-dsc .share{flex-wrap:wrap}
.dss.ph .dss-bps .dss-bp{flex:1}
.dss.ph .dss-bps .dss-bp.add{flex:none}
.dss.ph .dss-empty{grid-template-columns:1fr;padding:20px 16px;gap:12px}
.dss.ph .dss-empty .art{height:150px;width:300px;margin:0 auto}
.dss.ph .dss-empty h3{font-size:var(--dss-heading-size);line-height:var(--dss-heading-line)}
.dss.ph .dss-empty .acts{flex-direction:column}
.dss.ph .dss-empty .acts .dce-btn{width:100%;justify-content:center;height:44px}
.dss.ph .dss-found{flex-wrap:wrap}
.dss.ph .dss-row{min-height:56px}

/* ═══ dialog: the create body (one body; dialog on desktop, large sheet on phones) ═══ */
.dss-scrim{position:fixed;inset:0;z-index:30;background:var(--dss-scrim)}
.dss-modal{position:fixed;z-index:31;left:50%;top:50%;transform:translate(-50%,-50%);width:880px;max-width:calc(100% - 32px);max-height:calc(100% - 32px);display:flex;flex-direction:column;background:var(--dce-float);border-radius:18px;box-shadow:var(--dce-rim);overflow:hidden}
.dss-modal.run{width:560px}
.dss-modal.sheet{left:0;right:0;bottom:0;top:auto;transform:none;width:auto;max-width:none;max-height:calc(100% - 58px);border-radius:18px 18px 0 0}
.dss-modal.sheet.large{top:58px}
.dss-grab{width:36px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--dce-text) 18%,transparent);margin:8px auto 0;flex:none}
.dss-mh{display:flex;align-items:flex-start;gap:12px;padding:24px 20px 16px 24px;flex:none}
.dss-mh .x{flex:1;min-width:0}
.dss-mh h2{margin:0;font-size:var(--dss-title-size);line-height:var(--dss-title-line);letter-spacing:var(--dss-title-track);font-weight:var(--dce-semi)}
.dss-mh p{margin:4px 0 0;color:var(--dce-text2);font-size:var(--dss-reading-size);line-height:var(--dss-reading-line);display:flex;align-items:center;gap:6px}
.dss-mh p .amb{color:var(--dss-amber);display:inline-grid}
.dss-mh p .amb svg{width:14px;height:14px}
.dss-sheetb .dss-mh{padding:12px 12px 12px 16px}
.dss-sheetb .dss-mh h2{font-size:var(--dss-heading-size);line-height:var(--dss-heading-line)}
.dss-sheetb .dss-mh p{font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dss-cb{display:flex;flex-direction:column;gap:12px;padding:0 24px 20px;overflow:auto;min-height:0}
.dss-sheetb .dss-cb{padding:0 16px 12px;gap:10px;flex:1}
.dss-dz{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:24px 20px;border-radius:14px;border:1px dashed color-mix(in srgb,var(--dce-text) 20%,transparent);background:color-mix(in srgb,var(--dce-text) 2.5%,transparent);text-align:center}
.dss-dz.over{border-color:var(--dce-sel);background:color-mix(in srgb,var(--dce-sel) 6%,transparent)}
.dss-dz .ic{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:var(--dce-float);box-shadow:var(--dce-rim);color:var(--dce-text2);margin-bottom:6px}
.dss-dz .ic svg{width:17px;height:17px}
.dss-dz > b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dss-dz .s{display:inline-flex;align-items:center;gap:6px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dss-dz .s button{color:var(--dce-text);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--dce-text) 30%,transparent);text-underline-offset:2px}
.dss-dz .ways{display:flex;gap:8px;margin-top:10px}
.dss-dz .w{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px 0 10px;border-radius:17px;background:var(--dce-float);box-shadow:var(--dce-rim);font-size:var(--dce-body-size);font-weight:var(--dce-medium)}
.dss-dz .w svg{width:15px;height:15px;color:var(--dce-text2)}
.dss-dz.has{padding:0;align-items:stretch;text-align:left;gap:0;border:0;background:var(--dce-base);box-shadow:inset 0 0 0 1px var(--dce-border);overflow:hidden}
.dark .dss-dz.has{background:color-mix(in srgb,var(--dce-text) 3%,transparent)}
.dss-sheetb .dss-dz{padding:16px;border-radius:10px}
.dss-sheetb .dss-dz .ic{display:none}
.dss-sheetb .dss-dz.has{padding:0}
.dss-att{display:flex;align-items:center;gap:12px;min-height:56px;padding:8px 8px 8px 10px}
.dss-att + .dss-att{box-shadow:0 -1px 0 var(--dce-divider)}
.dss-att .x{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;white-space:nowrap}
.dss-att .x b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi);overflow:hidden;text-overflow:ellipsis}
.dss-att .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);overflow:hidden;text-overflow:ellipsis}
.dss-att .dce-ib{width:26px;height:26px;color:var(--dce-text3)}
.dss-att .dce-ib svg{width:13px;height:13px}
.dss-read{display:inline-flex;min-width:52px;flex:none}
.dss-read i{width:13px;height:13px;border-radius:7px;margin-left:-3px;box-shadow:0 0 0 1.5px var(--dce-base),inset 0 0 0 1px rgba(0,0,0,.1)}
.dss-read i:first-child{margin-left:0}
.dss-read.q{font-size:var(--dce-micro-size);color:var(--dce-text3);white-space:nowrap}
.dss-sheetb .dss-att{min-height:50px;gap:10px;padding:8px 4px 8px 8px}
.dss-tn{position:relative;flex:none;width:56px;height:38px;border-radius:6px;box-shadow:0 0 0 1px var(--dce-border);background:color-mix(in srgb,var(--dce-text) 4%,var(--dce-base))}
.dss-tn > div,.dss-tn > img{position:absolute;inset:0;border-radius:inherit;overflow:hidden;width:100%;height:100%;object-fit:cover}
.dss-tn .bdg{position:absolute;right:-4px;bottom:-4px;display:grid;place-items:center;padding:1.5px;border-radius:5px;background:var(--dce-base)}
.dss-tn .bdg .dss-sq{width:13px;height:13px;border-radius:3.5px}
.dss-tn .bdg .dss-sq svg{width:9px;height:9px}
.dss-sheetb .dss-tn{width:48px;height:34px;border-radius:5px}
.tn-src{display:flex;flex-direction:column;gap:4px;padding:6px 7px;background:var(--dce-base)}
.tn-src .hd{display:block;width:42%;height:3px;border-radius:2px;background:color-mix(in srgb,var(--dce-text) 22%,transparent);margin-bottom:1px}
.tn-src .ln{display:flex;align-items:center;gap:4px}
.tn-src .ln i{width:6px;height:6px;border-radius:1.5px;flex:none;box-shadow:inset 0 0 0 .75px color-mix(in srgb,var(--dce-text) 22%,transparent)}
.tn-src .ln b{height:2.5px;border-radius:2px;background:color-mix(in srgb,var(--dce-text) 14%,transparent)}
.tn-web{display:flex;flex-direction:column;gap:2.5px;padding:0 6px;background:color-mix(in srgb,var(--dce-text) 6%,var(--dce-base))}
.tn-web .nv{display:flex;align-items:center;gap:3px;height:8px;margin:0 -6px 4px;padding:0 6px;border-bottom:1px solid var(--dce-divider)}
.tn-web .nv i{width:4px;height:4px;border-radius:1px;background:var(--dce-text2)}
.tn-web > b{display:block;height:3.5px;width:68%;border-radius:1px;background:var(--dce-text2)}
.tn-web > b.s{width:46%}
.tn-web .pn{flex:1;margin-top:3px;border-radius:2px 2px 0 0;background:color-mix(in srgb,var(--dce-text) 5%,transparent);box-shadow:inset 0 0 0 1px var(--dce-divider)}
.tn-win{display:flex;flex-direction:column}
.tn-win .tb{display:flex;gap:2px;align-items:center;height:6px;padding:0 4px;flex:none;background:rgba(0,0,0,.06)}
.tn-win .tb i{width:2.5px;height:2.5px;border-radius:50%;background:#FF5F57}
.tn-win .tb i:nth-child(2){background:#FEBC2E}.tn-win .tb i:nth-child(3){background:#28C840}
.tn-win .bd{flex:1;display:flex;min-height:0}
.tn-win .sd{width:30%;display:flex;flex-direction:column;gap:3px;padding:3px}
.tn-win .sd b{display:block;height:3px;border-radius:1px;background:rgba(0,0,0,.18)}
.tn-win .mn{flex:1;display:flex;flex-direction:column;gap:4px;padding:4px 5px}
.tn-win .mn b{display:block;height:2.5px;border-radius:1px;background:rgba(0,0,0,.28)}
.tn-fan{display:grid;place-items:center;background:color-mix(in srgb,var(--dce-text) 4%,var(--dce-base))}
.tn-fan .p{grid-area:1 / 1;width:16px;height:29px;border-radius:2.5px;box-shadow:0 0 0 .75px rgba(0,0,0,.14),0 1px 2px rgba(0,0,0,.12);display:flex;flex-direction:column;gap:2px;padding:3px 2.5px}
.tn-fan .p:nth-child(1){transform:translateX(-11px) rotate(-9deg)}.tn-fan .p:nth-child(3){transform:translateX(11px) rotate(9deg)}.tn-fan .p:nth-child(2){z-index:1}
.tn-fan .p b{display:block;height:2.5px;width:70%;border-radius:1px}
.tn-fan .p u{margin-top:auto;height:3.5px;border-radius:1px}
.tn-cov{display:flex;flex-direction:column;justify-content:space-between;padding:4px 6px 5px;background:var(--dce-base)}
.tn-cov .aa{font-size:15px;line-height:1;font-weight:var(--dce-semi)}
.tn-cov .sws{position:absolute;top:5px;right:5px;display:grid;grid-template-columns:repeat(2,5px);gap:1.5px}
.tn-cov .sws i{width:5px;height:5px;border-radius:50%;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.18)}
.tn-cov u{width:18px;height:5px;border-radius:1.5px}
.dss-more2{display:flex;align-items:center;gap:8px;min-height:40px;padding:0 12px;box-shadow:0 -1px 0 var(--dce-divider);background:color-mix(in srgb,var(--dce-text) 2.5%,transparent);font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dss-more2 > svg{width:14px;height:14px;color:var(--dce-text3);flex:none}
.dss-more2 em{font-style:normal;color:var(--dce-text3)}
.dss-more2 button{text-decoration:underline;text-underline-offset:2px;text-decoration-color:color-mix(in srgb,var(--dce-text) 30%,transparent);color:var(--dce-text)}
.dss-sheetb .dss-more2 .ways{margin-left:auto;display:flex;gap:6px}
.dss-sheetb .dss-more2 .w{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px 0 8px;border-radius:15px;background:var(--dce-float);box-shadow:var(--dce-rim);font-size:var(--dce-meta-size);font-weight:var(--dce-medium);color:var(--dce-text)}
.dss-sheetb .dss-more2 .w svg{width:14px;height:14px;color:var(--dce-text2)}
.dss-srch{margin-top:4px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);font-weight:var(--dce-medium);padding:0 2px}
.dss-scs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
.dss-sc{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:10px;box-shadow:inset 0 0 0 1px var(--dce-border);background:var(--dce-base);min-width:0;text-align:left}
.dark .dss-sc{background:color-mix(in srgb,var(--dce-text) 3%,transparent)}
.dss-sc .g{position:relative;width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:color-mix(in srgb,var(--dce-text) 5%,transparent);color:var(--dce-text2);flex:none}
.dss-sc .g > svg{width:17px;height:17px}
.dss-sc .g em{position:absolute;right:-4px;bottom:-3px;width:16px;height:16px;border-radius:8px;display:grid;place-items:center;background:var(--dce-base);box-shadow:0 0 0 1px var(--dce-border);color:var(--dce-text2)}
.dss-sc .g em svg{width:10px;height:10px}
.dss-sc .x{display:flex;flex-direction:column;gap:2px;min-width:0}
.dss-sc .x b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-sc .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-sc[aria-expanded=true]{box-shadow:inset 0 0 0 1.5px var(--dce-text)}
.dss-sc[aria-expanded=true] .g{background:var(--dce-text);color:var(--dce-base)}
.dss-sheetb .dss-scs{gap:6px}
.dss-sheetb .dss-sc{align-items:center;gap:6px;padding:10px 2px 8px}
.dss-sheetb .dss-sc .x{align-items:center}
.dss-sheetb .dss-sc .x b{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-medium)}
.dss-sheetb .dss-sc .x span{display:none}
.dss-drw{position:relative;display:flex;flex-direction:column;gap:10px;padding:12px 16px;border-radius:10px;background:color-mix(in srgb,var(--dce-text) 4%,transparent);margin-top:2px}
.dss-drw::before{content:'';position:absolute;top:-14px;left:calc(var(--nx) - 7px);border:7px solid transparent;border-bottom-color:color-mix(in srgb,var(--dce-text) 4%,transparent)}
.dss-drw .rw{display:flex;align-items:center;gap:8px}
.dss-fld{display:flex;align-items:center;gap:8px;height:36px;flex:1;min-width:0;padding:0 10px 0 12px;border-radius:9px;background:var(--dce-field)}
.dss-fld:focus-within{background:var(--dce-base);box-shadow:0 0 0 1px var(--dce-text),0 0 0 4px color-mix(in srgb,var(--dce-text) 10%,transparent)}
.dss-fld input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;font-size:var(--dce-body-size);color:var(--dce-text)}
.dss-fld > svg{width:14px;height:14px;color:var(--dce-text3);flex:none}
.dss-drw .add{height:36px}
.dss-drw .ft{margin:0;display:flex;align-items:center;gap:6px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dss-drw .ft svg{width:13px;height:13px;flex:none}
.dss-pages{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dss-pages .l{font-size:var(--dce-meta-size);color:var(--dce-text2);font-weight:var(--dce-medium);margin-right:6px}
.dss-pg{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 6px 0 10px;border-radius:12px;background:color-mix(in srgb,var(--dce-text) 6%,transparent);font-size:var(--dce-meta-size)}
.dss-pg svg{width:11px;height:11px;color:var(--dce-text3)}
.dss-addpg{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border-radius:12px;font-size:var(--dce-meta-size);color:var(--dce-text2);border:1px dashed color-mix(in srgb,var(--dce-text) 22%,transparent)}
.dss-addpg svg{width:12px;height:12px}
.dss-addpg input{width:80px;border:0;outline:0;background:none;font:inherit;color:var(--dce-text)}
.dss-opt{display:flex;flex-direction:column;border-radius:9px;background:var(--dce-base);box-shadow:inset 0 0 0 1px var(--dce-border);overflow:hidden}
.dss-opt button{display:flex;align-items:center;gap:10px;min-height:40px;padding:6px 10px;text-align:left;font-size:var(--dce-body-size)}
.dss-opt button + button{box-shadow:0 -1px 0 var(--dce-divider)}
.dss-opt button[aria-pressed=true]{background:var(--dce-row-sel);font-weight:var(--dce-medium)}
.dss-opt button span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dss-opt button em{font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dss-note{display:flex;align-items:center;gap:8px;min-height:40px;padding:8px 12px;border-radius:10px;background:var(--dce-field);margin-top:4px}
.dss-note > svg{width:14px;height:14px;color:var(--dce-text3);flex:none}
.dss-note input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;font-size:var(--dce-body-size);color:var(--dce-text)}
.dss-note input::placeholder{color:var(--dce-text3)}
.dss-note em{font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dss-mf{display:flex;align-items:center;gap:8px;padding:16px 20px 16px 24px;box-shadow:0 -1px 0 var(--dce-divider);flex:none}
.dss-mf .dim{display:flex;align-items:center;gap:6px;color:var(--dce-text3);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);min-width:0}
.dss-mf .dim svg{width:13px;height:13px;flex:none}
.dss-sheetb .dss-mf{flex-direction:column;align-items:stretch;gap:10px;padding:12px 16px 24px;box-shadow:none}
.dss-sheetb .dss-mf .dim{justify-content:center;text-align:center}
.dss-sheetb .dss-mf.calm{box-shadow:0 -1px 0 var(--dce-divider)}
.dss-runp{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:15px;box-shadow:inset 0 0 0 1px var(--dce-border);font-size:var(--dce-meta-size);color:var(--dce-text2);white-space:nowrap}
.dss-runp svg{width:14px;height:14px}
.dss-runp i{font-style:normal;color:var(--dce-text3)}

/* the run: one calm vertical checklist */
.dss-cks{display:flex;flex-direction:column;padding:0 24px 16px}
.dss-sheetb .dss-cks{padding:0 16px 8px}
.dss-ck{display:flex;align-items:flex-start;gap:10px;padding:8px 0}
.dss-ck .st{width:20px;height:20px;border-radius:10px;display:grid;place-items:center;flex:none;color:var(--dce-text3)}
.dss-ck .st svg{width:11px;height:11px}
.dss-ck .st i{width:14px;height:14px;border-radius:7px;box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--dce-text) 18%,transparent)}
.dss-ck .st .dce-spin{width:15px;height:15px;border-width:1.5px}
.dss-ck.done .st{background:var(--dce-text);color:var(--dce-base)}
.dss-ck.warn .st{color:var(--dss-amber);box-shadow:inset 0 0 0 1.5px var(--dss-amber)}
.dss-ck.warn .st svg{width:12px;height:12px}
.dss-ck > .dss-sq{margin-top:3px}
.dss-ck .x{flex:1;min-width:0}
.dss-ck .l{display:flex;align-items:baseline;gap:8px;min-height:20px;flex-wrap:wrap;row-gap:0}
.dss-ck .l b{font-size:var(--dce-body-size);line-height:20px;font-weight:var(--dce-medium);white-space:nowrap}
.dss-ck .l em{font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-ck.done .l b{font-weight:var(--dce-regular);color:var(--dce-text2)}
.dss-ck.run .l b{font-weight:var(--dce-semi)}
.dss-ck.todo .l b{color:var(--dce-text3);font-weight:var(--dce-regular)}
.dss-ck.warn .l em{color:var(--dss-amber);white-space:normal}
.dss-ckx{margin-top:8px;padding:12px;border-radius:10px;background:color-mix(in srgb,var(--dss-amber) 7%,transparent);display:flex;flex-direction:column;gap:10px}
.dss-ckx p{margin:0;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2)}
.dss-acts{display:flex;flex-wrap:wrap;gap:8px}
.dss-sheetb .dss-ckx .dss-acts{flex-direction:column}
.dss-sheetb .dss-ckx .dss-acts .dce-btn{justify-content:center;height:44px}

/* ═══ preview: toolbar, specimen canvas, the Soul panel ═══ */
.dss-pv{display:flex;flex-direction:column;height:100%;min-height:0}
.dss-pvbar{display:flex;align-items:center;gap:8px;height:${m.paneHeaderHeightPx}px;padding:0 12px 0 8px;box-shadow:0 1px 0 var(--dce-divider);flex:none;position:relative;z-index:2}
.dss-wt{margin:0;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:var(--dss-heading-size);line-height:var(--dss-heading-line);font-weight:var(--dce-semi);white-space:nowrap}
.dss-pvbar .dss-badge{margin-left:4px}
.dss-pvbar .dce-seg{width:auto}
.dss-pvbar .dce-seg button svg{width:14px;height:14px}
.dss-edits{display:inline-flex;align-items:center;gap:8px;font-size:var(--dce-meta-size);color:var(--dce-text2);margin-left:8px;padding-left:12px;box-shadow:-1px 0 0 var(--dce-divider)}
.dss-edits button{display:inline-flex;align-items:center;gap:4px;color:var(--dce-text);font-weight:var(--dce-medium)}
.dss-edits svg{width:13px;height:13px}
.dss-pvb{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 392px}
.dss-cvs{position:relative;overflow:auto;background-color:var(--dss-cv);background-image:radial-gradient(circle,var(--dce-dot) 1px,transparent 1.3px);background-size:20px 20px;padding:24px;display:flex;flex-direction:column;gap:20px}
.dss-cvs,.dss-phspec{container:specimen-stage / inline-size}
.dss-phspec{display:grid;gap:16px}
.dss-board{display:flex;flex-direction:column;gap:6px;min-width:0}
.dss-board .bl{display:flex;align-items:center;gap:8px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);height:24px;white-space:nowrap}
.dss-board .bl b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dss-board .bd{border-radius:6px;overflow:hidden;box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 9%,transparent),0 1px 3px rgba(0,0,0,.05);position:relative}
.dss-board.app .bd{height:300px}
.dss-brow{display:grid;grid-template-columns:minmax(0,1.9fr) repeat(2,minmax(0,1fr));gap:16px}
.dss-brow .bd{flex:1}
.dss-brow .dsx{min-height:318px}
@container specimen-stage (width < 760px){
  .dss-brow{grid-template-columns:repeat(2,minmax(0,1fr))}
  .dss-brow > :first-child{grid-column:1 / -1}
  .dss-brow .xs-kit{min-height:0}
  .dss-cvs .xs-app{grid-template-columns:142px minmax(0,1fr)}
  .dss-cvs .xs-hd{height:auto;min-height:44px;flex-wrap:wrap;gap:4px 8px;padding:6px 12px}
  .dss-cvs .xs-hd .xs-tabs i{padding-inline:5px}
  .dss-board.app .bl{height:auto;min-height:24px;flex-wrap:wrap;white-space:normal}
}
@container specimen-stage (width < 520px){
  .dss-brow{grid-template-columns:minmax(0,1fr)}
  .dss-brow .xs-krow:first-child{gap:6px}
  .dss-brow .xs-krow:first-child .xs-btn{padding-inline:8px}
  .dss-cvs .xs-app{grid-template-columns:minmax(0,1fr)}
  .dss-cvs .xs-app .xs-side{display:none}
}
.dss-ctx{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px 0 4px;border-radius:7px;background:color-mix(in srgb,var(--dce-text) 5%,transparent);font-size:var(--dce-meta-size);color:var(--dce-text);font-weight:var(--dce-medium)}
.dss-ctx .pm{width:16px;height:16px;border-radius:4px;display:grid;place-items:center;font-size:9px;font-weight:var(--dce-semi);background:var(--dce-text);color:var(--dce-base)}
.dss-pnl{display:flex;flex-direction:column;min-height:0;box-shadow:-1px 0 0 var(--dce-divider);background:var(--dss-paper);overflow:hidden}
.dss-pnl .dce-seg{margin:12px 16px 4px;flex:none}
.dss-pnl .dce-seg .mono{font-size:var(--dce-micro-size);color:var(--dce-text3)}
.dss-pnl > .bd{flex:1;min-height:0;overflow:auto;padding:0 16px 16px;scrollbar-width:thin}
.dss-soulh{display:flex;align-items:center;gap:8px;padding:10px 0 6px;font-size:var(--dce-meta-size);color:var(--dce-text3);flex-wrap:wrap}
.dss-soulh > .mono{color:var(--dce-text);font-weight:var(--dce-medium)}
.dss-bplan{padding:4px 0 12px}
.dss-bplan .hd{display:flex;flex-direction:column;gap:2px}
.dss-bplan .hd b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dss-bplan .hd span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dss-bplan .rows{margin-top:10px;border-radius:10px;box-shadow:inset 0 0 0 1px var(--dce-border);background:var(--dce-base)}
.dark .dss-bplan .rows{background:color-mix(in srgb,var(--dce-text) 3%,transparent)}
.dss-bplan .r{position:relative;display:grid;grid-template-columns:72px minmax(0,1fr) auto;align-items:center;gap:8px;min-height:36px;padding:0 6px 0 10px}
.dss-bplan .r + .r{box-shadow:0 -1px 0 var(--dce-divider)}
.dss-bplan .a{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dss-bplan .v{display:inline-flex;align-items:center;gap:6px;font-size:var(--dce-meta-size);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dss-cs{width:12px;height:12px;border-radius:4px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.1);flex:none;display:inline-block}
.dss-pick{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 4px;border-radius:7px;background:color-mix(in srgb,var(--dce-text) 5%,transparent);font-size:var(--dce-meta-size);white-space:nowrap}
.dss-pick b{font-weight:var(--dce-medium);margin-left:2px}
.dss-pick em{font-style:normal;font-size:var(--dce-micro-size);color:var(--dce-text3);min-width:14px;height:14px;border-radius:7px;display:inline-grid;place-items:center;background:color-mix(in srgb,var(--dce-text) 8%,transparent)}
.dss-pick svg.cv{width:11px;height:11px;color:var(--dce-text3)}
.dss-pick .dss-sq{width:13px;height:13px;border-radius:3px}
.dss-pick .dss-sq svg{width:9px;height:9px}
.dss-pick[aria-expanded=true]{background:color-mix(in srgb,var(--dce-sel) 10%,transparent);box-shadow:inset 0 0 0 1.5px var(--dce-sel)}
.dss-swap{position:absolute;right:4px;top:calc(100% - 2px);z-index:5;width:272px;padding:6px;border-radius:10px;background:var(--dce-float);box-shadow:var(--dce-rim);display:flex;flex-direction:column}
.dss-swap .t{padding:4px 8px 6px;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dss-swap [role=menuitemradio]{display:grid;grid-template-columns:18px minmax(0,1fr) auto 14px;align-items:center;gap:10px;min-height:40px;padding:0 8px;border-radius:8px;text-align:left;width:100%}
.dss-swap [role=menuitemradio][aria-checked=true]{background:color-mix(in srgb,var(--dce-text) 5%,transparent)}
.dss-swap [role=menuitemradio]:hover{background:var(--dce-row-sel)}
.dss-swap .dss-cs{width:18px;height:18px;border-radius:5px}
.dss-swap .x{display:flex;flex-direction:column;min-width:0}
.dss-swap .x b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-medium);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-swap .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dss-swap em{font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text2);font-variant-numeric:tabular-nums;white-space:nowrap}
.dss-swap .ck{width:14px;height:14px}
.dss-rule{padding:10px 0;box-shadow:0 -1px 0 var(--dce-divider)}
.dss-rule .rh{display:flex;align-items:baseline;gap:8px;margin-bottom:4px}
.dss-rule .rh b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi);flex:1}
.dss-rule .ev{font-size:var(--dce-micro-size);color:var(--dce-text3)}
.dss-rule p{margin:0;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2)}
.dss-rule p + p{margin-top:2px}
.dss-tok{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.dss-tok span{display:flex;flex-direction:column;gap:2px;padding:4px;min-width:0}
.dss-tok i{height:34px;border-radius:6px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 12%,transparent);margin-bottom:4px}
.dss-tok .n,.dss-tok .v{font-size:var(--dce-micro-size);line-height:var(--dce-micro-line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-tok .v{color:var(--dce-text3)}
.dss-facts{display:flex;flex-direction:column}
.dss-facts .f{display:flex;gap:12px;padding:8px 0;box-shadow:0 -1px 0 var(--dce-divider);font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dss-facts .l{width:92px;flex:none;color:var(--dce-text2)}
.dss-facts .v{flex:1;min-width:0;overflow-wrap:anywhere}
.dss.ph .dss-pvb{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.dss.ph .dss-pvbar .dss-badge,.dss.ph .dss-pvbar .dce-seg{display:none}
.dss.ph .dss-pnl{box-shadow:none}
.dss.ph .dss-phhd{padding:0 16px}
.dss.ph .dss-wt{font-size:var(--dss-title-size);line-height:var(--dss-title-line);letter-spacing:var(--dss-title-track)}
.dss-phhd .dss-badge{margin-top:6px}

/* ═══ registry: design systems as pictures ═══ */
.dss-store{padding:0 32px 40px}
.dss-sh1{display:flex;align-items:flex-start;gap:24px;padding:${m.pageHeaderPaddingTopPx}px 0 20px}
.dss-sh1 .t{flex:1;min-width:0}
.dss-sh1 h1{margin:0;font-size:var(--dss-title-size);line-height:var(--dss-title-line);letter-spacing:var(--dss-title-track);font-weight:var(--dce-semi)}
.dss-sh1 p{margin:4px 0 0;color:var(--dce-text2);font-size:var(--dss-reading-size);line-height:var(--dss-reading-line)}
.dss-scope{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border-radius:14px;box-shadow:inset 0 0 0 1px var(--dce-border);font-size:var(--dce-meta-size);margin-top:4px;white-space:nowrap}
.dss-scope .pm{width:16px;height:16px;border-radius:4px;display:grid;place-items:center;font-size:9px;font-weight:var(--dce-semi);background:var(--dce-text);color:var(--dce-base)}
.dss-stb{display:flex;align-items:center;gap:10px}
.dss-search{flex:1;height:36px;border-radius:10px;display:flex;align-items:center;gap:8px;padding:0 10px 0 12px;color:var(--dce-text3);background:color-mix(in srgb,var(--dce-text) 4%,transparent)}
.dss-search svg{width:15px;height:15px;flex:none}
.dss-search input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;font-size:var(--dce-body-size);color:var(--dce-text)}
.dss-search input::placeholder{color:var(--dce-text3)}
.dss-chips{display:flex;gap:6px;margin:12px 0 4px;overflow-x:auto;scrollbar-width:none}
.dss-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:8px;box-shadow:inset 0 0 0 1px var(--dce-border);font-size:var(--dce-meta-size);white-space:nowrap}
.dss-chip em{font-style:normal;color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dss-chip[aria-pressed=true]{background:var(--dce-text);color:var(--dce-base);box-shadow:none;font-weight:var(--dce-medium)}
.dss-chip[aria-pressed=true] em{color:color-mix(in srgb,var(--dce-base) 65%,transparent)}
.dss-sech{display:flex;align-items:baseline;gap:6px;margin:24px 0 12px;font-size:var(--dss-heading-size);line-height:var(--dss-heading-line);font-weight:var(--dce-semi)}
.dss-sech em{font-style:normal;font-weight:var(--dce-regular);color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dss-rgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:24px 16px}
.dss-rc{display:flex;flex-direction:column;gap:10px;min-width:0;text-align:left}
.dss-rc .cv{position:relative;aspect-ratio:16 / 10;border-radius:14px;overflow:hidden;box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss-rc .cv::after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 8%,transparent);pointer-events:none}
.dss-cover{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:space-between;padding:14px 16px;background:var(--dss-paper)}
.dss-cover .aa{font-size:44px;line-height:.95;font-weight:var(--dce-semi);letter-spacing:-.025em}
.dss-cover .nm{font-size:var(--dce-label-size);font-weight:var(--dce-semi);color:var(--dce-text2)}
.dss.ph .dss-cover .aa{font-size:30px}
.dss-rc .hv{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:flex-end;gap:6px;padding:24px 10px 10px;background:linear-gradient(to bottom,transparent,rgba(0,0,0,.32));z-index:2;opacity:0;transition:opacity 120ms var(--dce-ease)}
.dss-rc:hover .hv,.dss-rc:focus-within .hv,.dss-rc.hov .hv{opacity:1}
.dss-rc .hv .dce-btn{height:28px;padding:0 10px}
.dss-rc .hv .dce-btn.secondary{background:color-mix(in srgb,var(--dce-base) 94%,transparent);color:var(--dce-text);box-shadow:none}
.dss-rc .hv .dce-btn.primary{background:var(--dce-accent);color:var(--dce-on-accent)}
.dss-rc .mt{display:flex;flex-direction:column;gap:1px;padding:0 2px;min-width:0}
.dss-rc .mt b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi)}
.dss-rc .mt > span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.dss-rc .mt > span.pv{display:flex;-webkit-line-clamp:unset}
.dss-rc .mt .pv{display:flex;align-items:center;gap:4px;color:var(--dce-text3)}
.dss-rc .mt .pv svg{width:12px;height:12px}
.dss.ph .dss-store{padding:0 16px 120px}
.dss.ph .dss-sh1{padding-top:12px;flex-direction:column;gap:8px}
.dss.ph .dss-sh1 h1{font-size:var(--dss-display-size);line-height:var(--dss-display-line);letter-spacing:var(--dss-display-track)}
/* phone library (Design Lab library-all-390): title row with "…", Import inside it; the floating + creates a Work */
.dss.ph .dss-home .dss-sh1{flex-direction:row;align-items:flex-start;gap:12px}
.dss.ph .dss-home .dss-sh1 > *{min-width:0}
.dss-home-more{width:36px;height:36px;margin-top:2px}
.dss-home-more svg{width:18px;height:18px}
.dss-home-fab{position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom,0px));z-index:20;width:52px;height:52px;border-radius:26px;display:grid;place-items:center;
  background:var(--dce-text);color:var(--dce-base);box-shadow:0 6px 20px rgba(0,0,0,.18),0 1px 3px rgba(0,0,0,.12)}
.dss-home-fab svg{width:22px;height:22px}
.dss-home-fab:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
.dss-home-fab:disabled{opacity:.6}
/* "Or start from" (Design Lab library-empty): three one-press starters under the invitation */
.dss-home-starts{max-width:880px;margin:8px auto 0;display:flex;flex-direction:column;gap:12px}
.dss-home-starts h2{margin:0;text-align:center;font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-medium);color:var(--dce-text3)}
.dss-home-starts .row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.dss-home-start{display:flex;align-items:flex-start;gap:12px;padding:14px;border-radius:12px;text-align:left;color:var(--dce-text);background:var(--dss-paper);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dss-home-start:hover{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 18%,transparent)}
.dss-home-start:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:var(--dce-focus-gap)}
.dss-home-start .g{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;flex:none;color:var(--dce-text2);background:color-mix(in srgb,var(--dce-text) 5%,transparent)}
.dss-home-start .g svg{width:16px;height:16px}
.dss-home-start .x{display:flex;flex-direction:column;gap:2px;min-width:0}
.dss-home-start b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi)}
.dss-home-start .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dss-home-url{display:flex;gap:8px}
.dss-home-url .dce-f{flex:1;min-width:0}
.dss.ph .dss-home-starts{margin-top:24px}
.dss.ph .dss-home-starts .row{grid-template-columns:1fr;gap:8px}
.dss.ph .dss-home-start{min-height:56px;align-items:center}
.dss.ph .dss-rgrid{grid-template-columns:1fr 1fr;gap:16px 12px}
.dss.ph .dss-rc .cv{border-radius:10px}
.dss.ph .xs-cover{padding:10px 11px;gap:4px}
.dss.ph .xs-cover .aa{font-size:30px}
.dss.ph .xs-cover .sws{grid-template-columns:repeat(5,8px);gap:2px}
.dss.ph .xs-cover .sws i{width:8px;height:8px}
.dss.ph .xs-cover .ln span{display:none}
.dss.ph .xs-cover .ln b{font-size:11px}
.dss.ph .xs-cover .xs-btn{height:18px;font-size:9px;padding:0 7px}
@media (prefers-reduced-motion:reduce){.dss-sw,.dss-sw::after,.dss-rc .hv{transition:none}}
`;
