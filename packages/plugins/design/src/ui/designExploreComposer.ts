import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { ComposerOperationV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DESIGN_MIX_ATTACHMENT_ID } from '../actions/designAttachmentIds.js';
import {
    DesignExploreAttachmentValueSchema, designExploreBadge, designExplorePartKey,
    type DesignExploreAttachmentValue,
} from '../artifacts/designExplore.js';
import { say } from './designText.js';

export function createDesignExploreComposer(
    host: Pick<PluginUiHostApi, 'readComposer' | 'applyComposer' | 'focusComposer'>,
    sessionId: string,
    options: { signal: AbortSignal },
) {
    const ref = { kind: 'session' as const, sessionId };
    async function read() {
        const result = await host.readComposer(ref, options);
        if (result.status !== 'ready') return null;
        const attachment = result.snapshot.attachments.find(item => item.attachment.pluginId === DESIGN_PLUGIN_ID
            && item.attachment.localId === DESIGN_MIX_ATTACHMENT_ID);
        const parsed = DesignExploreAttachmentValueSchema.safeParse(attachment?.value);
        return { snapshot: result.snapshot, attachment, explore: parsed.success ? parsed.data : undefined };
    }

    const composerChanged = () => say('plugins.design.ui.theComposerChangedTryAdding', 'The composer changed. Try adding these parts again.');

    return {
        async active(previous: DesignExploreAttachmentValue['previous']) {
            const current = await read();
            return current?.explore?.previous.runId === previous.runId;
        },
        async write(next: DesignExploreAttachmentValue, recovery?: { note: string; restore?: boolean }) {
            const current = await read();
            if (!current?.snapshot.state.editable) return undefined;
            // The sent text becomes the whole brief, so another message must not be taken for it.
            if (next.previous.editBrief && current.snapshot.text && !current.explore?.previous.editBrief) {
                throw new PluginError({ code: 'conflict',
                    message: say('plugins.design.ui.yourMessageAlreadyHasText', 'Your message already has text. Send or clear it, then try again.') });
            }
            const active = current.explore;
            // Edit Brief restores a request with no parts. Keep the current picks available to Send.
            if (recovery?.restore && active && (
                active.mode !== next.mode
                || (next.previous.editBrief ? active.parts.length > 0
                    : active.parts.length !== next.parts.length
                        || active.parts.some((part, index) => designExplorePartKey(part) !== designExplorePartKey(next.parts[index]!)))
                || active.previous.runId !== next.previous.runId
                || (active.previous.recoveryRunId !== undefined && active.previous.recoveryRunId !== next.previous.recoveryRunId)
            )) {
                throw new PluginError({ code: 'conflict', message: composerChanged() });
            }
            const existing = recovery?.restore ? undefined : active;
            const parts = new Map((existing?.parts ?? []).map(part => [designExplorePartKey(part), part]));
            for (const part of next.parts) parts.set(designExplorePartKey(part), part);
            const draft: DesignExploreAttachmentValue = existing
                ? { ...existing, parts: [...parts.values()] } : next;
            const value = projectNativeJsonValueForTransport(draft);
            const presentation = { label: designExploreBadge(draft).label };
            const operations: ComposerOperationV1[] = [current.attachment ? {
                kind: 'attachment.update', instanceId: current.attachment.instanceId,
                update: { value, presentation },
            } : { kind: 'attachment.add', attachmentLocalId: DESIGN_MIX_ATTACHMENT_ID, value: { key: 'exploration', value, presentation } }];
            if (recovery?.note && !current.snapshot.text) operations.push({ kind: 'text.set', text: recovery.note });
            const result = await host.applyComposer(ref, { expectedRevision: current.snapshot.revision, operations }, options);
            if (result.status !== 'applied') {
                throw new PluginError({
                    code: result.status === 'invalidOperation' ? result.reason : result.status,
                    details: result,
                    message: result.status === 'conflict' ? composerChanged()
                        : result.status === 'invalidOperation' && result.reason === 'attachment_authority_mismatch'
                            ? say('plugins.design.ui.theSessionComposerCouldNot', 'The Session composer could not verify this Design badge.')
                            : say('plugins.design.ui.theExploreBadgeCouldNot', 'The Explore badge could not be added.'),
                });
            }
            // Focus is presentation. The composer has already accepted the badge.
            void host.focusComposer(ref, options).catch(() => undefined);
            return draft;
        },
    };
}
