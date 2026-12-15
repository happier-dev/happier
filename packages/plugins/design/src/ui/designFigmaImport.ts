/**
 * The one way a chosen Figma file reaches the shared `import/figma` Action, for the Studio import view and the
 * editor alike: the file's name picks the decoder input, the Action writes the Work, and its answer is the new Work.
 */
import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import type { DesignArtifactExecute } from './designArtifactReads.js';

export type DesignFigmaImportPlacement = Readonly<{ projectKey?: string; projectSourceId?: string }>;
export type DesignFigmaImported = Readonly<{ artifactId: string; diagnostics: readonly unknown[] }>;

export async function importDesignFigmaFile(
  execute: DesignArtifactExecute,
  file: File,
  placement: DesignFigmaImportPlacement,
  options: Readonly<{ signal: AbortSignal }>,
): Promise<DesignFigmaImported> {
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
    throw new Error('Approve the request to finish importing from Figma.');
  if (!isRecord(result) || typeof result.artifactId !== 'string' || !Array.isArray(result.diagnostics))
    throw new Error('The imported Design work could not be opened.');
  return { artifactId: result.artifactId, diagnostics: result.diagnostics };
}
