import { SYSTEM_TASK_PROTOCOL_VERSION, type SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import {
    createPersonalHomeRuntimeSpec,
    renderPersonalHomeRuntimeEnv,
} from '@happier-dev/cli-common/firstPartyRuntime/personalHome/runtimeSpec';
import { PERSONAL_HOME_SIGNUP_CLOSURE_ENV } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/signupPolicy';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

import { resolvePreferredPublicReleaseRingLabelForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import type { LOCAL_RELAY_RUNTIME_ACTION_IDS } from '@/sync/ops/actions/homeRuntimeTaskActions';

type LocalRelayRuntimeTaskKind = keyof typeof LOCAL_RELAY_RUNTIME_ACTION_IDS;

export type LocalRelayRuntimePurpose = Readonly<{
    kind: 'personal-home';
    canonicalServerUrl: string;
}>;

export type LocalRelayRuntimeTaskOptions = Readonly<{
    runtimeTarget?: Readonly<{ channel: PublicReleaseRingLabel; mode: 'user' | 'system' }>;
    purpose?: LocalRelayRuntimePurpose;
    anonymousSignupEnabled?: boolean;
    /** Ends an unfinished Home update by putting back the version and data from before it. */
    goBackToPreviousVersion?: true;
    expectedPersonalHomeState?: Readonly<{
        installed: boolean;
        canonicalServerUrl: string | null;
        dataPresent: boolean;
    }>;
    personalHomeOperation?: Readonly<{
        action?: 'recover';
        outputPath?: string;
        archivePath?: string;
        confirmOverwrite?: boolean;
        expectedHomeServerIdentityId?: string;
        /** The Account the hosting desktop makes owner of its ownerless Personal Home. */
        accountId?: string;
    }>;
}>;

const LOCAL_RELAY_RUNTIME_PARAMS = {
    target: { kind: 'local' as const },
    channel: resolvePreferredPublicReleaseRingLabelForCurrentApp(),
    mode: 'user' as const,
};

export function buildLocalRelayRuntimeSystemTaskSpec(
    kind: LocalRelayRuntimeTaskKind,
    options: LocalRelayRuntimeTaskOptions = {},
): SystemTaskSpec {
    if (kind.startsWith('relay.runtime.personal_home.')) {
        const operation = options.personalHomeOperation ?? {};
        const requestedCanonicalServerUrl = options.purpose?.canonicalServerUrl.trim() ?? '';
        if (!requestedCanonicalServerUrl) throw new Error('The inspected Personal Home purpose is required.');
        const operationBase = {
            ...LOCAL_RELAY_RUNTIME_PARAMS,
            ...(options.runtimeTarget ?? {}),
            purpose: { kind: 'personal-home' as const, canonicalServerUrl: requestedCanonicalServerUrl },
        };
        const archivePath = operation.archivePath?.trim() ?? '';
        const outputPath = operation.outputPath?.trim() ?? '';
        let operationParams: Record<string, unknown> = {};
        switch (kind) {
            case 'relay.runtime.personal_home.inspect.v1':
                operationParams = {};
                break;
            case 'relay.runtime.personal_home.backup.v1':
                operationParams = {
                    ...(outputPath ? { outputPath } : {}),
                };
                break;
            case 'relay.runtime.personal_home.verify_backup.v1':
                if (!archivePath) throw new Error('A backup archive path is required.');
                operationParams = { archivePath };
                break;
            case 'relay.runtime.personal_home.restore.v1':
                if (operation.action === 'recover') {
                    operationParams = { action: operation.action };
                    break;
                }
                if (!archivePath) throw new Error('A backup archive path is required.');
                operationParams = {
                    archivePath,
                    ...(operation.confirmOverwrite === true ? { confirmOverwrite: true } : {}),
                    ...(operation.expectedHomeServerIdentityId?.trim()
                        ? { expectedHomeServerIdentityId: operation.expectedHomeServerIdentityId.trim() }
                        : {}),
                };
                break;
            case 'relay.runtime.personal_home.erase.v1':
                operationParams = {};
                break;
            case 'relay.runtime.personal_home.claim_owner.v1': {
                const accountId = operation.accountId?.trim() ?? '';
                if (!accountId) throw new Error('The Account to make owner is required.');
                operationParams = { accountId };
                break;
            }
        }
        return {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            kind,
            params: { ...operationBase, ...operationParams },
        };
    }

    const canonicalServerUrl = options.purpose?.canonicalServerUrl?.trim() ?? '';
    const purpose = canonicalServerUrl
        ? { kind: 'personal-home' as const, canonicalServerUrl }
        : undefined;
    const port = purpose ? Number(new URL(purpose.canonicalServerUrl).port) : Number.NaN;
    const env = purpose && Number.isInteger(port) && port > 0
        ? options.anonymousSignupEnabled === false
            ? PERSONAL_HOME_SIGNUP_CLOSURE_ENV
            : renderPersonalHomeRuntimeEnv({
                spec: createPersonalHomeRuntimeSpec({ canonicalServerUrl }),
                port,
                anonymousSignupEnabled: options.anonymousSignupEnabled,
            })
        : undefined;
    return {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind,
        params: {
            ...LOCAL_RELAY_RUNTIME_PARAMS,
            ...(options.runtimeTarget ?? {}),
            ...(purpose ? { purpose } : {}),
            ...(env ? { env } : {}),
            ...(options.goBackToPreviousVersion ? { goBackToPreviousVersion: true } : {}),
            ...(options.expectedPersonalHomeState
                ? { expectedPersonalHomeState: options.expectedPersonalHomeState }
                : {}),
        },
    };
}
