import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { DesignForm } from '../DesignForm.js';
import { DesignFramePreview } from '../designPanelCard.js';
import { designPngArchive, saveDesignFile } from './designDownload.js';
import {
  DESIGN_CODE_EXPORT_FORMATS, DESIGN_RASTER_SCALES, DESIGN_TOKEN_EXPORT_FORMATS, designExportFormatFacts, type DesignRasterScale,
} from '../../artifacts/designExport.js';
import { isDesignFramePreset } from '../../artifacts/designFramePresets.js';
import type { DesignLintChecksV1, DesignLintIssueV1 } from '../../artifacts/designLint.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { rasterizeMountedDesignFrame } from '../../render/mountedDesignRender.js';
import { resolveDesignRenderScene } from '../../render/resolveDesignRenderScene.js';
import type { DesignCanvasEditorProps } from './DesignCanvasEditor.js';
import { DesignMenu } from './DesignMenu.js';
import { DesignSwitch, Segmented, Slider } from './designEffectControls.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { useNearView } from './useFirstSeen.js';
import { designFramePlacements, designFrameViewports, designLayerName, designViewports, type DesignFramePlacement } from './designWorkProjection.js';
import { isDesignNetworkFailure } from '../designMessages.js';
import { say, sayCount } from '../designText.js';

export type DesignEditorExportFormat = typeof DESIGN_CODE_EXPORT_FORMATS[number] | typeof DESIGN_TOKEN_EXPORT_FORMATS[number];
type DesignExportTarget = Readonly<{ frameId: string; viewportId: string; modeId?: string }>;
export type DesignExportIssue = Readonly<{ issue: DesignLintIssueV1; viewportId: string }>;
type ExportScene = Readonly<{
  work: DesignWorkV1;
  rasterMedia?: DesignCanvasEditorProps['rasterMedia'];
  repoTokenModes?: DesignCanvasEditorProps['repoTokenModes'];
}>;

type DesignPreparedExports = ExportScene & Readonly<{
  readCode: DesignCanvasEditorProps['readCode'];
  pdf(target: DesignExportTarget, pages?: readonly DesignExportTarget[]): Promise<Blob>;
  preflight(target: DesignExportTarget, scale?: DesignRasterScale): Promise<{
    issues: readonly DesignExportIssue[];
    checks?: DesignLintChecksV1;
  }>;
  saveImage?(target: DesignExportTarget): Promise<readonly DesignExportIssue[] | void>;
  sendToSocial?(targets: readonly DesignExportTarget[]): Promise<readonly DesignExportIssue[] | void>;
}>;

export type DesignRenderExports = Readonly<{
  prepare(): Promise<DesignPreparedExports>;
  canSaveImage?: boolean;
  canSendToSocial?: boolean;
  /** False where the Machine can't draw these pages: a design filled but not created yet. */
  canExportPdf?: boolean;
}>;

const DESIGN_CHECKS = {
  contrast: say('plugins.design.ui.contrastAa', 'Contrast AA'),
  safeZone: say('plugins.design.ui.safeZone', 'Safe zone'),
  imageResolution: say('plugins.design.ui.imageResolution', 'Image resolution'),
  altText: say('plugins.design.ui.altText', 'ALT text'),
} satisfies Record<keyof DesignLintChecksV1, string>;

const DESIGN_CHECK_KEYS = Object.keys(DESIGN_CHECKS) as Array<keyof DesignLintChecksV1>;

function summarizeChecks(reports: readonly (DesignLintChecksV1 | undefined)[]): DesignLintChecksV1 | undefined {
  const first = reports.find(report => report !== undefined);
  if (!first) return undefined;
  const summary = { ...first };
  for (const check of DESIGN_CHECK_KEYS) {
    if (reports.some(report => report?.[check] === 'issues')) summary[check] = 'issues';
    else if (reports.some(report => report?.[check] !== 'passed')) summary[check] = 'not_checked';
  }
  return summary;
}

const CHECK_STATUS = { passed: say('plugins.design.ui.passed', 'Passed'), issues: say('plugins.design.ui.issues', 'Issues'), not_checked: say('plugins.design.ui.notChecked', 'Not checked') } satisfies Record<DesignLintChecksV1[keyof DesignLintChecksV1], string>;

/** The Design render owner's typed refusal when no connected Machine has managed Chromium (`designRenderActions.ts`). */
const PDF_NEEDS_MACHINE = 'design_pdf_requires_chromium';

type CodeFile = Readonly<{ name: string; hint: string; format: DesignEditorExportFormat; type: string }>;

const CODE_DOWNLOADS: readonly CodeFile[] = ([
  ['html-css', say('plugins.design.ui.standalonePage', 'Standalone page')],
  ['svg', say('plugins.design.ui.vectorImage', 'Vector image')],
  ['css-tokens', say('plugins.design.ui.cssCustomProperties', 'CSS custom properties')],
  ['design-md', say('plugins.design.ui.designNotesAndTokens', 'Design notes and tokens')],
] as const).map(([format, hint]) => {
  const { filename, mimeType } = designExportFormatFacts(format);
  return { name: filename, format, type: mimeType, hint };
});

export const DESIGN_EXPORT_CSS = `
.dce-exportmenu:has(> .dce-xp){padding:0;overflow:hidden}
.dce-xp{height:450px;display:grid;grid-template-columns:232px minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;grid-template-areas:"fm pv" "acts acts";max-height:calc(100vh - 120px)}
.dce-xp > .fm{grid-area:fm;display:flex;flex-direction:column;gap:2px;padding:8px;border-right:1px solid var(--dce-divider)}
.dce-xp > .pv{grid-area:pv;min-width:0;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding:14px 16px}
.dce-xp > .acts,.dce-xacts{display:flex;align-items:center;gap:8px}
.dce-xp > .acts{grid-area:acts;padding:10px 12px;border-top:1px solid var(--dce-divider)}
.dce-xp > .acts .sp,.dce-xacts .sp{flex:1}
.dce-xp > .acts .dim,.dce-xacts .dim{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-xcode{display:flex;flex-direction:column;gap:8px;padding:10px 0 12px}
.dce-xp .dce-xcode{padding:0}
.dce-xp > .pv > .dce-xcode{flex:1 1 0;min-height:0}
.dce-xp .dce-xcode > .dce-code{flex:1;min-height:96px;max-height:none}
.dce-xfmt{display:flex;align-items:flex-start;gap:10px;width:100%;min-height:44px;padding:8px 10px;border-radius:10px;text-align:left;color:var(--dce-text)}
.dce-xfmt:hover,.dce-xfmt[aria-checked=true]{background:var(--dce-row-sel)}
.dce-xfmt .g{width:18px;height:20px;display:grid;place-items:center;color:var(--dce-text2);flex:none}
.dce-xfmt .x{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.dce-xfmt .x b{font-weight:var(--dce-semi)}
.dce-xfmt .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-xfmt .ck{display:grid;height:20px;place-items:center;color:var(--dce-text2);flex:none}
.dce-xr{display:grid;grid-template-columns:minmax(96px,132px) minmax(0,1fr);align-items:center;gap:12px;min-width:0}
.dce-xr > .l{display:flex;flex-direction:column;color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-xr > .l em{font-style:normal;color:var(--dce-text3)}
.dce-xr.tg{grid-template-columns:minmax(0,1fr) auto}
.dce-xr.tg > :last-child{justify-self:end}
.dce-xr .dce-slider{min-width:0}
.dce-xr .dce-seg button{min-width:0;padding:0 6px}
/* Three worded choices size to their words, beside a label of its own width; on a phone they take the whole line. */
.dce-xr.words{grid-template-columns:auto minmax(232px,max-content);justify-content:space-between}
.dce-xr.words .dce-seg button{flex:1 1 auto;padding:0 8px}
.dce-sheet .dce-xr.words{grid-template-columns:minmax(0,1fr);gap:6px}
.dce-xpv{display:flex;flex-direction:column;gap:6px;margin:0}
.dce-xpv .img{display:grid;place-items:center;min-height:120px;padding:8px;border-radius:8px;background:var(--dce-field);overflow:hidden}
.dce-xpv .img img{display:block;max-width:100%;max-height:220px;object-fit:contain}
.dce-xp > .pv > *{flex-shrink:0}
.dce-xp > .pv .dce-xpv .img{min-height:104px}
.dce-xp > .pv .dce-xpv .img img{max-height:104px}
.dce-xpv .tbg{background-color:#fff;background-image:conic-gradient(#e7e5e0 25%,transparent 0 50%,#e7e5e0 0 75%,transparent 0);background-size:16px 16px}
.dce-xstrip{display:flex;gap:8px;padding:8px;border-radius:8px;background:var(--dce-field);overflow-x:auto;scrollbar-width:thin}
.dce-xstrip .fr{flex:none;width:58px;border-radius:4px;overflow:hidden;box-shadow:0 0 0 1px var(--dce-border)}
.dce-xfacts{margin:0;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.dce-xfacts .mono{color:var(--dce-text2)}
.dce-xfacts ul{margin:4px 0 0;padding:0;list-style:none}
.dce-xfacts li .dce-btn{height:auto;min-height:28px;max-width:100%;padding-block:4px;white-space:normal;text-align:start;justify-content:flex-start}
.dce-xfacts li .dce-btn.ghost{margin-inline-start:-10px}
.dce-xnote{display:flex;gap:8px;align-items:flex-start;margin:0;padding:8px 10px;border-radius:8px;background:var(--dce-field);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-xnote > svg{flex:none;margin-top:2px}
.dce-xacts .dce-xnote{flex:1;min-width:0;padding:0;background:none}
.dce-xnote.warn{color:var(--dce-text)}
.dce-xnote.warn > svg{color:var(--happier-plugin-color-orange,#E0890B)}
.dce-xtiles{display:flex;gap:10px;overflow-x:auto;scrollbar-width:thin;padding:2px 2px 4px;margin:-2px}
.dce-xtile{position:relative;flex:none;width:96px;display:flex;flex-direction:column;gap:4px;min-width:0;text-align:left;color:var(--dce-text)}
/* One box for every tile; the whole frame stands inside it, whatever its shape. */
.dce-xtile .fr{display:grid;place-items:center;height:120px;border-radius:6px;overflow:hidden;background:var(--dce-field);box-shadow:0 0 0 1px var(--dce-border)}
.dce-xtile[aria-checked=false] .fr{opacity:.55}
.dce-xtile .cb{position:absolute;top:6px;left:6px;z-index:1;width:18px;height:18px;border-radius:5px;display:grid;place-items:center;background:var(--dce-base);box-shadow:inset 0 0 0 1.5px var(--dce-border);color:transparent}
.dce-xtile[aria-checked=true] .cb{background:var(--dce-accent);box-shadow:none;color:var(--dce-on-accent)}
.dce-xtile .cap{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dce-xtile .cap.size{color:var(--dce-text2)}
.dce-xlist{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2)}
.dce-xlist li{display:flex;gap:8px;align-items:flex-start}
.dce-xlist li svg{flex:none;margin-top:3px;color:var(--dce-text3)}
.dce-xlist b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-xchecks{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;margin-top:auto;padding-top:10px;border-top:1px solid var(--dce-divider);font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-xchecks .h{padding:0;color:var(--dce-text2);font-weight:var(--dce-semi)}
.dce-xchecks .ok{display:inline-flex;gap:4px;align-items:center}
.dce-xchecks .warn{color:var(--dce-text)}
.dce-xchecks .warn::before{content:"";display:inline-block;width:6px;height:6px;margin-right:6px;border-radius:50%;background:var(--happier-plugin-color-orange,#E0890B);vertical-align:middle}
.dce-xerr{display:flex;flex-direction:column;gap:6px;align-items:flex-start;padding:10px 12px;border-radius:8px;background:var(--dce-field)}
.dce-xerr b{font-weight:var(--dce-semi)}
.dce-xerr span{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dce-code .s{color:var(--happier-plugin-color-success,#2F9E62)}
.dce-xcodef{display:flex;gap:6px;min-width:0;font-size:var(--dce-meta-size);color:var(--dce-text3);font-variant-numeric:tabular-nums;white-space:nowrap}
.dce-xcodef>span{flex:none}
.dce-xcodef .mono{color:var(--dce-text2);flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-xcodef .where{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dce-xcodew{margin:0;font-size:var(--dce-meta-size);color:var(--dce-text)}
/* Phone: one tall sheet: choices, the chosen pane, then the actions pinned at the sheet's foot. */
.dce-sheet .dce-xp{height:auto;display:flex;flex-direction:column;flex:1;min-height:0;max-height:none;overflow-y:auto;margin:0 -16px;padding:0 16px}
.dce-sheet .dce-xp > .fm{padding:0 0 8px;border:0}
.dce-sheet .dce-xp .dce-xpv .img img{max-height:220px}
.dce-sheet .dce-xfmt .x b{font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-sheet .dce-xfmt .g svg{width:18px;height:18px}
.dce-sheet .dce-xp .dce-xcode > .dce-code{flex:none;max-height:420px}
.dce-sheet .dce-xp > .pv{flex:none;overflow:visible;padding:4px 0 16px}
/* The sheet scrolls as one, so the code takes its own height and what follows stands under it. */
.dce-sheet .dce-xp > .pv > .dce-xcode{flex:none}
.dce-sheet .dce-xp > .acts{position:sticky;bottom:0;margin:auto -16px 0;padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px));background:var(--dce-float);border-top:1px solid var(--dce-divider)}
.dce-sheet .dce-xp > .acts .dim,.dce-sheet .dce-xp > .acts .sp{display:none}
.dce-sheet .dce-xp > .acts:has(.dce-xnote){flex-wrap:wrap}
.dce-sheet .dce-xp > .acts .dce-xnote{flex:1 0 100%}
.dce-sheet .dce-xp > .acts .dce-btn{flex:1;height:44px;justify-content:center}
.dce-sheet .dce-xp > .acts > :has(> .dce-btn){display:flex;flex:1}
`;

function DownloadMenu({ files, download, tone = 'primary' }: {
  files: readonly CodeFile[];
  tone?: 'primary' | 'secondary';
  download(file: CodeFile): Promise<void>;
}) {
  return (
    <DesignMenu label={say('plugins.design.ui.downloadFiles', 'Download files')} triggerLabel={say('plugins.design.ui.download', 'Download')} triggerClassName={`dce-btn ${tone} sm`} menuClassName="dce-dlmenu" align="end"
      trigger={<><DesignIcon name="drop" size={14} />{say('plugins.design.ui.download', 'Download')}</>}>
      {(close) => files.map(file => (
        <button key={file.name} type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); void download(file); }}>
          <span className="t mono">{file.name}</span>
          <span className="c">{file.hint}</span>
        </button>
      ))}
    </DesignMenu>
  );
}

export function copyDesignText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}

/**
 * Code: one format menu over every `designExport.ts` output, Selection or Frame scope, and the exact file, scope, mode,
 * size and revision it was read at. A failed read leaves the Work as it is and offers Try again in place.
 */
export function DesignCodeSection({ frameId, frameTitle, modeId, modeName, viewportId, viewportSize, nodeId, scopeName, revision, filledWork,
  readCode, copyText = copyDesignText, presentFailure, download, implement, scope, sourceNote, layout }: {
  frameId: string;
  frameTitle?: string;
  modeId?: string;
  modeName?: string;
  viewportId?: string;
  viewportSize?: string;
  nodeId?: string;
  scopeName?: string;
  revision?: DesignCanvasEditorProps['exportRevision'];
  filledWork?: DesignWorkV1;
  readCode: DesignCanvasEditorProps['readCode'];
  copyText?: DesignCanvasEditorProps['copyText'];
  presentFailure?: DesignCanvasEditorProps['presentExportFailure'];
  download?(file: CodeFile): Promise<void>;
  /** The button that hands this frame to a Session. */
  implement?: ReactNode;
  scope?: ReactNode;
  /** What the files are read from, when that is no saved version. */
  sourceNote?: string;
  /** Places the code and its actions; Export puts the actions in its shared footer. */
  layout?(body: ReactNode, actions: ReactNode): ReactNode;
}) {
  const [format, setFormat] = useState<DesignEditorExportFormat>('react-tailwind');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; revision: typeof revision; filledWork: typeof filledWork; code: string | null; failure: string | null }>(
    { key: '', revision, filledWork, code: null, failure: null },
  );
  const [copyFailed, setCopyFailed] = useState(false);
  const facts = designExportFormatFacts(format);
  const key = JSON.stringify([frameId, format, modeId, viewportId, nodeId, attempt]);
  useEffect(() => {
    let live = true;
    readCode(frameId, format, modeId, viewportId, nodeId).then(
      (code) => live && setState({ key, revision, filledWork, code, failure: null }),
      async (error: unknown) => {
        const failure = await presentFailure?.(error)
          ?? (error instanceof Error && error.message ? error.message : say('plugins.design.ui.yourDesignIsUnchanged', 'Your design is unchanged.'));
        if (live) setState({ key, revision, filledWork, code: null, failure });
      },
    );
    return () => {
      live = false;
    };
  }, [frameId, format, modeId, viewportId, nodeId, key, readCode, revision, filledWork, presentFailure]);
  const current = state.key === key && state.revision === revision && state.filledWork === filledWork;
  const code = current ? state.code : null;
  const failure = current ? state.failure : null;
  // Values stand out from the markup around them.
  const lines = useMemo(() => (code ?? '').split(/("[^"\n]*")/u).map((part, index) => index % 2 ? <span key={index} className="s">{part}</span> : part), [code]);
  const copy = async () => {
    if (code === null) return;
    try {
      await copyText(code);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };
  const where = facts.tokens ? say('plugins.design.ui.wholeWorkAllModes', 'Whole design · all modes')
    : [scopeName || frameTitle, modeName, viewportSize].filter(Boolean).join(' · ');
  const body = (
    <>
      <div className="dce-row2">
        <DesignMenu label={say('plugins.design.ui.exportFormats', 'Export formats')} triggerLabel={say('plugins.design.ui.exportFormat', 'Export format')} triggerClassName="dce-f dce-fmtpick" menuClassName="dce-fmtmenu"
          trigger={<><span className="v">{facts.label}</span><DesignIcon name="chevD" size={12} /></>}>
          {(close) => ([[say('plugins.design.ui.frame', 'Frame'), DESIGN_CODE_EXPORT_FORMATS], [say('plugins.design.ui.tokens2', 'Tokens'), DESIGN_TOKEN_EXPORT_FORMATS]] as const).map(([group, formats]) => (
            <div key={group} role="group" aria-label={group}>
              <div className="h" aria-hidden="true">{group}</div>
              {formats.map((value) => {
                const option = designExportFormatFacts(value);
                return (
                  <button key={value} type="button" role="menuitemradio" aria-checked={format === value} data-format={value}
                    className={`dce-mi2${format === value ? ' on' : ''}`}
                    onClick={() => { close(); setCopyFailed(false); setFormat(value); }}>
                    <span className="t">{option.label}</span>
                    <span className="c mono">{option.filename}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </DesignMenu>
        {facts.tokens ? null : scope}
      </div>
      {failure !== null ? (
        <div className="dce-xerr" role="alert">
          <b>{frameTitle ? say('plugins.design.ui.couldntReadFor', 'Couldn’t read {format} for {frame}.', { format: facts.label, frame: frameTitle }) : say('plugins.design.ui.couldntRead', 'Couldn’t read {format}.', { format: facts.label })}</b>
          <span>{failure}</span>
          <button type="button" className="dce-btn secondary sm" onClick={() => setAttempt(value => value + 1)}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button>
        </div>
      ) : <pre className="dce-code" aria-busy={!current}>{lines}</pre>}
      <div className="dce-xcodef" aria-label={say('plugins.design.ui.codeFacts', 'Code facts')}>
        <span className="mono">{facts.filename}</span>
        {where ? <span className="where">· {where}</span> : null}
        {typeof revision === 'number' ? <span>{say('plugins.design.ui.revision2', '· version {revision}', { revision })}</span> : null}
      </div>
      {copyFailed ? <p className="dce-xcodew" role="status">{say('plugins.design.ui.copyWasBlockedSelectThe', 'Copy was blocked. Select the code and copy it.')}</p> : null}
    </>
  );
  const actions = (
    <>
      <span className="dim">{sourceNote ?? say('plugins.design.ui.eachFileIsReadAt', 'Each file comes from this version')}</span>
      <span className="sp" />
      <button type="button" className="dce-btn secondary sm" disabled={code === null} onClick={copy}>{say('plugins.design.ui.copy', 'Copy')}</button>
      {download ? <DownloadMenu files={CODE_DOWNLOADS} download={download} tone={implement ? 'secondary' : 'primary'} /> : null}
      {implement}
    </>
  );
  return layout ? layout(body, actions) : <div className="dce-xcode">{body}<div className="dce-xacts">{actions}</div></div>;
}

type ExportPane = 'Code' | 'Image' | 'Send to Social';
type ImageFormat = 'png' | 'jpeg' | 'pdf';
/** One file of the shown size, every size of this frame, or every frame of the Work. */
type ImageScope = 'size' | 'sizes' | 'frames';
type RasterType = 'image/png' | 'image/jpeg';
type RasterOptions = Readonly<{ scale: DesignRasterScale; type: RasterType; transparent: boolean; quality: number }>;

const PANES: readonly Readonly<{ name: ExportPane; title: string; icon: DesignIconName; detail: string }>[] = [
  { name: 'Code', title: say('plugins.design.ui.code', 'Code'), icon: 'code', detail: say('plugins.design.ui.reactVueSvelteHtmlSvg', 'React, Vue, Svelte, HTML, SVG and tokens') },
  { name: 'Image', title: say('plugins.design.ui.image', 'Image'), icon: 'image', detail: say('plugins.design.ui.pngOrJpegHerePdf', 'PNG or JPEG here · PDF on a Machine') },
  { name: 'Send to Social', title: say('plugins.design.ui.sendToSocial', 'Send to Social'), icon: 'share', detail: say('plugins.design.ui.pngsAndAltTextInto', 'PNGs and alt text into a Social draft') },
];

function fileStem(title: string) {
  return title.trim().toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'design';
}

function byteSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function RasterPreview({ image, transparent }: { image: Blob; transparent: boolean }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    // Studio's page shows data images only; a blob address stays a broken picture there.
    const reader = new FileReader();
    reader.onload = () => setUrl(String(reader.result));
    reader.readAsDataURL(image);
    return () => { reader.onload = null; };
  }, [image]);
  return (
    <div className={`img${transparent ? ' tbg' : ''}`}>
      {url ? <img src={url} alt={say('plugins.design.ui.exportPreview', 'Export preview')} /> : null}
    </div>
  );
}

/** The box each Send to Social tile gives its frame. */
const SOCIAL_TILE = { width: 96, height: 120 } as const;

/** Draws a frame while it is near view in its strip, so scrolling through a large Work keeps only nearby previews mounted. */
function NearFramePreview({ height, ...preview }: ComponentProps<typeof DesignFramePreview>) {
  const { ref, near } = useNearView('.dce-xtiles, .dce-xstrip');
  return <div ref={ref} style={{ height }}>{near ? <DesignFramePreview {...preview} height={height} /> : null}</div>;
}

function ChecksStrip({ checks, run, busy }: { checks?: DesignLintChecksV1; run?: () => void; busy: boolean }) {
  return (
    <div className="dce-xchecks" aria-label={say('plugins.design.ui.designChecks', 'Design checks')}>
      <span className="h">{say('plugins.design.ui.designChecks', 'Design checks')}</span>
      {checks ? (DESIGN_CHECK_KEYS).map(check => (
        <span key={check} className={checks[check] === 'issues' ? 'warn' : 'ok'}>
          {checks[check] === 'passed' ? <DesignIcon name="check" size={12} /> : null}
          {DESIGN_CHECKS[check]}: {CHECK_STATUS[checks[check]]}
        </span>
      )) : null}
      {run ? <button type="button" className="dce-btn ghost sm" disabled={busy} onClick={run}>{checks ? say('plugins.design.ui.checkAgain', 'Check again') : say('plugins.design.ui.runChecks', 'Run checks')}</button> : null}
    </div>
  );
}

/** The Studio header's Export / Code button and the panel it opens. */
export function DesignExportMenu({ disabled, children }: Pick<ComponentProps<typeof DesignMenu>, 'disabled' | 'children'>) {
  return (
    <DesignMenu label={say('plugins.design.ui.export', 'Export')} triggerLabel={say('plugins.design.ui.exportCode', 'Export / Code')} role="dialog" align="end"
      triggerClassName="dce-btn primary" menuClassName="dce-exportmenu" disabled={disabled} canStayOpen={!disabled}
      trigger={<><DesignIcon name="code" />{say('plugins.design.ui.exportCode', 'Export / Code')}</>}>
      {children}
    </DesignMenu>
  );
}

export function DesignExport({ work, placement, modeForFrame, revision, readCode, copyText, presentFailure, rasterMedia, repoTokenModes, resolveAsset, fonts,
  renderExports, nodeId, implement, olderVersion, filledPreview, sourceNote, onIssue, canFixAlt, onFixAlt, onUndo }: {
  work: DesignWorkV1;
  placement: DesignFramePlacement;
  modeForFrame(savedModeId?: string): string | undefined;
  nodeId?: string;
  revision?: DesignCanvasEditorProps['exportRevision'];
  readCode: DesignCanvasEditorProps['readCode'];
  copyText?: DesignCanvasEditorProps['copyText'];
  presentFailure?: DesignCanvasEditorProps['presentExportFailure'];
  rasterMedia?: DesignCanvasEditorProps['rasterMedia'];
  repoTokenModes?: DesignCanvasEditorProps['repoTokenModes'];
  resolveAsset?: DesignCanvasEditorProps['resolveAsset'];
  fonts?: DesignCanvasEditorProps['fonts'];
  renderExports?: DesignRenderExports;
  implement?: ReactNode;
  /** Set while an older version is shown in History. */
  olderVersion?: number;
  filledPreview?: true;
  /** What the export is made from, when that is no saved version. */
  sourceNote?: string;
  onIssue?(item: DesignExportIssue): void;
  canFixAlt?(frameId: string): boolean;
  onFixAlt?(item: DesignExportIssue, alt: string): void;
  onUndo?: DesignCanvasEditorProps['onUndo'];
}) {
  const [pane, setPane] = useState<ExportPane>('Code');
  const [format, setFormat] = useState<ImageFormat>('png');
  const [scale, setScale] = useState<DesignRasterScale>(() => isDesignFramePreset(placement.viewport.id) ? 1 : 2);
  const [quality, setQuality] = useState(90);
  const [transparentChoice, setTransparent] = useState(false);
  const [imageScope, setImageScope] = useState<ImageScope>('size');
  const [codeScope, setCodeScope] = useState<'selection' | 'frame'>('selection');
  const [chosen, setChosen] = useState(() => new Set([placement.key]));
  const [checking, setChecking] = useState(false);
  const [appliedAlt, setAppliedAlt] = useState(false);
  const [fix, setFix] = useState<{ item: DesignExportIssue; alt: string }>();
  const [preview, setPreview] = useState<{ inputs: readonly unknown[]; image?: Blob; failed?: boolean }>();
  const [status, setStatus] = useState<{ work: DesignWorkV1; key: string; message: string; issues?: readonly DesignExportIssue[];
    failed?: boolean; needsMachine?: boolean }>();
  const [preflight, setPreflight] = useState<{ work: DesignWorkV1; key: string; checks: DesignLintChecksV1 }>();
  const { frameId, viewport } = placement;
  const modeOf = (id: string) => modeForFrame(work.frames[id]?.modeId);
  const modeId = modeOf(frameId);
  const pdfAvailable = Boolean(renderExports) && renderExports?.canExportPdf !== false;
  const imageFormat: ImageFormat = format === 'pdf' && !pdfAvailable ? 'png' : format;
  const transparent = imageFormat === 'png' && transparentChoice;
  const type: RasterType = imageFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
  // Only the Social tiles and an all-frames export read every placement of the Work.
  const listsFrames = pane === 'Send to Social' || (pane === 'Image' && imageScope === 'frames');
  const allPlacements = useMemo(() => listsFrames ? work.roots.flatMap(page => designFramePlacements(work, page)
    // Pages made from rows all hold a "Frame 1": there the page's name tells them apart.
    .map(frame => work.roots.length > 1 && work.nodes[page]?.title && frame.title !== work.nodes[page]!.title
      ? { ...frame, title: `${work.nodes[page]!.title} · ${frame.title}` } : frame)) : [], [work, listsFrames]);
  const frameSizes = designFrameViewports(work, frameId);
  const targetOf = (frameId: string, viewportId: string) => ({
    frameId, viewportId, modeId: modeOf(frameId),
  });
  const selected = allPlacements.filter(frame => chosen.has(frame.key));
  const socialTargets = selected.map(frame => targetOf(frame.frameId, frame.viewport.id));
  const exportNodeId = codeScope === 'selection' ? nodeId : undefined;
  const key = pane === 'Send to Social'
    ? JSON.stringify([pane, selected.map(frame => [frame.key, modeOf(frame.frameId)])])
    : JSON.stringify([pane, placement.key, modeId, imageFormat, scale, quality, transparent, imageScope, allPlacements.map(frame => modeOf(frame.frameId))]);
  const current = status?.work === work && status.key === key ? status : undefined;
  const displayedScene = { work, rasterMedia, repoTokenModes };
  // Fill prepares a separate scene for the same preview. A saved export can adopt a new Work while it waits.
  const feedbackWork = (scene: ExportScene) => filledPreview ? work : scene.work;
  async function run(label: string, operation: (scene: ExportScene, prepared?: DesignPreparedExports) =>
    Promise<readonly DesignExportIssue[] | void>, success: string, drawnHere = false) {
    let scene: ExportScene = displayedScene;
    setChecking(true);
    setFix(undefined);
    setStatus({ work, key, message: label });
    try {
      const prepared = await renderExports?.prepare().catch((error: unknown) => {
        // This device draws PNG and JPEG itself, so without the Home they show the canvas, waiting edits included.
        if (drawnHere && error instanceof Error && isDesignNetworkFailure(error.cause)) return undefined;
        throw error;
      });
      scene = prepared ?? displayedScene;
      const result = await operation(scene, prepared);
      setStatus({ work: feedbackWork(scene), key, message: success, issues: result || undefined });
    } catch (error) {
      if (isPluginError(error) && error.code === PDF_NEEDS_MACHINE) {
        setStatus({ work: feedbackWork(scene), key, failed: true, needsMachine: true, message: '' });
        return;
      }
      setStatus({ work: feedbackWork(scene), key, failed: true, message: await presentFailure?.(error)
        ?? (error instanceof Error ? error.message : say('plugins.design.ui.theDesignActionCouldNot', 'The Design action could not be completed.')) });
    } finally {
      setChecking(false);
    }
  }

  function raster(source: ExportScene, id: string, viewportId: string, options: RasterOptions) {
    const frameRevision = source.work.frames[id]?.frameRevision;
    const scene = frameRevision === undefined ? undefined : resolveDesignRenderScene(source.work,
      { ...targetOf(id, viewportId), frameRevision }, undefined, source.repoTokenModes);
    if (!scene?.ok) throw new Error(say('plugins.design.ui.theSelectedFrameIsUnavailable', 'The selected frame is unavailable.'));
    return rasterizeMountedDesignFrame(document, {
      frame: scene.frame, viewport: scene.viewport, tokens: scene.tokens ?? {}, ...source.rasterMedia,
    }, { scale: options.scale, mime: options.type, transparent: options.transparent || undefined,
      quality: options.type === 'image/jpeg' ? options.quality / 100 : undefined });
  }
  const chosenRaster: RasterOptions = { scale, type, transparent, quality };

  const imagePlacements = imageScope === 'frames'
    ? allPlacements.map(frame => ({ frameId: frame.frameId, viewportId: frame.viewport.id, name: `${frame.frameId}-${frame.viewport.id}` }))
    : imageScope === 'sizes'
      ? frameSizes.map(size => ({ frameId, viewportId: size.id, name: size.id }))
      : [{ frameId, viewportId: viewport.id, name: viewport.id }];

  // A single image is shown as the file it saves: preview and Download settle the same encode until an input changes.
  const single = pane === 'Image' && imageFormat !== 'pdf' && imagePlacements.length === 1 ? imagePlacements[0] : undefined;
  const rasterKey = JSON.stringify([single?.frameId, single?.viewportId, modeId, type, scale, quality, transparent]);
  const inputsFor = (source: ExportScene) => [source.work, source.rasterMedia?.assets, source.rasterMedia?.fontFaces, source.repoTokenModes, rasterKey];
  const encodeInputs = inputsFor(displayedScene);
  const isCurrent = (inputs: readonly unknown[]) => encodeInputs.every((input, index) => input === inputs[index]);
  const encoded = useRef<{ inputs: readonly unknown[]; image: Promise<Blob> } | undefined>(undefined);
  function encodeSingle(item: typeof imagePlacements[number], source: ExportScene) {
    const inputs = inputsFor(source);
    const last = encoded.current;
    if (last && inputs.every((input, index) => input === last.inputs[index])) return last.image;
    const image = Promise.resolve().then(() => raster(source, item.frameId, item.viewportId, chosenRaster));
    encoded.current = { inputs, image };
    image.then(
      result => { if (encoded.current?.image === image) setPreview({ inputs, image: result }); },
      () => {
        if (encoded.current?.image !== image) return;
        // A failed encode is not kept, so Download tries again and its result replaces this one.
        encoded.current = undefined;
        setPreview({ inputs, failed: true });
      },
    );
    return image;
  }
  useEffect(() => {
    if (single) encodeSingle(single, displayedScene);
  }, [Boolean(single), ...encodeInputs]); // eslint-disable-line react-hooks/exhaustive-deps -- these name every input `raster` reads
  const shown = single && preview && isCurrent(preview.inputs) ? preview : undefined;

  const imageTargets = pane === 'Image' ? imagePlacements.map(item => targetOf(item.frameId, item.viewportId)) : [];
  const pages = new Map<string, DesignExportTarget>();
  if (imageFormat === 'pdf' && imageScope === 'frames') {
    for (const target of imageTargets) if (!pages.has(target.frameId)) pages.set(target.frameId, target);
  }
  const pdfPages = imageScope === 'frames' ? [...pages.values()] : imageTargets;
  // PDF pages and Composer captures use their scene size. Image downloads use the chosen raster scale.
  const checkTargets = pane === 'Send to Social' ? socialTargets : imageFormat === 'pdf' ? pdfPages : imageTargets;
  const checkScale = pane === 'Image' && imageFormat !== 'pdf' ? scale : 1;
  const checkKey = JSON.stringify([pane, checkTargets, checkScale]);
  const checks = preflight?.work === work && preflight.key === checkKey ? preflight.checks : undefined;
  const stem = fileStem(imageScope === 'frames' ? 'all-frames' : placement.title);
  const outputName = imageFormat === 'pdf' ? `${stem}.pdf`
    : imagePlacements.length > 1 ? `${stem}.zip` : `${stem}.${imageFormat === 'jpeg' ? 'jpg' : 'png'}`;
  const imageCount = imageFormat === 'pdf' ? pdfPages.length : imagePlacements.length;

  function archive(source: ExportScene, items: readonly Readonly<{ frameId: string; viewportId: string; name: string }>[], options: RasterOptions) {
    const ext = options.type === 'image/jpeg' ? 'jpg' : 'png';
    return designPngArchive(items.map(({ frameId, viewportId, name }, index) => ({
      path: `${index + 1}-${name.replace(/[^\w.-]/g, '_')}.${ext}`, png: () => raster(source, frameId, viewportId, options),
    })));
  }

  const downloadImage = () => run(say('plugins.design.ui.preparing', 'Preparing {outputName}…', { outputName }), async (scene, prepared) => {
    let output: Blob;
    if (imageFormat === 'pdf') {
      const [first, ...rest] = pdfPages;
      output = await prepared!.pdf(first!, rest);
    } else if (imagePlacements.length > 1) {
      output = await archive(scene, imagePlacements, chosenRaster);
    } else {
      output = await encodeSingle(imagePlacements[0]!, scene);
    }
    saveDesignFile(outputName, output);
  }, say('plugins.design.ui.downloaded', 'Downloaded {outputName}.', { outputName }), imageFormat !== 'pdf');

  const downloadCode = (file: CodeFile) => run(say('plugins.design.ui.preparing2', 'Preparing {name}…', { name: file.name }), async (_scene, prepared) => {
    const scopedNode = DESIGN_CODE_EXPORT_FORMATS.some(format => format === file.format) ? exportNodeId : undefined;
    const code = await (prepared?.readCode ?? readCode)(frameId, file.format, modeId, viewport.id, scopedNode);
    saveDesignFile(file.name, new Blob([code], { type: file.type }));
  }, say('plugins.design.ui.downloaded2', 'Downloaded {name}.', { name: file.name }));

  const runChecks = renderExports && checkTargets.length ? () => void run(say('plugins.design.ui.checkingFrame', 'Checking frame…'), async (scene, prepared) => {
    setPreflight(undefined);
    const results: Awaited<ReturnType<DesignPreparedExports['preflight']>>[] = [];
    for (const target of checkTargets) results.push(await prepared!.preflight(target, checkScale));
    const summary = summarizeChecks(results.map(result => result.checks));
    if (summary) setPreflight({ work: feedbackWork(scene), key: checkKey, checks: summary });
    return results.flatMap(result => result.issues);
  }, say('plugins.design.ui.checksComplete', 'Checks complete.')) : undefined;

  const socialFile = selected.length === 1
    ? `${fileStem(selected[0]!.title)}.png` : `${fileStem(placement.title)}-${selected.length}-images.zip`;
  const downloadSocialPngs = () => run(say('plugins.design.ui.preparing3', 'Preparing {socialFile}…', { socialFile }), async scene => {
    const png: RasterOptions = { scale: checkScale, type: 'image/png', transparent: false, quality };
    const ordered = selected.map(frame => ({ frameId: frame.frameId, viewportId: frame.viewport.id, name: `${frame.frameId}-${frame.viewport.id}` }));
    saveDesignFile(socialFile, ordered.length === 1
      ? await raster(scene, ordered[0]!.frameId, ordered[0]!.viewportId, png) : await archive(scene, ordered, png));
  }, say('plugins.design.ui.downloaded3', 'Downloaded {socialFile}.', { socialFile }), true);

  const modeName = work.themeModes.find(mode => mode.id === modeId)?.name;
  const nodeName = exportNodeId ? designLayerName(work.frames[frameId]!, exportNodeId) : undefined;
  const downloadLabel = imageFormat === 'pdf' ? say('plugins.design.ui.downloadPdf', 'Download PDF')
    : imagePlacements.length > 1 ? say('plugins.design.ui.downloadZip', 'Download .zip') : say('plugins.design.ui.download2', 'Download {format}', { format: imageFormat.toUpperCase() });

  const statusLine = current && !current.needsMachine ? (
    <div role={current.failed ? 'alert' : 'status'} className="dce-xfacts">
      {current.message}
      {current.issues?.length ? <ul>{current.issues.map(item => {
        const { issue, viewportId } = item;
        const node = work.frames[issue.frameId]?.layerTree.nodes[issue.nodeId];
        const canFix = onFixAlt && canFixAlt?.(issue.frameId) && issue.code === 'missing_alt' && node?.kind === 'element';
        return (
          <li key={JSON.stringify([issue.frameId, viewportId, issue.nodeId, issue.code])}>
            <button type="button" className="dce-btn ghost sm" disabled={!onIssue} onClick={() => onIssue?.(item)}>{issue.message}</button>
            {canFix && fix?.item !== item ? (
              <button type="button" className="dce-btn secondary sm" onClick={() => {
                onIssue?.(item);
                setFix({ item, alt: node.attributes.alt ?? '' });
              }}>{say('plugins.design.ui.editAltText', 'Edit alt text')}</button>
            ) : null}
            {canFix && fix?.item === item ? (
              <DesignForm onSubmit={() => {
                const alt = fix.alt.trim();
                if (!alt) return;
                onFixAlt(item, alt);
                setFix(undefined);
                setAppliedAlt(true);
              }}>
                <label>{say('plugins.design.ui.altText2', 'Alt text')} <input aria-label={say('plugins.design.ui.altText2', 'Alt text')} value={fix.alt} onChange={event => setFix({ item, alt: event.currentTarget.value })} /></label>
                <button type="submit" className="dce-btn primary sm" disabled={!fix.alt.trim()}>{say('plugins.design.ui.applyAltText', 'Apply alt text')}</button>
              </DesignForm>
            ) : null}
          </li>
        );
      })}</ul> : null}
    </div>
  ) : null;

  // Desktop: descriptive choices on the left, the chosen pane on the right, its actions in one footer. A phone sheet stacks them.
  // The section and its choices stay mounted across panes, so the chosen radio keeps focus.
  const paneBody = (body: ReactNode, actions: ReactNode) => (
    <>
      <div className="pv">
        {body}
        {pane !== 'Code' && appliedAlt && onUndo ? <button type="button" className="dce-btn ghost sm" onClick={() => { onUndo(); setAppliedAlt(false); }}>{say('plugins.design.ui.undoEdit', 'Undo edit')}</button> : null}
        {statusLine}
      </div>
      <div className="acts dce-xacts">{actions}</div>
    </>
  );
  const shell = (content: ReactNode) => (
    <section className="dce-xp" aria-busy={checking}>
      <div className="fm" role="radiogroup" aria-label={say('plugins.design.ui.exportTypes', 'Export types')}>
        {PANES.filter(({ name }) => name !== 'Send to Social' || renderExports?.canSendToSocial).map(({ name, title, icon, detail }) => (
          <button key={name} type="button" role="radio" aria-checked={pane === name} aria-label={title} className="dce-xfmt"
            onClick={() => setPane(name)}>
            <span className="g"><DesignIcon name={icon} size={16} /></span>
            <span className="x"><b>{title}</b><span>{name === 'Image' && !pdfAvailable ? 'PNG, JPEG' : detail}</span></span>
            {pane === name ? <span className="ck"><DesignIcon name="check" size={14} /></span> : null}
          </button>
        ))}
      </div>
      {content}
    </section>
  );

  if (pane === 'Code') {
    return shell(
      <DesignCodeSection frameId={frameId} frameTitle={placement.title} revision={revision} filledWork={filledPreview ? work : undefined} viewportId={viewport.id}
        viewportSize={`${viewport.width} × ${viewport.height}`} modeId={modeId} modeName={modeName}
        nodeId={exportNodeId} scopeName={nodeName} readCode={readCode} copyText={copyText} presentFailure={presentFailure} download={downloadCode} implement={implement} sourceNote={sourceNote}
        scope={<Segmented name={say('plugins.design.ui.codeScope', 'Code scope')} value={nodeId ? codeScope : 'frame'} disabled={!nodeId}
          options={[['selection', say('plugins.design.ui.selection', 'Selection')], ['frame', say('plugins.design.ui.frame', 'Frame')]]} onPick={setCodeScope} />}
        layout={(body, actions) => paneBody(<div className="dce-xcode">{body}</div>, actions)} />,
    );
  }

  if (pane === 'Image') {
    const sizeById = new Map([...designViewports(work), viewport, ...allPlacements.map(frame => frame.viewport)].map(size => [size.id, size]));
    const exportSizes = new Set(imagePlacements.map(item => sizeById.get(item.viewportId)).map(size => size && `${size.width * scale} × ${size.height * scale}`));
    const pixels = exportSizes.size === 1 ? ` · ${[...exportSizes][0] ?? `${viewport.width * scale} × ${viewport.height * scale}`}` : ` · ${say('plugins.design.ui.sizes', '{count} sizes', { count: exportSizes.size })}`;
    return shell(paneBody(
      <>
        <div className="dce-xr">
          <span className="l">{say('plugins.design.ui.format', 'Format')}</span>
          <Segmented name={say('plugins.design.ui.imageFormat', 'Image format')} value={imageFormat} onPick={setFormat}
            options={[['png', 'PNG'], ['jpeg', 'JPEG'], ...(pdfAvailable ? [['pdf', 'PDF'] as const] : [])]} />
        </div>
        {imageFormat === 'jpeg' ? (
          <Slider name={say('plugins.design.ui.jpegQuality', 'JPEG quality')} value={quality} min={10} max={100} step={5} unit="%" onCommit={setQuality} />
        ) : null}
        {imageFormat === 'pdf' ? null : (
          <div className="dce-xr">
            <span className="l">{say('plugins.design.ui.scale', 'Scale')}</span>
            <Segmented name={say('plugins.design.ui.imageScale', 'Image scale')} value={String(scale)}
              onPick={value => setScale(current => DESIGN_RASTER_SCALES.find(option => String(option) === value) ?? current)}
              options={DESIGN_RASTER_SCALES.map(option => [String(option), `${option}×`] as const)} />
          </div>
        )}
        <div className="dce-xr tg">
          <span className="l">{say('plugins.design.ui.transparentBackground', 'Transparent background')}{imageFormat === 'png' ? null : <em>{say('plugins.design.ui.pngOnly', 'PNG only')}</em>}</span>
          <DesignSwitch name={say('plugins.design.ui.transparentBackground', 'Transparent background')} on={transparent} disabled={imageFormat !== 'png'}
            onFlip={() => setTransparent(value => !value)} />
        </div>
        <div className="dce-xr words">
          <span className="l">{imageFormat === 'pdf' ? say('plugins.design.ui.pages', 'Pages') : say('plugins.design.ui.frames3', 'Frames')}</span>
          <Segmented name={say('plugins.design.ui.framesToExport', 'Frames to export')} value={imageScope} onPick={setImageScope}
            options={[['size', say('plugins.design.ui.thisSize', 'This size')], ['sizes', say('plugins.design.ui.allSizes', 'All sizes')], ['frames', say('plugins.design.ui.allFrames', 'All frames')]]} />
        </div>
        {imageFormat === 'pdf' ? (
          <>
            {current?.needsMachine ? (
              <p className="dce-xnote warn" role="alert"><DesignIcon name="warn" size={14} />
                <span>{say('plugins.design.ui.noConnectedMachineCanRender', 'No connected Machine can render PDF right now. PNG, JPEG and .zip still work here.')}</span></p>
            ) : (
              <p className="dce-xnote"><DesignIcon name="info" size={14} />
                <span>{say('plugins.design.ui.pdfIsRenderedOnA', 'PDF is rendered on a connected Machine with managed Chromium.')}</span></p>
            )}
            <p className="dce-xfacts" data-export-facts><span className="mono">{outputName}</span>
              {` · ${sayCount(imageCount, ['plugins.design.ui.1Page', '1 page'], ['plugins.design.ui.pages2', '{count} pages'])}`}</p>
          </>
        ) : (
          <figure className="dce-xpv">
            {imagePlacements.length > 1 ? (
              <div className={`dce-xstrip${transparent ? ' tbg' : ''}`} aria-label={say('plugins.design.ui.imagesInThisExport', 'Images in this export')}>
                {imagePlacements.map(item => {
                  const size = sizeById.get(item.viewportId);
                  return (
                    <span key={item.name} className="fr">
                      <NearFramePreview work={work} frameId={item.frameId} viewportId={item.viewportId} modeId={modeOf(item.frameId) ?? null}
                        height={size ? Math.round(58 * size.height / Math.max(1, size.width)) : 58}
                        {...(resolveAsset ? { resolveAsset } : {})} {...(fonts ? { fonts } : {})} />
                    </span>
                  );
                })}
              </div>
            ) : shown?.image ? <RasterPreview image={shown.image} transparent={transparent} />
              : <div className={`img${transparent ? ' tbg' : ''}`} aria-busy={!shown}>
                {shown?.failed ? <span className="dce-xfacts">{say('plugins.design.ui.previewUnavailable', 'Preview unavailable')}</span> : null}</div>}
            <figcaption className="dce-xfacts" data-export-facts>
              <span className="mono">{outputName}</span>
              {` · ${sayCount(imageCount, ['plugins.design.ui.1Image', '1 image'], ['plugins.design.ui.images', '{count} images'])}${pixels}`}
              {shown?.image ? ` · ${byteSize(shown.image.size)}` : ''}
            </figcaption>
          </figure>
        )}
        <ChecksStrip checks={checks} run={runChecks} busy={checking} />
      </>,
      <>
        <span className="dim">{sourceNote ?? (olderVersion === undefined ? say('plugins.design.ui.currentRevision', 'Current version')
          : say('plugins.design.ui.version', 'Version {version}', { version: olderVersion }))}</span>
        <span className="sp" />
        {renderExports?.canSaveImage ? <button type="button" className="dce-btn secondary sm" disabled={checking}
          onClick={() => void run(say('plugins.design.ui.savingImage', 'Saving image…'), (_scene, prepared) => prepared!.saveImage!(targetOf(frameId, viewport.id)), say('plugins.design.ui.imageSavedToArtifacts', 'Image saved to Artifacts.'))}>{say('plugins.design.ui.saveAsImage', 'Save as image')}</button> : null}
        <button type="button" className="dce-btn primary sm" disabled={checking} onClick={() => void downloadImage()}>
          <DesignIcon name="drop" size={14} />{downloadLabel}
        </button>
      </>,
    ));
  }

  const sizesOf = new Map<string, number>();
  for (const frame of allPlacements) sizesOf.set(frame.frameId, (sizesOf.get(frame.frameId) ?? 0) + 1);
  const chosenSizes = [...new Map(selected.map(frame => [frame.viewport.id, frame.viewport])).values()];
  const sizeFacts = chosenSizes.length === 1 ? ` · ${chosenSizes[0]!.name} · ${chosenSizes[0]!.width} × ${chosenSizes[0]!.height}`
    : chosenSizes.length > 1 ? ` · ${say('plugins.design.ui.sizes', '{count} sizes', { count: chosenSizes.length })}` : '';
  return shell(paneBody(
    <>
      <div className="dce-xtiles" role="group" aria-label={say('plugins.design.ui.framesToAttach', 'Frames to attach')}>
        {allPlacements.map(frame => {
          const on = chosen.has(frame.key);
          const drawn = Math.min(SOCIAL_TILE.width / Math.max(1, frame.viewport.width), SOCIAL_TILE.height / Math.max(1, frame.viewport.height));
          return (
            <button key={frame.key} type="button" role="checkbox" aria-checked={on} className="dce-xtile" data-export-placement={frame.key}
              aria-label={`${frame.title} · ${frame.viewport.name}`}
              onClick={() => setChosen(current => {
                const next = new Set(current);
                if (on) next.delete(frame.key);
                else next.add(frame.key);
                return next;
              })}>
              <span className="cb" aria-hidden="true"><DesignIcon name="check" size={12} /></span>
              <span className="fr">
                <span className="pg" style={{ display: 'block', width: Math.round(frame.viewport.width * drawn) }}>
                  <NearFramePreview work={work} frameId={frame.frameId} viewportId={frame.viewport.id} modeId={modeOf(frame.frameId) ?? null}
                    height={Math.round(frame.viewport.height * drawn)}
                    {...(resolveAsset ? { resolveAsset } : {})} {...(fonts ? { fonts } : {})} />
                </span>
              </span>
              {/* A frame drawn at several sizes is told apart by its size, so that leads. */}
              {(sizesOf.get(frame.frameId) ?? 0) > 1 ? <span className="cap size">{frame.viewport.name}</span> : null}
              <span className="cap">{frame.title}</span>
            </button>
          );
        })}
      </div>
      <ul className="dce-xlist" aria-label={say('plugins.design.ui.socialDraftFacts', 'Social draft facts')}>
        <li><DesignIcon name="image" size={14} /><span><b>{selected.length} {selected.length === 1 ? 'PNG' : 'PNGs'}</b>{sizeFacts}</span></li>
        <li><DesignIcon name="text" size={14} /><span>{say('plugins.design.ui.altTextDraftedFromEach', 'Alt text drafted from each frame’s text')}</span></li>
        <li><DesignIcon name="info" size={14} /><span>{say('plugins.design.ui.opensADraftInSocial', 'Opens a draft in Social. Nothing posts until you press Post.')}</span></li>
      </ul>
      <ChecksStrip checks={checks} run={runChecks} busy={checking} />
    </>,
    <>
      <p className="dce-xnote"><DesignIcon name="info" size={14} />
        <span>{say('plugins.design.ui.socialImagesNeedAMachine', 'Images for Social are made on a connected Machine. Downloading PNGs works here.')}</span></p>
      <button type="button" className="dce-btn secondary sm" title={say('plugins.design.ui.pngsKeepTheWorksFrame', 'PNGs keep the design’s frame order')} aria-label={say('plugins.design.ui.downloadPngs', 'Download PNGs')} disabled={checking || !selected.length}
        onClick={() => void downloadSocialPngs()}><DesignIcon name="drop" size={14} />{say('plugins.design.ui.downloadPngs', 'Download PNGs')}</button>
      <button type="button" className="dce-btn primary sm" disabled={checking || !selected.length}
        onClick={() => void run(say('plugins.design.ui.preparingSocialAttachments', 'Preparing Social attachments…'),
          (_scene, prepared) => prepared!.sendToSocial!(socialTargets),
          say('plugins.design.ui.imagesReadyInSocial', 'Images ready in Social.'))}>{say('plugins.design.ui.openInSocialComposer', 'Open in Social Composer')}</button>
    </>,
  ));
}
