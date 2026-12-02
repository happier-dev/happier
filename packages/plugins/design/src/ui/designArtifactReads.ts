/**
 * Design's page reads of its own Artifacts. They go to the host's Artifact reads (`artifact.list`, `artifact.get`) and
 * the hosted binary carrier, which settle on their own. The Design Actions that wrap the same reads (`work/list`,
 * `work/read`, `system/list`) are placed on a Machine receiver. A page waiting on them waits on a Machine it never
 * needed (R2 M-N2, M-N7).
 */
import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import {
  ArtifactDocumentV1Schema,
  DESIGN_SYSTEM_ARTIFACT_KIND_V1,
  type ArtifactRevisionV1,
} from '@happier-dev/plugin-sdk/resources';

import { decodeDesignWorkContent } from '../actions/designActions.js';
import { DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import { readProjectDesignSystem } from '../artifacts/projectDesignPrompt.js';

type ReadOptions = Readonly<{ signal: AbortSignal }>;
export type DesignArtifactExecute = (
  actionId: string,
  input: JsonValue,
  options: ReadOptions,
) => Promise<unknown>;
export type DesignArtifactBinary = Pick<
  HostedWebArtifactBinaryClient,
  'read' | 'releaseRead'
>;

/** One page of a Design catalog (`design_work.v1` or `design_system.v1`), optionally one Project's. */
export function listDesignArtifacts(
  execute: DesignArtifactExecute,
  kind: string,
  page: Readonly<{ projectKey?: string; cursor?: string }>,
  options: ReadOptions,
) {
  return execute(
    'artifact.list',
    {
      kind,
      ...(page.projectKey ? { projectKey: page.projectKey } : {}),
      ...(page.cursor ? { cursor: page.cursor } : {}),
    },
    options,
  );
}

async function readDocument(
  execute: DesignArtifactExecute,
  binary: DesignArtifactBinary | undefined,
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
  const artifact = ArtifactDocumentV1Schema.parse(
    isRecord(result) ? result.artifact : undefined,
  );
  if (artifact.artifactId !== artifactId)
    throw new Error('This Design artifact could not be opened.');
  const packaged =
    isRecord(artifact.body) && artifact.body.mime === DESIGN_PACKAGE_MIME_V1;
  if (isRecord(artifact.body) && !packaged) {
    void binary
      ?.releaseRead({ artifactId, revision: artifact.revision })
      .catch(() => undefined);
  }
  const bytes = packaged
    ? await binary?.read({ artifactId, revision: artifact.revision }, options)
    : undefined;
  options.signal.throwIfAborted();
  return { artifact, bytes };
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
    includeAssets?: boolean;
  }>,
  options: ReadOptions,
) {
  const { artifact, bytes } = await readDocument(
    execute,
    binary,
    artifactId,
    scope,
    options,
  );
  return decodeDesignWorkContent(artifact, bytes, {
    admit: scope.admitPreview ? 'work-or-preview' : 'work',
    ...(scope.includeAssets === false ? { includeAssets: false } : {}),
  });
}

/** A saved design system, from a JSON body or a Design package. */
export async function readDesignSystemDocument(
  execute: DesignArtifactExecute,
  binary: DesignArtifactBinary | undefined,
  artifactId: string,
  scope: Readonly<{
    projectSourceId?: string;
    revision?: Readonly<Record<string, number>>;
  }>,
  options: ReadOptions,
) {
  const { artifact, bytes } = await readDocument(
    execute,
    binary,
    artifactId,
    scope,
    options,
  );
  const system =
    artifact.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1
      ? readProjectDesignSystem(artifact.body, bytes)
      : null;
  if (!system) throw new Error('The design system could not be opened.');
  const { title } = artifact.header;
  return {
    title: typeof title === 'string' ? title : 'Design system',
    system,
    updatedAt: artifact.updatedAt,
  };
}
