import {
    createExternalSessionFileObservation,
    createExternalSessionObservationKey,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
    AgentExternalSessionObservationContribution,
    AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';

import { readClaudeProviderIdentityValue } from '../../../../protocol/providerIdentity.js';
import {
    isSafeClaudeJsonlPathSegment,
    lookupClaudeJsonlSessionFileWithStats,
} from './files.js';
import {
    validateClaudeExternalSessionSource,
    type ClaudeExternalSessionSource,
} from './source.js';

const RESOURCE_KEY_PREFIX = 'claude-jsonl-resource-v1:';
const LINK_KEY_PREFIX = 'claude-jsonl-link-v1:';

type ClaudeObservationIdentity = Readonly<{
    source: ClaudeExternalSessionSource;
    configDir: string;
    projectId: string;
    remoteSessionId: string;
}>;
function readRequiredPathSegment(value: unknown, label: string): string {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!isSafeClaudeJsonlPathSegment(normalized)) {
        throw new Error(`Claude observation requires a valid ${label}`);
    }
    return normalized;
}

function resolveIdentity(
    identity: AgentExternalSessionsResolvedIdentity,
    env: NodeJS.ProcessEnv,
): ClaudeObservationIdentity {
    if (identity.source.kind !== 'claudeConfig') {
        throw new Error('provider/source mismatch');
    }
    const sourceProjectId = identity.source.projectId;
    const linkProjectId = identity.linkData.projectId;
    const projectId = readRequiredPathSegment(
        linkProjectId ?? sourceProjectId,
        'project id',
    );
    if (
        typeof sourceProjectId === 'string'
        && sourceProjectId.trim().length > 0
        && sourceProjectId.trim() !== projectId
    ) {
        throw new Error('Claude observation source and link project ids disagree');
    }
    const remoteSessionId = readClaudeProviderIdentityValue(identity.remoteSessionId);
    if (!remoteSessionId || !isSafeClaudeJsonlPathSegment(remoteSessionId)) {
        throw new Error('Claude observation requires a valid native session id');
    }
    const source: ClaudeExternalSessionSource = {
        kind: 'claudeConfig',
        ...(typeof identity.source.configDir === 'string'
            ? { configDir: identity.source.configDir }
            : {}),
        projectId,
    };
    const validation = validateClaudeExternalSessionSource({ source, env });
    if (!validation.ok || validation.source.kind !== 'claudeConfig') {
        throw new Error(validation.ok ? 'provider/source mismatch' : validation.error);
    }
    const configDir = typeof validation.source.configDir === 'string'
        ? validation.source.configDir
        : '';
    if (!configDir) {
        throw new Error('Claude observation requires a canonical config directory');
    }
    return {
        source: validation.source,
        configDir,
        projectId,
        remoteSessionId,
    };
}

export function createClaudeExternalSessionObservationContribution(params: Readonly<{
    env?: NodeJS.ProcessEnv;
    now?: () => number;
}> = {}): AgentExternalSessionObservationContribution {
    const env = params.env ?? process.env;

    return createExternalSessionFileObservation({
        resolveIdentity: (request) => resolveIdentity(request, env),
        describeIdentity({ configDir, projectId, remoteSessionId }) {
            const identity = JSON.stringify([configDir, projectId, remoteSessionId]);
            return {
                resourceKey: createExternalSessionObservationKey(RESOURCE_KEY_PREFIX, identity),
                linkKey: createExternalSessionObservationKey(LINK_KEY_PREFIX, identity),
            };
        },
        async inspectFile(identity, signal) {
            const resolved = await lookupClaudeJsonlSessionFileWithStats({
                source: identity.source, env, remoteSessionId: identity.remoteSessionId, signal,
            });
            if ('code' in resolved || resolved.projectId !== identity.projectId || !resolved.stats.isFile()) return null;
            return { mtimeMs: resolved.stats.mtimeMs, watchFileChanges: { files: [resolved.filePath] } };
        },
        changeObservation: 'watch_file_changes',
        allAxes: false,
        env,
        now: params.now,
    });
}

export const claudeExternalSessionObservationContribution =
    createClaudeExternalSessionObservationContribution();
