import { isDeepStrictEqual } from 'node:util';
import { computeSavedDatabaseQueryContentDigestV1, type SavedDatabaseQueryRefV1, type SavedDatabaseQueryV1 } from '@happier-dev/database-protocol/v1';
import type { DatabaseStatementV1 } from '@happier-dev/plugin-sdk/database';
import { decryptString, encryptString } from '@/modules/encrypt';
import { inTx } from '@/storage/inTx';
import type { HostedDataViewPublishInputV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAccessInTx, resolveArtifactAccessWithTimestampsInTx } from '@/app/artifacts/artifactAccessService';

type DatabaseSource = Readonly<{
    kind: 'database_query';
    savedQuery: SavedDatabaseQueryRefV1;
    contentDigest: string;
    engine: 'postgresql' | 'mysql';
    credentialResourceId: string;
    credentialRevision: number;
    definition: Readonly<{ statement: DatabaseStatementV1;
        connectionRef: SavedDatabaseQueryV1['connectionRef'];
        parameters: SavedDatabaseQueryV1['parameters'] }>;
}>;
type AnalyticsSource = Readonly<{ kind: 'analytics_view'; definition: Readonly<Record<string, unknown>> }>;
export type HostedDataViewSource = DatabaseSource | AnalyticsSource;
export type PublishHostedDataViewInput = Readonly<{
    actorAccountId: string;
    viewArtifactId: string;
    id: string;
    expectedRevision?: number;
    viewRevision: number;
    visibleTeamId?: string | null;
    source: HostedDataViewSource;
    deliveryIntent?: HostedDataViewPublishInputV1['deliveryIntent'];
    consent: Readonly<{ cloudMayReadSource: boolean; cloudMayReadDatabaseLogin?: boolean }>;
}>;

type PublicationError = 'data_view_invalid_request' | 'data_view_consent_required' | 'data_view_access_denied' | 'data_view_not_found'
    | 'data_view_revision_conflict' | 'needs_machine_or_cloud_delivery_consent';
type PublicationResult = Readonly<{ ok: true; id: string; revision: number }>
    | Readonly<{ ok: false; code: PublicationError }>;

const ROW_LIMIT = 1000;
const OUTPUT_BYTES_LIMIT = 65536;

/** Publishes a client-admitted definition to the Cloud after its explicit consent. */
export async function publishHostedDataView(input: PublishHostedDataViewInput): Promise<PublicationResult> {
    if (!input.id) return { ok: false, code: 'data_view_invalid_request' };
    // Source read consent grants no outgoing delivery for a rule or destination.
    if (input.deliveryIntent !== undefined) return { ok: false, code: 'needs_machine_or_cloud_delivery_consent' };
    if (!input.consent.cloudMayReadSource || (input.source.kind === 'database_query' && !input.consent.cloudMayReadDatabaseLogin)) {
        return { ok: false, code: 'data_view_consent_required' };
    }
    return inTx(async tx => {
        await acquireArtifactPublicationLocksInTx(tx, input.viewArtifactId, [input.actorAccountId]);
        const sourceContentDigest = input.source.kind === 'database_query'
            ? computeSavedDatabaseQueryContentDigestV1({
                connectionRef: input.source.definition.connectionRef,
                sql: input.source.definition.statement.sql,
                parameters: input.source.definition.parameters,
            })
            : null;
        if (input.source.kind === 'database_query' && sourceContentDigest !== input.source.contentDigest) {
            return { ok: false, code: 'data_view_revision_conflict' };
        }
        const existing = await tx.dataView.findUnique({ where: { id: input.id } });
        if (existing && existing.accountId !== input.actorAccountId) return { ok: false, code: 'data_view_access_denied' };
        const artifact = await resolveArtifactAccessWithTimestampsInTx(tx, {
            actorAccountId: input.actorAccountId, artifactId: input.viewArtifactId,
        });
        if (artifact?.access.level !== 'owner' || artifact.access.ownerAccountId !== input.actorAccountId) {
            return { ok: false, code: 'data_view_access_denied' };
        }
        if (artifact.bodyVersion !== input.viewRevision) return { ok: false, code: 'data_view_revision_conflict' };
        const visibleTeamId = input.visibleTeamId === undefined ? existing?.visibleTeamId ?? null : input.visibleTeamId;
        if (visibleTeamId) {
            const grant = await tx.artifactGrant.findUnique({ where: { artifactId_teamId: {
                artifactId: input.viewArtifactId, teamId: visibleTeamId,
            } } });
            if (!grant) return { ok: false, code: 'data_view_access_denied' };
        }
        if (existing && existing.viewArtifactId !== input.viewArtifactId) {
            return { ok: false, code: 'data_view_revision_conflict' };
        }
        if (existing && input.expectedRevision === undefined) {
            if (existing.invalidatedAt || existing.revision !== input.viewRevision
                || existing.visibleTeamId !== (input.visibleTeamId === undefined ? existing.visibleTeamId : input.visibleTeamId)
                || existing.sourceKind !== input.source.kind
                || existing.sourceContentDigest !== sourceContentDigest
                || existing.engine !== (input.source.kind === 'database_query' ? input.source.engine : null)
                || existing.credentialResourceId !== (input.source.kind === 'database_query' ? input.source.credentialResourceId : null)
                || existing.credentialRevision !== (input.source.kind === 'database_query' ? input.source.credentialRevision : null)) {
                return { ok: false, code: 'data_view_revision_conflict' };
            }
            const sourceRef = input.source.kind === 'database_query'
                ? { kind: 'saved_database_query', ...input.source.savedQuery }
                : { kind: 'analytics_view' };
            if (!isDeepStrictEqual(existing.sourceRef, sourceRef)) {
                return { ok: false, code: 'data_view_revision_conflict' };
            }
            const opened = decryptString(['storage', 'dataViews', existing.accountId, existing.id], existing.hostedSourceCiphertext);
            const proposed = JSON.stringify(input.source.definition);
            if (opened !== proposed) {
                return { ok: false, code: 'data_view_revision_conflict' };
            }
            return { ok: true, id: existing.id, revision: existing.revision };
        }
        if (existing && (existing.invalidatedAt === null || input.expectedRevision !== existing.revision
            || input.viewRevision <= existing.revision)) return { ok: false, code: 'data_view_revision_conflict' };
        if (!existing && input.expectedRevision !== undefined) return { ok: false, code: 'data_view_revision_conflict' };
        const id = input.id;
        const data = {
            accountId: input.actorAccountId,
            viewArtifactId: input.viewArtifactId,
            visibleTeamId,
            sourceKind: input.source.kind,
            sourceRef: input.source.kind === 'database_query'
                ? { kind: 'saved_database_query', ...input.source.savedQuery }
                : { kind: 'analytics_view' },
            sourceContentDigest,
            revision: input.viewRevision,
            hostedSourceCiphertext: encryptString(['storage', 'dataViews', input.actorAccountId, id], JSON.stringify(input.source.definition)),
            rowLimit: ROW_LIMIT,
            outputBytesLimit: OUTPUT_BYTES_LIMIT,
            engine: input.source.kind === 'database_query' ? input.source.engine : null,
            credentialResourceId: input.source.kind === 'database_query' ? input.source.credentialResourceId : null,
            credentialRevision: input.source.kind === 'database_query' ? input.source.credentialRevision : null,
            invalidatedAt: null,
            invalidatedForViewRevision: null,
            consentedAt: new Date(),
        };
        if (existing) {
            const changed = await tx.dataView.updateMany({ where: { id, accountId: input.actorAccountId,
                revision: input.expectedRevision, invalidatedAt: { not: null } }, data });
            if (changed.count !== 1) return { ok: false, code: 'data_view_revision_conflict' };
        } else {
            await tx.dataView.create({ data: { id, ...data } });
        }
        return { ok: true, id, revision: input.viewRevision };
    });
}

export async function readHostedDataView(input: Readonly<{ actorAccountId: string; id: string }>) {
    return inTx(async tx => {
        const view = await tx.dataView.findUnique({ where: { id: input.id } });
        if (!view) return { ok: false as const, code: 'data_view_not_found' as const };
        const access = await resolveArtifactAccessInTx(tx, {
            actorAccountId: input.actorAccountId, artifactId: view.viewArtifactId,
        });
        if (!access || access.ownerAccountId !== view.accountId) {
            return { ok: false as const, code: 'data_view_access_denied' as const };
        }
        return { ok: true as const, view: {
            id: view.id,
            accountId: view.accountId,
            viewArtifactId: view.viewArtifactId,
            visibleTeamId: view.visibleTeamId,
            sourceKind: view.sourceKind,
            sourceRef: view.sourceRef,
            sourceContentDigest: view.sourceContentDigest,
            revision: view.revision,
            status: view.invalidatedAt ? 'invalidated' as const : 'active' as const,
            consentedAt: view.consentedAt.toISOString(),
        } };
    });
}
