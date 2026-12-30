import { isDeepStrictEqual } from 'node:util';
import { computeSavedDatabaseQueryContentDigestV1, type SavedDatabaseQueryRefV1, type SavedDatabaseQueryV1 } from '@happier-dev/database-protocol/v1';
import { decryptString, encryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAccessInTx, resolveArtifactAccessWithTimestampsInTx } from '@/app/artifacts/artifactAccessService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { HostedDataViewDeliveryBindingV1Schema, type HostedDataViewPublishInputV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import type { HostedDatabaseViewDefinition } from './hostedDatabaseViewDefinition';
import { HOSTED_DATA_VIEW_LIMITS } from './hostedDataViewEffect';
import { hostedSavedQueryPublicationKey, readHostedSavedQueryConsentMetadataInTx } from './hostedSavedQueryConsent';

type DatabaseSource = Readonly<{
    kind: 'database_query';
    savedQuery: SavedDatabaseQueryRefV1;
    contentDigest: string;
    engine: 'postgresql' | 'mysql';
    credentialResourceId: string;
    credentialRevision: number;
    definition: Readonly<HostedDatabaseViewDefinition>;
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
}> & (Readonly<{
    source: HostedDataViewSource;
    deliveryIntent?: HostedDataViewPublishInputV1['deliveryIntent'];
    consent: HostedDataViewPublishInputV1['consent'];
    termsAcceptance?: HostedTermsAcceptance;
}> | Readonly<{
    source: { kind: 'broker_delivery' };
    deliveryIntent?: never;
    consent?: never;
    termsAcceptance?: never;
}>);

type PublicationError = 'data_view_invalid_request' | 'data_view_consent_required' | 'data_view_access_denied' | 'data_view_not_found'
    | 'data_view_revision_conflict' | 'needs_machine_or_cloud_delivery_consent';
type PublicationResult = Readonly<{ ok: true; id: string; revision: number }>
    | Readonly<{ ok: false; code: PublicationError }>;

/** A delivery binding is usable only on its present-person consented View revision. */
export async function readHostedDataViewDeliveryBindingInTx(tx: Tx, input: Readonly<{
    accountId: string; dataViewId: string; dataViewRevision: number;
}>) {
    const view = await tx.dataView.findFirst({
        where: { accountId: input.accountId, id: input.dataViewId, revision: input.dataViewRevision, invalidatedAt: null },
        select: { sourceRef: true, consentedAt: true },
    });
    return view?.consentedAt ? parseHostedDataViewDeliveryBinding(view.sourceRef) : null;
}

export function parseHostedDataViewDeliveryBinding(sourceRef: unknown) {
    if (!sourceRef || typeof sourceRef !== 'object' || Array.isArray(sourceRef) || !('deliveryBinding' in sourceRef)) return null;
    const binding = HostedDataViewDeliveryBindingV1Schema.safeParse(sourceRef.deliveryBinding);
    return binding.success ? {
        ...binding.data, intent: 'deliveryIntent' in sourceRef && sourceRef.deliveryIntent === 'digest' ? 'digest' as const : 'alert' as const,
    } : null;
}

/** Publishes a client-admitted definition or returns the matching, still-active consent on retry. */
export async function publishHostedDataView(input: PublishHostedDataViewInput, env = process.env): Promise<PublicationResult> {
    if (!input.id) return { ok: false, code: 'data_view_invalid_request' };
    const deliveryBinding = input.consent?.deliveryBinding;
    if ((input.deliveryIntent !== undefined) !== (deliveryBinding !== undefined)
        || (input.deliveryIntent !== undefined && readDeploymentCredentialCustody() === 'broker')) {
        return { ok: false, code: 'needs_machine_or_cloud_delivery_consent' };
    }
    if (input.source.kind !== 'broker_delivery'
        && (!input.consent?.cloudMayReadSource || (input.source.kind === 'database_query' && !input.consent.cloudMayReadDatabaseLogin))) {
        return { ok: false, code: 'data_view_consent_required' };
    }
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
    return inTx(async tx => {
        const confirmPublication = async (): Promise<PublicationResult> => {
            if (input.source.kind === 'database_query') {
                await acceptHostedTermsOptInInTx(tx, {
                    accountId: input.actorAccountId, context: 'hosted_secret_delegation',
                    acceptance: input.termsAcceptance, env,
                });
            }
            return { ok: true, id: input.id, revision: input.viewRevision };
        };
        await acquireArtifactPublicationLocksInTx(tx, input.viewArtifactId, [input.actorAccountId]);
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
        const sourceRef = {
            ...(input.source.kind === 'database_query'
                ? { kind: 'saved_database_query', ...input.source.savedQuery }
                : { kind: input.source.kind }),
            ...(deliveryBinding === undefined ? {} : { deliveryBinding }),
            ...(input.deliveryIntent === 'digest' ? { deliveryIntent: 'digest' } : {}),
        };
        if (existing?.invalidatedAt === null && input.expectedRevision === undefined) {
            if (existing.revision !== input.viewRevision
                || existing.visibleTeamId !== (input.visibleTeamId === undefined ? existing.visibleTeamId : input.visibleTeamId)
                || existing.sourceKind !== input.source.kind
                || existing.sourceContentDigest !== sourceContentDigest
                || existing.engine !== (input.source.kind === 'database_query' ? input.source.engine : null)
                || existing.credentialResourceId !== (input.source.kind === 'database_query' ? input.source.credentialResourceId : null)
                || existing.credentialRevision !== (input.source.kind === 'database_query' ? input.source.credentialRevision : null)) {
                return { ok: false, code: 'data_view_revision_conflict' };
            }
            // A replaced key is still the key this version was published with.
            const publishedKey = parseHostedDataViewDeliveryBinding(existing.sourceRef)?.credentialRevision;
            const proposedRef = deliveryBinding === undefined || publishedKey === undefined ? sourceRef
                : { ...sourceRef, deliveryBinding: { ...deliveryBinding, credentialRevision: publishedKey } };
            if (!isDeepStrictEqual(withoutHostedSavedQueryConsentMetadata(existing.sourceRef), proposedRef)) {
                return { ok: false, code: 'data_view_revision_conflict' };
            }
            if (input.source.kind !== 'broker_delivery') {
                const opened = decryptString(['storage', 'dataViews', existing.accountId, existing.id], existing.hostedSourceCiphertext);
                if (opened !== JSON.stringify(input.source.definition)) return { ok: false, code: 'data_view_revision_conflict' };
            }
            return confirmPublication();
        }
        // Saved Query invalidation has no View revision marker and still requires a newer View.
        if (existing && (existing.invalidatedAt === null
            || (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision)
            || input.viewRevision < (existing.invalidatedForViewRevision ?? existing.revision + 1))) {
            return { ok: false, code: 'data_view_revision_conflict' };
        }
        if (!existing && input.expectedRevision !== undefined) return { ok: false, code: 'data_view_revision_conflict' };
        const id = input.id;
        const data = {
            accountId: input.actorAccountId,
            viewArtifactId: input.viewArtifactId,
            visibleTeamId,
            sourceKind: input.source.kind,
            sourceRef: input.source.kind === 'database_query'
                ? { ...sourceRef, ...await readHostedSavedQueryConsentMetadataInTx(tx, input.source.savedQuery) }
                : sourceRef,
            sourceContentDigest,
            revision: input.viewRevision,
            hostedSourceCiphertext: input.source.kind === 'broker_delivery' ? new Uint8Array()
                : encryptString(['storage', 'dataViews', input.actorAccountId, id], JSON.stringify(input.source.definition)),
            rowLimit: HOSTED_DATA_VIEW_LIMITS.rowLimit,
            outputBytesLimit: HOSTED_DATA_VIEW_LIMITS.outputBytesLimit,
            engine: input.source.kind === 'database_query' ? input.source.engine : null,
            credentialResourceId: input.source.kind === 'database_query' ? input.source.credentialResourceId : null,
            credentialRevision: input.source.kind === 'database_query' ? input.source.credentialRevision : null,
            invalidatedAt: null,
            invalidatedForViewRevision: null,
            consentedAt: new Date(),
        };
        if (existing) {
            const changed = await tx.dataView.updateMany({ where: { id, accountId: input.actorAccountId,
                revision: existing.revision, invalidatedAt: { not: null },
                invalidatedForViewRevision: existing.invalidatedForViewRevision }, data });
            if (changed.count !== 1) return { ok: false, code: 'data_view_revision_conflict' };
        } else {
            await tx.dataView.create({ data: { id, ...data } });
        }
        return confirmPublication();
    });
}

function withoutHostedSavedQueryConsentMetadata(sourceRef: unknown) {
    if (!sourceRef || typeof sourceRef !== 'object' || !(hostedSavedQueryPublicationKey in sourceRef)) return sourceRef;
    const { [hostedSavedQueryPublicationKey]: _consentMetadata, ...withoutConsentMetadata } = sourceRef;
    return withoutConsentMetadata;
}

function publicHostedDataViewSourceRef(sourceRef: unknown) {
    const recordedSource = withoutHostedSavedQueryConsentMetadata(sourceRef);
    if (!recordedSource || typeof recordedSource !== 'object' || !('deliveryBinding' in recordedSource)) return recordedSource;
    const { deliveryBinding: _deliveryBinding, ...withoutBinding } = recordedSource;
    if (!('deliveryIntent' in withoutBinding)) return withoutBinding;
    const { deliveryIntent: _deliveryIntent, ...publicSourceRef } = withoutBinding;
    return publicSourceRef;
}

export async function readHostedDataView(input: Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication; id: string }>) {
    const view = await db.dataView.findUnique({ where: { id: input.id }, select: {
        id: true,
        accountId: true,
        viewArtifactId: true,
        visibleTeamId: true,
        sourceKind: true,
        sourceRef: true,
        sourceContentDigest: true,
        revision: true,
        invalidatedAt: true,
        consentedAt: true,
    } });
    if (!view) return { ok: false as const, code: 'data_view_not_found' as const };
    const access = await resolveArtifactAccessInTx(db, {
        actorAccountId: input.actorAccountId, authentication: input.authentication, artifactId: view.viewArtifactId,
    });
    if (!access || access.ownerAccountId !== view.accountId) {
        return { ok: false as const, code: 'data_view_access_denied' as const };
    }
    const { invalidatedAt, consentedAt, sourceRef, ...metadata } = view;
    return { ok: true as const, view: {
        ...metadata,
        sourceRef: publicHostedDataViewSourceRef(sourceRef),
        status: invalidatedAt ? 'invalidated' as const : 'active' as const,
        consentedAt: consentedAt.toISOString(),
    } };
}
