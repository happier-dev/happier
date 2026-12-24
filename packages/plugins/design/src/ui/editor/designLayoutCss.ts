/**
 * Styles of the Inspector's arrange, image, vector and lock controls, on the editor's own roles (`--dce-*`), so they
 * follow the app's appearance with the rest of the Studio.
 */
export const DESIGN_LAYOUT_CSS = `
.dce-albar{display:flex;align-items:center;margin:0 16px 8px;padding:4px;border-radius:var(--dce-control-r);background:var(--dce-field)}
.dce-albar button{flex:1;height:30px;display:grid;place-items:center;border-radius:calc(var(--dce-control-r) - 2px);color:var(--dce-text)}
.dce-albar button:hover:not(:disabled){background:var(--dce-row-sel)}
.dce-albar button:disabled{color:var(--dce-text3);opacity:var(--dce-seg-disabled);cursor:default}
.dce-albar .dv{width:1px;height:16px;margin:0 2px;background:var(--dce-divider)}
.dce-alnote{display:flex;align-items:flex-start;gap:8px;margin:0;padding:0 16px 10px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-alnote svg{flex:none;margin-top:2px}
.dce-alpad{display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);flex:none;width:56px;height:34px;padding:2px 4px;border-radius:var(--dce-seg-c-r);background:var(--dce-field)}
.dce-alpad button{display:grid;place-items:center;border-radius:3px}
.dce-alpad button i{width:3px;height:3px;border-radius:2px;background:var(--dce-text3);transition:transform 120ms var(--dce-ease)}
.dce-alpad button:hover:not(:disabled) i{transform:scale(1.4)}
.dce-alpad button.on i{width:10px;height:3px;background:var(--dce-text)}
.dce-alpad button:disabled{cursor:default}
.dce-row2:has(> .dce-alpad){align-items:center}
.dce-focal{position:relative;width:100%;max-height:200px;border-radius:8px;overflow:hidden;background:var(--dce-field)}
.dce-focal img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block}
.dce-focal .crop{position:absolute;box-shadow:0 0 0 999px rgba(0,0,0,.32);outline:1px solid rgba(255,255,255,.7);pointer-events:none;transition:left 240ms var(--dce-ease),top 240ms var(--dce-ease),width 240ms var(--dce-ease),height 240ms var(--dce-ease)}
.dce-focal .grid{position:absolute;inset:0;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr)}
.dce-focal .grid button{display:grid;place-items:center}
.dce-focal .grid button i{width:10px;height:10px;border-radius:5px;background:rgba(255,255,255,.55);box-shadow:0 0 0 1px rgba(0,0,0,.25);transition:transform 160ms var(--dce-ease),background-color 160ms}
.dce-focal .grid button:hover:not(:disabled) i{transform:scale(1.25);background:rgba(255,255,255,.85)}
.dce-focal .grid button.on i{width:16px;height:16px;border-radius:8px;background:#fff;box-shadow:0 0 0 2px rgba(0,0,0,.55),0 2px 6px rgba(0,0,0,.35)}
.dce-focal .grid button:disabled{cursor:default}
.dce-fcap{display:flex;align-items:flex-start;gap:6px;margin:0;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-sec progress{display:block;width:100%;height:4px;margin:0 0 6px;border:0;border-radius:2px;overflow:hidden;appearance:none;background:var(--dce-row-sel)}
.dce-sec progress::-webkit-progress-bar{background:var(--dce-row-sel)}
.dce-sec progress::-webkit-progress-value{background:var(--dce-text)}
.dce-sec progress::-moz-progress-bar{background:var(--dce-text)}
.dce-fcap svg{flex:none;margin-top:2px}
.dce-fcap b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-vstroke{display:flex;align-items:center;gap:8px}
.dce-vstroke > .dce-fpick{flex:1;min-width:0}
.dce-vdash{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.dce-vdash label{display:flex;flex-direction:column;gap:4px;min-width:0}
.dce-vdash label > span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dce-under{padding:0 16px 8px}
.dce-lockpill{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:11px;background:var(--dce-field);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-medium);color:var(--dce-text2)}
.dce-lockpill .ln{margin-left:2px;color:var(--dce-text);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--dce-text) 30%,transparent);text-underline-offset:2px}
.dce-locked{display:contents}
.dce-locked .dce-sec:not(.dce-lockable){opacity:.45;filter:saturate(.4);transition:opacity 180ms var(--dce-ease)}
.dce-mixed{display:grid;grid-template-columns:1fr 1fr;gap:8px}
@media (prefers-reduced-motion: reduce){.dce-focal .crop,.dce-focal .grid button i,.dce-alpad button i{transition:none}}
`;
