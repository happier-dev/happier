/**
 * Design's page reads of its own Artifacts. They go to the host's Artifact reads (`artifact.list`, `artifact.get`) and
 * the hosted binary carrier, which settle on their own. The Design Actions that wrap the same reads (`work/list`,
 * `work/read`, `system/list`) are placed on a Machine receiver. A page waiting on them waits on a Machine it never
 * needed (R2 M-N2, M-N7).
 */
import { computeSha256HexDigest, isPluginError, isRecord, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import {
  ArtifactDocumentV1Schema,
  DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  DESIGN_WORK_ARTIFACT_KIND_V1,
  RegistryCopyLineageV1Schema,
  readArtifactRevisionDisplayAuthorV1,
  type ArtifactRevisionV1,
} from '@happier-dev/plugin-sdk/resources';

import { readDesignCanvasDiscussions } from '../actions/designCommentProjection.js';
import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { readOpenedDesignBreakpoints } from '../actions/designWorkBreakpoints.js';
import { withoutRepoBuildHistory } from '../artifacts/designRepoBuildSource.js';
import { DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import { openDesignSystemSnapshot } from '../artifacts/projectDesignPrompt.js';
import { say } from './designText.js';
import { readDesignCatalogPage } from './native/designCatalog.js';

type ReadOptions = Readonly<{ signal: AbortSignal }>;
export type DesignArtifactExecute = (
  actionId: string,
  input: JsonValue,
  options: ReadOptions,
) => Promise<unknown>;
export type DesignArtifactBinary = Pick<
  HostedWebArtifactBinaryClient,
  'read' | 'releaseRead' | 'readDesignCover' | 'saveDesignCover'
>;

/** One page of a Design catalog (`design_work.v1` or `design_system.v1`), optionally one Project's. */
export function listDesignArtifacts(
  execute: DesignArtifactExecute,
  kind: string,
  page: Readonly<{ projectKey?: string; cursor?: string; limit?: number; includeBinaryBodyPresence?: true; includeFiling?: true }>,
  options: ReadOptions,
) {
  const listed = execute(
    'artifact.list',
    {
      kind,
      ...(page.projectKey ? { projectKey: page.projectKey } : {}),
      ...(page.cursor ? { cursor: page.cursor } : {}),
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.includeBinaryBodyPresence ? { includeBinaryBodyPresence: true } : {}),
      ...(page.includeFiling ? { includeFiling: true } : {}),
    },
    options,
  );
  return kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? listed.then(withoutRepoBuildHistory) : listed;
}

/** Read a known System's catalog header independently of its position in the inventory. */
export async function readListedDesignSystem(
  execute: DesignArtifactExecute,
  artifactId: string,
  failure: string,
  options: ReadOptions,
) {
  const listed = await execute('artifact.list', { artifactIds: [artifactId] }, options).catch(error => {
    if (!isPluginError(error) || error.code !== 'content_unavailable') throw error;
    return { items: [] };
  });
  const items = isRecord(listed) && Array.isArray(listed.items)
    ? listed.items.filter(item => isRecord(item) && isRecord(item.header) && item.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1)
    : undefined;
  return readDesignCatalogPage('system', { items }, failure).rows.find(row => row.id === artifactId);
}

async function openArtifact(
  execute: DesignArtifactExecute,
  artifactId: string,
  scope: Readonly<{
    projectSourceId?: string;
    revision?: Readonly<Record<string, number>>;
  }>,
  options: ReadOptions,
) {
  const result = await execute(
    'artifact.get',
    {
      artifactId,
      ...(scope.projectSourceId
        ? { projectSourceId: scope.projectSourceId }
        : {}),
      ...(scope.revision ? { revision: scope.revision } : {}),
    },
    options,
  );
  options.signal.throwIfAborted();
  if (isRecord(result) && result.artifact === null)
    throw new PluginError({
      code: 'artifact_not_found',
      message: say('plugins.design.ui.thisDesignCouldNotBe', 'This design could not be found. It may have been deleted, or it is no longer shared with you.'),
    });
  const artifact = ArtifactDocumentV1Schema.safeParse(
    isRecord(result) ? result.artifact : undefined,
  );
  if (!artifact.success || artifact.data.artifactId !== artifactId)
    throw new Error(say('plugins.design.ui.thisDesignArtifactCouldNot', 'This Design artifact could not be opened.'));
  return artifact.data;
}

async function readDocumentBytes(
  artifact: Awaited<ReturnType<typeof openArtifact>>,
  binary: DesignArtifactBinary | undefined,
  options: ReadOptions,
) {
  const { artifactId, revision } = artifact;
  const packaged =
    isRecord(artifact.body) && artifact.body.mime === DESIGN_PACKAGE_MIME_V1;
  if (isRecord(artifact.body) && !packaged) {
    void binary
      ?.releaseRead({ artifactId, revision })
      .catch(() => undefined);
  }
  const bytes = packaged
    ? await binary?.read({ artifactId, revision }, options)
    : undefined;
  options.signal.throwIfAborted();
  return bytes;
}

export type DesignStoreCopy = NonNullable<ReturnType<typeof readStoreCopy>>;

function readStoreCopy(artifact: Awaited<ReturnType<typeof openArtifact>>) {
  const lineage = RegistryCopyLineageV1Schema.safeParse(artifact.header.storeLineage);
  if (!lineage.success || artifact.body === null) return undefined;
  const contentHash = typeof artifact.body === 'string'
    ? computeSha256HexDigest(new TextEncoder().encode(artifact.body))
    : artifact.body.sha256;
  return { lineage: lineage.data, contentHash };
}

/** A Work (or a frozen preview, when admitted) decoded from its stored body or Design package. */
export async function readDesignWorkDocument(
  execute: DesignArtifactExecute,
  binary: DesignArtifactBinary | undefined,
  artifactId: string,
  scope: Readonly<{
    projectSourceId?: string;
    revision?: ArtifactRevisionV1;
    admitPreview?: boolean;
    discussionServerId?: string;
    includeAssets?: boolean;
    breakpoints?: Parameters<typeof readOpenedDesignBreakpoints>[1];
  }>,
  options: ReadOptions,
) {
  const artifact = await openArtifact(execute, artifactId, scope, options);
  const isWork = artifact.header.kind === DESIGN_WORK_ARTIFACT_KIND_V1;
  const breakpoints = isWork ? scope.breakpoints : undefined;
  const initialDiscussions = isWork && scope.discussionServerId
    ? readDesignCanvasDiscussions(execute, { serverId: scope.discussionServerId, artifactId },
      { state: 'active', cursor: null }, options.signal)
    : undefined;
  const preferences = breakpoints?.readPreferences();
  // The package may fail first. Keep its failure and let the normal projection carry a preferences failure.
  void preferences?.catch(() => undefined);
  void initialDiscussions?.catch(() => undefined);
  const bytes = await readDocumentBytes(artifact, binary, options);
  const decoded = decodeDesignWorkContent(artifact, bytes, {
    admit: scope.admitPreview ? 'work-or-preview' : 'work',
    ...(scope.includeAssets === false ? { includeAssets: false } : {}),
  });
  const breakpointProjection = breakpoints && preferences
    ? readOpenedDesignBreakpoints(decoded, { ...breakpoints, readPreferences: () => preferences })
    : undefined;
  // The page can render the opened Work before its optional breakpoint context settles.
  void breakpointProjection?.catch(() => undefined);
  return { ...decoded, breakpointProjection, initialDiscussions, storeCopy: readStoreCopy(artifact),
    savedBy: readArtifactRevisionDisplayAuthorV1({ provenance: artifact.provenance }),
  };
}

/** A saved design system, from a JSON body or a Design package. */
export async function readDesignSystemDocument(
  execute: DesignArtifactExecute,
  binary: DesignArtifactBinary | undefined,
  artifactId: string,
  scope: Readonly<{
    projectSourceId?: string;
    revision?: Readonly<Record<string, number>>;
    includeAssets?: boolean;
  }>,
  options: ReadOptions,
) {
  const artifact = await openArtifact(execute, artifactId, scope, options);
  const bytes = await readDocumentBytes(artifact, binary, options);
  if (artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
    throw new Error(say('plugins.design.ui.theDesignSystemCouldNot', 'The design system could not be opened.'));
  }
  const { system, media } = openDesignSystemSnapshot(artifact.body, bytes, {
    includeAssets: scope.includeAssets === true,
  });
  const { title } = artifact.header;
  return {
    title: typeof title === 'string' ? title : say('plugins.design.ui.designSystem', 'Design system'),
    access: artifact.access,
    storageMode: artifact.storageMode,
    revision: artifact.revision,
    seq: artifact.seq,
    storeCopy: readStoreCopy(artifact),
    system,
    ...(scope.includeAssets && media ? { media } : {}),
    updatedAt: artifact.updatedAt,
  };
}
