import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceHeldItemV1 } from '@happier-dev/protocol/actions/specs/session/messages';
import type { VoiceVisualComputerBinding } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { readAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { readPrivateEntryMediaSignal } from '@/components/ui/forms/privateEntry';
import { flattenAnnotatedImage } from '@/components/ui/media/annotation/flattenImage';
import { randomUUID } from '@/platform/randomUUID';
import { isFinishedComputerCapture, openComputerRecording, readComputerRecordings } from '@/sync/domains/computer/computerRecording';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { findLast } from '@/utils/findLast';

type SendOptions = NonNullable<Parameters<typeof createFrontDoorActionExecute>[1]>;
type HeldFile = Readonly<{ ok: true; source: AttachmentDraft['source']; label: string;
    /** Why the call no longer holds this item, or null while it does. */
    refusal: () => ActionExecuteFailure | null | Promise<ActionExecuteFailure | null> }>;

// The bare code sounds like an unreachable Session; the reason says what is missing.
const unavailable = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
    details: { reason: 'held_item_unavailable' } } as const;

/** The still as the person sees it: cropped, their marks drawn in, covers opaque. */
async function readHeldPicture(share: VoiceVisualComputerBinding): Promise<HeldFile | ActionExecuteFailure> {
    const privateEntry = readPrivateEntryMediaSignal();
    const held = share.marks.read();
    const uri = held?.picture.uri;
    if (!held || !uri || privateEntry.aborted) return unavailable;
    const marks = [...held.person.marks, ...held.voice.marks];
    if (!marks.length && !held.person.crop) return unavailable;
    const image = await flattenAnnotatedImage({ uri, ...held.picture.image }, { ...held.person, marks }, { opaqueRedaction: true });
    if (!image.ok) return unavailable;
    return { ok: true, label: t('voicePresence.heldPicture.marked'), refusal: () => !privateEntry.aborted && share.marks.read() === held ? null : unavailable,
        source: { kind: 'memory', bytes: image.png, name: 'Marked picture.png', mimeType: 'image/png' } };
}

async function readHeldRecording(share: VoiceVisualComputerBinding, recordingId: string, signal: AbortSignal): Promise<HeldFile | ActionExecuteFailure> {
    const { machineId } = share.source;
    const { serverId, accountId } = share.accountScope;
    const execute = createFrontDoorActionExecute();
    // Its Machine keeps the clips of this share; the last finished one is what the call holds.
    const refusal = async () => {
        const listed = await execute(recordingIds.list, { machineId, sourceId: share.sourceId }, {
            surface: 'ui', authority: 'present_user', defaultSessionId: null, serverId, runtimeAccountId: accountId, expectedAccountId: accountId,
            externalActionTarget: { kind: 'machine', machineId }, signal,
        });
        if (!listed.ok) return listed;
        return findLast(readComputerRecordings(listed.result), isFinishedComputerCapture)?.recordingId === recordingId ? null : unavailable;
    };
    const refused = await refusal();
    if (refused) return refused;
    const account = await captureLazyActionAccountContext(serverId, signal);
    try {
        const opened = await openComputerRecording({ recording: { machineId, sourceId: share.sourceId, recordingId }, execute,
            accountLifetime: account.accountLifetime, maxBytes: readAttachmentsUploadConfig().maxFileBytes, signal });
        return opened.ok ? { ok: true, source: opened.source, label: opened.source.name, refusal } : opened;
    } finally { account.dispose(); }
}

/**
 * Attaches what the call already holds of the shared window to one ordinary Session message. The bytes stay on this
 * device until the ordinary approval, which names the item, and only that item is uploaded. No Session draft is read.
 */
export async function prepareHeldItemSend(input: Readonly<{
    share: VoiceVisualComputerBinding | null;
    item: VoiceHeldItemV1;
    message: string;
    sessionId: string;
    signal: AbortSignal;
}>): Promise<Readonly<{ ok: true; options: Pick<SendOptions, 'sessionSendMessage' | 'sessionMessageComposerSubmission' | 'hostActionApprovalLifetime'> }> | ActionExecuteFailure> {
    const { share, item, signal } = input;
    if (!share || share.signal.aborted) return unavailable;
    const held = item.kind === 'picture' ? await readHeldPicture(share) : await readHeldRecording(share, item.recordingId, signal);
    if (!held.ok) return held;
    const isCurrent = () => !share.signal.aborted && !signal.aborted;
    return { ok: true, options: {
        sessionSendMessage: async (args, deliver) => deliver && isCurrent() ? await held.refusal() ?? await deliver(args) : unavailable,
        sessionMessageComposerSubmission: {
            sourceComposerRef: { kind: 'session', sessionId: input.sessionId }, isCurrent, reviewLabel: held.label,
            legacyAttachments: { drafts: [{ id: randomUUID(), source: held.source, status: 'pending' }],
                config: readAttachmentsUploadConfig(), originalMessage: input.message,
                onUploadedDraftCheckpoint: () => {}, onUploadedDraftCheckpointStale: () => {} },
        },
        hostActionApprovalLifetime: { actionId: 'session.message.send', signal, surface: 'voice' },
    } };
}
