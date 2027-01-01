import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod/mini';

import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '@happier-dev/protocol/auth/accountDirectory';
import { brokerDigestSchemaV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import {
    computeBrokerPermissionListDigestV1, createBrokerEntrySealContextV1, createBrokerPermissionConfirmationSigningInputV1, createBrokerPermissionListSealContextV1,
    createBrokerPermissionListSigningInputV1, createBrokerSignerChangeSigningInputV1, hasValidBrokerPressTime, isAfterBrokerRestore,
    verifyBrokerOwnerSignatureV1, type BrokerPressTimeSettings, type BrokerSealedSecretV1, type BrokerSignerChangeRequestV1, type BrokerSignerChangeV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    BROKER_PERMISSION_LIST_ANSWER_KIND_V1, createBrokerPermissionSigningInputV1, type BrokerPermissionListAnswerV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { admitBrokerAccount } from './privateBrokerAccountStore';
import { openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, sealBrokerEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { listStandingBrokerPermissions, setBrokerPermissionsPaused } from './privateBrokerPermissions';
import { moveBrokerRentalSigner } from './privateBrokerRentalStore';
import { lockScopedBrokerHome, type BrokerEntryRow, type connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type Settings = BrokerPressTimeSettings & BrokerEntryKeyring & Readonly<{ brokerId: string; rentalOperatorSigningPublicKey?: string }>;
type SignerScope = Readonly<{ brokerId: string; homeId: string; accountId: string }>;
type Request<K extends string> = Extract<BrokerSignerChangeRequestV1, Record<K, unknown>>[K & keyof Extract<BrokerSignerChangeRequestV1, Record<K, unknown>>];
/** The last accepted change of one Account. Its row is never removed, or an earlier statement could run again. */
type AcceptedChange = Readonly<{
    kind: 'signerChange'; statement: BrokerSignerChangeV1;
    /** The operator's key from the settings, and the one that holds its right now. */
    operator?: { setting: string; current: string };
}>;

const signerUnavailable = () => brokerFailure('broker_signer_unavailable');
const readScope = ({ brokerId, homeId, accountId }: SignerScope) => ({ brokerId, homeId, accountId });
const acceptedChangeId = ({ brokerId, homeId, accountId }: SignerScope) =>
    'signer:' + computeCanonicalDomainSeparatedDigest('happier:broker:signer-change-resource:v1', [brokerId, homeId, accountId]);

export async function answerBrokerSignerChange(store: Store, settings: Settings, authenticatedHome: string | undefined, body: BrokerSignerChangeRequestV1) {
    const scope = 'signerChange' in body ? body.signerChange.statement
        : 'permissionConfirmation' in body ? body.permissionConfirmation.statement : body.permissionList.request;
    if (scope.brokerId !== settings.brokerId || scope.homeId !== authenticatedHome) return brokerUnavailable();
    if ('signerChange' in body) return acceptSignerChange(store, settings, body.signerChange);
    return 'permissionConfirmation' in body ? confirmPermissions(store, settings, body.permissionConfirmation)
        : listPermissions(store, settings, body.permissionList);
}

/** The operator's signing key in this Home now. A changed setting wins over a key that took over from an earlier one. */
export async function readBrokerRentalOperatorKey(database: Pool | PoolClient, { brokerId, homeId }: Pick<SignerScope, 'brokerId' | 'homeId'>,
    setting: string | undefined): Promise<string | undefined> {
    if (!setting) return undefined;
    const { rows } = await database.query<{ current: string }>(`SELECT target #>> '{operator,current}' AS current FROM broker_credential_binding
        WHERE target->>'kind' = 'signerChange' AND scope->>'brokerId' = $1 AND scope->>'homeId' = $2 AND target #>> '{operator,setting}' = $3`,
    [brokerId, homeId, setting]);
    return rows[0]?.current ?? setting;
}

async function readAcceptedChange(client: PoolClient, scope: SignerScope): Promise<AcceptedChange | undefined> {
    const { rows } = await client.query<{ target: AcceptedChange }>('SELECT target FROM broker_credential_binding WHERE resource_id = $1',
        [acceptedChangeId(scope)]);
    return rows[0]?.target;
}

/** Person permissions that somebody else signed for this Account, ended ones included, by the key they pin now. */
const pinnedRecipient = `target #>> '{permission,subject,kind}' = 'person' AND target #>> '{permission,subject,accountId}' = $3
    AND COALESCE(target->>'recipientSigningPublicKey', target #>> '{permission,subject,signingPublicKey}') = $4`;

/** Account rows fit by Home, Account and key. A Team's or Home's entry names no Account: it fits by Home and key. */
async function holdsAnything(client: PoolClient, { brokerId, homeId, accountId }: SignerScope, signingPublicKey: string): Promise<boolean> {
    const { rows } = await client.query<{ holds: boolean }>(`SELECT EXISTS (
            SELECT 1 FROM broker_credential_binding WHERE scope->>'brokerId' = $1 AND scope->>'homeId' = $2
                AND (((scope->>'accountId' = $3 OR scope ? 'owner')
                    AND (signing_public_key = $4 OR (scope ? 'owner' AND target->'pins'->>$4 IS NOT NULL)))
                    OR (${pinnedRecipient}))
        ) OR EXISTS (
            SELECT 1 FROM broker_rental WHERE home_id = $2 AND account_id = $3 AND renter_signing_public_key = $4
        ) AS holds`, [brokerId, homeId, accountId, signingPublicKey]);
    return rows[0]?.holds === true;
}

async function acceptSignerChange(store: Store, settings: Settings, { statement, signature, confirmations }: Request<'signerChange'>) {
    const { signingPublicKey: from, nextSigningPublicKey: to, issuedAt } = statement;
    if (!await verifyBrokerOwnerSignatureV1(from, signature, createBrokerSignerChangeSigningInputV1(statement))) return signerUnavailable();
    const scope = readScope(statement);
    const answer = await admitBrokerAccount(store.pool, scope, async client => {
        await lockScopedBrokerHome(client, scope);
        const last = await readAcceptedChange(client, scope);
        if (last && createCanonicalJsonSigningInput(last.statement) === createCanonicalJsonSigningInput(statement)) {
            return { ok: true as const, reconnect: await listEntriesLeftBehind(client, scope, from) };
        }
        if (issuedAt > Date.now() + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS || !isAfterBrokerRestore(issuedAt, settings.restoredAt)
            || (last && issuedAt <= last.statement.issuedAt)) return signerUnavailable();
        // The App signs a change without knowing what is here when it can't ask. A key that holds nothing leaves no trace.
        // One that already named a successor can't name another.
        if (!await holdsAnything(client, scope, from)) {
            return last?.statement.signingPublicKey === from ? signerUnavailable() : { ok: true as const, reconnect: [] };
        }

        await pauseUnconfirmedPermissions(client, settings, statement, confirmations);
        await moveAccountRows(client, settings, scope, from, to);
        await client.query(`UPDATE broker_credential_binding SET
                signing_public_key = CASE WHEN signing_public_key = $3 THEN $4 ELSE signing_public_key END,
                target = CASE WHEN target->'pins'->>$3 IS NULL THEN target ELSE jsonb_set(target, '{pins}',
                    (target->'pins') || jsonb_build_object($4::text, $5::jsonb, $3::text, NULL)) END
            WHERE scope->>'brokerId' = $1 AND scope->>'homeId' = $2 AND scope ? 'owner'
                AND (signing_public_key = $3 OR target->'pins'->>$3 IS NOT NULL)`,
        [scope.brokerId, scope.homeId, from, to, { signerChange: statement, signature }]);
        await client.query(`UPDATE broker_credential_binding SET target = target || jsonb_build_object('recipientSigningPublicKey', $5::text)
            WHERE scope->>'brokerId' = $1 AND scope->>'homeId' = $2 AND ${pinnedRecipient}`,
        [scope.brokerId, scope.homeId, scope.accountId, from, to]);
        await moveBrokerRentalSigner(client, scope, from, to);

        const setting = settings.rentalOperatorSigningPublicKey;
        const operator = setting && from === await readBrokerRentalOperatorKey(client, scope, setting) ? { setting, current: to } : last?.operator;
        const accepted: AcceptedChange = { kind: 'signerChange', statement, ...(operator ? { operator } : {}) };
        await client.query(`INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key)
            VALUES ($1, 1, $2, $3, '') ON CONFLICT (resource_id) DO UPDATE SET target = excluded.target`, [acceptedChangeId(scope), scope, accepted]);
        return { ok: true as const, reconnect: await listEntriesLeftBehind(client, scope, from) };
    });
    return answer ?? signerUnavailable();
}

async function pauseUnconfirmedPermissions(client: PoolClient, settings: Settings,
    statement: BrokerSignerChangeV1, confirmations: Request<'signerChange'>['confirmations']) {
    const standing = await listStandingBrokerPermissions(client, readScope(statement), statement.signingPublicKey, settings);
    const named = new Set(statement.confirmed);
    const signatures = new Map(confirmations.map(({ permissionDigest, signature }) => [permissionDigest, signature]));
    const decided = await Promise.all(standing.map(async ({ resourceId, permission, permissionDigest, confirmable }) => {
        const signature = confirmable && named.has(permissionDigest) ? signatures.get(permissionDigest) : undefined;
        return { resourceId, confirmed: signature !== undefined && await verifyBrokerOwnerSignatureV1(
            statement.nextSigningPublicKey, signature, createBrokerPermissionSigningInputV1(permission)) };
    }));
    await setBrokerPermissionsPaused(client, decided.filter(({ confirmed }) => confirmed).map(({ resourceId }) => resourceId), false);
    await setBrokerPermissionsPaused(client, decided.filter(({ confirmed }) => !confirmed).map(({ resourceId }) => resourceId), true);
}

/** An entry's envelope is bound to its scope, which names the key. What cannot be opened keeps the former key. */
async function moveAccountRows(client: PoolClient, settings: Settings, { brokerId, homeId, accountId }: SignerScope, from: string, to: string) {
    const args = [brokerId, homeId, accountId, from];
    const fits = `binding.scope->>'brokerId' = $1 AND binding.scope->>'homeId' = $2 AND binding.scope->>'accountId' = $3 AND binding.signing_public_key = $4`;
    // A sign-in at the provider would come back sealed for the former key. It is started again.
    await client.query(`WITH refused AS (
            UPDATE broker_credential_binding AS binding SET target = binding.target || '{"oauth":"denied","code":"broker_signer_unavailable"}'
            WHERE ${fits} AND binding.target->>'oauth' IN ('pending', 'waiting') RETURNING binding.resource_id
        ) DELETE FROM broker_gsc_oauth_attempt AS attempt USING refused WHERE attempt.resource_id = refused.resource_id`, args);
    const { rows } = await client.query<{ resource_id: string; scope: BrokerEntryRow['scope']; envelope: BrokerSealedSecretV1 }>(`
        SELECT binding.resource_id, binding.scope, binding.envelope FROM broker_credential_binding AS binding
        WHERE ${fits} AND binding.entry_digest IS NOT NULL AND binding.envelope IS NOT NULL
        ORDER BY binding.entry_digest COLLATE "C" FOR UPDATE`, args);
    const { key } = settings;
    const sealed: Record<string, BrokerSealedSecretV1> = {};
    const unopened: string[] = [];
    await Promise.all(rows.map(async ({ resource_id: resourceId, scope, envelope }) => {
        const secret = await openBrokerStoredEntrySecret(settings, scope, envelope, z.unknown());
        if (!secret) unopened.push(resourceId);
        else sealed[resourceId] = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1({ ...scope, ownerSigningPublicKey: to }, key.keyId), secret);
    }));
    await client.query(`UPDATE broker_credential_binding AS binding SET signing_public_key = $5,
            scope = CASE WHEN binding.entry_digest IS NULL THEN binding.scope
                ELSE jsonb_set(binding.scope, '{ownerSigningPublicKey}', to_jsonb($5::text)) END,
            envelope = COALESCE($6::jsonb->binding.resource_id, binding.envelope)
        WHERE ${fits} AND NOT (binding.resource_id = ANY($7::text[]))`, [...args, to, sealed, unopened]);
}

async function listEntriesLeftBehind(client: PoolClient, { brokerId, homeId, accountId }: SignerScope, signingPublicKey: string): Promise<string[]> {
    const { rows } = await client.query<{ entry_digest: string }>(`SELECT entry_digest FROM broker_credential_binding
        WHERE scope->>'brokerId' = $1 AND scope->>'homeId' = $2 AND scope->>'accountId' = $3 AND signing_public_key = $4
            AND entry_digest IS NOT NULL AND envelope IS NOT NULL AND NOT withdrawn ORDER BY entry_digest COLLATE "C"`,
    [brokerId, homeId, accountId, signingPublicKey]);
    return rows.map(row => row.entry_digest);
}

async function confirmPermissions(store: Store, settings: Settings, { statement, signature }: Request<'permissionConfirmation'>) {
    const { signingPublicKey, signerChangeIssuedAt } = statement;
    if (!await verifyBrokerOwnerSignatureV1(signingPublicKey, signature, createBrokerPermissionConfirmationSigningInputV1(statement))) {
        return signerUnavailable();
    }
    const scope = readScope(statement);
    const answer = await admitBrokerAccount(store.pool, scope, async client => {
        const last = (await readAcceptedChange(client, scope))?.statement;
        if (last?.nextSigningPublicKey !== signingPublicKey || last.issuedAt !== signerChangeIssuedAt) return signerUnavailable();
        const named = new Set(statement.confirmed);
        const confirmed = (await listStandingBrokerPermissions(client, scope, signingPublicKey, settings))
            .filter(({ confirmable, permissionDigest }) => confirmable && named.has(permissionDigest));
        await setBrokerPermissionsPaused(client, confirmed.map(({ resourceId }) => resourceId), false);
        return { ok: true as const, confirmed: confirmed.map(({ permissionDigest }) => permissionDigest) };
    });
    return answer ?? signerUnavailable();
}

async function listPermissions(store: Store, settings: Settings, { request, signature }: Request<'permissionList'>) {
    const { signingPublicKey, answerKey } = request;
    if (!await verifyBrokerOwnerSignatureV1(signingPublicKey, signature, createBrokerPermissionListSigningInputV1(request))) return signerUnavailable();
    if (!hasValidBrokerPressTime(request, Date.now(), settings)) return brokerUnavailable();
    const wrapping = readBrokerEntryWrappingKey(settings, answerKey.keyId);
    const opened = wrapping && await openBrokerEntrySecret(wrapping, createBrokerPermissionListSealContextV1(request, wrapping.keyId),
        answerKey, brokerDigestSchemaV1);
    const key = opened && decodeCanonicalBase64UrlFixedLength(opened, 32);
    if (!key) return brokerUnavailable();
    try {
        const scope = readScope(request);
        const answer = await admitBrokerAccount(store.pool, scope, async (client): Promise<BrokerPermissionListAnswerV1> => ({
            holdsAnything: await holdsAnything(client, scope, signingPublicKey),
            lastSignerChangeIssuedAt: (await readAcceptedChange(client, scope))?.statement.issuedAt ?? null,
            permissions: (await listStandingBrokerPermissions(client, scope, signingPublicKey, settings))
                .map(({ permission, permissionDigest, paused, confirmable }) => ({ permission, permissionDigest, paused, confirmable })),
        }));
        if (!answer) return signerUnavailable();
        return { ok: true as const, sealedAnswer: sealBrokerAnswerV1(key, computeBrokerPermissionListDigestV1(request),
            BROKER_PERMISSION_LIST_ANSWER_KIND_V1, answer, randomBytes) };
    } finally {
        key.fill(0);
    }
}
