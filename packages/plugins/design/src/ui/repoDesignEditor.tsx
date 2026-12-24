import type { PluginUiActionFailurePresentationV1 } from '@happier-dev/plugin-sdk/ui';
import { isRecord } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import {
  DESIGN_REPO_DIRECTORY, DesignRepoAssetChunkResultSchema, DesignRepoWorkReadResultSchema, DesignRepoRefSchema,
  resolveDesignRepoActionMedia, type DesignRepoMarkupDiagnostic, type DesignRepoRef, type DesignRepoSaveBasis,
} from '../actions/designRepoContracts.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DesignForm } from './DesignForm.js';
import { readableDesignMessage } from './designMessages.js';
import type { DesignEditorMountInput } from './mountDesignEditor.js';

export type DesignRepoEditorOpened = Readonly<{
  ref: DesignRepoRef;
  title: string;
  work: DesignWorkV1;
  repoSaveBasis: DesignRepoSaveBasis;
  diagnostics: readonly DesignRepoMarkupDiagnostic[];
  repoTokenModes?: readonly DesignTokenModeV1[];
  media?: Awaited<ReturnType<typeof resolveDesignRepoActionMedia>>;
  breakpointProjection: DesignBreakpointProjection;
  canEdit: boolean;
}>;

export async function readRepoDesignEditor(
  executeAction: DesignEditorMountInput['executeAction'],
  ref: DesignRepoRef,
  signal: AbortSignal,
  includeAssets: 'scene' | true = 'scene',
): Promise<DesignRepoEditorOpened> {
  const result = await executeAction(DESIGN_ACTION_IDS.read, { ref, includeAssets }, { signal });
  const { header, media, breakpoints, breakpointProjection, work, diagnostics, repoSaveBasis, repoTokenModes } = DesignRepoWorkReadResultSchema.parse(result);
  const resolvedMedia = media
    ? await resolveDesignRepoActionMedia(media, async assetChunk => DesignRepoAssetChunkResultSchema.parse(
        await executeAction(DESIGN_ACTION_IDS.read, { ref, assetChunk }, { signal }),
      ), async assetTransferClose => {
        void executeAction(
          DESIGN_ACTION_IDS.read,
          { ref, assetTransferClose },
          { signal: new AbortController().signal },
        ).catch(() => {
          console.warn('Repository media transfer cleanup failed');
        });
      })
    : undefined;
  return {
    ref, title: header.title, work, diagnostics, repoSaveBasis,
    canEdit: true,
    ...(repoTokenModes ? { repoTokenModes } : {}),
    ...(resolvedMedia ? { media: resolvedMedia } : {}),
    breakpointProjection: breakpointProjection ?? { breakpoints, personalBreakpoints: [] },
  };
}

function applyDraftChanges(previous: unknown, draft: unknown, refreshed: unknown): unknown {
  if (previous === draft || pluginJsonValuesEqual(previous, draft)) return refreshed;
  if (!isRecord(previous) || !isRecord(draft) || !isRecord(refreshed)) return draft;
  const keys = new Set([...Object.keys(previous), ...Object.keys(draft), ...Object.keys(refreshed)]);
  return Object.fromEntries([...keys].flatMap(key => {
    const current = Object.hasOwn(refreshed, key) ? refreshed[key] : undefined;
    const before = Object.hasOwn(previous, key) ? previous[key] : undefined;
    const after = Object.hasOwn(draft, key) ? draft[key] : undefined;
    const value = applyDraftChanges(before, after, current);
    return value === undefined ? [] : [[key, value]];
  }));
}

/** Apply the recovered draft's changes to the checkout Studio opened during Refresh. */
export function mergeCheckoutDraft(previous: DesignWorkV1, draft: DesignWorkV1, refreshed: DesignWorkV1): DesignWorkV1 {
  const merged = DesignWorkV1Schema.safeParse(applyDraftChanges(previous, draft, refreshed));
  if (!merged.success) throw new PluginError({ code: 'design_invalid_edit',
    message: 'The draft overlaps changes in the checkout. Save a copy to keep it.' });
  return merged.data;
}

export type DesignRepoEditorFailure = Readonly<{
  cause: unknown;
  message: string;
  presentation?: PluginUiActionFailurePresentationV1;
}>;

export function RepoDesignEditorNotice(props: Readonly<{
  diagnostics?: readonly DesignRepoMarkupDiagnostic[];
  failure?: DesignRepoEditorFailure;
  refreshing?: boolean;
  copying?: boolean;
  onRefresh(): void;
  onConfirmMarkup?(file: string): void;
  onCopy?(): void;
}>) {
  const presentation = props.failure?.presentation;
  const reason = readableDesignMessage(presentation?.reason) ?? props.failure?.message;
  const nextStep = readableDesignMessage(presentation?.nextStep ?? undefined);
  if (props.failure) return <aside className="dce-repo-notice">
    <div role="alert">
      <strong>{reason}</strong>
      {nextStep && nextStep !== reason ? <p>{nextStep}</p> : null}
      {presentation?.technicalDetails.length ? <details>
        <summary>Technical details</summary>
        <dl>{presentation.technicalDetails.map(line => <div key={line.key}>
          <dt>{line.label}</dt><dd>{line.value}</dd>
        </div>)}</dl>
      </details> : null}
      <p>Your draft is still here. Save a copy to keep it. Refresh loads the checkout version. Use Undo afterward to bring your draft back.</p>
    </div>
    <div className="dce-repo-notice-actions">
      {props.onCopy ? <button className="dce-btn secondary" type="button" disabled={props.copying || props.refreshing} onClick={props.onCopy}>
        {props.copying ? 'Saving copy…' : 'Save copy to Happier Home'}
      </button> : null}
      <button className="dce-btn ghost" type="button" disabled={props.refreshing || props.copying} onClick={props.onRefresh}>
        {props.refreshing ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
  </aside>;
  if (!props.diagnostics?.length) return null;
  return <aside className="dce-repo-notice">
    <div role="alert">
      <strong>Unsupported markup in this Work</strong>
      <p>Editing an affected frame may replace markup omitted from the preview.</p>
      <details>
        <summary>Show affected files</summary>
        <ul>{props.diagnostics.map(({ file, line, message }, index) =>
          <li key={index}><code>{file}:{line}</code> {message}</li>)}</ul>
      </details>
    </div>
    <div className="dce-repo-notice-actions">
      {props.onConfirmMarkup ? [...new Set(props.diagnostics.map(item => item.file))].map(file => (
        <button key={file} className="dce-btn secondary" type="button" aria-label={`Edit stripped preview for ${file}`}
          onClick={() => props.onConfirmMarkup?.(file)}>Edit stripped preview{` (${file})`}</button>
      )) : null}
      <button className="dce-btn ghost" type="button" disabled={props.refreshing} onClick={props.onRefresh}>
        {props.refreshing ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
  </aside>;
}

export type CopyRepoCheckout = Readonly<Pick<DesignRepoRef, 'workspaceId' | 'machineId'>>;

/** The folder a design's name suggests; the person can type another. */
const repoFolderName = (title: string) => title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');

export function CopyToRepoForm({ checkout, title, pending, onCancel, onCopy }: Readonly<{
  checkout: CopyRepoCheckout;
  title: string;
  pending: boolean;
  onCancel(): void;
  onCopy(target: DesignRepoRef): void;
}>) {
  return <DesignForm aria-label="Save a copy to a repository" className="dce-repo-notice" onSubmit={form => {
    const slug = String(new FormData(form).get('folder') ?? '').trim();
    const path = `${DESIGN_REPO_DIRECTORY}/${slug}/work.json`;
    const target = DesignRepoRefSchema.safeParse({ kind: 'repo', workspaceId: checkout.workspaceId, machineId: checkout.machineId, path });
    const folder = form.elements.namedItem('folder');
    if (!target.success) {
      if (folder instanceof HTMLInputElement) {
        folder.setCustomValidity('Choose a folder name that works on Windows, macOS and Linux.');
        folder.reportValidity();
      }
      return;
    }
    if (!pending) onCopy(target.data);
  }}>
    <div>
      <label htmlFor="design-copy-repo-folder">Repository folder name</label>
      <p>The copy is saved under <code>{DESIGN_REPO_DIRECTORY}/</code>.</p>
      <input id="design-copy-repo-folder" name="folder" type="text" required autoFocus defaultValue={repoFolderName(title)} disabled={pending}
        onChange={event => event.currentTarget.setCustomValidity('')} />
    </div>
    <div className="dce-repo-notice-actions">
      <button className="dce-btn ghost" type="button" disabled={pending} onClick={onCancel}>Cancel</button>
      <button className="dce-btn primary" type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save copy'}</button>
    </div>
  </DesignForm>;
}
