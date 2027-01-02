import type { PluginUiActionFailurePresentationV1 } from '@happier-dev/plugin-sdk/ui';
import { isRecord } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import {
  DESIGN_REPO_DIRECTORY, DesignRepoAssetChunkResultSchema, DesignRepoWorkReadResultSchema, DesignRepoRefSchema,
  resolveDesignRepoActionMedia, type DesignRepoAssetDemand, type DesignRepoMarkupDiagnostic, type DesignRepoRef, type DesignRepoSaveBasis,
} from '../actions/designRepoContracts.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { isDesignRepoPlaceId, sameDesignInlineStyles, sameDesignLayer, sameDesignLayerTree, type DesignLayerTreeV1, type DesignLayerV1 } from '../artifacts/designMarkup.js';
import { DesignWorkV1Schema, type DesignLayerEditV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { DesignForm } from './DesignForm.js';
import { designCheckoutOfflineMessage, isDesignCheckoutOffline, readableDesignMessage } from './designMessages.js';
import type { DesignEditorMountInput } from './mountDesignEditor.js';
import { DesignIcon } from './editor/designIcons.js';
import { say } from './designText.js';
import { sayNodes } from './designTextNodes.js';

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
  includeAssets: Exclude<DesignRepoAssetDemand, false> = 'scene',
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

function checkoutDraftOverlap(): never {
  throw new PluginError({ code: 'design_invalid_edit',
    message: say('plugins.design.ui.theDraftOverlapsChangesIn', 'The draft overlaps changes in the checkout. Save a copy to keep it.') });
}

function mergeDeclarationOrder(
  previous: Record<string, unknown>, draft: Record<string, unknown>, refreshed: Record<string, unknown>,
  merged: ReadonlyMap<string, unknown>,
): string[] {
  const relevantKeys = (styles: Record<string, unknown>) => Object.keys(styles).filter(key => merged.has(key));
  const before = relevantKeys(previous);
  const local = relevantKeys(draft);
  const checkout = relevantKeys(refreshed);
  const includeBoth = (first: string[], second: string[]) => [...new Set([...first, ...second])];
  if (pluginJsonValuesEqual(before, local)) return includeBoth(checkout, local);
  if (pluginJsonValuesEqual(before, checkout)) return includeBoth(local, checkout);
  // Both writers changed the sequence. Combine them only when we can keep both orders.
  for (const [first, second] of [[local, checkout], [checkout, local]] as const) {
    const order = includeBoth(first, second);
    const present = new Set(second);
    if (pluginJsonValuesEqual(order.filter(key => present.has(key)), second)) return order;
  }
  return checkoutDraftOverlap();
}

function applyDraftChanges(previous: unknown, draft: unknown, refreshed: unknown, path: readonly string[] = []): unknown {
  if (previous === draft) return refreshed;
  if (isRecord(previous) && isRecord(draft)) {
    if (!isRecord(refreshed)) {
      const changed = applyDraftChanges(previous, draft, previous, path);
      if (changed === previous) return refreshed;
      if (Array.isArray(refreshed)) checkoutDraftOverlap();
      return changed;
    }
    const styles = path[0] === 'frames' && (
      (path.length === 3 && path[2] === 'styles')
      || (path.length === 6 && path[2] === 'layerTree' && path[3] === 'nodes' && path[5] === 'styles')
    );
    if (styles && sameDesignInlineStyles(previous, draft)) return refreshed;
    const keys = new Set([...Object.keys(refreshed), ...Object.keys(draft), ...Object.keys(previous)]);
    const merged = new Map<string, unknown>();
    let changed = false;
    for (const key of keys) {
      const current = Object.hasOwn(refreshed, key) ? refreshed[key] : undefined;
      const before = Object.hasOwn(previous, key) ? previous[key] : undefined;
      const after = Object.hasOwn(draft, key) ? draft[key] : undefined;
      const value = applyDraftChanges(before, after, current, [...path, key]);
      if (value !== undefined) merged.set(key, value);
      changed ||= value !== current;
    }
    if (styles) {
      const order = mergeDeclarationOrder(previous, draft, refreshed, merged);
      if (!changed && pluginJsonValuesEqual(order, Object.keys(refreshed))) return refreshed;
      return Object.fromEntries(order.map(key => [key, merged.get(key)]));
    }
    return changed ? Object.fromEntries(merged) : refreshed;
  }
  if (pluginJsonValuesEqual(previous, draft)) return refreshed;
  // A removal takes everything inside with it, so it may only remove what the draft had seen.
  if (draft === undefined && isRecord(previous) && refreshed !== undefined) {
    // At a node path the merge inputs are layers, whose declaration order matters.
    const isLayerNode = path.length === 5 && path[0] === 'frames' && path[2] === 'layerTree' && path[3] === 'nodes';
    const unchanged = isLayerNode
      ? sameDesignLayer(previous as DesignLayerV1, refreshed as DesignLayerV1)
      : pluginJsonValuesEqual(previous, refreshed);
    if (!unchanged) checkoutDraftOverlap();
  }
  // The pictures and fonts in use are a set: both sides can add theirs, and one the checkout may still use stays.
  if (path.length === 1 && path[0] === 'assets' && Array.isArray(previous) && Array.isArray(draft) && Array.isArray(refreshed)
    && !pluginJsonValuesEqual(previous, refreshed)) {
    return [...new Set([...refreshed, ...draft.filter(id => !previous.includes(id))])];
  }
  if ((Array.isArray(previous) || Array.isArray(draft) || Array.isArray(refreshed))
    && !pluginJsonValuesEqual(previous, refreshed) && !pluginJsonValuesEqual(draft, refreshed)) checkoutDraftOverlap();
  return draft;
}

/**
 * True while each layer named after its place in the file is still the one the draft was written for: it is unchanged, or
 * it changed where it stands, with no layer added or removed around it and its old content not found in another place.
 * The layer around it must still be there too: another one at the same spot holds somebody else's content.
 */
function placesHold(previous: DesignLayerTreeV1, refreshed: DesignLayerTreeV1): boolean {
  const samePlaces = (before: readonly string[], after: readonly string[]) =>
    pluginJsonValuesEqual(before.filter(isDesignRepoPlaceId), after.filter(isDesignRepoPlaceId));
  return Object.entries(previous.nodes).every(([id, node]) => {
    const current = refreshed.nodes[id];
    if (node.kind === 'element'
      && !samePlaces(node.children, current?.kind === 'element' ? current.children : [])) return false;
    if (!isDesignRepoPlaceId(id) || sameDesignLayer(node, current)) return true;
    return current?.kind === node.kind && samePlaces(previous.roots, refreshed.roots)
      && !Object.entries(refreshed.nodes).some(([place, other]) => isDesignRepoPlaceId(place)
        && sameDesignLayer(other, node) && !sameDesignLayer(previous.nodes[place], node));
  });
}

/**
 * When raw HTML shifts source offsets, pair layers by their ordered place under the same parent.
 * This only substitutes vanished place IDs. A named layer or one still present elsewhere must keep its identity.
 */
function alignCheckoutPlaces(previous: DesignLayerTreeV1, checkout: DesignLayerTreeV1): DesignLayerTreeV1 {
  if (placesHold(previous, checkout)) return checkout;

  const pending: [readonly string[], readonly string[]][] = [[previous.roots, checkout.roots]];
  const checkoutToPrevious = new Map<string, string>();
  while (pending.length) {
    const [beforeIds, currentIds] = pending.pop()!;
    if (beforeIds.length !== currentIds.length) checkoutDraftOverlap();
    for (const [index, beforeId] of beforeIds.entries()) {
      const currentId = currentIds[index]!;
      if (beforeId !== currentId && (!isDesignRepoPlaceId(beforeId) || !isDesignRepoPlaceId(currentId)
        || Object.hasOwn(checkout.nodes, beforeId) || Object.hasOwn(previous.nodes, currentId))) checkoutDraftOverlap();
      const before = previous.nodes[beforeId]!;
      const current = checkout.nodes[currentId]!;
      if (before.kind !== current.kind) checkoutDraftOverlap();
      checkoutToPrevious.set(currentId, beforeId);
      if (before.kind === 'element' && current.kind === 'element') {
        if (before.namespace !== current.namespace || before.tag !== current.tag) checkoutDraftOverlap();
        pending.push([before.children, current.children]);
      }
    }
  }

  const previousId = (id: string) => checkoutToPrevious.get(id)!;
  const aligned = {
    roots: checkout.roots.map(previousId),
    nodes: Object.fromEntries(Object.entries(checkout.nodes).map(([id, node]) => [
      previousId(id), node.kind === 'element' ? { ...node, children: node.children.map(previousId) } : node,
    ])),
  };
  if (!placesHold(previous, aligned)) checkoutDraftOverlap();
  return aligned;
}

/** Apply the recovered draft's changes, and those the next edit makes to `editedFrameId`, to the checkout Studio opened during Refresh. */
export function mergeCheckoutDraft(previous: DesignWorkV1, draft: DesignWorkV1, refreshed: DesignWorkV1, editedFrameId?: string): DesignWorkV1 {
  let frames = refreshed.frames;
  for (const [id, { layerTree }] of Object.entries(previous.frames)) {
    const current = refreshed.frames[id];
    const draftTree = draft.frames[id]?.layerTree;
    if (!current || (id !== editedFrameId
      && (sameDesignLayerTree(layerTree, draftTree) || sameDesignLayerTree(current.layerTree, draftTree)))) continue;
    const aligned = alignCheckoutPlaces(layerTree, current.layerTree);
    if (aligned !== current.layerTree) {
      if (frames === refreshed.frames) frames = { ...frames };
      frames[id] = { ...current, layerTree: aligned };
    }
  }
  return applyCheckoutDraftChanges(previous, draft, frames === refreshed.frames ? refreshed : { ...refreshed, frames });
}

/** Apply draft changes when the recipient is already known to use the same layer identities. */
export function applyCheckoutDraftChanges(previous: DesignWorkV1, draft: DesignWorkV1, target: DesignWorkV1): DesignWorkV1 {
  const merged = DesignWorkV1Schema.safeParse(applyDraftChanges(previous, draft, target));
  if (!merged.success) checkoutDraftOverlap();
  return merged.data;
}

/** The edit's inverse tells us which layers it removed from the recovered draft. */
export function assertCheckoutDraftRemovals(
  previous: DesignWorkV1, draft: DesignWorkV1, refreshed: DesignWorkV1, frameId: string,
  edited: Readonly<{ work: DesignWorkV1; inverse: readonly DesignLayerEditV1[] }>,
) {
  const currentTree = refreshed.frames[frameId]?.layerTree;
  if (!currentTree || !edited.inverse.some(step => step.op === 'insert_layers')) return;
  const beforeTree = previous.frames[frameId]?.layerTree;
  const checkout = (beforeTree ? alignCheckoutPlaces(beforeTree, currentTree) : currentTree).nodes;
  const before = beforeTree?.nodes;
  const visible = draft.frames[frameId]?.layerTree.nodes;
  const after = edited.work.frames[frameId]!.layerTree.nodes;
  for (const step of edited.inverse) {
    if (step.op !== 'insert_layers') continue;
    for (const id of Object.keys(step.layerTree.nodes)) {
      const current = checkout[id];
      // The removal may take a layer the draft saw, or one the checkout has not changed since.
      if (current && !Object.hasOwn(after, id)
        && !sameDesignLayer(current, before?.[id]) && !sameDesignLayer(current, visible?.[id])) checkoutDraftOverlap();
    }
  }
}

export type DesignRepoEditorFailure = Readonly<{
  cause: unknown;
  message: string;
  presentation?: PluginUiActionFailurePresentationV1;
}>;

export function RepoDesignEditorNotice(props: Readonly<{
  diagnostics?: readonly DesignRepoMarkupDiagnostic[];
  failure?: DesignRepoEditorFailure;
  machineName?: string;
  hasDraft: boolean;
  refreshing?: boolean;
  copying?: boolean;
  onRefresh(): void;
  onConfirmMarkup?(file: string): void;
  onCopy?(): void;
}>) {
  const presentation = props.failure?.presentation;
  const reason = isDesignCheckoutOffline(props.failure?.cause) ? designCheckoutOfflineMessage(props.machineName)
    : readableDesignMessage(presentation?.reason) ?? props.failure?.message;
  const nextStep = readableDesignMessage(presentation?.nextStep ?? undefined);
  if (props.failure) return <aside className="dce-repo-notice caution over">
    <DesignIcon name="warn" size={18} />
    <div role="alert">
      <strong>{reason}</strong>
      {nextStep && nextStep !== reason ? <p>{nextStep}</p> : null}
      {props.hasDraft ? <p>{say('plugins.design.ui.yourDraftIsStillHere', 'Your draft is still here. Save a copy to keep it. Refresh loads the checkout version. Use Undo afterward to bring your draft back.')}</p> : null}
      {presentation?.technicalDetails.length ? <details>
        <summary>{say('plugins.design.ui.technicalDetails', 'Technical details')}</summary>
        <dl>{presentation.technicalDetails.map(line => <div key={line.key}>
          <dt>{line.label}</dt><dd>{line.value}</dd>
        </div>)}</dl>
      </details> : null}
    </div>
    <div className="dce-repo-notice-actions">
      {props.onCopy ? <button className="dce-btn secondary" type="button" disabled={props.copying || props.refreshing} onClick={props.onCopy}>
        {props.copying ? say('plugins.design.ui.savingCopy', 'Saving copy…') : say('plugins.design.ui.saveCopyToHappierHome', 'Save copy to Happier Home')}
      </button> : null}
      <button className="dce-btn primary" type="button" disabled={props.refreshing || props.copying} onClick={props.onRefresh}>
        <DesignIcon name="refresh" />
        {props.refreshing ? say('plugins.design.ui.refreshing', 'Refreshing…') : say('plugins.design.ui.refresh', 'Refresh')}
      </button>
    </div>
  </aside>;
  if (!props.diagnostics?.length) return null;
  return <aside className="dce-repo-notice caution">
    <DesignIcon name="warn" size={18} />
    <div role="alert">
      <strong>{say('plugins.design.ui.unsupportedMarkupInThisWork', 'Unsupported markup in this design')}</strong>
      <p>{say('plugins.design.ui.editingAnAffectedFrameMay', 'Editing an affected frame may replace markup omitted from the preview.')}</p>
      <details>
        <summary>{say('plugins.design.ui.showAffectedFiles', 'Show affected files')}</summary>
        <ul>{props.diagnostics.map(({ file, line, message }, index) =>
          <li key={index}><code>{file}:{line}</code> {message}</li>)}</ul>
      </details>
    </div>
    <div className="dce-repo-notice-actions">
      {props.onConfirmMarkup ? [...new Set(props.diagnostics.map(item => item.file))].map(file => (
        <button key={file} className="dce-btn secondary" type="button" aria-label={say('plugins.design.ui.editStrippedPreviewFor', 'Edit stripped preview for {file}', { file })}
          onClick={() => props.onConfirmMarkup?.(file)}>{say('plugins.design.ui.editStrippedPreview', 'Edit stripped preview')}{` (${file})`}</button>
      )) : null}
      <button className="dce-btn ghost" type="button" disabled={props.refreshing} onClick={props.onRefresh}>
        {props.refreshing ? say('plugins.design.ui.refreshing', 'Refreshing…') : say('plugins.design.ui.refresh', 'Refresh')}
      </button>
    </div>
  </aside>;
}

export type CopyRepoCheckout = Readonly<Pick<DesignRepoRef, 'workspaceId' | 'machineId'> & { machineName?: string | undefined }>;

/** The folder a design's name suggests; the person can type another. */
const repoFolderName = (title: string) => title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');

export function CopyToRepoForm({ checkout, title, pending, error, onCancel, onCopy }: Readonly<{
  checkout: CopyRepoCheckout;
  title: string;
  pending: boolean;
  error?: string | undefined;
  onCancel(): void;
  onCopy(target: DesignRepoRef): void;
}>) {
  return <DesignForm aria-label={say('plugins.design.ui.saveACopyToARepository', 'Save a copy to a repository')} className="dce-repo-notice" onSubmit={form => {
    const slug = String(new FormData(form).get('folder') ?? '').trim();
    const path = `${DESIGN_REPO_DIRECTORY}/${slug}/work.json`;
    const target = DesignRepoRefSchema.safeParse({ kind: 'repo', workspaceId: checkout.workspaceId, machineId: checkout.machineId, path });
    const folder = form.elements.namedItem('folder');
    if (!target.success) {
      if (folder instanceof HTMLInputElement) {
        folder.setCustomValidity(say('plugins.design.ui.chooseAFolderNameThat', 'Choose a folder name that works on Windows, macOS and Linux.'));
        folder.reportValidity();
      }
      return;
    }
    if (!pending) onCopy(target.data);
  }}>
    <div>
      <label htmlFor="design-copy-repo-folder">{say('plugins.design.ui.repositoryFolderName', 'Repository folder name')}</label>
      <p>{sayNodes('plugins.design.ui.theCopyIsSavedUnder', 'The copy is saved under {folder}.', { folder: <code>{DESIGN_REPO_DIRECTORY}/</code> })}</p>
      <input id="design-copy-repo-folder" name="folder" type="text" required autoFocus defaultValue={repoFolderName(title)} disabled={pending}
        onChange={event => event.currentTarget.setCustomValidity('')} />
      {error ? <p role="alert">{error}</p> : null}
    </div>
    <div className="dce-repo-notice-actions">
      <button className="dce-btn ghost" type="button" disabled={pending} onClick={onCancel}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
      <button className="dce-btn primary" type="submit" disabled={pending}>{pending ? say('plugins.design.ui.saving', 'Saving…') : say('plugins.design.ui.saveCopy', 'Save copy')}</button>
    </div>
  </DesignForm>;
}
