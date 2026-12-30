import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';

import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import type { PersistedSpawnAttempt } from './custodyPersistence';

type Attempt = Pick<PersistedSpawnAttempt, 'scope' | 'machineId' | 'targetFingerprint' | 'userAttemptId' | 'nonce'>;

export type ManualSpawnCommittedSession = Pick<V2SessionRecord, 'id' | 'dataEncryptionKey'>;

type ResumePublication = (
    account: LazyActionAccountContext,
    session: ManualSpawnCommittedSession | null,
    signal?: AbortSignal,
) => Promise<ActionExecuteResult>;

const publications = new Map<string, { resume: ResumePublication; release(): void }>();

function publicationKey(attempt: Attempt): string {
    return serverAccountScopedResourceKey(attempt.scope, attempt.machineId, attempt.targetFingerprint, attempt.userAttemptId, attempt.nonce);
}

export function readManualSpawnPublication(attempt: Attempt): ResumePublication | undefined {
    return publications.get(publicationKey(attempt))?.resume;
}

export function retainManualSpawnPublication(attempt: Attempt, lifetime: ServerAccountScopeLifetime, resume: ResumePublication): () => void {
    const key = publicationKey(attempt);
    publications.get(key)?.release();
    const entry = { resume, release };
    let retirement: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;
    function release() {
        if (publications.get(key) === entry) publications.delete(key);
        retirement?.dispose();
    }
    if (lifetime.isCurrent()) {
        publications.set(key, entry);
        retirement = lifetime.onRetire(release);
    }
    return release;
}

export function dropManualSpawnPublication(attempt: Attempt): void {
    publications.get(publicationKey(attempt))?.release();
}
