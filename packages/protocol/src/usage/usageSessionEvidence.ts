import { z } from '../zodRuntimePolicy.js';
import { SessionSystemRecordRevisionSchema } from '../sessions/system/records/sessionSystemRecordRevision.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { UsageQuerySchema, usageQueryToAnalyticsRequest, type UsageQuery } from '../inputs/usageQuery.js';
import { SessionReadBatchResultV1Schema } from '../sessions/read/sessionReadBatchV1.js';
import { UsageSessionMessageEvidenceSchema, UsageSessionStateEvidenceSchema,
    type UsageSessionMessageEvidence, type UsageSessionStateEvidence } from './usageWorkEvidence.js';
import { SessionSystemRecordContentSchema } from '../sessions/system/records/sessionSystemRecordContent.js';
import { SessionEffectiveAccessV1Schema } from '../sessions/access/sessionEffectiveAccessV1.js';
import { UsageSessionFactKindV1Schema, getUsageSessionFactKinds } from './usageSessionFactKinds.js';
import { createUsageNdjsonFramer } from './usageNdjson.js';

export const USAGE_SESSION_EVIDENCE_PATH = '/v2/usage/session-evidence';
const NDJSON = 'application/x-ndjson';
const WORK_ACCESS_DICTIONARY = 'work-access=dictionary';
export const USAGE_SESSION_EVIDENCE_STREAM_ACCEPT = `${NDJSON}; ${WORK_ACCESS_DICTIONARY}`;

export function readUsageSessionEvidenceStreamFormat(accept: string | undefined): 'legacy' | 'work-access' | undefined {
    const parameters = accept?.split(',').map(value => value.split(';').map(part => part.trim()))
        .filter(parts => parts[0] === NDJSON);
    if (parameters?.some(parts => parts.includes(WORK_ACCESS_DICTIONARY))) return 'work-access';
    if (parameters?.length) return 'legacy';
}
const UsageWorkFactRevisionsSchema = lazyZodSchema(() => z.strictObject({
    work: z.nullable(SessionSystemRecordRevisionSchema), coach: z.nullable(SessionSystemRecordRevisionSchema),
}));
export type UsageWorkFactRevisions = z.infer<typeof UsageWorkFactRevisionsSchema>;
/** Full Session histories retain relative window identity as its read end advances. */
export function getUsageSessionEvidenceDemandKey(query: UsageQuery, nowMs: number, sessionIds?: readonly string[]): string {
    const request = usageQueryToAnalyticsRequest(query, nowMs);
    const period = request.dateRange;
    const demandPeriod = query.period.relative === undefined
        ? { startMs: period?.startMs ?? 0, endMs: period?.endMs ?? nowMs }
        : { relative: query.period.relative, startMs: period?.startMs ?? 0 };
    return JSON.stringify({ period: demandPeriod,
        filters: request.filters, population: request.population ?? 'all_personal_history',
        sessionIds: sessionIds === undefined ? null : [...new Set(sessionIds)].sort(), includeSessionEvidence: query.includeSessionEvidence,
        includeTranscriptEvidence: query.includeSessionEvidence && query.includeTranscriptEvidence,
        workFactKinds: getUsageSessionFactKinds(query) });
}

const Id = lazyZodSchema(() => z.string().check(z.minLength(1)));
const Time = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export { UsageSessionMessageEvidenceSchema, UsageSessionStateEvidenceSchema } from './usageWorkEvidence.js';

// Host projection demand never changes the Session evidence wire contract.
const UsageSessionEvidenceQuerySchema = lazyZodSchema(() => z.pipe(UsageQuerySchema,
    z.transform(({ includeCoach: _coach, includeQuota: _quota, includeQuotaExactHistory: _quotaExactHistory, includeQuotaPendingWork: _quotaPendingWork,
        deferUnconvertedTranscripts: _deferTranscripts, ...query }) => query)));

export const UsageSessionEvidenceRequestSchema = lazyZodSchema(() => z.strictObject({
    nowMs: Time,
    readWorkFacts: z.optional(z.literal(true)),
    workFactKinds: z.optional(z.array(UsageSessionFactKindV1Schema)),
    requests: z.array(z.strictObject({ query: UsageSessionEvidenceQuerySchema, sessionIds: z.optional(z.array(Id)),
        /** Row-level window question: which of these Sessions belong to the window. Ignored with explicit sessionIds. */
        candidateSessionIds: z.optional(z.array(Id)) })),
}));
export type UsageSessionEvidenceRequest = z.infer<typeof UsageSessionEvidenceRequestSchema>;

const UsageSessionEvidenceWorkFactsSchema = lazyZodSchema(() => z.strictObject({
    session: z.strictObject({ id: Id, seq: Time, createdAt: Time, updatedAt: Time,
        active: z.boolean(), metadataVersion: Time, agentStateVersion: Time, metadataLayoutVersion: Time,
        encryptionMode: z.enum(['plain', 'e2ee']), dataEncryptionKey: z.nullable(z.string()),
        viewerRole: z.enum(['owner', 'recipient']), access: SessionEffectiveAccessV1Schema }),
    records: z.array(z.strictObject({ kind: UsageSessionFactKindV1Schema, content: z.nullable(SessionSystemRecordContentSchema) })),
}));
const UsageSessionEvidenceResultSchema = lazyZodSchema(() => z.safeExtend(SessionReadBatchResultV1Schema, {
    workFacts: z.optional(UsageSessionEvidenceWorkFactsSchema),
    workFactRevisions: z.optional(UsageWorkFactRevisionsSchema),
    stateEvidence: z.optional<z.ZodMiniType<UsageSessionStateEvidence>>(UsageSessionStateEvidenceSchema),
    messageEvidence: z.optional<z.ZodMiniType<UsageSessionMessageEvidence>>(UsageSessionMessageEvidenceSchema), messagesComplete: z.optional(z.boolean()),
}));
const UsageSessionEvidenceHeaderSchema = lazyZodSchema(() => z.strictObject({
    requests: z.array(z.strictObject({ query: UsageSessionEvidenceQuerySchema, sessionIds: z.array(Id) })),
    workAccessDictionary: z.optional(z.literal(true)),
}));
/** Responses correspond positionally to requests, including repeated query identities. */
export const UsageSessionEvidenceResponseSchema = lazyZodSchema(() => z.strictObject({
    requests: UsageSessionEvidenceHeaderSchema.shape.requests,
    results: z.array(UsageSessionEvidenceResultSchema),
}));
export type UsageSessionEvidenceResponse = z.infer<typeof UsageSessionEvidenceResponseSchema>;

const UsageSessionEvidenceDictionaryRowSchema = lazyZodSchema(() => z.extend(UsageSessionEvidenceResultSchema, {
    workFacts: z.optional(z.extend(UsageSessionEvidenceWorkFactsSchema, { session: z.extend(
        z.omit(UsageSessionEvidenceWorkFactsSchema.shape.session, { id: true }), {
            access: z.union([SessionEffectiveAccessV1Schema, Time]),
        }),
    })),
}));

/** Index only already-admitted access projections. Ciphertexts and refused rows pass through. */
export function* projectUsageSessionEvidenceStream(
    response: UsageSessionEvidenceResponse,
    dictionary: boolean,
): Generator<
    z.infer<typeof UsageSessionEvidenceHeaderSchema> | UsageSessionEvidenceResponse['results'][number]
    | z.infer<typeof UsageSessionEvidenceDictionaryRowSchema>,
    void,
    unknown
> {
    yield { requests: response.requests, ...(dictionary ? { workAccessDictionary: true } : {}) };
    const accessIndices = new Map<string, number>();
    for (const row of response.results) {
        if (!dictionary || !row.workFacts) { yield row; continue; }
        const { id: _id, access, ...session } = row.workFacts.session;
        const key = JSON.stringify(access);
        const index = accessIndices.get(key);
        if (index === undefined) accessIndices.set(key, accessIndices.size);
        yield { ...row, workFacts: { ...row.workFacts, session: { ...session, access: index ?? access } } };
    }
}

export { USAGE_HISTORY_OPERATIONS, UsageHistoryReadInputSchema, UsageHistoryReadProgressSchema,
    UsageHistoryReadStateSchema } from '../inputs/usageQuery.js';
export type { UsageHistoryReadInput, UsageHistoryReadProgress, UsageHistoryReadState } from '../inputs/usageQuery.js';

/** Admit one NDJSON record at a time; aggregate opaque histories never form one JSON string. */
export function createUsageSessionEvidenceStreamDecoder(input: Readonly<{
    onRequests: (requests: UsageSessionEvidenceResponse['requests']) => void;
    onResult: (result: UsageSessionEvidenceResponse['results'][number]) => void;
}>): Readonly<{ write: (text: string) => void; finish: () => void }> {
    let headerRead = false;
    let finished = false;
    let accessDictionary: z.infer<typeof SessionEffectiveAccessV1Schema>[] | undefined;
    const framer = createUsageNdjsonFramer();
    const readLine = (line: string) => {
        if (!/\S/.test(line)) return;
        const value: unknown = JSON.parse(line);
        if (!headerRead) {
            const header = UsageSessionEvidenceHeaderSchema.parse(value);
            if (header.workAccessDictionary) accessDictionary = [];
            headerRead = true;
            input.onRequests(header.requests);
        } else if (!accessDictionary) input.onResult(UsageSessionEvidenceResultSchema.parse(value));
        else {
            const { workFacts, ...row } = UsageSessionEvidenceDictionaryRowSchema.parse(value);
            if (!workFacts) { input.onResult(row); return; }
            const { access: entry, ...session } = workFacts.session;
            const access = typeof entry === 'number' ? accessDictionary[entry] : entry;
            if (!access) throw new Error('Invalid Usage Session evidence access reference');
            if (typeof entry !== 'number') accessDictionary.push(entry);
            input.onResult({ ...row, workFacts: { ...workFacts, session: { ...session, id: row.sessionId, access } } });
        }
    };
    return {
        write(text) {
            if (finished) throw new Error('Usage evidence stream already finished');
            for (const line of framer.write(text)) readLine(line);
        },
        finish() {
            if (finished) throw new Error('Usage evidence stream already finished');
            finished = true;
            const line = framer.finish();
            if (line !== undefined) readLine(line);
            if (!headerRead) throw new Error('Missing Usage evidence stream header');
        },
    };
}
