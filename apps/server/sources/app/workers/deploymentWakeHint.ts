export type HostedDeploymentWakeHint =
    | Readonly<{ kind: 'generic' }>
    | Readonly<{ kind: 'enqueue'; environmentId: string; deploymentId: string }>
    | Readonly<{ kind: 'cancel'; environmentId: string; deploymentId: string }>
    | Readonly<{ kind: 'target'; deploymentId: string }>;

/** Encode exact Environment and receipt identity for hosted deployment wakes. */
export function formatHostedDeploymentWakeHint(
    kind: 'enqueue' | 'cancel',
    environmentId: string,
    deploymentId: string,
): string {
    return `${kind}:${environmentId}:${deploymentId}`;
}

/** Decode a hosted deployment wake hint; unkeyed or malformed hints fall back to generic recovery. */
export function parseHostedDeploymentWakeHint(hint?: string): HostedDeploymentWakeHint {
    if (!hint) return { kind: 'generic' };
    const first = hint.indexOf(':');
    const second = first > 0 ? hint.indexOf(':', first + 1) : -1;
    if (first > 0 && second > first + 1 && second < hint.length - 1) {
        const kind = hint.slice(0, first);
        if (kind === 'enqueue' || kind === 'cancel') {
            return {
                kind,
                environmentId: hint.slice(first + 1, second),
                deploymentId: hint.slice(second + 1),
            };
        }
    }
    return { kind: 'target', deploymentId: hint };
}
