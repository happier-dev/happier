import { beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import type {
    PatchSessionDataKeyEnvelopesV1,
    SessionDataKeyEnvelopeItemV1,
    SessionDataKeyEnvelopePageV1,
    SessionDataKeyEnvelopeSummaryV1,
} from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { encodeSessionDataKeyEnvelopeCursorV1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import {
    openEncryptedDataKeyEnvelopeV1} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import {
    signAccountContentKeyBindingV1,
} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';

import { sha256 } from '@noble/hashes/sha2.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import { makeSignedAccountResourceRecipient, saveAccountResourceRecipientTestHome } from '@/dev/testkit/harness/accountResourceRecipient';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';

import {
    prepareCurrentSessionDataKeyEnvelopes,
    type CurrentSessionDataKeyEnvelopeTransport,
    type CurrentSessionPreparationScope,
} from './prepareCurrentSessionDataKeyEnvelopes';

/** The Home identity every recipient's signed binding names, and this device's saved profile for that Home. */
const HOME_ID = 'srv_session_audience_home';
let SERVER_ID: string;
const SESSION_ID = 'session-1';

/** The one Session DEK this manager already opened locally; every envelope must carry exactly it. */
const SESSION_DATA_KEY = new Uint8Array(32).fill(7);

const SHARED_WITH_TEAM = { v: 1 as const, teamIds: ['team-1'] };

let scope: CurrentSessionPreparationScope;

beforeEach(async () => {
    SERVER_ID = await saveAccountResourceRecipientTestHome(HOME_ID);
    scope = { session: { serverId: SERVER_ID, sessionId: SESSION_ID } };
});

const seedFor = (accountId: string, purpose: string) => sha256(new TextEncoder().encode(`${purpose}:${accountId}`));

/** One key set per recipient Account, signed for this Home, so a substitution is actually detectable. */
const signedRecipients = new Map<string, ReturnType<typeof makeSignedAccountResourceRecipient>>();

function signedRecipientFor(accountId: string) {
    let existing = signedRecipients.get(accountId);
    if (!existing) {
        existing = makeSignedAccountResourceRecipient({
            homeId: HOME_ID,
            accountId,
            recoverySecret: seedFor(accountId, 'recovery'),
            incumbentSigningSeed: seedFor(accountId, 'incumbent'),
            pqSigningSeed: seedFor(accountId, 'pq'),
        });
        signedRecipients.set(accountId, existing);
    }
    return existing;
}

/** An Account that advertises only its predecessor content key, correctly signed. */
function predecessorOnlyItem(recipientAccountId: string): SessionDataKeyEnvelopeItemV1 {
    const content = tweetnacl.box.keyPair();
    const signing = tweetnacl.sign.keyPair();
    return {
        recipientAccountId,
        envelopeState: 'missing',
        contentKey: {
            status: 'available',
            accountSigningPublicKey: encodeHex(signing.publicKey),
            contentPublicKey: encodeBase64(content.publicKey, 'base64'),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey,
                contentPublicKey: content.publicKey,
            }), 'base64'),
        },
    };
}

/**
 * One audience row as the Home serves it for an enrolled Account: the signed current recipient beside
 * the predecessor key. `signedBy` keeps the Account's own binding but carries another Account's
 * signature, which is the substitution a client has to detect.
 */
async function availableItem(
    recipientAccountId: string,
    options?: Readonly<{
        envelopeState?: SessionDataKeyEnvelopeItemV1['envelopeState'];
        signedBy?: string;
    }>,
): Promise<SessionDataKeyEnvelopeItemV1> {
    const { projection } = await signedRecipientFor(recipientAccountId);
    const signer = options?.signedBy ? (await signedRecipientFor(options.signedBy)).projection : projection;
    return {
        ...predecessorOnlyItem(recipientAccountId),
        envelopeState: options?.envelopeState ?? 'missing',
        currentRecipient: {
            ...projection,
            signedXWingRecipient: {
                ...projection.signedXWingRecipient,
                incumbentSignature: signer.signedXWingRecipient.incumbentSignature,
            },
        },
    };
}

function unavailableItem(
    recipientAccountId: string,
    reason: 'plain_account' | 'encryption_setup_required' | 'encryption_inconsistent',
): SessionDataKeyEnvelopeItemV1 {
    return {
        recipientAccountId,
        envelopeState: 'missing',
        contentKey: { status: 'unavailable', reason },
    };
}

function summary(overrides?: Partial<SessionDataKeyEnvelopeSummaryV1>): SessionDataKeyEnvelopeSummaryV1 {
    return { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0, ...overrides };
}

function requiredPage(params: Readonly<{
    items: readonly SessionDataKeyEnvelopeItemV1[];
    nextCursor?: string | null;
    summary?: SessionDataKeyEnvelopeSummaryV1 | null;
}>): SessionDataKeyEnvelopePageV1 {
    return {
        status: 'required',
        summary: params.summary === undefined ? summary({ pending: params.items.length }) : params.summary,
        items: [...params.items],
        nextCursor: params.nextCursor ?? null,
    };
}


function createTransport(
    pages: ReadonlyArray<SessionDataKeyEnvelopePageV1>,
    appliedCount?: (request: PatchSessionDataKeyEnvelopesV1) => number,
) {
    let call = 0;
    const fetchPage = vi.fn(async (_cursor: string | null) => {
        const page = pages[Math.min(call, pages.length - 1)]!;
        call += 1;
        return page;
    });
    const patchPage = vi.fn(async (request: PatchSessionDataKeyEnvelopesV1) => ({
        appliedCount: appliedCount ? appliedCount(request) : request.entries.length,
    }));
    return { fetchPage, patchPage } satisfies CurrentSessionDataKeyEnvelopeTransport & {
        fetchPage: ReturnType<typeof vi.fn>;
        patchPage: ReturnType<typeof vi.fn>;
    };
}

/** Opens one uploaded envelope with the recipient's real secret key. */
async function openAs(recipientAccountId: string, encryptedDataKey: string): Promise<Uint8Array | null> {
    const { xWingSeed } = await signedRecipientFor(recipientAccountId);
    return openEncryptedDataKeyEnvelopeV1({
        envelope: decodeBase64(encryptedDataKey, 'base64'),
        purpose: 'session',
        recipient: await createXWingDraft11Recipient(xWingSeed),
        kem: await loadXWingDraft11(),
    });
}

describe('prepareCurrentSessionDataKeyEnvelopes', () => {
    it('does not report a selected recipient repaired when it is no longer in the audience', async () => {
        const transport = createTransport([
            requiredPage({ items: [await availableItem('another-account', { envelopeState: 'prepared' })] }),
        ]);
        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee', scope, transport,
            reprepareRecipientAccountId: 'removed-account',
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM, isHostScopeCurrent: () => true,
        });
        expect(outcome).toMatchObject({ status: 'incomplete', preparedCount: 0 });
        expect(transport.patchPage).not.toHaveBeenCalled();
    });

    it('does not let targeted repair completion override a scope change after the write', async () => {
        let current = true;
        const transport = createTransport([
            requiredPage({ items: [await availableItem('account-a', { envelopeState: 'prepared' })] }),
        ], request => { current = false; return request.entries.length; });
        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee', scope, transport,
            reprepareRecipientAccountId: 'account-a',
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM, isHostScopeCurrent: () => current,
        });
        expect(outcome).toMatchObject({ status: 'scope_changed', preparedCount: 1 });
    });

    it('does not send a Session key to an Account with only a predecessor recipient', async () => {
        const transport = createTransport([
            requiredPage({ items: [predecessorOnlyItem('account-a')] }),
            requiredPage({ items: [], summary: summary({ prepared: 1 }) }),
        ]);
        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee', scope, transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM, isHostScopeCurrent: () => true,
        });
        expect(transport.patchPage).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ status: 'incomplete', preparedCount: 0 });
    });

    it('seals the one Session DEK to every pending recipient and commits the page once', async () => {
        const transport = createTransport([
            requiredPage({ items: [await availableItem('account-a'), await availableItem('account-b')] }),
            requiredPage({ items: [], summary: summary({ prepared: 2 }) }),
        ]);
        const onProgress = vi.fn();

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
            onProgress,
        });

        expect(outcome.status).toBe('complete');
        expect(outcome.preparedCount).toBe(2);
        expect(transport.patchPage).toHaveBeenCalledTimes(1);

        const request = transport.patchPage.mock.calls[0]![0] as PatchSessionDataKeyEnvelopesV1;
        expect(request.entries.map((entry) => entry.recipientAccountId)).toEqual(['account-a', 'account-b']);
        // Each recipient really recovers the exact Session DEK the manager holds — not a re-keyed
        // or per-recipient key, and not another Session's key.
        for (const entry of request.entries) {
            expect(await openAs(entry.recipientAccountId, entry.encryptedDataKey)).toEqual(SESSION_DATA_KEY);
        }
        // A recipient cannot open another recipient's envelope.
        expect(await openAs('account-b', request.entries[0]!.encryptedDataKey)).toBeNull();
        // The aggregate the Collaboration row renders is the server's, refreshed by the last page.
        expect(outcome.summary).toEqual(summary({ prepared: 2 }));
        expect(onProgress).toHaveBeenCalledWith({
            preparedCount: 2,
            pagesCommitted: 1,
            actionableTotal: 2,
        });
    });

    it('stops on a plain Session without key material or recipient discovery', async () => {
        const transport = createTransport([{ status: 'not_required' }]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'plain',
            scope,
            transport,
            sessionDataKey: null, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        expect(outcome.status).toBe('not_required');
        expect(outcome.preparedCount).toBe(0);
        expect(transport.patchPage).not.toHaveBeenCalled();
        expect(transport.fetchPage).not.toHaveBeenCalled();
    });

    it('does not settle a plain Session as prepared once the captured scope changed', async () => {
        const transport = createTransport([{ status: 'not_required' }]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'plain',
            scope,
            transport,
            sessionDataKey: null, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => false,
        });

        // The mode was read under the previous Home/Account; it cannot describe the current one.
        expect(outcome.status).toBe('scope_changed');
        expect(transport.fetchPage).not.toHaveBeenCalled();
    });

    it('refuses to start when this device holds no transferable standalone Session DEK', async () => {
        const transport = createTransport([requiredPage({ items: [await availableItem('account-a')] })]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            // An Account-scoped fallback reader yields no standalone 32-byte Session key.
            sessionDataKey: null, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        expect(outcome.status).toBe('session_data_key_unavailable');
        // Nothing is even discovered: no recipient identities are requested without usable material.
        expect(transport.fetchPage).not.toHaveBeenCalled();
        expect(transport.patchPage).not.toHaveBeenCalled();
    });

    it('rejects a wrong-length local key instead of sealing whatever bytes it was handed', async () => {
        const transport = createTransport([requiredPage({ items: [await availableItem('account-a')] })]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: new Uint8Array(16).fill(7), shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        expect(outcome.status).toBe('session_data_key_unavailable');
        expect(transport.fetchPage).not.toHaveBeenCalled();
    });

    it('skips a recipient whose Account cannot receive an envelope and still prepares the others', async () => {
        const transport = createTransport([
            requiredPage({
                items: [
                    unavailableItem('account-plain', 'plain_account'),
                    await availableItem('account-b'),
                    unavailableItem('account-setup', 'encryption_setup_required'),
                ],
            }),
            requiredPage({ items: [] }),
        ]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        const request = transport.patchPage.mock.calls[0]![0] as PatchSessionDataKeyEnvelopesV1;
        expect(request.entries.map((entry) => entry.recipientAccountId)).toEqual(['account-b']);
        expect(outcome.preparedCount).toBe(1);
        expect(outcome.skippedCount).toBe(2);
        // Truthful per-recipient exception reasons for the Collaboration exception rows.
        expect(outcome.recipientsNeedingSetup).toEqual([
            { recipientAccountId: 'account-plain', reason: 'plain_account' },
            { recipientAccountId: 'account-setup', reason: 'encryption_setup_required' },
        ]);
        // A recipient that cannot receive a key is not a delivery failure of this Session.
        expect(outcome.invalidBindingRecipients).toEqual([]);
        expect(outcome.status).toBe('incomplete');
    });

    it('skips only the recipient whose content key its advertised Account did not sign', async () => {
        const transport = createTransport([
            requiredPage({
                items: [await availableItem('account-forged', { signedBy: 'forger' }), await availableItem('account-b')],
            }),
            requiredPage({ items: [] }),
        ]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        // Unlike the membership-history page, each item carries its own binding, so one substituted
        // binding must not withhold the Session key from every other authorized recipient.
        const request = transport.patchPage.mock.calls[0]![0] as PatchSessionDataKeyEnvelopesV1;
        expect(request.entries.map((entry) => entry.recipientAccountId)).toEqual(['account-b']);
        expect(outcome.invalidBindingRecipients).toEqual(['account-forged']);
        expect(outcome.skippedCount).toBe(1);
    });

    it('re-seals a structurally invalid tuple so Prepare again repairs it through the same PATCH', async () => {
        const transport = createTransport([
            requiredPage({
                items: [await availableItem('account-a', { envelopeState: 'invalid' })],
                summary: summary({ invalid: 1 }),
            }),
            requiredPage({ items: [], summary: summary({ prepared: 1 }) }),
        ]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        const request = transport.patchPage.mock.calls[0]![0] as PatchSessionDataKeyEnvelopesV1;
        expect(request.entries).toHaveLength(1);
        expect(await openAs('account-a', request.entries[0]!.encryptedDataKey)).toEqual(SESSION_DATA_KEY);
        expect(outcome.status).toBe('complete');
    });

    it('counts only what the server committed, not what it sealed locally', async () => {
        const transport = createTransport(
            [requiredPage({ items: [await availableItem('account-a'), await availableItem('account-b')] })],
            // A concurrent manager already prepared one of them.
            () => 1,
        );

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
        });

        expect(outcome.preparedCount).toBe(1);
    });

    it('suppresses the PATCH and progress when the captured scope changes while sealing', async () => {
        let hostScopeCurrent = true;
        // Two recipients at the lane chunk of 1 guarantee one real inter-chunk yield: a single-item
        // batch never releases the thread, so a one-recipient page could not exercise this at all.
        const transport = createTransport([
            requiredPage({ items: [await availableItem('account-a'), await availableItem('account-b')] }),
        ]);
        const onProgress = vi.fn();

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => hostScopeCurrent,
            onProgress,
            // The Home/account switch lands between cooperative sealing chunks.
            yieldBetweenChunks: async () => { hostScopeCurrent = false; },
        });

        expect(outcome.status).toBe('scope_changed');
        expect(transport.patchPage).not.toHaveBeenCalled();
        expect(onProgress).not.toHaveBeenCalled();
    });

    it('abandons the commit when a real Account Encryption resets its generation mid-pass', async () => {
        const { Encryption } = await import('@/sync/encryption/encryption');
        const contentKeys = tweetnacl.box.keyPair();
        // The canonical Account encryption owner itself, built the way data-key credentials build
        // it — its generation methods are the contract under test, not a stand-in for them.
        const encryption = await Encryption.createFromContentKeyPair({
            publicKey: contentKeys.publicKey,
            machineKey: contentKeys.secretKey,
        });
        await encryption.initializeSessions(
            new Map([[SESSION_ID, new Uint8Array(32).fill(1)]]),
            { serverId: SERVER_ID },
        );

        const transport = createTransport([
            requiredPage({ items: [await availableItem('account-a'), await availableItem('account-b')] }),
        ]);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
            encryption,
            sealChunkSize: 1,
            // A real re-key for this Session on this Home bumps the generation between cooperative
            // sealing chunks, which is the only moment a pass can seal against a retired key.
            yieldBetweenChunks: async () => {
                await encryption.initializeSessions(
                    new Map([[SESSION_ID, new Uint8Array(32).fill(2)]]),
                    { serverId: SERVER_ID },
                );
            },
        });

        expect(outcome.status).toBe('scope_changed');
        expect(transport.patchPage).not.toHaveBeenCalled();
    });

    it('commits each served page as its own PATCH and settles on the final recheck', async () => {
        const pageSize = 3;
        const total = pageSize * 2 + 1;
        const accountIds = Array.from({ length: total }, (_, index) => `account-${index + 1}`);
        const pages: SessionDataKeyEnvelopePageV1[] = [];
        for (let start = 0; start < total; start += pageSize) {
            const slice = accountIds.slice(start, start + pageSize);
            const isLast = start + pageSize >= total;
            pages.push(requiredPage({
                items: await Promise.all(slice.map((accountId) => availableItem(accountId))),
                nextCursor: isLast ? null : encodeSessionDataKeyEnvelopeCursorV1(slice[slice.length - 1]!),
                summary: start === 0 ? summary({ pending: total }) : null,
            }));
        }
        pages.push(requiredPage({ items: [], summary: summary({ prepared: total }) }));
        const transport = createTransport(pages);

        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport,
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
            yieldBetweenChunks: async () => {},
        });

        expect(outcome.status).toBe('complete');
        expect(outcome.preparedCount).toBe(total);
        // The Home bounds a page to what one atomic PATCH accepts, so a commit never spans two pages.
        expect(transport.patchPage.mock.calls.map(([request]) =>
            (request as PatchSessionDataKeyEnvelopesV1).entries.map((entry) => entry.recipientAccountId)))
            .toEqual([accountIds.slice(0, 3), accountIds.slice(3, 6), accountIds.slice(6)]);
        expect(outcome.summary).toEqual(summary({ prepared: total }));
    });
    it('yields during binding verification even when every binding is invalid', async () => {
        const transport = createTransport([requiredPage({ items: [
            await availableItem('invalid-a', { signedBy: 'forger' }),
            await availableItem('invalid-b', { signedBy: 'forger' }),
        ] })]);
        let yields = 0;
        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope, transport, sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => true,
            sealChunkSize: 1,
            yieldBetweenChunks: async () => { yields += 1; },
        });
        expect(yields).toBeGreaterThan(0);
        expect(outcome.invalidBindingRecipients).toEqual(['invalid-a', 'invalid-b']);
        expect(transport.patchPage).not.toHaveBeenCalled();
    });

    it('does not replace scope cancellation with a stale plain-session response', async () => {
        let current = true;
        const outcome = await prepareCurrentSessionDataKeyEnvelopes({
            sessionEncryptionMode: 'e2ee',
            scope,
            transport: {
                fetchPage: async () => { current = false; return { status: 'not_required' }; },
                patchPage: async () => { throw new Error('unexpected PATCH'); },
            },
            sessionDataKey: SESSION_DATA_KEY, shareStatement: SHARED_WITH_TEAM,
            isHostScopeCurrent: () => current,
        });
        expect(outcome.status).toBe('scope_changed');
    });

});
