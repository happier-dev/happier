import type { SessionImageMediaReferenceV1 } from '@happier-dev/protocol/sessions/media/imageReferenceV1';

import { appendToSessionDraft } from '@/components/sessions/composer/appendToSessionDraft';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { resolveStoredImageReadScope } from '@/sync/domains/session/media/resolveStoredImageReadScope';
import { createSessionFilePreviewSource } from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';

const unavailable = (errorCode = 'simulator_screenshot_unavailable') => ({ ok: false as const, errorCode, step: 'screenshot' });

/** A screenshot the person takes is a picture in the message they are writing, like any picked picture. */
export async function addSimulatorScreenshotToDraft(input: Readonly<{
    sessionId: string;
    /** The Machine that took and stored the picture. */
    daemon: Readonly<{ serverId: string | null; machineId: string | null; happyHomeDir: string | null }>;
    media: SessionImageMediaReferenceV1;
    deviceName: string;
}>): Promise<Readonly<{ ok: true }> | ReturnType<typeof unavailable>> {
    const file = input.media.file;
    const serverId = input.daemon.serverId;
    const scope = file ? resolveStoredImageReadScope({ storage: file.storage, sessionScope: null, daemon: input.daemon }) : null;
    if (!file || !scope || !serverId) return unavailable();
    const account = await resolveServerCredentialAccountScope(serverId);
    if (account.kind !== 'bound') return unavailable();
    const preview = await createSessionFilePreviewSource({ scope, filePath: file.path, mimeType: file.mimeType,
        expectedSizeBytes: input.media.sizeBytes, maxBytes: null, retainBytes: true });
    if (!preview.ok) return unavailable(preview.errorCode);
    const { source } = preview;
    try {
        if (!source.bytes) return unavailable();
        const appended = await appendToSessionDraft({
            sessionTarget: { ...account.scope, sessionId: input.sessionId },
            items: [{ kind: 'image', source: { kind: 'memory', bytes: source.bytes, name: `${input.deviceName}.png`, mimeType: file.mimeType } }],
        });
        if (appended.status === 'applied') return { ok: true };
        return unavailable(appended.status === 'invalidOperation' ? appended.reason : appended.status);
    } finally {
        if (source.kind === 'object-url') source.revoke();
        else await source.delete();
    }
}
