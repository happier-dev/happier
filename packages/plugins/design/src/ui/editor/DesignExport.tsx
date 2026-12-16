import { useEffect, useState } from 'react';
import { DesignForm } from '../DesignForm.js';
import { designPngArchive, saveDesignFile } from './designDownload.js';
import { DESIGN_CODE_EXPORT_FORMATS, DESIGN_RASTER_SCALES, DESIGN_TOKEN_EXPORT_FORMATS, type DesignRasterScale } from '../../artifacts/designExport.js';
import type { DesignLintChecksV1, DesignLintIssueV1 } from '../../artifacts/designLint.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { rasterizeMountedDesignFrame } from '../../render/mountedDesignRender.js';
import { resolveDesignRenderScene } from '../../render/resolveDesignRenderScene.js';
import type { DesignCanvasEditorProps } from './DesignCanvasEditor.js';
import { DesignMenu } from './DesignMenu.js';
import { DesignIcon } from './designIcons.js';
import { designFramePlacements, designViewports, type DesignFramePlacement } from './designWorkProjection.js';

export type DesignEditorExportFormat = typeof DESIGN_CODE_EXPORT_FORMATS[number] | typeof DESIGN_TOKEN_EXPORT_FORMATS[number];
type DesignExportTarget = Readonly<{ frameId: string; frameRevision: number; viewportId: string; modeId?: string }>;
export type DesignExportIssue = Readonly<{ issue: DesignLintIssueV1; viewportId: string }>;
export type DesignRenderExports = Readonly<{
  pdf(target: DesignExportTarget, pages?: readonly DesignExportTarget[]): Promise<Blob>;
  preflight(target: DesignExportTarget, scale?: DesignRasterScale): Promise<{
    issues: readonly DesignExportIssue[];
    checks?: DesignLintChecksV1;
  }>;
  saveImage?(target: DesignExportTarget): Promise<readonly DesignExportIssue[] | void>;
  sendToSocial?(targets: readonly DesignExportTarget[]): Promise<readonly DesignExportIssue[] | void>;
}>;

const DESIGN_CHECKS = {
  contrast: 'Contrast AA',
  safeZone: 'Safe zone',
  imageResolution: 'Image resolution',
  altText: 'ALT text',
} satisfies Record<keyof DesignLintChecksV1, string>;

const CHECK_STATUS = { passed: 'Passed', issues: 'Issues', not_checked: 'Not checked' } satisfies Record<DesignLintChecksV1[keyof DesignLintChecksV1], string>;

type DownloadFile = Readonly<{ name: string; hint: string } & (
  | { format: DesignEditorExportFormat; type: string }
  | { type: 'image/png' | 'image/jpeg'; transparent?: boolean }
  | { type: 'application/zip'; scope: 'frame' | 'work' }
  | { type: 'application/pdf'; scope: 'frame' | 'work' }
)>;

const DESIGN_DOWNLOADS: readonly DownloadFile[] = [
  { name: 'design.html', format: 'html-css', type: 'text/html', hint: 'Standalone page' },
  { name: 'design.svg', format: 'svg', type: 'image/svg+xml', hint: 'Vector image' },
  { name: 'tokens.css', format: 'css-tokens', type: 'text/css', hint: 'CSS custom properties' },
  { name: 'DESIGN.md', format: 'design-md', type: 'text/markdown', hint: 'Design notes and tokens' },
  { name: 'frame.png', type: 'image/png', hint: 'PNG image' },
  { name: 'frame.jpg', type: 'image/jpeg', hint: 'JPEG image' },
  { name: 'frame-transparent.png', type: 'image/png', hint: 'PNG without the frame background', transparent: true },
  { name: 'frame.zip', type: 'application/zip', scope: 'frame', hint: 'Current frame at each available viewport' },
  { name: 'all-frames.zip', type: 'application/zip', scope: 'work', hint: 'All frames across this design as PNGs' },
  { name: 'frame.pdf', type: 'application/pdf', scope: 'frame', hint: 'Current frame on a connected Machine' },
  { name: 'all-frames.pdf', type: 'application/pdf', scope: 'work', hint: 'One page per frame on a connected Machine' },
];

function DownloadMenu({ files, download }: {
  files: readonly DownloadFile[];
  download(file: DownloadFile): Promise<void>;
}) {
  return (
    <DesignMenu label="Download files" triggerLabel="Download" triggerClassName="dce-btn secondary sm" menuClassName="dce-dlmenu" align="end"
      trigger={<><DesignIcon name="drop" size={14} />Download</>}>
      {(close) => files.map(file => (
        <button key={file.name} type="button" role="menuitem" className="dce-mi2" onClick={() => { close(); void download(file); }}>
          <span className="t mono">{file.name}</span>
          <span className="c">{file.hint}</span>
        </button>
      ))}
    </DesignMenu>
  );
}

export function DesignCodeSection({ frameId, modeId, viewportId, nodeId, revision, readCode, presentFailure, download }: {
  frameId: string;
  modeId?: string;
  viewportId?: string;
  nodeId?: string;
  revision?: DesignCanvasEditorProps['exportRevision'];
  readCode: DesignCanvasEditorProps['readCode'];
  presentFailure?: DesignCanvasEditorProps['presentExportFailure'];
  download?(file: DownloadFile): Promise<void>;
}) {
  const [format, setFormat] = useState<DesignEditorExportFormat>('react-tailwind');
  const [state, setState] = useState<{ key: string; revision: typeof revision; code: string | null; failure: string | null }>(
    { key: '', revision, code: null, failure: null },
  );
  const [copyFailed, setCopyFailed] = useState(false);
  const key = JSON.stringify([frameId, format, modeId, viewportId, nodeId]);
  useEffect(() => {
    let live = true;
    readCode(frameId, format, modeId, viewportId, nodeId).then(
      (code) => live && setState({ key, revision, code, failure: null }),
      async (error: unknown) => {
        const failure = await presentFailure?.(error) ?? (error instanceof Error ? error.message : 'The export could not be generated.');
        if (live) setState({ key, revision, code: null, failure });
      },
    );
    return () => {
      live = false;
    };
  }, [frameId, format, modeId, viewportId, nodeId, key, readCode, revision, presentFailure]);
  const current = state.key === key && state.revision === revision;
  const code = current ? state.code : null;
  const copy = async () => {
    if (code === null) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };
  return (
    <section className="dce-sec">
      <div className="dce-row2">
        <DesignMenu label="Export formats" triggerLabel="Export format" triggerClassName="dce-f dce-fmtpick" menuClassName="dce-fmtmenu"
          trigger={<><span className="v">{format}</span><DesignIcon name="chevD" size={12} /></>}>
          {(close) => ([['Frame', DESIGN_CODE_EXPORT_FORMATS], ['Tokens', DESIGN_TOKEN_EXPORT_FORMATS]] as const).map(([group, formats]) => (
            <div key={group} role="group" aria-label={group}>
              <div className="h" aria-hidden="true">{group}</div>
              {formats.map((value) => (
                <button key={value} type="button" role="menuitemradio" aria-checked={format === value} className={`dce-mi2${format === value ? ' on' : ''}`}
                  onClick={() => { close(); setCopyFailed(false); setFormat(value); }}>{value}</button>
              ))}
            </div>
          ))}
        </DesignMenu>
        <button type="button" className="dce-btn secondary sm" disabled={code === null} onClick={copy}>Copy</button>
        {download ? <DownloadMenu files={DESIGN_DOWNLOADS.filter(file => 'format' in file)} download={download} /> : null}
      </div>
        {copyFailed && <p role="status">Clipboard access failed. Select and copy the code below.</p>}
      {current && state.failure
        ? <p role="alert">{state.failure}</p>
        : <pre className="dce-code" aria-busy={state.key !== key}>{code ?? ''}</pre>}
    </section>
  );
}


function RasterPreview({ image, width, height }: { image: Blob; width: number; height: number }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return (
    <figure>
      {url ? <img src={url} alt="Export preview" style={{ display: 'block', maxWidth: '100%', maxHeight: '30vh', objectFit: 'contain' }} /> : null}
      <figcaption>{width} × {height} px · {image.size} bytes</figcaption>
    </figure>
  );
}

type ExportPane = 'Code' | 'Image' | 'Send to Social';


export function DesignExport({ work, placement, modeId, revision, readCode, presentFailure, rasterMedia, repoTokenModes,
  renderExports, nodeId, onIssue, canFixAlt, onFixAlt, onUndo }: {
  work: DesignWorkV1;
  placement: DesignFramePlacement;
  modeId?: string;
  nodeId?: string;
  revision?: DesignCanvasEditorProps['exportRevision'];
  readCode: DesignCanvasEditorProps['readCode'];
  presentFailure?: DesignCanvasEditorProps['presentExportFailure'];
  rasterMedia?: DesignCanvasEditorProps['rasterMedia'];
  repoTokenModes?: DesignCanvasEditorProps['repoTokenModes'];
  renderExports?: DesignRenderExports;
  onIssue(item: DesignExportIssue): void;
  canFixAlt?(frameId: string): boolean;
  onFixAlt?(item: DesignExportIssue, alt: string): void;
  onUndo?: DesignCanvasEditorProps['onUndo'];
}) {
  const [pane, setPane] = useState<ExportPane>('Code');
  const [scale, setScale] = useState<DesignRasterScale>(2);
  const [quality, setQuality] = useState(92);
  const [scope, setScope] = useState<'selection' | 'frame'>('selection');
  const [chosen, setChosen] = useState(() => new Set([placement.key]));
  const [checking, setChecking] = useState(false);
  const [appliedAlt, setAppliedAlt] = useState(false);
  const [fix, setFix] = useState<{ item: DesignExportIssue; alt: string }>();
  const [preview, setPreview] = useState<{ work: DesignWorkV1; key: string; image: Blob }>();
  const [status, setStatus] = useState<{ work: DesignWorkV1; key: string; message: string; issues?: readonly DesignExportIssue[]; failed?: boolean }>();
  const [preflight, setPreflight] = useState<{ work: DesignWorkV1; key: string; checks: DesignLintChecksV1 }>();
  const checkKey = JSON.stringify([placement.key, modeId, scale]);
  const checks = preflight?.work === work && preflight.key === checkKey ? preflight.checks : undefined;
  const { frameId, viewport } = placement;
  const targetOf = (frameId: string, viewportId: string) => ({
    frameId, frameRevision: work.frames[frameId]!.frameRevision, viewportId, modeId,
  });
  const targets = pane === 'Send to Social'
    ? work.roots.flatMap(page => designFramePlacements(work, page)) : [];
  const selected = targets.filter(frame => chosen.has(frame.key));
  const key = pane === 'Send to Social'
    ? JSON.stringify([pane, modeId, [...chosen]]) : JSON.stringify([pane, placement.key, modeId, scale, quality]);
  const current = status?.work === work && status.key === key ? status : undefined;
  async function run(label: string, operation: () => Promise<readonly DesignExportIssue[] | void>, success: string) {
    setChecking(true);
    setFix(undefined);
    setStatus({ work, key, message: label });
    try {
      const result = await operation();
      const issues = result || undefined;
      setStatus({ work, key, message: success, issues, failed: issues?.some(({ issue }) => issue.severity === 'error') });
    } catch (error) {
      setStatus({ work, key, failed: true, message: await presentFailure?.(error) ?? (error instanceof Error ? error.message : 'The Design action could not be completed.') });
    } finally {
      setChecking(false);
    }
  }

  function previewImage(mime: 'image/png' | 'image/jpeg', transparent?: boolean) {
    void run('Preparing preview…', async () => {
      setPreview(undefined);
      setPreview({ work, key, image: await raster(frameId, viewport.id, mime, transparent) });
    }, 'Preview ready.');
  }

  function raster(id: string, viewportId: string, mime: 'image/png' | 'image/jpeg', transparent?: boolean) {
    const scene = resolveDesignRenderScene(work, targetOf(id, viewportId), undefined, repoTokenModes);
    if (!scene.ok) throw new Error('The selected frame is unavailable.');
    return rasterizeMountedDesignFrame(document, {
      frame: scene.frame, viewport: scene.viewport, tokens: scene.tokens ?? {}, ...rasterMedia,
    }, { scale, mime, transparent, quality: mime === 'image/jpeg' ? quality / 100 : undefined });
  }

  async function archive(allFrames: boolean) {
    const fixed = work.frames[frameId]!.viewportId;
    const placements = allFrames
      ? work.roots.flatMap(page => designFramePlacements(work, page)).map((frame, index) => {
        const name = `${frame.frameId}-${frame.viewport.id}`.replace(/[^\w.-]/g, '_');
        return { frameId: frame.frameId, viewportId: frame.viewport.id, path: `${index + 1}-${name}.png` };
      })
      : designViewports(work).filter(viewport => !fixed || viewport.id === fixed)
        .map(viewport => ({ frameId, viewportId: viewport.id, path: `${viewport.id}.png` }));
    return designPngArchive(placements.map(({ frameId, viewportId, path }) => ({
      path, png: () => raster(frameId, viewportId, 'image/png'),
    })));
  }

  const download = (file: DownloadFile) => run(`Preparing ${file.name}…`, async () => {
    let output: Blob;
    if ('format' in file) {
      output = new Blob([await readCode(frameId, file.format, modeId, viewport.id)], { type: file.type });
    } else if (file.type === 'application/pdf') {
      if (!renderExports) throw new Error('Choose a connected Machine with managed Chromium to export PDF.');
      const pages = new Map<string, DesignExportTarget>();
      if (file.scope === 'work') {
        for (const page of work.roots) {
          for (const frame of designFramePlacements(work, page)) {
            if (!pages.has(frame.frameId)) pages.set(frame.frameId, targetOf(frame.frameId, frame.viewport.id));
          }
        }
      }
      const [first, ...rest] = pages.values();
      output = await renderExports.pdf(first ?? targetOf(frameId, viewport.id), rest);
    } else if (file.type === 'application/zip') {
      output = await archive(file.scope === 'work');
    } else {
      output = await raster(frameId, viewport.id, file.type, file.transparent);
    }
    saveDesignFile(file.name, output);
  }, `Downloaded ${file.name}.`);

  return (
    <section className="dce-sec" aria-busy={checking}>
      <div className="dce-seg" role="group" aria-label="Export types">
        {(['Code', 'Image', ...(renderExports?.sendToSocial ? ['Send to Social'] : [])] as ExportPane[]).map(name => (
          <button key={name} type="button" aria-pressed={pane === name} className={pane === name ? 'on' : ''}
            onClick={() => setPane(name)}>{name}</button>
        ))}
      </div>
      {pane === 'Code' ? (
        <>
          {nodeId ? (
            <div className="dce-seg" role="group" aria-label="Code scope">
              <button type="button" aria-pressed={scope === 'selection'} onClick={() => setScope('selection')}>Selection</button>
              <button type="button" aria-pressed={scope === 'frame'} onClick={() => setScope('frame')}>Frame</button>
            </div>
          ) : null}
          <DesignCodeSection frameId={frameId} revision={revision} viewportId={viewport.id} modeId={modeId}
            nodeId={scope === 'selection' ? nodeId : undefined} readCode={readCode} presentFailure={presentFailure} download={download} />
        </>
      ) : pane === 'Image' ? (
        <>
          <div className="dce-seg" role="group" aria-label="Image scale">
            {DESIGN_RASTER_SCALES.map(value => (
              <button type="button" key={value} aria-pressed={scale === value} onClick={() => setScale(value)}>{value}×</button>
            ))}
          </div>
          <label>JPEG quality {quality}% <input aria-label="JPEG quality" type="range" min={0} max={100} value={quality}
            onChange={event => setQuality(event.currentTarget.valueAsNumber)} /></label>
          <div className="dce-row2 wrap">
            <button type="button" className="dce-btn secondary sm" disabled={checking} onClick={() => previewImage('image/png')}>Preview PNG</button>
            <button type="button" className="dce-btn secondary sm" disabled={checking} onClick={() => previewImage('image/jpeg')}>Preview JPEG</button>
            <button type="button" className="dce-btn secondary sm" disabled={checking} onClick={() => previewImage('image/png', true)}>Preview transparent PNG</button>
          </div>
          <div className="dce-row2 wrap">
          <DownloadMenu files={DESIGN_DOWNLOADS.filter(file => !('format' in file) && (file.type !== 'application/pdf' || renderExports))} download={download} />
          {renderExports?.saveImage ? <button type="button" className="dce-btn secondary sm" disabled={checking}
            onClick={() => void run('Saving image…', () => renderExports.saveImage!(targetOf(frameId, viewport.id)), 'Image saved to Artifacts.')}>Save as image</button> : null}
          {renderExports ? <button type="button" className="dce-btn secondary sm" disabled={checking}
            onClick={() => void run('Checking frame…', async () => {
              setPreflight(undefined);
              const result = await renderExports.preflight(targetOf(frameId, viewport.id), scale);
              if (result.checks) setPreflight({ work, key: checkKey, checks: result.checks });
              return result.issues;
            }, 'Preflight complete.')}>Preflight</button> : null}
          </div>
        </>
      ) : (
        <>
          <fieldset>
            <legend>Frames to attach</legend>
            {targets.map(frame => (
              <label key={frame.key}>
                <input type="checkbox" data-export-placement={frame.key} checked={chosen.has(frame.key)} onChange={event => {
                  const checked = event.currentTarget.checked;
                  setChosen(current => {
                    const next = new Set(current);
                    if (checked) next.add(frame.key);
                    else next.delete(frame.key);
                    return next;
                  });
                }} />
                {frame.title} · {frame.viewport.name} · {frame.viewport.width} × {frame.viewport.height}
              </label>
            ))}
          </fieldset>
          <button type="button" className="dce-btn primary" disabled={checking || !selected.length}
            onClick={() => void run('Preparing Social attachments…',
              () => renderExports!.sendToSocial!(selected.map(frame => targetOf(frame.frameId, frame.viewport.id))),
              'Images ready in Social.')}>Open Composer</button>
        </>
      )}
      {pane !== 'Code' && checks ? (
        <section aria-label="Design checks">
          <small>Current frame · {scale}×</small>
          <ul>{(Object.keys(DESIGN_CHECKS) as Array<keyof DesignLintChecksV1>).map(check => (
            <li key={check}>{DESIGN_CHECKS[check]}: {CHECK_STATUS[checks[check]]}</li>
          ))}</ul>
        </section>
      ) : null}
      {pane !== 'Code' && appliedAlt && onUndo ? <button type="button" className="dce-btn ghost sm" onClick={() => { onUndo(); setAppliedAlt(false); }}>Undo edit</button> : null}
      {current ? <div role={current.failed ? 'alert' : 'status'}>
        {current.failed && current.issues?.length ? null : current.message}
        {pane === 'Image' && preview?.work === work && preview.key === key
          ? <RasterPreview image={preview.image} width={viewport.width * scale} height={viewport.height * scale} /> : null}
        {current.issues?.length ? <ul>{current.issues.map(item => {
          const { issue, viewportId } = item;
          const node = work.frames[issue.frameId]?.layerTree.nodes[issue.nodeId];
          const canFix = onFixAlt && canFixAlt?.(issue.frameId) && issue.code === 'missing_alt' && node?.kind === 'element';
          return (
            <li key={JSON.stringify([issue.frameId, viewportId, issue.nodeId, issue.code])}>
              <button type="button" className="dce-btn ghost sm" onClick={() => onIssue(item)}>{issue.message}</button>
              {canFix && fix?.item !== item ? (
                <button type="button" className="dce-btn secondary sm" onClick={() => {
                  onIssue(item);
                  setFix({ item, alt: node.attributes.alt ?? '' });
                }}>Edit alt text</button>
              ) : null}
              {canFix && fix?.item === item ? (
                <DesignForm onSubmit={() => {
                  const alt = fix.alt.trim();
                  if (!alt) return;
                  onFixAlt(item, alt);
                  setFix(undefined);
                  setAppliedAlt(true);
                }}>
                  <label>Alt text <input aria-label="Alt text" value={fix.alt} onChange={event => setFix({ item, alt: event.currentTarget.value })} /></label>
                  <button type="submit" className="dce-btn primary sm" disabled={!fix.alt.trim()}>Apply alt text</button>
                </DesignForm>
              ) : null}
            </li>
          );
        })}</ul> : null}
      </div> : null}
    </section>
  );
}
