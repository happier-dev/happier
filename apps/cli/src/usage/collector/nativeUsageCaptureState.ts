import { z } from 'zod/mini';
import { z as zMini } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PluginContributionIdentityV1Schema } from '@happier-dev/protocol/plugins/contribution-identity';
import { ExternalSessionsSourceSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { AgentExternalSessionAccountingObservationSchema, AgentExternalSessionAccountingCoverageSchema } from '@happier-dev/protocol/sessions/external/accounting';
import { UsageNativeSessionLinkSchema, UsageNativeSourceCoverageSequenceSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageSourceImportV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { logger } from '@/ui/logger';
import { openProtectedLocalStateFileWithStats, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';

export const NativeUsageCaptureAuthoritySchema = z.strictObject({
    serverId: z.string().check(z.minLength(1)), accountId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)),
});
export type NativeUsageCaptureAuthority = z.infer<typeof NativeUsageCaptureAuthoritySchema>;

const NativeUsagePendingObservationSchema = (<T extends z.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(zMini.safeExtend(AgentExternalSessionAccountingObservationSchema, {
    projectKey: z.optional(z.string().check(z.minLength(1))),
    workspaceId: z.optional(z.string().check(z.minLength(1))),
    alternateSessionSourceFields: z.optional(z.array(z.nullable(AgentExternalSessionAccountingObservationSchema.shape.sessionSourceFields))),
}));

export const NativeUsageCaptureSourceSchema = z.strictObject({
    sourceId: z.string().check(z.minLength(1)),
    accountingSources: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
    agent: asHostProtocolZod(PluginContributionIdentityV1Schema),
    source: ExternalSessionsSourceSchema,
    sourceKey: z.string().check(z.minLength(1)),
    root: z.nullable(z.string()),
    rootKind: z.optional(z.enum(['default', 'configured', 'materialized', 'override'])),
    supported: z.boolean(),
    consented: z.boolean(),
    cursor: z.optional(z.string()),
    pending: z.array(NativeUsagePendingObservationSchema),
    threadLinks: z.optional(z.record(z.string(), z.nullable(asHostProtocolZod(UsageNativeSessionLinkSchema)))),
    coverage: z.optional(AgentExternalSessionAccountingCoverageSchema),
    coverageSequence: z.optional(asHostProtocolZod(UsageNativeSourceCoverageSequenceSchema)),
    asOf: z.optional(z.number().check(z.int(), z.nonnegative())),
    error: z.optional(z.string()),
    latestImport: z.optional(asHostProtocolZod(UsageSourceImportV1Schema)),
});
export type NativeUsageCaptureSource = z.infer<typeof NativeUsageCaptureSourceSchema>;
export const NativeUsageCaptureStateSchema = z.strictObject({
    v: z.literal(1), authority: NativeUsageCaptureAuthoritySchema,
    sources: z.array(NativeUsageCaptureSourceSchema),
});
export type NativeUsageCaptureState = z.infer<typeof NativeUsageCaptureStateSchema>;
const StoredNativeUsageCaptureStateSchema = createStoredReadSchema(NativeUsageCaptureStateSchema);
// The collector owns the typed sources. Check the envelope without copying its rows again.
const NativeUsageCaptureWriteEnvelopeSchema = z.extend(NativeUsageCaptureStateSchema, {
    sources: z.custom<NativeUsageCaptureSource[]>(Array.isArray),
});
export type NativeUsageCaptureStore = Readonly<{
    load(): Promise<NativeUsageCaptureState>;
    save(state: NativeUsageCaptureState, commitStartedAtMs?: number): Promise<void>;
}>;

export function createNativeUsageCaptureStore(input: Readonly<{
    path: string; authority: NativeUsageCaptureAuthority; storage: DeviceLocalSecretStorage;
}>): NativeUsageCaptureStore {
    let sealedBytes = 0;
    let largeLoadStartedAtMs: number | undefined;
    // Report large legacy custody while it exceeds one Home upload window.
    const reportLargeCustody = () => sealedBytes >= SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1;
    const pendingRows = (state: NativeUsageCaptureState) => state.sources.reduce((total, source) => total + source.pending.length, 0);
    function validate(state: NativeUsageCaptureState): NativeUsageCaptureState {
        if (state.authority.serverId !== input.authority.serverId
            || state.authority.accountId !== input.authority.accountId
            || state.authority.machineId !== input.authority.machineId) {
            throw new Error('Native accounting custody authority mismatch');
        }
        return state;
    }
    return {
        async load() {
            largeLoadStartedAtMs = undefined;
            const startedAtMs = performance.now();
            let ciphertext: string;
            try {
                const { handle, stats } = await openProtectedLocalStateFileWithStats(input.path, 'r');
                try {
                    sealedBytes = stats.size;
                    if (reportLargeCustody()) {
                        logger.warnLocalFile('[USAGE] Loading large pending accounting state', { sealedBytes, pendingRows: null });
                        logger.flushSync();
                    }
                    ciphertext = await handle.readFile('utf8');
                } finally { await handle.close(); }
            } catch (error) {
                if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
                    return { v: 1, authority: input.authority, sources: [] };
                }
                throw error;
            }
            const value = input.storage.openJson({ purpose: 'usage_accounting_capture', ciphertext });
            if (value === null) throw new Error('Invalid sealed native accounting custody');
            const state = validate(StoredNativeUsageCaptureStateSchema.parse(value));
            if (reportLargeCustody()) {
                largeLoadStartedAtMs = startedAtMs;
                logger.warnLocalFile('[USAGE] Loaded large pending accounting state', {
                    sealedBytes, pendingRows: pendingRows(state), loadMs: Math.round(performance.now() - startedAtMs),
                });
                logger.flushSync();
            }
            return state;
        },
        async save(state, commitStartedAtMs) {
            const startedAtMs = performance.now();
            const largeCheckpoint = reportLargeCustody();
            if (largeCheckpoint) {
                logger.warnLocalFile('[USAGE] Saving pending accounting drain checkpoint', { sealedBytes, pendingRows: pendingRows(state) });
                logger.flushSync();
            }
            NativeUsageCaptureWriteEnvelopeSchema.parse(state);
            const ciphertext = input.storage.sealJson({ purpose: 'usage_accounting_capture', value: validate(state) });
            await writeProtectedLocalStateFileAtomic(input.path, ciphertext);
            sealedBytes = ciphertext.length;
            if (largeCheckpoint) {
                const finishedAtMs = performance.now();
                logger.warnLocalFile('[USAGE] Saved pending accounting drain checkpoint', {
                    sealedBytes, pendingRows: pendingRows(state), saveMs: Math.round(finishedAtMs - startedAtMs),
                    commitMs: Math.round(finishedAtMs - (commitStartedAtMs ?? startedAtMs)),
                    ...(largeLoadStartedAtMs === undefined ? {} : { loadToFirstSaveMs: Math.round(finishedAtMs - largeLoadStartedAtMs) }),
                });
                largeLoadStartedAtMs = undefined;
            }
        },
    };
}
