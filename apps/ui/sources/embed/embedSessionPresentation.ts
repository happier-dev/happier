import { deriveEmbedAccessFromGrantV1 } from '@happier-dev/protocol/embed';

import type { SessionViewEmbeddedPresentation } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';

import type { EmbedSessionRuntimeSnapshot } from './runtime/createEmbedSessionRuntime';

/** The embedded Session presentation for the admitted scope; the renderer intersects capabilities itself. */
export function buildEmbedSessionPresentation(
    snapshot: Pick<EmbedSessionRuntimeSnapshot, 'phase' | 'self' | 'ui' | 'hasSessionComposerOptions'> & Partial<Pick<EmbedSessionRuntimeSnapshot, 'reconnecting'>>,
): SessionViewEmbeddedPresentation {
    const inheritSessionExecutionOptions = snapshot.self?.accountEncryptionMode === 'e2ee';
    const access = snapshot.self && (!inheritSessionExecutionOptions || snapshot.hasSessionComposerOptions)
        ? deriveEmbedAccessFromGrantV1(snapshot.self.grant) : null;
    return {
        kind: 'embedded',
        navigation: 'none',
        // Approve may be granted without Send, so hiding the composer must not hide granted approval actions.
        composer: 'auto',
        composerInputLocked: snapshot.reconnecting === true,
        attachments: snapshot.self?.embedConfig?.ui.attachments !== false && snapshot.ui.attachments !== false,
        modelPicker: snapshot.ui.modelPicker !== false && access?.changeModel === true,
        // Change model is its own grant decision, independent of Send.
        modelSelectionGranted: access?.changeModel === true,
        allowedModels: snapshot.self?.grant.models ?? null,
        permissionModePicker: access?.permissionModes ?? null,
        inheritSessionExecutionOptions,
        readOnlyNotice: 'readOnly',
    };
}
