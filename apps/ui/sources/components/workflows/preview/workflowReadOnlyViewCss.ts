/**
 * The read-only Workflow page's own layout, on the host page's palette (`--bg`, `--fg`, `--line`, …). The map inside
 * is the shared renderer; everything around it is plain page furniture, as the Design preview's is.
 */
export const WORKFLOW_READ_ONLY_VIEW_CSS = `
.wfv{flex:1 1 auto;min-width:0;min-height:0;color:var(--fg);font-size:.875rem;line-height:1.5}
.wfv:not([data-header]){display:grid;grid-template-columns:minmax(0,1fr) 340px}
.wfv[data-compact]{display:block;overflow:auto}
.wfv h2,.wfv h3,.wfv p,.wfv dl,.wfv dd{margin:0;max-width:none}
.wfv h2{font-size:1rem;line-height:1.35;font-weight:600;letter-spacing:-.005em;color:var(--fg);overflow-wrap:anywhere}
.wfv-main{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:auto;background-color:var(--bg)}
.wfv:not([data-compact]) .wfv-main{background-image:radial-gradient(var(--line) 1px,transparent 1.25px);background-size:20px 20px;background-attachment:local}
.wfv-bar{flex:none;position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:.75rem;padding:.75rem 1.25rem;background:linear-gradient(var(--bg) 78%,transparent)}
.wfv-bar p{color:var(--fg2);font-size:.8125rem;font-variant-numeric:tabular-nums}
.wfv-seg{display:inline-flex;gap:2px;padding:2px;border-radius:10px;background:var(--fill)}
.wfv button,.wfv a{font-family:inherit;margin:0}
.wfv-stage button{color:var(--fg2);font-weight:400;text-align:start}
.wfv-seg button{min-height:1.75rem;padding:0 .75rem;border:0;border-radius:8px;background:transparent;color:var(--fg2);font-size:.8125rem;font-weight:500;cursor:pointer}
.wfv-seg button[aria-pressed=true]{background:var(--bg);color:var(--fg);box-shadow:0 0 0 1px var(--line),0 1px 2px rgba(0,0,0,.08)}
.wfv-stage{flex:1 0 auto;box-sizing:border-box;width:100%;max-width:68rem;margin:0 auto;padding:.5rem 1.25rem 3rem}
.wfv[data-mode=list] .wfv-stage,.wfv[data-mode=sentence] .wfv-stage{max-width:46rem}
.wfv-glyph{flex:none;display:inline-block;width:1rem;height:1rem;background:currentColor;-webkit-mask:center/contain no-repeat;mask:center/contain no-repeat}
.wfv-lead{display:inline-flex;align-items:center;gap:.625rem}
.wfv-lead i{min-width:1.125rem;font-style:normal;font-size:.75rem;font-weight:600;line-height:1.125rem;text-align:center;font-variant-numeric:tabular-nums}
.wfv-sub{color:var(--fg2);font-size:.8125rem;line-height:1.25rem}
.wfv-side{min-width:0;min-height:0;overflow:auto;border-left:1px solid var(--line);background:var(--bg)}
.wfv-inspector{padding:1rem 1.25rem 1.5rem;cursor:auto}
.wfv-inspector-head{display:flex;align-items:flex-start;gap:.75rem;padding-bottom:.25rem}
.wfv-inspector-head>div{flex:1;min-width:0}
.wfv-inspector-head nav{flex:none;display:flex;gap:.125rem;margin:-.25rem -.375rem 0 0}
.wfv-eyebrow{display:flex;align-items:center;flex-wrap:wrap;gap:.25rem;color:var(--fg2);font-size:.8125rem;font-variant-numeric:tabular-nums}
.wfv-eyebrow .wfv-glyph{width:.875rem;height:.875rem;margin-right:.125rem}
.wfv-inspector h2{margin-top:.125rem}
.wfv-section{padding:.875rem 0 0;margin-top:.875rem;border-top:1px solid var(--line)}
.wfv-inspector-head+.wfv-section{margin-top:0;padding-top:.625rem;border-top:0}
.wfv-section-head{display:flex;align-items:center;justify-content:space-between;min-height:1.5rem;margin-bottom:.25rem}
.wfv-section h3{margin:0;color:var(--fg);font-size:.8125rem;line-height:1.25rem;font-weight:600}
.wfv-rows>div{display:flex;gap:1rem;padding:.25rem 0}
.wfv-rows dt{flex:0 0 6rem;color:var(--fg2);overflow-wrap:anywhere}
.wfv-rows dt[data-alone]{flex:1;color:var(--fg)}
.wfv-rows dd{flex:1;min-width:0;color:var(--fg);overflow-wrap:anywhere}
.wfv-rows small{display:block;color:var(--fg2);font-size:.8125rem}
.wfv .wfv-text{color:var(--fg);white-space:pre-wrap;overflow-wrap:anywhere}
.wfv-code{margin:0;padding:.75rem;border-radius:10px;background:var(--fill);font:.8125rem/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.wfv-ref{display:inline-block;max-width:100%;box-sizing:border-box;line-height:1.25rem;padding:.0625rem .375rem;border-radius:6px;background:var(--fill);box-shadow:inset 0 0 0 1px var(--line);font-size:.8125rem}
.wfv .wfv-note{margin-top:.375rem;color:var(--fg2);font-size:.8125rem}
.wfv-icon,.wfv button.wfv-quiet{display:inline-flex;align-items:center;justify-content:center;gap:.375rem;min-height:1.75rem;border:0;border-radius:8px;background:transparent;color:var(--fg2);font-size:.8125rem;font-weight:500;cursor:pointer}
.wfv button.wfv-icon{min-width:2rem;min-height:2rem;padding:0}
.wfv button.wfv-quiet{padding:0 .5rem;margin-right:-.5rem}
.wfv button.wfv-quiet .wfv-glyph{width:.875rem;height:.875rem}
.wfv button.wfv-icon:disabled{opacity:.35;cursor:default;transform:none}
.wfv-sentence p{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem .375rem;padding-block:.25rem;font-size:1rem}
.wfv-sentence p.wfv-note{padding-top:1rem;font-size:.8125rem}
.wfv-word{color:var(--fg2)}
.wfv-unit{display:inline-flex;flex-wrap:wrap;align-items:center;gap:.25rem .375rem;min-width:0;max-width:100%}
.wfv button.wfv-chip{display:inline-flex;align-items:center;justify-content:flex-start;gap:.375rem;max-width:100%;min-height:2rem;padding:.25rem .625rem;border:0;border-radius:10px;background:var(--bg);color:var(--fg);box-shadow:inset 0 0 0 1px var(--line);font-size:.9375rem;font-weight:500;line-height:1.35;text-align:start;cursor:pointer}
.wfv-chip .wfv-glyph{color:var(--fg2)}
.wfv-chip>span:last-child{min-width:0;overflow-wrap:anywhere}
.wfv button.wfv-chip[aria-pressed=true]{background:var(--fill);box-shadow:inset 0 0 0 1.5px var(--fg)}
.wfv-actions{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}
.wfv[data-header]{flex:none;position:relative;flex-wrap:nowrap}
.wfv .wfv-primary,.wfv button.wfv-secondary{display:inline-flex;align-items:center;justify-content:center;gap:.375rem;box-sizing:border-box;min-height:2.25rem;padding:0 .875rem;border:0;border-radius:10px;background:var(--btn);color:var(--btn-fg);font-size:.875rem;font-weight:600;line-height:1;text-decoration:none;white-space:nowrap;cursor:pointer}
.wfv button.wfv-secondary{background:var(--fill);color:var(--fg)}
.wfv .wfv-hint{color:var(--fg2);font-size:.8125rem}
.wfv-section-copy{text-align:end}
.wfv .wfv-hint:empty{position:absolute}
.wfv[data-header] .wfv-hint:not(:empty){position:absolute;z-index:2;top:calc(100% + .75rem);right:0;width:max-content;max-width:20rem;padding:.5rem .75rem;border-radius:10px;background:var(--bg);color:var(--fg);box-shadow:0 0 0 1px var(--line),0 8px 24px rgba(0,0,0,.14)}
.wfv-use{flex:none;display:grid;gap:.5rem;margin:0 1rem 1.5rem;padding:1rem;border-radius:14px;background:var(--fill)}
.wfv-use p{color:var(--fg2)}
.wfv-use .wfv-actions{margin-top:.375rem}
.wfv button:focus-visible,.wfv a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.wfv[data-compact] .wfv-main{overflow:visible}
.wfv[data-compact] .wfv-bar{display:grid;gap:.5rem;padding:.75rem 1rem;background:var(--bg)}
.wfv[data-compact] .wfv-seg{display:grid;grid-template-columns:repeat(3,1fr)}
.wfv[data-compact] .wfv-seg button{min-height:2.25rem}
.wfv[data-compact] .wfv-stage{padding:.375rem 1rem 1.5rem}
.wfv[data-compact] .wfv-icon{min-width:2.75rem;min-height:2.75rem}
.wfv[data-compact] .wfv-inspector{padding:.75rem 0 0}
.wfv-inspector[data-inline]{padding:.25rem .25rem .25rem}
.wfv-inspector[data-inline] .wfv-inspector-head{align-items:center;padding:0}
.wfv-inspector[data-inline] nav{margin-top:0}
.wfv-inspector[data-inline] .wfv-inspector-head+.wfv-section{padding-top:0}
@media (hover:hover){.wfv-icon:not(:disabled):hover,.wfv button.wfv-quiet:hover{opacity:1;background:var(--fill);color:var(--fg)}.wfv button.wfv-chip:hover{opacity:1;background:var(--fill)}.wfv-seg button:hover{opacity:1;color:var(--fg)}}
`;
