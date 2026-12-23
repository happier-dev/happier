import type { AccountApiTokenSelfV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { deriveEmbedAccessFromGrantV1, type EmbedUiOverridesV1 } from '@happier-dev/protocol/embed';

import type { SessionViewEmbeddedPresentation } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';

import type { EmbedSessionRuntimeSnapshot } from './runtime/createEmbedSessionRuntime';

/**
 * The frame's own "Change model" decision. On an encrypted Account the Session's current model and
 * permission mode belong to the owner's sealed metadata, which an Embed can't open, so its chats
 * offer neither control.
 */
function canChangeModel(self: AccountApiTokenSelfV1 | null): boolean {
    return self !== null && self.accountEncryptionMode !== 'e2ee' && deriveEmbedAccessFromGrantV1(self.grant).changeModel;
}

/**
 * Whether the embed's chats may show the model picker: the host may hide it, never add it. The
 * enforced half is the grant's own "Change model" decision, the same derivation Settings → Embeds
 * edits and previews (`deriveEmbedAccessFromGrantV1().changeModel`), so a picker never offers a
 * change the grant refuses.
 */
export function isEmbedModelPickerShown(self: AccountApiTokenSelfV1 | null, ui: EmbedUiOverridesV1): boolean {
    return ui.modelPicker !== false && canChangeModel(self);
}

/** The embedded Session presentation for the admitted scope; the renderer intersects capabilities itself. */
export function buildEmbedSessionPresentation(
    snapshot: Pick<EmbedSessionRuntimeSnapshot, 'phase' | 'self' | 'ui'> & Partial<Pick<EmbedSessionRuntimeSnapshot, 'reconnecting'>>,
): SessionViewEmbeddedPresentation {
    const inheritSessionExecutionOptions = snapshot.self?.accountEncryptionMode === 'e2ee';
    return {
        kind: 'embedded',
        navigation: 'none',
        // Approve may be granted without Send, so hiding the composer must not hide granted approval actions.
        composer: 'auto',
        composerInputLocked: snapshot.reconnecting === true,
        attachments: snapshot.self?.embedConfig?.ui.attachments !== false && snapshot.ui.attachments !== false,
        modelPicker: isEmbedModelPickerShown(snapshot.self, snapshot.ui),
        // Change model is its own grant decision, independent of Send.
        modelSelectionGranted: canChangeModel(snapshot.self),
        allowedModels: snapshot.self?.grant.models ?? null,
        permissionModePicker: inheritSessionExecutionOptions ? null : snapshot.self?.grant.permissionModes ?? null,
        inheritSessionExecutionOptions,
        readOnlyNotice: 'readOnly',
    };
}
