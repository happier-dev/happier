import { parseScmRemoteUrl, type ScmTransportIdentityV1 } from '@happier-dev/plugin-sdk/scm';

import type {
  ScmOperationErrorCode,
  ScmRemoteRequest,
} from '@happier-dev/plugin-sdk/scm';
import {
  mapGitScmErrorCode } from '@happier-dev/plugin-sdk/scm/backend';
import {
  normalizeScmRemoteRequest,
} from '@happier-dev/plugin-sdk/scm';

export function buildGitPublishArgs(request: Readonly<{ remote: string; branch: string }>): string[] {
    return ['push', '--no-verify', '--set-upstream', request.remote, request.branch];
}

export function buildGitPushArgs(request: Readonly<Pick<ScmRemoteRequest, 'remote' | 'branch' | 'pushMode' | 'expectedRemoteOid'>>): string[] {
    if (request.pushMode === 'force_with_lease') {
        const ref = request.branch?.startsWith('refs/heads/') ? request.branch : `refs/heads/${request.branch}`;
        // Normalization requires the exact lease target and object identity.
        return ['-c', `remote.${request.remote}.mirror=false`, 'push', '--no-verify', '--no-mirror', '--no-follow-tags', `--force-with-lease=${ref}:${request.expectedRemoteOid}`, request.remote!, `HEAD:${ref}`];
    }
    const args = ['push', '--no-verify'];
    if (request.remote) {
        args.push(request.remote);
        if (request.branch) args.push(request.branch);
        return args;
    }
    if (request.branch) {
        args.push('origin', request.branch);
    }
    return args;
}

export function buildGitPullCommand(request: Readonly<Pick<ScmRemoteRequest, 'remote' | 'branch' | 'reconcile'>>) {
    const args = request.reconcile === 'rebase'
        ? ['pull', '--rebase', '--ff', '--no-autostash']
        : request.reconcile === 'merge'
            ? ['pull', '--no-rebase', '--ff', '--no-edit', '--no-autostash']
            : ['pull', '--ff-only', '--no-rebase', '--no-autostash'];
    const remote = request.remote ?? (request.branch ? 'origin' : undefined);
    if (remote) args.push(remote);
    if (request.branch) args.push(request.branch);
    return { remote, args };
}
export { normalizeScmRemoteRequest };

export function mapGitErrorCode(stderr: string): ScmOperationErrorCode {
    return mapGitScmErrorCode(stderr);
}

const IMPLIED_TRANSPORT_PORTS: Readonly<Record<'https:' | 'ssh:', number>> = Object.freeze({
    'https:': 443,
    'ssh:': 22,
});

/**
 * The endpoint a remote actually reaches, with the transport's own default folded away so
 * `ssh://git@forge.example:22/team/repo` and `git@forge.example:team/repo` stay one target.
 * Any other port is a different deployment and must not compare equal.
 */
function readRemoteEndpointPort(identity: ScmTransportIdentityV1): number | null {
    if (identity.syntax === 'scp') return null;
    return identity.port === IMPLIED_TRANSPORT_PORTS[identity.protocol] ? null : identity.port;
}

export function sameGitRemoteTarget(left: string, right: string): boolean {
    if (left === right) return true;
    const leftParsed = parseScmRemoteUrl(left);
    const rightParsed = parseScmRemoteUrl(right);
    return leftParsed !== null
        && rightParsed !== null
        && leftParsed.host === rightParsed.host
        && readRemoteEndpointPort(leftParsed) === readRemoteEndpointPort(rightParsed)
        && leftParsed.path === rightParsed.path;
}
