/**
 * The one way a chosen Figma file reaches the shared `import/figma` Action, for the Studio import view and the
 * editor alike: the file's name picks the decoder input, the Action writes the Work, and its answer is the new Work.
 */
import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import type { DesignArtifactExecute } from './designArtifactReads.js';
import { say } from './designText.js';

export type DesignFigmaImportPlacement = Readonly<{ projectKey?: string; projectSourceId?: string }>;
type DesignFigmaImportResult =
  | Readonly<{ kind: 'imported'; artifactId: string; diagnostics: readonly unknown[] }>
  | Readonly<{ kind: 'approval'; message: string }>;

export async function importDesignFigmaFile(
  execute: DesignArtifactExecute,
  file: File,
  placement: DesignFigmaImportPlacement,
  options: Readonly<{ signal: AbortSignal }>,
): Promise<DesignFigmaImportResult> {
  const source: JsonValue = file.name.toLowerCase().endsWith('.fig')
    ? { kind: 'fig-file', base64: encodeBase64(new Uint8Array(await file.arrayBuffer())) }
    : { kind: 'figma-rest-json', text: await file.text() };
  options.signal.throwIfAborted();
  const result = await execute(DESIGN_ACTION_IDS.importFigma, {
    source,
    ...(placement.projectKey ? { projectKey: placement.projectKey } : {}),
    ...(placement.projectSourceId ? { projectSourceId: placement.projectSourceId } : {}),
  }, options);
  options.signal.throwIfAborted();
  if (isPluginActionApprovalRequestCreated(result))
    return { kind: 'approval', message: say('plugins.design.ui.approveTheRequestToFinishImporting', 'Approve the request to finish importing from Figma.') };
  if (!isRecord(result) || typeof result.artifactId !== 'string' || !Array.isArray(result.diagnostics))
    throw new Error(say('plugins.design.ui.theImportedDesignWorkCould', 'The imported Design work could not be opened.'));
  return { kind: 'imported', artifactId: result.artifactId, diagnostics: result.diagnostics };
}
