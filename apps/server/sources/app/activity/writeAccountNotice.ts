import { randomBytes, randomUUID } from 'node:crypto';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    decodePlainArtifactStoredContent,
    encodePlainArtifactStoredContent,
    sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import {
    ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
    AccountNoticeArtifactBodyV1Schema,
    AccountNoticeArtifactHeaderV1Schema,
    readOwnedNoticeArtifactV1,
    readOwnedNoticeMetricCurveV1,
} from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ArtifactBodyEnvelopeV1Schema, ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowCheckToldNoticeV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { deriveArtifactKindV1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { createArtifactTx, type CreateArtifactResult } from '@/app/artifacts/artifactWriteService';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { sealDataKeyForAccountRecipient } from '@/app/encryption/sealToAccountRecipient';
import { inTx, type Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

type AccountNoticeInput = Readonly<{
    accountId: string; artifactId?: string; title: string; logModule: string;
    body: Omit<ReturnType<typeof AccountNoticeArtifactBodyV1Schema.parse>, 'metricCurve' | 'listItems'>;
}>;

/** Seal server-originated Inbox items to the recipient through the ordinary Artifact writer. */
export async function writeAccountNotice(input: AccountNoticeInput): Promise<string | null> {
    return await inTx(tx => writeAccountNoticeInTx(tx, input), { transactionClass: 'artifact-create' });
}

export async function writeAccountNoticeInTx(tx: Tx, input: AccountNoticeInput): Promise<string | null> {
    return (await publishAccountNoticeInTx(tx, input, input.artifactId ?? randomUUID()))?.id ?? null;
}

type AccountNoticeWithPlainPresentation = AccountNoticeInput & {
    plainPresentation?: Readonly<{ title: string; body?: string }>;
    plainMetricCurve?: WorkflowMetricNoticeCurveV1;
};

export async function writeAccountNoticeOnce(
    input: AccountNoticeWithPlainPresentation,
    artifactId: string,
): Promise<{ id: string; didWrite: boolean; plainPresentation?: WorkflowCheckToldNoticeV1 } | null> {
    return await inTx(tx => publishAccountNoticeInTx(tx, input, artifactId), { transactionClass: 'artifact-create' });
}

function readRetainedPlainNoticePresentation(
    artifact: Extract<CreateArtifactResult, { ok: true }>['artifact'],
    accountId: string,
): WorkflowCheckToldNoticeV1 | undefined {
    if (artifact.encryptionMode !== 'plain') return undefined;
    const envelope = ArtifactBodyEnvelopeV1StoredSchema.safeParse(decodePlainArtifactStoredContent(artifact.body));
    const opened: Parameters<typeof readOwnedNoticeMetricCurveV1>[0] = {
        artifactId: artifact.id,
        ownerAccountId: artifact.ownerAccountId ?? undefined,
        access: artifact.access,
        publicAudience: artifact.publicAudience,
        header: decodePlainArtifactStoredContent(artifact.header),
        body: envelope.data?.body,
        shared: Boolean(artifact.sharedTeamIds?.length),
    };
    const notice = readOwnedNoticeArtifactV1(opened, accountId);
    if (!notice || notice.kind !== ACCOUNT_NOTICE_ARTIFACT_KIND_V1 || notice.source.kind !== 'host'
        || notice.source.topic !== 'notify_me' || notice.source.actionRequestId !== artifact.id) return undefined;
    return { title: notice.title, body: notice.body, curve: readOwnedNoticeMetricCurveV1(opened, accountId) };
}

async function publishAccountNoticeInTx(
    tx: Tx, input: AccountNoticeWithPlainPresentation, artifactId: string,
) {
    const { accountId, logModule } = input;
    // Recovery rotation takes the exclusive Account fence. Keep it out until the notice commits.
    await acquireAccountChangePublicationLocksInTx(tx, [accountId], {
        includeSingleAccount: true,
        intent: await resolveArtifactPublicationAdmissionIntent(tx),
    });
    const recipient = await readAccountSealRecipientInTx(tx, accountId);
    if (recipient.kind === 'unavailable') {
        log({ module: logModule, level: 'warn', reason: recipient.reason }, 'Inbox notice skipped');
        return null;
    }
    const plainPresentation = recipient.kind === 'plain' ? input.plainPresentation : undefined;
    const body = plainPresentation?.body === undefined ? input.body : { ...input.body, body: plainPresentation.body };
    const title = plainPresentation?.title ?? input.title;
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...body, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title, status: 'open' });
    const kind = deriveArtifactKindV1(header);
    const metricCurve = recipient.kind === 'plain' ? input.plainMetricCurve : undefined;
    const bodyEnvelope = ArtifactBodyEnvelopeV1Schema.parse({
        body: JSON.stringify(metricCurve ? AccountNoticeArtifactBodyV1Schema.parse({ ...body, metricCurve }) : body),
    });
    const key = recipient.kind === 'plain' ? null : new Uint8Array(randomBytes(32));
    try {
        const written = await createArtifactTx(tx, {
            actorUserId: accountId,
            artifactId,
            kind: encodeArtifactKindV1(kind),
            homeSealedNotice: true,
            ...(body.source.kind === 'host' && body.source.topic === 'account_sign_in'
                ? { allowAccountBudgetOverflow: true } : {}),
            header: key ? await sealSessionDataKeyBundleV0(header, key) : Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
            body: key ? await sealSessionDataKeyBundleV0(bodyEnvelope, key) : Buffer.from(encodePlainArtifactStoredContent(bodyEnvelope), 'base64'),
            dataEncryptionKey: key && recipient.kind !== 'plain'
                ? await sealDataKeyForAccountRecipient({ recipient, purpose: 'account-notice', dataKey: key })
                : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
        });
        if (written.ok) {
            const result = { id: artifactId, didWrite: written.didWrite };
            if (written.didWrite) return {
                ...result, plainPresentation: recipient.kind === 'plain' ? { title: header.title, body: body.body, curve: metricCurve } : undefined,
            };
            // Artifact creation returns an existing same-owner row even when it belongs to a different kind.
            if (written.artifact.kindHint !== kind.kindHint) return null;
            if (recipient.kind !== 'plain') return { ...result, plainPresentation: undefined };
            const retained = readRetainedPlainNoticePresentation(written.artifact, accountId);
            return retained ? { ...result, plainPresentation: retained } : null;
        }
        log({ module: logModule, level: 'warn', reason: written.error,
            ...(written.error === 'quota_exceeded' ? { budget: written.budget } : {}) }, 'Inbox notice skipped');
        return null;
    } finally {
        key?.fill(0);
    }
}
