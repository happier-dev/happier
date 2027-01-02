import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import type { DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { rasterizeMountedDesignMarkup } from '../../render/mountedDesignRender.js';
import { projectDesignSceneTokenModes, resolveDesignFrameModeId, resolveDesignSceneTokens } from '../../render/resolveDesignRenderScene.js';
import { DESIGN_MARKUP_APPROVAL_INBOX, presentDesignHandoff, presentDesignMarkupFailure, readDesignHandoff, readDesignHandoffApproval, type DesignHandoff, type PresentDesignFailure } from '../designMessages.js';
import { say } from '../designText.js';
import { designMarkupHandoff, type DesignMarkupImage } from '../designWorkIntents.js';
import { DEFAULT_DESIGN_MARKUP_STYLE, type DesignMarkupStroke } from './designEditorParts.js';
import { designDefaultModeId, type DesignFramePlacement } from './designWorkProjection.js';

export type SavedMarkupScene = Readonly<{
  work: DesignWorkV1;
  repoTokenModes?: readonly DesignTokenModeV1[];
  rasterMedia?: Pick<Parameters<typeof rasterizeMountedDesignMarkup>[1][number]['scene'], 'assets' | 'fontFaces'>;
  title: string;
  revision: DesignMarkupImage['revision'];
}>;

export async function captureDesignMarkup(document: Document, saved: SavedMarkupScene,
  placements: readonly DesignFramePlacement[], strokes: readonly DesignMarkupStroke[],
  view: Readonly<{ modeOverride: string | null; appearance?: 'light' | 'dark' }>,
): Promise<DesignMarkupImage> {
  const modes = projectDesignSceneTokenModes(saved.work, saved.repoTokenModes);
  const baseMode = designDefaultModeId(saved.work, view.appearance);
  const inherited = resolveDesignSceneTokens(undefined, saved.repoTokenModes);
  const captured = await rasterizeMountedDesignMarkup(document, placements.flatMap(placement => {
    const frame = saved.work.frames[placement.frameId];
    if (!frame) return [];
    const modeId = resolveDesignFrameModeId(frame.modeId, view.modeOverride, baseMode);
    const tokens = modes.find(mode => mode.id === modeId)?.tokens ?? inherited ?? {};
    return [{ x: placement.x, y: placement.y, frameId: placement.frameId, title: placement.title, frameRevision: frame.frameRevision,
      scene: { frame, viewport: placement.viewport, tokens, ...saved.rasterMedia } }];
  }), strokes.map(stroke => ({ ...stroke, color: stroke.color ?? DEFAULT_DESIGN_MARKUP_STYLE.color })));
  return { frames: captured.frames, title: saved.title, revision: saved.revision,
    pngBase64: encodeBase64(new Uint8Array(await captured.blob.arrayBuffer()), 'base64') };
}

export type WaitForDesignMarkupApproval = (
  receipt: NonNullable<DesignHandoff['approvalPending']>, signal: AbortSignal,
) => Promise<unknown>;

export async function observeDesignMarkupApproval(
  wait: WaitForDesignMarkupApproval,
  host: Parameters<typeof presentDesignHandoff>[0],
  receipt: Parameters<WaitForDesignMarkupApproval>[0],
  signal: AbortSignal,
  sendSession?: ActionSessionAddressV1,
) {
  const observation = readDesignHandoffApproval(await wait(receipt, signal), receipt.actionId, sendSession);
  return { ...observation, handoff: await presentDesignHandoff(host, observation.handoff, signal) };
}

/** Follow nested receipts for the lifetime of the screen that reports them. */
export async function followDesignHandoffApproval(handoff: DesignHandoff, { wait, host, destination, signal, report, keepReceipt }: {
  wait?: WaitForDesignMarkupApproval;
  host: Parameters<typeof presentDesignHandoff>[0];
  destination?: ActionSessionAddressV1;
  signal: AbortSignal;
  keepReceipt?: (receipt: Parameters<WaitForDesignMarkupApproval>[0]) => Promise<void>;
  report: (handoff: DesignHandoff, unresolved?: DesignHandoff) => void;
}): Promise<DesignHandoff | undefined> {
  while (handoff.approvalPending) {
    const receipt = handoff.approvalPending;
    if (keepReceipt) await keepReceipt(receipt);
    if (signal.aborted) return;
    const result = await wait?.(receipt, signal).catch(() => undefined);
    if (signal.aborted) return;
    const observation = readDesignHandoffApproval(result, receipt.actionId, destination);
    if (!observation.settled) {
      report({ ...handoff, outcome: DESIGN_MARKUP_APPROVAL_INBOX }, handoff);
      return;
    }
    const presented = await presentDesignHandoff(host, observation.handoff, signal);
    if (signal.aborted) return observation.handoff.approvalPending ? undefined : observation.handoff;
    handoff = presented;
    report(handoff);
  }
  return handoff;
}

export async function sendDesignMarkup(
  executeAction: (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>,
  host: Parameters<typeof presentDesignHandoff>[0],
  markup: Parameters<typeof designMarkupHandoff>[0],
  signal: AbortSignal,
  presentFailure?: PresentDesignFailure,
) {
  signal.throwIfAborted();
  const handoff = designMarkupHandoff(markup);
  try {
    const result = readDesignHandoff(await executeAction(handoff.actionId, handoff.input, { signal }));
    return presentDesignHandoff(host, result, signal);
  } catch (error) {
    return presentDesignMarkupFailure(host, error, say('plugins.design.ui.theMarkupCouldNotBe', 'The markup could not be sent.'), signal, presentFailure);
  }
}
