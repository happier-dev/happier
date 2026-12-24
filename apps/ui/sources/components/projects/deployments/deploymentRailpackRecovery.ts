import { t } from '@/text';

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
