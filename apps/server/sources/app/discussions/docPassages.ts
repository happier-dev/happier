import { DiscussionReplyTargetV1Schema, type DiscussionCanvasNodeReplyTargetV1, type DiscussionDocPassageReplyTargetV1, type DiscussionReplyTargetV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DiscussionMessageContentV1StoredSchema } from '@happier-dev/protocol/discussions/content';
import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { mayInjectResourceContextInTx, type ContextDisclosureResource } from '@/app/session/access/sessionContextInjection';
import { readArtifactForCallerInTx, resolveArtifactAudienceInTx } from '@/app/artifacts/artifactAccessService';
import { artifactContextStorageAdapter } from '@/app/artifacts/artifactContextInjection';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';
import { getDbProviderFromEnv, prismaRuntime as sql } from '@/storage/prisma';
import { discussionJsonText, discussionSqlName as name } from './readSql';

export type DiscussionDocSource = DiscussionDocPassageReplyTargetV1['doc'];
export type DiscussionArtifactSource = (DiscussionDocSource & { kind?: never })
    | (DiscussionCanvasNodeReplyTargetV1['canvas'] & { kind: 'canvas' });

export function discussionArtifactSource(target?: DiscussionReplyTargetV1 | null): DiscussionArtifactSource | null {
    if (target?.kind === 'doc_passage') return target.doc;
    if (target?.kind === 'canvas_node') return { kind: 'canvas', ...target.canvas };
    return null;
}

/** Admit the source's full publication cohort before its parent; the reader below still decides disclosure. */
export async function readDiscussionDocSourceAuthorityAccountIdsInTx(tx: Tx, source: DiscussionArtifactSource | null): Promise<string[]> {
    if (!source) return [];
    return resolveArtifactAudienceInTx(tx, source.ref.artifactId);
}

type DiscussionReplyTargetInput = Readonly<{ discussionId: string; replyTarget?: DiscussionReplyTargetV1 }>;

/** Fresh appends use the same parent row for source ancestry and participant addressing. */
export async function resolveDiscussionReplyTargetInTx(tx: Tx, input: DiscussionReplyTargetInput & Readonly<{
    includeParentProducer?: boolean;
}>): Promise<DiscussionResult<Readonly<{ source: DiscussionArtifactSource | null; parentProducerV1?: unknown }>>> {
    if (input.replyTarget?.kind !== 'message') return discussionSuccess({ source: discussionArtifactSource(input.replyTarget) });
    const parent = await tx.discussionMessage.findFirst({ where: { discussionId: input.discussionId, id: input.replyTarget.messageId },
        select: { id: true, replyTargetV1: true, producerV1: input.includeParentProducer === true } });
    if (!parent) return discussionFailure('discussion_invalid_reply_target');
    const resolved = await resolveDiscussionDocSourcesInTx(tx, { discussionId: input.discussionId, messages: [parent] });
    return resolved.ok ? discussionSuccess({ source: resolved.value.get(parent.id) ?? null, parentProducerV1: parent.producerV1 }) : resolved;
}

/** Cohort preflight and source consumers only need the inherited Artifact identity. */
export async function resolveDiscussionDocTargetInTx(tx: Tx, input: DiscussionReplyTargetInput): Promise<DiscussionResult<DiscussionArtifactSource | null>> {
    const target = await resolveDiscussionReplyTargetInTx(tx, input);
    return target.ok ? discussionSuccess(target.value.source) : target;
}

/** Resolve root inheritance in batches, including roots outside the requested page. */
export async function resolveDiscussionDocSourcesInTx(tx: Tx, input: Readonly<{
    discussionId: string;
    /** Read projection reuses this same ancestry walk for Session-quoted roots. */
    rootMessageIds?: Map<string, string>;
}> & (Readonly<{ messages: readonly Readonly<{ id: string; replyTargetV1: unknown }>[]; admittedMessages?: never }>
    | Readonly<{ admittedMessages: readonly Readonly<{ id: string; replyTargetV1: ReturnType<typeof DiscussionReplyTargetV1Schema.parse> | null }>[]; messages?: never }>)
): Promise<DiscussionResult<ReadonlyMap<string, DiscussionArtifactSource | null>>> {
    const targets = new Map<string, ReturnType<typeof DiscussionReplyTargetV1Schema.parse> | null>(
        input.admittedMessages?.map(row => [row.id, row.replyTargetV1]));
    const messages = input.admittedMessages ?? input.messages!;
    let rows: readonly Readonly<{ id: string; replyTargetV1: unknown }>[] = input.messages ?? [];
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    for (;;) {
        for (const row of rows) {
            const parsed = row.replyTargetV1 == null ? null : DiscussionReplyTargetV1Schema.safeParse(row.replyTargetV1);
            if (parsed && !parsed.success) return discussionFailure('discussion_invalid_reply_target');
            targets.set(row.id, parsed?.success ? parsed.data : null);
        }
        const missing = [...new Set([...targets.values()].flatMap(target =>
            target?.kind === 'message' && !targets.has(target.messageId) ? [target.messageId] : []))];
        if (missing.length === 0) break;
        if (provider === 'mysql') {
            // MySQL's configured recursive-CTE depth can reject valid deep
            // threads. Retain its existing transport; PG/SQLite recurse below.
            const fetched: Array<{ id: string; replyTargetV1: unknown }> = [];
            for (const idChunk of portableQueryChunks({ values: missing, bindingsPerValue: 1, fixedBindings: 1 })) {
                fetched.push(...await tx.discussionMessage.findMany({
                    where: { discussionId: input.discussionId, id: { in: [...idChunk] } },
                    select: { id: true, replyTargetV1: true },
                }));
            }
            rows = fetched;
            if (rows.length !== missing.length) return discussionFailure('discussion_invalid_reply_target');
            continue;
        }
        // One JSON parameter avoids PostgreSQL's 32,767-bind boundary,
        // regardless of the number of roots or ancestor depth.
        const ids = JSON.stringify(missing);
        const seeds = provider === 'sqlite' ? sql.sql`SELECT value AS id FROM json_each(${ids})`
            : sql.sql`SELECT value AS id FROM jsonb_array_elements_text(${ids}::jsonb)`;
        const inherited: { id: string; replyTargetV1: unknown }[] = await tx.$queryRaw(sql.sql`WITH RECURSIVE ancestors(id) AS (
            ${seeds}
            UNION
            SELECT parent.${name('id')} FROM ancestors a
            JOIN ${name('DiscussionMessage')} m ON m.${name('id')} = a.id AND m.${name('discussionId')} = ${input.discussionId}
            JOIN ${name('DiscussionMessage')} parent ON parent.${name('id')} = ${discussionJsonText(sql.sql`m.${name('replyTargetV1')}`, ['messageId'])}
                AND parent.${name('discussionId')} = ${input.discussionId}
            WHERE ${discussionJsonText(sql.sql`m.${name('replyTargetV1')}`, ['kind'])} = 'message'
        ) SELECT m.${name('id')}, m.${name('replyTargetV1')} FROM ${name('DiscussionMessage')} m
            JOIN ancestors a ON a.id = m.${name('id')} WHERE m.${name('discussionId')} = ${input.discussionId}`);
        // Raw SQLite JSON arrives as text; PG returns its native JSON value.
        try {
            for (const row of inherited) {
                if (targets.has(row.id)) continue;
                const value = provider === 'sqlite' && typeof row.replyTargetV1 === 'string' ? JSON.parse(row.replyTargetV1) as unknown : row.replyTargetV1;
                const parsed = value == null ? null : DiscussionReplyTargetV1Schema.safeParse(value);
                if (parsed && !parsed.success) return discussionFailure('discussion_invalid_reply_target');
                targets.set(row.id, parsed?.success ? parsed.data : null);
            }
        } catch { return discussionFailure('discussion_invalid_reply_target'); }
        if (missing.some(id => !targets.has(id)) || [...targets.values()].some(target => target?.kind === 'message' && !targets.has(target.messageId))) {
            return discussionFailure('discussion_invalid_reply_target');
        }
        break;
    }
    const sources = new Map<string, DiscussionArtifactSource | null>();
    // Resolve each captured node once. Null marks a node on the current walk.
    // Resolved roots always carry an ID, even without a Doc source.
    const roots = new Map<string, { id: string; source: DiscussionArtifactSource | null } | null>();
    const path: string[] = [];
    for (const row of messages) {
        let id = row.id;
        let root = roots.get(id);
        while (root === undefined) {
            roots.set(id, null);
            path.push(id);
            const target = targets.get(id);
            if (target?.kind !== 'message') {
                root = { id, source: discussionArtifactSource(target) };
                break;
            }
            id = target.messageId;
            root = roots.get(id);
        }
        if (root === null) return discussionFailure('discussion_invalid_reply_target');
        for (const visitedId of path) roots.set(visitedId, root);
        path.length = 0;
        input.rootMessageIds?.set(row.id, root.id);
        sources.set(row.id, root.source);
    }
    return discussionSuccess(sources);
}

/** A decoded plain payload cannot claim a different Doc from its admitted root. */
export function validateDiscussionDocContentSource(input: Readonly<{
    content: StrictSessionStoredMessageContentEnvelope; source: DiscussionArtifactSource | null; root: boolean;
}>): boolean {
    if (input.content.t === 'encrypted') return true;
    const parsed = DiscussionMessageContentV1StoredSchema.safeParse(input.content.v);
    if (!parsed.success) return false;
    const value = parsed.data;
    if ('kind' in value && (value.kind === 'canvas_node_comment' || value.kind === 'canvas_edit_proposal')) {
        const node = value.kind === 'canvas_node_comment' ? value.node : value.proposal.target;
        return input.source?.kind === 'canvas' && node.ref.artifactId === input.source.ref.artifactId
            && (!input.root || (node.baseRevision.headerVersion === input.source.revision.headerVersion
                && node.baseRevision.bodyVersion === input.source.revision.bodyVersion));
    }
    const passage = 'kind' in value
        ? value.kind === 'doc_passage_comment' ? value.passage : value.kind === 'doc_edit_proposal' ? value.proposal.target : null : null;
    if (!passage) return !input.root;
    // Both references are admitted on this authenticated Home. Profile labels
    // can differ across clients; the stored Artifact identity is authoritative.
    if (!input.source || input.source.kind === 'canvas' || passage.ref.artifactId !== input.source.ref.artifactId) return false;
    // A redo proposal may use a later revision in the same thread. A new root
    // binds its full source basis; replies inherit the original root identity.
    return !input.root || (passage.revision.headerVersion === input.source.revision.headerVersion
        && passage.revision.bodyVersion === input.source.revision.bodyVersion);
}

/** Quote writes and executable reads both reuse G's current source→destination policy. */
export async function admitDiscussionDocSourceInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication: SessionAccessAuthentication;
    source: DiscussionArtifactSource | null; destination?: ContextDisclosureResource; requireEdit?: boolean;
}>): Promise<DiscussionResult<void>> {
    if (!input.source) return discussionSuccess(undefined);
    const read = await readArtifactForCallerInTx(tx, { actorAccountId: input.actorAccountId, artifactId: input.source.ref.artifactId });
    if (!read.ok) return discussionFailure('discussion_content_unavailable');
    if (input.requireEdit && !hasResourceAccessLevelV1(read.artifact.access, 'edit')) {
        return discussionFailure('discussion_publication_read_only');
    }
    if (input.source.kind === 'canvas' && read.artifact.kindHint !== DESIGN_WORK_ARTIFACT_KIND_V1
        && read.artifact.kindHint !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) {
        return discussionFailure('discussion_invalid_reply_target');
    }
    if (input.destination) {
        const disclosure = await mayInjectResourceContextInTx(tx, { configuringAccountId: input.actorAccountId,
            authentication: input.authentication,
            source: { kind: 'resource', resourceId: input.source.ref.artifactId, adapter: artifactContextStorageAdapter },
            destination: input.destination });
        if (!disclosure.ok) return discussionFailure('discussion_access_forbidden');
    }
    return discussionSuccess(undefined);
}
