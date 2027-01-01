import { z } from 'zod/mini';
import { VOICE_TRANSCRIPT_MEMORY_KV_KEY as VOICE_TRANSCRIPT_MEMORY_KEY } from '@happier-dev/protocol/account/accountJsonKv';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readLegacyVoiceTranscriptEpoch } from '@happier-dev/protocol/voice/settings/voiceSettingsPersistence';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAccountKvJsonTransport } from '@/sync/ops/account/accountKvJsonTransport';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readLocalConversationVoiceSettings, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import type { VoiceConversationScopeMetadata } from './voiceConversationScopeMetadata';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

// Forget applies across carriers in the captured Home/Account, as the 0.2 epoch did.
// The existing Account KV owner supplies encryption, currentness and revision CAS.
export { VOICE_TRANSCRIPT_MEMORY_KEY };
export const hostedVoiceHomeConversationMemoryKey = 'hosted_voice_home';
const memorySchema = z.strictObject({
    v: z.literal(1),
    epoch: z.number().check(z.int(), z.nonnegative()),
    lastConversationIds: z.optional(z.record(z.string(), z.string())),
});
const storedMemorySchema = createStoredReadSchema(memorySchema);

type VoiceTranscriptMemory = z.infer<typeof memorySchema>;
export type VoiceConversationMemorySnapshot = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    version: number;
    memory: VoiceTranscriptMemory;
}>;

export function shouldRememberVoiceConversation(settings: VoiceSettings): boolean {
    const agent = readLocalConversationVoiceSettings(settings).agent;
    return agent.rootSessionPolicy === 'continue' && agent.transcript.persistenceMode === 'persistent';
}

export function voiceConversationMemoryKey(scope: VoiceConversationScopeMetadata, machineId?: string | null): string | null {
    if (scope.kind === 'session_root') return `root:${scope.sessionRootId}`;
    return machineId ? `machine:${machineId}` : null;
}

async function openMemoryTransport(account: LazyActionAccountContext, lifetime: ServerAccountScopeLifetime) {
    const { encryption } = await account.resolveAccountEncryption();
    return createAccountKvJsonTransport({ credentials: account.credentials,
        key: VOICE_TRANSCRIPT_MEMORY_KEY, request: account.request, encryption,
        shouldContinue: () => lifetime.isCurrent() && account.accountLifetime.isCurrent() });
}

async function readMemorySnapshot(
    transport: Awaited<ReturnType<typeof openMemoryTransport>>,
    account: LazyActionAccountContext,
    lifetime: ServerAccountScopeLifetime,
): Promise<VoiceConversationMemorySnapshot> {
    const snapshot = await transport.read();
    const memory = snapshot.version === -1
        ? { v: 1 as const, epoch: readLegacyVoiceTranscriptEpoch(await account.readRawSettings()) }
        : storedMemorySchema.parse(snapshot.value);
    account.assertCurrent();
    if (!lifetime.isCurrent()) throw new Error('voice_agent_account_scope_retired');
    return { lifetime, version: snapshot.version, memory };
}

async function withMemory<T>(
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal | undefined,
    operation: (account: LazyActionAccountContext) => Promise<T>,
    borrowedAccount?: LazyActionAccountContext,
): Promise<T> {
    signal?.throwIfAborted();
    if (!lifetime.isCurrent()) throw new Error('voice_agent_account_scope_retired');
    const account = borrowedAccount ?? await captureLazyActionAccountContext(lifetime.scope.serverId, signal);
    try {
        if (!lifetime.isCurrent() || account.accountId !== lifetime.scope.accountId
            || !areServerProfileIdentifiersEquivalent(account.serverId, lifetime.scope.serverId)) {
            throw new Error('voice_agent_account_scope_retired');
        }
        return await operation(account);
    } finally {
        if (!borrowedAccount) account.dispose();
    }
}

export async function readPersistentVoiceTranscriptEpoch(params: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime;
    signal?: AbortSignal;
    accountContext?: LazyActionAccountContext;
}> = {}): Promise<number> {
    const lifetime = params.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('voice_agent_account_scope_unavailable');
    return await withMemory(lifetime, params.signal, async account => {
        const transport = await openMemoryTransport(account, lifetime);
        return (await readMemorySnapshot(transport, account, lifetime)).memory.epoch;
    }, params.accountContext);
}

export async function readVoiceConversationMemory(
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
): Promise<VoiceConversationMemorySnapshot> {
    return await withMemory(lifetime, signal, async account => {
        const transport = await openMemoryTransport(account, lifetime);
        return await readMemorySnapshot(transport, account, lifetime);
    });
}

async function updateMemory(
    lifetime: ServerAccountScopeLifetime,
    update: (current: VoiceTranscriptMemory, initial: VoiceTranscriptMemory) => VoiceTranscriptMemory | undefined,
    observed?: VoiceConversationMemorySnapshot,
): Promise<number> {
    return await withMemory(lifetime, undefined, async account => {
        const transport = await openMemoryTransport(account, lifetime);
        const snapshot = observed ?? await readMemorySnapshot(transport, account, lifetime);
        let current = snapshot.memory;
        let version = snapshot.version;
        for (;;) {
            account.assertCurrent();
            if (!lifetime.isCurrent()) throw new Error('voice_agent_account_scope_retired');
            const change = update(current, snapshot.memory);
            if (!change) return current.epoch;
            const next = memorySchema.parse(change);
            const result = await transport.compareAndSet(next, version);
            if (result.success) return next.epoch;
            // Reconcile only an actual CAS conflict, using the KV owner's winner.
            version = result.version;
            current = version === -1 ? { v: 1, epoch: snapshot.memory.epoch } : storedMemorySchema.parse(result.value);
        }
    });
}

export async function rememberVoiceConversation(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    key: string;
    sessionId: string;
    observed?: VoiceConversationMemorySnapshot;
}>): Promise<void> {
    const { lifetime, key, sessionId, observed } = params;
    if (observed && (!observed.lifetime.isCurrent()
        || observed.lifetime.scope.accountId !== lifetime.scope.accountId
        || !areServerProfileIdentifiersEquivalent(observed.lifetime.scope.serverId, lifetime.scope.serverId))) return;
    if (observed?.memory.lastConversationIds?.[key] === sessionId) return;
    await updateMemory(lifetime, (current, initial) => {
        if (current.epoch !== initial.epoch || current.lastConversationIds?.[key] === sessionId) return;
        return { ...current, lastConversationIds: { ...current.lastConversationIds, [key]: sessionId } };
    }, observed);
}

export async function advancePersistentVoiceTranscriptEpoch(lifetime: ServerAccountScopeLifetime): Promise<number> {
    return await updateMemory(lifetime, current => ({ v: 1, epoch: current.epoch + 1 }));
}
