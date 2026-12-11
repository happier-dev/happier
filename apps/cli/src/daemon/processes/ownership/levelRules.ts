import type { ProcessEvidence, ProcessOwnershipLevel } from './types';

export function hasProcessOwnershipProof(evidence: readonly ProcessEvidence[]): boolean {
    return evidence.some(item => item.kind !== 'group_and_port' && item.state === 'met');
}

/** The only evidence-to-level decision; consumers project this result. */
export function resolveProcessOwnershipLevel(input: Readonly<{
    samePrincipal: boolean | undefined;
    ownerEnded: boolean;
    evidence: readonly ProcessEvidence[];
    observationsIncomplete: boolean;
}>): ProcessOwnershipLevel {
    if (input.samePrincipal === undefined) return 'unknown';
    const nativeContainer = input.evidence.some(item => item.kind === 'fence' && item.state === 'met' && item.reason === 'linux_container');
    if (!input.samePrincipal && !nativeContainer) return 'not_happier';
    const proof = hasProcessOwnershipProof(input.evidence);
    const likely = input.evidence.some(item => item.kind === 'group_and_port' && item.state === 'met');
    if (proof || likely) return input.ownerEnded ? 'left_behind' : proof ? 'proven' : 'likely';
    return input.observationsIncomplete ? 'unknown' : 'not_happier';
}
