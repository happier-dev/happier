import { isDeploymentRepositoryComposeFileMissingV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

import { t } from '@/text';

/** Where a repository's Compose file is looked for when nobody names another place. */
export const DEFAULT_COMPOSE_PATH = 'compose.yaml';

const COPY = 'projects.deployments.preparation';

/** What a Railpack refusal asks of the person, in the same words before a deploy and after a failed one. */
export function readDeploymentRailpackRecovery(code: string | undefined) {
  switch (code) {
    case 'railpack_missing_start': return { kind: 'override', field: 'start', text: t(`${COPY}.railpack.startNeeded`) } as const;
    case 'railpack_setup_required': return { kind: 'setup', text: t(`${COPY}.railpack.setupNeeded`) } as const;
    case 'railpack_install_conflict': return { kind: 'setup', text: t(`${COPY}.railpack.installConflict`) } as const;
    case 'railpack_unsupported_platform': return { kind: 'builder', text: t(`${COPY}.railpack.builderUnsupported`) } as const;
    default: return null;
  }
}

/**
 * A repository without the Compose file its Environment names is one Railpack can build: what is missing, in words, beside
 * the "Build it automatically" press. A path the person typed keeps its own advice. Null for any other refusal.
 */
export function readMissingComposeFileText(composePath: string,
  ...refusal: Parameters<typeof isDeploymentRepositoryComposeFileMissingV1>): string | null {
  if (!isDeploymentRepositoryComposeFileMissingV1(...refusal)) return null;
  return composePath === DEFAULT_COMPOSE_PATH ? t(`${COPY}.railpack.noComposeFile`, { path: composePath })
    : t('deploymentRecovery.remedy.source_file_missing', { path: composePath });
}
