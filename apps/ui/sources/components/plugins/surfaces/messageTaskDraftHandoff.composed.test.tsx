// @vitest-environment jsdom
import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import type { PluginClientActionHandler } from '@happier-dev/plugin-sdk/actions';
import { createPluginRegistrationScope } from '@/sync/domains/plugins/registrationScope';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { derivePluginClientContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';
import { MessageActionAvailableSnapshotV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { buildAttachmentMessageMeta, buildUploadedAttachment } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { resolveMessageActionSnapshotFromCurrentMessageV1 } from '@happier-dev/session-core/messages';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { createPluginAccountBundledSelectionV1 } from '@happier-dev/protocol/plugins/availability';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { activate } from '@happier-dev/plugins-triage/happier-plugin-ui/triage-mounted-ui-action-native';
import { renderSurface } from '@happier-dev/plugins-triage/happier-plugin-ui/triage-list-page-native';

import { readTriageTaskDraftLaunch } from '../../../../../../packages/plugins/triage/src/ui/taskDraftHandoff';
import { renderScreen } from '@/dev/testkit';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getPluginUiEphemeralSharedScope, usePluginUiEphemeralSharedScopeBinding } from './pluginUiEphemeralSharedScope';

describe('Action → Tasks draft through the host shared scope', () => {
    it.each(['Machine source', 'Account', 'Account file', 'Account picture', 'Account captioned file'] as const)('keeps the selected %s draft across sibling artifacts and a committed destination rebind until the person closes it', async scenario => {
        const retirement = new AbortController();
        const accountLifetime: ActiveServerAccountScopeLifetime = {
            scope: { serverId: 'home', accountId: 'account' },
            isCurrent: () => !retirement.signal.aborted,
            onRetire: listener => {
                retirement.signal.addEventListener('abort', listener);
                return { dispose: () => retirement.signal.removeEventListener('abort', listener) };
            },
        };
        // QA-REVIEWS-1 nov19-resume127: the admitted Action is a development
        // source occurrence, not an Account-selected plugin release.
        const executionOrigin = { serverIdentityId: 'home', sourceRef: {
            machineId: 'a2f3ba01-5a2e-4c82-a91d-ccd567c88fb3', pluginId: PLUGIN_MANIFEST.id,
            sourceCustody: { kind: 'development' as const, registeredRootId: '/qa/triage' },
        } };
        const parsedManifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!parsedManifest.ok) throw new Error('Invalid Triage manifest');
        const selection = createPluginAccountBundledSelectionV1({ packageName: '@happier-dev/plugins-triage', manifest: parsedManifest.manifest });
        const fromReview = scenario === 'Machine source';
        const attachment = scenario === 'Account picture' ? { name: 'Screenshot.png', mimeType: 'image/png' }
            : scenario === 'Account file' || scenario === 'Account captioned file' ? { name: 'Notes. Revised.txt', mimeType: 'text/plain' } : null;
        const caption = scenario === 'Account captioned file' ? 'Investigate the notes' : '';
        const picture = scenario === 'Account picture';
        const photoHandle = { v: 1 as const, sessionId: 'session', id: 'picture-storage-handle' };
        const displayText = picture ? formatInlineReferenceTokenV1({ label: 'Image #1', ref: 'attachment:uploaded-picture' }) : caption;
        const identity = fromReview ? { executionOrigin } : { pluginGenerationId: selection.custodyId };
        const occurrenceId = 'happier.triage:81';
        const actionScope = getPluginUiEphemeralSharedScope({ accountLifetime,
            pluginId: PLUGIN_MANIFEST.id, occurrenceId, ...identity,
            artifactDigest: `sha256:${'a'.repeat(64)}`, isCurrent: () => true });
        const declaration = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === 'tasks/open-create-v1');
        if (declaration?.execution.target !== 'client') throw new Error('Missing Tasks client Action');
        const target = { ...declaration.execution.client, platform: 'web' as const };
        const registrations = createPluginRegistrationScope({ pluginId: PLUGIN_MANIFEST.id,
            target: { realm: 'client', ...target },
            rights: derivePluginClientContributionRegistrationRights(PLUGIN_MANIFEST.contributes, target) });
        activate(registrations.api);
        const action = registrations.commit().find(entry => entry.family === 'actions' && entry.localId === declaration.id);
        if (action?.family !== 'actions') throw new Error('Missing registered Action');
        // Registration captures are opaque at the host boundary; the declared realm is client.
        const handler = action.value as PluginClientActionHandler;
        let launchInput: unknown;
        const fixture = await createPluginUiTestkit({ identity: { instanceId: 'message-launch', mountNonce: 'launch' },
            authorPlugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            surface: defineUiSurface(() => null), surfaceContext: createSurfaceContextFixture({
                mount: { kind: 'destination', destination: { pluginId: PLUGIN_MANIFEST.id, localId: 'tasks' }, container: 'appPage' },
            }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {
                openSurface: ({ input }) => { launchInput = input; },
                // Genuine remote Account/daemon transport boundary; opening a draft must work before these reads recover.
                executeAction: () => { throw new Error('Account transport unavailable'); },
            } });
        let mounted: Awaited<ReturnType<typeof renderScreen>> | undefined;
        const lifetimes = [{ isCurrent: () => true }, { isCurrent: () => true }];
        function Destination({ binding }: Readonly<{ binding: number }>) {
            const shared = usePluginUiEphemeralSharedScopeBinding({ accountLifetime,
                pluginId: PLUGIN_MANIFEST.id, occurrenceId, ...identity,
                artifactDigest: `sha256:${'b'.repeat(64)}`, mountLifetime: lifetimes[binding]! });
            const node = renderSurface({ ...fixture.context, launchInput });
            if (!React.isValidElement(node)) throw new Error('Expected a provider surface');
            // The physical host attaches private bindings to the public surface's returned provider.
            return React.cloneElement(node as React.ReactElement<{ ephemeralSharedScope: PluginEphemeralSharedScope | null }>,
                { ephemeralSharedScope: shared });
        }
        try {
            const source = { sessionId: 'session', messageId: 'message', observedRevision: 'revision', seq: 1, messageRole: 'user' } as const;
            const resolution = attachment === null ? null : resolveMessageActionSnapshotFromCurrentMessageV1({
                reference: { v: 1, sessionId: source.sessionId, messageId: source.messageId, observedRevision: source.observedRevision },
                durableResolution: { status: 'available', message: source },
                currentMessage: { ...source, decryptedContent: { role: 'user', content: { type: 'text', text: 'Agent-facing input' },
                    meta: { displayText, ...buildAttachmentMessageMeta([buildUploadedAttachment({
                        ...attachment, path: 'uploads/' + attachment.name, sizeBytes: 42,
                        ...(picture ? { id: 'uploaded-picture', attachmentHandle: photoHandle } : {}),
                    })]) } } },
            });
            if (resolution && resolution.status !== 'available') throw new Error('Message Action refused: ' + resolution.status);
            await expect(handler(fromReview ? { originReview: {
                reviewId: 'review-selected', findingIds: ['saved-root-first', 'saved-root-second'],
            } } : {}, {
                plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
                contribution: { id: declaration.id, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${declaration.id}` },
                invocationSurface: 'agent', signal: new AbortController().signal,
                ui: fixture.context.hostApi, ephemeralSharedScope: actionScope,
                ...(resolution ? { messageAction: resolution.snapshot } : scenario === 'Account' ? { messageAction: MessageActionAvailableSnapshotV1Schema.parse({ sessionId: 'session', messageId: 'message',
                    observedRevision: 'revision', role: 'agent', contentCategory: 'text', seq: 1,
                    visibleText: 'A selected message\nwith its complete draft', structuredPresentationSummary: null,
                    provenanceCategory: 'owner' }) } : {}),
            })).resolves.toEqual({ status: 'applied' });
            if (attachment !== null) {
                expect(readTriageTaskDraftLaunch(actionScope, launchInput)).toMatchObject({ status: 'ready', fields: {
                    title: caption || attachment.name,
                    origin: { sessionId: source.sessionId, messageId: source.messageId, observedRevision: source.observedRevision,
                        role: source.messageRole, quote: caption || attachment.name },
                } });
            }
            mounted = await renderScreen(<Destination binding={0} />);
            expect(mounted.getTextContent()).toContain('Where does it belong?');
            await mounted.update(<Destination binding={1} />);
            expect(mounted.getTextContent()).toContain('Where does it belong?');
            expect(mounted.getTextContent()).not.toContain('This task draft is no longer available');
            const close = mounted.findAll(node => node.props.testID === 'triage-shell-detail-region:back'
                && typeof node.props.onPress === 'function')[0];
            expect(close).toBeDefined();
            await act(async () => { close!.props.onPress(); });
            expect(mounted.getTextContent()).not.toContain('Where does it belong?');
            await mounted.update(<Destination binding={0} />);
            expect(mounted.getTextContent()).not.toContain('This task draft is no longer available');
            await mounted.unmount();
            mounted = await renderScreen(<Destination binding={0} />);
            // A later open of the already-canceled address cannot recover its text.
            expect(mounted.getTextContent()).toContain('This task draft is no longer available');
        } finally {
            await mounted?.unmount();
            await fixture.dispose();
            retirement.abort();
        }
    });
});
