import { CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { PortableComposerAttachmentV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import type { NewSessionComposerAttachmentSeedV1 } from '@/sync/domains/state/persistence';
import { t } from '@/text';

export function isCurrentUiContextAttachment(identity: Readonly<{ pluginId: string; localId: string }>): boolean {
    return identity.pluginId === CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.pluginId
        && identity.localId === CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.localId;
}

export function resolveCurrentUiContextAttachmentSeed(seed: NewSessionComposerAttachmentSeedV1) {
    const attachment = { pluginId: seed.pluginId, localId: seed.attachmentLocalId };
    if (!isCurrentUiContextAttachment(attachment)) return null;
    const parsed = PortableComposerAttachmentV1Schema.safeParse({
        v: 1,
        instanceId: seed.instanceId,
        attachment,
        ...seed.value,
        presentation: { ...seed.value.presentation, typeLabel: t('common.currentPage') },
    });
    return parsed.success ? parsed.data : null;
}
