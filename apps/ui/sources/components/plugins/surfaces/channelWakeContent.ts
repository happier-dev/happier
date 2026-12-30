import { AutomationOccurrenceEvidenceV1ReadSchema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { openAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import { createAccountScopedStoredContentHistoryReader, openAccountScopedBlobCiphertext, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PluginWebhookDeliveryContentV1Schema } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import type { PluginWebhookDeliveryWakeReadResultV1 } from '@happier-dev/protocol/plugins/webhooks/statusV1';
import { readTelegramUpdate, TELEGRAM_CHANNEL_PLUGIN_ID } from '@happier-dev/plugins-channel-telegram/hosted';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';

import { decodeBase64 } from '@/encryption/base64';
import { decryptBox } from '@/encryption/libsodium';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { openContextualXWingBox } from '@/sync/encryption/nativeCryptoWorker/openContextualXWingBox';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type Wake = PluginWebhookDeliveryWakeReadResultV1;
type Opening = Awaited<ReturnType<typeof resolveAccountScopedStorageContext>>;
const decoder = new TextDecoder('utf-8', { fatal: true });

async function readIncoming(incoming: Wake['incoming'], opening: Opening, signal: AbortSignal) {
    if (!incoming) return null;
    if (incoming.t === 'plain') return opening.mode === 'plain' ? incoming.v : null;
    if (opening.mode !== 'e2ee') return null;
    const envelope = decodeBase64(incoming.c);
    let bytes: Uint8Array | null = null;
    if (incoming.t === 'encrypted') {
        if (opening.material.type === 'contentRoot') return null;
        const key = resolveAccountContentSecretKey(opening.material);
        try {
            bytes = decryptBox(envelope, key);
        } finally {
            key.fill(0);
        }
    } else if (opening.material.contentRoot) {
        const seed = deriveAccountXWingSeedV1(opening.material.contentRoot);
        try {
            const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
            const recipient = await createXWingDraft11Recipient(seed);
            try {
                bytes = await openContextualXWingBox({ envelope, recipient, purpose: 'webhook-delivery', context: new Uint8Array(0) }, signal);
            } finally {
                recipient.secretKey.fill(0);
            }
        } finally {
            seed.fill(0);
        }
    }
    if (!bytes) return null;
    try {
        return PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(decoder.decode(bytes)));
    } finally {
        bytes.fill(0);
    }
}

export async function readChannelWakeText(wake: Wake, contributionPluginId: string, scope: ServerAccountScope, signal: AbortSignal):
Promise<Readonly<{ incoming?: string | null; reply?: string | null }>> {
    const details = wake.connectionWake;
    if (!details) return {};
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const opening = await resolveAccountScopedStorageContext(account.credentials, {
            usage: 'identity', serverId: account.serverId, serverUrl: account.endpointUrl, signal,
            readIdentity: async () => projectAccountEncryptionIdentity(await account.readBorrowedAccountEncryptionCurrentness(signal)),
        });
        const { mode, material } = opening;
        if (details.endToEndEncrypted !== (mode === 'e2ee')) return {};
        const history = createAccountScopedStoredContentHistoryReader(opening.readPredecessorHistory);
        try {
            const conversation = wake.incomingConversation;
            const evidenceKind = AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1;
            const evidence = conversation?.t === 'plain' && mode === 'plain' ? conversation.v
                : conversation?.t === 'encrypted' && material ? (await history.open({ kind: evidenceKind, mode, content: conversation }, predecessorHistory => {
                    const opened = openAccountScopedBlobCiphertext({ kind: evidenceKind, material, ciphertext: conversation.c, predecessorHistory });
                    return { status: opened ? 'available' : 'unavailable', value: opened?.value };
                })).value : undefined;
            const parsed = AutomationOccurrenceEvidenceV1ReadSchema.safeParse(evidence);
            const input = parsed.success && parsed.data.kind === 'conversation' ? parsed.data.input : null;
            let incoming = input && typeof input === 'object' && !Array.isArray(input) && 'text' in input
                && typeof input.text === 'string' ? input.text : null;
            if (!incoming && contributionPluginId === TELEGRAM_CHANNEL_PLUGIN_ID) {
                incoming = await readIncoming(wake.incoming, opening, signal).then(content => content
                    ? readTelegramUpdate(JSON.parse(decoder.decode(decodeBase64(content.rawBodyBase64))))?.message?.text ?? null
                    : null).catch(() => null);
            }
            const result = wake.reply;
            const reply = result ? (await history.open({ kind: 'automation_run_result', mode, content: result }, predecessorHistory => {
                const opened = openAutomationRunResultStoredEnvelopeV1({ mode, material: material ?? undefined, predecessorHistory, envelope: result });
                return { status: opened.kind === 'contentInvalid' ? 'unavailable' : 'settled', opened };
            })).opened : null;
            account.assertCurrent();
            return {
                incoming,
                reply: reply?.kind === 'available' && reply.correspondence.runId === wake.automationRunId ? reply.result.text : null,
            };
        } finally {
            history.dispose();
        }
    } finally {
        account.dispose();
    }
}
