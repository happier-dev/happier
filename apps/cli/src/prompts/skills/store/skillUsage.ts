import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { StoredCredentials } from '@/persistence';
import { planSkillUsageWriteV1 } from '@happier-dev/protocol/prompts/library/skills/skillUsageV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActivePromptLibraryRecord, refreshActivePromptLibraryCatalogAfterChange } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { captureServerHttpBaseUrl, normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';

export type SkillUsageAccount = Readonly<{ accountId: string; serverHttpBaseUrl: string; serverId?: string }>;
export type RecordSkillUseInput = Readonly<{ skillIds: readonly string[]; account: SkillUsageAccount }>;

/** Daemon-owned, best-effort facts; network work never enters the filesystem store queue. */
export function createSkillUsageRecorder(input: Readonly<{ credentials: StoredCredentials; signal?: AbortSignal }>) {
    const installedScopeKey = resolveAccountSettingsScopeKey(input.credentials);
    const installedAccountId = readAccountIdFromToken(input.credentials.token);
    const installedServerId = configuration.activeServerId;
    const readInstalledServerHttpBaseUrl = captureServerHttpBaseUrl();
    return {
        async recordSkillUse(request: RecordSkillUseInput, admitted?: Readonly<{
            operationContext: SavedSecretOperationContextV1;
            signal?: AbortSignal;
        }>): Promise<void> {
            const operationContext = admitted?.operationContext;
            const credentials = operationContext?.credentials ?? input.credentials;
            const accountId = operationContext ? readAccountIdFromToken(credentials.token) : installedAccountId;
            if (request.skillIds.length === 0 || !accountId || request.account.accountId !== accountId) return;
            const serverHttpBaseUrl = operationContext?.serverHttpBaseUrl ?? readInstalledServerHttpBaseUrl();
            const serverId = request.account.serverId;
            const matchesHome = operationContext || serverId === undefined
                ? normalizeServerHttpBaseUrl(request.account.serverHttpBaseUrl) === serverHttpBaseUrl
                : await isServerProfileHomeIdentity(installedServerId, serverId);
            const scopeKey = operationContext ? operationContext.readSnapshot()?.scopeKey : installedScopeKey;
            if (!matchesHome || !scopeKey) return;
            await recordSkillUse({ skillIds: request.skillIds, credentials, scopeKey, serverHttpBaseUrl,
                operationContext, signal: admitted?.signal ?? input.signal });
        },
    };
}
export type SkillUsageRecorder = ReturnType<typeof createSkillUsageRecorder>;

/** The selected skill's operation owns both its Account and its Home. */
export async function recordAdmittedSkillUse(
    skillIds: readonly string[], operationContext: SavedSecretOperationContextV1, signal?: AbortSignal,
): Promise<void> {
    const scopeKey = operationContext.readSnapshot()?.scopeKey;
    if (!scopeKey || skillIds.length === 0) return;
    await recordSkillUse({ skillIds, operationContext, scopeKey, signal, credentials: operationContext.credentials,
        serverHttpBaseUrl: operationContext.serverHttpBaseUrl });
}

// Only overlapping observations share a reservation. The stored row owns
// the daily interval; a failed attempt is never a stored usage fact.
const inFlight = new Set<string>();
async function recordSkillUse(input: Readonly<{
    skillIds: readonly string[];
    credentials: StoredCredentials;
    scopeKey: string;
    serverHttpBaseUrl: string;
    operationContext?: SavedSecretOperationContextV1;
    signal?: AbortSignal;
}>): Promise<void> {
    const { skillIds: observedSkillIds, credentials, scopeKey, serverHttpBaseUrl, operationContext, signal } = input;
    const reserved: string[] = [];
    try {
        // The daemon constructs this recorder before warming Account settings.
        // Capture the admitted lifetime for each observation, not at startup;
        // the row store still fences retirement throughout that observation.
        const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
        const storeInput = { credentials, signal, operationContext };
        const demand = { ...storeInput, scopeKey, lifetimeToken, key: 'skill-usage' } as const;
        await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
            const store = createCliPromptLibraryStore(storeInput);
            const read = await prepareActivePromptLibraryRecord(demand);
            if (read.status !== 'ready' || read.record.key !== 'skill-usage') return;
            const nowMs = Date.now();
            const reservationKey = (skillId: string) => JSON.stringify([scopeKey, skillId]);
            const skillIds = [...new Set(observedSkillIds)].filter(id => !inFlight.has(reservationKey(id)));
            const value = planSkillUsageWriteV1({ row: read.record.value, skillIds, nowMs });
            if (!value) return;
            // Reserve before the awaited CAS boundary so another observation
            // cannot repeat this attempt; failures never claim a stored use.
            for (const id of skillIds) {
                if (value.lastUsedAt[id] !== nowMs) continue;
                const reservation = reservationKey(id);
                inFlight.add(reservation);
                reserved.push(reservation);
            }
            const source = read.revision === 'absent' ? await store.readSourceSnapshot() : undefined;
            const result = await store.writeRecord({
                record: { key: 'skill-usage', value },
                expectedRevision: read.revision,
                ...(source ? { sourceSettingsVersion: source.version } : {}),
            });
            if (result.status === 'updated' || result.status === 'conflict') {
                // Both receipts require a fresh row before another use can plan.
                // The existing publication owner withdraws stale reads immediately.
                if (operationContext) await prepareActivePromptLibraryRecord({ ...demand, refresh: true });
                else await refreshActivePromptLibraryCatalogAfterChange({ credentials, scopeKey, lifetimeToken });
            }
        });
    } catch {
        // An unavailable/retired Account or lost receipt drops this observation; no replay.
    } finally {
        for (const id of reserved) inFlight.delete(id);
    }
}
