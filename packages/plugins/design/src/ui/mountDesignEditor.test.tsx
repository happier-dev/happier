// @vitest-environment jsdom
import { watchDesignAppearance } from './designAppearance.js';
import { readDesignWorkDocument } from './designArtifactReads.js';
import { setDesignTranslations } from './designText.js';
import { act } from 'react';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createArtifactPublicLinkOwnerReviewActionsV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { artifactWriteAttributionFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createTargetActionExecutor } from '../../../../../apps/cli/src/plugins/runtime/invocation/actionExecutor';
import { createUnavailablePluginInvocationServiceBinding } from '../../../../../apps/cli/src/plugins/runtime/invocation/services/factory';
import { createTargetActionCurrentIntentAdapter } from '../../../../../apps/cli/src/session/actions/approvals/targetActionCurrentIntent';
import { settleTargetActionExecution } from '../../../../../apps/cli/src/session/actions/approvals/targetActionSettlement';
import { DiscussionListQueryV1Schema } from '@happier-dev/protocol/discussions/query';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mountedRenderMethodV1, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/plugin-sdk/ui/client';
import type { HostedMountedRenderGuestMessageV1, MountedRenderGuestTransport } from '@happier-dev/plugin-sdk/ui/client';
import { pluginActionRequiresPresentUserIntent } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { createHostedMountedRenderBridge, type HostedMountedRenderScope } from '../../../../../apps/ui/sources/components/plugins/surfaces/mountedRenderReceiver.js';

import { DesignLayerEditBatchV1Schema, DesignWorkV1Schema, editDesignWorkLayers, type DesignLayerEditV1 } from '../artifacts/designWorkV1.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { lintDesignGeometry } from '../artifacts/designLint.js';
import { DesignLintResultV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { createInMemoryAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { SOCIAL_ACTIONS } from '../../../social/src/actionIds.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiActionExecutionOptions, PluginUiContextEnrichmentV1, PluginUiDeviceStateRequestV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { derivePluginSessionInputLocalIdV1 } from '@happier-dev/plugin-sdk/sessions';
import { CanvasEditProposeInputV1Schema, DiscussionCreateInputV1Schema, DiscussionReplyInputV1Schema, SESSION_INPUT_HANDOFF_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type DiscussionOpenedMessageV1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, RegistryAssetPackPayloadV1Schema } from '@happier-dev/plugin-sdk/resources';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, designActionName } from '../actions/designActionIds.js';
import { DESIGN_MIX_ATTACHMENT } from '../actions/designMixActions.js';
import { DESIGN_BLOCK_ACTION_IDS, designBlockActions } from '../actions/designBlockActions.js';
import { runDesignRenderAction, type DesignRenderEffects } from '../actions/designRenderActions.js';
import { designActions } from '../actions/designActions.js';
import { designBuildActions } from '../actions/designBuildActions.js';
import { designCommentActions } from '../actions/designCommentActions.js';
import { publishedDiscussions } from '../testkit/publishedDiscussions.js';
import { designExportActions } from '../actions/designExportActions.js';
import { designMediaActions } from '../actions/designMediaActions.js';
import { designBackgroundRemovalActions } from '../actions/designBackgroundRemoval.js';
import { DesignProposalDiscussionReceiptSchema } from '../actions/designProposalContracts.js';
import { DesignRepoWorkReadResultSchema, encodeDesignRepoActionMedia } from '../actions/designRepoContracts.js';
import { createDesignAssetPackArtifactInput } from '../artifacts/designAssetPack.js';
import { placeDesignBlock } from '../artifacts/designBlocks.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { insertChoice, openInsertPanel } from '../testkit/insertPanel.js';
import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { DESIGN_DETAILS_ID, DESIGN_STUDIO_ID } from './designPage.js';
import { createDesignMixFixture, selection } from '../../testkit/designMixFixture.js';
import { mountDesignEditor as mountHostedDesignEditor, type DesignArtifactEditorOpened, type DesignEditorMountInput } from './mountDesignEditor.js';
import { readDesignSocialDraft } from './designStudioRoutes.js';
import { createDesignWaitingEdits } from './editor/designWaitingEdits.js';
import type { OpenSideChatRequest } from '@happier-dev/plugin-sdk/ui';

const emptyDiscussions = { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };

/** A Design nothing was built of yet; the tests of saved builds mount the editor itself. */
const mountDesignEditor: typeof mountHostedDesignEditor = (input) => mountHostedDesignEditor({ ...input,
    executeAction: (id, ...call) => id === DESIGN_ACTION_IDS.builtList ? Promise.resolve({ builds: [] }) : input.executeAction(id, ...call) });

/** Say who the note is for: each opening starts on the agent. */
async function chooseAudience(scope: ParentNode, audience: 'agent' | 'comment') {
    const choices = scope.querySelectorAll<HTMLButtonElement>('[role=radiogroup][aria-label="Who it’s for"] [role=radio]');
    await act(async () => choices[audience === 'agent' ? 0 : 1]!.click());
}

describe('hosted Design editor mounted observation', () => {
    it('reviews a received proposal immediately and reads its teammate decision on focus without opening a thread watch', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const element = document.createElement('main');
        document.body.append(element);
        const lifetime = new AbortController();
        const fixture = await createDesignMixFixture({ team: true });
        const { ref, revision: baseRevision } = selection.destination;
        const work = fixture.rows.get(ref.artifactId)!;
        const proposed = await fixture.invoke(DESIGN_ACTION_IDS.mixApply, { ...selection, proposal: { localId: 'mixed-work' } });
        expect(proposed).toMatchObject({ kind: 'proposed' });
        if (typeof proposed !== 'object' || proposed === null || !('result' in proposed)) throw new Error('Expected the Mix proposal receipt');
        const result = proposed.result;
        const receipt = DesignProposalDiscussionReceiptSchema.parse(result);
        if (!('firstMessage' in receipt)) throw new Error('Expected a new proposal thread');
        const { firstMessage } = receipt;
        const revision = { headerVersion: 2, bodyVersion: 4 };
        const executeAction = vi.fn(async (id: string) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === 'discussion.read') return { v: 1, serverId: 'home', discussionId: firstMessage.discussionId,
                messages: [{ ...firstMessage, docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: revision,
                    decidedBy: { accountId: 'teammate', atMs: 2 } } }],
                hasMoreOlder: false, messageSeq: firstMessage.seq, incomplete: false };
            throw new Error(id);
        });
        const onInitialProposalDisposition = vi.fn();
        const watchDiscussion = vi.fn(async () => ({ dispose() {} }));
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); element.remove(); vi.unstubAllGlobals(); await fixture.dispose();
        });
        await act(async () => { detach = mountDesignEditor({ element, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: ref.artifactId, revision: baseRevision, title: 'Mixed pricing', work }, canEdit: true,
            executeAction, onStatus: vi.fn(), initialProposalResult: result, onInitialProposalDisposition,
            watchDiscussion,
        }); });
        expect(element.querySelector('[aria-label="Proposal"]')).not.toBeNull();
        expect(watchDiscussion).not.toHaveBeenCalled();
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual(['discussion.list']);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(onInitialProposalDisposition).toHaveBeenCalledExactlyOnceWith({ kind: 'accepted', revision });
        expect(element.querySelector('[aria-label="Proposal"]')).toBeNull();
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual(['discussion.list', 'discussion.read']);
    });

    it.each([
        ['first page', { status: 'accepted', localId: 'pending' }, 'Delivered to this session'],
        ['older root', { status: 'held', localId: 'pending', code: 'session_input_target_unavailable' }, 'Waiting in your Session.'],
        ['older reply', { status: 'failed', localId: 'pending', code: 'resume_failed',
            admissionResult: { status: 'accepted', localId: 'pending' } }, 'Waiting in your Session; it could not resume.'],
    ] as const)('reports a transcript Review change request to its producing Session from the %s', async (location, sessionSendReceipt, status) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const element = document.createElement('main');
        document.body.append(element);
        const lifetime = new AbortController();
        const targetSession = { serverId: 'home', sessionId: 'producing-side-chat' };
        const fixture = await createDesignMixFixture({ team: true, targetSession, proposalSessionId: targetSession.sessionId, sessionSendReceipt });
        const openSideChat = vi.fn(async () => {});
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); element.remove(); vi.unstubAllGlobals(); await fixture.dispose();
        });
        const { ref, revision, frameId, frameRevision } = selection.destination;
        const target = { v: 1, ref, baseRevision: revision, frameId, frameRevision, nodeId: 'copy' };
        const proposal = async (text: string, parentMessageRef?: ReturnType<typeof createDiscussionMessageRefV1>) =>
            DesignProposalDiscussionReceiptSchema.parse(await fixture.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
                target, operations: [{ op: 'set_text', nodeId: 'copy', text }], localId: text,
                ...(parentMessageRef ? { parentMessageRef } : {}),
            }));
        const root = await proposal(location === 'older reply' ? 'Previous proposal' : 'Producer proposal');
        if (!('firstMessage' in root)) throw new Error('Expected a new proposal thread');
        const receipt = location === 'older reply' ? await proposal('Producer proposal', root.firstMessage.messageRef) : root;
        const message = 'firstMessage' in receipt ? receipt.firstMessage : receipt.message;
        const newest = location === 'first page' ? root : await proposal('Unrelated proposal');
        if (!('firstMessage' in newest)) throw new Error('Expected a new proposal thread');
        let changed!: () => void;
        const executeAction = vi.fn<DesignEditorMountInput['executeAction']>(async (id, value, options) => {
            if (id === 'discussion.list') return { ...emptyDiscussions, nextCursor: location === 'first page' ? null : 'older-page',
                discussions: [{ ...newest.discussion, firstMessage: newest.firstMessage }] };
            if (id === 'discussion.get') return { v: 1, serverId: ref.serverId, discussion: root.discussion };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            return fixture.executeNative(id, value, options);
        });
        await act(async () => { detach = mountDesignEditor({
            element, signal: lifetime.signal, serverId: ref.serverId, sessionId: 'viewing-session', chrome: 'studio',
            opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: fixture.rows.get(ref.artifactId)! }, canEdit: true,
            onStatus: vi.fn(),
            hostApi: { openSideChat, publishCurrentUiContext() {}, watchCurrentUiAction: async () => ({ dispose() {} }) },
            initialProposalRef: message.messageRef,
            selfAccountId: 'viewing-account',
            watchDiscussions: async (_artifactId, listener) => { changed = listener; return { dispose() {} }; },
            executeAction,
        }); });
        const review = () => element.querySelector('[aria-label="Proposal"]');
        expect(review()?.textContent).toContain('Producer proposal');
        expect(review()?.textContent).not.toContain('Unrelated proposal');
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.list')).toHaveLength(1);
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.read').map(([, query]) => query)).toEqual([
            ...(location === 'first page' ? [] : [{ discussionId: message.discussionId, messageId: message.id }]),
            ...(location === 'older reply' ? [{ discussionId: message.discussionId, afterSeq: 0, throughSeq: 1 }] : []),
        ]);
        expect(openSideChat).not.toHaveBeenCalled();
        const button = (name: string) => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
        const request = button('Ask for another change');
        expect(request).toBeDefined();
        await act(async () => request!.click());
        const field = element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]')!;
        const text = 'Keep the legal label and make the headline shorter.';
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(fixture.sends).toEqual([]);
        expect(openSideChat).not.toHaveBeenCalled();
        await act(async () => button('Send')!.click());
        expect(fixture.sends).toHaveLength(1);
        expect(fixture.sends[0]).toMatchObject({ session: targetSession, input: { text } });
        expect(review()?.querySelector('[role="status"]')?.textContent).toBe(status);
        expect(review()?.querySelector('textarea')).toBeNull();
        await act(async () => button('Ask for another change')!.click());
        expect(review()?.querySelector('textarea')?.value).toBe('');
        expect(button('Send')?.disabled).toBe(true);
        expect(fixture.sends).toHaveLength(1);
        expect(openSideChat).toHaveBeenCalledExactlyOnceWith(
            {
                kind: 'existing', ...targetSession,
                record: { kind: 'happier.design/design-work', id: ref.artifactId },
            },
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        expect(fixture.revisions.get(ref.artifactId)).toEqual(revision);
        if (location !== 'first page') {
            await fixture.decideProposal({ proposalRef: message.messageRef, decision: 'decline' });
            await act(async () => changed());
            expect(review()).toBeNull();
        }
    });

    it('shows that a retained Refine proposal is stale when another editor saves the drawing', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const element = document.createElement('main');
        document.body.append(element);
        const lifetime = new AbortController();
        const fixture = await createDesignMixFixture({ team: true });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); element.remove(); vi.unstubAllGlobals(); await fixture.dispose();
        });
        const { ref, revision, frameId, frameRevision } = selection.destination;
        const saved = fixture.rows.get(ref.artifactId)!;
        const receipt = DesignProposalDiscussionReceiptSchema.parse(await fixture.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
            target: { v: 1, ref, baseRevision: revision, frameId, frameRevision, nodeId: 'copy' },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Proposal copy' }],
            localId: 'retained-proposal', rationale: 'Make the headline explain why.',
        }));
        if (!('firstMessage' in receipt)) throw new Error('Expected a new proposal thread');
        const { firstMessage } = receipt;
        let receiveVersion: ((version: typeof revision) => void) | undefined;
        await act(async () => {
            detach = mountDesignEditor({
                element, signal: lifetime.signal, serverId: ref.serverId, chrome: 'details',
                opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: saved, canEdit: true },
                retainSavedRevision: true, refinement: true, initialProposalRef: firstMessage.messageRef, onStatus: vi.fn(),
                async watchRevision(_id, callback) {
                    receiveVersion = callback;
                    return { dispose() {} };
                },
                async executeAction(id, value, options) {
                    if (id === 'discussion.list') return { ...emptyDiscussions, discussions: [{ ...receipt.discussion, firstMessage }] };
                    if (id === 'discussion.read') return { v: 1, serverId: ref.serverId, discussionId: firstMessage.discussionId,
                        messages: [firstMessage], hasMoreOlder: false, messageSeq: 1, incomplete: false };
                    if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                    return fixture.executeNative(id, value, options);
                },
            });
        });
        const accept = () => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Accept');
        expect(accept()).toBeDefined();
        await act(async () => receiveVersion?.({ ...revision, headerVersion: revision.headerVersion + 1 }));
        expect(accept()).toBeDefined();

        const later = editDesignWorkLayers(saved, frameId, [{ op: 'set_text', nodeId: 'copy', text: 'Peer copy' }], frameRevision + 1).work;
        fixture.advance(ref.artifactId, later);
        await act(async () => receiveVersion?.(fixture.revisions.get(ref.artifactId)!));
        expect(accept()).toBeUndefined();
        const review = element.querySelector('[aria-label="Proposal"]');
        expect(review?.textContent).toContain('the design is now at');
        expect(review?.textContent).toContain('Existing design');
        expect(review?.textContent).not.toContain('Peer copy');
    });

    it.each([['an editor', {}], ['a reader', { readOnly: true }]])('offers %s a proposal made elsewhere while the Work is open, and the next one in the same thread', async (_who, access) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const element = document.createElement('main');
        document.body.append(element);
        const lifetime = new AbortController();
        const fixture = await createDesignMixFixture({ team: true });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); element.remove(); vi.unstubAllGlobals(); await fixture.dispose();
        });
        const { ref, revision, frameId, frameRevision } = selection.destination;
        const receipt = DesignProposalDiscussionReceiptSchema.parse(await fixture.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
            target: { v: 1, ref, baseRevision: revision, frameId, frameRevision, nodeId: 'copy' },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Made in a Side Chat' }], localId: 'elsewhere',
        }));
        if (!('firstMessage' in receipt)) throw new Error('Expected a new proposal thread');
        const { firstMessage } = receipt;
        const decided = { ...firstMessage, docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'teammate', atMs: 2 } } } as const;
        const next = { ...firstMessage, id: 'next-proposal', seq: 2, localId: 'next',
            messageRef: { ...firstMessage.messageRef, messageId: 'next-proposal' } };
        let listed: unknown[] = [];
        let changed!: () => void;
        await act(async () => { detach = mountDesignEditor({
            element, signal: lifetime.signal, serverId: ref.serverId, chrome: 'studio',
            opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: fixture.rows.get(ref.artifactId)! }, canEdit: true, ...access,
            onStatus: vi.fn(),
            watchDiscussions: async (artifactId, listener) => {
                expect(artifactId).toBe(ref.artifactId);
                changed = listener;
                return { dispose() {} };
            },
            async executeAction(id) {
                if (id === 'discussion.list') return { ...emptyDiscussions, discussions: listed };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                throw new Error(id);
            },
        }); });
        const review = () => element.querySelector('.dce-propchip');
        expect(review()).toBeNull();

        listed = [{ ...receipt.discussion, firstMessage }];
        await act(async () => changed());
        await vi.waitFor(() => expect(review()?.textContent).toContain('Review'));
        await act(async () => (review() as HTMLButtonElement).click());
        expect(element.querySelector('[aria-label="Proposal"]')).not.toBeNull();

        listed = [{ ...receipt.discussion, firstMessage: decided, newestOpenCanvasProposal: null }];
        await act(async () => changed());
        expect(element.querySelector('[aria-label="Proposal"]')).toBeNull();
        expect(review()).toBeNull();
        await act(async () => { detach?.(); });
        await act(async () => { detach = mountDesignEditor({
            element, signal: lifetime.signal, serverId: ref.serverId, chrome: 'studio',
            opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: fixture.rows.get(ref.artifactId)! }, canEdit: true, ...access,
            onStatus: vi.fn(),
            watchDiscussions: async (_artifactId, listener) => { changed = listener; return { dispose() {} }; },
            async executeAction(id) {
                if (id === 'discussion.list') return { ...emptyDiscussions, discussions: listed };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                throw new Error(id);
            },
        }); });
        expect(review()).toBeNull();
        listed = [{ ...receipt.discussion, messageSeq: 2, firstMessage: decided, newestOpenCanvasProposal: next }];
        await act(async () => changed());
        await vi.waitFor(() => expect(review()?.textContent).toContain('Review'));
    });

    it('says that older comments can’t be read here yet instead of showing none', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const element = document.createElement('main');
        document.body.append(element);
        const lifetime = new AbortController();
        const fixture = await createDesignMixFixture({ team: true });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); element.remove(); vi.unstubAllGlobals(); await fixture.dispose();
        });
        const { ref, revision } = selection.destination;
        const proposed = await fixture.invoke(DESIGN_ACTION_IDS.mixApply, { ...selection, proposal: { localId: 'locked-comment' } });
        if (typeof proposed !== 'object' || proposed === null || !('result' in proposed)) throw new Error('Expected the Mix proposal receipt');
        const { discussion } = DesignProposalDiscussionReceiptSchema.parse(proposed.result);
        await act(async () => { detach = mountDesignEditor({
            element, signal: lifetime.signal, serverId: ref.serverId, chrome: 'studio',
            opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: fixture.rows.get(ref.artifactId)! }, canEdit: false,
            onStatus: vi.fn(),
            async executeAction(id) {
                if (id === 'discussion.list') return { ...emptyDiscussions, incomplete: true, discussions: [{ ...discussion, encryptionMode: 'e2ee',
                    keyReadiness: false, dataEncryptionKey: null, title: null, latestMessage: { ...discussion.latestMessage, content: null } }] };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                throw new Error(id);
            },
        }); });
        await act(async () => [...element.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        await vi.waitFor(() => expect(element.textContent).toContain('Some earlier comments can’t be read here.'));
        expect(element.textContent).not.toContain('No comments yet');
    });

    it('keeps a decided proposal-only thread readable after opening the Work', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const element = document.createElement('main');
        document.body.append(element);
        const lifetime = new AbortController();
        const fixture = await createDesignMixFixture({ team: true });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); element.remove(); vi.unstubAllGlobals(); await fixture.dispose();
        });
        const { ref, revision, frameId, frameRevision } = selection.destination;
        const receipt = DesignProposalDiscussionReceiptSchema.parse(await fixture.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
            target: { v: 1, ref, baseRevision: revision, frameId, frameRevision, nodeId: 'copy' },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Read the decision' }],
            localId: 'decided-proposal', rationale: 'Make the headline explain why.',
        }));
        if (!('firstMessage' in receipt)) throw new Error('Expected a new proposal thread');
        const firstMessage = { ...receipt.firstMessage, docEditProposalDispositionV1: {
            state: 'declined', decidedBy: { accountId: 'teammate', atMs: 2 },
        } } as const;
        await act(async () => { detach = mountDesignEditor({
            element, signal: lifetime.signal, serverId: ref.serverId, chrome: 'studio',
            opened: { artifactId: ref.artifactId, revision, title: 'Plans', work: fixture.rows.get(ref.artifactId)! }, canEdit: true,
            onStatus: vi.fn(),
            async executeAction(id) {
                if (id === 'discussion.list') return { ...emptyDiscussions, discussions: [{ ...receipt.discussion, firstMessage }] };
                if (id === 'discussion.read') return { v: 1, serverId: ref.serverId, discussionId: firstMessage.discussionId,
                    messages: [firstMessage], hasMoreOlder: false, messageSeq: 1, incomplete: false };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                throw new Error(id);
            },
        }); });
        expect(element.querySelector('.dce-propchip')).toBeNull();
        const comments = [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(tab => tab.textContent?.trim().startsWith('Comments'));
        expect(comments).toBeDefined();
        await act(async () => comments!.click());
        const row = element.querySelector<HTMLButtonElement>('.dce-cm');
        expect(row).not.toBeNull();
        expect(row!.textContent).toContain('Declined');
        await act(async () => row!.click());
        expect(element.querySelector('.dce-thread')?.textContent).toContain('Make the headline explain why.');
        expect(element.querySelector('.dce-thread')?.textContent).toContain('Declined');
        expect(element.querySelector('.dce-thread')?.textContent).toContain('Read the decision');
    });

    it('preserves typed code and token Export refusals through the existing failure presenter', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const refusal = new PluginError({ code: 'forbidden', message: 'Export permission was withdrawn.' });
        const presentFailure = vi.fn(async () => 'Ask the Work owner for export access.');
        const onStatus = vi.fn();
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work: createPricingWork() },
            onStatus, presentFailure,
            async executeAction(id) {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_ACTION_IDS.exportCode || id === DESIGN_ACTION_IDS.exportTokens) throw refusal;
                throw new Error(id);
            },
        }); });
        await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Export / Code')!.click());
        expect(presentFailure).toHaveBeenLastCalledWith(refusal, lifetime.signal);
        // The sheet says it where the person pressed; a toast would repeat the same sentence.
        expect(onStatus).not.toHaveBeenCalledWith('Ask the Work owner for export access.');
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('Ask the Work owner for export access.');
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Export format"]')!.click());
        await act(async () => host.querySelector<HTMLButtonElement>('[role="menuitemradio"][data-format="tokens-json"]')!.click());
        expect(presentFailure).toHaveBeenCalledTimes(2);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('Ask the Work owner for export access.');
    });

    it('counts the resolved comments as the list opens, with one read and none while it is closed', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const ref = { serverId: 'home', artifactId: 'work' };
        const row = (discussionId: string, text: string, archivedAt: number | null, messageSeq = 1) => ({
            id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
            anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, messageSeq, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt,
            capabilities: { postMessages: archivedAt === null, rename: true, archive: archivedAt === null, restore: archivedAt !== null,
                askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            latestMessage: { id: `${discussionId}-1`, seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
            firstMessage: { id: `${discussionId}-1`, seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
                producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `${discussionId}-1` },
                content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: 'pricing-page',
                    frameRevision: work.frames['pricing-page']!.frameRevision, nodeId: layerIdByName(work, 'pricing-page', 'Start a Team') },
                    content: { v: 1, parts: [{ t: 'text', text }] } } },
        });
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return { ...emptyDiscussions, discussions: DiscussionListQueryV1Schema.parse(value).state === 'archived'
                ? [row('settled', 'Settled.', 20)] : [row('waiting', 'Still open.', null, 3)] };
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [] };
            throw new Error(id);
        });
        const archivedReads = () => executeAction.mock.calls.filter(([id, value]) =>
            id === 'discussion.list' && DiscussionListQueryV1Schema.parse(value).state === 'archived').length;
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, executeAction, onStatus() {} }); });
        expect(archivedReads()).toBe(0);
        await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(button => button.textContent?.trim().startsWith('Comments'))!.click());
        expect([...host.querySelectorAll('[aria-label="Discussion state"] button')].map(button => button.textContent)).toEqual(['Open 1', 'Resolved 1']);
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Still open.');
        expect(host.querySelector('.dce-cms')?.textContent).toContain('2 replies');
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Settled.');
        expect(archivedReads()).toBe(1);
        const commentsTab = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(button => button.textContent?.trim().startsWith('Comments'))?.textContent;
        expect(commentsTab()).toBe('Comments 2');
        await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Discussion state"] button')]
            .find(button => button.textContent === 'Resolved 1')!.click());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Settled.');
        expect(commentsTab()).toBe('Comments 2');
        expect([...host.querySelectorAll('[aria-label="Discussion state"] button')].map(button => button.textContent)).toEqual(['Open 1', 'Resolved 1']);
    });

    it('can reply to, resolve and reopen an unpinned Work-level Design review', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'general-review';
        const firstMessage = {
            id: 'review', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: { v: 1, kind: 'workflow', runId: 'panel-run', invocationRecordId: 'summary',
                invocationAttempt: '1', execution: { kind: 'action', actionId: `${DESIGN_PLUGIN_ID}/actions/${DESIGN_ACTION_IDS.panelSummary}` }, outcome: 'answer' },
            mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: ref.serverId, discussionId }, messageId: 'review' },
            content: { v: 1, parts: [{ t: 'text', text: 'Consider the overall flow.' }] },
        };
        const secondMessage = { ...firstMessage, id: 'reply', seq: 2, producerV1: null,
            content: { v: 1, parts: [{ t: 'text', text: 'I will revise the flow.' }] },
            messageRef: { ...firstMessage.messageRef, messageId: 'reply' } };
        const messages: (typeof firstMessage | typeof secondMessage)[] = [firstMessage];
        const frame = Object.values(work.frames)[0]!;
        const rootNote = (id: string, text: string) => ({
            ...firstMessage, discussionId: id,
            messageRef: { ...firstMessage.messageRef, discussion: { serverId: ref.serverId, discussionId: id } },
            content: { v: 1 as const, parts: [{ t: 'text' as const, text }] },
        });
        // Publication already falls back to a plain canvas root for an unknown layer.
        const badAnchor = rootNote('unknown-layer', 'Check the information hierarchy.');
        const anchored = rootNote('layer-review', 'Check the heading.');
        const pinnedContent = { kind: 'canvas_node_comment', content: anchored.content,
            node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId, frameRevision: frame.frameRevision, nodeId: frame.layerTree.roots[0] } };
        let archivedAt: number | null = null;
        const summary = () => ({
            id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
            anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, messageSeq: messages.length, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
            recentAuthorAccountIds: [], archivedAt, capabilities: { postMessages: archivedAt === null, rename: true,
                archive: archivedAt === null, restore: archivedAt !== null, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            latestMessage: { id: messages.at(-1)!.id, seq: messages.length, localId: null, authorAccountId: 'designer',
                accountActor: null, producerV1: messages.at(-1)!.producerV1, createdAt: 1 },
        });
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') {
                const archived = DiscussionListQueryV1Schema.parse(value).state === 'archived';
                const general = archived === (archivedAt !== null) ? [{ ...summary(), firstMessage }] : [];
                const other = archived ? [] : [
                    { ...summary(), id: badAnchor.discussionId, messageSeq: 1, archivedAt: null, firstMessage: badAnchor },
                    { ...summary(), id: anchored.discussionId, messageSeq: 1, archivedAt: null, firstMessage: { ...anchored, content: pinnedContent } },
                ];
                return { ...emptyDiscussions, discussions: [...general, ...other] };
            }
            if (id === 'discussion.read') return { v: 1, serverId: 'home', discussionId, messages,
                hasMoreOlder: false, messageSeq: messages.length, incomplete: false };
            if (id === 'discussion.reply') {
                expect(DiscussionReplyInputV1Schema.parse(value)).toMatchObject({ discussionId, replyTarget: { kind: 'message', messageId: 'review' },
                    content: secondMessage.content });
                messages.push(secondMessage);
                return { v: 1, serverId: 'home', messageSeq: messages.length, message: secondMessage };
            }
            if (id === 'discussion.archive' || id === 'discussion.restore') {
                archivedAt = id === 'discussion.archive' ? 20 : null;
                return { v: 1, serverId: 'home', discussion: summary() };
            }
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [] };
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, executeAction, onStatus() {} }); });
        const click = async (label: string) => {
            const button = [...host.querySelectorAll<HTMLButtonElement>('button')]
                .find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim())?.startsWith(label));
            expect(button, label).toBeDefined();
            await act(async () => button!.click());
        };
        const row = (text = 'Consider the overall flow.') => [...host.querySelectorAll<HTMLButtonElement>('.dce-cms .dce-cm')]
            .find(button => button.textContent?.includes(text));
        await click('Comments');
        await vi.waitFor(() => expect(row()).toBeDefined());
        expect(row('Check the information hierarchy.')).toBeDefined();
        expect(row('Check the heading.')).toBeDefined();
        expect(host.querySelectorAll('.dce-pin')).toHaveLength(1);
        await act(async () => row()!.click());
        const composer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea');
        expect(composer).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'I will revise the flow.');
            composer!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await click('Send');
        await vi.waitFor(() => expect(host.querySelector('.dce-thread')?.textContent).toContain('I will revise the flow.'));
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Resolve"]')?.click());
        await click('Resolved');
        await vi.waitFor(() => expect(row()?.textContent).toContain('Consider the overall flow.'));
        await act(async () => row()!.click());
        await click('Reopen discussion');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-cms [aria-label="Discussion state"] button:first-child')?.click());
        await vi.waitFor(() => expect(row()?.textContent).toContain('Consider the overall flow.'));
        expect(host.querySelectorAll('.dce-pin')).toHaveLength(1);
    });

    it.each([true, false])('retrieves resolved discussions and follows the owner restore capability (%s)', async canRestore => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'resolved-design-thread';
        const target = { v: 1, ref, baseRevision: revision, frameId: 'pricing-page', frameRevision: work.frames['pricing-page']!.frameRevision,
            nodeId: layerIdByName(work, 'pricing-page', 'Start a Team') };
        const firstMessage = { id: 'comment', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'comment' },
            content: { kind: 'canvas_node_comment', node: target, content: { v: 1, parts: [{ t: 'text', text: 'Keep this decision available.' }] } } };
        const proposal = { ...firstMessage, id: 'resolved-proposal', seq: 2,
            messageRef: { ...firstMessage.messageRef, messageId: 'resolved-proposal' },
            content: { kind: 'canvas_edit_proposal', proposal: { v: 1, target,
                operations: [{ op: 'set_styles', nodeId: target.nodeId, styles: { color: '#000000' } }], rationale: 'Restore contrast' } },
            docEditProposalDispositionV1: { state: 'open' } };
        let archivedAt: number | null = 20;
        // The quiet read as the list opens, then the one the person asks for.
        let failArchived = 2;
        let outcome: 'approval' | 'refused' | 'restored' = 'approval';
        const onStatus = vi.fn();
        const readSummary = () => ({
            firstMessage, id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
            anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, messageSeq: 1, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
            recentAuthorAccountIds: [], archivedAt, capabilities: { postMessages: archivedAt === null, rename: true,
                archive: archivedAt === null, restore: archivedAt !== null && canRestore, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            latestMessage: { id: 'comment', seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
        });
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') {
                const archived = DiscussionListQueryV1Schema.parse(value).state === 'archived';
                if (archived && failArchived > 0) { failArchived -= 1; throw new Error('Resolved comments unavailable.'); }
                const row = readSummary();
                const { messageRef: originalReference, ...activeMessage } = { ...firstMessage, id: 'active-comment', discussionId: 'active-design-thread',
                    content: { ...firstMessage.content, content: { v: 1, parts: [{ t: 'text', text: 'An active decision.' }] } } };
                const active = { ...row, id: activeMessage.discussionId, archivedAt: null,
                    latestMessage: { ...row.latestMessage, id: activeMessage.id }, firstMessage: { ...activeMessage,
                        messageRef: createDiscussionMessageRefV1({ serverId: originalReference.discussion.serverId, discussionId: activeMessage.discussionId },
                            { ...activeMessage, content: { t: 'plain', v: activeMessage.content } }),
                    } };
                return { ...emptyDiscussions, nextCursor: archived ? null : 'active-next', discussions: archived ? (archivedAt === null ? [] : [row]) : [active, ...(archivedAt === null ? [row] : [])] };
            }
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [] };
            if (id === 'discussion.read') return { v: 1, serverId: 'home', discussionId, messages: [firstMessage, proposal],
                hasMoreOlder: false, messageSeq: 2, incomplete: false };
            if (id === 'discussion.restore') {
                if (outcome === 'approval') return { kind: 'approval_request_created', artifactId: 'restore-approval', actionId: id };
                if (outcome === 'refused') throw new PluginError({ code: 'forbidden', message: 'Reopening was refused.' });
                archivedAt = null;
                const { firstMessage: _first, ...discussion } = readSummary();
                return { v: 1, serverId: 'home', discussion };
            }
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, executeAction, onStatus }); });
        const click = async (label: string) => {
            const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label);
            expect(button, label).toBeDefined();
            await act(async () => button!.click());
        };
        expect(host.querySelectorAll('.dce-pin')).toHaveLength(1);
        await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(button => button.textContent?.trim().startsWith('Comments'))!.click());
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.list')).toEqual([
            ['discussion.list', { state: 'active', anchorCanvasArtifactId: 'work' }, expect.anything()],
            ['discussion.list', { state: 'archived', anchorCanvasArtifactId: 'work' }, expect.anything()],
        ]);
        expect(host.querySelector('.dce-cms [role="alert"]')).toBeNull();
        await click('Resolved');
        const states = () => [...host.querySelectorAll('[aria-label="Discussion state"] button')].map(button => button.textContent);
        // More open comments wait and the resolved ones failed to load, so neither names a number.
        expect(states()).toEqual(['Open', 'Resolved']);
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Resolved comments unavailable.');
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('No resolved discussions.');
        expect(host.querySelectorAll('.dce-pin')).toHaveLength(1);
        await click('Retry discussions');
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.list').at(-1)).toEqual(
            ['discussion.list', { state: 'archived', anchorCanvasArtifactId: 'work' }, expect.anything()],
        );
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Keep this decision available.');
        expect(states()).toEqual(['Open', 'Resolved 1']);
        if (!canRestore) {
            expect(host.querySelector('[aria-label="Reopen discussion"]')).toBeNull();
            return;
        }
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-cm')!.click());
        expect(executeAction).toHaveBeenLastCalledWith('discussion.read', { discussionId }, expect.anything());
        expect(host.querySelector('.dce-propchip')).toBeNull();
        await click('Reopen discussion');
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Keep this decision available.');
        outcome = 'refused';
        await click('Reopen discussion');
        expect(onStatus).toHaveBeenLastCalledWith(expect.stringContaining('Reopening was refused.'));
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Keep this decision available.');
        outcome = 'restored';
        await click('Reopen discussion');
        expect(executeAction).toHaveBeenLastCalledWith('discussion.restore', { discussionId }, expect.anything());
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Keep this decision available.');
        await click('Open');
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.list').at(-1)).toEqual(
            ['discussion.list', { state: 'active', anchorCanvasArtifactId: 'work', cursor: 'active-next' }, expect.anything()],
        );
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Keep this decision available.');
        expect(host.querySelector('.dce-pin')).not.toBeNull();
        // The very same proposal becomes reviewable after restoring its owning Discussion.
        expect(host.querySelector('.dce-propchip')).not.toBeNull();
    });


    it.each(['ordinary', 'peer edits placement', 'peer edits sibling'] as const)(
        'edits typed Library placement parameters with %s', async scenario => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const source = createPricingWork();
        const frameId = 'pricing-page';
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const initialImage = createDesignPackageAssetV1('image/gif', gif);
        const blockLayers = importDesignHtml('<article><h2 data-design-param="headline">Default headline</h2><p data-design-param="badge">Badge</p><p data-design-param="accent" style="color:var(--param-accent)">Accent</p><p data-design-param="size">12px</p><p data-design-param="label">Short</p><img data-design-param="image" alt="A card"></article>');
        const imageLayer = Object.values(blockLayers.nodes).find(layer => layer.kind === 'element' && layer.tag === 'img');
        if (imageLayer?.kind !== 'element') throw new Error('The Library fixture needs its image layer.');
        imageLayer.assetId = initialImage.assetId;
        const block = {
            id: 'hero', title: 'Hero', revision: 1,
            layerTree: blockLayers,
            parameters: DesignWorkV1Schema.shape.parameters.unwrap().parse([
                { key: 'headline', label: 'Headline', kind: 'text' },
                { key: 'badge', label: 'Show badge', kind: 'boolean' },
                { key: 'accent', label: 'Accent', kind: 'color', swatches: ['red', 'blue'] },
                { key: 'size', label: 'Size', kind: 'range', min: 12, max: 24, step: 2, unit: 'px' },
                { key: 'label', label: 'Label', kind: 'enum', options: ['Short', 'Long'] },
                { key: 'image', label: 'Hero image', kind: 'image', defaultAssetId: initialImage.assetId },
            ]),
        };
        const first = placeDesignBlock(block, 'system', id => `first-${id}`);
        const second = placeDesignBlock(block, 'system', id => `second-${id}`);
        source.parameters = [...first.parameters, ...second.parameters];
        source.assets.push(initialImage.assetId);
        source.frames[frameId]!.layerTree = { roots: [...first.layerTree.roots, ...second.layerTree.roots],
            nodes: { ...first.layerTree.nodes, ...second.layerTree.nodes } };
        const revision = { headerVersion: 1, bodyVersion: 1 };
        let packageBytes = encodeDesignPackageV1({ snapshot: JSON.stringify(source), assets: [initialImage] });
        let opened: DesignArtifactEditorOpened = { artifactId: 'work', revision, title: 'Pricing', work: source, canEdit: true,
            media: decodeDesignPackageV1(packageBytes) };
        const system = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [], provenance: [], specimens: [], assets: [initialImage.assetId], blocks: [block] };
        const status = vi.fn<NonNullable<DesignEditorMountInput['onStatus']>>();
        const versions = new Map([[1, source]]);
        const peerFrameId = scenario === 'peer edits sibling' ? 'checkout' : frameId;
        const peerText = Object.entries(scenario === 'peer edits sibling'
            ? source.frames[peerFrameId]!.layerTree.nodes : first.layerTree.nodes)
            .find(([, node]) => node.kind === 'text' && (scenario === 'peer edits sibling' || node.text === 'Default headline'))!;
        let refuseFirstEdit = scenario !== 'ordinary';
        const boundary = { signal: lifetime.signal, accountScope: { serverId: 'home', accountId: 'owner' },
            services: { actions: { async execute(id: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
                import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
                if (id === 'artifact.get') {
                    const { artifactId } = value as { artifactId: string };
                    const snapshot = artifactId === 'system' ? system : opened.work;
                    if (artifactId === 'work') options?.artifactBinaryTransfer?.opened?.('work', packageBytes);
                    return { artifact: { artifactId, header: { kind: snapshot.kind }, access: 'owner',
                        body: artifactId === 'system' ? JSON.stringify(snapshot) : { mime: DESIGN_PACKAGE_MIME_V1 },
                        revision: artifactId === 'system' ? revision : opened.revision } };
                }
                if (id !== 'artifact.update') throw new Error(id);
                const update = value as { uploadHandle: string; expectedRevision: typeof opened.revision };
                expect(update.expectedRevision).toEqual(opened.revision);
                packageBytes = options!.artifactBinaryTransfer!.consume!({ artifactId: 'work', ...update })!.bytes;
                const media = decodeDesignPackageV1(packageBytes);
                opened = { ...opened, work: DesignWorkV1Schema.parse(JSON.parse(media.snapshot)), media,
                    revision: { ...opened.revision, bodyVersion: opened.revision.bodyVersion + 1 } };
                versions.set(opened.revision.bodyVersion, opened.work);
                return { artifactId: 'work', revision: opened.revision };
            } } } } as unknown as PluginAccountActionContext;
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened, reopen: async () => opened, onStatus: status,
            editorOptions: { initialSelection: { frameId, layerId: first.layerTree.roots[0]! } },
            async executeAction(id, value) {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_BLOCK_ACTION_IDS.list) return designBlockActions[id].run(value, boundary);
                if (id === DESIGN_ACTION_IDS.edit) {
                    if (refuseFirstEdit) {
                        refuseFirstEdit = false;
                        await designActions[id].run({
                            ref: { serverId: 'home', artifactId: 'work' },
                            expectedRevision: opened.revision, frameId: peerFrameId, mutationId: 'peer-library-text',
                            expectedFrameRevision: opened.work.frames[peerFrameId]!.frameRevision,
                            operations: [{ op: 'set_text', nodeId: peerText[0], text: 'Peer text' }],
                        }, boundary);
                        throw new PluginError({ code: 'action_failed', message: 'Save refused.' });
                    }
                    return designActions[id].run(value, boundary);
                }
                throw new Error(id);
            },
        }); });
        const parameters = host.querySelector('[aria-label="Parameters"]');
        expect(parameters).not.toBeNull();
        const headline = parameters!.querySelector<HTMLInputElement>('[aria-label="Headline"]')!;
        expect(headline?.value).toBe('Default headline');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(headline, 'Local headline');
            headline.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(opened.revision.bodyVersion).toBe(1);
        await act(async () => headline.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        const nodes = () => opened.work.frames[frameId]!.layerTree.nodes;
        const textByCopy = (copy: string) => Object.entries(nodes()).filter(([id]) => id.startsWith(`${copy}-`))
            .flatMap(([, node]) => node.kind === 'text' ? [node.text] : []);
        if (scenario !== 'ordinary') {
            const retry = () => {
                const action = status.mock.lastCall?.[1];
                expect(action?.label).toBe('Retry');
                return act(async () => action!.run());
            };
            expect(opened.revision.bodyVersion).toBe(2);
            await retry();
            if (scenario === 'peer edits placement') {
                expect(textByCopy('first')).toContain('Peer text');
                expect(opened.revision.bodyVersion).toBe(2);
                expect(status.mock.lastCall?.[0]).toContain('Retry replaces the other version');
                await retry();
            } else {
                expect(opened.work.frames[peerFrameId]!.layerTree.nodes[peerText[0]]).toMatchObject({ text: 'Peer text' });
            }
            expect(textByCopy('first')).toContain('Local headline');
            expect(opened.revision.bodyVersion).toBe(3);
            expect(versions.get(2)!.frames[peerFrameId]!.layerTree.nodes[peerText[0]]).toMatchObject({ text: 'Peer text' });
            await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')?.click(); });
            expect(textByCopy('first')).toContain('Local headline');
            return;
        }
        expect(textByCopy('first')).toContain('Local headline');
        expect(textByCopy('second')).toContain('Default headline');
        await act(async () => parameters!.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show badge"]')!.click());
        await act(async () => parameters!.querySelector<HTMLButtonElement>('[role="radio"][aria-label="blue"]')!.click());
        const range = parameters!.querySelector<HTMLInputElement>('input[aria-label="Size"]')!;
        await act(async () => {
            range.value = '18';
            range.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const long = [...parameters!.querySelectorAll('button')].find(button => button.textContent === 'Long')!;
        await act(async () => long.click());
        const stylesByCopy = (copy: string) => Object.entries(nodes()).flatMap(([id, node]) =>
            id.startsWith(`${copy}-`) && node.kind === 'element' ? Object.values(node.styles) : []);
        expect(stylesByCopy('first')).toEqual(expect.arrayContaining(['none', 'blue']));
        expect(stylesByCopy('second')).not.toContain('none');
        expect(stylesByCopy('second')).not.toContain('blue');
        expect(textByCopy('first')).toEqual(expect.arrayContaining(['18px', 'Long']));
        expect(textByCopy('second')).toEqual(expect.arrayContaining(['12px', 'Short']));
        const replacement = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0);
        const replacementAsset = createDesignPackageAssetV1('image/png', replacement);
        const picker = parameters!.querySelector<HTMLInputElement>('input[aria-label="Replace Hero image"]')!;
        await act(async () => {
            const file = new File([replacement], 'new.png', { type: 'image/png' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => replacement.buffer });
            Object.defineProperty(picker, 'files', { value: [file] });
            picker.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const imageByCopy = (copy: string) => Object.entries(nodes()).find(([id, node]) =>
            id.startsWith(`${copy}-`) && node.kind === 'element' && node.tag === 'img')?.[1];
        expect(imageByCopy('first')).toMatchObject({ assetId: replacementAsset.assetId, attributes: { alt: 'A card' } });
        expect(imageByCopy('second')).toMatchObject({ assetId: initialImage.assetId });
        expect(opened.media?.assets.get(replacementAsset.assetId)?.bytes).toEqual(replacement);
        const undo = host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
        expect(undo.disabled).toBe(false);
        await act(async () => undo.click());
        expect(stylesByCopy('first')).toContain('none');
        expect(imageByCopy('first')).toMatchObject({ assetId: initialImage.assetId });
        expect(textByCopy('first')).toContain('Local headline');
        expect(status.mock.calls.map(([message]) => message).filter(Boolean)).toEqual([]);
    });

    it('shows a refused library update in Studio and reports removed parameters after retry', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const old = { id: 'hero', title: 'Hero', revision: 1,
            layerTree: importDesignHtml('<article><p data-design-param="caption">Default caption</p></article>') };
        const { layerTree } = placeDesignBlock(old, 'system', id => `library-${id}`);
        for (const node of Object.values(layerTree.nodes)) {
            if (node.kind === 'text') node.text = 'Custom caption';
        }
        work.frames[frameId]!.layerTree = layerTree;
        const latest = { ...old, revision: 2, layerTree: importDesignHtml('<article><h2>New hero</h2></article>') };
        const system = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [], provenance: [], specimens: [], assets: [], blocks: [latest] };
        const revision = { headerVersion: 1, bodyVersion: 1 };
        let opened: DesignArtifactEditorOpened = { artifactId: 'work', revision, title: 'Pricing', work, canEdit: true };
        let refuse = true;
        const refusal = 'The Work changed while the library was being refreshed.';
        const statuses: string[] = [];
        const boundary = { signal: lifetime.signal, accountScope: { serverId: 'home', accountId: 'owner' },
            services: { actions: { async execute(id: string, value: unknown) {
                if (id === 'artifact.get') {
                    const { artifactId } = value as { artifactId: string };
                    const snapshot = artifactId === 'system' ? system : opened.work;
                    return { artifact: { artifactId, header: { kind: snapshot.kind }, access: 'owner',
                        body: JSON.stringify(snapshot), revision: artifactId === 'system' ? revision : opened.revision } };
                }
                if (id !== 'artifact.update') throw new Error(id);
                if (refuse) throw new PluginError({ code: 'version_mismatch', message: refusal });
                const update = value as { body: string };
                opened = { ...opened, work: DesignWorkV1Schema.parse(JSON.parse(update.body)), revision: { headerVersion: 1, bodyVersion: 2 } };
                return { artifactId: 'work', revision: opened.revision };
            } } } } as unknown as PluginAccountActionContext;
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened, reopen: async () => opened, onStatus: message => { statuses.push(message); },
            editorOptions: { initialSelection: { frameId, layerId: layerTree.roots[0]! } },
            async executeAction(id, value) {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_BLOCK_ACTION_IDS.list || id === DESIGN_BLOCK_ACTION_IDS.refresh) return designBlockActions[id].run(value, boundary);
                throw new Error(id);
            },
        }); });
        const inspector = () => host.querySelector('[aria-label="Library block"]');
        const update = async () => {
            const button = [...(inspector()?.querySelectorAll('button') ?? [])].find(item => item.textContent?.trim() === 'Update');
            expect(button).toBeDefined();
            await act(async () => button!.click());
        };
        await update();
        expect(statuses.at(-1)).toBe(refusal);
        expect(opened.revision.bodyVersion).toBe(1);
        expect(inspector()?.querySelector('[role="status"]')).toBeNull();
        refuse = false;
        await update();
        expect(opened.revision.bodyVersion).toBe(2);
        expect(statuses.at(-1)).toContain('caption');
    });

    it('shows when the checkout is offline on return and recovers from Refresh', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const ref = { kind: 'repo', machineId: 'desk', workspaceId: 'site', path: '.happier/designs/pricing/work.json' } as const;
        const work = createPricingWork();
        const basis = (hash: string) => ({ manifestHash: hash.repeat(64), files: {} });
        const offline = 'This design’s repository can’t be reached.';
        let reconnect = false;
        let comeBack: (() => void) | undefined;
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio', onStatus() {},
            watchReturn: listener => { comeBack = listener; return () => {}; },
            opened: { ref, work, title: 'Pricing', canEdit: true, diagnostics: [], repoSaveBasis: basis('a'),
                breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] } },
            async executeAction(id) {
                if (id !== DESIGN_ACTION_IDS.read) throw new Error(id);
                if (!reconnect) throw new PluginError({ code: 'source_unavailable', message: offline });
                return { ref, title: 'Pricing', header: { title: 'Pricing', kind: work.kind }, work, diagnostics: [],
                    breakpoints: [1440, 390], repoSaveBasis: basis('b') };
            },
        }); });
        const badge = () => host.querySelector('.dce-checkout-status');
        expect(badge()?.textContent).toContain('aaaaaaa');
        await act(async () => comeBack?.());
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(offline);
        expect(badge()?.getAttribute('data-state')).toBe('unsaved');

        reconnect = true;
        await act(async () => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Refresh')!.click());
        expect(host.querySelector('[role="alert"]')?.textContent ?? '').not.toContain(offline);
        expect(badge()?.textContent).toContain('bbbbbbb');
    });

    it('refreshes linked tokens in the open Studio and Code panel at the same frame revision', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const ref = { kind: 'repo', machineId: 'desk', workspaceId: 'site', path: '.happier/designs/pricing/work.json' } as const;
        let token = 'blue';
        const linked = () => ({ repoSaveBasis: { manifestHash: 'a'.repeat(64), files: { 'frames/pricing.html': 'b'.repeat(64) },
            systemFiles: { 'tokens.css': ({ blue: 'c', green: 'd' }[token] ?? 'e').repeat(64) } },
            repoTokenModes: [{ id: 'light', name: 'Light', kind: 'light' as const, tokens: { '--sc-checkout-ink': token } }] });
        const executeAction = vi.fn(async (id: string) => {
            if (id === DESIGN_ACTION_IDS.read) return { ref, title: 'Pricing', header: { title: 'Pricing', kind: work.kind },
                work, diagnostics: [], breakpoints: [1440, 390], ...linked() };
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: `:root { --sc-checkout-ink: ${token}; }` };
            throw new Error(`Unexpected Action ${id}`);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        let comeBack: (() => void) | undefined;
        await act(async () => { detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal,
            serverId: 'home', chrome: 'studio', onStatus() {}, watchReturn: listener => { comeBack = listener; return () => {}; },
            opened: { ref, work, title: 'Pricing', canEdit: true, diagnostics: [],
                breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] }, ...linked() },
        }); });
        const drawnToken = () => host.querySelector('[data-dce-placement]')?.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]')
            ?.style.getPropertyValue('--sc-checkout-ink');
        const click = async (label: string) => {
            const button = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
            expect(button).toBeDefined();
            await act(async () => button!.click());
        };
        expect(drawnToken()).toBe('blue');
        await click('Tokens');
        expect(host.textContent).toContain('--checkout-ink');
        await click('Export / Code');
        expect(host.textContent).toContain('--sc-checkout-ink: blue');
        token = 'green';
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
        await click('Refresh checkout');
        expect(drawnToken()).toBe('green');
        expect(host.textContent).toContain('--sc-checkout-ink: green');
        // Somebody pulled while another tab was in front: coming back shows the checkout as it is now.
        token = 'red';
        await act(async () => comeBack?.());
        expect(drawnToken()).toBe('red');
    });

    it.each(['with a headline', 'without text', 'with three slides after a managed-render refusal'])('sends a checked image from a Work %s to Composer for accessible publication', async (scene) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        // jsdom disables subresource loading here. Chromium QA verifies the real data: stylesheets.
        const loadedSheets = vi.spyOn(HTMLLinkElement.prototype, 'sheet', 'get').mockReturnValue({} as CSSStyleSheet);
        onTestFinished(() => loadedSheets.mockRestore());
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const carousel = scene === 'with three slides after a managed-render refusal';
        const hasHeadline = scene !== 'without text';
        const slideIds = carousel ? [frameId, 'welcome', 'checkout'] : [frameId];
        if (carousel) {
            work.frames.welcome!.layerTree = importDesignHtml('<h1>Welcome slide</h1><p>Meet the team.</p>');
            work.frames.checkout!.layerTree = importDesignHtml('<h1>Checkout slide</h1><p>Pick a plan.</p>');
        }
        if (!hasHeadline) {
            work.frames[frameId]!.layerTree = importDesignHtml('<div style="width:100px;height:60px;background-color:blue"></div>');
        }
        const revision = { headerVersion: 1, bodyVersion: 3 };
        const digest = 'c'.repeat(64);
        const capture = { artifactRef: { serverId: 'home', artifactId: 'saved-png', revision },
            mime: 'image/png' as const, digest, byteSize: 64 };
        const altText = 'Plans that grow with your agents. Start free on your own machines. Bring your Team when sessions get shared.';
        let missingAlt = hasHeadline && !carousel;
        let mountedRendererReady = true;
        const open = vi.fn<DesignRenderEffects['open']>(async () => ({
            artifact: { artifactId: 'work', header: { kind: work.kind }, revision, body: JSON.stringify(work) },
        }));
        const failureMessage = 'Connect a Machine with managed Chromium.';
        const presentFailure = vi.fn(async () => failureMessage);
        /** Social's own read of the captured revision: its recorded body only, never the image bytes. */
        const artifactGet = vi.fn(async (id: string, request: { artifactId: string; revision: unknown }, options?: { artifactBinaryTransfer?: unknown }) => {
            expect([id, request.revision, options?.artifactBinaryTransfer]).toEqual(['artifact.get', revision, undefined]);
            return { artifact: { artifactId: request.artifactId, revision,
                body: { blobId: '00000000-0000-4000-8000-000000000001', mime: capture.mime, sizeBytes: capture.byteSize, sha256: digest } } };
        });
        const { manifest, plugin } = await import('../../../social/src/manifest.js');
        const { default: surface } = await import('../../../social/src/ui/SocialPostsSurface.js');
        const { socialDraft, socialDrafts } = await import('../../../social/src/drafts.js');
        const { collection } = createInMemoryAccountCollection({ definition: socialDrafts, pluginId: manifest.id });
        const account = { accountId: 'designer', service: { pluginId: 'happier.social', localId: 'x' } };
        const earlierImage = { path: 'earlier.png', altText: 'Earlier draft image' };
        if (carousel) {
            await collection.put({ id: 'draft-1', text: 'Before editing', accounts: [account], media: [earlierImage] },
                { expectedRevision: 'absent' });
        }
        const social = await createPluginTestkit({ manifest, module: plugin, services: {
            actions: { execute: artifactGet },
            storage: { account: { collection: () => collection } },
        } as never });
        let composer: PluginUiTestkit | undefined;
        let latestReport: ReturnType<typeof DesignLintResultV1Schema.parse> | undefined;
        const publishContext = vi.fn<(enrichment: PluginUiContextEnrichmentV1 | null) => void>();
        const publishBoundary = vi.fn(async (_input: JsonValue) => {
            throw new PluginError({ code: 'fixture_publication_boundary', message: 'Provider delivery is outside this mounted fixture.' });
        });
        const effects: DesignRenderEffects = {
            requesterAccountId: 'designer', signal: lifetime.signal,
            open,
            openRepo: async () => { throw new Error('This Work is stored as an Artifact'); },
            render: async () => ({ ok: false, errorCode: 'design_renderer_unavailable' }),
            persist: vi.fn(async (renderedFrameId: string) => carousel
                ? { ...capture, artifactRef: { ...capture.artifactRef, artifactId: 'png-' + renderedFrameId } } : capture),
            async reverse(request) {
                if (!mountedRendererReady) return { v: 1, status: 'unavailable', reason: 'stale_renderer' };
                return {
                    v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
                    engine: 'chromium', viewport: { width: 1440, height: 900 },
                    observation: request.operation.kind === 'lint/geometry' ? { kind: 'lint/geometry', nodes: [{
                        nodeId: work.frames[request.target.frameId]!.layerTree.roots[0]!, bounds: { x: 0, y: 0, width: 100, height: 60 },
                        ...(missingAlt || (carousel && request.target.frameId === 'checkout')
                            ? { missingAlt: true }
                            : carousel && request.target.frameId === frameId ? { image: { width: 400, height: 240, hasAlt: true } }
                            : hasHeadline ? { text: { color: 'rgb(20, 20, 20)', fontSize: 24, fontWeight: '700', backgrounds: [] } } : {}),
                    }] } : { kind: 'screenshot', pngBase64: request.target.frameId },
                };
            },
        };
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<h1>Pricing</h1>' };
            const selected = value as { frameId: string };
            expect(slideIds).toContain(selected.frameId);
            const exact = { ref: { serverId: 'home', artifactId: 'work' }, revision, frameId: selected.frameId,
                frameRevision: work.frames[selected.frameId]!.frameRevision };
            if (id === DESIGN_ACTION_IDS.lint) {
                expect(value).toMatchObject(exact);
                const result = await runDesignRenderAction(id, value, effects);
                latestReport = DesignLintResultV1Schema.parse(result);
                return result;
            }
            if (id !== DESIGN_ACTION_IDS.screenshot) throw new Error(id);
            expect(value).toMatchObject({ ...exact, destination: 'artifact' });
            return runDesignRenderAction(id, value, effects);
        });
        let designLaunch: JsonValue | undefined;
        const openSocial = (launchInput?: JsonValue) => createPluginUiTestkit({
            identity: { instanceId: 'social-design-journey', mountNonce: 'compose' },
            authorPlugin: { id: 'happier.social', version: '0.0.0' },
            surface, launchInput,
            surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web' }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: {
                publishCurrentUiContext: ({ enrichment }) => publishContext(enrichment),
                openSurface: ({ view, input }) => {
                    expect(view).toEqual({ pluginId: 'happier.design', localId: 'design-home' });
                    designLaunch = input;
                },
                executeAction: ({ action, input }) => {
                    const id = typeof action === 'string' ? action : action.localId;
                    if (id === SOCIAL_ACTIONS.mediaPrepare) return social.invokeAction(id, input, { surface: 'ui' });
                    if (id === SOCIAL_ACTIONS.publish) return publishBoundary(input);
                    if (id === SOCIAL_ACTIONS.scheduledList) return { items: [], nextCursor: null };
                    if (id === SOCIAL_ACTIONS.draftsList || id === SOCIAL_ACTIONS.draftsSave) {
                        return social.invokeAction(id, input ?? {}, { surface: 'ui' });
                    }
                    if (id === 'action.spec.get') return {};
                    if (id === 'connectedServices.accounts.list') return { accounts: [{
                        account: { ref: account, displayName: 'Designer', status: 'connected' },
                    }] };
                    return null;
                },
            },
        });
        const openSurface = vi.fn(async (_surface: unknown, launchInput: JsonValue) => {
            composer = await openSocial(launchInput);
        });
        const postText = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Post text"]')!;
        const enterPostText = (value: string) => act(async () => {
            const field = postText();
            expect(field).not.toBeNull();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const openDraft = async (label: string) => {
            const draft = await vi.waitFor(async () => {
                const buttons = await composer!.getAllByRole('button');
                const match = buttons.find(button => button.name?.startsWith(label));
                if (!match) throw new Error(`Draft ${label} is not visible`);
                return match;
            });
            await composer!.press(draft);
        };
        const imageDescriptions = () => [...document.querySelectorAll<HTMLInputElement>(
            'input[data-testid^="social.compose.media."][data-testid$=".altText"]',
        )].map(field => field.value);
        const reopenDraft = async () => {
            const text = postText().value;
            const descriptions = imageDescriptions();
            await composer!.press(await composer!.getByRole('button', { name: 'Back to posts' }));
            await vi.waitFor(async () => {
                const { rows } = await collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' });
                const draft = socialDraft.parse(rows[0]?.value);
                expect(draft.text).toBe(text);
                expect(draft.media?.map(image => image.altText ?? '')).toEqual(descriptions);
            });
            await composer!.dispose();
            composer = await openSocial();
            await openDraft(text);
        };
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            await composer?.dispose();
            await social.dispose();
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        if (carousel) {
            composer = await openSocial();
            await openDraft('Before editing');
            await enterPostText('Pricing is live.');
            await composer.press(await composer.getByRole('button', { name: 'Design visual' }));
            await vi.waitFor(() => expect(designLaunch).toMatchObject({
                socialDraft: { draftId: 'draft-1', text: 'Pricing is live.' },
            }));
            await composer.dispose();
            composer = undefined;
        }
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, sessionId: 'session', serverId: 'home', chrome: 'studio',
            hostApi: { openSurface, openSideChat: async () => {}, publishCurrentUiContext() {}, watchCurrentUiAction: async () => ({ dispose() {} }) },
            socialDraft: readDesignSocialDraft(designLaunch), onStatus() {}, presentFailure,
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
        }); });
        async function click(label: string) {
            const button = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label
                || item.getAttribute('aria-label') === label);
            expect(button, label).toBeDefined();
            await act(async () => button!.click());
        }
        await click('Export / Code');
        if (hasHeadline && !carousel) {
            await click('Image');
            await click('Save as image');
            // A check informs; the person's image is saved all the same.
            await vi.waitFor(() => expect(host.textContent).toContain('Image saved to Artifacts.'));
            expect(host.textContent).toContain('Image needs non-empty alternative text.');
            expect(openSurface).not.toHaveBeenCalled();

            missingAlt = false;
            await click('Run checks');
            expect(host.textContent).toContain('The text backdrop could not be measured.');
            const checks = () => host.querySelector('[aria-label="Design checks"]');
            expect(checks()?.textContent).toContain('Contrast AA: Not checked');
            expect(checks()?.textContent).toContain('Image resolution: Not checked');
            await click('Send to Social');
            expect(checks()?.textContent).not.toContain('Contrast AA: Not checked');
            await click('Image');
            await click('Save as image');
            expect(host.textContent).toContain('Image saved to Artifacts.');
            expect(openSurface).not.toHaveBeenCalled();
        }

        await click('Send to Social');
        if (carousel) {
            const checked = () => host.querySelector('[aria-label="Design checks"]')?.textContent;
            const tile = async (id: string) => {
                const option = host.querySelector<HTMLButtonElement>(`[data-export-placement="${id}"]`)!;
                await act(async () => option.click());
            };
            await click('Run checks');
            expect(checked()).toContain('ALT text: Passed');
            await tile('pricing-page:desktop');
            await tile('checkout:mobile');
            expect(checked()).not.toContain('ALT text: Passed');
            await click('Run checks');
            expect(checked()).toContain('ALT text: Issues');
            expect(host.textContent).toContain('Image needs non-empty alternative text.');
            await tile('pricing-page:desktop');
            await click('Run checks');
            expect(checked()).toContain('ALT text: Issues');
            const lintTargets = () => executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.lint)
                .map(([, request]) => {
                    const { frameId, viewportId, scale = 1 } = request as { frameId: string; viewportId: string; scale?: number };
                    return [frameId, viewportId, scale];
                });
            expect(lintTargets()).toEqual([['pricing-page', 'desktop', 1], ['checkout', 'mobile', 1],
                ['pricing-page', 'desktop', 1], ['checkout', 'mobile', 1]]);
            await click('Image');
            await click('All sizes');
            await click('Run checks');
            expect(lintTargets().slice(4)).toEqual([['pricing-page', 'desktop', 2], ['pricing-page', 'mobile', 2]]);
            await click('Send to Social');
            await tile('checkout:mobile');
            // Select a later slide first. Export follows the Work's slide order.
            for (const id of ['welcome:desktop', 'checkout:mobile']) {
                const option = host.querySelector<HTMLInputElement>(`[data-export-placement="${id}"]`);
                expect(option).not.toBeNull();
                await act(async () => option!.click());
            }
            // With no matching mounted renderer, the real Action opens the retained Work and asks managed Chromium.
            mountedRendererReady = false;
            await click('Open in Social Composer');
            await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain(failureMessage));
            expect(presentFailure).toHaveBeenCalledWith(expect.objectContaining({ code: 'design_renderer_unavailable' }), lifetime.signal);
            expect(effects.persist).not.toHaveBeenCalled();
            expect(openSurface).not.toHaveBeenCalled();

            mountedRendererReady = true;
            open.mockClear();
        }
        await click('Open in Social Composer');
        await act(async () => { await openSurface.mock.results[0]?.value; });
        if (carousel) {
            const launch = openSurface.mock.calls[0]?.[1] as { compose: { media: { artifactId: string }[] } };
            expect(launch.compose.media.map(image => image.artifactId)).toEqual([
                'png-pricing-page', 'png-checkout', 'png-welcome',
            ]);
            const descriptions = [earlierImage.altText, altText, 'Checkout slide. Pick a plan.', 'Welcome slide. Meet the team.'];
            expect(postText().value).toBe('Pricing is live.');
            expect(imageDescriptions()).toEqual(descriptions);
            await reopenDraft();
            expect(postText().value).toBe('Pricing is live.');
            expect(imageDescriptions()).toEqual(descriptions);
            const saved = socialDraft.parse((await collection.get('draft-1'))?.value);
            expect(saved.media?.map(image => image.artifactId)).toEqual([
                undefined, 'png-pricing-page', 'png-checkout', 'png-welcome',
            ]);
            expect(publishBoundary).not.toHaveBeenCalled();
            expect(effects.persist).toHaveBeenCalledTimes(3);
            expect(artifactGet).toHaveBeenCalledTimes(3);
            expect(open).not.toHaveBeenCalled();
            return;
        }
        expect(openSurface).toHaveBeenCalledWith({ pluginId: 'happier.social', localId: 'posts' }, { compose: {
            draftId: expect.any(String), media: [expect.objectContaining({
                artifactId: 'saved-png', artifactRevision: revision, sha256: digest,
                mimeType: 'image/png', size: 64, ...(hasHeadline ? { altText } : {}),
            })],
        } }, { signal: lifetime.signal });
        if (!hasHeadline) {
            await enterPostText('A post started in Design');
            await reopenDraft();
            expect(postText().value).toBe('A post started in Design');
            expect(imageDescriptions()).toEqual(['']);
            expect(publishBoundary).not.toHaveBeenCalled();
        }
        const altField = document.querySelector<HTMLInputElement>('[data-testid="social.compose.media.0.altText"]')!;
        const submit = document.querySelector('[data-testid="social.compose.submit"]')!;
        const hint = document.querySelector('[data-testid="social.compose.hint"]')!;
        expect(altField.value).toBe(hasHeadline ? altText : '');
        expect(submit.getAttribute('aria-disabled')).not.toBe('true');
        async function editAlt(value: string) {
            await act(async () => {
                Object.getOwnPropertyDescriptor(Object.getPrototypeOf(altField), 'value')?.set?.call(altField, value);
                altField.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        await editAlt('');
        // A missing description is named under the image; posting stays the person's choice.
        expect(submit.getAttribute('aria-disabled')).not.toBe('true');
        expect(document.querySelector('[data-testid="social.compose.designPreflight"]')?.textContent).toContain('Missing alt text');
        const blankAltContext = publishContext.mock.lastCall?.[0];
        const blankAltPublicationCount = publishContext.mock.calls.length;
        await editAlt('Pricing plans');
        expect(publishContext).toHaveBeenCalledTimes(blankAltPublicationCount + 1);
        await editAlt('Pricing plans for solo and Team accounts.');
        expect(publishContext).toHaveBeenCalledTimes(blankAltPublicationCount + 1);
        expect(submit.getAttribute('aria-disabled')).not.toBe('true');
        if (hasHeadline) {
            // The footer points at the per-image list instead of naming one warning as if it were the only one.
            expect(hint.textContent).toBe('1 ready · Design warnings are under each image');
            expect(document.querySelector('[data-testid="social.compose.media.0.checks"]')?.textContent)
                .toContain('The text backdrop could not be measured.');
        }
        expect(effects.persist).toHaveBeenCalledTimes(hasHeadline ? 3 : 1);
        expect(artifactGet).toHaveBeenCalledTimes(1);
        expect(open).not.toHaveBeenCalled();
        const lintScales = executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.lint)
            .map(([, request]) => typeof request === 'object' && request && 'scale' in request ? request.scale : 1);
        expect(lintScales).toEqual(hasHeadline ? [1, 2, 1] : [1]);
        if (hasHeadline) {
            const report = latestReport;
            expect(report?.issues).toContainEqual(expect.objectContaining({ code: 'contrast_not_checked', severity: 'warning' }));
            const editedAltContext = publishContext.mock.lastCall?.[0];
            await act(async () => { (submit as HTMLElement).click(); });
            await vi.waitFor(() => expect(publishBoundary).toHaveBeenCalledTimes(1));
            expect(publishBoundary).toHaveBeenCalledWith(expect.objectContaining({ targets: [expect.objectContaining({
                parts: [expect.objectContaining({ media: [{
                    artifactId: 'saved-png', artifactRevision: revision, path: 'attachment.png', sha256: digest,
                    mimeType: 'image/png', size: 64, altText: 'Pricing plans for solo and Team accounts.',
                }] })],
            })] }));
            const preflight = document.querySelector('[data-testid="social.compose.designPreflight"]');
            expect(preflight?.textContent).toContain('Contrast AA: Not checked');
            expect(preflight?.textContent).toContain('Image resolution: Not checked');
            expect(blankAltContext?.detail).toEqual({ designPreflight: [{
                artifactId: 'saved-png', artifactRevision: revision, report, altTextMissing: true,
            }] });
            expect(editedAltContext?.detail).toEqual({ designPreflight: [{
                artifactId: 'saved-png', artifactRevision: revision, report, altTextMissing: false,
            }] });
        }
    });

    it.each(['agent layer edit', 'agent layer edit after revision push', 'agent layers and tokens edit', 'preflight alt text edit'])('adopts and undoes the %s through the editor', async (flow) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const fixesAlt = flow === 'preflight alt text edit';
        const pushFirst = flow === 'agent layer edit after revision push';
        let savedBy: DesignArtifactEditorOpened['savedBy'] = { kind: 'agent', accountId: 'designer' };
        let receiveRevision: ((revision: { headerVersion: number; bodyVersion: number }) => void) | undefined;
        const imageId = 'export-image';
        if (fixesAlt) {
            work.frames[frameId]!.layerTree.roots.push(imageId);
            work.frames[frameId]!.layerTree.nodes[imageId] = { kind: 'element', namespace: 'html', tag: 'img', children: [],
                attributes: { 'data-name': 'Cover image' }, styles: { width: '120px', height: '80px' } };
        }
        const combined = flow === 'agent layers and tokens edit';
        const operations = [{ op: 'duplicate', nodeId: layerId, parentId: null },
            ...(combined ? [{ op: 'make_token', nodeId: layerId, modeId: 'light', token: '--sc-agent-button-height', value: '56px' }] : [])];
        const revision = { headerVersion: 1, bodyVersion: work.frames[frameId]!.frameRevision };
        let persisted = work;
        let currentRevision = revision;
        const actionContext = {
            accountScope: { serverId: 'home', accountId: 'designer' },
            signal: lifetime.signal,
            services: { actions: { async execute(id: string, value: { expectedRevision: typeof revision; body: string }) {
                const artifactId = 'work';
                if (id === 'artifact.get') return { artifact: { artifactId, header: { kind: work.kind },
                    revision: currentRevision, body: JSON.stringify(persisted) } };
                expect(id).toBe('artifact.update');
                expect(value.expectedRevision).toEqual(currentRevision);
                persisted = DesignWorkV1Schema.parse(JSON.parse(value.body));
                currentRevision = { ...currentRevision, bodyVersion: currentRevision.bodyVersion + 1 };
                return { artifactId, revision: currentRevision };
            } } },
        } as unknown as PluginAccountActionContext;
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            // Supply renderer geometry at the hosted Action boundary; the canonical producer builds the report.
            if (id === DESIGN_ACTION_IDS.lint) {
                expect(value).toMatchObject({
                    ref: { serverId: 'home', artifactId: 'work' }, frameId, revision: currentRevision,
                });
                return lintDesignGeometry(frameId, work.viewports[0]!, {
                    kind: 'lint/geometry', nodes: [{ nodeId: imageId,
                        bounds: { x: 0, y: 0, width: 120, height: 80 }, missingAlt: true }],
                });
            }
            expect(id).toBe(DESIGN_ACTION_IDS.edit);
            expect(value).toMatchObject({ expectedFrameRevision: persisted.frames[frameId]!.frameRevision });
            return await designActions[DESIGN_ACTION_IDS.edit].run(value, actionContext);
        });
        const publishCurrentUiContext = vi.fn();
        let receive: ((event: { action: string; input: JsonValue; result: JsonValue }) => void) | undefined;
        const hostApi = { publishCurrentUiContext, openSideChat: async () => {},
            watchCurrentUiAction: async (listener: NonNullable<typeof receive>) => {
                receive = listener;
                return { dispose() { receive = undefined; } };
            } };
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        const mount = () => mountDesignEditor({ element: host, executeAction, signal: lifetime.signal,
            serverId: 'home', chrome: 'studio', canEdit: true, hostApi, selfAccountId: 'designer',
            opened: { artifactId: 'work', revision: currentRevision, title: 'Pricing', work: persisted },
            reopen: async () => ({ artifactId: 'work', revision: currentRevision, title: 'Pricing', work: persisted, savedBy }),
            watchRevision: async (_artifactId, listener) => {
                receiveRevision = listener;
                return { dispose() { receiveRevision = undefined; } };
            },
            editorOptions: { initialSelection: { frameId, layerId } }, onStatus() {},
        });
        await act(async () => { detach = mount(); });
        const command = publishCurrentUiContext.mock.lastCall?.[0]?.commands?.[0];
        expect(command?.command).toMatchObject({ kind: 'executeAction',
            input: { ref: { serverId: 'home', artifactId: 'work' }, frameId, expectedFrameRevision: revision.bodyVersion } });
        if (fixesAlt) {
            async function click(label: string) {
                const button = [...host.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label);
                expect(button, label).toBeDefined();
                await act(async () => button!.click());
            }
            await click('Export / Code');
            await click('Image');
            await click('Run checks');
            await click('Image needs non-empty alternative text.');
            expect(host.querySelector('[role="treeitem"][aria-selected="true"]')?.textContent).toContain('Cover image');
            await click('Edit alt text');
            const field = host.querySelector<HTMLInputElement>('input[aria-label="Alt text"]')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'Green cover illustration');
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await click('Apply alt text');
            expect(persisted.frames[frameId]!.layerTree.nodes[imageId]).toMatchObject({ attributes: { alt: 'Green cover illustration' } });
        } else {
            const withEarlierStep = !combined;
            if (withEarlierStep) {
                const earlier = { ...command.command.input, mutationId: 'earlier-layer-edit',
                    operations: [{ op: 'set_styles', nodeId: layerId, styles: { opacity: '0.5' } }] };
                const result = await designActions[DESIGN_ACTION_IDS.edit].run(earlier, actionContext);
                await act(async () => receive?.({ action: DESIGN_ACTION_IDS.edit, input: earlier, result: JSON.parse(JSON.stringify(result)) }));
            }
            const beforeDuplicate = persisted.frames[frameId]!.layerTree;
            const actionInput = { ...command.command.input, expectedRevision: currentRevision,
                expectedFrameRevision: persisted.frames[frameId]!.frameRevision, operations, mutationId: 'mounted-duplicate' };
            const result = await executeAction(DESIGN_ACTION_IDS.edit, actionInput);
            expect(result).toMatchObject({ designCheck: { action: DESIGN_ACTION_IDS.lint,
                input: { ref: actionInput.ref, revision: currentRevision, frameId,
                    frameRevision: persisted.frames[frameId]!.frameRevision } } });
            const event = { action: DESIGN_ACTION_IDS.edit, input: actionInput, result: JSON.parse(JSON.stringify(result)) };
            if (pushFirst) {
                expect(receiveRevision).toBeDefined();
                await act(async () => receiveRevision?.(currentRevision));
                expect(host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')?.disabled).toBe(false);
            }
            await act(async () => {
                receive?.(event);
                receive?.(event);
            });
            if (!pushFirst) await act(async () => receiveRevision?.(currentRevision));
            if (!combined) {
            // The Side Chat's Undo and Redo are this editor's own Action calls, run by the host as the person.
            const offer = () => publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit;
            const edited = persisted.frames[frameId]!.layerTree;
            expect(offer()).toMatchObject({ title: '1 layer changed', detail: `Saved as version ${currentRevision.bodyVersion}`,
                state: 'applied', action: DESIGN_ACTION_IDS.edit });
            const runOffer = async () => {
                const { action, input } = offer();
                savedBy = { kind: 'person', accountId: 'designer' };
                const settled = await designActions[DESIGN_ACTION_IDS.edit].run(input, actionContext);
                if (pushFirst) await act(async () => receiveRevision?.(currentRevision));
                await act(async () => receive?.({ action, input, result: JSON.parse(JSON.stringify(settled)) }));
                if (!pushFirst) await act(async () => receiveRevision?.(currentRevision));
            };
            const canvasButton = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
            await runOffer();
            expect(persisted.frames[frameId]!.layerTree).toEqual(beforeDuplicate);
            expect(offer()).toMatchObject({ title: '1 layer changed', state: 'undone' });
            // Replaying the latest step leaves the previous same-frame edit available.
            expect([canvasButton('Undo').disabled, canvasButton('Redo').disabled]).toEqual([false, false]);
            await runOffer();
            expect(persisted.frames[frameId]!.layerTree).toEqual(edited);
            expect(offer()).toMatchObject({ state: 'applied' });
            await runOffer();
            await act(async () => canvasButton('Undo').click());
            expect(persisted.frames[frameId]!.layerTree).toEqual(work.frames[frameId]!.layerTree);
            await act(async () => canvasButton('Redo').click());
            expect(persisted.frames[frameId]!.layerTree).toEqual(beforeDuplicate);
            await act(async () => canvasButton('Redo').click());
            expect(persisted.frames[frameId]!.layerTree).toEqual(edited);
            // An intervening save still makes the Side Chat's next command stale.
            const stale = offer();
            expect(stale).toMatchObject({ state: 'applied' });
            await designActions[DESIGN_ACTION_IDS.edit].run({ ...stale.input, mutationId: 'newer-edit', operations }, actionContext);
            const newer = persisted;
            await expect(designActions[DESIGN_ACTION_IDS.edit].run(stale.input, actionContext)).rejects.toMatchObject({ code: 'version_mismatch' });
            expect(persisted).toBe(newer);
            return;
            }
            if (combined) {
                expect(persisted.themeModes.find(mode => mode.id === 'light')?.tokens['--sc-agent-button-height']).toBe('56px');
                const tokens = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Tokens');
                expect(tokens).toBeDefined();
                await act(async () => tokens!.click());
                expect(host.textContent).toContain('--agent-button-height');
            }
            const duplicateId = persisted.frames[frameId]!.layerTree.roots.at(-1);
            expect(duplicateId).toBeTruthy();
            expect([...host.querySelectorAll('[data-dce-placement]')].some(placement =>
                placement.shadowRoot?.querySelector(`[data-sc-layer="${duplicateId}"]`))).toBe(true);
        }
        const undo = host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]');
        expect(undo).not.toBeNull();
        expect(undo!.disabled).toBe(false);
        if (fixesAlt) {
            const inlineUndo = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === 'Undo edit');
            expect(inlineUndo).toBeDefined();
            await act(async () => inlineUndo!.click());
        } else {
            await act(async () => undo!.click());
        }
        expect(persisted.frames[frameId]!.layerTree).toEqual(work.frames[frameId]!.layerTree);
        expect(persisted.themeModes).toEqual(work.themeModes);
        expect(undo!.disabled).toBe(true);
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit)).toHaveLength(2);
        if (combined) {
            await act(async () => { detach?.(); detach = mount(); });
            expect(persisted.frames[frameId]!.layerTree).toEqual(work.frames[frameId]!.layerTree);
            expect(persisted.themeModes).toEqual(work.themeModes);
            expect([...host.querySelectorAll('[data-dce-placement]')].some(placement =>
                placement.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`))).toBe(true);
            expect(host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')?.disabled).toBe(true);
        }
    });
    it('replays an observed repo replacement when reopening only brings back bound media', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = 'repo-image';
        const ref = { kind: 'repo', machineId: 'desk', workspaceId: 'site', path: '.happier/designs/pricing/work.json' } as const;
        const old = createDesignPackageAssetV1('image/gif', new TextEncoder().encode('GIF89a'));
        const next = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
        const frame = work.frames[frameId]!;
        frame.layerTree.roots.push(layerId);
        frame.layerTree.nodes[layerId] = { kind: 'element', namespace: 'html', tag: 'img', children: [],
            attributes: { alt: 'Logo' }, styles: { width: '120px' }, assetId: old.assetId };
        work.assets.push(old.assetId);
        let persisted = work;
        const basis = (revision: number, ...visible: Array<typeof old>) => ({
            manifestHash: (revision === 1 ? 'a' : 'b').repeat(64),
            files: { 'frames/pricing.html': String(revision).repeat(64), ...Object.fromEntries(visible.map(asset =>
                [`assets/${asset.assetId}.image`, asset === old ? 'c'.repeat(64) : 'd'.repeat(64)])) },
        });
        const previousBasis = basis(1, old);
        const receiptBasis = basis(2, old, next);
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            const frame = persisted.frames[frameId]!;
            if (id === DESIGN_ACTION_IDS.read) {
                const asset = frame.frameRevision === 3 ? old : next;
                return { ref, title: 'Pricing', header: { title: 'Pricing', kind: work.kind }, work: persisted,
                    diagnostics: [], breakpoints: [1440, 390], repoSaveBasis: basis(frame.frameRevision, asset),
                    media: encodeDesignRepoActionMedia({ assets: [asset] }) };
            }
            expect(id).toBe(DESIGN_ACTION_IDS.edit);
            expect(value).toMatchObject({ repoSaveBasis: basis(frame.frameRevision, old, next), frameId, expectedFrameRevision: frame.frameRevision });
            const operations = DesignLayerEditBatchV1Schema.parse((value as { operations: unknown }).operations);
            const frameRevision = frame.frameRevision + 1;
            const restored = editDesignWorkLayers(persisted, frameId, operations, frameRevision);
            persisted = restored.work;
            return { repoSaveBasis: basis(frameRevision, old, next), frameRevision, result: { inverse: restored.inverse } };
        });
        let receive: ((event: { action: string; input: JsonValue; result: JsonValue }) => void) | undefined;
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', onStatus() {},
            opened: { ref, repoSaveBasis: previousBasis, work, title: 'Pricing', canEdit: true, diagnostics: [],
                breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] },
                media: { assets: new Map([[old.assetId, old]]), fontFaces: [] } },
            hostApi: { publishCurrentUiContext() {}, openSideChat: async () => {},
                watchCurrentUiAction: async listener => { receive = listener; return { dispose() {} }; } },
        }); });
        const operations = [{ op: 'set_asset' as const, nodeId: layerId, assetId: next.assetId }];
        const replaced = editDesignWorkLayers({ ...work, assets: [...work.assets, next.assetId] }, frameId, operations, 2);
        persisted = replaced.work;
        await act(async () => receive?.({ action: DESIGN_ACTION_IDS.edit, input: { ref, frameId, operations, repoSaveBasis: previousBasis },
            result: { repoSaveBasis: receiptBasis, frameRevision: 2, result: { inverse: replaced.inverse } } }));
        const undo = host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
        expect(undo.disabled, host.querySelector('[role="alert"]')?.textContent ?? undefined).toBe(false);
        await act(async () => undo.click());
        expect(persisted.frames[frameId]!.layerTree.nodes[layerId]).toEqual(frame.layerTree.nodes[layerId]);
        const drawnImage = () => [...host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLImageElement>(`[data-sc-layer="${layerId}"]`)).find(Boolean);
        expect(drawnImage()?.src).toMatch(/^data:image\/gif;base64,/u);
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Redo"]')!.click());
        expect(persisted.frames[frameId]!.layerTree.nodes[layerId]).toEqual(replaced.work.frames[frameId]!.layerTree.nodes[layerId]);
        expect(drawnImage()?.src).toMatch(/^data:image\/png;base64,/u);
    });

    it('updates only the presence stack on room pushes and disposes with the editor', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const signal = new AbortController().signal;
        const dispose = vi.fn();
        const executeAction = vi.fn(async () => emptyDiscussions);
        let push: Parameters<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchPresence']>>[1] | undefined;
        const watchPresence = vi.fn<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchPresence']>>(async (_location, listener) => {
            push = listener;
            return { dispose };
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            vi.unstubAllGlobals();
        });
        let editorProjections = 0;
        const work = createPricingWork();
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work },
            onStatus: () => {}, watchPresence, selfAccountId: 'self',
            editorOptions: { get showLevels() { editorProjections++; return true; } },
        }); });
        expect(watchPresence).toHaveBeenCalledExactlyOnceWith({ kind: 'artifact', artifactId: 'work' }, expect.any(Function), { signal: expect.any(AbortSignal) });
        const mountedProjectionCount = editorProjections;
        const self = { account: { accountId: 'self', name: 'Self' }, typing: false };
        const peer = { account: { accountId: 'peer', name: 'Mina Lee' }, typing: false };
        await act(async () => push?.({ state: 'active', viewers: [self, peer] }));
        expect(host.querySelector('[aria-label="Here now: Mina Lee"]')?.textContent).toBe('ML');
        await act(async () => push?.({ state: 'active', viewers: [self, { ...peer, typing: true }] }));
        await act(async () => push?.({ state: 'withdrawn', viewers: [] }));
        expect(host.querySelector('.dce-pres')).toBeNull();
        expect(editorProjections - mountedProjectionCount).toBe(0);
        expect(executeAction).toHaveBeenCalledTimes(1);
        await act(async () => detach?.());
        detach = undefined;
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(watchPresence.mock.calls[0]?.[2].signal.aborted).toBe(true);
    });

    it.each([false, true])('exports selected code and tokens from the open Work revision (readOnly: %s)', async (readOnly) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const revision = { headerVersion: 3, bodyVersion: 2 };
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.exportCode || id === DESIGN_ACTION_IDS.exportTokens) {
                return { code: input && typeof input === 'object' && 'revision' in input
                    ? 'Selected revision content'
                    : 'Different content from latest revision' };
            }
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work },
            editorOptions: { initialSelection: { frameId, layerId } }, onStatus: () => {}, readOnly,
        }); });
        await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Export / Code')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.exportCode,
            expect.objectContaining({ frameId, nodeId: layerId, viewportId: expect.any(String), revision }), expect.anything());
        expect(host.textContent).toContain('Selected revision content');
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Export format"]')!.click());
        const formats = [...host.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Export formats"] [role="menuitemradio"]')];
        expect(formats).toHaveLength(10);
        await act(async () => formats.find(option => option.dataset.format === 'tokens-json')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.exportTokens,
            { ref: { serverId: 'home', artifactId: 'work' }, format: 'tokens-json', revision }, expect.anything());
    });

    it.each(['imports', 'retries', 'replaces', 'requests approval for'] as const)('Studio Figma %s the selected file', async (outcome) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const onImportedFigma = vi.fn(async () => {});
        const diagnostics = [{ code: 'unsupported_node', sourceNodeId: 'shape', feature: 'CONNECTOR' }];
        let refuse = outcome === 'retries' || outcome === 'replaces';
        const executeAction = vi.fn(async (id: string, _input: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.importFigma && outcome === 'requests approval for') {
                return { kind: 'approval_request_created', artifactId: 'approval', actionId: id };
            }
            if (id === DESIGN_ACTION_IDS.importFigma && refuse) throw new PluginError({ code: 'target_unavailable' });
            if (id === DESIGN_ACTION_IDS.importFigma) return { artifactId: 'figma-work', diagnostics };
            throw new Error(id);
        });
        const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work: createPricingWork() },
            figmaImport: { projectKey: 'project', projectSourceId: 'project-source', onImported: onImportedFigma },
            presentFailure: async () => 'No machine could run this.', onStatus,
        }); });
        const input = host.querySelector<HTMLInputElement>('input[type=file][aria-label="Import Figma"]');
        expect(input).not.toBeNull();
        async function pick(text: string) {
            const file = new File([text], 'design.json', { type: 'application/json' });
            Object.defineProperty(file, 'text', { value: async () => text });
            Object.defineProperty(input, 'files', { value: [file], configurable: true });
            await act(async () => input!.dispatchEvent(new Event('change', { bubbles: true })));
        }
        const first = '{"document":{}}';
        const replacement = '{"document":{"name":"Replacement"}}';
        await pick(first);
        if (outcome === 'requests approval for') {
            expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.importFigma)).toHaveLength(1);
            expect(onStatus).toHaveBeenLastCalledWith('Approve the request to finish importing from Figma.');
            expect(onImportedFigma).not.toHaveBeenCalled();
            return;
        }
        if (refuse) {
            expect(onImportedFigma).not.toHaveBeenCalled();
            const [message, retry] = onStatus.mock.lastCall ?? [];
            expect(message).toBe('No machine could run this.');
            expect(retry?.label).toBe('Retry');
            refuse = false;
            if (outcome === 'retries') await act(async () => retry!.run());
            else await pick(replacement);
        }
        const inputs = executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.importFigma);
        expect(inputs).toHaveLength(outcome === 'imports' ? 1 : 2);
        expect(executeAction).toHaveBeenLastCalledWith(DESIGN_ACTION_IDS.importFigma, {
            source: { kind: 'figma-rest-json', text: outcome === 'replaces' ? replacement : first },
            projectKey: 'project', projectSourceId: 'project-source',
        }, expect.anything());
        expect(onImportedFigma).toHaveBeenCalledExactlyOnceWith('figma-work', diagnostics);
        expect(onStatus.mock.lastCall?.[1]).toBeUndefined();
    });

    it.each(['locked', 'invalid-edit'] as const)('loads discussion history on demand, preserves proposal refusals (%s), and applies local results without rereading', async refusalKind => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const seed = createPricingWork();
        const frameId = 'pricing-page';
        // A genuine inherited lock, or an untouched unlocked scene for the wrong-layer-kind proposal.
        const work = refusalKind === 'locked' ? editDesignWorkLayers(seed, frameId, [{ op: 'set_attributes',
            nodeId: layerIdByName(seed, frameId, 'Team card'), attributes: { 'data-design-lock': 'full' },
        }], seed.frames[frameId]!.frameRevision + 1).work : seed;
        const frame = work.frames[frameId]!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const target = { v: 1, ref, baseRevision: revision, frameId: frame.frameId, frameRevision: frame.frameRevision,
            nodeId: layerIdByName(work, frame.frameId, 'Start a Team') };
        const discussionId = 'design-thread';
        const message = (id: string, seq: number, content: unknown) => ({
            id, seq, content, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: id },
        });
        const root = message('comment', 1, { kind: 'canvas_node_comment', node: target, content: { v: 1, parts: [{ t: 'text', text: 'Raise contrast here.' }] } });
        // Both operations are publicly admissible; the scene owner alone decides whether they can apply.
        const { target: proposedTarget, operations } = CanvasEditProposeInputV1Schema.parse({
            parentMessageRef: root.messageRef, localId: 'proposal-local', target,
            operations: refusalKind === 'locked'
                ? [{ op: 'set_styles', nodeId: target.nodeId, styles: { color: '#000000' } }]
                : [{ op: 'set_text', nodeId: target.nodeId, text: 'Change button text' }],
        });
        const proposal = { v: 1, target: proposedTarget, operations };
        if (refusalKind === 'invalid-edit') {
            expect(frame.layerTree.nodes[target.nodeId]?.kind).toBe('element');
            // Passing control: this same layer accepts a valid edit, so the failing proposal is not locked.
            expect(() => editDesignWorkLayers(work, frameId, [{ op: 'set_styles', nodeId: target.nodeId,
                styles: { color: '#000000' } }], frame.frameRevision + 1)).not.toThrow();
        }
        const reply = message('reply', 2, { v: 1, parts: [{ t: 'text', text: 'Agreed.' }] });
        const sticker = message('sticker', 7, { v: 1, parts: [{ t: 'expression', attachment: {
            v: 1, instanceId: 'wave', attachment: { pluginId: 'happier.core', localId: 'expression' }, key: 'wave',
            value: { kind: 'pack_asset', packId: 'private-pack', assetId: 'wave', version: '1', label: 'wave' },
            presentation: { label: 'wave', typeLabel: 'Sticker' },
        } }] });
        const open = { ...message('open', 4, { kind: 'canvas_edit_proposal', proposal: { ...proposal, rationale: 'Increase contrast' } }), docEditProposalDispositionV1: { state: 'open' } };
        const declined = { ...message('declined', 3, { kind: 'canvas_edit_proposal', proposal }),
            docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'designer', atMs: 1 } } };
        const remoteOpen = { ...declined, docEditProposalDispositionV1: { state: 'open' } };
        const remote = message('remote', 6, { v: 1, parts: [{ t: 'text', text: 'An answer from the thread.' }] });
        let archiveRequiresApproval = true;
        let archivedAt: number | null = null;
        let restoreRequiresApproval = true;
        const showStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
        let pushDiscussion: ((sequences?: readonly number[]) => void) | undefined;
        const disposeDiscussion = vi.fn();
        const watchDiscussion = vi.fn<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchDiscussion']>>(async (_id, listener) => {
            pushDiscussion = listener;
            return { dispose: disposeDiscussion };
        });
        const readDetails = (archived: number | null) => ({ v: 1, serverId: 'home', discussion: {
            id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
            anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, archivedAt: archived, messageSeq: 7, lastReadSeq: null, unreadCount: 0,
            unreadMentionCount: 0, recentAuthorAccountIds: [],
            latestMessage: { id: 'sticker', seq: 7, localId: null, authorAccountId: 'designer',
                accountActor: null, producerV1: null, createdAt: 1 },
            capabilities: { postMessages: archived === null, rename: true, archive: archived === null,
                restore: archived !== null, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
        } });
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === 'discussion.list' && input && typeof input === 'object' && 'cursor' in input) {
                return emptyDiscussions;
            }
            if (id === 'discussion.list') return {
                v: 1, serverId: 'home', nextCursor: 'later-page', incomplete: false, discussions: [{
                    firstMessage: root, id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                    anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                    creationLocalId: null, messageSeq: 4, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                    recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                        restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                    latestMessage: { id: 'open', seq: 4, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
                }],
            };
            if (id === 'discussion.get') return readDetails(archivedAt);
            if (id === 'discussion.read') {
                if (input && typeof input === 'object' && 'afterSeq' in input) {
                    const messages = input.afterSeq === 2 ? [declined, open, remote, sticker] : input.afterSeq === 5 ? [remote, sticker] : [];
                    return { v: 1, serverId: 'home', discussionId, messages,
                        hasMoreOlder: true, messageSeq: 7, incomplete: false };
                }
                const older = input && typeof input === 'object' && 'beforeSeq' in input;
                return { v: 1, serverId: 'home', discussionId, messages: older ? [root, reply] : [remoteOpen, open],
                    hasMoreOlder: !older, messageSeq: 4, incomplete: false };
            }
            if (id === DESIGN_ACTION_IDS.proposalsDecide) return { proposalRef: open.messageRef,
                docEditProposalDispositionV1: declined.docEditProposalDispositionV1 };
            if (id === 'discussion.reply') return { v: 1, serverId: 'home', messageSeq: 5,
                message: message('latest-reply', 5, { v: 1, parts: [{ t: 'text', text: 'Looks clearer now.' }] }) };
            if (id === 'discussion.archive') return archiveRequiresApproval
                ? { kind: 'approval_request_created', artifactId: 'archive-approval', actionId: id }
                : readDetails(20);
            if (id === 'discussion.restore') return restoreRequiresApproval
                ? { kind: 'approval_request_created', artifactId: 'restore-approval', actionId: id }
                : readDetails(null);
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            watchDiscussion,
            accountEncryptionMode: 'e2ee',
            onStatus: showStatus,
        }); });
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual(['discussion.list']);
        // More discussions and any guests' comments are still unread, so Comments names no number yet.
        expect([...host.querySelectorAll('.dce-railhead [role=tab]')].map(tab => tab.textContent)).toEqual(['Layers', 'Comments']);
        const pin = host.querySelector<HTMLButtonElement>('.dce-pin');
        expect(pin, host.dataset.status).not.toBeNull();
        await act(async () => pin!.click());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Agreed.');
        expect(host.querySelector('.dce-thread')?.textContent).toContain("This Design isn't encrypted, so your comment won't be either.");
        const historyReads = () => executeAction.mock.calls.filter(([id]) => id === 'discussion.read').length;
        expect(historyReads()).toBe(2);
        // Message times format through the cached Intl formatter (designIntlCache); each format reads the prototype's `format`.
        const formatMessageTime = vi.spyOn(Intl.DateTimeFormat.prototype, 'format', 'get');
        onTestFinished(() => { formatMessageTime.mockRestore(); });
        const composer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Looks clearer now.');
            composer.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        expect(executeAction).toHaveBeenCalledWith('discussion.reply', expect.objectContaining({
            discussionId, replyTarget: { kind: 'message', messageId: root.id },
        }), expect.anything());
        expect(historyReads()).toBe(2);
        expect(formatMessageTime).toHaveBeenCalledTimes(1);
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Looks clearer now.');
        expect(watchDiscussion).toHaveBeenCalledTimes(1);
        await act(async () => pushDiscussion?.([6, 7]));
        expect(executeAction.mock.calls.some(([id]) => id === 'discussion.get')).toBe(false);
        expect(executeAction).toHaveBeenLastCalledWith('discussion.read', { discussionId, afterSeq: 2 }, expect.anything());
        expect(historyReads()).toBe(3);
        expect(host.querySelector('.dce-thread')?.textContent).toContain('An answer from the thread.');
        expect(host.querySelector('.dce-thread')?.textContent).toContain(':wave:');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        expect(disposeDiscussion).toHaveBeenCalledTimes(1);
        expect(watchDiscussion.mock.calls[0]?.[2].signal.aborted).toBe(true);
        await act(async () => pushDiscussion?.());
        expect(historyReads()).toBe(3);
        await act(async () => [...host.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Raise contrast here.');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        const proposalReview = host.querySelector('[aria-label="Proposal"]');
        expect(proposalReview?.textContent).toContain('Increase contrast');
        // The real edit owner produces the refusal; no error is supplied by the Action boundary fixture.
        let refusal: unknown;
        try {
            editDesignWorkLayers(work, frame.frameId, DesignLayerEditBatchV1Schema.parse(proposal.operations), frame.frameRevision + 1);
        } catch (error) { refusal = error; }
        expect(refusal).toMatchObject(refusalKind === 'locked'
            ? { code: 'design_layer_locked', details: { nodeId: target.nodeId } }
            : { code: 'design_invalid_edit' });
        if (!(refusal instanceof PluginError)) throw new Error('The scene owner must produce the canonical PluginError.');
        const refusalMessage = refusal.message;
        const expectKnownRefusal = () => {
            const alert = host.querySelector('.dce-propview [role="alert"]');
            if (refusalKind === 'locked') {
                expect(alert?.textContent).toContain('Start a Team is locked.');
            } else {
                expect(alert?.textContent).toContain(refusalMessage);
            }
            expect(host.querySelector('.dce-propview [aria-label="Compare"]')).toBeNull();
            expect(host.querySelectorAll('.dce-propview .dpc-preview')).toHaveLength(1);
            expect([...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Accept')).toBeUndefined();
            expect(host.querySelector('[aria-label="Proposal"]')).not.toBeNull();
            expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.proposalsDecide)).toBe(false);
            expect([...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Decline')?.disabled).toBe(false);
            expect([...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Request tweak')?.disabled).toBe(false);
        };
        expectKnownRefusal();
        expect(host.querySelector('.dce-propview [role="slider"]')).toBeNull();
        expect([...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Accept')).toBeUndefined();
        expect(host.querySelector('[aria-label="Proposal"]')).not.toBeNull();
        expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.proposalsDecide)).toBe(false);
        const requestTweak = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Request tweak');
        await act(async () => requestTweak!.click());
        expect(host.querySelector('[aria-label="Proposal"]')).toBeNull();
        expect(host.querySelector('.dce-thread textarea')).not.toBeNull();
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Raise contrast here.');
        expect(watchDiscussion).toHaveBeenLastCalledWith(discussionId, expect.any(Function), expect.anything());
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        const readsBeforeDecline = historyReads();
        const declineProposal = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Decline');
        expect(declineProposal).toBeDefined();
        await act(async () => declineProposal!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.proposalsDecide, { decision: 'decline', proposalRef: open.messageRef }, expect.anything());
        expect(historyReads()).toBe(readsBeforeDecline);
        expect(host.querySelector('.dce-propchip')).toBeNull();
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        expect(watchDiscussion).toHaveBeenCalledTimes(3);
        expect(executeAction).toHaveBeenLastCalledWith('discussion.read', { discussionId, afterSeq: 7 }, expect.anything());
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Resolve"]')!.click());
        expect(executeAction).toHaveBeenCalledWith('discussion.archive', { discussionId }, expect.anything());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Raise contrast here.');
        expect(host.querySelector('.dce-pin')).not.toBeNull();

        archiveRequiresApproval = false;
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Resolve"]')!.click());
        expect(host.querySelector('.dce-thread')).toBeNull();
        expect(host.querySelector('.dce-pin')).toBeNull();
        expect(disposeDiscussion).toHaveBeenCalledTimes(3);
        const undo = showStatus.mock.lastCall?.[1];
        expect(undo?.label).toBe('Undo');
        await act(async () => undo!.run());
        expect(host.querySelector('.dce-pin')).toBeNull();

        restoreRequiresApproval = false;
        await act(async () => undo!.run());
        expect(executeAction).toHaveBeenLastCalledWith('discussion.restore', { discussionId }, expect.anything());
        expect(host.querySelector('.dce-pin')).not.toBeNull();

        await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        archiveRequiresApproval = true;
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Resolve"]')!.click());
        expect(host.querySelector('.dce-thread')).not.toBeNull();
        const unfinishedReply = 'Keep this unfinished reply.';
        const typeReply = async () => {
            const field = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, unfinishedReply);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        };
        await typeReply();
        archivedAt = 50;
        await act(async () => pushDiscussion?.());
        expect(host.querySelector('.dce-thread')).not.toBeNull();
        expect(host.querySelector('.dce-thread textarea')).toBeNull();
        expect(host.querySelector('.dce-pin')).toBeNull();
        const undoRemoteResolution = showStatus.mock.lastCall?.[1];
        expect(undoRemoteResolution?.label).toBe('Undo');
        await act(async () => undoRemoteResolution!.run());
        expect(host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')?.value).toBe(unfinishedReply);

        // A teammate can resolve and reopen without adding a message; the summary push must redraw both transitions.
        archivedAt = 60;
        await act(async () => pushDiscussion?.());
        expect(host.querySelector('.dce-thread textarea')).toBeNull();
        const readsBeforeReopen = historyReads();
        archivedAt = null;
        await act(async () => pushDiscussion?.());
        expect(executeAction).toHaveBeenLastCalledWith('discussion.read', { discussionId, afterSeq: 7 }, expect.anything());
        expect(historyReads()).toBe(readsBeforeReopen + 1);
        expect(host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')?.value).toBe(unfinishedReply);
        expect(host.querySelector('.dce-pin')).not.toBeNull();
    });

    it('undoes and redoes an accepted proposal on a Work with a newer frame revision', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const nodeId = layerIdByName(work, frame.frameId, 'Start a Team');
        frame.frameRevision = 7;
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const saved = { headerVersion: 1, bodyVersion: revision.bodyVersion + 1 };
        let persisted = { work, revision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'proposal-thread';
        const messageRef = { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'proposal' };
        const operations = DesignLayerEditBatchV1Schema.parse([{ op: 'set_styles', nodeId, styles: { color: '#8b0000' } }]);
        const accepted = editDesignWorkLayers(work, frame.frameId, operations, saved.bodyVersion);
        const proposal = { id: 'proposal', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef, docEditProposalDispositionV1: { state: 'open' },
            content: { kind: 'canvas_edit_proposal', proposal: { v: 1, operations, target: { v: 1, ref, baseRevision: revision,
                frameId: frame.frameId, frameRevision: frame.frameRevision, nodeId } } } };
        const executeAction = vi.fn(async (id: string, _input: unknown): Promise<unknown> => {
            if (id === 'discussion.list') return { ...emptyDiscussions, discussions: [{
                firstMessage: proposal, id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Proposal',
                anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, messageSeq: 1, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                    restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                latestMessage: { id: 'proposal', seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
            }] };
            if (id === 'discussion.read') return { v: 1, serverId: 'home', discussionId, messages: [proposal],
                hasMoreOlder: false, messageSeq: 1, incomplete: false };
            if (id === DESIGN_ACTION_IDS.proposalsDecide) {
                persisted = { work: accepted.work, revision: saved };
                return { proposalRef: messageRef,
                    docEditProposalDispositionV1: { state: 'accepted', decidedBy: { accountId: 'designer', atMs: 1 }, acceptedRevision: saved } };
            }
            if (id === DESIGN_ACTION_IDS.edit) {
                const input = _input as { expectedFrameRevision: number; expectedRevision: typeof saved; operations: typeof operations };
                expect(input.expectedFrameRevision).toBe(persisted.work.frames[frame.frameId]!.frameRevision);
                expect(input.expectedRevision).toEqual(persisted.revision);
                const revision = { ...persisted.revision, bodyVersion: persisted.revision.bodyVersion + 1 };
                const edited = editDesignWorkLayers(persisted.work, frame.frameId, input.operations, revision.bodyVersion);
                persisted = { work: edited.work, revision };
                return { revision, frameRevision: edited.work.frames[frame.frameId]!.frameRevision, rebased: false, result: { inverse: edited.inverse } };
            }
            return new Promise(() => {});
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal,
            serverId: 'home', chrome: 'studio', opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            initialProposalRef: messageRef as never,
            reopen: async () => ({ artifactId: 'work', title: 'Pricing', ...persisted }),
            onStatus() {},
        }); });
        const button = (name: string) => [...host.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent)?.trim() === name);
        expect(button('Undo')?.disabled).toBe(true);
        await act(async () => button('Accept')!.click());
        const layer = () => persisted.work.frames[frame.frameId]!.layerTree.nodes[nodeId];
        expect(layer()).toMatchObject({ styles: { color: '#8b0000' } });
        expect(button('Undo')?.disabled).toBe(false);
        await act(async () => button('Undo')!.click());
        expect(layer()).toEqual(frame.layerTree.nodes[nodeId]);
        expect(button('Redo')?.disabled).toBe(false);
        await act(async () => button('Redo')!.click());
        expect(layer()).toMatchObject({ styles: { color: '#8b0000' } });
    });

    it.each([
        ['its answer', 'direct'],
        ['an unrelated newer proposal by that Session on the same frame first', 'unrelated'],
        ['a reworded proposal in the same Discussion', 'reworded'],
    ] as const)('asks whoever built it to change the design and then accepts %s', async (_accepted, variant) => {
        const answers = variant !== 'unrelated';
        const reworded = variant === 'reworded';
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const nodeId = layerIdByName(work, frame.frameId, 'Start a Team');
        const revision = { headerVersion: 1, bodyVersion: 1 }, saved = { headerVersion: 1, bodyVersion: 2 };
        const ref = { serverId: 'home', artifactId: 'work' };
        const operations = DesignLayerEditBatchV1Schema.parse([{ op: 'set_styles', nodeId, styles: { color: '#8b0000' } }]);
        const otherOperations = DesignLayerEditBatchV1Schema.parse([{ op: 'set_styles', nodeId, styles: { color: '#008b00' } }]);
        // One Session makes several proposals on the same frame from different inputs.
        const proposed = (discussionId: string, createdAt: number, sourceInputId: string,
            baseRevision = revision, frameRevision = frame.frameRevision) => ({ id: `${discussionId}-1`, seq: 1, discussionId, createdAt, localId: null, authorAccountId: 'me', accountActor: null,
            producerV1: { v: 1, kind: 'agent', sessionId: 'make', sourceSession: { sourceSessionId: 'make', sourceTurnId: 'turn-' + createdAt, sourceInputId, via: 'mcp' } }, mentionedAccountIds: [],
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `${discussionId}-1` }, docEditProposalDispositionV1: { state: 'open' },
            content: { kind: 'canvas_edit_proposal', proposal: { v: 1, operations: discussionId === 'other' ? otherOperations : operations, target: { v: 1, ref, baseRevision,
                frameId: frame.frameId, frameRevision, nodeId } } } });
        const earlier = proposed('earlier', 1, 'earlier-input'), other = proposed('other', 2, 'other-input');
        const sessionInputCaller = { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: DESIGN_ACTION_IDS.mixHandoff };
        let answer: ReturnType<typeof proposed>;
        let sentInputId: string;
        const decided = new Set<string>();
        const openSideChat = vi.fn(async () => {});
        let listed = [earlier];
        let reply: (typeof answer & { replyTarget: { kind: 'message'; messageId: string } }) | undefined;
        let changed = () => {};
        let persisted = { work, revision };
        const decisions: Record<string, unknown> = {};
        let record: { sessionId: string; inputId: string; observationId: string } | undefined;
        const executeAction = vi.fn(async (id: string, input: any): Promise<unknown> => {
            if (id === 'discussion.list') return { ...emptyDiscussions, discussions: listed.filter(item => !decided.has(item.discussionId)).map(item => {
                const latest = reply?.discussionId === item.discussionId ? reply : item;
                return {
                    firstMessage: item, id: item.discussionId, ownerAccountId: 'me', encryptionMode: 'plain', title: 'Proposal',
                    anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                    creationLocalId: null, messageSeq: latest.seq, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                    recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                        restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                    latestMessage: { id: latest.id, seq: latest.seq, localId: null, authorAccountId: 'me', accountActor: null, producerV1: latest.producerV1, createdAt: latest.createdAt },
                    newestOpenCanvasProposal: latest,
                };
            }) };
            if (id === 'discussion.read') {
                const rows = (reply ? [...listed, reply] : listed).filter(item => item.discussionId === input.discussionId);
                const messages = rows.filter(item => item.seq > (input.afterSeq ?? 0) && item.seq <= (input.throughSeq ?? Infinity));
                return { v: 1, serverId: 'home', discussionId: input.discussionId, messages, hasMoreOlder: false, messageSeq: rows.at(-1)?.seq ?? 0, incomplete: false };
            }
            if (id === 'session.input.handoff') {
                const localId = derivePluginSessionInputLocalIdV1({
                    caller: sessionInputCaller, sessionId: 'make', idempotencyKey: input.idempotencyKey,
                });
                if (input.input.text !== 'Make the red darker.') {
                    sentInputId = localId;
                    answer = proposed('answer', 3, localId);
                    listed = answers ? [answer, earlier] : [other, earlier];
                } else {
                    const proposedReply = proposed(answer.discussionId, 4, localId);
                    reply = { ...proposedReply, id: 'answer-2', seq: 2, messageRef: { ...answer.messageRef, messageId: 'answer-2' },
                        replyTarget: { kind: 'message', messageId: answer.id } };
                }
                return { kind: 'sendResult', session: { serverId: 'home', sessionId: 'make' }, result: { status: 'accepted', localId } };
            }
            if (id === DESIGN_ACTION_IDS.proposalsDecide) {
                const decidedProposal = (reply ? [...listed, reply] : listed).find(item => item.id === input.proposalRef.messageId)!;
                const acceptedRevision = { ...saved, bodyVersion: persisted.revision.bodyVersion + 1 };
                persisted = { work: editDesignWorkLayers(persisted.work, frame.frameId, decidedProposal.content.proposal.operations, acceptedRevision.bodyVersion).work, revision: acceptedRevision };
                decided.add(decidedProposal.discussionId);
                const settled = record && decidedProposal.discussionId === 'answer';
                if (settled) decisions.colour = { state: 'accepted', fromBuild: 1 };
                return { proposalRef: input.proposalRef, docEditProposalDispositionV1: { state: 'accepted', decidedBy: { accountId: 'me', atMs: 1 }, acceptedRevision },
                    ...(settled ? { builtSettlement: { state: 'settled' } } : {}) };
            }
            if (id === DESIGN_ACTION_IDS.builtList) return { builds: [{ number: 1, createdAt: 1, bytes: 10 }] };
            if (id === DESIGN_ACTION_IDS.builtAccept) {
                expect(input.update).toMatchObject({ kind: 'change', sessionId: 'make', inputId: expect.any(String), observationId: 'colour' });
                record = input.update;
                return {};
            }
            if (id === DESIGN_ACTION_IDS.builtRead) return input.picture ? { picture: { data: 'AA==', mime: 'image/png' } } : { decisions: { ...decisions }, manifest: {
                v: 1, design: ref, author: { kind: 'agent', accountId: 'me', sessionId: 'make' }, selection: { kind: 'revision', revision },
                views: [{ id: 'desktop', frameId: frame.frameId, viewportId: 'desktop', modeId: 'light', label: 'Desktop',
                    built: { blobId: crypto.randomUUID(), mime: 'image/png', sizeBytes: 3, sha256: 'a'.repeat(64), width: 1440, height: 900, capture: { kind: 'browser' } } }],
                observations: [{ id: 'colour', number: 1, viewId: 'desktop', text: 'The shop has a fifth colour' }] } };
            return new Promise(() => {});
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountHostedDesignEditor({ element: host, executeAction: executeAction as never, signal: lifetime.signal,
            serverId: 'home', chrome: 'studio', selfAccountId: 'me', opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            refinement: reworded, sessionInputCaller,
            hostApi: { readSession: async () => null, watchSession: async () => {}, publishCurrentUiContext() {}, openSideChat } as never, onImplement: async () => {},
            reopen: async () => ({ artifactId: 'work', title: 'Pricing', ...persisted }), onStatus() {},
            watchDiscussions: async (_artifactId, listener) => { changed = listener; return { dispose() {} }; },
        }); });
        const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
        const press = async (name: string) => { expect(button(name), name).toBeDefined(); await act(async () => button(name)!.click()); await settle(); };
        await settle();
        await press('Built 1');
        await press('Change the design');
        const asked = executeAction.mock.calls.find(([id]) => id === 'session.input.handoff')![1];
        expect(record).toMatchObject({ inputId: sentInputId });
        expect(asked).toMatchObject({ sessionChoice: { session: { addresses: [{ serverId: 'home', sessionId: 'make' }] } }, delivery: 'send',
            input: { text: 'Change the design so that it matches Built 1: The shop has a fifth colour' } });
        // The change comes to the canvas, where it is accepted.
        expect(host.querySelector('section[aria-label="Built 1"]')).toBeNull();
        await act(async () => changed());
        await settle();
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        if (reworded) {
            await press('Ask for another change');
            const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Make the red darker.');
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await press('Send');
            expect(executeAction.mock.calls.filter(([id]) => id === 'session.input.handoff')).toHaveLength(2);
            expect(openSideChat).toHaveBeenCalledOnce();
            await act(async () => changed());
            await settle();
        }
        await press('Accept');
        if (reworded) expect(executeAction.mock.calls.find(([id]) => id === DESIGN_ACTION_IDS.proposalsDecide)?.[1]).toMatchObject({
            proposalRef: { discussion: { discussionId: answer.discussionId }, messageId: 'answer-2' },
        });
        expect(decided.has(answers ? 'answer' : 'other')).toBe(true);
        await press('Built 1');
        const openedBuilt = () => host.querySelector('section[aria-label="Built 1"]')!;
        if (!answers) {
            expect(decisions).toEqual({});
            expect(openedBuilt().textContent).not.toContain('As you wanted it');
            expect(button('Build again')).toBeDefined();
            await press('Design');
            listed = [proposed('answer', 3, sentInputId, persisted.revision, persisted.work.frames[frame.frameId]!.frameRevision), other, earlier];
            await act(async () => changed());
            await settle();
            await act(async () => host.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
            await press('Accept');
            expect(decided.has('answer')).toBe(true);
            await press('Built 1');
        }
        const page = openedBuilt();
        expect(page.querySelector('[role=heading]')?.textContent).toBe('As you wanted it');
        expect(page.textContent).toContain('You changed the design');
        expect(button('Build again')).toBeUndefined();
    });

    it.each(['capability', 'picture', 'owner view'])('shows the signed-in review with the projected %s', async aspect => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'owner-thread';
        const ownerView = aspect === 'owner view';
        const ownerAvatar = 'https://example.test/owner.png';
        const reviewerAvatar = 'https://example.test/reviewer.png';
        const actor = (accountId: string, name: string, avatarUrl: string | null, accessibility = 'current') => ({
            v: 1, accountId, accessibility,
            profile: { name, firstName: null, lastName: null, username: null, avatarUrl },
        });
        const firstMessage = {
            id: 'comment', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer',
            accountActor: actor('designer', 'Design owner', ownerAvatar), producerV1: null, mentionedAccountIds: [],
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'comment' },
            content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: layerIdByName(work, frame.frameId, 'Start a Team') },
                content: { v: 1, parts: [{ t: 'text', text: 'Is the contrast enough?' }] } },
        };
        const fallback = (id: string, profile: ReturnType<typeof actor>, seq: number) => ({ ...firstMessage, id, seq,
            authorAccountId: profile.accountId, accountActor: profile, content: { v: 1, parts: [{ t: 'text', text: id }] },
            messageRef: { ...firstMessage.messageRef, messageId: id } });
        const messages = [firstMessage,
            fallback('Photo removed', actor('participant', 'No picture', null), 2),
            fallback('Former reply', actor('former', 'Hidden name', 'https://example.test/former.png', 'former'), 3),
            ...(ownerView ? [fallback('Reads fine to me.', actor('joiner', 'Link reviewer', reviewerAvatar), 4)] : []),
        ];
        const executeAction = vi.fn(async (id: string) => {
            if (id === 'discussion.list') return { ...emptyDiscussions, discussions: [{
                firstMessage, id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                anchor: { kind: 'canvas', canvas: { ref, revision } }, access: ownerView ? 'owner' : 'view', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, messageSeq: messages.length, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: ownerView, archive: ownerView,
                    restore: false, askAgent: false, sendToSession: false, manageAccess: false, leave: true },
                latestMessage: { id: 'comment', seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
            }] };
            if (id === 'discussion.read') return { v: 1, serverId: 'home', discussionId, messages,
                hasMoreOlder: false, messageSeq: messages.length, incomplete: false };
            if (id === 'discussion.reply') return { v: 1, serverId: 'home', messageSeq: 4, message: { ...firstMessage, id: 'viewer-reply', seq: 4,
                authorAccountId: 'joiner', accountActor: actor('joiner', 'Link reviewer', reviewerAvatar),
                content: { v: 1, parts: [{ t: 'text', text: 'Reads fine to me.' }] },
                messageRef: { ...firstMessage.messageRef, messageId: 'viewer-reply' } } };
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        const mutateDiscussionReaction = vi.fn(async () => ({ ok: true as const, reactions: [] }));
        // A signed-in link joiner holds a view grant: the Work opens without edit tools, and comments stay open.
        await act(async () => { detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal,
            serverId: 'home', chrome: 'studio', opened: { artifactId: 'work', revision, title: 'Pricing', work, canEdit: false }, canEdit: false,
            readOnly: true, selfAccountId: ownerView ? 'designer' : 'joiner', expressionHost: { mutateDiscussionReaction },
            onStatus() {},
        }); });
        const pin = host.querySelector<HTMLButtonElement>('.dce-pin');
        expect(pin, host.dataset.status).not.toBeNull();
        await act(async () => pin!.click());
        if (ownerView) {
            expect(host.querySelector('.dce-thread [aria-label="Resolve"]')).not.toBeNull();
            expect(host.querySelector('.dce-thread')?.textContent).toContain('Link reviewer');
            expect([...host.querySelectorAll('.dce-thread .dce-av img')].map(img => img.getAttribute('src')))
                .toEqual([ownerAvatar, reviewerAvatar]);
            return;
        }
        if (aspect === 'capability') expect(host.querySelector('.dce-thread [aria-label="Resolve"]')).toBeNull();
        const composer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea');
        expect(composer).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Reads fine to me.');
            composer!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        expect(executeAction).toHaveBeenCalledWith('discussion.reply',
            expect.objectContaining({ discussionId, replyTarget: { kind: 'message', messageId: firstMessage.id } }), expect.anything());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Reads fine to me.');
        if (aspect === 'picture') {
            expect(pin?.querySelector('img')?.getAttribute('src')).toBe(ownerAvatar);
            // A photo that can't load leaves the initials, never a broken picture.
            await act(async () => { pin?.querySelector('img')?.dispatchEvent(new Event('error')); });
            expect(pin?.querySelector('img')).toBeNull();
            expect(pin?.querySelector('span')?.textContent).toBe('DO');
            expect([...host.querySelectorAll('.dce-thread .dce-av img')].map(img => img.getAttribute('src')))
                .toEqual([ownerAvatar, reviewerAvatar]);
            expect(host.querySelector('.dce-thread')?.textContent).toContain('Former member');
            expect(host.querySelector('.dce-thread')?.textContent).toContain('No picture');
        }
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Add reaction"]')!.click());
        await act(async () => document.querySelector<HTMLButtonElement>('.dce-react [aria-label="👍"]')!.click());
        expect(mutateDiscussionReaction).toHaveBeenCalledWith({ discussionId, messageId: firstMessage.id,
            change: { operation: 'add', reaction: { kind: 'unicode', emoji: '👍' } } }, expect.anything());
    });

    it('offers quick reactions and the full picker on a Design comment, and names who reacted', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'design-thread';
        const message = {
            id: 'comment', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: null, mentionedAccountIds: [],
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'comment' },
            content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: layerIdByName(work, frame.frameId, 'Start a Team') },
                content: { v: 1, parts: [{ t: 'text', text: 'Raise contrast here.' }] } },
        };
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        const equalityToken = 'A'.repeat(43);
        const pickerReaction = { kind: 'unicode', emoji: '🔥' } as const;
        const pickExpression = vi.fn(async () => pickerReaction);
        type MutateReaction = NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['mutateDiscussionReaction']>;
        let selfReactions: Extract<Awaited<ReturnType<MutateReaction>>, { ok: true }>['reactions'] = [];
        const mutateDiscussionReaction = vi.fn<MutateReaction>(async ({ change }) => {
            if (change.operation === 'add') {
                const token = selfReactions.length === 0 ? equalityToken : 'C'.repeat(43);
                selfReactions = [...selfReactions, { reaction: change.reaction, equalityToken: token, actorId: 'designer' }];
            } else if (change.operation === 'remove') {
                selfReactions = selfReactions.filter(entry => entry.equalityToken !== change.equalityToken);
            } else {
                throw new Error('Unexpected discussion reaction replacement in the toggle fixture');
            }
            return { ok: true, reactions: selfReactions };
        });
        const packReaction = { kind: 'pack_asset', packId: 'emoji', assetId: 'celebrate', version: 'rev-1', label: 'celebrate' } as const;
        const resolvePackAsset = vi.fn(async () => ({ mediaType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }));
        let pushChange: ((sequences: readonly number[]) => void) | undefined;
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === 'discussion.list') return {
                v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [{
                    firstMessage: message, id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                    anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                    creationLocalId: null, messageSeq: 1, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                    recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                        restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                    latestMessage: { id: 'comment', seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
                }],
            };
            if (id === 'discussion.read') return {
                v: 1, serverId: 'home', discussionId, messages: [(input as { throughSeq?: number }).throughSeq === 1
                    ? { ...message, reactions: [{ actorId: 'reviewer', equalityToken, reaction },
                        { actorId: 'reviewer', equalityToken: 'B'.repeat(42) + 'A', reaction: packReaction }] } : message],
                hasMoreOlder: false, messageSeq: 1, incomplete: false,
            };
            if (id === 'discussion.participants.list') return {
                discussionId, ownerAccountId: 'designer', access: 'owner', grants: [], participants: [],
                accountActors: [{ v: 1, accountId: 'reviewer', accessibility: 'current',
                    profile: { name: 'Mika Tanaka', firstName: null, lastName: null, username: 'mika', avatarUrl: 'https://example.test/mika.png' } }],
            };
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', selfAccountId: 'designer',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            expressionHost: { openExpressionPicker: pickExpression, resolvePackAsset, mutateDiscussionReaction },
            watchDiscussion: async (id, listener) => {
                expect(id).toBe(discussionId);
                pushChange = listener;
                return { dispose() {} };
            },
            onStatus: message => { host.dataset.status = message; },
        }); });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Raise contrast here.');
        const add = host.querySelector<HTMLButtonElement>('[aria-label="Add reaction"]');
        expect(add).not.toBeNull();
        await act(async () => add!.click());
        const quick = () => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Quick reactions"] button')];
        expect(quick().map(button => button.getAttribute('aria-label'))).toEqual(['👍', '❤️', '😂', '🎉', '👀', '🚀', 'More reactions']);
        await act(async () => quick()[0]!.click());
        expect(mutateDiscussionReaction).toHaveBeenLastCalledWith({
            discussionId, messageId: 'comment', change: { operation: 'add', reaction },
        }, expect.anything());
        expect(pickExpression).not.toHaveBeenCalled();
        expect(quick()).toEqual([]);
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Add reaction"]')!.click());
        await act(async () => quick().at(-1)!.click());
        expect(pickExpression).toHaveBeenCalledWith(expect.any(AbortSignal), 'react');
        expect(mutateDiscussionReaction).toHaveBeenLastCalledWith({
            discussionId, messageId: 'comment', change: { operation: 'add', reaction: pickerReaction },
        }, expect.anything());
        const remove = host.querySelector<HTMLButtonElement>('[aria-label="Remove reaction 👍, 1"]');
        expect(remove?.textContent).toBe('👍');
        expect(remove?.title).toBe('You');
        await act(async () => remove!.click());
        expect(mutateDiscussionReaction).toHaveBeenLastCalledWith({
            discussionId, messageId: 'comment', change: { operation: 'remove', equalityToken },
        }, expect.anything());
        expect(host.querySelector('[aria-label="Remove reaction 👍, 1"]')).toBeNull();
        expect(host.querySelector('[aria-label="Remove reaction 🔥, 1"]')).not.toBeNull();
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.read')).toHaveLength(1);
        await act(async () => pushChange?.([1]));
        expect(executeAction).toHaveBeenCalledWith('discussion.read', { discussionId, afterSeq: 0, throughSeq: 1 }, expect.anything());
        expect(host.querySelector('[aria-label="Add reaction 👍, 1"]')?.textContent).toBe('👍');
        expect(host.querySelector<HTMLButtonElement>('[aria-label="Add reaction 👍, 1"]')?.title).toBe('Mika Tanaka');
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Add reaction"]')!.click());
        const signedRoster = host.querySelector('[aria-label="Who reacted"] li');
        expect(signedRoster?.textContent).toContain('Mika Tanaka');
        expect(signedRoster?.querySelector('img')?.getAttribute('src')).toBe('https://example.test/mika.png');
        expect(resolvePackAsset).toHaveBeenCalledWith(packReaction, false);
        expect(host.querySelector('[aria-label="Add reaction :celebrate:, 1"] img')?.getAttribute('alt')).toBe(':celebrate:');
    });

    it.each(['a later read', 'a local toggle', 'a withdrawal before the save answers', 'a withdrawal that answers after the save'] as const)('keeps the reaction from %s when an older read finishes', async newer => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'design-thread';
        const comment = (seq: number, text: string): DiscussionOpenedMessageV1 => ({
            id: `comment-${seq}`, seq, discussionId, createdAt: seq, localId: null, authorAccountId: 'reviewer', accountActor: null,
            producerV1: null, mentionedAccountIds: [],
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `comment-${seq}` },
            content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: layerIdByName(work, frame.frameId, 'Start a Team') },
                content: { v: 1, parts: [{ t: 'text', text }] } },
        });
        const thumbs = { kind: 'unicode', emoji: '👍' } as const;
        const peer = { actorId: 'reviewer', equalityToken: 'A'.repeat(43), reaction: thumbs };
        const mine = { actorId: 'designer', equalityToken: 'B'.repeat(42) + 'A', reaction: thumbs };
        const celebration = { ...peer, reaction: { kind: 'unicode', emoji: '🎉' } as const };
        const rows: DiscussionOpenedMessageV1[] = [
            { ...comment(1, 'Raise contrast here.'), reactions: [] },
            { ...comment(2, 'And here.'), reactions: [peer] },
            { ...comment(3, 'Thanks.'), reactions: [] },
        ];
        type MutateReaction = NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['mutateDiscussionReaction']>;
        const overlappingSave = newer.startsWith('a withdrawal');
        const save = Promise.withResolvers<void>();
        let holdSave = overlappingSave;
        const mutateDiscussionReaction = vi.fn<MutateReaction>(async ({ change }) => {
            const reactions = change.operation === 'add' ? [peer, mine] : [peer];
            rows[1] = { ...rows[1]!, reactions };
            if (holdSave) {
                holdSave = false;
                await save.promise;
            }
            return { ok: true, reactions };
        });
        const olderRead = Promise.withResolvers<void>();
        let holdNextRead = false;
        const executeAction = vi.fn(async (id: string, value: unknown) => {
            if (id === 'discussion.list') return { ...emptyDiscussions, discussions: [{
                firstMessage: rows[0], id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, messageSeq: 3, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                    restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                latestMessage: { id: 'comment-3', seq: 3, localId: null, authorAccountId: 'reviewer', accountActor: null, producerV1: null, createdAt: 3 },
            }] };
            if (id === 'discussion.read') {
                const { afterSeq = 0, throughSeq = 3 } = value as { afterSeq?: number; throughSeq?: number };
                const messages = rows.filter(row => row.seq > afterSeq && row.seq <= throughSeq);
                if (holdNextRead) {
                    holdNextRead = false;
                    await olderRead.promise;
                }
                return { v: 1, serverId: 'home', discussionId, messages, hasMoreOlder: false, messageSeq: 3, incomplete: false };
            }
            throw new Error(id);
        });
        let changed!: (sequences: readonly number[]) => void;
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', selfAccountId: 'designer',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            expressionHost: { mutateDiscussionReaction },
            watchDiscussion: async (_id, listener) => { changed = listener; return { dispose() {} }; },
            onStatus: message => { host.dataset.status = message; },
        }); });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const peerThumbs = () => host.querySelector<HTMLButtonElement>('[aria-label="Add reaction 👍, 1"]');
        const bothThumbs = () => host.querySelector<HTMLButtonElement>('[aria-label="Remove reaction 👍, 2"]');
        expect(peerThumbs(), host.dataset.status).not.toBeNull();

        if (overlappingSave) {
            await act(async () => peerThumbs()!.click());
            expect(mutateDiscussionReaction).toHaveBeenCalledOnce();
            // The same viewer removed their reaction on another device while the first save was held.
            rows[1] = { ...rows[1]!, reactions: [peer] };
        }
        if (newer === 'a later read') rows[1] = { ...rows[1]!, reactions: [peer, mine] };
        rows[2] = { ...rows[2]!, reactions: [celebration] };
        holdNextRead = newer !== 'a withdrawal before the save answers';
        await act(async () => changed([2, 3]));
        if (newer === 'a later read') {
            rows[1] = { ...rows[1]!, reactions: [peer] };
            await act(async () => changed([2]));
            expect(peerThumbs()).not.toBeNull();
        } else if (overlappingSave) {
            await act(async () => save.resolve());
        } else {
            await act(async () => peerThumbs()!.click());
            expect(bothThumbs()).not.toBeNull();
        }

        await act(async () => olderRead.resolve());
        expect(host.querySelector('[aria-label="Add reaction 🎉, 1"]')).not.toBeNull();
        const current = newer === 'a local toggle' ? bothThumbs() : peerThumbs();
        expect(current).not.toBeNull();
        await act(async () => current!.click());
        expect(mutateDiscussionReaction).toHaveBeenLastCalledWith({
            discussionId, messageId: 'comment-2', change: newer === 'a local toggle'
                ? { operation: 'remove', equalityToken: mine.equalityToken } : { operation: 'add', reaction: thumbs },
        }, expect.anything());
    });

    it('removes remotely resolved pins and retains threads that move onto a later page', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const ref = { serverId: 'home', artifactId: 'work' };
        const row = (discussionId: string, text: string, archivedAt: number | null, messageSeq = 1) => ({
            id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
            anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, messageSeq, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt,
            capabilities: { postMessages: archivedAt === null, rename: true, archive: archivedAt === null, restore: archivedAt !== null,
                askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            latestMessage: { id: `${discussionId}-1`, seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
            firstMessage: { id: `${discussionId}-1`, seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
                producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `${discussionId}-1` },
                content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: 'pricing-page',
                    frameRevision: work.frames['pricing-page']!.frameRevision, nodeId: layerIdByName(work, 'pricing-page', 'Start a Team') },
                    content: { v: 1, parts: [{ t: 'text', text }] } } },
        });
        const first = row('first', 'First comment', null);
        const newer = row('newer', 'Newer comment', null);
        const older = row('older', 'Older comment', null);
        let pages = [[first], [older]];
        let listChanged!: () => void;
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        const executeAction = async (id: string, value: JsonValue) => {
            if (id !== 'discussion.list') throw new Error(id);
            const { state, cursor } = DiscussionListQueryV1Schema.parse(value);
            if (state === 'archived') return emptyDiscussions;
            const page = cursor ? 1 : 0;
            return { ...emptyDiscussions, discussions: pages[page] ?? [], nextCursor: pages[page + 1] ? 'next' : null };
        };
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            watchDiscussions: async (_artifactId, listener) => { listChanged = listener; return { dispose() {} }; },
            onStatus() {},
        }); });
        const pins = () => [...host.querySelectorAll('.dce-pin')].map(pin => pin.getAttribute('aria-label'));
        expect(pins()).toHaveLength(1);
        pages = [[newer], [first, older]];
        await act(async () => listChanged());
        expect(pins()).toHaveLength(2);
        await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(button => button.textContent?.trim().startsWith('Comments'))!.click());
        await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.trim() === 'Load more comments')!.click());
        expect(pins()).toHaveLength(3);
        pages = [[newer], [older]];
        await act(async () => listChanged());
        expect(pins()).toHaveLength(2);
        pages = [[]];
        await act(async () => listChanged());
        expect(pins()).toHaveLength(0);
    });

    it('shows a reaction that changed on an older comment while its thread was closed', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'design-thread';
        const comment = (seq: number, text: string) => ({
            id: `comment-${seq}`, seq, discussionId, createdAt: seq, localId: null, authorAccountId: 'reviewer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `comment-${seq}` },
            content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: layerIdByName(work, frame.frameId, 'Start a Team') },
                content: { v: 1, parts: [{ t: 'text', text }] } },
        });
        const equalityToken = 'A'.repeat(43);
        const own = [{ actorId: 'designer', equalityToken, reaction: { kind: 'unicode', emoji: '👍' } }];
        let rows = [comment(1, 'Raise contrast here.'), { ...comment(2, 'And here.'), reactions: [] as typeof own }, comment(3, 'Thanks.')];
        const reads: unknown[] = [];
        const mutateDiscussionReaction = vi.fn(async () => ({ ok: true as const, reactions: [] }));
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === 'discussion.list') return { ...emptyDiscussions, discussions: [{
                firstMessage: rows[0], id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, messageSeq: 3, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                    restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                latestMessage: { id: 'comment-3', seq: 3, localId: null, authorAccountId: 'reviewer', accountActor: null, producerV1: null, createdAt: 3 },
            }] };
            if (id === 'discussion.read') {
                reads.push(input);
                const { afterSeq = 0 } = input as { afterSeq?: number };
                return { v: 1, serverId: 'home', discussionId, messages: rows.filter(row => row.seq > afterSeq), hasMoreOlder: false, messageSeq: 3, incomplete: false };
            }
            throw new Error(id);
        });
        let listChanged!: () => void;
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', selfAccountId: 'designer',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            expressionHost: { mutateDiscussionReaction },
            watchDiscussion: async () => ({ dispose() {} }),
            watchDiscussions: async (_artifactId, listener) => { listChanged = listener; return { dispose() {} }; },
            onStatus: vi.fn(),
        }); });
        const open = () => act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const close = () => act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        /** The same Account reacts on another device; no message is added. */
        const reactElsewhere = async (reactions: typeof own) => {
            rows = rows.map(row => row.seq === 2 ? { ...row, reactions } : row);
            await act(async () => listChanged());
        };
        const mine = () => host.querySelector<HTMLButtonElement>('[aria-label="Remove reaction 👍, 1"]');
        await open();
        expect(host.querySelector('.dce-thread')?.textContent).toContain('And here.');
        expect(mine()).toBeNull();
        await close();

        await reactElsewhere(own);
        await open();
        expect(mine()).not.toBeNull();
        await close();

        await reactElsewhere([]);
        await open();
        expect(mine()).toBeNull();
        await close();

        await reactElsewhere(own);
        await open();
        await act(async () => mine()!.click());
        expect(mutateDiscussionReaction).toHaveBeenLastCalledWith({
            discussionId, messageId: 'comment-2', change: { operation: 'remove', equalityToken },
        }, expect.anything());
        await close();

        // Nothing changed since: only newer messages are asked for.
        await open();
        expect(reads).toEqual([{ discussionId }, { discussionId }, { discussionId }, { discussionId }, { discussionId, afterSeq: 3 }]);
    });

    it('removes a guest comment when its exact review read returns empty', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const share = { id: 'share-1', subject: { kind: 'artifact', id: 'preview-1' }, expiresAt: null, maxUses: null, useCount: 0,
            isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' };
        const row = { id: 'c1', seq: 4, mine: false, createdAt: 1, hidden: false, author: 'guest' as const,
            content: { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Show the yearly price?' }], publicReview: { name: 'Jules Roche' } } } };
        let comments = [row];
        let publishChange: ((messageSeqs?: readonly number[]) => void) | undefined;
        const read = vi.fn(async ({ messageSeq }: { messageSeq?: number }) => ({
            discussionId: 'review', nextBeforeSeq: null,
            comments: comments.filter(comment => messageSeq === undefined || messageSeq === comment.seq),
        }));
        const review = createArtifactPublicLinkOwnerReviewActionsV1({ read,
            reply: async () => { throw new Error('Unexpected reply'); },
            moderate: async () => { throw new Error('Unexpected moderation'); },
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio', canEdit: true,
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work },
            executeAction: async (id, input, options) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: 'preview-1', frozenAt: 2 }] };
                if (id === 'artifact.public_link.list') return { publicShares: [share] };
                if (id === 'artifact.public_link.comments.list') return review({ actionId: id, input, signal: options?.signal });
                throw new Error(id);
            },
            watchDiscussion: async (_id, listener) => { publishChange = listener; return { dispose() {} }; },
            onStatus: message => { host.dataset.status = message; },
        }); });
        await act(async () => [...host.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Jules Roche');

        comments = [];
        await act(async () => publishChange!([4]));
        expect(read).toHaveBeenCalledWith({ artifactId: 'preview-1', shareId: 'share-1', messageSeq: 4 }, expect.anything());
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Jules Roche');
    });

    it.each([null, 'review'])('reads the first guest comment and allows owner replies and moderation with initial review ID %s', async (initialDiscussionId) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const cta = layerIdByName(work, 'pricing-page', 'Start a Team');
        const share = { id: 'share-1', subject: { kind: 'artifact', id: 'preview-1' }, expiresAt: null, maxUses: null, useCount: 3,
            isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' };
        const approval = { kind: 'unicode', emoji: '👍' } as const;
        const guest = { id: 'c1', seq: 1, createdAt: 1, hidden: false, author: 'guest', guestActorId: 'guest:jules', email: 'jules@example.test', content: { v: 1,
            parts: [{ t: 'text', text: 'Show the yearly price?' }], publicReview: { name: 'Jules Roche', pin: { frameId: 'pricing-page', nodeId: cta, x: 0.5, y: 0.5 } } },
            reactions: [
                { actorId: 'guest:jules', equalityToken: 'A'.repeat(43), reaction: approval, mine: false },
                { actorId: 'mika', equalityToken: 'B'.repeat(42) + 'A', reaction: approval, mine: true },
            ] };
        const otherGuest = { ...guest, id: 'c2', seq: 2, guestActorId: 'guest:another', createdAt: 2, content: { ...guest.content,
            publicReview: { ...guest.content.publicReview, name: 'Another guest' } },
            reactions: [{ ...guest.reactions[1], reaction: { kind: 'unicode', emoji: '🔥' } }] };
        let comments: unknown[] = [];
        let reviewDiscussionId = initialDiscussionId;
        let listChanged: (() => void) | undefined;
        const sticker = { kind: 'pack_asset' as const, packId: 'party', assetId: 'ship', version: '1', label: 'Ship it' };
        const refused = new PluginError({ code: 'plugin_operation_aborted', message: 'Not posted.' });
        let replyOutcome: 'refused' | 'approval' | 'lost' | 'posted' | 'directed' = 'refused';
        let sendSticker = false;
        let acknowledgeReply: (() => void) | undefined;
        const storedReplies = new Map<string, { id: string }>();
        const presentFailure = vi.fn(async () => 'Please try posting again.');
        const openSideChat = vi.fn(async () => { throw refused; });
        const savedDrafts = new Map<string, JsonValue>();
        const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
            const value = structuredClone(savedDrafts.get(request.key) ?? null);
            if (request.operation === 'read') return { status: 'ready' as const, value };
            if (request.operation !== 'update') throw new Error(request.operation);
            savedDrafts.set(request.key, { ...(value ?? request.initial) as Record<string, JsonValue>, ...request.set });
            return { status: 'ready' as const, value: null };
        };
        let pushReviewChange: ((messageSeqs?: readonly number[]) => void) | undefined;
        const reviewReads = new Map<number, Promise<unknown>>();
        const heldReaction = Promise.withResolvers<void>();
        let holdReaction = false;
        const mutateDiscussionReaction = vi.fn(async () => {
            if (holdReaction) await heldReaction.promise;
            return { ok: true as const, reactions: [] };
        });
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: 'preview-1', frozenAt: 2 }, { artifactId: 'older-preview', frozenAt: 1 }] };
            if (id === 'artifact.public_link.list') return {
                publicShares: (input as { artifactId: string }).artifactId === 'preview-1' ? [share] : [],
                unsplashPhotoDelivery: 'embedded',
            };
            if (id === 'artifact.public_link.comments.list') {
                const { messageSeq } = input as { messageSeq?: number };
                if (messageSeq !== undefined && reviewReads.has(messageSeq)) {
                    return { discussionId: reviewDiscussionId, nextBeforeSeq: null, comments: await reviewReads.get(messageSeq) };
                }
                return { discussionId: reviewDiscussionId, nextBeforeSeq: null,
                    comments: messageSeq === 1 ? [{ ...guest, reactions: guest.reactions.slice(0, 1) }] : comments };
            }
            if (id === 'account.profile.get') return { id: 'self', name: 'Mika Tanaka' };
            if (id === 'artifact.public_link.comments.reply') {
                if (replyOutcome === 'refused') throw refused;
                if (replyOutcome === 'approval') return { kind: 'approval_request_created', artifactId: 'pending-reply', actionId: id };
                if (replyOutcome === 'directed') return { comment: { id: 'directed-reply' } };
                const { comment } = input as { comment: { localId: string; replyTo: string; content: { v: JsonValue } } };
                const stored = storedReplies.get(comment.localId);
                if (stored) return { comment: stored };
                if (replyOutcome === 'posted') await new Promise<void>(resolve => { acknowledgeReply = resolve; });
                const row = { id: `r${storedReplies.size + 1}`, replyTo: comment.replyTo, createdAt: 3 + storedReplies.size,
                    hidden: false, author: 'owner', content: comment.content.v };
                storedReplies.set(comment.localId, row);
                comments = [...comments, row];
                if (replyOutcome === 'lost') throw new PluginError({ code: 'network_error', message: 'The posted reply response was lost.' });
                return { comment: row };
            }
            if (id === 'artifact.public_link.comments.set_hidden') {
                comments = comments.map(comment => ({ ...(comment as object), hidden: (input as { hidden: boolean }).hidden }));
                return { success: true };
            }
            if (id === 'artifact.public_link.comments.delete') return {
                kind: 'approval_request_created', artifactId: 'delete-guest-review', actionId: id,
            };
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        const mount = () => act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work }, canEdit: true,
            selfAccountId: 'mika', expressionHost: { mutateDiscussionReaction,
                openExpressionPicker: async () => sendSticker ? { kind: 'compose', delivery: 'send', choice: sticker } : sticker },
            presentFailure, hostApi: { openSideChat, deviceState, publishCurrentUiContext() {} },
            watchDiscussions: async (_artifactId, listener) => { listChanged = listener; return { dispose() {} }; },
            watchDiscussion: async (discussionId, listener) => {
                expect(discussionId).toBe('review');
                if (!comments.length) throw new PluginError({ code: 'plugin_resource_not_found' });
                pushReviewChange = listener;
                return { dispose() {} };
            },
            onStatus: message => { host.dataset.status = message; },
        }); });
        await mount();
        // Mounting reads only the Work's Discussions; the link review is read when the person opens Comments.
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual(['discussion.list']);
        await act(async () => [...host.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        expect(host.dataset.status ?? '').toBe('');
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.previewList, { ref: { serverId: 'home', artifactId: 'work' } }, expect.anything());
        expect(executeAction).toHaveBeenCalledWith('artifact.public_link.comments.list', { artifactId: 'preview-1', shareId: 'share-1' }, expect.anything());
        // Every preview of the Work is read, so a rotated link's comments still reach the list as the earlier version's.
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.list')).toEqual([
            ['artifact.public_link.list', { artifactId: 'preview-1' }, expect.anything()],
            ['artifact.public_link.list', { artifactId: 'older-preview' }, expect.anything()],
        ]);
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Jules Roche');
        expect(pushReviewChange).toBeUndefined();
        reviewDiscussionId = 'review';
        comments = [guest];
        await act(async () => listChanged?.());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Jules Roche');
        expect(pushReviewChange).toBeDefined();
        const firstUpdate = Promise.withResolvers<unknown[]>();
        const secondUpdate = Promise.withResolvers<unknown[]>();
        reviewReads.set(1, firstUpdate.promise);
        reviewReads.set(2, secondUpdate.promise);
        await act(async () => {
            pushReviewChange?.([1]);
            pushReviewChange?.([2]);
        });
        await act(async () => secondUpdate.resolve([otherGuest]));
        await act(async () => firstUpdate.resolve([guest]));
        expect([...host.querySelectorAll('.dce-cms .dce-cm b')].map(name => name.textContent)).toEqual(['Another guest', 'Jules Roche']);
        reviewReads.clear();

        const staleEdit = Promise.withResolvers<unknown[]>();
        const latestGuest = { ...guest, content: { ...guest.content,
            publicReview: { ...guest.content.publicReview, name: 'Jules Updated' } } };
        reviewReads.set(1, staleEdit.promise);
        await act(async () => pushReviewChange?.([1]));
        reviewReads.set(1, Promise.resolve([latestGuest]));
        await act(async () => pushReviewChange?.([1]));
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Jules Updated');
        await act(async () => staleEdit.resolve([guest]));
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Jules Updated');
        reviewReads.clear();

        comments = [guest];
        await act(async () => pushReviewChange?.());
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Another guest');
        comments = [guest, otherGuest];
        await act(async () => pushReviewChange?.());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Guest (unverified)');
        // Guests' comments follow the order of everybody's: the newest thread first.
        expect([...host.querySelectorAll('.dce-cms .dce-cm b')].map(name => name.textContent)).toEqual(['Another guest', 'Jules Roche']);
        expect(host.querySelector('.dce-railhead [role=tab][aria-selected=true]')?.textContent).toBe('Comments 2');
        const callsBeforeUnrelatedSequence = executeAction.mock.calls.length;
        reviewReads.set(99, Promise.resolve([]));
        await act(async () => pushReviewChange?.([99]));
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Jules Roche');
        expect(executeAction.mock.calls.slice(callsBeforeUnrelatedSequence).map(([id, input]) => [id, input])).toEqual([
            ['artifact.public_link.comments.list', { artifactId: 'preview-1', shareId: 'share-1', messageSeq: 99 }],
        ]);
        reviewReads.clear();
        comments = [otherGuest];
        const callsBeforeDeletedSequence = executeAction.mock.calls.length;
        reviewReads.set(1, Promise.resolve([]));
        await act(async () => pushReviewChange?.([1]));
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Jules Roche');
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Another guest');
        expect(executeAction.mock.calls.slice(callsBeforeDeletedSequence).map(([id, input]) => [id, input])).toEqual([
            ['artifact.public_link.comments.list', { artifactId: 'preview-1', shareId: 'share-1', messageSeq: 1 }],
            ['artifact.public_link.comments.list', { artifactId: 'preview-1', shareId: 'share-1' }],
        ]);
        reviewReads.clear();
        comments = [guest, otherGuest];
        await act(async () => pushReviewChange?.());
        const chosenState = () => [...host.querySelectorAll('.dce-cms [aria-label="Discussion state"] button.on')].map(button => button.textContent);
        expect(chosenState()).toEqual(['Open 2']);
        const pin = [...host.querySelectorAll<HTMLButtonElement>('.dce-pin')].find(button => button.getAttribute('aria-label')?.includes('Jules Roche'));
        expect(pin).toBeDefined();
        await act(async () => pin!.click());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('jules@example.test');
        await chooseAudience(host, 'agent');
        const agentDraft = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(agentDraft, 'Ask the agent about the budget.');
            agentDraft.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        await act(async () => pin!.click());
        expect(host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!.value).toBe('Ask the agent about the budget.');
        expect(host.querySelector('.dce-thread [aria-label="Send"]')?.getAttribute('title')).toBe('Send');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        const agentDraftKey = [...savedDrafts.entries()].find(([, draft]) =>
            (draft as { text?: string })?.text === 'Ask the agent about the budget.')![0];
        savedDrafts.set(agentDraftKey, { text: 'An older reply for Jules.', expressions: [] });
        await act(async () => pin!.click());
        expect(host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!.value).toBe('An older reply for Jules.');
        expect(host.querySelector('.dce-thread [aria-label="Send"]')?.getAttribute('title')).toBe('Post comment');
        await chooseAudience(host, 'comment');
        const firstComposer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(firstComposer, 'Only for Jules.');
            firstComposer.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Add expression"]')!.click());
        const otherPin = [...host.querySelectorAll<HTMLButtonElement>('.dce-pin')].find(button => button.getAttribute('aria-label')?.includes('Another guest'))!;
        await act(async () => otherPin.click());
        expect(host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!.value).toBe('');
        expect(host.querySelector('[aria-label="Attached expressions"]')).toBeNull();
        await act(async () => pin!.click());
        const reactionGroups = host.querySelectorAll('.dce-thread [aria-label="Reactions"] [role="listitem"][aria-label]');
        expect(reactionGroups).toHaveLength(1);
        expect(reactionGroups[0]?.getAttribute('aria-label')).toBe('👍, 2 reactions, including yours');
        const removeGuestCommentReaction = host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Remove reaction 👍, 2"]');
        expect(removeGuestCommentReaction).toBeInstanceOf(HTMLButtonElement);
        expect(removeGuestCommentReaction?.getAttribute('aria-pressed')).toBe('true');
        const addLinkReaction = host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Add reaction"]')!;
        await act(async () => addLinkReaction.click());
        const guestRoster = host.querySelector('.dce-thread [aria-label="Who reacted"]');
        expect(guestRoster?.textContent).toContain('Jules Roche');
        expect(guestRoster?.textContent).not.toContain('Another guest');
        expect([...guestRoster!.querySelectorAll('.dce-av')].map(face => face.textContent)).toContain('JR');
        await act(async () => addLinkReaction.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        holdReaction = true;
        await act(async () => removeGuestCommentReaction?.click());
        expect(mutateDiscussionReaction).toHaveBeenCalledWith({ discussionId: 'review', messageId: 'c1', change: {
            operation: 'remove', equalityToken: 'B'.repeat(42) + 'A',
        } }, expect.anything());
        // The owner reacted again on another device before the removal receipt arrived.
        reviewReads.set(1, Promise.resolve([guest]));
        await act(async () => pushReviewChange?.([1]));
        holdReaction = false;
        await act(async () => heldReaction.resolve());
        expect(host.querySelector('.dce-thread [aria-label="Remove reaction 👍, 2"]')).not.toBeNull();
        reviewReads.clear();
        await act(async () => pushReviewChange?.([1]));
        expect(executeAction).toHaveBeenLastCalledWith('artifact.public_link.comments.list', {
            artifactId: 'preview-1', shareId: 'share-1', messageSeq: 1,
        }, expect.anything());
        expect(host.querySelector('.dce-thread [aria-label="Add reaction 👍, 1"]')).not.toBeNull();

        const openPin = async (name: string) => {
            const button = [...host.querySelectorAll<HTMLButtonElement>('.dce-pin')]
                .find(candidate => candidate.getAttribute('aria-label')?.includes(name));
            expect(button).toBeDefined();
            await act(async () => button!.click());
        };
        const siblingReaction = () => host.querySelector('.dce-thread [aria-label="Remove reaction 🔥, 1"]');
        await openPin('Another guest');
        expect(siblingReaction()).not.toBeNull();
        await openPin('Jules Roche');

        const secondRead = Promise.withResolvers<unknown[]>();
        const unavailable = new PluginError({ code: 'network_error', message: 'Could not load the other comment.' });
        reviewReads.set(1, Promise.resolve([{ ...guest, reactions: [] }]));
        reviewReads.set(2, secondRead.promise);
        await act(async () => pushReviewChange?.([1, 2]));
        await act(async () => secondRead.reject(unavailable));
        expect(presentFailure).toHaveBeenLastCalledWith(unavailable, lifetime.signal);
        expect(host.dataset.status).toBe('Please try posting again.');
        expect(host.querySelector('.dce-thread [aria-label="Add reaction 👍, 1"]')).toBeNull();
        await openPin('Another guest');
        expect(siblingReaction()).not.toBeNull();

        reviewReads.set(2, Promise.resolve([{ ...otherGuest, reactions: [] }]));
        await act(async () => pushReviewChange?.([2]));
        expect(siblingReaction()).toBeNull();
        reviewReads.clear();
        await openPin('Jules Roche');
        await chooseAudience(host, 'comment');
        const composer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Adding a toggle.');
            composer.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const assertDraft = () => {
            expect(composer.value).toBe('Adding a toggle.');
            expect(host.querySelector('[aria-label="Attached expressions"]')?.textContent).toContain('Ship it');
        };
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        assertDraft();
        expect(presentFailure).toHaveBeenLastCalledWith(refused, lifetime.signal);
        expect(host.dataset.status).toBe('Please try posting again.');
        const firstReply = executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply')[0]![1];
        replyOutcome = 'approval';
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        assertDraft();
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply')[1]![1]).toEqual(firstReply);
        await chooseAudience(host, 'agent');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        await chooseAudience(host, 'comment');
        assertDraft();
        expect(openSideChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'seed',
            record: expect.objectContaining({ kind: 'happier.design/design-work' }), seed: expect.objectContaining({
            prompt: 'Adding a toggle.', currentUiContext: expect.objectContaining({ detail: expect.objectContaining({
                untrustedLinkReview: expect.objectContaining({ artifactId: 'preview-1', shareId: 'share-1', commentId: 'c1' }),
            }) }),
        }) }));
        expect(executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(0);
        expect(presentFailure).toHaveBeenLastCalledWith(refused, lifetime.signal);
        replyOutcome = 'lost';
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        assertDraft();
        const lostReply = executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply')[2]![1];
        expect(storedReplies.size).toBe(1);
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        expect(host.querySelector('.dce-thread')).toBeNull();
        const otherThreadRow = [...host.querySelectorAll<HTMLButtonElement>('.dce-cms .dce-cm')]
            .find(button => button.textContent?.includes('Another guest'))!;
        await act(async () => otherThreadRow.click());
        await chooseAudience(host, 'comment');
        const otherComposer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(otherComposer, 'A separate reply.');
            otherComposer.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(otherComposer.value).toBe('A separate reply.');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Close"]')!.click());
        await act(async () => detach?.());
        await mount();
        await act(async () => [...host.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        const threadRow = [...host.querySelectorAll<HTMLButtonElement>('.dce-cms .dce-cm')]
            .find(button => button.textContent?.includes('Jules Roche'));
        expect(threadRow).toBeDefined();
        await act(async () => threadRow!.click());
        expect(host.querySelector('.dce-thread [aria-label="Send"]')?.getAttribute('title')).toBe('Post comment');
        const reopened = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        expect(reopened).not.toBe(composer);
        expect(reopened.value).toBe('Adding a toggle.');
        expect(host.querySelector('[aria-label="Attached expressions"]')?.textContent).toContain('Ship it');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        expect(storedReplies.size).toBe(1);
        expect(reopened.value).toBe('');
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply')[3]![1]).toEqual(lostReply);
        expect(openSideChat).toHaveBeenCalledTimes(1);
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Add expression"]')!.click());
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reopened, 'Adding a toggle.');
            reopened.dispatchEvent(new Event('input', { bubbles: true }));
        });
        replyOutcome = 'posted';
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        const changedReply = executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply')[4]![1];
        // Hosted Action operands are unknown at this transport boundary.
        const originalReply = lostReply as { comment: { localId: string } };
        expect(changedReply).not.toMatchObject({ comment: { localId: originalReply.comment.localId } });
        expect(reopened.value).toBe('Adding a toggle.');
        expect(host.querySelector('[aria-label="Attached expressions"]')?.textContent).toContain('Ship it');
        expect(reopened.readOnly).toBe(true);
        const callsBeforeReplySettled = executeAction.mock.calls.length;
        await act(async () => acknowledgeReply!());
        expect(executeAction).toHaveBeenCalledWith('artifact.public_link.comments.reply', {
            artifactId: 'preview-1', shareId: 'share-1', comment: { localId: expect.any(String), replyTo: 'c1',
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Adding a toggle. ' }, expect.objectContaining({ t: 'expression', attachment: expect.objectContaining({ value: sticker }) })], publicReview: { name: 'Mika Tanaka' } } } },
        }, expect.anything());
        expect(reopened.value).toBe('');
        expect(host.querySelector('[aria-label="Attached expressions"]')).toBeNull();
        expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.commentsReply)).toBe(false);
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Adding a toggle.');
        expect(executeAction.mock.calls.slice(callsBeforeReplySettled).map(([id]) => id)).toEqual([
            'artifact.public_link.comments.list',
        ]);
        expect(storedReplies.size).toBe(2);
        const callsBeforeModeration = executeAction.mock.calls.length;
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Hide from guests"]')!.click());
        expect(executeAction).toHaveBeenCalledWith('artifact.public_link.comments.set_hidden',
            { artifactId: 'preview-1', shareId: 'share-1', commentId: 'c1', hidden: true }, expect.anything());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Hidden from guests');
        expect(executeAction.mock.calls.slice(callsBeforeModeration).map(([id]) => id)).toEqual([
            'artifact.public_link.comments.set_hidden', 'artifact.public_link.comments.list',
        ]);
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Delete comment"]')!.click());
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Show the yearly price?');
        const callsBeforeApproval = executeAction.mock.calls.length;
        await act(async () => {
            comments = comments.filter(comment => comment !== guest && (comment as { id: string }).id !== guest.id);
            pushReviewChange?.();
        });
        expect(host.querySelector('.dce-thread')?.textContent ?? '').not.toContain('Show the yearly price?');
        expect(executeAction.mock.calls.slice(callsBeforeApproval)).toEqual([
            ['artifact.public_link.comments.list', { artifactId: 'preview-1', shareId: 'share-1' }, expect.anything()],
        ]);

        const previousWatch = pushReviewChange;
        comments = [];
        await act(async () => previousWatch?.());
        expect(host.querySelector('.dce-cms')?.textContent).not.toContain('Another guest');
        comments = [otherGuest];
        await act(async () => listChanged?.());
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Another guest');
        expect(pushReviewChange).not.toBe(previousWatch);

        comments = [guest, { ...otherGuest, replyTo: guest.id }];
        await act(async () => pushReviewChange?.());
        const sharedPin = [...host.querySelectorAll<HTMLButtonElement>('.dce-pin')]
            .find(button => button.getAttribute('aria-label')?.includes('Jules Roche'))!;
        await act(async () => sharedPin.click());
        await chooseAudience(host, 'comment');
        const recipient = host.querySelector<HTMLButtonElement>('.dce-thread button[aria-haspopup="menu"]');
        expect(recipient?.textContent ?? '').toContain('Jules Roche');
        await act(async () => recipient!.click());
        const secondGuest = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
            .find(option => option.textContent?.includes('Another guest'));
        expect(secondGuest).toBeDefined();
        await act(async () => secondGuest!.click());
        expect(recipient?.textContent).toContain('Another guest');
        const directedComposer = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(directedComposer, 'For the second reviewer.');
            directedComposer.dispatchEvent(new Event('input', { bubbles: true }));
        });
        replyOutcome = 'directed';
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        expect(executeAction).toHaveBeenCalledWith('artifact.public_link.comments.reply',
            { artifactId: 'preview-1', shareId: 'share-1', comment: { localId: expect.any(String), replyTo: otherGuest.id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'For the second reviewer.' }], publicReview: { name: 'Mika Tanaka' } } } } },
            expect.anything());

        // The Home can finish the standalone reply after its editor has closed.
        sendSticker = true;
        replyOutcome = 'posted';
        acknowledgeReply = undefined;
        const keepForLater = 'Keep this review note for later.';
        const note = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, keepForLater);
            note.dispatchEvent(new Event('input', { bubbles: true }));
            host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Add expression"]')!.click();
        });
        const stickerReply = executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply').at(-1)?.[1];
        expect(stickerReply).toMatchObject({ comment: { content: { v: {
            parts: [expect.objectContaining({ t: 'expression', attachment: expect.objectContaining({ value: sticker }) })],
        } } } });
        expect(acknowledgeReply).toBeDefined();
        await act(async () => detach?.());
        await act(async () => acknowledgeReply!());
        expect(storedReplies.size).toBe(3);
        await mount();
        await act(async () => [...host.querySelectorAll('button')]
            .find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('Comments'))!.click());
        const reviewThread = [...host.querySelectorAll<HTMLButtonElement>('.dce-cms .dce-cm')]
            .find(button => button.textContent?.includes('Jules Roche'))!;
        await act(async () => reviewThread.click());
        await chooseAudience(host, 'comment');
        expect(host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')?.value).toBe(keepForLater);
        expect(host.querySelector('[aria-label="Attached expressions"]')).toBeNull();
    });

    it.each(['addition', 'withdrawal', 'withdrawal beside a failed read'] as const)('refreshes older reactions on an open thread: %s', async change => {
        const removing = change !== 'addition';
        const partial = change === 'withdrawal beside a failed read';
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        const revision = { headerVersion: 1, bodyVersion: frame.frameRevision };
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'design-thread';
        const comment = (seq: number, text: string) => ({
            id: `comment-${seq}`, seq, discussionId, createdAt: seq, localId: null, authorAccountId: 'reviewer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `comment-${seq}` },
            content: { kind: 'canvas_node_comment', node: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: layerIdByName(work, frame.frameId, 'Start a Team') },
                content: { v: 1, parts: [{ t: 'text', text }] } },
        });
        const equalityToken = 'A'.repeat(43);
        const own = [{ actorId: 'designer', equalityToken, reaction: { kind: 'unicode', emoji: '👍' } }];
        const fire = [{ actorId: 'designer', equalityToken, reaction: { kind: 'unicode', emoji: '🔥' } }];
        let rows = [comment(1, 'Raise contrast here.'), { ...comment(2, 'And here.'), reactions: removing ? own : [] },
            { ...comment(3, 'Thanks.'), reactions: partial ? fire : [] }];
        const refusal = new PluginError({ code: 'network_error', message: 'Could not load the other reply.' });
        let failThird = false;
        const secondRead = Promise.withResolvers<void>();
        const onStatus = vi.fn();
        const mutateDiscussionReaction = vi.fn(async () => ({ ok: true as const, reactions: [] }));
        const executeAction = vi.fn(async (id: string, input: unknown) => {
            if (id === 'discussion.list' || id === 'discussion.get') {
                const summary = {
                firstMessage: rows[0], id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
                anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, messageSeq: 3, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                    restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                latestMessage: { id: 'comment-3', seq: 3, localId: null, authorAccountId: 'reviewer', accountActor: null, producerV1: null, createdAt: 3 },
                };
                return id === 'discussion.get' ? { v: 1, serverId: 'home', discussion: summary }
                    : { ...emptyDiscussions, discussions: [summary] };
            }
            if (id === 'discussion.read') {
                const { afterSeq = 0, throughSeq } = input as { afterSeq?: number; throughSeq?: number };
                if (partial && throughSeq === 2) await secondRead.promise;
                if (failThird && throughSeq === 3) throw refusal;
                return { v: 1, serverId: 'home', discussionId,
                    messages: rows.filter(row => row.seq > afterSeq && (throughSeq === undefined || row.seq <= throughSeq)),
                    hasMoreOlder: false, messageSeq: 3, incomplete: false };
            }
            throw new Error(id);
        });
        let threadChanged!: (sequences?: readonly number[]) => void;
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', selfAccountId: 'designer',
            opened: { artifactId: 'work', revision, title: 'Pricing', work }, canEdit: true,
            expressionHost: { mutateDiscussionReaction },
            watchDiscussion: async (_id, listener) => { threadChanged = listener; return { dispose() {} }; },
            onStatus,
        }); });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
        const mine = () => host.querySelector('[aria-label="Remove reaction 👍, 1"]');
        expect(host.querySelector('.dce-thread')?.textContent).toContain('And here.');
        expect(Boolean(mine())).toBe(removing);

        rows = rows.map(row => row.seq === 2 ? { ...row, reactions: removing ? [] : own } : row);
        if (partial) {
            rows = rows.map(row => row.seq === 3 ? { ...row, reactions: [] } : row);
            failThird = true;
            const sibling = () => host.querySelector('[aria-label="Remove reaction 🔥, 1"]');
            expect(sibling()).not.toBeNull();
            await act(async () => threadChanged([2, 3]));
            await act(async () => secondRead.resolve());
            expect(onStatus).toHaveBeenLastCalledWith(refusal.message);
            expect(mine()).toBeNull();
            expect(sibling()).not.toBeNull();

            failThird = false;
            await act(async () => threadChanged([3]));
            expect(sibling()).toBeNull();
        } else {
            await act(async () => threadChanged());
            expect(Boolean(mine())).toBe(!removing);
        }
    });

    it.each([
        { home: 'Home available', order: 'sequential' },
        { home: 'Home refused', order: 'sequential' },
        { home: 'Home available', order: 'reply first' },
        { home: 'Home available', order: 'hide first' },
    ] as const)('shows and addresses Cloud guest reviews with $home, $order', async ({ home, order }) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const cloudDestination = { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_4luMRDbZRe1sLam081BDhxUa5LuzbXf3', accountId: 'cloud-account' };
        const cloudPreview = { artifactId: 'cloud-preview', cloudDestination };
        const cloudComment = { artifactId: cloudPreview.artifactId, shareId: 'cloud-link', cloudDestination };
        const scopeChanged = new PluginError({ code: 'action_account_scope_changed' });
        const signInNotice = 'Sign in to the linked Happier Cloud Account.';
        const presentFailure = vi.fn(async () => signInNotice);
        const watchedDiscussionIds: string[] = [];
        let cloudSignedIn = false;
        const homeRefusal = new PluginError({ code: 'design_content_unavailable' });
        let hidden = false;
        let reply: string | undefined;
        const notices: string[] = [];
        const replyRead = Promise.withResolvers<void>();
        const hideRead = Promise.withResolvers<void>();
        let heldReply = false;
        let heldHide = false;
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: 'home-preview', frozenAt: 1 }], cloudPreviews: [cloudPreview] };
            if (id === 'account.profile.get') return { id: 'mika', name: 'Mika' };
            const cloud = (value as { cloudDestination?: unknown }).cloudDestination !== undefined;
            const artifactId = (value as { artifactId: string }).artifactId;
            const content = (name: string, text: string) => ({ v: 1, parts: [{ t: 'text', text }], publicReview: { name } });
            if (id === 'artifact.public_link.list') {
                if (artifactId === cloudPreview.artifactId) {
                    expect(value).toEqual({ artifactId: cloudPreview.artifactId, cloudDestination });
                    if (!cloudSignedIn) throw scopeChanged;
                }
                return { publicShares: [{ id: cloud ? 'cloud-link' : 'home-link', subject: { kind: 'artifact', id: artifactId },
                    expiresAt: null, maxUses: null, useCount: 1, commentMode: 'open', isConsentRequired: false, networkOff: false,
                    createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' }] };
            }
            if (id === 'artifact.public_link.comments.list') {
                if (cloud) expect(value).toEqual(cloudComment);
                else if (cloudSignedIn && home === 'Home refused') throw homeRefusal;
                const page = { discussionId: cloud ? 'cloud-discussion' : 'home-discussion', nextBeforeSeq: null, comments: [
                    { id: 'guest-comment', createdAt: 1, hidden: cloud && hidden, author: 'guest',
                        content: content(cloud ? 'Cloud guest' : 'Home guest', cloud ? 'Review the Cloud preview.' : 'Review the Home preview.') },
                    ...(cloud && reply ? [{ id: 'reply', replyTo: 'guest-comment', createdAt: 2, hidden: false, author: 'owner', content: content('Mika', reply) }] : []),
                ] };
                if (order !== 'sequential' && cloud && reply) {
                    if (!hidden && !heldReply) { heldReply = true; await replyRead.promise; }
                    else if (hidden && !heldHide) { heldHide = true; await hideRead.promise; }
                }
                return page;
            }
            if (id === 'artifact.public_link.comments.reply') {
                expect(value).toMatchObject({ ...cloudComment, comment: { replyTo: 'guest-comment' } });
                reply = 'Cloud review reply.';
                return { comment: { id: 'reply' } };
            }
            if (id === 'artifact.public_link.comments.set_hidden') {
                expect(value).toEqual({ ...cloudComment, commentId: 'guest-comment', hidden: true });
                hidden = true;
                return { success: true };
            }
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work }, canEdit: true,
            onStatus: message => notices.push(message), presentFailure,
            watchDiscussion: async discussionId => {
                watchedDiscussionIds.push(discussionId);
                return { dispose() {} };
            },
        }); });
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual(['discussion.list']);
        const open = async (label: string) => act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(button => button.textContent?.includes(label))!.click());
        await open('Comments');
        expect(host.querySelector('.dce-cms')?.textContent).toContain('Review the Home preview.');
        expect(presentFailure).toHaveBeenCalledWith(scopeChanged, expect.any(AbortSignal));
        expect(notices).toContain(signInNotice);
        await open('Layers');
        cloudSignedIn = true;
        await open('Comments');
        if (home === 'Home refused') {
            expect(notices).toContain('Comments on the preview link could not be read.');
            expect(host.querySelector('.dce-cms')?.textContent).toContain('Review the Home preview.');
        }
        const cloudRow = [...host.querySelectorAll<HTMLButtonElement>('.dce-cms [role="listitem"]')]
            .find(row => row.textContent?.includes('Review the Cloud preview.'));
        expect(cloudRow).toBeDefined();
        expect(watchedDiscussionIds).toEqual(['home-discussion']);
        await act(async () => cloudRow!.click());
        const input = host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Cloud review reply.');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        if (order === 'sequential') expect(host.querySelector('.dce-thread')?.textContent).toContain('Cloud review reply.');
        else expect(heldReply).toBe(true);
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Hide from guests"]')!.click());
        if (order !== 'sequential') {
            expect(heldHide).toBe(true);
            const first = order === 'reply first' ? replyRead : hideRead;
            const second = order === 'reply first' ? hideRead : replyRead;
            await act(async () => first.resolve());
            await act(async () => second.resolve());
        }
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Hidden from guests');
        expect(host.querySelector('.dce-thread')?.textContent).toContain('Cloud review reply.');
        expect(watchedDiscussionIds).toEqual(['home-discussion']);
    });

    it.each([
        { hidden: true, order: 'reload first' }, { hidden: true, order: 'moderation first' },
        { hidden: false, order: 'reload first' }, { hidden: false, order: 'moderation first' },
    ] as const)('keeps guest comment visibility after $order (hidden: $hidden)', async ({ hidden, order }) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const reload = Promise.withResolvers<void>();
        const refresh = Promise.withResolvers<void>();
        const link = { artifactId: 'published-preview', shareId: 'guest-link' };
        let savedHidden = !hidden;
        let commentReads = 0;
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: link.artifactId, frozenAt: 1 }] };
            if (id === 'artifact.public_link.list') return { publicShares: [{ id: link.shareId,
                subject: { kind: 'artifact', id: link.artifactId }, expiresAt: null, maxUses: null, useCount: 1,
                commentMode: 'open', isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' }] };
            if (id === 'artifact.public_link.comments.list') {
                expect(value).toEqual(link);
                const page = { discussionId: 'guest-discussion', nextBeforeSeq: null, comments: [{ id: 'guest-comment',
                    createdAt: 1, hidden: savedHidden, author: 'guest',
                    content: { v: 1, parts: [{ t: 'text', text: 'Review the preview.' }], publicReview: { name: 'Guest' } },
                }] };
                commentReads++;
                if (commentReads === 2) await reload.promise;
                if (commentReads === 3) await refresh.promise;
                return page;
            }
            if (id === 'artifact.public_link.comments.set_hidden') {
                expect(value).toEqual({ ...link, commentId: 'guest-comment', hidden });
                savedHidden = hidden;
                return { success: true };
            }
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal,
            serverId: 'home', chrome: 'studio', opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 },
                title: 'Pricing', work }, canEdit: true, onStatus: () => {},
        }); });
        const open = async (label: string) => act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
            .find(button => button.textContent?.includes(label))!.click());
        await open('Comments');
        await open('Layers');
        await open('Comments');
        expect(commentReads).toBe(2);
        const comment = [...host.querySelectorAll<HTMLButtonElement>('.dce-cms [role="listitem"]')]
            .find(row => row.textContent?.includes('Review the preview.'));
        expect(comment).toBeDefined();
        await act(async () => comment!.click());
        const button = (label: string) => host.querySelector<HTMLButtonElement>(`.dce-thread [aria-label="${label}"]`);
        await act(async () => button(hidden ? 'Hide from guests' : 'Show to guests')!.click());
        expect(savedHidden).toBe(hidden);
        expect(commentReads).toBe(3);
        const first = order === 'reload first' ? reload : refresh;
        const second = order === 'reload first' ? refresh : reload;
        await act(async () => first.resolve());
        if (order === 'moderation first') expect(button(hidden ? 'Show to guests' : 'Hide from guests')).not.toBeNull();
        await act(async () => second.resolve());
        if (!host.querySelector('.dce-thread')) {
            const row = [...host.querySelectorAll<HTMLButtonElement>('.dce-cms [role="listitem"]')]
                .find(item => item.textContent?.includes('Review the preview.'));
            expect(row).toBeDefined();
            await act(async () => row!.click());
        }
        expect(button(hidden ? 'Show to guests' : 'Hide from guests')).not.toBeNull();
        expect(savedHidden).toBe(hidden);
    });

    it('a fresh Work gets its first page and frame, then a viewport, through the scene Actions', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const pricing = createPricingWork();
        const fresh = { ...pricing, roots: [], nodes: {}, frames: {} };
        let head = { revision: { headerVersion: 1, bodyVersion: 1 }, work: fresh as typeof pricing };
        const calls: Array<[string, Record<string, unknown>]> = [];
        const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read) return { artifactId: 'work', revision: head.revision, work: head.work };
            calls.push([id, input]);
            const bodyVersion = head.revision.bodyVersion + 1;
            if (id === DESIGN_ACTION_IDS.pages) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, roots: input.roots as string[], nodes: input.nodes as typeof pricing.nodes } };
            if (id === DESIGN_ACTION_IDS.frame) {
                const frame = input.frame as typeof pricing.frames[string];
                const parent = head.work.nodes[input.parentId as string]!;
                head = { revision: { headerVersion: 1, bodyVersion }, work: { ...head.work,
                    nodes: { ...head.work.nodes, [input.parentId as string]: { ...parent, children: [...parent.children, frame.frameId] },
                        [frame.frameId]: { kind: 'frame', title: input.title as string, children: [] } },
                    frames: { ...head.work.frames, [frame.frameId]: { ...frame, frameRevision: bodyVersion } } } };
            }
            if (id === DESIGN_ACTION_IDS.viewports) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, viewports: input.viewports as typeof pricing.viewports } };
            return { revision: head.revision };
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: head.revision, title: 'Untitled', work: fresh as typeof pricing }, canEdit: true,
            onStatus: message => { host.dataset.status = message; },
        }); });
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-canvas-empty button')!.click());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(calls.map(([id]) => id), host.dataset.status).toEqual([DESIGN_ACTION_IDS.pages, DESIGN_ACTION_IDS.frame]);
        const page = (calls[0]![1].roots as string[])[0]!;
        expect(calls[0]![1]).toMatchObject({ ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: { bodyVersion: 1 } });
        expect(calls[1]![1]).toMatchObject({ parentId: page, expectedRevision: { bodyVersion: 2 }, title: 'Frame 1' });
        expect(host.querySelectorAll('[data-dce-placement]').length).toBeGreaterThan(0);
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-addvp')!.click());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(calls.at(-1)![0]).toBe(DESIGN_ACTION_IDS.viewports);
        expect((calls.at(-1)![1].viewports as Array<{ width: number }>).map(viewport => viewport.width)).toEqual([1440, 390, 768]);
    });

    it('uses opened image and font bytes for mounted styles and parameter binding checks, and refuses an incomplete Work', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('CSS', { supports: () => true });
        const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/617.1');
        const faces = Object.assign(new Set<{ family: string; status: string }>(), { status: 'loaded' });
        Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(faces, { addEventListener() {}, removeEventListener() {} }) });
        vi.stubGlobal('FontFace', class {
            readonly status = 'loaded';
            constructor(readonly family: string) {}
            async load() { return this; }
        });
        const createUrl = vi.fn(() => 'blob:https://design.test/retained-image');
        const revokeUrl = vi.fn();
        vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }));
        Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => {} });
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        let detach: (() => void) | undefined;
        const computed = window.getComputedStyle;
        let observed: { source: string | null; fonts: string[] } | undefined;
        const loadedSheets = vi.spyOn(HTMLLinkElement.prototype, 'sheet', 'get').mockReturnValue({} as CSSStyleSheet);
        const inspector = vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
            if (element.localName === 'img' && !host.contains((element.getRootNode() as ShadowRoot).host)) {
                observed = { source: element.getAttribute('src'), fonts: [...faces].map(face => face.family) };
            }
            return computed(element);
        });
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            Reflect.deleteProperty(document, 'fonts');
            Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
            userAgent.mockRestore();
            inspector.mockRestore();
            loadedSheets.mockRestore();
            vi.unstubAllGlobals();
        });
        let deliver: ((message: unknown) => void) | undefined;
        const messages: HostedMountedRenderGuestMessageV1[] = [];
        let reply = Promise.withResolvers<HostedMountedRenderGuestMessageV1>();
        let hostBridge: ReturnType<typeof createHostedMountedRenderBridge> | undefined;
        const transport: MountedRenderGuestTransport = {
            send(message) {
                messages.push(message);
                if (message.kind === 'result') reply.resolve(message);
                hostBridge?.handle(message);
            },
            subscribe(listener) { deliver = listener; return () => { deliver = undefined; }; },
        };
        const mountedRender = connectMountedDesignRender({ context: { [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: transport },
            document, requesterAccountId: 'designer', signal: lifetime.signal });
        const image = createDesignPackageAssetV1('image/png', Uint8Array.of(1));
        const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50));
        const work = createPricingWork();
        work.assets = [image.assetId, font.assetId];
        work.parameters = [{ key: 'headline', label: 'Headline', kind: 'text' }];
        const frame = work.frames['pricing-page']!;
        frame.layerTree = importDesignHtml('<img alt="Retained fixture" style="font-family: FixtureSerif" data-design-param="headline">');
        const nodeId = frame.layerTree.roots[0]!;
        const layer = frame.layerTree.nodes[nodeId];
        if (layer?.kind !== 'element') throw new Error('Expected the imported image layer');
        layer.assetId = image.assetId;
        const media = decodeDesignPackageV1(encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image, font],
            fontFaces: [{ assetId: font.assetId, family: 'FixtureSerif' }] }));
        const executeAction = vi.fn(async (id: string) => id === 'discussion.list' ? emptyDiscussions : undefined);
        async function mountAndObserve(openedMedia?: typeof media) {
            await act(async () => {
                detach?.();
                detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
                    opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work,
                        ...(openedMedia ? { media: openedMedia } : {}) },
                    ...(mountedRender ? { mountedRender } : {}), canEdit: true, onStatus() {},
                });
            });
            const ready = messages.at(-1);
            if (ready?.kind !== 'ready') throw new Error('Editor did not publish its committed scene.');
            const target = ready.targets.find(value => value.frameId === frame.frameId && value.viewportId === 'mobile');
            reply = Promise.withResolvers();
            deliver?.({ kind: 'capture', requestId: 'styles', request: { v: 1, requesterAccountId: 'designer', target,
                operation: { kind: 'styles', nodeIds: [nodeId], properties: ['font-family'] } } });
            return reply.promise;
        }
        await expect(mountAndObserve(media)).resolves.toMatchObject({ kind: 'result', response: { status: 'rendered', observation: {
            kind: 'styles', observation: { nodes: [{ nodeId, properties: { 'font-family': 'FixtureSerif' } }] },
        } } });
        expect(observed).toMatchObject({ source: 'data:image/png;base64,AQ==', fonts: expect.arrayContaining(['FixtureSerif']) });
        expect(createUrl).not.toHaveBeenCalled();
        expect(faces.size).toBe(1);
        const ready = messages.find(message => message.kind === 'ready');
        const target = ready?.targets.find(value => value.frameId === frame.frameId && value.viewportId === 'mobile');
        if (!ready || !target) throw new Error('Editor did not publish its committed scene.');
        const handlers = new Map<string, Parameters<HostedMountedRenderScope['register']>[1]>();
        hostBridge = createHostedMountedRenderBridge({
            serverId: 'home',
            scope: {
                accountId: 'designer', machineId: 'machine', serverId: 'home',
                onRetire(cancel) {
                    lifetime.signal.addEventListener('abort', cancel, { once: true });
                    return { dispose: () => lifetime.signal.removeEventListener('abort', cancel) };
                },
                register(method, handler) {
                    handlers.set(method, handler);
                    return () => { handlers.delete(method); };
                },
                watchArtifactAccess(_artifactId, changed) {
                    changed(true);
                    return () => {};
                },
            },
            push(message) { deliver?.(message); },
        });
        expect(hostBridge.handle(ready)).toBe(true);
        const unavailableEffect = async () => { throw new Error('A mounted check uses only the opened Work'); };
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.lint, target, {
            requesterAccountId: 'designer', signal: lifetime.signal,
            open: unavailableEffect, openRepo: unavailableEffect, render: unavailableEffect, persist: unavailableEffect,
            async reverse(request) {
                const handler = handlers.get(mountedRenderMethodV1(request));
                if (!handler) throw new Error('Missing mounted lint receiver');
                return handler(request, lifetime.signal);
            },
        })).resolves.toMatchObject({ placement: 'mounted', issues: expect.arrayContaining([
            expect.objectContaining({ code: 'invalid_parameter_binding', severity: 'warning', frameId: frame.frameId, nodeId }),
        ]) });
        const oldFrameHosts = [...host.querySelectorAll('[data-dce-placement]')];
        await expect(mountAndObserve()).resolves.toMatchObject({ kind: 'result', response: { status: 'unavailable', reason: 'capture_unavailable' } });
        expect(revokeUrl).not.toHaveBeenCalled();
        expect(faces.size).toBe(0);
        expect(oldFrameHosts.every(frameHost => frameHost.shadowRoot?.childElementCount === 0)).toBe(true);
        expect(executeAction.mock.calls.filter(([id]) => id !== 'discussion.list')).toEqual([]);
    });

    it('reopens and exports each saved batch row in its own mode until the person switches modes', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('main');
        document.body.append(host);
        const lifetime = new AbortController();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const frameId = 'card';
        const work = DesignWorkV1Schema.parse({
            v: 1, kind: 'design_work.v1', roots: [frameId],
            nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
            frames: { card: { frameId, frameRevision: 1, viewportId: 'square', styles: {}, stylesheet: '',
                layerTree: importDesignHtml('<p style="color: var(--sc-ink)">Card</p>') } },
            viewports: [{ id: 'square', name: 'Square', width: 400, height: 400 }], assets: [],
            themeModes: [
                { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-ink': '#123456' } },
                { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-ink': '#fedcba' } },
            ],
            parameters: [{ key: 'mode', label: 'Mode', kind: 'mode', defaultModeId: 'light' }],
        });
        const rows = new Map([['template', { header: { kind: work.kind, title: 'Template' }, body: JSON.stringify(work) }]]);
        const context = {
            signal: lifetime.signal, accountScope: { serverId: 'home', accountId: 'designer' },
            services: { actions: { async execute(id: string, value: { artifactId: string; header: { kind: typeof work.kind; title: string }; body: string }) {
                if (id === 'artifact.get') return { artifact: { ...rows.get(value.artifactId), artifactId: value.artifactId, revision } };
                if (id === 'artifact.create') {
                    rows.set('batch', { header: value.header, body: value.body });
                    return { artifactId: 'batch', revision };
                }
                throw new Error(id);
            } } },
        } as unknown as PluginAccountActionContext;
        const ref = { serverId: 'home', artifactId: 'batch' };
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort(); host.remove(); vi.unstubAllGlobals();
        });
        await designActions[DESIGN_ACTION_IDS.templateApply].run({
            ref: { ...ref, artifactId: 'template' }, title: 'Batch',
            rows: [{ title: 'First row', values: { mode: 'light' } }, { title: 'Second row', values: { mode: 'dark' } }],
        }, context);
        const saved = DesignWorkV1Schema.parse(JSON.parse(rows.get('batch')!.body));
        expect(Object.values(saved.frames).map(frame => frame.modeId)).toEqual(['light', 'dark']);
        const executeAction = async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id !== DESIGN_ACTION_IDS.exportCode) throw new Error(id);
            return designExportActions[DESIGN_ACTION_IDS.exportCode].run(value, context);
        };
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', appearance: 'light',
            opened: { artifactId: 'batch', revision, title: 'Batch', work: saved }, canEdit: true, onStatus() {},
        }); });
        const ink = () => host.querySelector('[data-dce-placement]')?.shadowRoot
            ?.querySelector<HTMLElement>('[data-sc-frame]')?.style.getPropertyValue('--sc-ink');
        const click = async (label: string) => {
            const button = [...host.querySelectorAll<HTMLButtonElement>('button')]
                .find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label);
            expect(button, label).toBeDefined();
            await act(async () => button!.click());
        };
        expect(ink()).toBe('#123456');
        const secondPage = [...host.querySelectorAll<HTMLButtonElement>('.dce-pg')]
            .find(button => button.querySelector('.t')?.textContent === 'Second row');
        expect(secondPage).toBeDefined();
        await act(async () => secondPage!.click());
        expect(ink()).toBe('#fedcba');
        await click('Export / Code');
        expect(host.querySelector('pre.dce-code')?.textContent).toContain('#fedcba');
        await click('Light');
        expect(ink()).toBe('#123456');
        expect(host.querySelector('pre.dce-code')?.textContent).toContain('#123456');
    });

    it('observes only the committed Design scene through mode changes and edits, and reports screenshots unavailable', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('CSS', { supports: (name: string) => name === 'color' });
        const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('AppleWebKit/617.1');
        const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
        Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new Set(), { status: 'loaded', addEventListener() {}, removeEventListener() {} }) });
        const host = document.createElement('div');
        document.body.append(host);
        let detach: (() => void) | undefined;
        const lifetime = new AbortController();
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
            else Reflect.deleteProperty(document, 'fonts');
            userAgent.mockRestore();
            vi.unstubAllGlobals();
        });
        const sent: HostedMountedRenderGuestMessageV1[] = [];
        let deliver: ((message: unknown) => void) | undefined;
        const transport: MountedRenderGuestTransport = {
            send: message => { sent.push(message); },
            subscribe(listener) {
                deliver = listener;
                return () => { deliver = undefined; };
            },
        };
        const mountedRender = connectMountedDesignRender({
            context: { [PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY]: transport },
            document, requesterAccountId: 'designer', signal: lifetime.signal,
        });
        const work = createPricingWork();
        const frame = work.frames['pricing-page']!;
        frame.layerTree = importDesignHtml('<div style="color: rgb(1, 2, 3)">Hello</div>'
            + '<svg width="200" height="180"><defs><linearGradient id="wash">'
            + '<stop offset="0" stop-color="white"></stop><stop offset="1" stop-color="black"></stop></linearGradient></defs>'
            + '<text class="white-ink" style="fill:rgb(255,255,255);color:rgb(0,0,0);font-size:16px">White on white</text>'
            + '<rect class="gradient" width="100" height="30" style="fill:url(#wash)"></rect>'
            + '<text class="on-gradient" style="fill:rgb(0,0,0);color:rgb(0,0,0);font-size:16px">Above the gradient</text>'
            + '<rect class="dark-paper" width="100" height="30" style="fill:rgb(0,0,0)"></rect>'
            + '<text class="on-dark" style="fill:rgb(255,255,255);color:rgb(255,255,255);font-size:16px">White on black</text>'
            + '<text class="on-white" style="fill:currentColor;color:rgb(0,0,0);font-size:16px">Black on white</text></svg>');
        const saved = Promise.withResolvers<unknown>();
        const executeAction = vi.fn(async (id: string) => id === 'discussion.list' ? emptyDiscussions : saved.promise);
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened: { artifactId: 'work', revision: { headerVersion: 5, bodyVersion: 7 }, title: 'Pricing', work },
            ...(mountedRender ? { mountedRender } : {}), canEdit: true, onStatus() {},
        }); });
        const ready = sent.at(-1);
        expect(ready?.kind).toBe('ready');
        if (ready?.kind !== 'ready') throw new Error('Editor did not publish its committed scene.');
        const light = ready.targets.find(target => target.frameId === frame.frameId && target.viewportId === 'mobile')!;
        expect(light).toMatchObject({ revision: { headerVersion: 5, bodyVersion: 7 }, frameRevision: frame.frameRevision, modeId: 'light' });
        const request = { v: 1, requesterAccountId: 'designer', target: light,
            operation: { kind: 'styles', nodeIds: frame.layerTree.roots.slice(0, 1), properties: ['color', 'unknown-property'] } };
        deliver?.({ kind: 'capture', requestId: 'styles-light', request });
        await Promise.resolve();
        await Promise.resolve();
        expect(sent.at(-1)).toEqual(ready);
        const observer = document.body.lastElementChild?.firstElementChild?.shadowRoot;
        expect(observer?.querySelectorAll('link')).toHaveLength(2);
        for (const link of observer?.querySelectorAll('link') ?? []) link.dispatchEvent(new Event('load'));
        await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'styles-light', response: {
            status: 'rendered', target: light, engine: 'webkit', viewport: { width: 390, height: 844 },
            observation: { kind: 'styles', observation: {
                nodes: [{ nodeId: frame.layerTree.roots[0], properties: { color: 'rgb(1, 2, 3)' } }],
                missingNodeIds: [], unsupportedProperties: ['unknown-property'],
            } },
        } }));
        const svgBounds: Record<string, DOMRect> = {
            'white-ink': new DOMRect(10, 10, 60, 16),
            gradient: new DOMRect(0, 40, 100, 30),
            'on-gradient': new DOMRect(10, 45, 70, 16),
            'dark-paper': new DOMRect(0, 80, 100, 30),
            'on-dark': new DOMRect(10, 85, 60, 16),
            'on-white': new DOMRect(10, 125, 60, 16),
        };
        // jsdom provides the real rendered tree and CSS declarations, but does not lay out SVG.
        const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.hasAttribute('data-sc-frame') || this.localName === 'svg') return new DOMRect(0, 0, 390, 844);
            return svgBounds[this.getAttribute('class') ?? ''] ?? new DOMRect();
        });
        onTestFinished(() => bounds.mockRestore());
        const report = DesignLintResultV1Schema.parse(await runDesignRenderAction(DESIGN_ACTION_IDS.lint, light, {
            requesterAccountId: 'designer', signal: lifetime.signal,
            open: async () => { throw new Error('Expected the mounted renderer'); },
            openRepo: async () => { throw new Error('Expected an Artifact'); },
            render: async () => { throw new Error('Expected the mounted renderer'); },
            persist: async () => { throw new Error('Checks do not save images'); },
            async reverse(request) {
                deliver?.({ kind: 'capture', requestId: 'geometry-light', request });
                const shadow = document.body.lastElementChild?.firstElementChild?.shadowRoot;
                expect(shadow?.querySelectorAll('link')).toHaveLength(2);
                for (const link of shadow?.querySelectorAll('link') ?? []) link.dispatchEvent(new Event('load'));
                await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'geometry-light' }));
                const result = sent.at(-1);
                if (result?.kind !== 'result') throw new Error('Mounted check did not reply');
                return result.response;
            },
        }));
        bounds.mockRestore();
        const classOf = (nodeId: string) => {
            const node = frame.layerTree.nodes[nodeId];
            return node?.kind === 'element' ? node.attributes.class : undefined;
        };
        expect(report.issues.map(({ nodeId, code }) => [classOf(nodeId), code])).toEqual([
            ['white-ink', 'low_contrast'],
            ['on-gradient', 'contrast_not_checked'],
        ]);

        const beforeModeChange = sent.length;
        await act(async () => host.querySelector<HTMLButtonElement>('[role="radio"][aria-label="Dark"]')!.click());
        expect(sent.slice(beforeModeChange)).toEqual([{ kind: 'ready', targets: ready.targets.map(target => ({ ...target, modeId: 'dark' })) }]);
        deliver?.({ kind: 'capture', requestId: 'stale-light', request });
        expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'stale-light', response: { status: 'unavailable', reason: 'stale_renderer' } });
        deliver?.({ kind: 'capture', requestId: 'image-dark', request: { ...request, target: { ...light, modeId: 'dark' }, operation: { kind: 'screenshot' } } });
        await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ kind: 'result', requestId: 'image-dark',
            response: { status: 'unavailable', reason: 'capture_unavailable' } }));
        expect(executeAction.mock.calls.filter(([id]) => id !== 'discussion.list')).toEqual([]);
        const canvas = host.querySelector(`[data-dce-placement="${frame.frameId}:mobile"]`)!;
        const layer = canvas.shadowRoot!.querySelector<HTMLElement>('[data-sc-layer]')!;
        await act(async () => {
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
            layer.textContent = 'Edited';
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        expect(sent.at(-1)).toEqual({ kind: 'retired' });
        await act(async () => saved.resolve({ revision: { headerVersion: 5, bodyVersion: 8 }, rebased: false, frameRevision: 8 }));
        expect(sent.at(-1)).toMatchObject({ kind: 'ready', targets: expect.arrayContaining([{
            ...light, modeId: 'dark', revision: { headerVersion: 5, bodyVersion: 8 }, frameRevision: 8,
        }]) });
        expect(executeAction.mock.calls.filter(([id]) => id !== 'discussion.list')).toHaveLength(1);
        await act(async () => { detach?.(); detach = undefined; });
        expect(sent.at(-1)).toEqual({ kind: 'retired' });
    });

    it('opens a frozen public preview read-only and outside the live room: no presence, no comments, no edit tools', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const executeAction = vi.fn(async () => emptyDiscussions);
        const watchPresence = vi.fn(async () => ({ dispose() {} }));
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', readOnly: true, frozenPreview: true,
            opened: { artifactId: 'preview', revision: { headerVersion: 1, bodyVersion: 12 }, title: 'Pricing', work: createPricingWork() },
            watchPresence, onStatus() {},
        }); });
        expect(host.querySelector('.dce-frozen')?.textContent).toBe('Public preview · version 12');
        expect([...host.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('Export / Code');
        expect([...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent?.trim())).not.toContain('Code');
        expect(watchPresence).not.toHaveBeenCalled();
        expect(executeAction).not.toHaveBeenCalled();
        expect([...host.querySelectorAll('.dce-tools .tb')].map(tool => tool.getAttribute('aria-label'))).toEqual(['Select', 'Hand']);
        expect(host.querySelector('.dce-addvp')).toBeNull();
    });
});

describe('hosted Studio parity', () => {
    it('recomposes for a phone when the open page narrows, and back when it widens', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const work = createPricingWork();
        let appearance = { phone: false, mode: 'light' as const, sideChatDocked: false };
        const listeners = new Set<() => void>();
        const resize = async (phone: boolean) => {
            appearance = { ...appearance, phone };
            await act(async () => { for (const listener of listeners) listener(); });
        };
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio', onStatus() {},
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work, canEdit: true },
            reopen: async () => undefined as never,
            appearanceSource: { current: () => appearance, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
            executeAction: async () => emptyDiscussions,
        }); });
        expect(host.querySelector('.dce-touch')).toBeNull();
        await resize(true);
        expect(host.querySelector('.dce-touch')).not.toBeNull();
        await resize(false);
        expect(host.querySelector('.dce-touch')).toBeNull();
    });

    it.each([['a mouse', false, null], ['a finger', true, '.dce-touch']] as const)('draws a narrow Session Details pane for %s', async (_pointer, coarse, touch) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        // System boundary: the browser reports the pane's width and its primary pointer.
        vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: coarse && media.includes('coarse'), addEventListener() {}, removeEventListener() {} }));
        vi.stubGlobal('innerWidth', 584);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const appearanceSource = watchDesignAppearance({
            hostApi: { watchContext: async () => ({ dispose() {} }) }, surface: { colorScheme: 'light', theme: {} }, signal: lifetime.signal,
        } as unknown as Parameters<typeof watchDesignAppearance>[0]);
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'details', onStatus() {},
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work: createPricingWork(), canEdit: true },
            reopen: async () => undefined as never, appearanceSource, executeAction: async () => emptyDiscussions,
        }); });
        expect(host.querySelector('.dce-touch') !== null).toBe(touch !== null);
        expect(host.querySelector('.dce-dhead') !== null).toBe(touch === null);
    });

    it('takes the host\u2019s Back from the phone pill and presents the host\u2019s typed refusal when its Machine picker cannot open', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const appearance = { phone: true, mode: 'light' as const, sideChatDocked: false, back: true, machine: { label: 'Studio Mac' }, headerEndInsetPx: 52 };
        const listeners = new Set<() => void>();
        const pageBack = vi.fn(async () => undefined);
        const goHome = vi.fn();
        const refusal = new PluginError({ code: 'unavailable', message: 'The Machine picker is not available.' });
        const openPageMachinePicker = vi.fn(async () => { throw refusal; });
        const presentFailure = vi.fn(async () => 'Choose a Machine from Settings.');
        const onStatus = vi.fn();
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio', onStatus, presentFailure,
            opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work: createPricingWork(), canEdit: true },
            reopen: async () => undefined as never,
            appearanceSource: { current: () => appearance, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
            executeAction: async () => emptyDiscussions,
            hostApi: { openSideChat: async () => undefined, publishCurrentUiContext: async () => undefined,
              watchCurrentUiAction: async () => ({ dispose: async () => undefined }), pageBack, openPageMachinePicker } as never,
            editorOptions: { onBack: goHome },
        }); });
        // The pill header keeps its trailing end clear of the host's phone Side Chat launcher by the room the host asks.
        expect(host.querySelector<HTMLElement>('.dce-touch')!.style.getPropertyValue('--dce-ttop-end')).toBe('52px');
        await act(async () => host.querySelector<HTMLButtonElement>('.dce-ttop button[aria-label="Back"]')!.click());
        expect(pageBack).toHaveBeenCalledOnce();
        expect(goHome).not.toHaveBeenCalled();

        await act(async () => host.querySelector<HTMLButtonElement>('.dce-ttop button[aria-label="More"]')!.click());
        const row = [...host.querySelectorAll<HTMLButtonElement>('button.dce-machine'), ...document.querySelectorAll<HTMLButtonElement>('button.dce-machine')].find(b => b.textContent?.includes('Runs on Studio Mac'));
        await act(async () => { row!.click(); });
        await vi.waitFor(() => expect(onStatus).toHaveBeenCalledWith('Choose a Machine from Settings.'));
        expect(presentFailure).toHaveBeenCalledWith(refusal, expect.anything());
    });

    it.each(['studio', 'touch'] as const)('opens and restores a retained Work revision from %s', async chrome => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const oldWork = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(oldWork, frameId, 'Start a Team');
        const textId = oldWork.frames[frameId]!.layerTree.nodes[layerId]!.children[0]!;
        oldWork.frames[frameId] = { ...oldWork.frames[frameId]!, modeId: 'dark' };
        oldWork.frames.checkout = { ...oldWork.frames.checkout!, modeId: 'light' };
        oldWork.themeModes = oldWork.themeModes.map(mode => ({ ...mode, tokens: { ...mode.tokens, '--sc-history-mode': mode.id } }));
        const work = editDesignWorkLayers(oldWork, frameId, [{ op: 'set_text', nodeId: textId, text: 'Start a Company' }], 2).work;
        work.frames[frameId] = { ...work.frames[frameId]!, modeId: 'light' };
        const revision = { headerVersion: 2, bodyVersion: 2 };
        const oldCode = '<main>Start a Team</main>';
        const newCode = '<main>Start a Company</main>';
        const writeText = vi.fn(async (_text: string) => {});
        vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
        const onImplement = vi.fn(async () => {});
        const ref = { serverId: 'home', artifactId: 'work' };
        const prior = { headerVersion: 2, bodyVersion: 1 };
        let refuseRestore = chrome === 'studio';
        let restored = false;
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'artifact.revisions.list') return { artifactId: 'work', retentionCount: 10,
                historyWriters: [{ bodyVersion: 1, displayName: 'Bob' }],
                revisions: [{ bodyVersion: 2, createdAt: 3, sizeBytes: 123 }, { bodyVersion: 1, createdAt: Date.UTC(2026, 11, 24, 12, 5), sizeBytes: 100 }] };
            if (id === DESIGN_ACTION_IDS.read) return { artifactId: 'work', revision: prior, header: { title: 'Original pricing' }, work: oldWork };
            if (id === DESIGN_ACTION_IDS.restore) {
                if (refuseRestore) throw new PluginError({
                    code: 'version_mismatch',
                    message: 'The Work has changed.',
                    details: { expectedRevision: revision, actualRevision: { ...revision, bodyVersion: 4 } },
                });
                restored = true;
                return { revision: { headerVersion: 2, bodyVersion: 4 } };
            }
            if (id === DESIGN_ACTION_IDS.exportCode) {
                const selected = (value as { revision?: typeof revision }).revision;
                return { code: selected?.bodyVersion === prior.bodyVersion || restored && selected?.bodyVersion === 4 ? oldCode : newCode };
            }
            return emptyDiscussions;
        });
        const opened = { artifactId: 'work', revision, title: 'Pricing', work, canEdit: true };
        const reopen = vi.fn(async () => ({ ...opened, work: restored ? oldWork : work, revision: { headerVersion: 2, bodyVersion: 4 } }));
        const openWorkShare = vi.fn(async () => undefined);
        const onStatus = vi.fn();
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome, opened, reopen,
            openWorkShare, onStatus, onImplement, editorOptions: { initialSelection: { frameId, layerId } },
        }); });
        const button = (label: string, parent: ParentNode = host) => [...parent.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
        const exportDialog = () => host.querySelector('[role=dialog][aria-label=Export]')!;
        const expectCode = (code: string, bodyVersion: number) => {
            expect(exportDialog().querySelector('pre')?.textContent).toBe(code);
            expect(exportDialog().querySelector('[aria-label="Code facts"]')?.textContent).toContain(`version ${bodyVersion}`);
        };
        const showExport = () => act(async () => button('Export / Code').click());
        if (chrome === 'touch') {
            const more = () => button('More', host.querySelector('[aria-label=Selection]')!);
            await act(async () => more().click());
            const menu = () => host.querySelector('[role=dialog][aria-label=More]')!;
            await act(async () => button('Share', menu()).click());
            expect(openWorkShare).toHaveBeenCalledOnce();
            await act(async () => more().click());
            await act(async () => button('Export / Code', menu()).click());
            expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.exportCode, expect.objectContaining({ ref }), expect.anything());
            expectCode(newCode, 2);
            await act(async () => button('Close', exportDialog()).click());
            await act(async () => more().click());
            await act(async () => button('Version history', menu()).click());
        } else {
            await act(async () => button('Pricing: rename or link to a Project').click());
            await act(async () => button('Version history').click());
        }
        expect(executeAction).toHaveBeenCalledWith('artifact.revisions.list', { artifactId: 'work', projection: 'headers' }, expect.anything());
        let history = host.querySelector('[role=dialog][aria-label=History]')!;
        // On a desk the versions stand in the Inspector's rail and the open one is handled over the canvas.
        if (chrome === 'studio') expect(history.closest('.dce-rail.r')).not.toBeNull();
        const version1 = () => history.querySelector<HTMLButtonElement>('button[data-version="1"]')!;
        expect(version1().querySelector('time')?.dateTime).toBe('2026-12-24T12:05:00.000Z');
        // The list knows whose Account saved it; only opening it says whether an Agent did.
        expect(version1().textContent).toContain('Bob');
        expect(version1().textContent).not.toContain('Saved by');
        await act(async () => version1().click());
        expect(version1().textContent).toContain('Saved by Bob');
        expect(version1().getAttribute('aria-checked')).toBe('true');
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.read, { ref, revision: prior }, expect.anything());
        const canvas = host.querySelector('[aria-label="Design canvas"]')!;
        const retainedCanvas = () => canvas.querySelector('[aria-label="Historical version 1"]');
        const previews = [...retainedCanvas()!.querySelectorAll('.dpc-host')].map(placement => placement.shadowRoot!);
        expect(previews[0]?.textContent).toContain('Start a Team');
        const shownMode = (preview?: ShadowRoot | null) => preview?.querySelector<HTMLElement>('[style*="--sc-history-mode"]')
            ?.style.getPropertyValue('--sc-history-mode').trim();
        expect(previews.map(shownMode)).toEqual(['dark', 'light']);
        expect(history.querySelector('.dpc-preview')).toBeNull();
        if (chrome === 'studio') {
            await showExport();
            expectCode(oldCode, 1);
            expect(executeAction).toHaveBeenLastCalledWith(DESIGN_ACTION_IDS.exportCode,
                expect.objectContaining({ revision: prior, modeId: 'dark' }), expect.anything());
            await act(async () => button('Copy', exportDialog()).click());
            expect(writeText).toHaveBeenLastCalledWith(oldCode);
            const format = (name: string) => [...exportDialog().querySelectorAll<HTMLButtonElement>('button')]
                .find(({ textContent }) => textContent?.startsWith(name))!;
            await act(async () => format('Image').click());
            expect(exportDialog().textContent).toContain('Version 1');
            expect(exportDialog().textContent).not.toContain('Current version');
            await act(async () => format('Code').click());
            await act(async () => button('Build this', exportDialog()).click());
            expect(onImplement).toHaveBeenLastCalledWith(expect.objectContaining({ revision: prior, work: oldWork }), frameId);
            expect(retainedCanvas()).not.toBeNull();
        }
        await act(async () => (chrome === 'studio' ? button('Back to current', retainedCanvas()!) : button('Current', history)).click());
        expect(retainedCanvas()).toBeNull();
        const currentCanvas = host.querySelector('[data-dce-placement]')?.shadowRoot;
        expect(currentCanvas?.textContent).toContain('Start a Company');
        expect(shownMode(currentCanvas)).toBe('light');
        if (chrome === 'studio') {
            await showExport();
            expectCode(newCode, 2);
            await showExport();
            await act(async () => version1().click());
            await act(async () => button('Close History').click());
            expect(retainedCanvas()).toBeNull();
            await showExport();
            expectCode(newCode, 2);
            await showExport();
            await act(async () => button('Pricing: rename or link to a Project').click());
            await act(async () => button('Version history').click());
            history = host.querySelector('[role=dialog][aria-label=History]')!;
        }
        await act(async () => version1().click());
        await act(async () => button('Restore this version', chrome === 'studio' ? retainedCanvas()! : history).click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.restore,
            { ref, expectedRevision: revision, bodyVersion: 1 }, expect.anything());
        if (refuseRestore) {
            expect(host.querySelector('[role=dialog][aria-label=History]')).toBe(history);
            expect(history.querySelector('[role=alert]')?.textContent).toContain('Nothing was overwritten.');
            expect(retainedCanvas()).not.toBeNull();
            expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.restore)).toHaveLength(1);
            refuseRestore = false;
            await act(async () => button('Retry restore', history).click());
            expect(executeAction).toHaveBeenLastCalledWith(DESIGN_ACTION_IDS.restore,
                { ref, expectedRevision: { ...revision, bodyVersion: 4 }, bodyVersion: 1 }, expect.anything());
        }
        expect(reopen).toHaveBeenCalledTimes(chrome === 'studio' ? 2 : 1);
        expect(host.querySelector('[role=dialog][aria-label=History]')).toBeNull();
        if (chrome === 'studio') {
            await showExport();
            expectCode(oldCode, 4);
        }
    });

    it.each([['Bob', 'Saved by agent session for Bob'], [null, 'Saved by agent session']])(
        'says an opened version was saved by an Agent, and for whom (%s)', async (displayName, label) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        const lifetime = new AbortController();
        const work = createPricingWork();
        const opened = { artifactId: 'work', revision: { headerVersion: 2, bodyVersion: 3 }, title: 'Pricing', work, canEdit: true };
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio', opened, onStatus() {},
            executeAction: async id => id === 'artifact.revisions.list' ? { artifactId: 'work', retentionCount: 10,
                historyWriters: [{ bodyVersion: 1, displayName }],
                revisions: [{ bodyVersion: 1, createdAt: 1, sizeBytes: 100 }] } : emptyDiscussions,
            reopen: async () => opened,
            readHistoricalWork: async revision => ({ ...opened, revision, savedBy: { kind: 'agent', accountId: 'writer' } }),
        }); });
        const press = (name: string, scope: string) => act(async () => [...host.querySelectorAll<HTMLButtonElement>(`${scope} button`)]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name)!.click());
        await press('Pricing: rename or link to a Project', '.dce-band');
        await press('Version history', '.dce-workmenu');
        const version = () => host.querySelector<HTMLButtonElement>('[aria-label=History] button[data-version="1"]')!;
        await act(async () => version().click());
        expect(version().querySelector('.x > span')?.textContent).toBe(label);
    });

    it('opens a private Session draft for anchored feedback outside a Session', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const receivedDrafts: string[] = [];
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        const { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema } = await import('@happier-dev/plugin-sdk/sessions');
        await act(async () => {
            detach = mountDesignEditor({
                element: host, signal: lifetime.signal, serverId: 'home', chrome: 'touch',
                opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work },
                onStatus() {},
                hostApi: {
                    openSideChat: async () => {},
                    publishCurrentUiContext() {},
                    watchCurrentUiAction: async () => ({ dispose() {} }),
                },
                editorOptions: { initialSelection: { frameId, layerId } },
                async executeAction(id, value) {
                    if (id === 'discussion.list') return emptyDiscussions;
                    if (id !== SESSION_INPUT_HANDOFF_ACTION_ID_V1) throw new Error(`Unexpected action: ${id}`);
                    return runSessionInputHandoffV1(SessionInputHandoffInputV1Schema.parse(value), {
                        async send() { throw new Error('Standalone feedback opens an editable draft.'); },
                        async author(_seed, input) {
                            receivedDrafts.push(input.text ?? '');
                            return { ok: true, result: { kind: 'opened', draftId: 'feedback-draft', destination: 'newSession' } };
                        },
                    });
                },
            });
        });
        const ask = [...host.querySelectorAll<HTMLButtonElement>('[aria-label=Selection] button')]
            .find(item => item.textContent?.trim() === 'Ask agent')!;
        await act(async () => ask.click());
        const thread = host.querySelector('[aria-label="Comment thread"]')!;
        const input = thread.querySelector('textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Raise contrast.');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
        expect(receivedDrafts).toEqual([expect.stringContaining('Feedback on "Pricing", Start a Team: Raise contrast.')]);
        const acknowledgement = host.querySelector('[aria-label="Comment thread"] .tell[role=status]');
        expect(acknowledgement?.className).toBe('tell done');
    });

    it.each(['shared', 'shared-blocked', 'shared-saving', 'shared-deleted', 'private-plain', 'private-e2ee'] as const)('handles mounted phone feedback (%s)', async flow => {
        const saveBlocked = flow === 'shared-blocked';
        const layerDeleted = flow === 'shared-deleted';
        const savePending = flow === 'shared-saving' || layerDeleted;
        const pending = Promise.withResolvers<void>();
        const hasThread = flow === 'shared' || saveBlocked || savePending;
        const storageMode = flow === 'private-plain' ? 'plain' : 'e2ee';
        const onStatus = vi.fn();
        const modeMismatch = (phase: 'discussion.create' | 'discussion.reply') => new PluginError({
            code: 'discussion_encryption_mode_mismatch', failureCause: {
                phase, errorClass: 'Error', errorCode: 'discussion_encryption_mode_mismatch', httpStatus: 400,
            },
        });
        let createAttempt = 0;
        let delayedStickerReceipt: Promise<void> | undefined;
        const postedComments = new Map<string, { id: string; input: unknown }>();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        // The native Artifact opener supplies the linked Project from its header.
        const projectKey = 'session-design-project';
        const frameId = 'pricing-page';
        const nodeId = layerIdByName(work, frameId, 'Start a Team');
        const revision = { headerVersion: 1, bodyVersion: 2 };
        const nextRevision = { ...revision, bodyVersion: revision.bodyVersion + 1 };
        let openedRevision = revision;
        const ref = { serverId: 'home', artifactId: 'work' };
        const discussionId = 'thread';
        const publishCurrentUiContext = vi.fn<NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['publishCurrentUiContext']>>();
        const sticker = { kind: 'pack_asset' as const, packId: 'party', assetId: 'ship', version: '1', label: 'Ship it' };
        let replyAttempt = 0;
        const replyRefusal = new PluginError({ code: 'forbidden', message: 'You cannot reply to this discussion.' });
        const deviceDrafts = new Map<string, JsonValue>();
        const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
            const current = deviceDrafts.get(request.key) ?? null;
            if (request.operation === 'read') return { status: 'ready' as const, value: current };
            if (request.operation === 'update') deviceDrafts.set(request.key, { ...(current ?? request.initial) as Record<string, JsonValue>, ...request.set });
            if (request.operation === 'remove') deviceDrafts.delete(request.key);
            return { status: 'ready' as const, value: null };
        };
        let handoffAttempts = 0;
        const receivingSession = { serverId: 'home', sessionId: 'design-session' };
        const privateNotes: string[] = [];
        const sharedComments: unknown[] = [];
        const openSideChat = vi.fn(async () => {});
        const parentMessageRef = { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: 'root' };
        const target = { v: 1, ref, baseRevision: revision, frameId, nodeId, frameRevision: work.frames[frameId]!.frameRevision };
        const firstMessage = {
            id: 'root', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: 'designer', accountActor: null,
            producerV1: null, mentionedAccountIds: [], messageRef: parentMessageRef,
            content: { kind: 'canvas_node_comment', node: target, content: { v: 1, parts: [{ t: 'text', text: 'Raise contrast.' }] } },
        };
        const discussion = {
            id: discussionId, ownerAccountId: 'designer', encryptionMode: 'plain', title: 'Design comments',
            anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, messageSeq: 1, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
            recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            latestMessage: { id: 'root', seq: 1, localId: null, authorAccountId: 'designer', accountActor: null, producerV1: null, createdAt: 1 },
        };
        const storedReplies = new Map<string, { firstMessage: typeof firstMessage; messageSeq: number; input: unknown }>();
        let storeReply = false;
        const secondDiscussionId = 'another-design-thread';
        const secondTarget = { ...target, nodeId: layerIdByName(work, frameId, 'Hero') };
        const secondMessage = { ...firstMessage, id: 'another-root', discussionId: secondDiscussionId,
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: secondDiscussionId }, messageId: 'another-root' },
            content: { ...firstMessage.content, node: secondTarget, content: { v: 1, parts: [{ t: 'text', text: 'A different layer decision.' }] } } };
        const executeAction = vi.fn(async (id: string, _input: unknown) => {
            if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
                if (handoffAttempts++ === 0) return { kind: 'cancelled' };
                const { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema } = await import('@happier-dev/plugin-sdk/sessions');
                return runSessionInputHandoffV1(SessionInputHandoffInputV1Schema.parse(_input), { async send({ input }) {
                    privateNotes.push(input.text ?? '');
                    return { ok: true, result: { status: 'accepted', localId: 'feedback-local' } };
                } }, { resolvedSession: receivingSession });
            }
            if (id === DESIGN_ACTION_IDS.edit && savePending) {
                await pending.promise;
                const edit = DesignLayerEditBatchV1Schema.parse((_input as { operations: unknown }).operations);
                const applied = editDesignWorkLayers(work, frameId, edit, nextRevision.bodyVersion);
                return { revision: nextRevision, frameRevision: applied.work.frames[frameId]!.frameRevision,
                    rebased: false, result: { inverse: applied.inverse } };
            }
            if (id === DESIGN_ACTION_IDS.edit && saveBlocked) throw new PluginError({ code: 'network_error', message: 'Home unavailable.' });
            if (id === 'discussion.create') {
                const attempt = createAttempt++;
                if (attempt === 0) throw modeMismatch(id);
                const written = DiscussionCreateInputV1Schema.parse(_input);
                const localId = written.creationLocalId;
                if (!localId) throw new Error('Expected the mounted composer to send a retry ID.');
                const stored = postedComments.get(localId);
                if (stored) expect(written).toEqual(stored.input);
                const postedId = stored?.id ?? `posted-${postedComments.size + 1}`;
                if (!stored) {
                    postedComments.set(localId, { id: postedId, input: written });
                    sharedComments.push(written.firstMessage.content);
                }
                if (attempt === 1) throw new PluginError({ code: 'action_outcome_unknown', message: 'The stored comment response was lost.' });
                if (delayedStickerReceipt) await delayedStickerReceipt;
                return { v: 1, serverId: 'home', discussion: { ...discussion, id: postedId, anchor: written.anchor },
                    firstMessage: { ...firstMessage, discussionId: postedId, messageRef: { ...parentMessageRef,
                        discussion: { serverId: 'home', discussionId: postedId } }, content: written.firstMessage.content } };
            }
            if (id === 'discussion.list') return hasThread
                ? { ...emptyDiscussions, discussions: [{ ...discussion, firstMessage }, { ...discussion, id: secondDiscussionId,
                    firstMessage: secondMessage, latestMessage: { ...discussion.latestMessage, id: secondMessage.id } }] } : emptyDiscussions;
            if (id === 'discussion.read' && _input && typeof _input === 'object' && 'discussionId' in _input && _input.discussionId === secondDiscussionId)
                return { v: 1, serverId: 'home', discussionId: secondDiscussionId, messages: [secondMessage], hasMoreOlder: false, messageSeq: 1, incomplete: false };
            if (id === 'discussion.read') return { v: 1, serverId: 'home', discussionId, messages: [firstMessage],
                hasMoreOlder: false, messageSeq: 1, incomplete: false };
            if (id === 'discussion.reply') {
                if (storeReply) {
                    const written = DiscussionReplyInputV1Schema.parse(_input);
                    if (!written.localId) throw new Error('Expected the mounted composer to send a retry ID.');
                    const stored = storedReplies.get(written.localId);
                    if (stored) {
                        expect(written).toEqual(stored.input);
                        return { v: 1, serverId: 'home', message: stored.firstMessage, messageSeq: stored.messageSeq };
                    }
                    const id = `reply-${storedReplies.size + 1}`;
                    storedReplies.set(written.localId, { firstMessage: { ...firstMessage, id,
                        localId: written.localId, seq: 2, messageRef: { ...parentMessageRef, messageId: id } }, messageSeq: 2, input: written });
                    throw new PluginError({ code: 'action_outcome_unknown', message: 'The stored reply response was lost.' });
                }
                replyAttempt++;
                if (replyAttempt === 1) throw modeMismatch(id);
                if (replyAttempt === 2) return { kind: 'approval_request_created', artifactId: 'pending-native-reply', actionId: id };
                if (replyAttempt === 3) throw new PluginError({ code: 'network_error', message: 'The posted reply response was lost.' });
                throw replyRefusal;
            }
            throw new Error(id);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        const mount = () => act(async () => { detach = mountDesignEditor({ element: host, executeAction, signal: lifetime.signal,
            serverId: 'home', sessionId: 'design-session', chrome: 'touch', ...(saveBlocked || savePending ? { canEdit: true } : {}), opened: { artifactId: 'work', revision: openedRevision, title: 'Pricing', work, projectKey, storageMode },
            hostApi: { openSideChat, publishCurrentUiContext, deviceState },
            expressionHost: { openExpressionPicker: async () => delayedStickerReceipt ? { kind: 'compose', delivery: 'send', choice: sticker } : sticker },
            editorOptions: { initialSelection: { frameId, layerId: nodeId } }, onStatus,
        }); });
        await mount();
        expect(publishCurrentUiContext.mock.lastCall?.[0]?.detail?.projectKey).toBe(projectKey);
        const ask = (parent: Element) => [...parent.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Ask agent')!;
        await act(async () => ask(host.querySelector('[aria-label=Selection]')!).click());
        const thread = host.querySelector('[aria-label="Comment thread"]')!;
        const postComment = (parent: Element) => act(async () => {
            [...parent.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Post comment')!.click();
        });
        if (hasThread) expect(thread?.textContent).toContain('Raise contrast.');
        {
            const field = thread.querySelector<HTMLTextAreaElement>('textarea')!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Raise contrast.');
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        if (hasThread) {
            await chooseAudience(thread, 'comment');
            await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Add expression"]')!.click());
            await postComment(thread);
            expect(executeAction).toHaveBeenCalledWith('discussion.reply', expect.objectContaining({ discussionId,
                replyTarget: { kind: 'message', messageId: 'root' } }), expect.anything());
            expect(thread.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Raise contrast.');
            expect(onStatus).toHaveBeenLastCalledWith('This item is encrypted now. Start a new comment here; your text is kept.');
            await postComment(thread);
            await postComment(thread);
            await postComment(thread);
            expect(onStatus).toHaveBeenLastCalledWith('You cannot reply to this discussion.');
            const retries = executeAction.mock.calls.filter(([id]) => id === 'discussion.reply');
            expect(retries).toHaveLength(4);
            const firstPrepared = DiscussionReplyInputV1Schema.parse(retries[0]![1]);
            expect(firstPrepared.mentionedSessionIds ?? []).toEqual([]);
            expect(firstPrepared.content).toMatchObject({ kind: 'canvas_node_comment', content: { v: 1, parts: [
                { t: 'text', text: 'Raise contrast. ' }, { t: 'expression', attachment: { value: sticker } },
            ] } });
            for (const [, request] of retries) expect(DiscussionReplyInputV1Schema.parse(request)).toEqual(firstPrepared);
            const field = thread.querySelector<HTMLTextAreaElement>('textarea')!;
            for (const text of ['Lower the contrast.', 'Raise contrast.']) await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await postComment(thread);
            const edited = executeAction.mock.calls.filter(([id]) => id === 'discussion.reply')[4]![1];
            expect(DiscussionReplyInputV1Schema.parse(edited).localId).not.toBe(DiscussionReplyInputV1Schema.parse(retries[0]![1]).localId);
        }
        await chooseAudience(thread, 'agent');
        const field = thread.querySelector<HTMLTextAreaElement>('textarea')!;
        const typeFeedback = async (value: string) => {
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        };
        const attempts = (id: string) => executeAction.mock.calls.filter(([actionId]) => actionId === id);
        if (hasThread) {
            if (saveBlocked || savePending) {
                await act(async () => host.querySelector('.dce')!.dispatchEvent(new KeyboardEvent('keydown', {
                    key: layerDeleted ? 'Delete' : 'd', ctrlKey: !layerDeleted, bubbles: true, cancelable: true,
                })));
                expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.edit, expect.anything(), expect.anything());
            }
            await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
            expect(field.value).toBe('Raise contrast.');
            if (savePending) {
                expect(openSideChat).not.toHaveBeenCalled();
                await act(async () => pending.resolve());
            }
            if (saveBlocked) {
                expect(openSideChat).not.toHaveBeenCalled();
                expect(thread.querySelector('.tell[role=alert]')?.textContent).toContain('Your note is kept.');
                expect(thread.querySelector('.tell[role=status]')).toBeNull();
                return;
            }
            expect(openSideChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                kind: 'seed', seed: expect.objectContaining({ prompt: 'Raise contrast.', currentUiContext: expect.objectContaining({
                    entity: expect.objectContaining({ reference: ref }),
                    detail: expect.objectContaining({ parentMessageRef, projectKey, ...(savePending ? {
                        expectedRevision: nextRevision,
                        ...(!layerDeleted ? { target: expect.objectContaining({ baseRevision: nextRevision, frameId, nodeId }) } : {}),
                    } : {}) }),
                }) }),
            }));
            if (layerDeleted) {
                expect(openSideChat.mock.calls[0]?.[0]).not.toHaveProperty('seed.currentUiContext.detail.target');
                expect(attempts(SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(0);
                return;
            }
            expect(attempts(SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(0);
            expect(attempts('discussion.create')).toHaveLength(0);
            expect(attempts('discussion.reply')).toHaveLength(5);
        } else {
        await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
        expect(field.value).toBe('Raise contrast.');
        expect(executeAction).toHaveBeenLastCalledWith(SESSION_INPUT_HANDOFF_ACTION_ID_V1, expect.objectContaining({
            sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId: 'design-session' }] } },
            delivery: 'send',
            input: expect.objectContaining({ text: expect.stringMatching(/^Feedback on .+Raise contrast\.$/u) }),
        }), expect.anything());
        await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
        expect(field.value).toBe('Raise contrast.');
        expect(attempts(SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(2);
        expect(attempts('discussion.create')).toHaveLength(0);
        expect(privateNotes).toEqual([expect.stringContaining('Raise contrast.')]);
        expect(sharedComments).toEqual([]);

        expect(attempts('discussion.reply')).toHaveLength(hasThread ? 5 : 0);
        expect(openSideChat).not.toHaveBeenCalled();
            await chooseAudience(thread, 'comment');
            await typeFeedback('This can be shared.');
            await postComment(thread);
            expect(attempts('discussion.create')).toHaveLength(1);
            expect(DiscussionCreateInputV1Schema.parse(attempts('discussion.create')[0]![1]).expectedItemEncryptionMode).toBe(storageMode);
            expect(onStatus).toHaveBeenLastCalledWith('This item’s encryption changed. Reopen it and start a new comment; your text is kept.');
            expect(thread.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('This can be shared.');
            await postComment(thread);
            expect(attempts('discussion.create')).toHaveLength(2);
            expect(onStatus).toHaveBeenLastCalledWith('Posting wasn’t confirmed. Press “Post comment” again. Your message won’t be posted twice.');
            await act(async () => detach?.());
            openedRevision = nextRevision;
            await mount();
            await act(async () => ask(host.querySelector('[aria-label=Selection]')!).click());
            const reopened = host.querySelector('[aria-label="Comment thread"]')!;
            expect(reopened.querySelector('textarea')?.value).toBe('This can be shared.');
            await postComment(reopened);
            expect(postedComments.size).toBe(1);
            expect(attempts('discussion.create')).toHaveLength(3);
            expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Comment thread"] textarea')?.value ?? '').toBe('');
            expect(sharedComments).toEqual([expect.objectContaining({ kind: 'canvas_node_comment', node: expect.objectContaining(target),
                content: { v: 1, parts: [{ t: 'text', text: 'This can be shared.' }] } })]);
            expect(privateNotes).toEqual([expect.stringContaining('Raise contrast.')]);
            expect(attempts(SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(2);

            const openComposer = () => act(async () => ask(host.querySelector('[aria-label=Selection]')!).click());
            await act(async () => detach?.());
            await mount();
            await openComposer();
            const pending = host.querySelector('[aria-label="Comment thread"]')!;
            await chooseAudience(pending, 'comment');
            const pendingNote = pending.querySelector('textarea')!;
            const noteForLater = 'Keep this layer note for later.';
            const receipt = Promise.withResolvers<void>();
            delayedStickerReceipt = receipt.promise;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(pendingNote, noteForLater);
                pendingNote.dispatchEvent(new Event('input', { bubbles: true }));
                pending.querySelector<HTMLButtonElement>('[aria-label="Add expression"]')!.click();
            });
            expect(sharedComments.at(-1)).toMatchObject({
                kind: 'canvas_node_comment', content: { v: 1, parts: [{ t: 'expression', attachment: { value: sticker } }] },
            });
            await act(async () => detach?.());
            await act(async () => receipt.resolve());
            await mount();
            await openComposer();
            const restored = host.querySelector('[aria-label="Comment thread"]')!;
            await chooseAudience(restored, 'comment');
            expect(restored.querySelector('textarea')?.value).toBe(noteForLater);
            expect(restored.querySelector('[aria-label="Attached expressions"]')).toBeNull();
        }
        if (hasThread) {
            // Retry next on another real layer/thread, so a stale target or parent cannot pass.
            const typeDraft = async (container: Element) => {
                const field = container.querySelector<HTMLTextAreaElement>('textarea')!;
                await act(async () => {
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Raise contrast.');
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                });
            };
            const current = host.querySelector('[aria-label="Comment thread"]')!;
            await chooseAudience(current, 'comment');
            await typeDraft(current);
            storeReply = true;
            await postComment(current);
            storeReply = false;
            expect(onStatus).toHaveBeenLastCalledWith('Posting wasn’t confirmed. Press “Post comment” again. Your message won’t be posted twice.');
            const previous = DiscussionReplyInputV1Schema.parse(executeAction.mock.calls.filter(([id]) => id === 'discussion.reply').at(-1)![1]);
            await act(async () => current.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
            const nextPin = [...host.querySelectorAll<HTMLButtonElement>('.dce-pin')]
                .find(button => button.getAttribute('aria-label')?.endsWith(' › Hero'));
            expect(nextPin, 'The other layer has its own comment pin').toBeDefined();
            await act(async () => nextPin!.click());
            const next = host.querySelector('[aria-label="Comment thread"]')!;
            expect(next.textContent).toContain('A different layer decision.');
            await chooseAudience(next, 'comment');
            await typeDraft(next);
            await postComment(next);
            const changed = DiscussionReplyInputV1Schema.parse(executeAction.mock.calls.filter(([id]) => id === 'discussion.reply').at(-1)![1]);
            expect(changed).toMatchObject({ discussionId: secondDiscussionId, replyTarget: { kind: 'message', messageId: secondMessage.id },
                content: { kind: 'canvas_node_comment', node: { nodeId: secondTarget.nodeId } } });
            expect(changed.localId).not.toBe(previous.localId);
            await act(async () => next.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
            await act(async () => detach?.());
            openedRevision = nextRevision;
            await mount();
            const firstPin = [...host.querySelectorAll<HTMLButtonElement>('.dce-pin')]
                .find(button => button.getAttribute('aria-label')?.endsWith(' › Start a Team'))!;
            await act(async () => firstPin.click());
            const returned = host.querySelector('[aria-label="Comment thread"]')!;
            await chooseAudience(returned, 'comment');
            const returnedDraft = returned.querySelector<HTMLTextAreaElement>('textarea')!;
            expect(returnedDraft.value).toBe('Raise contrast.');
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(returnedDraft, 'Raise contrast. ');
                returnedDraft.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(returnedDraft.value).toBe('Raise contrast. ');
            storeReply = true;
            await postComment(returned);
            const retried = DiscussionReplyInputV1Schema.parse(executeAction.mock.calls.filter(([id]) => id === 'discussion.reply').at(-1)![1]);
            expect(storedReplies.size).toBe(1);
            expect(retried).toEqual(previous);
            expect(returned.querySelector('textarea')?.value ?? '').toBe('');
        }

    });
});

describe('Studio tools on a brand-new Work', () => {
    /** A blank `Untitled design` (no pages, frames or viewports) behind scene Actions that write a head the editor reopens. */
    async function mountBlank(extra: Partial<Parameters<typeof mountDesignEditor>[0]> = {}) {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const pricing = createPricingWork();
        const blank = { ...pricing, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [] } as typeof pricing;
        let head = { revision: { headerVersion: 1, bodyVersion: 1 }, work: extra.opened?.work ?? blank };
        const calls: Array<[string, Record<string, unknown>]> = [];
        const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read) return { artifactId: 'work', revision: head.revision, header: { title: 'Untitled design' }, work: head.work };
            calls.push([id, input]);
            const bodyVersion = head.revision.bodyVersion + 1;
            if (id === DESIGN_ACTION_IDS.viewports) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, viewports: input.viewports as typeof pricing.viewports } };
            if (id === DESIGN_ACTION_IDS.modes) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, themeModes: input.themeModes as typeof pricing.themeModes } };
            if (id === DESIGN_ACTION_IDS.pages) head = { revision: { headerVersion: 1, bodyVersion },
                work: { ...head.work, roots: input.roots as string[], nodes: input.nodes as typeof pricing.nodes } };
            if (id === DESIGN_ACTION_IDS.frame) {
                const frame = input.frame as typeof pricing.frames[string];
                const parent = head.work.nodes[input.parentId as string]!;
                head = { revision: { headerVersion: 1, bodyVersion }, work: { ...head.work,
                    nodes: { ...head.work.nodes, [input.parentId as string]: { ...parent, children: [...parent.children, frame.frameId] },
                        [frame.frameId]: { kind: 'frame', title: input.title as string, children: [] } },
                    frames: { ...head.work.frames, [frame.frameId]: { ...frame, frameRevision: bodyVersion } } } };
            }
            return { revision: head.revision };
        });
        const opened = { artifactId: 'work', revision: head.revision, title: 'Untitled design', work: blank, canEdit: true };
        const reopen = vi.fn(async () => ({ ...opened, revision: head.revision, work: head.work }));
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            opened, reopen, onStatus: message => { host.dataset.status = message; }, ...extra,
        }); });
        const settle = () => act(async () => { for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        const button = (label: string) => [...host.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
        const pressCanvas = () => {
            const canvas = host.querySelector('.dce-canvas')!;
            for (const type of ['pointerdown', 'pointerup'] as const) {
                const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: 300, clientY: 300, button: 0 });
                Object.defineProperty(event, 'pointerId', { value: 1 });
                canvas.dispatchEvent(event);
            }
        };
        const tool = () => host.querySelector('.dce-tools .tb[aria-pressed=true]')?.getAttribute('aria-label');
        return { host, calls, executeAction, reopen, settle, button, pressCanvas, tool, head: () => head };
    }

    it('seeds the observed Work revision without inventing a Project for an unlinked Work', async () => {
        const openSideChat = vi.fn(async (_input: unknown) => {});
        const studio = await mountBlank({ hostApi: { openSideChat, publishCurrentUiContext() {} } });
        await act(async () => studio.button('Edit with an agent').click());
        expect(openSideChat).toHaveBeenCalledOnce();
        expect(openSideChat.mock.calls[0]?.[0]).toMatchObject({ kind: 'seed', seed: {
            currentUiContext: { entity: { kind: 'design-work' } },
        } });
        expect(openSideChat.mock.calls[0]?.[0]).toHaveProperty('seed.currentUiContext.detail.expectedRevision', studio.head().revision);
        expect(openSideChat.mock.calls[0]?.[0]).not.toHaveProperty('seed.currentUiContext.detail.projectKey');
        // Without the Action's name an Agent made a second design and left the open one empty.
        expect(openSideChat.mock.calls[0]?.[0]).toHaveProperty('seed.currentUiContext.detail.guidance',
            expect.stringContaining(designActionName(DESIGN_ACTION_IDS.edit)));
    });

    it('shows a change somebody else saved while the Work is open, and reads nothing again for its own', async () => {
        let publish: ((revision: { headerVersion: number; bodyVersion: number }) => void) | undefined;
        const studio = await mountBlank({ watchRevision: async (_artifactId, listener) => { publish = listener; return { dispose() {} }; } });
        const opened = studio.reopen.mock.calls.length;
        // An Agent, another device or a co-worker saves a page through the Action, not through this editor.
        await studio.executeAction(DESIGN_ACTION_IDS.pages, { roots: ['page'], nodes: { page: { kind: 'screen', title: 'Autumn sale', children: [] } } });
        expect(studio.host.textContent).not.toContain('Autumn sale');
        await act(async () => publish?.(studio.head().revision));
        await studio.settle();
        expect(studio.host.textContent).toContain('Autumn sale');
        expect(studio.reopen).toHaveBeenCalledTimes(opened + 1);
        await act(async () => publish?.(studio.head().revision));
        await studio.settle();
        expect(studio.reopen).toHaveBeenCalledTimes(opened + 1);
    });

    it.each(['artifact', 'repo'] as const)('seeds an exact %s selection attachment when Studio reopens Side Chat', async kind => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const revision = { headerVersion: 3, bodyVersion: 7 };
        const ref = { kind: 'repo', machineId: 'desk', workspaceId: 'website', path: '.happier/designs/pricing/work.json' } as const;
        const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: { 'frames/pricing.html': 'b'.repeat(64) } };
        const openSideChat = vi.fn(async (_input: OpenSideChatRequest) => {});
        const studio = await mountBlank({
            opened: kind === 'repo'
                ? { ref, repoSaveBasis, title: 'Pricing', work, canEdit: true, diagnostics: [],
                    breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] } }
                : { artifactId: 'selected-work', revision, title: 'Pricing', work, canEdit: true },
            editorOptions: { initialSelection: { frameId, layerId } },
            hostApi: { openSideChat, publishCurrentUiContext() {} },
        });
        const fixture = await createDesignMixFixture();
        onTestFinished(() => fixture.dispose());
        async function selectionFromOpen(index: number, selected: string) {
            const opened = openSideChat.mock.calls[index]?.[0];
            if (opened?.kind !== 'seed') throw new Error('Studio must seed the ordinary Side Chat composer.');
            const seed = opened.seed;
            const expectedBasis = kind === 'repo' ? { ref, repoSaveBasis }
                : { ref: { serverId: 'home', artifactId: 'selected-work' }, expectedRevision: revision };
            expect(seed.currentUiContext?.detail).toMatchObject({
                ...expectedBasis, frameId, expectedFrameRevision: work.frames[frameId]!.frameRevision, nodeIds: [selected],
            });
            expect(seed.currentUiContext?.navigation.title).toContain(kind === 'repo' ? repoSaveBasis.manifestHash : 'version 7');
            expect(seed.currentUiContext?.detail).not.toHaveProperty('selection');
            const attachment = seed.attachments?.[0];
            expect(attachment).toMatchObject({ attachmentLocalId: 'mix-selection', value: { value: {
                ...expectedBasis, frameId, expectedFrameRevision: work.frames[frameId]!.frameRevision, nodeIds: [selected],
            } } });
            if (!attachment) throw new Error('The selected layers need a removable attachment.');
            expect(DESIGN_MIX_ATTACHMENT.value.parse(attachment.value.value)).toEqual(attachment.value.value);
            const delivered = await fixture.resolveAttachment(attachment);
            const outcome = delivered.attachments[0];
            if (outcome?.status !== 'ready') throw new Error('The selected layers must reach Agent dispatch.');
            expect(JSON.parse(outcome.context!)).toMatchObject({ ...expectedBasis, frameId, nodeIds: [selected] });
        }
        await act(async () => studio.button('Edit with an agent').click());
        await selectionFromOpen(0, layerId);
        const nextId = layerIdByName(work, frameId, 'Nav');
        const row = [...studio.host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(item => item.textContent?.includes('Nav'));
        expect(row).toBeDefined();
        await act(async () => row!.click());
        await act(async () => studio.button('Edit with an agent').click());
        await selectionFromOpen(1, nextId);
    });

    it.each(['artifact', 'repo'] as const)('settles the %s save before seeding the acknowledged selection', async kind => {
        await savedSelectionHandoff(kind, 'saved');
    });

    it.each(['artifact', 'repo'] as const)('does not seed a refused %s save', async kind => {
        await savedSelectionHandoff(kind, 'refused');
    });

    it.each(['artifact', 'repo'] as const)('does not seed a retired %s editor after its held save settles', async kind => {
        await savedSelectionHandoff(kind, 'retired');
    });

    async function savedSelectionHandoff(kind: 'artifact' | 'repo', outcome: 'saved' | 'refused' | 'retired') {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        const layerId = layerIdByName(work, frameId, 'Start a Team');
        const revision = { headerVersion: 3, bodyVersion: 7 };
        const nextRevision = { ...revision, bodyVersion: 8 };
        const ref = { kind: 'repo', machineId: 'desk', workspaceId: 'website', path: '.happier/designs/pricing/work.json' } as const;
        const repoSaveBasis = { manifestHash: 'a'.repeat(64), files: { 'frames/pricing.html': 'b'.repeat(64) } };
        const nextBasis = { manifestHash: 'c'.repeat(64), files: { 'frames/pricing.html': 'd'.repeat(64) } };
        const opened = { artifactId: 'selected-work', revision, title: 'Pricing', work, canEdit: true };
        let head = opened;
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        onTestFinished(() => release());
        const refusal = new PluginError({ code: 'version_mismatch', message: 'The saved Work changed.' });
        const openSideChat = vi.fn(async (_input: OpenSideChatRequest) => {});
        const presentFailure = vi.fn(async () => undefined);
        const onStatus = vi.fn();
        const lifetime = new AbortController();
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected the edit Action input.');
            const operations = DesignLayerEditBatchV1Schema.parse(value.operations);
            expect(value).toMatchObject({ frameId, expectedFrameRevision: work.frames[frameId]!.frameRevision });
            // Action transport boundary: hold the response while the real editor renders its optimistic edit.
            await held;
            if (outcome === 'refused') throw refusal;
            const applied = editDesignWorkLayers(work, frameId, operations,
                kind === 'artifact' ? nextRevision.bodyVersion : work.frames[frameId]!.frameRevision + 1);
            head = { ...opened, revision: nextRevision, work: applied.work };
            return { revision: nextRevision, rebased: false, frameRevision: applied.work.frames[frameId]!.frameRevision,
                ...(kind === 'repo' ? { repoSaveBasis: nextBasis } : {}), result: { inverse: applied.inverse } };
        });
        const studio = await mountBlank({
            signal: lifetime.signal,
            opened: kind === 'repo' ? { ref, repoSaveBasis, title: 'Pricing', work, canEdit: true, diagnostics: [],
                breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] } } : opened,
            reopen: async () => head, executeAction, presentFailure, onStatus,
            editorOptions: { initialSelection: { frameId, layerId } },
            hostApi: { openSideChat, publishCurrentUiContext() {} },
        });
        await act(async () => { studio.host.querySelector('.dce')!.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, shiftKey: true, bubbles: true, composed: true, cancelable: true })); });
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit)).toHaveLength(1);
        await act(async () => studio.button('Edit with an agent').click());
        expect.soft(openSideChat, 'An unacknowledged frame must never leave the editor as an agent seed.').not.toHaveBeenCalled();
        if (outcome === 'retired') await act(async () => lifetime.abort());
        await act(async () => release());
        if (outcome !== 'saved') {
            expect(openSideChat).not.toHaveBeenCalled();
            if (outcome === 'refused') {
                // The refusal stays on screen with Retry beside it; the handoff doesn't replace it.
                expect(onStatus).toHaveBeenLastCalledWith(refusal.message, ...(kind === 'artifact' ? [{ label: 'Retry', run: expect.any(Function) }] : []));
                if (kind === 'repo') expect(presentFailure).toHaveBeenCalledWith(refusal, lifetime.signal);
            }
            return;
        }
        expect(openSideChat).toHaveBeenCalledOnce();
        const request = openSideChat.mock.calls[0]![0];
        if (request.kind !== 'seed') throw new Error('Expected the ordinary Side Chat seed.');
        const basis = kind === 'repo' ? { ref, repoSaveBasis: nextBasis }
            : { ref: { serverId: 'home', artifactId: 'selected-work' }, expectedRevision: nextRevision };
        const selection = { frameId, expectedFrameRevision: head.work.frames[frameId]!.frameRevision };
        expect(request.seed.currentUiContext?.detail).toMatchObject({ ...basis, ...selection });
        expect(request.seed.attachments?.[0]).toMatchObject({ attachmentLocalId: 'mix-selection', value: { value: {
            ...basis, ...selection, nodeIds: [layerId],
        } } });
        expect(DESIGN_MIX_ATTACHMENT.value.parse(request.seed.attachments![0]!.value.value)).toMatchObject(basis);
    }

    it.each(['Refine', 'Ask agent'] as const)('hands on what the Home canvas shows after a refused edit, and the edit after Retry (%s)', async handoff => {
        const work = createPricingWork();
        const frameId = 'pricing-page';
        work.frames[frameId]!.layerTree = importDesignHtml('<h1 data-node-id="pricing-title">Pricing</h1>');
        const layerId = work.frames[frameId]!.layerTree.roots[0]!;
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work, canEdit: true };
        let head = opened;
        let refuse = true;
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        const onRefine = vi.fn<NonNullable<DesignEditorMountInput['onRefine']>>(async () => {});
        const send = vi.fn(async (value: JsonValue) => runSessionInputHandoffV1(SessionInputHandoffInputV1Schema.parse(value), {
            async send() { throw new Error('Standalone feedback opens a draft.'); },
            async author() { return { ok: true, result: { kind: 'opened', draftId: 'feedback', destination: 'newSession' } }; },
        }));
        const studio = await mountBlank({ opened, onStatus, onRefine, reopen: async () => head,
            chrome: handoff === 'Ask agent' ? 'touch' : 'studio',
            hostApi: { openSideChat: async () => {}, publishCurrentUiContext() {} },
            editorOptions: { initialSelection: { frameId, layerId },
                ...(handoff === 'Ask agent' ? { initialFeedback: { frameId, layerId, audience: 'agent' } } : {}) },
            executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) return send(value);
                if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
                if (refuse) throw new PluginError({ code: 'version_mismatch', message: 'The saved Design changed.' });
                const edit = value as { operations: unknown; mutationId: string };
                const revision = { headerVersion: 1, bodyVersion: 2 };
                const { work, inverse } = editDesignWorkLayers(head.work, frameId, DesignLayerEditBatchV1Schema.parse(edit.operations), revision.bodyVersion);
                head = { ...head, work, revision };
                return { verdict: 'committed', mutationId: edit.mutationId, revision, frameRevision: work.frames[frameId]!.frameRevision,
                    result: { inverse } };
            },
        });
        const press = async () => {
            if (handoff === 'Refine') await act(async () => studio.button('Refine').click());
            else {
                const thread = studio.host.querySelector('[aria-label="Comment thread"]')!;
                const field = thread.querySelector('textarea')!;
                await act(async () => {
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Review this heading.');
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                });
                await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
            }
            await studio.settle();
        };
        await typeCheckoutHeading(checkoutLayer(studio.host, frameId, 'h1[data-sc-layer]'), 'Revised pricing');
        await vi.waitFor(() => expect(onStatus.mock.lastCall?.[1]?.label).toBe('Retry'));
        const retry = onStatus.mock.lastCall![1]!;
        expect(checkoutLayer(studio.host, frameId, 'h1[data-sc-layer]').textContent).toBe('Pricing');
        if (handoff === 'Refine') {
            await press();
            expect(onRefine).toHaveBeenCalledExactlyOnceWith(opened.revision);
            onRefine.mockClear();
        }

        refuse = false;
        await act(async () => retry.run());
        expect(Object.values(head.work.frames[frameId]!.layerTree.nodes)).toContainEqual(
            expect.objectContaining({ kind: 'text', text: 'Revised pricing' }),
        );
        await press();
        if (handoff === 'Refine') expect(onRefine).toHaveBeenCalledExactlyOnceWith(head.revision);
        else expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            newSession: { kind: 'new', seed: expect.objectContaining({ currentUiContext: expect.objectContaining({
                detail: { target: expect.objectContaining({ baseRevision: head.revision }) },
            }) }) },
        }));
    });

    it('reopens the refused checkout reply for the same guest and checkout', async () => {
        const work = createPricingWork();
        const ref = { kind: 'repo', machineId: 'desk', workspaceId: 'web', path: '.happier/designs/one/work.json' } as const;
        const drafts = new Map<string, JsonValue>();
        const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
            const value = drafts.get(request.key) ?? null;
            if (request.operation === 'read') return { status: 'ready' as const, value };
            if (request.operation === 'update') drafts.set(request.key, { ...(value ?? request.initial) as Record<string, JsonValue>, ...request.set });
            return { status: 'ready' as const, value: null };
        };
        const executeAction = vi.fn(async (id: string, _input: unknown) => {
            if (id === DESIGN_ACTION_IDS.previewList) return { previews: [{ artifactId: 'preview-1', frozenAt: 1 }] };
            if (id === 'artifact.public_link.list') return { unsplashPhotoDelivery: 'embedded', publicShares: [{
                id: 'public', subject: { kind: 'artifact', id: 'preview-1' }, expiresAt: null, maxUses: null, useCount: 1,
                commentMode: 'open', isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1',
            }] };
            if (id === 'artifact.public_link.comments.list') return { discussionId: 'guests', nextBeforeSeq: null, comments: [
                ...['A', 'B'].map((name, index) => ({ id: name, createdAt: index + 1, hidden: false, author: 'guest',
                    content: { v: 1, parts: [{ t: 'text', text: `Guest ${name} suggests a change.` }], publicReview: { name } } })),
            ] };
            if (id === 'artifact.public_link.comments.reply') throw new PluginError({ code: 'forbidden', message: 'Not posted.' });
            if (id === 'account.profile.get') return { id: 'self', name: 'Owner' };
            throw new Error(id);
        });
        const mountCheckout = async (checkout: Omit<typeof ref, 'path'> & { path: string }) => {
            const studio = await mountBlank({ opened: { ref: checkout, repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} },
                title: 'Checkout', work, canEdit: true, diagnostics: [], breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] } },
                selfAccountId: 'self', executeAction, hostApi: { deviceState, openSideChat: async () => {}, publishCurrentUiContext() {} } });
            await act(async () => [...studio.host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(button => button.textContent?.includes('Comments'))!.click());
            const row = [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-cms [role="listitem"]')]
                .find(button => button.textContent?.includes('Guest B suggests a change.'))!;
            await act(async () => row.click());
            await chooseAudience(studio.host, 'comment');
            return studio;
        };
        const editor = await mountCheckout(ref);
        const field = editor.host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Reply for B');
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => editor.host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        const firstReply = executeAction.mock.calls.find(([id]) => id === 'artifact.public_link.comments.reply')?.[1];
        expect(firstReply).toMatchObject({ comment: { replyTo: 'B' } });
        const other = await mountCheckout({ ...ref, path: '.happier/designs/two/work.json' });
        expect(other.host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')?.value).toBe('');
        const reopened = await mountCheckout(ref);
        expect(reopened.host.querySelector<HTMLTextAreaElement>('.dce-thread textarea')?.value).toBe('Reply for B');
        await act(async () => reopened.host.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!.click());
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.public_link.comments.reply').at(-1)?.[1]).toEqual(firstReply);
    });

    it('opens what was built beside the design, and reads each picture only when it is shown', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = Object.keys(work.frames)[0]!;
        const stored = () => ({ blobId: crypto.randomUUID(), mime: 'image/png', sizeBytes: 3, sha256: 'a'.repeat(64) });
        const size = { width: 1440, height: 900 };
        const views = ['desktop', 'mobile'].map(viewportId => ({
            id: viewportId, frameId, viewportId, modeId: 'light', label: viewportId, reference: stored(), built: stored(),
        }));
        const built: unknown[] = [];
        const readSession = vi.fn(async () => null);
        const watchSession = vi.fn(async () => ({ dispose() {} }));
        const previous = [2, 1].map(number => ({ number, createdAt: number, bytes: 10,
            author: { kind: 'agent', accountId: 'owner', sessionId: `build-${number}` } }));
        let listed = previous;
        let changeSavedBuilds: (() => void) | undefined;
        const summary = () => ({
            bytes: new TextEncoder().encode(JSON.stringify({ builds: listed.map(({ number, createdAt, bytes }) => ({ number, createdAt, bytes })) })),
            contentType: 'application/json', digest: 'sha256:test',
        });
        const readResource = vi.fn(async () => summary());
        const watchResource = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['watchResource']>(async (resource, changed) => {
            if (typeof resource === 'object' && 'hostRead' in resource && resource.hostRead === 'artifact.get'
                && 'includeDesignBuilds' in resource.input) {
                changeSavedBuilds = () => changed({ version: 1, subscriptionId: 'builds', kind: 'invalidated', digest: `sha256:${'a'.repeat(64)}` });
            }
            return { dispose() {}, subscriptionId: 'builds' };
        });
        const executeAction = vi.fn(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.builtList) return { builds: listed };
            if (id !== DESIGN_ACTION_IDS.builtRead) return {};
            built.push(input.picture ?? input.number);
            if (input.picture) return { picture: { data: 'AA==', mime: 'image/png' } };
            return { manifest: { v: 1, design: { serverId: 'home', artifactId: 'work' }, author: { kind: 'person', accountId: 'me' },
                selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
                views: views.map(view => ({ ...view,
                    reference: { ...view.reference, ...size }, built: { ...view.built, ...size, capture: { kind: 'browser' } } })),
                observations: [{ id: 'colour', number: 1, viewId: 'desktop', text: 'The shop has a fifth colour' }] } };
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Mug', work, canEdit: true };
        await act(async () => { detach = mountHostedDesignEditor({ element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            hostApi: { publishCurrentUiContext() {}, readSession, watchSession, readResource, watchResource } as never,
            selfAccountId: 'me', opened, reopen: async () => opened, onStatus() {} }); });
        const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        await settle();
        expect.soft(built).toEqual([]);
        expect.soft({
            fullLists: executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.builtList).length,
            sessionReads: readSession.mock.calls.length, sessionWatches: watchSession.mock.calls.length,
            buildSummaryWatches: watchResource.mock.calls.length, buildSummaryReads: readResource.mock.calls.length,
        }).toEqual({ fullLists: 0, sessionReads: 0, sessionWatches: 0, buildSummaryWatches: 1, buildSummaryReads: 1 });
        listed = [{ number: 3, createdAt: 3, bytes: 10, author: { kind: 'agent', accountId: 'owner', sessionId: 'build-3' } }, ...previous];
        await act(async () => { changeSavedBuilds?.(); });
        await settle();
        const versions = [...host.querySelectorAll('button')].map(button => button.textContent);
        expect.soft(versions).toContain('Built 3');
        expect.soft(readResource).toHaveBeenCalledTimes(2);
        await act(async () => [...host.querySelectorAll('button')].find(item => item.textContent === 'Built 3')!.click());
        await settle();
        const page = host.querySelector(`section[aria-label="Built 3"]`)!;
        expect(page.querySelector('[role=heading]')?.textContent).toBe('One thing is left');
        expect(page.textContent).toContain('The shop has a fifth colour');
        const desktop = views[0]!;
        expect(built).toEqual([3,
            { viewId: desktop.id, kind: 'reference' },
            { viewId: desktop.id, kind: 'built' },
        ]);
    });

    it('opens the historical Built breakpoint and uses the edited breakpoint only for today’s design', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const original = createPricingWork();
        const frameId = Object.keys(original.frames)[0]!;
        const stored = (width: number, height: number) => ({
            blobId: crypto.randomUUID(), mime: 'image/png', sizeBytes: 3, sha256: 'a'.repeat(64), width, height,
        });
        const executeAction = async (id: string, input: Readonly<Record<string, unknown>>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.builtList) return { builds: [{ number: 2, createdAt: 2, bytes: 20 }, { number: 1, createdAt: 1, bytes: 10 }] };
            if (id !== DESIGN_ACTION_IDS.builtRead) return {};
            if (input.picture) return { picture: { data: 'AA==', mime: 'image/png' } };
            return { manifest: {
                v: 1, design: { serverId: 'home', artifactId: 'work' }, author: { kind: 'person', accountId: 'me' },
                selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
                views: [
                    { id: 'desktop', frameId, viewportId: 'desktop', modeId: 'light', label: 'Original desktop',
                        reference: stored(1440, 2000), built: { ...stored(2880, 4000), measuredViewport: { width: 1440, height: 900 } } },
                    { id: 'mobile', frameId, viewportId: 'mobile', modeId: 'light', label: 'Original phone',
                        reference: stored(390, 844), built: stored(390, 844) },
                ],
            } };
        };
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        const mount = async (work: typeof original, bodyVersion: number) => {
            const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion }, title: 'Mug', work, canEdit: true };
            await act(async () => {
                detach?.();
                detach = mountHostedDesignEditor({ element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home',
                    chrome: 'studio', selfAccountId: 'me', opened, reopen: async () => opened, onStatus() {} });
            });
            await settle();
        };
        const press = async (name: string, scope: ParentNode = host) => {
            const button = [...scope.querySelectorAll('button')].find(item => item.textContent?.trim() === name);
            expect(button, name).toBeDefined();
            await act(async () => button!.click());
            await settle();
        };
        const page = (number: number) => host.querySelector(`section[aria-label="Built ${number}"]`)!;
        const expectScreen = (number: number, ratio: number) => {
            const section = page(number);
            expect(section.querySelector('[aria-label="Size"] [aria-checked="true"]')?.textContent).toBe('Original desktop');
            const picture = section.querySelector<HTMLElement>('[role="figure"][aria-label="Design"]')?.lastElementChild;
            expect(picture).toBeDefined();
            const style = getComputedStyle(picture!);
            const [width, height] = style.aspectRatio.split('/').map(Number);
            expect(width! / (height ?? 1), picture!.getAttribute('style') ?? '').toBeCloseTo(ratio);
        };

        await mount(original, 1);
        await press('Built 2');
        expectScreen(2, 1440 / 900);

        const edited = { ...original, viewports: original.viewports.map((viewport) => viewport.id === 'desktop'
            ? { ...viewport, name: 'Edited desktop', width: 1200, height: 600 }
            : viewport) };
        await mount(edited, 2);
        await press('Built 2');
        await press('Built 2', host.querySelector('[aria-label="Design or built"]')!);
        const previous = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
            .find(item => item.querySelector('b')?.textContent === 'Built 1');
        expect(previous).toBeDefined();
        await act(async () => previous!.click());
        await settle();
        expectScreen(1, 1440 / 900);

        await press('Built 2', page(1));
        expectScreen(2, 1440 / 900);
        await press('See today’s design', page(2));
        expectScreen(2, 1200 / 600);
        await press('The one it was built from', page(2));
        expectScreen(2, 1440 / 900);
    });

    it.each([
        { reader: 'comment-only reader', switchAudience: false },
        { reader: 'editor changing audience', switchAudience: true },
    ])('retries a saved comment on an older Built as $reader and reopens its picture from Details', async ({ switchAudience }) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const lifetime = new AbortController();
        const ref = { serverId: 'home', artifactId: 'work' };
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const work = createPricingWork();
        const frameId = Object.keys(work.frames)[0]!;
        const stored = { blobId: crypto.randomUUID(), mime: 'image/png', sizeBytes: 32, sha256: 'a'.repeat(64), width: 1440, height: 900 };
        const manifest = { v: 1, design: ref, author: { kind: 'person', accountId: 'owner' },
            selection: { kind: 'revision', revision },
            views: ['desktop', 'mobile'].map(viewportId => ({ id: viewportId, frameId, viewportId, modeId: 'light', label: viewportId,
                reference: stored, built: { ...stored, capture: { kind: 'browser' } } })),
        };
        let versions = [2, 1];
        const summaries = () => ({ builds: versions.map(number => ({ number, createdAt: number, bytes: 32 })) });
        const discussions = publishedDiscussions(ref.serverId, 'reviewer');
        let committed: { input: unknown; result: ReturnType<typeof discussions.create>; id: string | undefined } | undefined;
        const discussionService = async (id: string, value: unknown) => {
            if (id === 'discussion.list') return DiscussionListQueryV1Schema.parse(value).state === 'archived' ? emptyDiscussions : discussions.list(ref.artifactId);
            if (id !== 'discussion.create') throw new Error(id);
            const { replayOnly, ...input } = DiscussionCreateInputV1Schema.parse(value);
            if (replayOnly && committed && input.creationLocalId === committed.id) {
                expect(input).toEqual(committed.input);
                return committed.result;
            }
            if (replayOnly) throw new PluginError({ code: 'discussion_creation_required' });
            const result = discussions.create(input, null);
            if (!committed) {
                committed = { input, result, id: input.creationLocalId };
                throw new Error('The saved comment response was lost.');
            }
            return result;
        };
        // The Home services are replaced in memory. The mounted editor runs the public comment Action and its real anchor validation.
        const context = { signal: lifetime.signal, accountScope: { serverId: ref.serverId, accountId: 'reviewer' },
            services: { actions: { execute: discussionService }, designBuilds: {
                async read(_ref: unknown, number: number) { return { number, createdAt: number, bytes: 32, manifest }; },
            } } } as unknown as PluginAccountActionContext;
        const executeAction = async (id: string, input: JsonValue) => {
            if (id === DESIGN_ACTION_IDS.builtList) return summaries();
            if (id === DESIGN_ACTION_IDS.builtRead) return input && typeof input === 'object' && 'picture' in input
                ? { picture: { data: 'AA==', mime: 'image/png' } } : { manifest };
            if (id === DESIGN_ACTION_IDS.commentsReply) return designCommentActions[DESIGN_ACTION_IDS.commentsReply].run(input, context);
            return discussionService(id, input);
        };
        let page: HTMLElement | undefined;
        let pageLifetime: AbortController | undefined;
        let studioRoute: { launchInput?: JsonValue; subPath?: string } | undefined;
        const openSurface: PluginUiHostApi['openSurface'] = async (target, launchInput, options) => {
            if (target !== DESIGN_STUDIO_ID) throw new Error('Expected to open the saved Work in Studio');
            studioRoute = { launchInput, subPath: options?.subPath };
        };
        onTestFinished(async () => {
            await act(async () => { pageLifetime?.abort(); lifetime.abort(); });
            page?.remove();
            vi.unstubAllGlobals();
        });
        const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        const mount = async (accountId: string, route: { launchInput?: JsonValue; subPath?: string }, details = false) => {
            await act(async () => pageLifetime?.abort());
            page?.remove();
            const host = document.createElement('main');
            host.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
            document.body.append(host);
            page = host;
            pageLifetime = new AbortController();
            const artifact = { artifactId: ref.artifactId, header: { kind: work.kind, title: 'Pricing' },
                body: JSON.stringify(work), revision, access: switchAudience && accountId === 'reviewer' ? 'edit' : 'view', ownerAccountId: 'owner', seq: 1, createdAt: 1, updatedAt: 1 };
            await act(() => mountDesignPageFixture({
                surface: createSurfaceContextFixture({
                    accountScope: { serverId: ref.serverId, accountId },
                    target: details ? { kind: 'session', sessionId: 'session' } : { kind: 'app' },
                    mount: details ? { kind: 'destination', destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_DETAILS_ID }, container: 'detailsTab' } : { kind: 'page' },
                }),
                ...route,
                signal: pageLifetime!.signal,
                hostApi: {
                    openSurface,
                    async readResource(resource: Parameters<PluginUiHostApi['readResource']>[0]) {
                        expect(resource).toEqual({ hostRead: 'artifact.get', input: { artifactId: ref.artifactId, includeDesignBuilds: true } });
                        return { contentType: 'application/json', digest: 'sha256:example',
                            bytes: new TextEncoder().encode(JSON.stringify(summaries())) };
                    },
                    async executeAction(id: string, input: JsonValue) {
                        if (id === 'artifact.get') return { artifact };
                        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                        return executeAction(id, input);
                    },
                },
            }));
            await settle();
            return host;
        };
        const button = (scope: ParentNode, name: string) => [...scope.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name);
        const press = async (scope: ParentNode, name: string) => {
            const control = button(scope, name);
            expect(control, name).toBeDefined();
            await act(async () => control!.click());
            await settle();
        };
        const editor = await mount('reviewer', { subPath: `work/${ref.artifactId}` });
        await press(editor, 'Built 2');
        await press(editor, 'Built 2');
        const older = [...editor.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')]
            .find(item => item.querySelector('b')?.textContent === 'Built 1')!;
        await act(async () => older.click());
        await settle();
        const built = editor.querySelector('section[aria-label="Built 1"]')!;
        await press(built, 'mobile');
        await press(built, 'Draw on it');
        const ink = built.querySelector<SVGSVGElement>('.dce-builtink.on')!;
        vi.spyOn(ink, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 900));
        const pointer = (kind: string, x: number, y: number) => act(async () => {
            ink.dispatchEvent(new MouseEvent(kind, { bubbles: true, clientX: x, clientY: y }));
        });
        await pointer('pointerdown', 720, 90);
        await pointer('pointermove', 864, 180);
        await pointer('pointerup', 864, 180);
        if (switchAudience) await press(built, 'Comment on design');
        else expect(button(built, 'Repair')).toBeUndefined();
        await act(async () => type(built.querySelector('textarea'), 'The basket covers the price'));
        await press(built, 'Comment');
        expect(discussions.list(ref.artifactId).discussions).toHaveLength(1);
        expect(built.querySelector('textarea')?.value).toBe('The basket covers the price');
        if (switchAudience) {
            await press(built, 'Tell the agent');
            expect(button(built, 'Repair')).toBeDefined();
            await press(built, 'Comment on design');
        }
        await press(built, 'Comment');
        expect(discussions.list(ref.artifactId).discussions).toHaveLength(1);
        expect(discussions.list(ref.artifactId).discussions).toMatchObject([{ firstMessage: { content: { canvasBuildPicture: {
            number: 1, viewId: 'mobile', picture: 'built', strokes: [[{ x: 0.5, y: 0.1 }, { x: 0.6, y: 0.2 }]],
        } } } }]);

        const openSaved = async () => {
            studioRoute = undefined;
            const details = await mount('reader', { launchInput: { artifactId: ref.artifactId } }, true);
            expect(details.querySelector('.dce-pin')).toBeNull();
            await press(details, 'Layers');
            const commentsTab = [...details.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(item => item.textContent?.startsWith('Comments'))!;
            await act(async () => commentsTab.click());
            await settle();
            const link = [...details.querySelectorAll<HTMLButtonElement>('.dce-cms [role=link]')]
                .find(item => item.textContent?.includes('on Built 1'));
            expect(link?.textContent).toContain('The basket covers the price');
            await act(async () => link!.click());
            expect(studioRoute).toBeDefined();
            return mount('reader', studioRoute!);
        };
        const reopened = await openSaved();
        const restored = reopened.querySelector('section[aria-label="Built 1"]')!;
        expect(restored.querySelector('.said')?.textContent).toContain('The basket covers the price');
        expect(restored.querySelector('[aria-label="Comment: The basket covers the price"]')).toBeTruthy();
        expect(button(restored, 'Draw on it')).toBeDefined();
        await press(reopened, 'Design');
        expect(reopened.querySelector('.dce-pin')).toBeNull();

        versions = [];
        const afterDelete = await openSaved();
        expect(afterDelete.querySelector('section[aria-label="Built 1"]')?.textContent).toContain('Built 1 was deleted');
    });

    it.each(['an older Built', 'Nothing built yet'])('adds a picture from %s and keeps every size when the Built opens', async (start) => {
        const existing = start === 'an older Built';
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = {
            ...createPricingWork(),
            viewports: [{ id: 'desk', name: 'Desk', width: 1100, height: 660 }, { id: 'mobile', name: 'Phone', width: 390, height: 800 }],
        };
        const frameId = Object.keys(work.frames)[0]!;
        const designArtifactRef = { serverId: 'home', artifactId: 'work' };
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
        const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0));
        const retained = (number: number) => ({
            blobId: crypto.randomUUID(), mime: 'image/png', sizeBytes: bytes.length, sha256: 'a'.repeat(64), width: 300 * number, height: 600,
        });
        const records = new Map((existing ? [1, 2] : []).map(number => [number, {
            v: 1, design: designArtifactRef, author: { kind: 'person', accountId: 'me' },
            selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: number } },
            views: [
                { id: 'phone', frameId, viewportId: 'mobile', modeId: 'light', label: `Phone ${number}`,
                    reference: retained(number), built: retained(number) },
                { id: 'tall', frameId, viewportId: 'tall', modeId: 'light', label: `Tall ${number}`,
                    reference: retained(number + 2), built: retained(number + 2) },
            ],
        }]));
        const pickedFile = new File([Uint8Array.of(255, 216, 255)], 'picked.jpg', { type: 'image/jpeg' });
        const pngBlob = new Blob([bytes], { type: 'image/png' });
        Object.defineProperty(pngBlob, 'arrayBuffer', { value: async () => bytes.buffer });
        const decodePicked = vi.fn(async () => ({ width: 320, height: 160, close() {} }));
        vi.stubGlobal('createImageBitmap', decodePicked);
        const createElement = document.createElement.bind(document);
        const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation((tag, options) => {
            const element = createElement(tag, options);
            if (tag === 'img') Object.defineProperty(element, 'decode', { value: async () => {} });
            return element;
        });
        const drawImage = vi.fn();
        const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, fillRect() {} } as unknown as CanvasRenderingContext2D);
        const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, mime) {
            expect(mime).toBe('image/png');
            done(pngBlob);
        });
        const designBuilds = {
            async read(_design: unknown, number: number, selectPicture?: (manifest: unknown) => unknown) {
                const manifest = records.get(number);
                selectPicture?.(manifest);
                return { number, createdAt: number, bytes: 42, manifest, ...(selectPicture ? { picture: bytes } : {}) };
            },
            async savePicked(input: { manifest(author: unknown, images: unknown[]): unknown; images: unknown[] }) {
                type Record = typeof records extends Map<number, infer M> ? M : never;
                type Picture = Record['views'][0]['reference'];
                const pictures = (input.images as (Picture | { bytes: Uint8Array; width: number; height: number })[]).map(image => {
                    if (!('bytes' in image)) return image;
                    expect(image.bytes).toEqual(bytes);
                    return { ...retained(1), width: image.width, height: image.height };
                });
                const number = records.size + 1;
                records.set(number, input.manifest({ kind: 'person', accountId: 'me' }, pictures) as Record);
                return { number };
            },
        };
        const executeAction = vi.fn(async (id: string, input: JsonValue) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.builtList) return { builds: [...records.keys()].reverse().map(number => ({ number, createdAt: number, bytes: 42 })) };
            if (id === DESIGN_ACTION_IDS.builtAddPicture || id === DESIGN_ACTION_IDS.builtRead) {
                const action = designBuildActions[id];
                return action.run(input, { services: { designBuilds }, signal: lifetime.signal } as unknown as PluginAccountActionContext);
            }
            return {};
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); createElementSpy.mockRestore(); getContext.mockRestore(); toBlob.mockRestore(); vi.unstubAllGlobals(); });
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 3 }, title: 'Mug', work, canEdit: true };
        const mount = () => mountHostedDesignEditor({ element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home', chrome: 'touch',
            editorOptions: { initialBuilt: 1 }, selfAccountId: 'me', opened, reopen: async () => opened, onStatus() {} });
        const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        await act(async () => { detach = mount(); });
        await settle();
        const page = (number: number) => host.querySelector<HTMLElement>(`section[aria-label="Built ${number}"]`)!;
        const button = (parent: Element, words: string) => [...parent.querySelectorAll('button')]
            .find(item => item.textContent?.trim() === words)!;
        async function pickPicture(container: Element, picker: HTMLInputElement) {
            const addPicture = [...container.querySelectorAll('button')]
                .find(item => item.textContent?.trim().startsWith('Add a picture'));
            expect(addPicture).toBeDefined();
            const openPicker = vi.spyOn(picker, 'click');
            await act(async () => addPicture!.click());
            expect(openPicker).toHaveBeenCalledOnce();
            Object.defineProperty(picker, 'files', { value: [pickedFile] });
            await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
            await settle();
        }

        if (existing) {
            await act(async () => button(page(1), 'Tall 1').click());
            expect(page(1).querySelector('.dce-propbar input[type="file"]')).toBeNull();
            const versions = host.querySelector<HTMLButtonElement>('.dce-builtswitch button[aria-haspopup="dialog"]')!;
            await act(async () => versions.click());
            const sheet = host.querySelector('[role="dialog"][aria-label="What was built"]')!;
            await pickPicture(sheet, host.querySelector<HTMLInputElement>('.dce-builtswitch input[type="file"]')!);
            const prior = records.get(1)!;
            expect(records.get(3)).toMatchObject({ pictureBy: 'person', selection: prior.selection,
                views: [prior.views[0], { label: 'Tall 1', reference: prior.views[1]!.reference,
                    built: { mime: 'image/png', width: 320, height: 160 } }] });
            expect(page(3)).not.toBeNull();
            expect(toBlob).toHaveBeenCalledTimes(1);
            expect(decodePicked).toHaveBeenCalledOnce();
        } else {
            const empty = host.querySelector('.dce-builtempty')!;
            expect(empty.textContent).toContain('Nothing built yet');
            await pickPicture(empty, empty.querySelector('input[type="file"]')!);
            const first = records.get(1)!;
            expect(first.views).toMatchObject([
                { id: 'desk', reference: { width: 1100, height: 660 } },
                { id: 'mobile', reference: { width: 390, height: 800 }, built: { width: 320, height: 160 } },
            ]);
            expect(first.views[0]).not.toHaveProperty('built');
            await act(async () => button(page(1), 'Desk').click());
            const missing = page(1).querySelector('[aria-label="No picture of this size yet"]')!;
            expect(missing.textContent).toContain('You added one from a phone.');
            await pickPicture(missing, missing.querySelector('input[type="file"]')!);
            expect(records.get(2)).toMatchObject({ selection: first.selection, views: [
                { id: 'desk', reference: first.views[0]!.reference, built: { width: 320, height: 160 } },
                first.views[1],
            ] });
            expect(page(2)).not.toBeNull();
            expect(page(2).querySelector('[aria-label="No picture of this size yet"]')).toBeNull();
            expect(decodePicked).toHaveBeenCalledTimes(2);
            expect(toBlob.mock.contexts.filter(canvas => (canvas as HTMLCanvasElement).width === 320)).toHaveLength(2);
        }
    });

    it('repairs in the Session that built it, and offers a new one when that Session is gone', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const lifetime = new AbortController();
        const work = createPricingWork();
        const frameId = Object.keys(work.frames)[0]!;
        let gone = true;
        const offline = new PluginError({ code: 'target_unavailable', effectAttempted: false });
        const refusedOpen = new PluginError({ code: 'forbidden', effectAttempted: false });
        const openSideChat = vi.fn(async (_address: unknown) => {}).mockRejectedValueOnce(refusedOpen);
        const presentFailure = vi.fn(async (error: unknown) => error === refusedOpen ? 'The Session is private.' : 'The computer is offline.');
        let offlineBeforeRead = false;
        const repairs: unknown[] = [];
        let releaseAfterRepair: (() => void) | undefined;
        let pendingRead: Promise<void> | undefined;
        const executeAction = vi.fn(async (id: string, input: any): Promise<unknown> => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.builtList) return { builds: [{ number: 2, createdAt: 2, bytes: 10 }, { number: 1, createdAt: 1, bytes: 10 }] };
            if (id === DESIGN_ACTION_IDS.mixHandoff) {
                if (gone) throw new PluginError({ code: 'session_target_unavailable' });
                repairs.push({ kind: 'repair', sessionId: 'make', at: input.repairAt, observationId: 'price' });
                pendingRead = new Promise<void>(resolve => { releaseAfterRepair = resolve; });
                return { kind: 'sendResult', session: { serverId: 'home', sessionId: 'make' }, result: { status: 'accepted', localId: 'sent' } };
            }
            if (id !== DESIGN_ACTION_IDS.builtRead) return {};
            if (!input.picture && input.number === 2 && pendingRead) await pendingRead;
            if (offlineBeforeRead && input.projection === 'manifest') {
                offlineBeforeRead = false;
                throw offline;
            }
            return input.picture ? { picture: { data: 'AA==', mime: 'image/png' } } : { number: input.number, ...(input.number === 2 ? { repairs: [...repairs] } : {}), manifest: {
                v: 1, design: { serverId: 'home', artifactId: 'work' }, author: { kind: 'agent', accountId: 'me', sessionId: input.number === 2 ? 'make' : 'first' },
                selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, source: { workFolder: '/work/shop' },
                views: [{ id: 'desktop', frameId, viewportId: 'desktop', modeId: 'light', label: 'Desktop',
                    built: { blobId: crypto.randomUUID(), mime: 'image/png', sizeBytes: 3, sha256: 'a'.repeat(64), width: 1440, height: 900, capture: { kind: 'browser' } } }],
                observations: [{ id: 'price', number: 1, viewId: 'desktop', text: 'The price falls onto a second line' }] } };
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => { await act(async () => detach?.()); lifetime.abort(); host.remove(); vi.unstubAllGlobals(); });
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Mug', work, canEdit: true };
        const openNewSession = vi.fn(async (_draft: unknown) => {});
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        await act(async () => { detach = mountHostedDesignEditor({ element: host, executeAction: executeAction as never, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
            selfAccountId: 'me', opened, reopen: async () => opened, onStatus, presentFailure,
            hostApi: { readSession: async () => ({ workStatus: { bucket: 'working' } }), watchSession: async () => {}, publishCurrentUiContext() {}, openNewSession, openSideChat } as never }); });
        const settle = () => act(async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setTimeout(resolve, 0)); });
        const press = async (name: string) => { await act(async () => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === name)!.click()); await settle(); };
        await settle();
        await press('Built 2');
        offlineBeforeRead = true;
        await press('Repair');
        expect(presentFailure).toHaveBeenCalledWith(offline, expect.any(AbortSignal));
        expect(host.querySelector('section[aria-label="Built 2"] [role=alert]')?.textContent).toBe('The computer is offline.');
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff)).toHaveLength(0);
        await press('Repair');
        const [message, action] = onStatus.mock.lastCall!;
        expect(message).toBe('The Session that built it can’t be reached.');
        expect(openNewSession).not.toHaveBeenCalled();
        await act(async () => action!.run());
        expect(openNewSession.mock.lastCall![0]).toMatchObject({ prompt: 'Repair this: the price falls onto a second line.', directoryIntent: { path: '/work/shop' } });

        gone = false;
        await press('Repair');
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff).at(-1)![1]).toMatchObject({ sessionId: 'make', savedBuild: {
            intent: 'repair', number: 2, viewId: 'desktop', designArtifactRef: { serverId: 'home', artifactId: 'work' }, feedback: { kind: 'observation', observationId: 'price' } } });
        const page = host.querySelector('section[aria-label="Built 2"]')!;
        expect(page.querySelector('[role=status]')?.textContent).toContain('is repairing it');
        expect(page.querySelector('li')?.textContent).toContain('Being repaired');
        await act(async () => releaseAfterRepair?.());
        await settle();
        expect(page.querySelector('[role=heading]')?.textContent).toBe('One thing is being repaired');
        expect(page.textContent).toContain('Being repaired');
        await press('See it work');
        expect(openSideChat).toHaveBeenLastCalledWith({ kind: 'existing', serverId: 'home', sessionId: 'make', record: null }, { signal: expect.any(AbortSignal) });
        expect(presentFailure).toHaveBeenLastCalledWith(refusedOpen, expect.any(AbortSignal));
        expect(onStatus).toHaveBeenLastCalledWith('The Session is private.');
        await press('See it work');
        expect(openSideChat).toHaveBeenCalledTimes(2);
        expect([...page.querySelectorAll('button')].some(item => item.textContent === 'Repair')).toBe(false);

        // An older one has no Repair; what is drawn on it goes out with that older picture, to the Session that built it.
        await press('Built 2');
        await act(async () => [...host.querySelectorAll<HTMLElement>('[role=menuitemradio]')].find(item => item.textContent!.includes('Built 1'))!.click());
        await settle();
        await press('Draw on it');
        await act(async () => host.querySelector('.dce-builtink.on')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
        const field = host.querySelector('textarea')!;
        await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Say how many'); field.dispatchEvent(new Event('input', { bubbles: true })); });
        await press('Repair');
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff).at(-1)![1]).toMatchObject({ sessionId: 'first', savedBuild: {
            intent: 'tell_agent', number: 1, viewId: 'desktop', designArtifactRef: { serverId: 'home', artifactId: 'work' }, feedback: { kind: 'drawing', side: 'built', text: 'Say how many' } } });
    });

    it('the Work menu duplicates the Work once and opens the copy', async () => {
        const openWork = vi.fn(async () => undefined);
        const studio = await mountBlank({ openWork });
        studio.executeAction.mockImplementation(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            studio.calls.push([id, input]);
            return { artifactId: 'copy', revision: { headerVersion: 1, bodyVersion: 1 } };
        });
        await act(async () => studio.button('Untitled design: rename or link to a Project').click());
        await act(async () => studio.button('Copy to').click());
        await studio.settle();
        expect(studio.calls.filter(([id]) => id !== 'projects.list')).toEqual([[DESIGN_ACTION_IDS.duplicate, { ref: { serverId: 'home', artifactId: 'work' },
            revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Untitled design copy', destination: 'personal' }]]);
        expect(openWork).toHaveBeenCalledExactlyOnceWith('copy');
    });

    it('the Work menu adds Dark mode through one modes/update, which one Undo takes back', async () => {
        const studio = await mountBlank();
        await act(async () => studio.button('Untitled design: rename or link to a Project').click());
        await act(async () => studio.button('Add Dark mode').click());
        await studio.settle();
        expect(studio.calls.filter(([id]) => id !== 'projects.list')).toEqual([[DESIGN_ACTION_IDS.modes, expect.objectContaining({
            ref: { serverId: 'home', artifactId: 'work' }, themeModes: [{ id: 'dark', name: 'Dark', kind: 'dark', tokens: {} }],
        })]]);
        expect(studio.host.dataset.status).toContain('Added Dark mode');
        await act(async () => studio.button('Undo').click());
        await studio.settle();
        expect(studio.calls.at(-1)).toEqual([DESIGN_ACTION_IDS.restore, expect.objectContaining({
            expectedRevision: { headerVersion: 1, bodyVersion: 2 }, bodyVersion: 1 })]);
    });

    const type = (field: Element | null | undefined, value: string) => {
        const input = field as HTMLInputElement | HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    it.each(['slot', 'frame menu'])('saves the next advertised viewport from the %s without saving a personal width', async control => {
        const work = createPricingWork();
        const studio = await mountBlank({ opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 },
            title: 'Pricing', work, canEdit: true, breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [768] } } });
        if (control === 'frame menu') await act(async () => studio.button('Frame').click());
        const item = control === 'slot' ? studio.host.querySelector<HTMLButtonElement>('.dce-addvp')
            : [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-menu .dce-mi')]
                .find(button => button.textContent?.includes('Add viewport'));
        expect(item?.textContent).toContain('1024');
        await act(async () => item!.click());
        expect(studio.head().work.viewports.map(view => view.width)).toEqual([...work.viewports.map(view => view.width), 1024]);
    });


    async function checkoutStudioFixture(image?: ReturnType<typeof createDesignPackageAssetV1>, template?: Uint8Array,
        unusedImage?: ReturnType<typeof createDesignPackageAssetV1>,
        unreferencedImage?: ReturnType<typeof createDesignPackageAssetV1>,
        configure?: (work: ReturnType<typeof createPricingWork>) => void) {
        const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { openLocalWorktreeCheckout } = await import('../../../../../apps/cli/src/rpc/handlers/fileSystem/worktreeCheckout');
        const { OS_USER_FILESYSTEM_ACCESS_POLICY } = await import('../../../../../apps/cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy');
        const { decodeDesignRepoManifest, encodeDesignRepoFrame } = await import('../artifacts/designRepoFormat.js');
        const { copyDesignWorkToRepo } = await import('../actions/designRepoWork.js');
        const { DesignRepoWorkReadResultSchema } = await import('../actions/designRepoContracts.js');
        const { readRepoDesignEditor } = await import('./repoDesignEditor.js');
        const design = await import('../manifest.js');
        const directory = await mkdtemp(resolve(tmpdir(), 'happier-design-studio-checkout-'));
        const lifetime = new AbortController();
        onTestFinished(async () => { lifetime.abort(); await rm(directory, { recursive: true, force: true }); });
        const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!disk) throw new Error('Temporary checkout could not be opened.');
        const readPaths: string[] = [];
        const checkout = { ...disk, async readFiles(paths: readonly string[]) {
            readPaths.push(...paths);
            return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
        } };
        const ref = { kind: 'repo', workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/pricing/work.json' } as const;
        const frameId = 'pricing-page';
        const siblingId = 'checkout';
        const work = createPricingWork();
        work.frames[frameId]!.layerTree = importDesignHtml('<h1 data-node-id="pricing-title">Pricing</h1>');
        work.frames[siblingId]!.layerTree = importDesignHtml('<h1 data-node-id="checkout-title">Checkout</h1>');
        const assets = [...(image ? [image] : []), ...(unusedImage ? [unusedImage] : []), ...(unreferencedImage ? [unreferencedImage] : [])];
        work.assets = assets.map(asset => asset.assetId);
        if (image && unusedImage) {
            const tree = importDesignHtml('<img data-node-id="observed-picture" alt="Observed picture">');
            const layer = tree.nodes[tree.roots[0]!];
            if (layer?.kind !== 'element') throw new Error('Expected observed picture.');
            layer.assetId = image.assetId;
            work.frames[frameId]!.layerTree = tree;
        }
        configure?.(work);
        await copyDesignWorkToRepo(checkout, { ref, title: 'Pricing', work, ...(assets.length ? { media: { assets } } : {}) });
        const writeFrameHtml = async (id: string, html: string | Uint8Array) => {
            const manifest = decodeDesignRepoManifest(await readFile(resolve(directory, ref.path))).value;
            await writeFile(resolve(directory, ref.path, '..', manifest.frames[id]!.file), html);
        };
        const editFrameFile = (id: string, layerTree: ReturnType<typeof importDesignHtml>) =>
            writeFrameHtml(id, encodeDesignRepoFrame({ ...work.frames[id]!, layerTree }).html);

        const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
            worktreeEnvironment: { admitCheckout: async () => checkout, readDotenv: async () => undefined, listDotenv: async () => undefined },
        } });
        onTestFinished(() => daemon.dispose());
        const copies = new Map<string, DesignArtifactEditorOpened>();
        const accountId = 'designer';
        const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
            actions: { async execute(id, value, options) {
                if (typeof id !== 'string') return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId } });
                if (id === 'artifact.get' && template) {
                    const work = DesignWorkV1Schema.parse(JSON.parse(decodeDesignPackageV1(template).snapshot));
                    options?.artifactBinaryTransfer?.opened?.('template', template);
                    return { artifact: { artifactId: 'template', header: { kind: work.kind, title: 'Launch kit' }, access: 'owner',
                        body: { mime: DESIGN_PACKAGE_MIME_V1 }, revision: { headerVersion: 1, bodyVersion: 1 } } };
                }
                if (id !== 'artifact.create' || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error(String(id));
                const artifactId = typeof value.artifactId === 'string' ? value.artifactId : 'copy';
                const upload = typeof value.uploadHandle === 'string'
                    ? options?.artifactBinaryTransfer?.consume?.({ artifactId, uploadHandle: value.uploadHandle }) : undefined;
                const media = upload && decodeDesignPackageV1(upload.bytes);
                const snapshot = media?.snapshot ?? value.body;
                if (typeof snapshot !== 'string') throw new Error('Expected the saved copy body.');
                const revision = { headerVersion: 1, bodyVersion: 1 };
                copies.set(artifactId, { artifactId, revision, title: 'Pricing', work: DesignWorkV1Schema.parse(JSON.parse(snapshot)), media });
                return { artifactId, revision };
            } } as PluginAccountActionContext['services']['actions'],
            storage: { account: { kv: { async get() { return null; } } } } as PluginAccountActionContext['services']['storage'],
        } });
        onTestFinished(() => account.dispose());
        const invoke = (id: string, value: JsonValue, surface: 'ui' | 'agent' = 'ui') => account.invokeAction(
            id, value, { surface, accountScope: { serverId: 'home', accountId } },
        );
        const open = () => readRepoDesignEditor(invoke, ref, lifetime.signal);
        const opened = await open();
        const read = async () => DesignRepoWorkReadResultSchema.parse(
            await invoke(DESIGN_ACTION_IDS.read, { ref, includeAssets: 'scene' }),
        );
        return { ref, opened, open, read, invoke, editFrameFile, frameId, siblingId, copies, directory, readPaths, writeFrameHtml };
    }

    const checkoutPictures = [
        Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII='), char => char.charCodeAt(0)),
        Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='), char => char.charCodeAt(0)),
    ];

    const checkoutLayer = (host: HTMLElement, frameId: string, selector: string) =>
        [...host.querySelectorAll(`[data-dce-placement^="${frameId}:"]`)]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(selector)).find(Boolean)!;

    const typeCheckoutHeading = (heading: HTMLElement, text: string) => act(async () => {
        heading.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        expect(heading.getAttribute('contenteditable')).toBe('plaintext-only');
        heading.textContent = text;
        heading.dispatchEvent(new FocusEvent('blur'));
    });

    const checkoutReceiptContinuations = ['Undo and Save draft', 'Save draft before Undo', 'type again'] as const;
    const checkoutReceipts = (['picture', 'Undo', 'Redo'] as const).flatMap(receipt =>
        (['same heading', 'another layer', 'no peer edit'] as const).flatMap(peer =>
            checkoutReceiptContinuations.map(continuation => ({ receipt, peer, continuation })),
        ),
    );
    const checkoutReceiptsWithoutPageRead = (['picture', 'Undo', 'Redo'] as const).flatMap(receipt => {
        const peers = receipt === 'picture' ? ['same heading'] as const : ['same heading', 'receipt layer'] as const;
        return [
            ...peers.flatMap(peer => checkoutReceiptContinuations.map(continuation =>
                ({ receipt, peer, continuation, typing: 'newer heading' } as const))),
            ...(receipt === 'picture' ? [] : [{
                receipt, peer: 'receipt layer', continuation: 'Undo and Save draft', typing: 'newer note',
            } as const]),
        ];
    });
    const checkoutReceiptJourneys = [
        ...checkoutReceipts,
        { receipt: 'notice', peer: 'same heading', continuation: 'Undo and Redo' },
        { receipt: 'leave', peer: 'no peer edit', continuation: 'Back' },
        { receipt: 'two headings', peer: 'same heading', continuation: 'Undo and Save draft' },
        { receipt: 'second Refresh', peer: 'heading and footer', continuation: 'Retry' },
    ] as const;

    async function checkCheckoutReceipt(row: (typeof checkoutReceiptJourneys | typeof checkoutReceiptsWithoutPageRead)[number]) {
        const { receipt, peer, continuation } = row;
        const withoutPageRead = 'typing' in row;
        const newestTag = withoutPageRead && row.typing === 'newer note' ? 'h4' : 'h1';
        const newestWord = newestTag === 'h4' ? 'Newest note' : 'Newest heading';
        const seed = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const picture = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        const { open, read, invoke, editFrameFile, frameId, siblingId, copies } = await checkoutStudioFixture(seed);
        await editFrameFile(frameId, importDesignHtml(
            '<h1 data-node-id="heading">Heading</h1><h2 data-node-id="footer">Footer</h2>'
            + '<h3 data-node-id="earlier">Earlier</h3><h4 data-node-id="edited">Edited</h4>',
        ));
        const opened = await open();
        const releaseRead = Promise.withResolvers<void>();
        const releaseReceipt = Promise.withResolvers<void>();
        onTestFinished(() => { releaseRead.resolve(); releaseReceipt.resolve(); });
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        const left = vi.fn();
        const offline = new PluginError({ code: 'source_unavailable' });
        let holdRead = false;
        let failRead = false;
        let holdReceipt = false;
        let receiptOnDisk = false;
        let refuseNextEdit = false;
        let successfulReads = 0;
        let editorReadAttempts = 0;
        const studio = await mountBlank({ opened, onStatus: status, openWork: async () => {},
            editorOptions: { onBack: left },
            ...(receipt === 'leave' ? { appearanceSource: {
                current: () => ({ phone: true, mode: 'light', theme: createSurfaceContextFixture().theme, sideChatDocked: false }),
                subscribe: () => () => {},
            } } : {}),
            executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_ACTION_IDS.read) editorReadAttempts++;
                if (id === DESIGN_ACTION_IDS.read && holdRead) {
                    holdRead = false;
                    await releaseRead.promise;
                    if (receipt === 'second Refresh') throw offline;
                }
                if (id === DESIGN_ACTION_IDS.read && failRead) {
                    failRead = false;
                    throw offline;
                }
                if (id === DESIGN_ACTION_IDS.edit && holdReceipt) {
                    holdReceipt = false;
                    const result = await invoke(id, value);
                    receiptOnDisk = true;
                    await releaseReceipt.promise;
                    return result;
                }
                if (id === DESIGN_ACTION_IDS.edit && refuseNextEdit) {
                    refuseNextEdit = false;
                    throw offline;
                }
                const result = await invoke(id, value);
                if (id === DESIGN_ACTION_IDS.read) successfulReads++;
                return result;
            },
        });

        const tags = ['h1', 'h2', 'h3', 'h4'] as const;
        const leaf = (work: typeof opened.work, tag: (typeof tags)[number]) => {
            const nodes = work.frames[frameId]!.layerTree.nodes;
            const parent = Object.values(nodes).find(node => node.kind === 'element' && node.tag === tag);
            const child = parent?.kind === 'element' ? nodes[parent.children[0]!] : undefined;
            if (child?.kind !== 'text') throw new Error(`Missing checkout text for ${tag}`);
            return child;
        };
        const layer = (tag: string) => checkoutLayer(studio.host, frameId, `${tag}[data-sc-layer]`);
        const canvas = () => ({
            words: tags.map(tag => layer(tag)?.textContent),
            picture: Boolean(layer('img')),
        });
        const snapshot = (work: typeof opened.work) => ({
            words: tags.map(tag => leaf(work, tag).text),
            picture: Object.values(work.frames[frameId]!.layerTree.nodes)
                .some(node => node.kind === 'element' && node.tag === 'img' && node.assetId === picture.assetId),
        });
        const alert = () => studio.host.querySelector('.dce-repo-notice [role=alert]');
        const click = async (label: string) => {
            await vi.waitFor(() => expect(studio.button(label)?.disabled, label).toBe(false));
            await act(async () => studio.button(label).click());
        };
        const type = (tag: (typeof tags)[number], text: string) => typeCheckoutHeading(layer(tag), text);
        const savedText = async (tag: (typeof tags)[number], text: string) => {
            await vi.waitFor(async () => expect(leaf((await read()).work, tag).text).toBe(text));
            await vi.waitFor(() => expect(layer(tag)?.textContent).toBe(text));
        };
        const lastStatusAction = () => status.mock.lastCall?.[1];
        const expectDisk = async (expected: ReturnType<typeof snapshot>, roots: typeof opened.work.roots) => {
            const saved = await read();
            expect.soft(snapshot(saved.work), 'text and picture in the checkout').toEqual(expected);
            expect.soft(saved.work.roots, 'the page write remains saved').toEqual(roots);
            if (expected.picture) expect.soft(saved.media?.assets).toContainEqual(expect.objectContaining({ assetId: picture.assetId }));
        };

        if (receipt === 'leave') {
            refuseNextEdit = true;
            await type('h1', 'Heading before leaving');
            await vi.waitFor(() => expect(alert()).not.toBeNull());
            expect(canvas().words[0]).toBe('Heading before leaving');
            expect(lastStatusAction()?.label).not.toBe('Save draft');
            await click('Back');
            await vi.waitFor(() => expect(left).toHaveBeenCalledOnce());
            expect(snapshot((await open()).work)).toEqual(snapshot(opened.work));
            await expectDisk(snapshot(opened.work), opened.work.roots);
            expect(copies.size).toBe(0);
            return;
        }

        await type('h3', 'Earlier saved');
        await savedText('h3', 'Earlier saved');
        if (receipt === 'Undo' || receipt === 'Redo') {
            await type('h4', 'Edited saved');
            await savedText('h4', 'Edited saved');
            if (receipt === 'Redo') {
                await click('Undo');
                await savedText('h4', 'Edited');
            }
        }

        const readsBeforeReceipt = editorReadAttempts;
        if (!withoutPageRead) {
            // A checkout-only picture on another frame makes the New page receipt read the scene.
            const tree = (await read()).work.frames[siblingId]!.layerTree;
            const seedTree = importDesignHtml('<img data-node-id="checkout-picture" alt="Checkout picture">');
            const seedLayer = seedTree.nodes[seedTree.roots[0]!]!;
            if (seedLayer.kind !== 'element') throw new Error('Expected checkout picture');
            seedLayer.assetId = seed.assetId;
            await editFrameFile(siblingId, { roots: [...tree.roots, ...seedTree.roots], nodes: { ...tree.nodes, ...seedTree.nodes } });
            holdRead = true;
            await click('New page');
            await vi.waitFor(() => expect(holdRead, 'New page is waiting for its scene read').toBe(false));
        }

        const runRetry = async () => {
            await vi.waitFor(() => expect(lastStatusAction()?.label).toBe('Retry'));
            await act(async () => lastStatusAction()!.run());
        };
        const failFirstRefresh = async () => {
            await vi.waitFor(() => expect(lastStatusAction()?.label).toBe('Retry'));
            failRead = true;
            await act(async () => studio.host.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
            await click('Refresh checkout');
            await vi.waitFor(() => expect(failRead, 'the first Refresh attempted a checkout read').toBe(false));
            await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
        };
        if (receipt === 'second Refresh') {
            await type('h2', 'My footer');
            await act(async () => releaseRead.resolve());
            await failFirstRefresh();
            const theirs = (await read()).work;
            leaf(theirs, 'h1').text = 'Peer heading';
            leaf(theirs, 'h2').text = 'Peer footer';
            await editFrameFile(frameId, theirs.frames[frameId]!.layerTree);
            const roots = theirs.roots;
            expect(roots).toHaveLength(opened.work.roots.length + 1);
            const previousReads = successfulReads;
            await click('Refresh');
            await vi.waitFor(() => expect(successfulReads).toBe(previousReads + 1));
            await expectDisk(snapshot(theirs), roots);
            await runRetry();
            await vi.waitFor(() => expect(alert()).not.toBeNull());
            await expectDisk(snapshot(theirs), roots);
            expect(canvas().words).toEqual(['Heading', 'My footer', 'Earlier saved', 'Edited']);
            await click('Refresh');
            await vi.waitFor(() => expect(alert()).toBeNull());
            expect(canvas()).toEqual(snapshot(theirs));
            await click('Undo');
            expect(canvas().words).toEqual(['Heading', 'My footer', 'Earlier saved', 'Edited']);
            expect(lastStatusAction()?.label).toBe('Save draft');
            await act(async () => lastStatusAction()!.run());
            leaf(theirs, 'h2').text = 'My footer';
            await expectDisk(snapshot(theirs), roots);
            return;
        }
        holdReceipt = receipt !== 'notice';
        if (receipt === 'picture') {
            const file = new File([checkoutPictures[1]!], 'saved.png', { type: 'image/png' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => picture.bytes.buffer });
            if (withoutPageRead) {
                const paste = new Event('paste', { bubbles: true, composed: true, cancelable: true });
                Object.defineProperty(paste, 'clipboardData', { value: { files: [file], getData: () => '' } });
                await act(async () => studio.host.querySelector('.dce')!.dispatchEvent(paste));
                expect(paste.defaultPrevented).toBe(true);
            } else {
                const panel = await openInsertPanel(studio.host, 'uploads');
                const chooser = panel.querySelector<HTMLInputElement>('input[aria-label="Insert image"]')
                    ?? studio.host.querySelector<HTMLInputElement>('input[aria-label="Insert image"]')!;
                Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
                await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
            }
            expect(canvas().picture).toBe(false);
        } else if (receipt === 'Undo' || receipt === 'Redo') {
            await click(receipt);
        } else if (receipt === 'two headings') {
            await type('h1', 'First heading');
        }
        const expectHeldReceipt = async () => {
            await vi.waitFor(() => expect(receiptOnDisk, 'the held write reached the checkout').toBe(true));
            if (receipt === 'picture') {
                expect(snapshot((await read()).work).picture).toBe(true);
                expect(canvas().picture).toBe(false);
            } else if (withoutPageRead && (receipt === 'Undo' || receipt === 'Redo')) {
                expect(snapshot((await read()).work).words[3]).toBe(receipt === 'Undo' ? 'Edited' : 'Edited saved');
                expect(canvas().words[3], 'the canvas has not shown the held receipt').toBe(receipt === 'Undo' ? 'Edited saved' : 'Edited');
            }
        };
        if (withoutPageRead) await expectHeldReceipt();
        await type(newestTag, newestWord);

        const peerEdit = async () => {
            if (peer === 'no peer edit') return;
            const work = (await read()).work;
            if (peer === 'same heading') leaf(work, 'h1').text = 'Peer heading';
            else if (peer === 'receipt layer') leaf(work, 'h4').text = 'Peer note';
            else leaf(work, 'h2').text = 'Peer footer';
            await editFrameFile(frameId, work.frames[frameId]!.layerTree);
        };
        if (receipt === 'notice') await peerEdit();
        await act(async () => releaseRead.resolve());
        if (receipt !== 'notice') {
            if (!withoutPageRead) await expectHeldReceipt();
            if (peer === 'no peer edit') refuseNextEdit = true;
            else await peerEdit();
            if (withoutPageRead) expect(editorReadAttempts, 'no editor checkout read before the receipt').toBe(readsBeforeReceipt);
            await act(async () => releaseReceipt.resolve());
        }
        await vi.waitFor(() => expect(alert()).not.toBeNull());

        const acknowledgedNote = receipt === 'Redo' ? 'Edited saved' : 'Edited';
        const expectedSaved = {
            words: [peer === 'same heading' ? 'Peer heading' : 'Heading',
                peer === 'another layer' ? 'Peer footer' : 'Footer', 'Earlier saved',
                peer === 'receipt layer' ? 'Peer note' : acknowledgedNote],
            picture: receipt === 'picture',
        };
        const newestIndex = tags.indexOf(newestTag);
        const expectedDraft = { ...expectedSaved, words: ['Heading', 'Footer', 'Earlier saved', acknowledgedNote] };
        expectedDraft.words[newestIndex] = newestWord;
        const roots = (await read()).work.roots;
        expect(roots).toHaveLength(opened.work.roots.length + (withoutPageRead ? 0 : 1));
        await expectDisk(expectedSaved, roots);
        expect.soft(canvas(), 'the canvas keeps acknowledged changes and the newer draft').toEqual(expectedDraft);

        if (receipt === 'notice') {
            await click('Undo');
            expect.soft(canvas(), 'the newest unsent text is undone first').toEqual({
                ...expectedDraft, words: ['Heading', 'Footer', 'Earlier saved', 'Edited'],
            });
            await expectDisk(expectedSaved, roots);
            await click('Redo');
            expect.soft(canvas()).toEqual(expectedDraft);
        }
        await click('Save copy to Happier Home');
        await vi.waitFor(() => expect(copies.size).toBe(1));
        expect.soft(snapshot([...copies.values()][0]!.work), 'the copy contains the draft and acknowledged writes').toEqual(expectedDraft);
        await click('Refresh');
        await vi.waitFor(() => expect(alert()).toBeNull());
        expect.soft(canvas()).toEqual(expectedSaved);
        expect(studio.button('Redo').disabled).toBe(true);

        if (continuation === 'Save draft before Undo') {
            expect(lastStatusAction()?.label).not.toBe('Save draft');
            expect(studio.button('Save draft')).toBeUndefined();
            await expectDisk(expectedSaved, roots);
        }
        await click('Undo');
        expect.soft(canvas(), 'Undo restores the draft with the acknowledged writes').toEqual(expectedDraft);
        if (receipt === 'notice' || continuation === 'Save draft before Undo') {
            await click('Redo');
            expect.soft(canvas(), 'Redo loads the checkout without a write').toEqual(expectedSaved);
            await expectDisk(expectedSaved, roots);
            await click('Undo');
        }

        const expectedAfterSave = { ...expectedSaved, words: [...expectedSaved.words] };
        expectedAfterSave.words[newestIndex] = newestWord;
        if (continuation === 'type again') {
            await type('h3', 'Typed after Undo');
            expectedAfterSave.words[2] = 'Typed after Undo';
            await savedText('h3', 'Typed after Undo');
        } else {
            const saveDraft = lastStatusAction();
            expect(saveDraft?.label).toBe('Save draft');
            await act(async () => saveDraft!.run());
        }
        await expectDisk(expectedAfterSave, roots);
        expect.soft(canvas()).toEqual(expectedAfterSave);
        expect.soft(alert()).toBeNull();
    }

    it.each(checkoutReceiptJourneys)('keeps checkout draft across a receipt ($receipt, $peer, $continuation)', checkCheckoutReceipt);
    it.each(checkoutReceiptsWithoutPageRead)(
        'keeps checkout draft across a receipt without a page read ($receipt, $peer, $continuation, $typing)', checkCheckoutReceipt,
    );

    const checkoutArrivals = [
        { arrival: 'Retry after a page read', timings: ['while waiting', 'while saving', 'while retrying', 'queued footer', 'after failed Refresh'] },
        { arrival: 'Refresh', timings: ['after the notice', 'while saving'] },
        { arrival: 'Refresh after a failed Refresh', timings: ['after the notice', 'after failed Refresh', 'while saving'] },
        { arrival: 'read after saving a frame', timings: ['while waiting', 'while saving', 'queued footer'] },
        { arrival: 'read on Agent return', timings: ['while waiting', 'while saving', 'queued footer'] },
    ] as const;
    const checkoutPeerChanges = ['none', 'another layer', 'same layer', 'heading and footer', 'another frame'] as const;
    const checkoutJourneys = checkoutArrivals.flatMap(({ arrival, timings }) =>
        [...timings].flatMap(timing => checkoutPeerChanges.flatMap(peer => {
            const notice = arrival.startsWith('Refresh') || timing === 'after failed Refresh'
                || peer === 'same layer' || peer === 'heading and footer'
                || (timing === 'queued footer' && peer === 'another layer');
            return (notice ? ['Save draft', 'type again'] as const : ['automatic save'] as const)
                .map(continuation => ({ arrival, timing, peer, notice, continuation }));
        })),
    );

    async function checkCheckoutJourney({ arrival, timing, peer, notice, continuation }: (typeof checkoutJourneys)[number]) {
        const image = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const { ref, open, read, invoke, editFrameFile, frameId, siblingId, copies } = await checkoutStudioFixture(image);
        const siblingMarkup = '<h1>Heading</h1><h2>Footer</h2><h3>Note</h3><h4>Earlier</h4><h5>Later</h5>';
        await editFrameFile(siblingId, importDesignHtml(siblingMarkup));
        await editFrameFile(frameId, importDesignHtml('<h1>Pricing</h1><p>Agent layer</p>'));
        const opened = await open();
        const keys = ['heading', 'footer', 'note', 'earlier', 'later', 'pricing', 'agent'] as const;
        type Key = (typeof keys)[number];
        const initial: Record<Key, string> = {
            heading: 'Heading', footer: 'Footer', note: 'Note', earlier: 'Earlier', later: 'Later', pricing: 'Pricing', agent: 'Agent layer',
        };
        type Work = typeof opened.work;
        const places = {
            heading: [siblingId, 'h1'], footer: [siblingId, 'h2'], note: [siblingId, 'h3'],
            earlier: [siblingId, 'h4'], later: [siblingId, 'h5'], pricing: [frameId, 'h1'], agent: [frameId, 'p'],
        } as const;
        const content = (work: Work, key: Key) => {
            const [frame, tag] = places[key];
            const nodes = work.frames[frame]!.layerTree.nodes;
            const node = Object.values(nodes).find(item => item.kind === 'element' && item.tag === tag);
            if (node?.kind !== 'element') throw new Error(`Missing checkout layer ${key}`);
            return nodes[node.children[0]!]!;
        };
        const texts = (work: Work) => Object.fromEntries(keys.map(key => {
            const node = content(work, key);
            return [key, node.kind === 'text' ? node.text : undefined];
        }));
        const pageRetry = arrival === 'Retry after a page read';
        const explicitRefresh = arrival.startsWith('Refresh');
        const agentReturn = arrival === 'read on Agent return';
        const queuedFooter = timing === 'queued footer';
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        const releaseRead = Promise.withResolvers<void>();
        const releaseFooter = Promise.withResolvers<void>();
        onTestFinished(() => { releaseRead.resolve(); releaseFooter.resolve(); });
        const offline = new PluginError({ code: 'source_unavailable' });
        let holdRead = false;
        let holdFooter = false;
        let footerOnDisk = false;
        let retryRead: (() => Promise<void>) | undefined;
        let failEdit = false;
        let failRead = false;
        let receive!: Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
        const studio = await mountBlank({ opened, openWork: async () => {}, onStatus: status, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read && holdRead) {
                holdRead = false;
                await releaseRead.promise;
                if (pageRetry) throw offline;
            }
            if (id === DESIGN_ACTION_IDS.read && retryRead) {
                const read = retryRead;
                retryRead = undefined;
                await read();
            }
            if (id === DESIGN_ACTION_IDS.read && failRead) {
                failRead = false;
                throw offline;
            }
            if (id === DESIGN_ACTION_IDS.edit && failEdit) {
                failEdit = false;
                throw offline;
            }
            if (id === DESIGN_ACTION_IDS.edit && holdFooter) {
                holdFooter = false;
                const receipt = await invoke(id, value);
                footerOnDisk = true;
                await releaseFooter.promise;
                return receipt;
            }
            return invoke(id, value);
        }, hostApi: { publishCurrentUiContext() {}, openSideChat: async () => {},
            watchCurrentUiAction: async listener => { receive = listener; return { dispose() {} }; },
        } });
        const layer = (key: Key) => checkoutLayer(studio.host, places[key][0], `${places[key][1]}[data-sc-layer]`);
        const canvas = () => Object.fromEntries(keys.map(key => [key, layer(key)?.textContent]));
        const alert = () => studio.host.querySelector('.dce-repo-notice [role=alert]');
        const click = async (label: string) => {
            await vi.waitFor(() => expect(studio.button(label)?.disabled, label).toBe(false));
            await act(async () => studio.button(label).click());
        };
        const run = async (label: string) => {
            const action = status.mock.lastCall?.[1];
            expect(action?.label).toBe(label);
            await act(async () => action!.run());
        };
        const savedText = async (key: Key, text: string) => {
            await vi.waitFor(async () => expect(texts((await read()).work)[key]).toBe(text));
        };
        const mine: Partial<Record<Key, string>> = { earlier: 'Earlier twice' };
        const saved: Partial<Record<Key, string>> = { earlier: mine.earlier };
        const theirs: Partial<Record<Key, string>> = {};
        const typeText = async (key: Key, text: string) => {
            await typeCheckoutHeading(layer(key), text);
            mine[key] = text;
        };
        const peerEdits = async (afterFooter = false) => {
            const changes: Partial<Record<Key, string>> = {};
            if ((peer === 'another layer' || peer === 'heading and footer') && afterFooter === queuedFooter) {
                changes.footer = 'Peer footer';
            }
            if (!afterFooter && (peer === 'same layer' || peer === 'heading and footer')) changes.heading = 'Peer heading';
            if (!afterFooter && peer === 'another frame') changes.pricing = 'Peer pricing';
            if (!Object.keys(changes).length) return;
            Object.assign(theirs, changes);
            const { work } = await read();
            const frames = new Set<string>();
            for (const [key, text] of Object.entries(changes)) {
                const node = content(work, key as Key);
                if (node.kind !== 'text') throw new Error(`Missing text for ${key}`);
                node.text = text;
                frames.add(places[key as Key][0]);
            }
            for (const frame of frames) await editFrameFile(frame, work.frames[frame]!.layerTree);
        };
        const refreshFromMenu = async () => {
            await act(async () => studio.host.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
            await click('Refresh checkout');
        };
        const startRead = async () => {
            holdRead = true;
            if (!agentReturn) {
                // A checkout-only picture makes the write receipt perform a real scene read.
                const tree = (await read()).work.frames[frameId]!.layerTree;
                const pictureTree = importDesignHtml('<img alt="Checkout picture">');
                const picture = pictureTree.nodes[pictureTree.roots[0]!]!;
                if (picture.kind !== 'element') throw new Error('Expected the checkout picture');
                picture.assetId = image.assetId;
                await editFrameFile(frameId, { roots: [...tree.roots, ...pictureTree.roots], nodes: { ...tree.nodes, ...pictureTree.nodes } });
            }
            if (pageRetry) {
                await click('New page');
            } else if (agentReturn) {
                const current = await open();
                const frame = current.work.frames[frameId]!;
                const node = Object.entries(frame.layerTree.nodes).find(([, item]) => item.kind === 'text' && item.text === initial.agent)!;
                theirs.agent = 'Agent saved';
                const input = { ref, frameId, repoSaveBasis: current.repoSaveBasis, expectedFrameRevision: frame.frameRevision,
                    mutationId: 'agent-text', operations: [{ op: 'set_text', nodeId: node[0], text: theirs.agent }] };
                const result = await invoke(DESIGN_ACTION_IDS.edit, input, 'agent');
                await act(async () => receive({ action: DESIGN_ACTION_IDS.edit, input, result: result! }));
            } else {
                await click('Frame');
                await act(async () => studio.pressCanvas());
            }
        };

        await typeText('earlier', 'Earlier once');
        await savedText('earlier', 'Earlier once');
        await typeText('earlier', saved.earlier!);
        await savedText('earlier', saved.earlier!);
        if (timing === 'while saving') {
            holdFooter = true;
            await typeText('footer', 'My saved footer');
            await vi.waitFor(() => expect(footerOnDisk).toBe(true));
            saved.footer = mine.footer;
        }

        if (explicitRefresh) {
            failEdit = true;
            await typeText('note', 'My draft note');
            await act(async () => releaseFooter.resolve());
            await vi.waitFor(() => expect(alert()).not.toBeNull());
            if (arrival === 'Refresh after a failed Refresh' && timing === 'after failed Refresh') {
                failRead = true;
                await click('Refresh');
                await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
            }
            await typeText('heading', 'My heading');
            await peerEdits();
            if (arrival === 'Refresh after a failed Refresh' && timing !== 'after failed Refresh') {
                failRead = true;
                await click('Refresh');
                await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
            }
        } else {
            await startRead();
            if (timing === 'while saving') {
                await typeText('heading', 'My heading');
                // The footer is on disk, but its receipt is still on the way.
                await act(async () => releaseFooter.resolve());
            }
            await vi.waitFor(() => expect(holdRead, 'the write or Agent receipt started its read').toBe(false));
            if (queuedFooter) {
                holdFooter = true;
                await typeText('footer', 'My saved footer');
                saved.footer = mine.footer;
            }
            if (timing === 'while waiting' || queuedFooter) await typeText('heading', 'My heading');
            await peerEdits();
            await act(async () => releaseRead.resolve());
            if (pageRetry) {
                await vi.waitFor(() => expect(status.mock.lastCall?.[1]?.label).toBe('Retry'));
                if (timing === 'after failed Refresh') {
                    failRead = true;
                    await refreshFromMenu();
                    await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
                    await typeText('heading', 'My heading');
                }
                if (timing === 'while retrying') {
                    const readStarted = Promise.withResolvers<void>();
                    const resumeRead = Promise.withResolvers<void>();
                    onTestFinished(resumeRead.resolve);
                    retryRead = async () => {
                        readStarted.resolve();
                        await resumeRead.promise;
                    };
                    const retry = status.mock.lastCall?.[1];
                    await act(async () => { void retry!.run(); });
                    await readStarted.promise;
                    await typeText('heading', 'My heading');
                    expect.soft(canvas().heading).toBe('My heading');
                    await act(async () => resumeRead.resolve());
                } else if (queuedFooter) {
                    const retry = status.mock.lastCall?.[1];
                    expect(retry?.label).toBe('Retry');
                    // Its action settles after the queued footer's receipt returns.
                    await act(async () => { void retry!.run(); });
                } else await run('Retry');
            }
            if (queuedFooter) {
                await vi.waitFor(() => expect(footerOnDisk).toBe(true));
                await peerEdits(true);
                await act(async () => releaseFooter.resolve());
            }
        }

        const expectedDisk = { ...initial, ...saved, ...theirs };
        const structural = (work: Work) => ({ roots: work.roots, frames: Object.keys(work.frames).sort() });
        const beforeRecovery = structural((await read()).work);
        expect(beforeRecovery.roots).toHaveLength(opened.work.roots.length + Number(pageRetry));
        expect(beforeRecovery.frames).toHaveLength(Object.keys(opened.work.frames).length + Number(arrival === 'read after saving a frame'));
        if (!notice) {
            await savedText('heading', mine.heading!);
            expect(alert()).toBeNull();
            expect(texts((await read()).work)).toEqual({ ...expectedDisk, heading: mine.heading });
            await click('Undo');
            await savedText('heading', expectedDisk.heading);
            return;
        }

        await vi.waitFor(() => expect(Boolean(alert()) || status.mock.lastCall?.[1]?.label === 'Save draft').toBe(true));
        expect.soft(texts((await read()).work), 'Retry and the waiting queue preserve disk before consent').toEqual(expectedDisk);
        expect.soft(alert(), 'the recovery notice stays until Refresh').not.toBeNull();
        if (!alert()) return;
        if (!explicitRefresh) await typeText('note', 'My draft note');
        const expectedDraft = { ...initial, ...mine };
        expect.soft(canvas(), 'the draft remains on the canvas').toEqual(expectedDraft);
        expect.soft(alert()?.textContent).toContain('Your draft is still here.');
        expect.soft(alert()?.textContent).toContain('Use Undo afterward');
        await click('Save copy to Happier Home');
        await vi.waitFor(() => expect(copies.size).toBe(1));
        expect.soft(texts([...copies.values()][0]!.work), 'the copy contains the visible draft').toEqual(canvas());
        await click('Refresh');
        await vi.waitFor(() => expect(alert()).toBeNull());
        expect.soft(canvas(), 'Refresh loads the disk version').toEqual(expectedDisk);
        await click('Undo');
        expect.soft(canvas(), 'one Undo restores the whole draft').toEqual(expectedDraft);
        const unsaved = Object.fromEntries(Object.entries(mine).filter(([key]) => !Object.hasOwn(saved, key)));
        const afterSave = { ...expectedDisk, ...unsaved };
        if (continuation === 'Save draft') {
            await run('Save draft');
        } else {
            await typeText('later', 'One more edit');
            afterSave.later = mine.later!;
            await savedText('later', afterSave.later);
        }
        expect.soft(texts((await read()).work), 'save only unsaved changes').toEqual(afterSave);
        expect.soft(structural((await read()).work), 'keep already saved pages and frames').toEqual(beforeRecovery);
        if (continuation === 'type again') {
            await click('Undo');
            await savedText('later', expectedDisk.later);
            afterSave.later = expectedDisk.later;
        }
        const undoSave = async (key: 'footer' | 'agent') => {
            await click('Undo');
            await savedText(key, initial[key]);
            afterSave[key] = initial[key];
        };
        // A footer queued during the read saves after the Agent receipt.
        if (saved.footer && !theirs.footer && queuedFooter) await undoSave('footer');
        if (agentReturn) await undoSave('agent');
        if (saved.footer && !theirs.footer && !queuedFooter) await undoSave('footer');
        for (const earlier of ['Earlier once', initial.earlier]) {
            await click('Undo');
            await savedText('earlier', earlier);
            expect(texts((await read()).work), 'each earlier step is undone once').toEqual({ ...afterSave, earlier });
        }
        expect(studio.button('Undo').disabled).toBe(true);
    }

    it.each(checkoutJourneys)('keeps checkout draft and saved edits ($arrival, $timing, $peer, $continuation)', checkCheckoutJourney);

    it.each(['same frame', 'open text', 'changed sibling', 'unchanged sibling'] as const)('keeps waiting checkout text safe after adopting an Agent edit (%s)', async target => {
        const { ref, opened, read, invoke, editFrameFile, frameId, siblingId } = await checkoutStudioFixture();
        const reading = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        onTestFinished(() => release.resolve());
        let receive!: Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
        let held = false;
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        const studio = await mountBlank({ opened, onStatus: status, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read && !held) {
                held = true;
                reading.resolve();
                await release.promise;
            }
            return invoke(id, value);
        }, hostApi: { publishCurrentUiContext() {}, openSideChat: async () => {},
            watchCurrentUiAction: async listener => { receive = listener; return { dispose() {} }; },
        } });
        const frame = opened.work.frames[frameId]!;
        const heading = frame.layerTree.nodes[frame.layerTree.roots[0]!];
        if (heading?.kind !== 'element') throw new Error('Expected the pricing heading.');
        const input = { ref, frameId, repoSaveBasis: opened.repoSaveBasis, expectedFrameRevision: frame.frameRevision,
            mutationId: 'agent-pricing', operations: [{ op: 'set_text', nodeId: heading.children[0]!, text: 'Agent pricing' }] };
        const result = await invoke(DESIGN_ACTION_IDS.edit, input, 'agent');
        await act(async () => receive({ action: DESIGN_ACTION_IDS.edit, input, result: result! }));
        await reading.promise;
        const sameFrame = target === 'same frame' || target === 'open text';
        const editedId = sameFrame ? frameId : siblingId;
        const headingElement = () => checkoutLayer(studio.host, editedId, 'h1[data-sc-layer]');
        if (target === 'open text') {
            await act(async () => {
                headingElement().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
                headingElement().textContent = 'Local checkout';
            });
        } else await typeCheckoutHeading(headingElement(), 'Local checkout');
        if (target === 'changed sibling') {
            const peer = structuredClone(opened.work.frames[siblingId]!.layerTree);
            const text = Object.values(peer.nodes).find(node => node.kind === 'text')!;
            text.text = 'Peer checkout';
            await editFrameFile(siblingId, peer);
        }
        await act(async () => release.resolve());

        const stored = async (id: string) => Object.values((await read()).work.frames[id]!.layerTree.nodes)
            .find(node => node.kind === 'text');
        await studio.settle();
        if (target === 'open text') await act(async () => headingElement().dispatchEvent(new FocusEvent('blur')));
        await studio.settle();
        expect(await stored(frameId)).toMatchObject({ text: 'Agent pricing' });
        if (target === 'unchanged sibling') {
            await vi.waitFor(async () => expect(await stored(editedId)).toMatchObject({ text: 'Local checkout' }));
            return;
        }
        await vi.waitFor(async () => {
            if (!studio.button('Refresh')) expect(await stored(editedId)).toMatchObject({ text: 'Local checkout' });
        });
        const peerText = sameFrame ? 'Agent pricing' : 'Peer checkout';
        expect(await stored(editedId)).toMatchObject({ text: peerText });
        await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
        expect(headingElement().textContent).toBe('Local checkout');
        await act(async () => studio.button('Refresh').click());
        await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeNull());
        expect(await stored(editedId)).toMatchObject({ text: peerText });
        expect(headingElement().textContent).toBe(peerText);
        await act(async () => studio.button('Undo').click());
        expect(headingElement().textContent).toBe('Local checkout');
        expect(await stored(editedId)).toMatchObject({ text: peerText });
        const save = status.mock.lastCall?.[1];
        expect(save?.label).toBe('Save draft');
        await act(async () => save!.run());
        expect(await stored(editedId)).toMatchObject({ text: 'Local checkout' });
    });

    it('copies the waiting draft to Home after a checkout conflict', async () => {
        const { ref, opened, invoke, editFrameFile, frameId, siblingId, copies } = await checkoutStudioFixture();
        const reading = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        onTestFinished(() => release.resolve());
        let receive!: Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
        let held = false;
        const studio = await mountBlank({ opened, openWork: async () => {}, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read && !held) { held = true; reading.resolve(); await release.promise; }
            return invoke(id, value);
        }, hostApi: { publishCurrentUiContext() {}, openSideChat: async () => {},
            watchCurrentUiAction: async listener => { receive = listener; return { dispose() {} }; },
        } });
        const frame = opened.work.frames[frameId]!;
        const heading = frame.layerTree.nodes[frame.layerTree.roots[0]!];
        if (heading?.kind !== 'element') throw new Error('Expected the checkout layer.');
        const input = { ref, frameId, repoSaveBasis: opened.repoSaveBasis, expectedFrameRevision: frame.frameRevision,
            mutationId: 'agent-pricing', operations: [{ op: 'set_text', nodeId: heading.children[0]!, text: 'Agent pricing' }] };
        const result = await invoke(DESIGN_ACTION_IDS.edit, input, 'agent');
        await act(async () => receive({ action: DESIGN_ACTION_IDS.edit, input, result: result! }));
        await reading.promise;
        await typeCheckoutHeading(checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]'), 'Local checkout');
        const peer = structuredClone(opened.work.frames[siblingId]!.layerTree);
        Object.values(peer.nodes).find(node => node.kind === 'text')!.text = 'Peer checkout';
        await editFrameFile(siblingId, peer);
        await act(async () => release.resolve());
        await studio.settle();
        await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
        await act(async () => studio.button('Save copy to Happier Home').click());
        await vi.waitFor(() => expect(copies.size).toBe(1));
        const texts = Object.values([...copies.values()][0]!.work.frames[siblingId]!.layerTree.nodes).flatMap(n => n.kind === 'text' ? [n.text] : []);
        expect(texts).toContain('Local checkout');
        expect(checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]')?.textContent).toBe('Local checkout');
        expect(studio.host.querySelector('.dce-repo-notice')?.textContent).toContain('Your draft is still here.');
    });

    it.each(['without a prior save', 'after New page', 'after a viewport save'] as const)(
    'saves a restored heading beside hand-written text displaced by a peer edit (%s)', async priorSave => {
        const image = priorSave === 'without a prior save' ? undefined
            : createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const { open, invoke, frameId, siblingId, writeFrameHtml } = await checkoutStudioFixture(image);
        const html = (heading: string, footer: string) =>
            `<h1 data-node-id="heading">${heading}</h1><p>Pay with card</p><footer data-node-id="footer">${footer}</footer>`;
        await writeFrameHtml(siblingId, html('Checkout', 'Footer'));
        const opened = await open();
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        const restore = vi.fn();
        const structuralAction = priorSave === 'after New page' ? DESIGN_ACTION_IDS.pages : DESIGN_ACTION_IDS.viewports;
        let priorSaves = 0;
        let readFailed = false;
        const studio = await mountBlank({ opened, onStatus, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.restore) restore(value);
            if (id === DESIGN_ACTION_IDS.read && priorSaves && !readFailed) {
                readFailed = true;
                throw new PluginError({ code: 'network_error', message: 'Checkout read failed.' });
            }
            const result = await invoke(id, value);
            if (id === structuralAction) priorSaves++;
            return result;
        } });
        const layer = (tag: string) => checkoutLayer(studio.host, siblingId, `${tag}[data-sc-layer]`);
        const press = (label: string) => act(async () => studio.button(label).click());
        if (image) {
            await writeFrameHtml(frameId, `<img alt="Peer picture" data-design-asset-id="${image.assetId}" />`);
            if (priorSave === 'after New page') await press('New page');
            else await press('Add viewport');
            await vi.waitFor(() => expect(onStatus.mock.lastCall?.[1]?.label).toBe('Retry'));
            expect(priorSaves).toBe(1);
            expect(readFailed).toBe(true);
        }
        await writeFrameHtml(siblingId, html('Their heading', 'Their footer'));
        await typeCheckoutHeading(layer('h1'), 'My heading');
        if (image) {
            const retry = onStatus.mock.lastCall?.[1];
            expect(retry?.label).toBe('Retry');
            await act(async () => retry!.run());
        }
        await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));

        await press('Refresh');
        await vi.waitFor(() => expect(layer('h1').textContent).toBe('Their heading'));
        expect(layer('footer').textContent).toBe('Their footer');
        await press('Undo');
        expect(layer('h1').textContent).toBe('My heading');
        const save = onStatus.mock.lastCall?.[1];
        expect(save?.label).toBe('Save draft');
        await act(async () => save!.run());
        await studio.settle();

        const saved = await open();
        const texts = Object.values(saved.work.frames[siblingId]!.layerTree.nodes)
            .flatMap(node => node.kind === 'text' ? [node.text] : []).sort();
        expect({ texts, restoreRequests: restore.mock.calls.length, notice: studio.host.querySelector('.dce-repo-notice [role=alert]')?.textContent })
            .toEqual({ texts: ['My heading', 'Pay with card', 'Their footer'], restoreRequests: 1, notice: undefined });
        expect(saved.work.roots).toHaveLength(opened.work.roots.length + Number(priorSave === 'after New page'));
        if (priorSave === 'after a viewport save') {
            expect(saved.work.viewports).toContainEqual(expect.objectContaining({ id: 'vp-768', width: 768 }));
        }
        if (image) {
            expect(priorSaves).toBe(1);
            expect(saved.media?.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
        }
    });

    it.each(['Ask agent', 'Build this'] as const)('waits for the checkout draft to be saved before %s', async handoff => {
        const { opened, invoke, siblingId, read } = await checkoutStudioFixture();
        const layerId = opened.work.frames[siblingId]!.layerTree.roots[0]!;
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        const onImplementRepo = vi.fn<NonNullable<DesignEditorMountInput['onImplementRepo']>>(async () => {});
        const send = vi.fn(async (_value: JsonValue) => runSessionInputHandoffV1(SessionInputHandoffInputV1Schema.parse(_value), {
            async send() { throw new Error('Standalone feedback opens a draft.'); },
            async author() { return { ok: true, result: { kind: 'opened', draftId: 'feedback', destination: 'newSession' } }; },
        }));
        let refuse = true;
        const studio = await mountBlank({ opened, onStatus, onImplementRepo,
            hostApi: { openSideChat: async () => {}, publishCurrentUiContext() {} },
            editorOptions: { initialSelection: { frameId: siblingId, layerId },
                ...(handoff === 'Ask agent' ? { initialFeedback: { frameId: siblingId, layerId, audience: 'agent' } } : {}) },
            executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_ACTION_IDS.edit && refuse) throw new PluginError({ code: 'version_mismatch' });
                if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) return send(value);
                return invoke(id, value);
            },
        });
        const heading = () => checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]');
        const press = async () => {
            if (handoff === 'Build this') {
                if (!studio.button('Build this')) await act(async () => studio.button('Export / Code').click());
                await act(async () => studio.button('Build this').click());
            } else {
                const thread = studio.host.querySelector('.dce-thread')!;
                const field = thread.querySelector('textarea')!;
                await act(async () => {
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Review this heading.');
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                });
                await act(async () => thread.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click());
            }
            await studio.settle();
        };
        await typeCheckoutHeading(heading(), 'Revised checkout');
        await vi.waitFor(() => expect(studio.button('Save copy to Happier Home')).toBeDefined());
        expect(heading().textContent).toBe('Revised checkout');
        await press();
        expect(send).not.toHaveBeenCalled();
        expect(onImplementRepo).not.toHaveBeenCalled();
        expect(onStatus).toHaveBeenLastCalledWith('The checkout changed before this edit was saved.');
        expect(heading().textContent).toBe('Revised checkout');

        refuse = false;
        await act(async () => studio.button('Refresh').click());
        await vi.waitFor(() => expect(heading().textContent).toBe('Checkout'));
        await act(async () => studio.button('Undo').click());
        const saveDraft = onStatus.mock.lastCall?.[1];
        expect(saveDraft?.label).toBe('Save draft');
        await act(async () => saveDraft?.run());
        const saved = await read();
        expect(Object.values(saved.work.frames[siblingId]!.layerTree.nodes)).toContainEqual(
            expect.objectContaining({ kind: 'text', text: 'Revised checkout' }),
        );
        await press();
        if (handoff === 'Build this') {
            expect(onImplementRepo).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ ref: opened.ref, repoSaveBasis: saved.repoSaveBasis }), siblingId,
            );
        } else {
            expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                newSession: { kind: 'new', seed: expect.objectContaining({ currentUiContext: expect.objectContaining({
                    detail: expect.objectContaining({ repoSaveBasis: saved.repoSaveBasis }),
                }) }) },
            }));
        }
    });

    it('keeps a saved checkout footer when saving the rest of the draft', async () => {
        const image = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const { open, read, invoke, editFrameFile, frameId, siblingId } = await checkoutStudioFixture(image);
        await editFrameFile(siblingId, importDesignHtml('<h1 data-node-id="t">Checkout</h1><h2 data-node-id="f">Footer</h2><h3 data-node-id="n">Note</h3>'));
        const opened = await open();
        const tree = importDesignHtml('<img alt="Collaborator picture">');
        const picture = tree.nodes[tree.roots[0]!]!;
        if (picture.kind !== 'element') throw new Error('Expected the checkout layer.');
        picture.assetId = image.assetId;
        const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        const saving = Promise.withResolvers<void>(), releaseSave = Promise.withResolvers<void>();
        onTestFinished(() => { release.resolve(); releaseSave.resolve(); });
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        let page = false, readHeld = false, saveHeld = false;
        const studio = await mountBlank({ opened, onStatus, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.pages) page = true;
            if (id === DESIGN_ACTION_IDS.read && page && !readHeld) { readHeld = true; reading.resolve(); await release.promise; }
            if (id === DESIGN_ACTION_IDS.edit && !saveHeld) { saveHeld = true; saving.resolve(); await releaseSave.promise; }
            return invoke(id, value);
        } });
        const layer = (tag: string) => checkoutLayer(studio.host, siblingId, `${tag}[data-sc-layer]`);
        const stored = async () => Object.values((await read()).work.frames[siblingId]!.layerTree.nodes).flatMap(n => n.kind === 'text' ? [n.text] : []);
        await editFrameFile(frameId, tree);
        await act(async () => studio.button('New page').click());
        await reading.promise;
        await typeCheckoutHeading(layer('h2'), 'My footer');
        await typeCheckoutHeading(layer('h1'), 'My heading');
        const peer = structuredClone(opened.work.frames[siblingId]!.layerTree);
        for (const n of Object.values(peer.nodes)) if (n.kind === 'text' && n.text === 'Checkout') n.text = 'Peer checkout';
        await editFrameFile(siblingId, peer);
        await act(async () => release.resolve());
        await act(async () => { await saving.promise; });
        await typeCheckoutHeading(layer('h3'), 'My note');
        await act(async () => releaseSave.resolve());
        await studio.settle();
        await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
        expect(await stored()).toEqual(expect.arrayContaining(['Peer checkout', 'My footer']));
        await act(async () => studio.button('Refresh').click());
        await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeNull());
        await act(async () => studio.button('Undo').click());
        const saveDraft = onStatus.mock.lastCall?.[1];
        expect(saveDraft?.label).toBe('Save draft');
        await act(async () => saveDraft?.run());
        await studio.settle();
        const texts = await stored();
        expect(texts).toContain('My footer');
        expect(texts).toEqual(expect.arrayContaining(['My heading', 'My note']));
    });

    it('saves a readable unplaced checkout picture when another upload is missing and places it after reopening in Home', async () => {
        const placed = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const unplaced = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        const missing = createDesignPackageAssetV1('image/png', new Uint8Array([0]));
        const { ref, directory, opened, invoke, editFrameFile, siblingId, copies, readPaths } = await checkoutStudioFixture(placed, undefined, unplaced, missing);
        const unplacedFile = opened.repoSaveBasis.assetFiles![unplaced.assetId]!;
        const missingFile = opened.repoSaveBasis.assetFiles![missing.assetId]!;
        const unplacedReads = () => readPaths.filter(path => path.endsWith(unplacedFile)).length;
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        let reopened: Awaited<ReturnType<typeof mountBlank>> | undefined;
        let home: DesignArtifactEditorOpened | undefined;
        const studio = await mountBlank({ opened, onStatus, executeAction: async (id, value) =>
            id === 'discussion.list' ? emptyDiscussions : invoke(id, value),
        openWork: async artifactId => {
            home = { ...copies.get(artifactId)!, canEdit: true };
            reopened = await mountBlank({ opened: home, reopen: async () => home!, executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id !== DESIGN_ACTION_IDS.edit) throw new Error('Checkout unavailable after reopening the Home copy.');
                const edit = value as { frameId: string; operations: unknown; mutationId: string };
                const operations = DesignLayerEditBatchV1Schema.parse(edit.operations);
                const revision = { headerVersion: 1, bodyVersion: 2 };
                const { work, inverse } = editDesignWorkLayers(home!.work, edit.frameId, operations, revision.bodyVersion);
                home = { ...home!, work, revision };
                return { verdict: 'committed', mutationId: edit.mutationId, revision, frameRevision: work.frames[edit.frameId]!.frameRevision,
                    result: { inverse } };
            } });
        } });
        expect(unplacedReads()).toBe(0);
        await editFrameFile(siblingId, importDesignHtml('<h1 data-node-id="checkout-title">Peer checkout</h1>'));
        await typeCheckoutHeading(checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]'), 'Local checkout draft');
        await vi.waitFor(() => expect(studio.button('Save copy to Happier Home')).toBeDefined());
        expect(unplacedReads()).toBe(0);
        const { unlink, writeFile } = await import('node:fs/promises');
        const placedFile = opened.repoSaveBasis.assetFiles![placed.assetId]!;
        await writeFile(resolve(directory, ref.path, '..', placedFile), unplaced.bytes);
        await unlink(resolve(directory, ref.path, '..', missingFile));
        await act(async () => studio.button('Save copy to Happier Home').click());
        await vi.waitFor(() => expect(onStatus).toHaveBeenLastCalledWith(
            'Copy saved to Happier Home without unused uploads that couldn’t be read from the checkout.',
            expect.objectContaining({ label: 'Open' }),
        ));
        const copy = [...copies.values()][0]!;
        expect(copy.work.assets).toEqual([placed.assetId, unplaced.assetId]);
        expect(readPaths.filter(path => path.endsWith(missingFile))).toHaveLength(1);
        expect([placed, unplaced].map(asset => copy.media?.assets.get(asset.assetId)?.bytes)).toEqual(checkoutPictures);
        expect(unplacedReads()).toBe(1);

        await act(async () => onStatus.mock.lastCall![1]!.run());
        expect(checkoutLayer(reopened!.host, siblingId, 'h1').textContent).toBe('Local checkout draft');
        const panel = await openInsertPanel(reopened!.host, 'uploads');
        const source = `data:image/png;base64,${btoa(String.fromCharCode(...unplaced.bytes))}`;
        const choice = await vi.waitFor(() => {
            const found = [...panel.querySelectorAll<HTMLButtonElement>('button[aria-label="Image"]')]
                .find(button => button.querySelector('img')?.src === source);
            expect(found).toBeDefined();
            return found!;
        });
        await act(async () => choice.click());
        await vi.waitFor(() => expect(Object.values(home!.work.frames).flatMap(frame => Object.values(frame.layerTree.nodes)))
            .toContainEqual(expect.objectContaining({ tag: 'img', assetId: unplaced.assetId })));
        expect(unplacedReads()).toBe(1);
    });

    it.each(['already read', 'checkout offline', 'removed from checkout'] as const)(
        'saves a checkout recovery copy and reports missing unused uploads (%s)',
        async recovery => {
            const openUploads = recovery === 'already read';
            const image = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
            const { ref, directory, opened, invoke, siblingId, copies } = await checkoutStudioFixture(image);
            expect(opened.media?.assets.has(image.assetId) ?? false).toBe(false);
            let offline = false;
            let fullReads = 0;
            let completedFullReads = 0;
            const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
            const openWork = vi.fn(async (_artifactId: string) => {});
            const studio = await mountBlank({ opened, onStatus, openWork, executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                const demand = (value as { includeAssets?: boolean | { recover: string[] } }).includeAssets;
                const fullRead = id === DESIGN_ACTION_IDS.read && (demand === true || typeof demand === 'object');
                if (typeof demand === 'object') expect(demand.recover).toEqual([image.assetId]);
                if (fullRead) fullReads++;
                if (offline && (id === DESIGN_ACTION_IDS.edit || (recovery === 'checkout offline' && id === DESIGN_ACTION_IDS.read))) {
                    throw new PluginError({ code: 'source_unavailable', message: 'Checkout is offline.' });
                }
                const result = await invoke(id, value);
                if (fullRead) completedFullReads++;
                return result;
            } });
            if (openUploads) {
                const panel = await openInsertPanel(studio.host, 'uploads');
                await vi.waitFor(() => expect(panel.querySelector('img')?.src).toMatch(/^data:image\/png/));
                expect(fullReads).toBe(1);
                await act(async () => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
            }
            offline = true;
            await typeCheckoutHeading(checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]'), 'Offline draft');
            await vi.waitFor(() => expect(studio.button('Save copy to Happier Home')).toBeDefined());
            if (recovery === 'removed from checkout') {
                const { writeFile } = await import('node:fs/promises');
                const { decodeDesignRepoManifest } = await import('../artifacts/designRepoFormat.js');
                const file = resolve(directory, ref.path);
                const manifest = decodeDesignRepoManifest(await readFile(file)).value;
                delete manifest.assets[image.assetId];
                await writeFile(file, JSON.stringify(manifest));
            }
            expect(fullReads).toBe(openUploads ? 1 : 0);
            await act(async () => studio.button('Save copy to Happier Home').click());
            await vi.waitFor(() => expect(onStatus).toHaveBeenLastCalledWith(
                openUploads ? 'Copy saved to Happier Home.' : 'Copy saved to Happier Home without unused uploads that couldn’t be read from the checkout.',
                expect.objectContaining({ label: 'Open' }),
            ));
            expect(copies.size).toBe(1);
            const [artifactId, copy] = [...copies.entries()][0]!;
            expect(Object.values(copy.work.frames[siblingId]!.layerTree.nodes)).toContainEqual(
                expect.objectContaining({ kind: 'text', text: 'Offline draft' }),
            );
            expect(copy.work.assets).toEqual(openUploads ? [image.assetId] : []);
            expect(copy.media?.assets.get(image.assetId)?.bytes).toEqual(openUploads ? image.bytes : undefined);
            expect(fullReads).toBe(1);
            expect(completedFullReads).toBe(recovery === 'checkout offline' ? 0 : 1);
            await act(async () => onStatus.mock.lastCall![1]!.run());
            expect(openWork).toHaveBeenCalledWith(artifactId);
        },
    );

    it.each(['Uploads', 'Refresh checkout'] as const)('pairs checkout picture bytes with their observations after %s', async route => {
        const image = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const unused = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        const { writeFile } = await import('node:fs/promises');
        const { ref, directory, opened, invoke, siblingId, copies, read } = await checkoutStudioFixture(image, undefined, unused);
        const imageFile = opened.repoSaveBasis.assetFiles![image.assetId]!;
        const unusedFile = opened.repoSaveBasis.assetFiles![unused.assetId]!;
        expect(opened.media?.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
        expect(opened.media?.assets.has(unused.assetId)).toBe(false);
        await writeFile(resolve(directory, ref.path, '..', imageFile), unused.bytes);
        const peer = await read();
        expect(peer.repoSaveBasis.manifestHash).toBe(opened.repoSaveBasis.manifestHash);
        expect(peer.repoSaveBasis.files[imageFile]).not.toBe(opened.repoSaveBasis.files[imageFile]);
        let observed: typeof opened.repoSaveBasis | undefined;
        const studio = await mountBlank({ opened, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.edit) {
                observed = (value as { repoSaveBasis: typeof observed }).repoSaveBasis;
                throw new PluginError({ code: 'source_unavailable', message: 'Checkout is offline.' });
            }
            return invoke(id, value);
        } });
        if (route === 'Refresh checkout') {
            await act(async () => studio.host.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
            await act(async () => studio.button('Refresh checkout').click());
            await vi.waitFor(() => expect(studio.button('Insert')).toMatchObject({ disabled: false }));
        }
        const panel = await openInsertPanel(studio.host, 'uploads');
        await vi.waitFor(() => expect(panel.querySelectorAll('img')).toHaveLength(2));
        await act(async () => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await typeCheckoutHeading(checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]'), 'Offline draft');
        await vi.waitFor(() => expect(studio.button('Save copy to Happier Home')).toBeDefined());
        await act(async () => studio.button('Save copy to Happier Home').click());
        await vi.waitFor(() => expect(copies.size).toBe(1));
        const copy = [...copies.values()][0]!;
        const refreshed = route === 'Refresh checkout';
        expect(observed?.files[imageFile]).toBe((refreshed ? peer : opened).repoSaveBasis.files[imageFile]);
        expect(observed?.files[unusedFile]).toBe(peer.repoSaveBasis.files[imageFile]);
        expect(copy.media?.assets.get(unused.assetId)?.bytes).toEqual(unused.bytes);
        expect(copy.media?.assets.get(image.assetId)?.bytes).toEqual(refreshed ? unused.bytes : image.bytes);
    });

    it.each(['adds a page', 'replaces the unplaced picture, then Refresh'] as const)('lists every checkout picture after somebody else %s', async change => {
        const image = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const unused = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        const { readFile, writeFile } = await import('node:fs/promises');
        const { decodeDesignRepoManifest } = await import('../artifacts/designRepoFormat.js');
        const { ref, directory, opened, invoke, read } = await checkoutStudioFixture(image, undefined, unused);
        const unusedFile = opened.repoSaveBasis.assetFiles![unused.assetId]!;
        const studio = await mountBlank({ opened, executeAction: async (id, value) => id === 'discussion.list' ? emptyDiscussions : invoke(id, value) });
        const openUploads = async () => {
            const panel = await openInsertPanel(studio.host, 'uploads');
            await vi.waitFor(() => expect(panel.querySelectorAll('img')).toHaveLength(2));
            await act(async () => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        };
        if (change === 'adds a page') {
            const file = resolve(directory, ref.path);
            const manifest = decodeDesignRepoManifest(await readFile(file)).value;
            manifest.nodes['peer-page'] = { kind: 'screen', title: 'Peer page', children: [] };
            manifest.roots.push('peer-page');
            await writeFile(file, JSON.stringify(manifest));
            expect((await read()).repoSaveBasis.manifestHash).not.toBe(opened.repoSaveBasis.manifestHash);
        } else {
            await openUploads();
            await writeFile(resolve(directory, ref.path, '..', unusedFile), image.bytes);
            await act(async () => studio.host.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
            await act(async () => studio.button('Refresh checkout').click());
            await vi.waitFor(() => expect(studio.button('Insert')).toMatchObject({ disabled: false }));
        }
        await openUploads();
    });

    it.each(['font', 'Reset picture'] as const)('keeps the inserted template’s %s in an offline checkout recovery copy', async choice => {
        const work = createPricingWork();
        const sourceFrame = 'pricing-page';
        const frame = work.frames[sourceFrame]!;
        const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50));
        const face = { family: 'Recovery Serif', assetId: font.assetId };
        const registeredFonts = Object.assign(new Set<{ family: string; source: ArrayBuffer }>(), {
            addEventListener() {}, removeEventListener() {},
        });
        if (choice === 'font') {
            const previous = Object.getOwnPropertyDescriptor(document, 'fonts');
            const originalFontFace = globalThis.FontFace;
            Object.defineProperty(document, 'fonts', { configurable: true, value: registeredFonts });
            vi.stubGlobal('FontFace', class {
                constructor(readonly family: string, readonly source: ArrayBuffer) {}
                async load() { return this; }
            });
            onTestFinished(() => {
                if (previous) Object.defineProperty(document, 'fonts', previous);
                else Reflect.deleteProperty(document, 'fonts');
                vi.stubGlobal('FontFace', originalFontFace);
            });
        }
        const original = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const active = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        if (choice === 'font') {
            frame.layerTree = importDesignHtml('<h1 style="font-family: Recovery Serif">Template headline</h1>');
            work.assets = [font.assetId];
        } else {
            const placed = placeDesignBlock({ id: 'hero', revision: 1, title: 'Hero',
                parameters: [{ key: 'photo', kind: 'image', label: 'Photo', required: false }],
                layerTree: { roots: ['photo'], nodes: { photo: { kind: 'element', namespace: 'html', tag: 'img', children: [],
                    attributes: { alt: 'Template picture', 'data-design-param': 'photo' }, styles: {}, assetId: original.assetId } } },
            }, 'library', id => 'placed-' + id);
            const id = placed.layerTree.roots[0]!;
            const layer = placed.layerTree.nodes[id]!;
            if (layer.kind !== 'element') throw new Error('Expected the placed picture.');
            frame.layerTree = { ...placed.layerTree, nodes: { [id]: { ...layer, assetId: active.assetId } } };
            work.parameters = placed.parameters;
            work.assets = [original.assetId, active.assetId];
        }
        const template = encodeDesignPackageV1({ snapshot: JSON.stringify(work),
            assets: choice === 'font' ? [font] : [original, active], fontFaces: choice === 'font' ? [face] : [] });
        const { open, read, invoke, editFrameFile, frameId, siblingId, copies } = await checkoutStudioFixture(choice === 'font' ? undefined : active, template);
        if (choice === 'Reset picture') {
            const tree = importDesignHtml('<img alt="Already loaded">');
            const layer = tree.nodes[tree.roots[0]!]!;
            if (layer.kind !== 'element') throw new Error('Expected a picture.');
            layer.assetId = active.assetId;
            await editFrameFile(frameId, tree);
        }
        const opened = await open();
        let offline = false;
        const placement = Promise.withResolvers<unknown>();
        const studio = await mountBlank({ opened, readTemplate: async () => ({ work, revision: { headerVersion: 1, bodyVersion: 1 } }), executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === 'artifact.list') return { items: [{ artifactId: 'template', access: 'owner', filing: {}, header: { kind: work.kind, title: 'Launch kit' } }], nextCursor: null };
            if (offline && (id === DESIGN_ACTION_IDS.edit || id === DESIGN_ACTION_IDS.read)) {
                throw new PluginError({ code: 'source_unavailable', message: 'Checkout is offline.' });
            }
            const result = invoke(id, value);
            if (id === DESIGN_ACTION_IDS.frame) void result.then(placement.resolve, placement.resolve);
            return result;
        } });
        const panel = await openInsertPanel(studio.host, 'templates');
        await act(async () => (await vi.waitFor(() => insertChoice(panel, 'Launch kit'))).click());
        const insert = [...panel.querySelectorAll('button')].find(button => button.textContent?.trim() === `Insert all ${Object.keys(work.frames).length}`)!;
        await act(async () => insert.click());
        const receipt = await placement.promise;
        expect(receipt).toMatchObject({ frameIds: expect.any(Array) });
        const saved = await read();
        await vi.waitFor(() => expect([...studio.host.querySelectorAll('[data-dce-placement]')].some(node =>
            Object.keys(saved.work.frames).filter(id => !opened.work.frames[id]).some(id =>
                node.getAttribute('data-dce-placement')?.startsWith(id + ':')))).toBe(true));
        const inserted = Object.keys(saved.work.frames).filter(id => !opened.work.frames[id]);
        expect(inserted, studio.host.dataset.status).toHaveLength(Object.keys(work.frames).length);
        const required = choice === 'font' ? font : original;
        expect(saved.media?.assets).toContainEqual(expect.objectContaining({ assetId: required.assetId }));
        if (choice === 'font') {
            const headline = inserted.map(id => checkoutLayer(studio.host, id, 'h1')).find(node => node?.textContent === 'Template headline');
            expect(headline).toBeDefined();
            expect.soft([...registeredFonts].find(registered => registered.family === face.family)?.source)
                .toEqual(font.bytes.slice().buffer);
        }
        offline = true;
        await typeCheckoutHeading(checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]'), 'Offline draft');
        await vi.waitFor(() => expect(studio.button('Save copy to Happier Home')).toBeDefined());
        await act(async () => studio.button('Save copy to Happier Home').click());
        await vi.waitFor(() => expect(copies.size).toBe(1));
        const copy = [...copies.values()][0]!;
        expect(copy.media?.assets.get(required.assetId)?.bytes).toEqual(required.bytes);
        if (choice === 'font') expect(copy.media?.fontFaces).toContainEqual(face);
        else {
            const { planDesignPlacementParameterReset } = await import('../artifacts/designParameters.js');
            const id = inserted.find(id => Object.values(copy.work.frames[id]!.layerTree.nodes)
                .some(node => node.kind === 'element' && node.assetId === active.assetId))!;
            const root = copy.work.frames[id]!.layerTree.roots[0]!;
            const plan = planDesignPlacementParameterReset(copy.work, id, root, work.parameters![0]!.key);
            expect(plan.operations).toContainEqual(expect.objectContaining({ op: 'set_asset', assetId: original.assetId }));
        }
    });

    it('recovers the chosen checkout picture after a refused Replace behind New page', async () => {
        const original = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const peer = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        const local = createDesignPackageAssetV1('image/png', Uint8Array.from(
            atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), char => char.charCodeAt(0)));
        const { open, invoke, editFrameFile, frameId, copies } = await checkoutStudioFixture(original, undefined, peer);
        const opened = await open();
        const nodeId = opened.work.frames[frameId]!.layerTree.roots[0]!;
        const withPeer = structuredClone(opened.work.frames[frameId]!.layerTree);
        const layer = withPeer.nodes[nodeId];
        if (layer?.kind !== 'element') throw new Error('Expected the original picture.');
        layer.assetId = peer.assetId;

        const pageSaved = Promise.withResolvers<void>();
        const releasePage = Promise.withResolvers<void>();
        onTestFinished(releasePage.resolve);
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        let replaceCalls = 0;
        const studio = await mountBlank({ opened, onStatus: status, editorOptions: { initialSelection: { frameId, layerId: nodeId } },
            executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_ACTION_IDS.edit) replaceCalls++;
                const result = await invoke(id, value);
                if (id === DESIGN_ACTION_IDS.pages) {
                    pageSaved.resolve();
                    await releasePage.promise;
                }
                return result;
            },
        });
        const press = (label: string) => act(async () => studio.button(label).click());
        const source = () => checkoutLayer(studio.host, frameId, 'img')?.getAttribute('src');
        const url = (asset: ReturnType<typeof createDesignPackageAssetV1>) => 'data:image/png;base64,' + btoa(String.fromCharCode(...asset.bytes));
        const storedPicture = async () => {
            const saved = await open();
            const image = saved.work.frames[frameId]!.layerTree.nodes[nodeId];
            return image?.kind === 'element' && image.assetId ? saved.media?.assets.get(image.assetId)?.bytes : undefined;
        };
        expect(source()).toBe(url(original));
        await editFrameFile(frameId, withPeer);
        await press('New page');
        await pageSaved.promise;
        expect(await storedPicture()).toEqual(peer.bytes);
        await act(async () => [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        await press('Replace image');
        const picker = studio.host.querySelector<HTMLInputElement>('.dci input[aria-label="Replace image file"]')!;
        const file = new File([local.bytes.slice()], 'chosen.png', { type: 'image/png' });
        Object.defineProperty(file, 'arrayBuffer', { value: async () => local.bytes.slice().buffer });
        Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
        await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
        expect(replaceCalls).toBe(0);
        expect.soft(source(), 'the waiting Replace preview').toBe(url(local));

        await act(async () => releasePage.resolve());
        await vi.waitFor(async () => {
            if (studio.button('Refresh')?.disabled === false) return;
            expect(replaceCalls).toBeGreaterThan(0);
            expect(await storedPicture()).toEqual(local.bytes);
        });
        expect(await storedPicture(), 'the peer picture after the queue settles').toEqual(peer.bytes);
        expect(studio.host.querySelector('.dce-repo-notice [role=alert]')?.textContent)
            .toContain('The checkout changed before this edit was saved.');
        expect.soft(source(), 'the refused draft').toBe(url(local));

        await press('Save copy to Happier Home');
        await vi.waitFor(() => expect(copies.size).toBe(1));
        expect.soft([...copies.values()][0]?.media?.assets.get(local.assetId)?.bytes, 'the copied draft').toEqual(local.bytes);
        await press('Refresh');
        const pricing = [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-pg')]
            .find(tab => tab.querySelector('.t')?.textContent === opened.work.nodes.pricing!.title);
        if (!source() && pricing) await act(async () => pricing.click());
        await vi.waitFor(() => expect(source()).toBe(url(peer)));
        expect(status.mock.lastCall?.[0]).toContain('Undo can restore your draft.');
        await press('Undo');
        expect.soft(source(), 'the restored draft').toBe(url(local));
        expect(await storedPicture()).toEqual(peer.bytes);
        const saveDraft = status.mock.lastCall?.[1];
        expect(saveDraft?.label).toBe('Save draft');
        await act(async () => saveDraft!.run());
        expect.soft(await storedPicture(), 'the saved draft in the current manifest').toEqual(local.bytes);
        expect.soft(source(), 'the saved draft on canvas').toBe(url(local));
    });

    it.each(['queued', 'slow choice', 'sibling'] as const)('preserves a checkout picture during Replace (%s)', async change => {
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-replacement', revokeObjectURL() {},
        }));
        const [bytes, replacement] = checkoutPictures;
        const old = createDesignPackageAssetV1('image/png', bytes!);
        const peer = createDesignPackageAssetV1('image/png', replacement!);
        const local = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), char => char.charCodeAt(0));
        const { ref, open, read, invoke, editFrameFile, frameId, copies } = await checkoutStudioFixture(old);
        const tree = importDesignHtml('<img data-node-id="photo" alt="Photo">');
        const layer = tree.nodes[tree.roots[0]!]!;
        if (layer.kind !== 'element') throw new Error('Expected a picture.');
        layer.assetId = old.assetId;
        await editFrameFile(frameId, tree);
        const opened = await open();
        const nodeId = opened.work.frames[frameId]!.layerTree.roots[0]!;
        const waiting = Promise.withResolvers<void>();
        const picked = Promise.withResolvers<void>();
        const finishPick = Promise.withResolvers<ArrayBuffer>();
        onTestFinished(() => finishPick.resolve(local.buffer));
        const release = Promise.withResolvers<void>();
        onTestFinished(release.resolve);
        let receive!: Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
        let edit: Promise<unknown> | undefined;
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        const studio = await mountBlank({ opened, onStatus: status,
            editorOptions: { initialSelection: { frameId, layerId: nodeId } }, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read) {
                waiting.resolve();
                await release.promise;
            }
            const result = invoke(id, value);
            if (id === DESIGN_ACTION_IDS.edit) edit = result;
            return result;
        }, hostApi: { publishCurrentUiContext() {}, openSideChat: async () => {},
            watchCurrentUiAction: async listener => { receive = listener; return { dispose() {} }; },
        } });
        await act(async () => [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        await act(async () => studio.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
        const peerFrame = change === 'sibling' ? 'checkout' : frameId;
        const siblingTitle = opened.work.frames.checkout!.layerTree.roots[0]!;
        const peerInput = { ref, frameId: peerFrame, repoSaveBasis: opened.repoSaveBasis,
            expectedFrameRevision: opened.work.frames[peerFrame]!.frameRevision, mutationId: 'peer-picture',
            ...(change === 'sibling'
                ? { operations: [{ op: 'set_attributes', nodeId: siblingTitle, attributes: { title: 'Peer' } }] }
                : { operations: [{ op: 'set_asset', nodeId, assetId: peer.assetId }],
                    image: { mime: peer.mime, data: btoa(String.fromCharCode(...peer.bytes)) } }),
        };
        const written = await invoke(DESIGN_ACTION_IDS.edit, peerInput, 'agent');
        await act(async () => receive({ action: DESIGN_ACTION_IDS.edit, input: peerInput, result: written! }));
        await waiting.promise;

        const picker = studio.host.querySelector<HTMLInputElement>('.dci input[aria-label="Replace image file"]')!;
        const file = new File([local], 'chosen.png', { type: 'image/png' });
        Object.defineProperty(file, 'arrayBuffer', { value: async () => { picked.resolve(); return finishPick.promise; } });
        Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
        await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
        await picked.promise;
        if (change !== 'slow choice') await act(async () => finishPick.resolve(local.buffer));
        await act(async () => release.resolve());
        if (change === 'slow choice') {
            await vi.waitFor(() => expect(checkoutLayer(studio.host, frameId, 'img')?.getAttribute('src'))
                .toBe('data:image/png;base64,' + btoa(String.fromCharCode(...peer.bytes))));
            await act(async () => finishPick.resolve(local.buffer));
        }
        await vi.waitFor(() => expect(edit || studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeTruthy());
        if (edit) await act(async () => { await edit; });
        const added = createDesignPackageAssetV1('image/png', local);
        const saved = await read();
        const expected = change === 'sibling' ? added : peer;
        expect(saved.work.frames[frameId]!.layerTree.nodes[nodeId]).toMatchObject({ assetId: expected.assetId });
        expect(saved.media?.assets).toContainEqual(expect.objectContaining({
            assetId: expected.assetId, base64: btoa(String.fromCharCode(...expected.bytes)),
        }));
        if (change === 'sibling') {
            expect(saved.work.frames.checkout!.layerTree.nodes[siblingTitle]).toMatchObject({ attributes: { title: 'Peer' } });
        } else {
            expect(edit).toBeUndefined();
            const src = () => checkoutLayer(studio.host, frameId, 'img')?.getAttribute('src');
            const localUrl = 'data:image/png;base64,' + btoa(String.fromCharCode(...added.bytes));
            expect.soft(src(), 'the refused picture').toBe(localUrl);
            await act(async () => studio.button('Save copy to Happier Home').click());
            await vi.waitFor(() => expect(copies.size).toBe(1));
            expect([...copies.values()][0]?.media?.assets.get(added.assetId)?.bytes).toEqual(added.bytes);
            await act(async () => studio.button('Refresh').click());
            await vi.waitFor(() => expect(src()).toBe('data:image/png;base64,' + btoa(String.fromCharCode(...peer.bytes))));
            await act(async () => studio.button('Undo').click());
            expect(src()).toBe(localUrl);
            expect((await open()).work.frames[frameId]!.layerTree.nodes[nodeId]).toMatchObject({ assetId: peer.assetId });
            const saveDraft = status.mock.lastCall?.[1];
            expect(saveDraft?.label).toBe('Save draft');
            await act(async () => saveDraft!.run());
            const restored = await open();
            expect(restored.work.frames[frameId]!.layerTree.nodes[nodeId]).toMatchObject({ assetId: added.assetId });
            expect(restored.media?.assets.get(added.assetId)?.bytes).toEqual(added.bytes);
        }
    });

    it.each(['local', 'peer', 'unplaced picture'] as const)('settles a second checkout Replace while the first saves (%s)', async change => {
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-replacement', revokeObjectURL() {},
        }));
        const [beforeBytes, firstBytes] = checkoutPictures;
        const before = createDesignPackageAssetV1('image/png', beforeBytes!);
        const first = createDesignPackageAssetV1('image/png', firstBytes!);
        const second = createDesignPackageAssetV1('image/png', Uint8Array.from(
            atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), char => char.charCodeAt(0)));
        const { ref, open, read, invoke, editFrameFile, frameId, copies } = await checkoutStudioFixture(before, undefined, change === 'unplaced picture' ? second : undefined);
        const tree = importDesignHtml('<img data-node-id="photo" alt="Photo">');
        const layer = tree.nodes[tree.roots[0]!]!;
        if (layer.kind !== 'element') throw new Error('Expected a picture.');
        layer.assetId = before.assetId;
        await editFrameFile(frameId, tree);
        const opened = await open();
        const nodeId = opened.work.frames[frameId]!.layerTree.roots[0]!;
        const firstSaved = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        onTestFinished(release.resolve);
        let writes = 0;
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        const studio = await mountBlank({ opened, onStatus: status, editorOptions: { initialSelection: { frameId, layerId: nodeId } },
            executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                const held = id === DESIGN_ACTION_IDS.edit && ++writes === 1;
                const result = await invoke(id, value);
                if (held) {
                    firstSaved.resolve();
                    await release.promise;
                }
                return result;
            },
        });
        await act(async () => [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        const replace = () => act(async () => studio.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
        const pick = (asset: DesignPackageAssetV1) => act(async () => {
            const picker = studio.host.querySelector<HTMLInputElement>('.dci input[aria-label="Replace image file"]')!;
            const file = new File([asset.bytes.slice()], 'chosen.png', { type: 'image/png' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => asset.bytes.slice().buffer });
            Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
            picker.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const savedLayer = async () => (await read()).work.frames[frameId]!.layerTree.nodes[nodeId];
        await replace();
        await pick(first);
        await firstSaved.promise;
        expect(await savedLayer()).toMatchObject({ assetId: first.assetId });
        expect(checkoutLayer(studio.host, frameId, 'img')?.getAttribute('src'))
            .toBe('data:image/png;base64,' + btoa(String.fromCharCode(...first.bytes)));
        if (change === 'peer') {
            const current = await open();
            await invoke(DESIGN_ACTION_IDS.edit, { ref, frameId, repoSaveBasis: current.repoSaveBasis,
                expectedFrameRevision: current.work.frames[frameId]!.frameRevision, mutationId: 'peer-between-replacements',
                operations: [{ op: 'set_asset', nodeId, assetId: before.assetId }],
                image: { mime: before.mime, data: btoa(String.fromCharCode(...before.bytes)) },
            }, 'agent');
            expect(await savedLayer()).toMatchObject({ assetId: before.assetId });
        }
        if (change === 'unplaced picture') {
            const current = await read();
            expect(current.work.assets).toContain(second.assetId);
            expect(current.media?.assets.some(asset => asset.assetId === second.assetId)).toBe(false);
        }
        // A person can close the first picker and start Replace again while its save is still running.
        await act(async () => studio.button('Cancel')!.click());
        await replace();
        await pick(second);
        const src = () => checkoutLayer(studio.host, frameId, 'img')?.getAttribute('src');
        const secondUrl = 'data:image/png;base64,' + btoa(String.fromCharCode(...second.bytes));
        expect(src()).toBe(secondUrl);
        expect(writes).toBe(1);
        await act(async () => release.resolve());
        if (change === 'peer') {
            await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).not.toBeNull());
            expect(await savedLayer()).toMatchObject({ assetId: before.assetId });
            expect.soft(src(), 'the refused second picture').toBe(secondUrl);
            await act(async () => studio.button('Save copy to Happier Home').click());
            expect.soft([...copies.values()][0]?.media?.assets.get(second.assetId)?.bytes).toEqual(second.bytes);
            await act(async () => studio.button('Refresh').click());
            await vi.waitFor(() => expect(src()).toBe('data:image/png;base64,' + btoa(String.fromCharCode(...before.bytes))));
            await act(async () => studio.button('Undo').click());
            expect.soft(src(), 'the restored second picture').toBe(secondUrl);
            expect(await savedLayer()).toMatchObject({ assetId: before.assetId });
            const saveDraft = status.mock.lastCall?.[1];
            expect(saveDraft?.label).toBe('Save draft');
            await act(async () => saveDraft!.run());
            const restored = await open();
            expect(restored.work.frames[frameId]!.layerTree.nodes[nodeId]).toMatchObject({ assetId: second.assetId });
            expect(restored.media?.assets.get(second.assetId)?.bytes).toEqual(second.bytes);
            return;
        }
        await vi.waitFor(async () => expect(await savedLayer()).toMatchObject({ assetId: second.assetId }));
        const saved = await read();
        expect(saved.media?.assets).toContainEqual(expect.objectContaining({
            assetId: second.assetId, base64: btoa(String.fromCharCode(...second.bytes)),
        }));
        expect(studio.host.querySelector('[role=alert]')).toBeNull();
        for (const asset of [first, before]) {
            await act(async () => {
                const undo = studio.button('Undo')!;
                expect(undo.disabled).toBe(false);
                undo.click();
            });
            await vi.waitFor(async () => expect(await savedLayer()).toMatchObject({ assetId: asset.assetId }));
        }
    });

    it('can save an offline checkout draft with the Reset picture adopted by New page', async () => {
        const original = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const active = createDesignPackageAssetV1('image/png', checkoutPictures[1]!);
        const unused = createDesignPackageAssetV1('image/gif', Uint8Array.of(71, 73, 70, 56, 57, 97));
        const picture = (assetId: string) => {
            const placed = placeDesignBlock({ id: 'hero', revision: 1, title: 'Hero',
                parameters: [{ key: 'photo', kind: 'image', label: 'Photo', required: false }],
                layerTree: { roots: ['photo'], nodes: { photo: { kind: 'element', namespace: 'html', tag: 'img', children: [],
                    attributes: { alt: 'Template picture', 'data-design-param': 'photo' }, styles: {}, assetId } } },
            }, 'library', id => 'placed-' + id);
            const layer = placed.layerTree.nodes['placed-photo'];
            if (layer?.kind !== 'element') throw new Error('Expected the placed picture.');
            layer.assetId = active.assetId;
            return placed;
        };
        const beforePlacement = picture(active.assetId);
        const fixture = await checkoutStudioFixture(active, undefined, original, unused, work => {
            work.frames['pricing-page']!.layerTree = beforePlacement.layerTree;
            work.parameters = beforePlacement.parameters;
        });
        const opened = await fixture.open();
        expect([...opened.media!.assets.keys()]).toEqual([active.assetId]);
        let offline = false;
        const reads: string[][] = [];
        const pages: unknown[] = [];
        const studio = await mountBlank({ opened, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.builtList) return { builds: [] };
            if (offline && (id === DESIGN_ACTION_IDS.edit || id === DESIGN_ACTION_IDS.read)) {
                throw new PluginError({ code: 'source_unavailable', message: 'Checkout is offline.' });
            }
            const result = await fixture.invoke(id, value);
            if (id === DESIGN_ACTION_IDS.pages) pages.push(result);
            if (id === DESIGN_ACTION_IDS.read) {
                const current = DesignRepoWorkReadResultSchema.parse(result);
                reads.push(current.media?.assets.map(asset => asset.assetId) ?? []);
            }
            return result;
        } });
        const listPages = () => [...studio.host.querySelectorAll<HTMLButtonElement>('button.dce-pg')];
        const before = listPages().length;
        const previousPage = listPages().findIndex(button => button.classList.contains('on'));
        expect(previousPage).toBeGreaterThanOrEqual(0);
        await fixture.editFrameFile(fixture.frameId, picture(original.assetId).layerTree);
        await fixture.editFrameFile(fixture.siblingId, importDesignHtml('<h1>Checkout</h1><p>Peer footer</p>'));
        await act(async () => studio.button('New page').click());
        await vi.waitFor(() => expect(listPages()).toHaveLength(before + 1));
        expect(pages).toHaveLength(1);
        await act(async () => listPages()[previousPage]!.click());
        offline = true;
        expect(checkoutLayer(studio.host, fixture.siblingId, 'p')?.textContent).toBe('Peer footer');
        await typeCheckoutHeading(checkoutLayer(studio.host, fixture.siblingId, 'h1'), 'Offline draft');
        await vi.waitFor(() => expect(studio.button('Save copy to Happier Home')).toBeDefined());
        await act(async () => studio.button('Save copy to Happier Home').click());
        await vi.waitFor(() => expect(fixture.copies.size, studio.host.dataset.status).toBe(1));
        const copy = [...fixture.copies.values()][0]!;
        expect(copy.media?.assets.get(original.assetId)?.bytes).toEqual(original.bytes);
        expect(Object.values(copy.work.frames[fixture.siblingId]!.layerTree.nodes))
            .toContainEqual({ kind: 'text', text: 'Peer footer' });
        const home = await createDesignMixFixture({ pictures: [...copy.media!.assets.values()] });
        onTestFinished(() => home.dispose());
        home.advance('destination', copy.work);
        const reopen = async () => {
            const opened = await readDesignWorkDocument((action, input) => home.executeNative(action, input), {
                async read({ artifactId, revision }) { return home.storedBodyAt(artifactId, revision).bytes!; },
                async releaseRead() {},
                async readDesignCover() { throw new Error('Unexpected cover read'); },
                async saveDesignCover() { throw new Error('Unexpected cover write'); },
            }, 'destination', {}, { signal: new AbortController().signal });
            return { ...opened, artifactId: 'destination', revision: opened.artifact.revision, title: 'Saved copy', canEdit: true };
        };
        const frameId = fixture.frameId;
        const layerId = copy.work.frames[frameId]!.layerTree.roots[0]!;
        const reopened = await mountBlank({
            opened: await reopen(), reopen, editorOptions: { initialSelection: { frameId, layerId } },
            executeAction: async (id, value) => {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === DESIGN_BLOCK_ACTION_IDS.list) return { blocks: [], revision: { headerVersion: 1, bodyVersion: 1 } };
                return home.invoke(id, value);
            },
        });
        await act(async () => reopened.button('Reset Photo').click());
        await vi.waitFor(async () => {
            const reset = await reopen();
            expect(reset.work.frames[frameId]!.layerTree.nodes[layerId]).toMatchObject({ assetId: original.assetId });
            expect(reset.media?.assets.get(original.assetId)?.bytes).toEqual(original.bytes);
        });
        expect(checkoutLayer(studio.host, fixture.siblingId, 'h1')?.textContent).toBe('Offline draft');
        expect(copy.media?.assets.get(active.assetId)?.bytes).toEqual(active.bytes);
        expect(copy.media?.assets.has(unused.assetId)).toBe(false);
        expect(reads.some(ids => ids.includes(unused.assetId))).toBe(false);
        expect(pages).toHaveLength(1);
    });

    it('retries the read after a committed checkout picture Undo', async () => {
        const [bytes, replacement] = checkoutPictures;
        const old = createDesignPackageAssetV1('image/png', bytes!);
        const next = createDesignPackageAssetV1('image/png', replacement!);
        const { ref, open, read, invoke, editFrameFile, frameId } = await checkoutStudioFixture(old);
        const tree = importDesignHtml('<img data-node-id="photo" alt="Photo">');
        const layer = tree.nodes[tree.roots[0]!]!;
        if (layer.kind !== 'element') throw new Error('Expected a picture.');
        layer.assetId = old.assetId;
        await editFrameFile(frameId, tree);
        const opened = await open();
        const nodeId = opened.work.frames[frameId]!.layerTree.roots[0]!;
        const status = vi.fn<DesignEditorMountInput['onStatus']>();
        let receive!: Parameters<NonNullable<PluginUiHostApi['watchCurrentUiAction']>>[0];
        let failRead = false;
        let edits = 0;
        let editOutcome: unknown;
        const studio = await mountBlank({ opened, onStatus: status, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.edit) {
                edits++;
                const result = invoke(id, value);
                void result.then(value => { editOutcome = value; }, error => { editOutcome = error; });
                return result;
            }
            if (id === DESIGN_ACTION_IDS.read && failRead) {
                failRead = false;
                throw new PluginError({ code: 'network_error', message: 'Checkout could not be opened.' });
            }
            return invoke(id, value);
        }, hostApi: { publishCurrentUiContext() {}, openSideChat: async () => {},
            watchCurrentUiAction: async listener => { receive = listener; return { dispose() {} }; },
        } });
        const input = { ref, frameId, repoSaveBasis: opened.repoSaveBasis, expectedFrameRevision: opened.work.frames[frameId]!.frameRevision,
            mutationId: 'agent-picture', operations: [{ op: 'set_asset', nodeId, assetId: next.assetId }],
            image: { mime: next.mime, data: btoa(String.fromCharCode(...next.bytes)) } };
        const result = await invoke(DESIGN_ACTION_IDS.edit, input, 'agent');
        await act(async () => receive({ action: DESIGN_ACTION_IDS.edit, input, result: result! }));
        await studio.settle();
        const stored = async () => (await read()).work.frames[frameId]!.layerTree.nodes[nodeId];
        const shown = () => (checkoutLayer(studio.host, frameId, `img[data-sc-layer="${nodeId}"]`) as HTMLImageElement).src;
        const data = (asset: typeof old) => `data:image/png;base64,${btoa(String.fromCharCode(...asset.bytes))}`;
        await vi.waitFor(() => expect(shown()).toBe(data(next)));
        failRead = true;
        await act(async () => studio.button('Undo').click());
        await vi.waitFor(() => expect(editOutcome, JSON.stringify(status.mock.calls)).toBeDefined());
        expect(editOutcome).toMatchObject({ frameRevision: expect.any(Number) });
        expect(await stored()).toMatchObject({ assetId: old.assetId });
        await vi.waitFor(() => expect(status.mock.lastCall?.[1]?.label).toBe('Retry'));
        const retry = status.mock.lastCall?.[1];
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(edits).toBe(1);
        expect(shown()).toBe(data(old));
        await act(async () => studio.button('Redo').click());
        await vi.waitFor(async () => expect(await stored()).toMatchObject({ assetId: next.assetId }));
        await vi.waitFor(() => expect(shown()).toBe(data(next)));
        expect(edits).toBe(2);
    });

    it.each([
        { recovery: 'direct Retry', peer: undefined, refreshFails: false },
        { recovery: 'Refresh after a peer changes the heading', peer: 'heading', refreshFails: false },
        { recovery: 'Refresh after a peer changes the footer', peer: 'footer', refreshFails: false },
        { recovery: 'Refresh notice after a peer changes the heading', peer: 'heading', refreshFails: true },
        { recovery: 'Refresh notice after a peer changes the footer', peer: 'footer', refreshFails: true },
        { recovery: 'Retry after typing on the failure notice', peer: undefined, refreshFails: true, typeAfterRefresh: true },
    ])(
        'recovers the waiting checkout edit after a failed New page read ($recovery)', async ({ peer, refreshFails, typeAfterRefresh }) => {
        const { DesignRepoPagesResultSchema, DesignRepoWorkReadResultSchema } = await import('../actions/designRepoContracts.js');
        const image = createDesignPackageAssetV1('image/png', checkoutPictures[0]!);
        const { open, read, invoke, editFrameFile, frameId, siblingId } = await checkoutStudioFixture(image);
        const siblingTree = (heading: string, footer: string) => importDesignHtml(
            `<h1 data-node-id="checkout-title">${heading}</h1><p data-node-id="checkout-footer">${footer}</p>`,
        );
        await editFrameFile(siblingId, siblingTree('Checkout', 'Footer'));
        const opened = await open();
        expect(opened.media?.assets.has(image.assetId) ?? false).toBe(false);
        const tree = importDesignHtml('<img alt="Collaborator picture">');
        const picture = tree.nodes[tree.roots[0]!]!;
        if (picture.kind !== 'element') throw new Error('Expected a picture layer.');
        picture.assetId = image.assetId;
        const reading = Promise.withResolvers<void>();
        const failRead = Promise.withResolvers<void>();
        onTestFinished(() => failRead.resolve());
        const pageWrites: unknown[] = [];
        const siblingWrites: unknown[] = [];
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        const refusal = new PluginError({ code: 'network_error', message: 'Checkout read failed.' });
        let sceneReads = 0;
        let pageBasis: typeof opened.repoSaveBasis | undefined;
        let recoveryBasis: typeof opened.repoSaveBasis | undefined;
        const studio = await mountBlank({ opened, onStatus, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.pages) {
                pageWrites.push(value);
                const result = await invoke(id, value);
                pageBasis = DesignRepoPagesResultSchema.parse(result).repoSaveBasis;
                return result;
            }
            if (id === DESIGN_ACTION_IDS.read && pageBasis) {
                if (++sceneReads === 1) {
                    reading.resolve();
                    await failRead.promise;
                    throw refusal;
                }
                if (refreshFails && sceneReads === 2) throw new PluginError({ code: 'source_unavailable' });
                const result = await invoke(id, value);
                recoveryBasis = DesignRepoWorkReadResultSchema.parse(result).repoSaveBasis;
                return result;
            }
            if (id === DESIGN_ACTION_IDS.edit) siblingWrites.push(value);
            return invoke(id, value);
        } });
        // A collaborator bound an existing checkout asset by editing just the frame file.
        await editFrameFile(frameId, tree);
        await act(async () => studio.button('New page').click());
        await vi.waitFor(() => expect(pageBasis).toBeDefined());
        await reading.promise;
        const sibling = () => checkoutLayer(studio.host, siblingId, 'h1[data-sc-layer]');
        if (!typeAfterRefresh) await typeCheckoutHeading(sibling(), 'Waiting sibling edit');
        expect(siblingWrites).toHaveLength(0);
        await act(async () => failRead.resolve());
        await studio.settle();
        expect(siblingWrites).toHaveLength(0);
        const overlaps = peer === 'heading';
        const storedSibling = async () => Object.values((await read()).work.frames[siblingId]!.layerTree.nodes);
        if (peer) {
            const peerTree = structuredClone(opened.work.frames[siblingId]!.layerTree);
            for (const node of Object.values(peerTree.nodes)) {
                if (node.kind !== 'text') continue;
                if (node.text === 'Footer') node.text = 'Peer footer';
                if (overlaps && node.text === 'Checkout') node.text = 'Peer checkout';
            }
            await editFrameFile(siblingId, peerTree);
            expect(await storedSibling()).toContainEqual(expect.objectContaining({ text: 'Peer footer' }));
        }
        if (peer || typeAfterRefresh) {
            await act(async () => studio.host.querySelector<HTMLButtonElement>('.dce-band-more')!.click());
            const refresh = studio.button('Refresh checkout');
            expect(refresh.disabled).toBe(false);
            const priorStatus = onStatus.mock.calls.length;
            await act(async () => refresh.click());
            await act(async () => vi.waitFor(() => expect(onStatus.mock.calls.length).toBeGreaterThan(priorStatus)));
            expect(siblingWrites).toHaveLength(0);
            if (refreshFails) {
                await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
                if (typeAfterRefresh) {
                    await typeCheckoutHeading(sibling(), 'Typed while checkout was offline');
                    expect(sibling().textContent).toBe('Typed while checkout was offline');
                } else {
                    await act(async () => studio.button('Refresh').click());
                    await vi.waitFor(() => expect(recoveryBasis).toBeDefined());
                    await studio.settle();
                }
            }
        }
        const retry = onStatus.mock.lastCall?.[1];
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());

        expect(pageWrites).toHaveLength(1);
        if (typeAfterRefresh) {
            expect(siblingWrites).toHaveLength(0);
            expect(sibling().textContent).toBe('Typed while checkout was offline');
            await act(async () => studio.button('Refresh').click());
            await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeNull());
            expect(sibling().textContent).toBe('Checkout');
            await act(async () => studio.button('Undo').click());
            expect(sibling().textContent).toBe('Typed while checkout was offline');
            const save = onStatus.mock.lastCall?.[1];
            expect(save?.label).toBe('Save draft');
            await act(async () => save!.run());
            expect(await storedSibling()).toContainEqual(expect.objectContaining({ text: 'Typed while checkout was offline' }));
            expect((await read()).work.roots).toHaveLength(opened.work.roots.length + 1);
            return;
        }
        if (overlaps) {
            expect(await storedSibling()).toContainEqual(expect.objectContaining({ text: 'Peer checkout' }));
            expect(siblingWrites).toHaveLength(0);
            await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
            await act(async () => studio.button('Refresh').click());
            await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeNull());
            expect(sibling().textContent).toBe('Peer checkout');
            await act(async () => studio.button('Undo').click());
            expect(sibling().textContent).toBe('Waiting sibling edit');
            expect(await storedSibling()).toContainEqual(expect.objectContaining({ text: 'Peer checkout' }));
            const save = onStatus.mock.lastCall?.[1];
            expect(save?.label).toBe('Save draft');
            await act(async () => save!.run());
            expect(await storedSibling()).toEqual(expect.arrayContaining([
                expect.objectContaining({ text: 'Waiting sibling edit' }),
                expect.objectContaining({ text: 'Peer footer' }),
            ]));
            expect((await read()).work.roots).toHaveLength(opened.work.roots.length + 1);
            return;
        }
        expect(sceneReads).toBe(refreshFails ? 4 : peer ? 3 : 2);
        expect(siblingWrites).toEqual([expect.objectContaining({ frameId: siblingId, repoSaveBasis: recoveryBasis })]);
        if (!peer) expect(recoveryBasis).toMatchObject(pageBasis!);
        else expect(await storedSibling()).toContainEqual(expect.objectContaining({ text: 'Peer footer' }));
        const saved = await read();
        expect(saved.work.roots).toHaveLength(opened.work.roots.length + 1);
        expect(Object.values(saved.work.frames[siblingId]!.layerTree.nodes)).toContainEqual(
            expect.objectContaining({ kind: 'text', text: 'Waiting sibling edit' }),
        );
        expect(Object.values(saved.work.frames[frameId]!.layerTree.nodes)).toContainEqual(
            expect.objectContaining({ tag: 'img', assetId: image.assetId }),
        );
        expect(saved.media?.assets).toContainEqual(expect.objectContaining({ assetId: image.assetId }));
    });

    it.each([
        { count: 1, refused: 1 },
        { count: 2, refused: 1 },
        { count: 2, refused: 2 },
    ])('rescues $count checkout pictures and saves the draft once when write $refused is refused', async ({ count, refused }) => {
        const { ref, opened, read, invoke, frameId, copies } = await checkoutStudioFixture();
        const onStatus = vi.fn<DesignEditorMountInput['onStatus']>();
        let reopened: Awaited<ReturnType<typeof mountBlank>> | undefined;
        const openWork = async (id: string) => {
            reopened = await mountBlank({ opened: copies.get(id)!, executeAction: async (action, value) =>
                action === 'discussion.list' ? emptyDiscussions : invoke(action, value) });
        };
        const refusal = new PluginError({ code: 'version_mismatch', message: 'Checkout edit refused.' });
        let placementAttempts = 0;
        const studio = await mountBlank({ opened, onStatus, openWork, executeAction: async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.edit && ++placementAttempts === refused) throw refusal;
            return invoke(id, value);
        } });
        const bytes = checkoutPictures.slice(0, count);
        const files = bytes.map((picture, index) => {
            const file = new File([picture], `picture-${index}.png`, { type: 'image/png' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => picture.buffer });
            return file;
        });
        const panel = await openInsertPanel(studio.host, 'uploads');
        if (count > 1) await act(async () => insertChoice(panel, 'Import assets').click());
        const chooser = studio.host.querySelector<HTMLInputElement>(count > 1
            ? 'input[aria-label="Import assets"]' : 'input[aria-label="Insert image"]')!;
        Object.defineProperty(chooser, 'files', { configurable: true, value: files });
        await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
        if (count > 1) await act(async () => studio.button('Import into design').click());
        await act(async () => vi.waitFor(() => expect(placementAttempts).toBe(refused)));
        await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeTruthy());
        const expected = bytes.map(picture => createDesignPackageAssetV1('image/png', picture).assetId);
        expect((await read()).work.assets).toEqual(expected.slice(0, refused - 1));
        await act(async () => studio.button('Save copy to Happier Home').click());
        await vi.waitFor(() => expect(onStatus.mock.lastCall?.[1]?.label).toBe('Open'));
        await act(async () => onStatus.mock.lastCall![1]!.run());

        const images = (work: typeof opened.work) => Object.values(work.frames[frameId]!.layerTree.nodes)
            .flatMap(layer => layer.kind === 'element' && layer.tag === 'img' ? [layer.assetId] : []);
        const copy = [...copies.values()][0]!;
        expect(images(copy.work)).toEqual(expected);
        expect(expected.map(id => copy.media?.assets.get(id)?.bytes)).toEqual(bytes);
        const drawn = [...reopened!.host.querySelectorAll(`[data-dce-placement^="${frameId}:"]`)]
            .flatMap(placement => [...placement.shadowRoot?.querySelectorAll<HTMLImageElement>('img') ?? []].map(img => img.src));
        for (const picture of bytes) expect(drawn).toContain(`data:image/png;base64,${btoa(String.fromCharCode(...picture))}`);

        await act(async () => studio.button('Refresh').click());
        await vi.waitFor(() => expect(studio.host.querySelector('.dce-repo-notice [role=alert]')).toBeNull());
        await act(async () => studio.button('Undo').click());
        const saveDraft = onStatus.mock.lastCall?.[1];
        expect(saveDraft?.label).toBe('Save draft');
        await act(async () => saveDraft!.run());
        expect(placementAttempts).toBe(refused);
        const saved = await read();
        expect(images(saved.work)).toEqual(expected);
        expect(saved.media?.assets.map(asset => asset.assetId).sort()).toEqual([...expected].sort());
        expect(saved.ref).toEqual(ref);
    });

    it('refreshes after a refused picture import and waits for the person to open Import assets again', async () => {
        const { opened, read, invoke, editFrameFile, frameId } = await checkoutStudioFixture();
        const studio = await mountBlank({ opened, executeAction: async (id, value) =>
            id === 'discussion.list' ? emptyDiscussions : invoke(id, value) });
        const dialog = () => studio.host.querySelector('[role="dialog"][aria-label="Import assets"]');
        const openImport = async () => {
            const panel = await openInsertPanel(studio.host, 'uploads');
            await act(async () => insertChoice(panel, 'Import assets').click());
            expect(dialog()).toBeTruthy();
        };
        const choosePictures = async () => {
            const files = checkoutPictures.map((picture, index) => {
                const file = new File([picture], `picture-${index}.png`, { type: 'image/png' });
                Object.defineProperty(file, 'arrayBuffer', { value: async () => picture.buffer });
                return file;
            });
            const chooser = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
            Object.defineProperty(chooser, 'files', { value: files });
            await act(async () => chooser.dispatchEvent(new Event('change', { bubbles: true })));
        };

        await openImport();
        await choosePictures();
        const tree = structuredClone(opened.work.frames[frameId]!.layerTree);
        const heading = Object.values(tree.nodes).find(node => node.kind === 'text')!;
        heading.text = 'Pricing from disk';
        await editFrameFile(frameId, tree);
        await act(async () => studio.button('Import into design').click());
        await vi.waitFor(() => expect(studio.button('Refresh')?.disabled).toBe(false));
        expect((await read()).work.assets).toEqual([]);

        await act(async () => studio.button('Refresh').click());
        await vi.waitFor(() => expect(checkoutLayer(studio.host, frameId, 'h1[data-sc-layer]').textContent).toBe('Pricing from disk'));
        expect(dialog()).toBeNull();
        expect(studio.button('Undo').disabled).toBe(false);

        await openImport();
        await choosePictures();
        await act(async () => studio.button('Import into design').click());
        await vi.waitFor(() => expect(dialog()).toBeNull());
        const saved = await read();
        expect(saved.work.assets).toEqual(checkoutPictures.map(picture => createDesignPackageAssetV1('image/png', picture).assetId));
        expect(Object.values(saved.work.frames[frameId]!.layerTree.nodes)).toContainEqual(heading);
    });

    it.each(['page', 'viewport'] as const)('draws a checkout picture first seen in a %s receipt', async mutation => {
        const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
        const work = createPricingWork();
        const frameId = work.nodes.pricing!.children[0]!;
        const frame = work.frames[frameId]!;
        const layerTree = importDesignHtml('<img alt="Checkout replacement">');
        const imageId = layerTree.roots[0]!;
        const layer = layerTree.nodes[imageId]!;
        if (layer.kind !== 'element') throw new Error('Expected the checkout image');
        layer.assetId = image.assetId;
        const ref = { kind: 'repo' as const, workspaceId: 'checkout', machineId: 'machine', path: '.happier/designs/pricing/work.json' };
        const before = { manifestHash: 'a'.repeat(64), files: {} };
        const after = { manifestHash: 'b'.repeat(64), files: { 'assets/picture.png': 'c'.repeat(64) } };
        const action = mutation === 'page' ? DESIGN_ACTION_IDS.pages : DESIGN_ACTION_IDS.viewports;
        let saved: typeof work | undefined;
        const executeAction: DesignEditorMountInput['executeAction'] = async (id, value) => {
            if (id === 'discussion.list') return emptyDiscussions;
            if (id === action) {
                const input = value as { roots: typeof work.roots; nodes: typeof work.nodes; viewports: typeof work.viewports };
                saved = {
                    ...work,
                    ...(mutation === 'page' ? { roots: input.roots, nodes: input.nodes } : { viewports: input.viewports }),
                    assets: [...work.assets, image.assetId],
                    frames: { ...work.frames, [frameId]: { ...frame, frameRevision: 2, layerTree } },
                };
                return { work: saved, repoSaveBasis: after, frameRevisions: { [frameId]: 2 } };
            }
            if (id === DESIGN_ACTION_IDS.read && saved) return {
                ref, work: saved, repoSaveBasis: after, title: 'Pricing', header: { title: 'Pricing', kind: work.kind },
                diagnostics: [], breakpoints: [1440, 390], media: encodeDesignRepoActionMedia({ assets: [image], fontFaces: [] }),
            };
            throw new Error(id);
        };
        const studio = await mountBlank({ opened: { ref, title: 'Pricing', work, repoSaveBasis: before, diagnostics: [],
            breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] }, canEdit: true }, executeAction });
        const control = mutation === 'page' ? studio.button('New page') : studio.host.querySelector<HTMLButtonElement>('.dce-addvp')!;
        await act(async () => control.click());
        await studio.settle();
        if (mutation === 'page') {
            const pricing = [...studio.host.querySelectorAll<HTMLButtonElement>('.dce-pg')]
                .find(button => button.querySelector('.t')?.textContent === work.nodes.pricing!.title)!;
            await act(async () => pricing.click());
            await studio.settle();
        }
        const drawn = [...studio.host.querySelectorAll('[data-dce-placement]')].map(placement =>
            placement.shadowRoot?.querySelector<HTMLImageElement>('[alt="Checkout replacement"]')).find(Boolean);
        expect(drawn?.src).toBe('data:image/png;base64,iVBORw==');
    });

    it('the Work menu\'s Viewports page turns a social preset on through one viewports/update', async () => {
        const studio = await mountBlank();
        await act(async () => studio.button('Untitled design: rename or link to a Project').click());
        await act(async () => studio.button('Viewports…').click());
        const presets = [...studio.host.querySelectorAll('[role=menu][aria-label=Presets] [role=menuitemcheckbox]')];
        expect(presets.map(item => item.getAttribute('aria-label'))).toEqual([
            'Open Graph · 1200 × 630', 'X and LinkedIn · 1600 × 900', 'Instagram portrait · 1080 × 1350',
            'Story and Reel · 1080 × 1920', 'Square carousel · 1080 × 1080', 'YouTube thumbnail · 1280 × 720']);
        expect(presets.every(item => item.getAttribute('aria-checked') === 'false')).toBe(true);
        await act(async () => (presets[2] as HTMLButtonElement).click());
        await studio.settle();
        expect(studio.calls.filter(([id]) => id !== 'projects.list')).toEqual([[DESIGN_ACTION_IDS.viewports, expect.objectContaining({
            viewports: [{ id: 'social-instagram-portrait', name: 'Instagram portrait', width: 1080, height: 1350 }],
        })]]);
    });

    const socialWork = () => {
        const pricing = createPricingWork();
        const story = { id: 'social-story-reel', name: 'Story and Reel', width: 1080, height: 1920 };
        const portrait = { id: 'social-instagram-portrait', name: 'Instagram portrait', width: 1080, height: 1350 };
        return { ...pricing, viewports: [portrait, story], frames: Object.fromEntries(Object.entries(pricing.frames)
            .map(([id, { viewportId: _pinned, ...frame }]) => [id, frame])) } as typeof pricing;
    };
    const openedAs = (work: ReturnType<typeof createPricingWork>) => ({ opened: { artifactId: 'work',
        revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Launch', work, canEdit: true } });

    it('the canvas counts a social Work\'s formats and changes them in place, keeping the last one', async () => {
        const studio = await mountBlank(openedAs(socialWork()));
        const bar = () => studio.host.querySelector('[role=group][aria-label=Formats]');
        expect(bar()?.textContent).toContain('2 formats');
        await act(async () => studio.button('Social formats').click());
        await act(async () => studio.button('Story and Reel · 1080 × 1920').click());
        await studio.settle();
        expect(bar()?.textContent).toContain('1 format');
        await act(async () => studio.button('Instagram portrait · 1080 × 1350').click());
        await studio.settle();
        expect(studio.calls.filter(([id]) => id === DESIGN_ACTION_IDS.viewports)).toHaveLength(1);
        expect([...studio.host.querySelectorAll('[role=status]')].map(item => item.textContent)).toContain('Keep at least one format.');
    });

    it.each([['a social format at its own pixel size', socialWork(), '1×', '1080 × 1350'],
        ['a page at double its size', createPricingWork(), '2×', '2880 × 1800'],
    ])('Export starts %s', async (_name, work, scale, size) => {
        const studio = await mountBlank(openedAs(work));
        await act(async () => studio.button('Export / Code').click());
        await act(async () => studio.button('Image').click());
        expect(studio.host.querySelector('[role=radiogroup][aria-label="Image scale"] [aria-checked=true]')?.textContent).toBe(scale);
        expect(studio.host.querySelector('.dce-xp')?.textContent).toContain(size);
    });

    it('keeps the formats bar off a Work without social sizes, and off frames that don\'t follow them', async () => {
        const web = await mountBlank(openedAs(createPricingWork()));
        expect(web.host.querySelector('[role=group][aria-label=Formats]')).toBeNull();
        const social = socialWork();
        const pinned = { ...social, frames: Object.fromEntries(Object.entries(social.frames)
            .map(([id, frame]) => [id, { ...frame, viewportId: 'social-story-reel' }])) };
        const studio = await mountBlank(openedAs(pinned));
        expect(studio.host.querySelector('[role=group][aria-label=Formats]')).toBeNull();
    });

    it('a phone opens the formats in a sheet from the Work menu, with the designs still mounted above it', async () => {
        const studio = await mountBlank({ ...openedAs(socialWork()), chrome: 'touch' });
        await act(async () => studio.button('More').click());
        await act(async () => studio.button('Launch: rename or link to a Project').click());
        await act(async () => studio.button('Viewports…').click());
        const sheet = studio.host.querySelector('.dce-sheet[role=dialog][aria-label=Viewports]');
        expect(sheet?.textContent).toContain('2 formats');
        await act(async () => studio.button('Open Graph · 1200 × 630').click());
        await studio.settle();
        expect(studio.calls.filter(([id]) => id === DESIGN_ACTION_IDS.viewports)).toHaveLength(1);
        await act(async () => sheet!.querySelector<HTMLButtonElement>('button[aria-label=Close]')!.click());
        expect(studio.host.querySelector('.dce-sheet')).toBeNull();
    });

    it.each([undefined, 'session-1'])('Start a Design panel uses the pinned frame and selected models with Session %s', async sessionId => {
        const pricing = createPricingWork();
        const project = { machineId: 'runner', directory: '/project', workspaceRefId: 'workspace' };
        const selectActionInput = vi.fn(async () => ({ kind: 'workflowPlacement' as const, project }));
        const openNewSession = vi.fn(async (_seed: unknown) => {});
        const studio = await mountBlank({ ...(sessionId ? { sessionId } : { hostApi: {
            selectActionInput, openNewSession, openSideChat: async () => {}, publishCurrentUiContext() {},
        } }), opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 4 },
            title: 'Untitled design', work: pricing, canEdit: true } });
        studio.executeAction.mockImplementation(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            studio.calls.push([id, input]);
            if (id === 'action.options.resolve') return { actionId: null, fieldPath: null, optionsSourceId: 'execution.backends.enabled', options: [
                { value: 'agent:happier.agent.claude/claude', label: 'Claude' }, { value: 'agent:happier.agent.codex/codex', label: 'Codex' },
                { value: 'agent:happier.agent.pi/pi', label: 'Pi', description: 'Needs sign-in on this Machine' },
                { value: 'agent:happier.agent.gemini/gemini', label: 'Gemini', disabled: true, description: 'This Agent can’t be limited to reading files. Choose another Agent.' }] };
            return { runId: 'run' };
        });
        await act(async () => studio.button('Untitled design: rename or link to a Project').click());
        await act(async () => studio.button('Start a Design panel…').click());
        await studio.settle();
        const sheet = studio.host.querySelector('[role=dialog][aria-modal=true]')!;
        if (!sessionId) {
            expect(studio.calls.filter(([id]) => id === 'action.options.resolve')).toEqual([]);
            await act(async () => studio.button('Choose where it runs').click());
            expect(selectActionInput).toHaveBeenCalledWith(
                { hostAction: { action: WORKFLOW_RUN_START_ACTION_ID_V1, projection: 'workflowPlacement' } },
                { signal: expect.any(AbortSignal) },
            );
            await studio.settle();
        }
        expect([...sheet.querySelectorAll('[role=group][aria-label=Models] [role=checkbox]')].map(item => item.getAttribute('aria-checked')))
            .toEqual(['true', 'true', 'false', 'false']);
        // An Agent that isn't ready says why, and is never picked for the person.
        expect(sheet.textContent).toContain('Needs sign-in on this Machine');
        const gemini = [...sheet.querySelectorAll<HTMLButtonElement>('[role=group][aria-label=Models] [role=checkbox]')]
            .find(item => item.textContent?.includes('Gemini'));
        expect(gemini?.disabled).toBe(true);
        expect(gemini?.textContent).toContain('This Agent can’t be limited to reading files. Choose another Agent.');
        await act(async () => type(sheet.querySelector('textarea'), 'A bolder hero'));
        await act(async () => sheet.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
        await studio.settle();
        const frameId = Object.keys(pricing.frames)[0]!;
        const target = { ref: { serverId: 'home', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 4 },
            frames: [{ frameId, frameRevision: pricing.frames[frameId]!.frameRevision }] };
        if (!sessionId) {
            expect(studio.calls.filter(([id]) => id === DESIGN_ACTION_IDS.panelStart)).toEqual([]);
            expect(openNewSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                placement: expect.objectContaining({ serverId: 'home', machineId: project.machineId, directory: project.directory }),
                // New Session can't be sent empty, so it opens with the brief. The brief comes first: it names the Session.
                prompt: expect.stringMatching(/^A bolder hero/u),
                postCreateAction: { action: { pluginId: 'happier.design', localId: DESIGN_ACTION_IDS.panelStart },
                    // What the person sends is the brief, also when they rewrote it in New Session.
                    sessionIdPath: 'sessionId', promptPath: 'brief', input: expect.objectContaining({
                        runId: expect.any(String), brief: 'A bolder hero', target,
                        engines: ['agent:happier.agent.claude/claude', 'agent:happier.agent.codex/codex'],
                    }) },
            }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
            return;
        }
        expect(studio.calls.filter(([id]) => id !== 'projects.list')).toEqual([
            ['action.options.resolve', { optionsSourceId: 'execution.backends.enabled', sessionCreateOnly: true, backgroundRunWorkspaceWrites: 'deny', ...(sessionId ? { sessionId } : { machineId: project.machineId }) }],
            [DESIGN_ACTION_IDS.panelStart, { runId: expect.stringMatching(/^[0-9a-f-]{36}$/u), ...(sessionId ? { sessionId } : {}), brief: 'A bolder hero', mode: 'approaches',
                target: { ref: { serverId: 'home', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 4 },
                    frames: [{ frameId, frameRevision: pricing.frames[frameId]!.frameRevision }] },
                engines: ['agent:happier.agent.claude/claude', 'agent:happier.agent.codex/codex'] }],
        ]);
        expect(studio.host.querySelector('[role=dialog][aria-modal=true]')).toBeNull();
        expect(studio.host.dataset.status).toBe('Started a Design panel · 2 variants.');
    });

    it('refreshes the open Design panel models on a machine reconnect', async () => {
        const work = createPricingWork();
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 4 }, title: 'Untitled design', work, canEdit: true };
        let reportConnection: ((ready: boolean) => void) | undefined;
        const studio = await mountBlank({
            sessionId: 'session-1', opened,
            hostApi: {
                openSideChat: vi.fn(async () => {}),
                publishCurrentUiContext() {},
                watchContext: async listener => {
                    reportConnection = ready => listener(createSurfaceContextFixture({ machineExecutionReady: ready }));
                    return { dispose() {} };
                },
            },
        });
        let available = 'claude';
        studio.executeAction.mockImplementation(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            studio.calls.push([id, input]);
            if (id === 'action.options.resolve') return { actionId: null, fieldPath: null, optionsSourceId: 'execution.backends.enabled', options: [
                { value: `agent:happier.agent.${available}/${available}`, label: available }] };
            return { runId: 'run' };
        });
        await act(async () => studio.button('Untitled design: rename or link to a Project').click());
        await act(async () => studio.button('Start a Design panel…').click());
        await studio.settle();
        const sheet = studio.host.querySelector('[role=dialog][aria-modal=true]')!;
        expect(sheet.textContent).toContain('claude');
        await act(async () => reportConnection?.(false));
        available = 'codex';
        await act(async () => reportConnection?.(true));
        await studio.settle();
        expect(sheet.textContent).not.toContain('claude');
        expect(sheet.textContent).toContain('codex');
        const model = [...sheet.querySelectorAll<HTMLButtonElement>('[role=checkbox]')].find(item => item.textContent?.includes('codex'))!;
        await act(async () => model.click());
        await act(async () => type(sheet.querySelector('textarea'), 'A bolder hero'));
        await act(async () => sheet.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
        expect(studio.calls.find(([id]) => id === DESIGN_ACTION_IDS.panelStart)?.[1]).toMatchObject({
            engines: ['agent:happier.agent.codex/codex'],
        });
    });

    it.each([
        ['a rename', 'Approve the request to finish updating the design.'],
        ['Dark mode', 'Approve the request to finish adding the mode.'],
    ])('Start a Design panel says when %s still waits for approval, and starts nothing', async (edit, reason) => {
        const work = { ...createPricingWork(), themeModes: [] };
        let answer!: () => void;
        const answered = new Promise<void>(resolve => { answer = resolve; });
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 4 }, title: 'Untitled design', work, canEdit: true };
        const studio = await mountBlank({ sessionId: 'session-1', opened, reopen: async () => opened });
        studio.executeAction.mockImplementation(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            studio.calls.push([id, input]);
            if (id === 'action.options.resolve') return { actionId: null, fieldPath: null, optionsSourceId: 'execution.backends.enabled', options: [
                { value: 'agent:happier.agent.claude/claude', label: 'Claude' }] };
            if (id === DESIGN_ACTION_IDS.update || id === DESIGN_ACTION_IDS.modes) {
                await answered;
                return { kind: 'approval_request_created', artifactId: 'edit-approval', actionId: id };
            }
            return { runId: 'run' };
        });
        const openWorkMenu = async () => {
            const trigger = studio.host.querySelector<HTMLButtonElement>('button[aria-label$=": rename or link to a Project"]');
            expect(trigger, 'Work menu trigger').not.toBeNull();
            await act(async () => trigger!.click());
        };
        const press = async (label: string) => {
            const button = studio.button(label);
            expect(button, label).toBeDefined();
            await act(async () => button.click());
        };
        await openWorkMenu();
        if (edit === 'a rename') {
            await press('Rename');
            const name = studio.host.querySelector<HTMLInputElement>('input[name=title]');
            expect(name, 'Work name field').not.toBeNull();
            await act(async () => {
                type(name, 'Pricing 2');
                name!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            });
        } else {
            await press('Add Dark mode');
        }
        expect(studio.calls.map(([id]) => id)).toContain(edit === 'a rename' ? DESIGN_ACTION_IDS.update : DESIGN_ACTION_IDS.modes);
        await openWorkMenu();
        await press('Start a Design panel…');
        await studio.settle();
        const sheet = studio.host.querySelector('[role=dialog][aria-modal=true]')!;
        await act(async () => type(sheet.querySelector('textarea'), 'A bolder hero'));
        await act(async () => sheet.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
        await act(async () => answer());
        await studio.settle();
        expect(studio.calls.map(([id]) => id)).not.toContain(DESIGN_ACTION_IDS.panelStart);
        expect(sheet.querySelector('[role=alert]')?.textContent).toContain(reason);
    });

    it.each(['lazy', 'after browsing Library images'] as const)('shares Project System font media across picker opens (%s)', async mode => {
        const pricing = createPricingWork();
        pricing.frames['pricing-page']!.layerTree = importDesignHtml('<p data-name="Title" style="font-family: system-ui">Pricing</p>');
        const layerId = layerIdByName(pricing, 'pricing-page', 'Title');
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 4 },
            title: 'Untitled design', work: pricing, canEdit: true };
        const asset = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 9));
        const systemId = 'brand-kit';
        let family = 'Brand Serif';
        let bodyVersion = 9;
        let invalidate: (() => void) | undefined;
        const packageBytes = () => encodeDesignPackageV1({
            snapshot: JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '',
                tokenModes: [], provenance: [], specimens: [], assets: [asset.assetId] }),
            assets: [asset], fontFaces: [{ assetId: asset.assetId, family }],
        });
        const revision = () => ({ headerVersion: 3, bodyVersion });
        const artifact = () => ({
            artifactId: systemId, revision: revision(), header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Brand kit' },
            access: 'view', seq: bodyVersion, createdAt: 1, updatedAt: bodyVersion,
            body: { blobId: '00000000-0000-4000-8000-000000000001', mime: DESIGN_PACKAGE_MIME_V1,
                sizeBytes: packageBytes().byteLength, sha256: 'a'.repeat(64) },
        });
        const binaryRead = vi.fn(async () => packageBytes());
        const openDocument = vi.fn(async () => ({ artifact: artifact() }));
        const boundary = { accountScope: { serverId: 'home', accountId: 'owner' }, signal: new AbortController().signal,
            services: { actions: { async execute(id: string, _value: unknown, opts: {
                artifactBinaryTransfer: { opened(id: string, bytes: Uint8Array): void };
            }) {
                if (id !== 'artifact.get') throw new Error(id);
                opts.artifactBinaryTransfer.opened(systemId, packageBytes());
                return { artifact: artifact() };
            } } } } as unknown as PluginAccountActionContext;
        const studio = await mountBlank({
            opened, reopen: async () => opened,
            editorOptions: { initialSelection: { frameId: 'pricing-page', layerId } },
            readProjectLibrary: async () => systemId,
            watchLibrary: async (_id, listener) => { invalidate = () => listener('invalidated'); return { dispose() {} }; },
            binary: {
                withStagedUpload: async () => { throw new Error('Artifact binary upload is owned by the daemon action'); },
                read: binaryRead, releaseRead: async () => {},
            },
            async executeAction(id, value) {
                if (id === 'discussion.list') return emptyDiscussions;
                if (id === 'artifact.get') return openDocument();
                if (id === 'artifact.list') return { items: [artifact()] };
                if (id === DESIGN_BLOCK_ACTION_IDS.list) return designBlockActions[id].run(value, boundary);
                throw new Error(id);
            },
        });
        const openFont = async () => {
            await act(async () => studio.button('Font: system-ui').click());
            expect(studio.host.querySelector('[role=dialog][aria-label=Font]')).not.toBeNull();
        };
        const close = () => act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        const hasFamily = (name: string) => [...studio.host.querySelectorAll('[role=dialog][aria-label=Font] [role=option] .t')]
            .some(row => row.textContent === name);
        expect(binaryRead).not.toHaveBeenCalled();
        if (mode === 'after browsing Library images') {
            await act(async () => studio.button('Insert').click());
            await act(async () => studio.button('Components').click());
            await act(async () => studio.button('Images').click());
            expect(binaryRead).toHaveBeenCalledTimes(1);
            await act(async () => studio.button('Close insert').click());
            const title = [...studio.host.querySelectorAll<HTMLElement>('[role=treeitem]')]
                .find(row => row.querySelector('.t')?.textContent === 'Title');
            expect(title).toBeDefined();
            await act(async () => title!.click());
        }
        await openFont();
        expect(hasFamily('Brand Serif')).toBe(true);
        await close();
        await openFont();
        expect(hasFamily('Brand Serif')).toBe(true);
        expect.soft(openDocument).toHaveBeenCalledTimes(1);
        expect.soft(binaryRead).toHaveBeenCalledTimes(1);
        await close();
        family = 'Updated Brand Serif';
        bodyVersion++;
        await act(async () => invalidate?.());
        await openFont();
        expect(hasFamily('Updated Brand Serif')).toBe(true);
        expect(hasFamily('Brand Serif')).toBe(false);
        expect.soft(openDocument).toHaveBeenCalledTimes(2);
        expect.soft(binaryRead).toHaveBeenCalledTimes(2);
    });

    it.each([
        { family: 'Playfair Display', outcome: 'adopted', style: '"Playfair Display", serif' },
        { family: 'Playfair Display', outcome: 'reopen-failed', style: '"Playfair Display", serif' },
        { family: 'Barlow', outcome: 'adopted', style: '"Barlow"' },
        { family: 'Barlow', outcome: 'refused', style: 'system-ui, sans-serif' },
        { family: 'Brand Serif', outcome: 'adopted', style: '"Brand Serif"' },
    ])('submits $family and changes only its original layer if $outcome', async ({ family, outcome, style }) => {
        const pricing = createPricingWork();
        const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50));
        pricing.assets = [font.assetId];
        pricing.frames['pricing-page']!.layerTree = importDesignHtml(
            '<p data-name="Title" style="font-family: system-ui, sans-serif">Pricing</p><p data-name="Subtitle">Choose a plan</p>',
        );
        const layerId = layerIdByName(pricing, 'pricing-page', 'Title');
        const media = decodeDesignPackageV1(encodeDesignPackageV1({ snapshot: JSON.stringify(pricing), assets: [font],
            fontFaces: [{ assetId: font.assetId, family: 'Barlow Condensed' }] }));
        const opened = { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 4 },
            title: 'Untitled design', work: pricing, canEdit: true, media };
        let head = opened;
        const held = Promise.withResolvers<void>();
        let failedReads = outcome === 'reopen-failed' ? 2 : 0;
        const reopen = vi.fn(async () => {
            if (failedReads > 0) {
                failedReads--;
                throw new PluginError({ code: 'action_failed', message: 'Font reopen failed.' });
            }
            return head;
        });
        const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
        const system = { artifactId: 'brand-kit', revision: { headerVersion: 3, bodyVersion: 9 } };
        const brand = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 9));
        const brandBytes = encodeDesignPackageV1({
            snapshot: JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '',
                tokenModes: [], provenance: [], specimens: [], assets: [brand.assetId] }),
            assets: [brand], fontFaces: [{ assetId: brand.assetId, family: 'Brand Serif' }],
        });
        const fromSystem = family === 'Brand Serif';
        const readProjectLibrary = vi.fn(async () => system.artifactId);
        const studio = await mountBlank({
            opened, reopen, onStatus, editorOptions: { initialSelection: { frameId: 'pricing-page', layerId } },
            ...(fromSystem ? { readProjectLibrary, binary: {
                withStagedUpload: async () => { throw new Error('Artifact binary upload is owned by the daemon action'); },
                read: async (target) => {
                    expect(target).toEqual(system);
                    return brandBytes;
                },
                releaseRead: async () => {},
            } } : {}),
        });
        studio.executeAction.mockImplementation(async (id: string, input: Record<string, unknown>) => {
            if (id === 'discussion.list') return emptyDiscussions;
            studio.calls.push([id, input]);
            if (id === 'artifact.get' && input.artifactId === system.artifactId) return { artifact: {
                ...system, header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Brand kit' }, access: 'view',
                seq: 1, createdAt: 1, updatedAt: 1,
                body: { blobId: '00000000-0000-4000-8000-000000000001', mime: DESIGN_PACKAGE_MIME_V1,
                    sizeBytes: brandBytes.byteLength, sha256: 'a'.repeat(64) },
            } };
            if (id === DESIGN_ACTION_IDS.fontsAdd) {
                await held.promise;
                if (outcome === 'refused') throw new PluginError({ code: 'action_failed' });
                head = { ...head, revision: { ...head.revision, bodyVersion: head.revision.bodyVersion + 1 } };
                return { revision: head.revision };
            }
            if (id === DESIGN_ACTION_IDS.edit) {
                const revision = { ...head.revision, bodyVersion: head.revision.bodyVersion + 1 };
                const edited = editDesignWorkLayers(head.work, 'pricing-page', DesignLayerEditBatchV1Schema.parse(input.operations), revision.bodyVersion);
                head = { ...head, revision, work: edited.work };
                return { revision, rebased: false, frameRevision: head.work.frames['pricing-page']!.frameRevision, result: { inverse: edited.inverse } };
            }
            throw new Error(id);
        });
        await act(async () => studio.button('Font: system-ui').click());
        const picker = studio.host.querySelector('[role=dialog][aria-label=Font]')!;
        const search = (value: string) => act(async () => type(picker.querySelector('[aria-label="Search fonts"]'), value));
        const rows = () => [...picker.querySelectorAll<HTMLButtonElement>('[role=option]')];
        const names = () => rows().map(row => row.querySelector('.t')?.textContent);
        if (fromSystem) {
            expect(readProjectLibrary).toHaveBeenCalled();
            expect(names().slice(0, 3)).toEqual(['Barlow Condensed', 'Brand Serif', 'Inter']);
        }
        await search('  BARLOW CONDENSED  ');
        expect(names()).toEqual(['Barlow Condensed']);
        await search('  playfair display  ');
        expect(names()).toEqual(['Playfair Display']);
        if (family === 'Barlow') {
            await search(' Barlow ');
            expect(names()).toEqual(['Barlow Condensed', 'Barlow']);
            expect(picker.querySelector('.dce-fontnone')).toBeNull();
        }
        if (fromSystem) {
            await search(' Brand Serif ');
            expect(names()).toEqual(['Brand Serif']);
        }
        const choice = rows().find(row => row.querySelector('.t')?.textContent === family)!;
        expect(choice.querySelector<HTMLElement>('.t')!.style.fontFamily).toContain(family);
        await act(async () => choice.click());
        await studio.settle();
        const layerFamily = () => {
            const node = head.work.frames['pricing-page']!.layerTree.nodes[layerId];
            return node?.kind === 'element' ? node.styles['font-family'] : undefined;
        };
        expect(layerFamily()).toBe('system-ui, sans-serif');
        expect(studio.button('Font: system-ui')).toBeDefined();
        expect(studio.calls.find(([id]) => id === DESIGN_ACTION_IDS.fontsAdd)?.[1]).toEqual({ artifactId: 'work',
            expectedRevision: opened.revision, family, ...(fromSystem ? { system } : {}) });
        const otherLayer = layerIdByName(pricing, 'pricing-page', 'Subtitle');
        const other = [...studio.host.querySelectorAll<HTMLElement>('[role=treeitem]')]
            .find(row => row.querySelector('.t')?.textContent === 'Subtitle')!;
        await act(async () => other.click());
        expect(other.getAttribute('aria-selected')).toBe('true');
        await act(async () => held.resolve());
        await studio.settle();
        expect(reopen).toHaveBeenCalled();
        if (outcome === 'reopen-failed') {
            for (let attempt = 0; attempt < 2; attempt++) {
                expect(layerFamily()).toBe('system-ui, sans-serif');
                const retry = onStatus.mock.lastCall?.[1];
                expect(retry?.label).toBe('Retry');
                await act(async () => retry!.run());
            }
            await studio.settle();
            expect(studio.calls.filter(([id]) => id === DESIGN_ACTION_IDS.fontsAdd)).toHaveLength(1);
        }
        expect(layerFamily()).toBe(style);
        expect(head.work.frames['pricing-page']!.layerTree.nodes[otherLayer]).toEqual(pricing.frames['pricing-page']!.layerTree.nodes[otherLayer]);
    });

    it('+ adds a page through pages/update, lists it and opens it', async () => {
        const studio = await mountBlank();
        await act(async () => studio.button('New page').click());
        await studio.settle();
        expect(studio.calls.map(([id]) => id), studio.host.dataset.status).toEqual([DESIGN_ACTION_IDS.pages]);
        expect([...studio.host.querySelectorAll('.dce-pg .t')].map(page => page.textContent)).toEqual(['Page 1']);
        await act(async () => studio.button('New page').click());
        await studio.settle();
        expect([...studio.host.querySelectorAll('.dce-pg .t')].map(page => page.textContent)).toEqual(['Page 1', 'Page 2']);
        expect(studio.host.querySelector('.dce-pg.on .t')?.textContent).toBe('Page 2');
    });

    it('Frame tool + a canvas press makes the first page and a visible frame, then hands back Select', async () => {
        const studio = await mountBlank();
        await act(async () => studio.button('Frame').click());
        await act(async () => studio.pressCanvas());
        await studio.settle();
        expect(studio.calls.map(([id]) => id), studio.host.dataset.status).toEqual([DESIGN_ACTION_IDS.pages, DESIGN_ACTION_IDS.frame]);
        expect(studio.host.querySelectorAll('[data-dce-placement]').length).toBeGreaterThan(0);
        expect(studio.host.querySelector('.dce-canvas-empty')).toBeNull();
        expect(studio.tool()).toBe('Select');
    });

    it('Text tool + a canvas press makes the first frame with a text layer, selects it and opens it for typing', async () => {
        const studio = await mountBlank();
        await act(async () => studio.button('Text').click());
        await act(async () => studio.pressCanvas());
        await studio.settle();
        expect(studio.calls.map(([id]) => id), studio.host.dataset.status).toEqual([DESIGN_ACTION_IDS.pages, DESIGN_ACTION_IDS.frame]);
        const frame = studio.calls[1]![1].frame as { layerTree: { roots: string[]; nodes: Record<string, { kind: string; text?: string }> } };
        expect(Object.values(frame.layerTree.nodes).some(node => node.kind === 'text' && node.text === 'Text')).toBe(true);
        const layerId = frame.layerTree.roots[0]!;
        const drawn = [...studio.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector(`[data-sc-layer="${layerId}"]`)).find(Boolean);
        expect(drawn?.textContent).toBe('Text');
        expect(drawn?.getAttribute('contenteditable')).toBe('plaintext-only');
        expect(studio.host.querySelector('[role=treeitem][aria-selected=true]')?.textContent).toContain('Text');
        expect(studio.tool()).toBe('Select');
    });
});

describe('Studio editing commands', () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII='), char => char.charCodeAt(0));
    const imageFile = (bytes: Uint8Array<ArrayBuffer>) => {
        const image = new File([bytes], 'image.png', { type: 'image/png' });
        Object.defineProperty(image, 'arrayBuffer', { value: async () => bytes.buffer });
        return image;
    };

    async function studio({ blank = false, duplicateLock, image, secondImage = false, cutoutOnSecondPage = false, locked = false, browseMedia, viewportId, fill, infer, beforeEdit, beforePersist, device, refuseWaitingEdit, saveFailureMessage = 'Your Home cannot be reached.', onImplement, handoffs, observeSaves, sameLayersInCheckout, background, template, orderedPadding, mountOptions, writeClipboard }: {
        writeClipboard?: import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['writeClipboard'];
        blank?: boolean; mountOptions?: Pick<DesignEditorMountInput, 'appearanceSource' | 'editorOptions' | 'hostApi'>; orderedPadding?: 'frame' | 'layer'; template?: ReturnType<typeof createPricingWork>; sameLayersInCheckout?: boolean; background?: string; saveFailureMessage?: string; observeSaves?: 'plain' | 'e2ee'; handoffs?: { openSideChat: NonNullable<DesignEditorMountInput['hostApi']>['openSideChat'];
        openWorkShare: NonNullable<DesignEditorMountInput['openWorkShare']>; storeCopy: NonNullable<DesignArtifactEditorOpened['storeCopy']> }; image?: ReturnType<typeof createDesignPackageAssetV1>; duplicateLock?: 'root' | 'descendant';
        onImplement?: NonNullable<Parameters<typeof mountDesignEditor>[0]['onImplement']>; device?: boolean; refuseWaitingEdit?: () => boolean; secondImage?: boolean; cutoutOnSecondPage?: boolean; locked?: boolean; viewportId?: string; beforeEdit?: () => Promise<void>; beforePersist?: () => void; infer?: import('@happier-dev/plugin-sdk').LocalInferenceService['run'];
        fill?: boolean; browseMedia?: NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['browseMedia']> } = {}) {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.append(host);
        const frameId = 'pricing-page';
        const work = createPricingWork();
        if (cutoutOnSecondPage) work.nodes.pricing!.children = ['checkout', frameId];
        const frame = work.frames[frameId]!;
        if (viewportId) frame.viewportId = viewportId;
        if (fill) work.parameters = [{ kind: 'text', key: 'label', label: 'Label', required: false, multiline: false }];
        const tree = frame.layerTree;
        const layerId = image ? 'hero-image' : layerIdByName(work, frameId, duplicateLock ? 'Tiers' : 'Start a Team');
        if (duplicateLock) {
            const id = duplicateLock === 'root' ? layerId : (tree.nodes[layerId] as { children: string[] }).children.find(child => tree.nodes[child]?.kind === 'element')!;
            const layer = tree.nodes[id]!;
            if (layer.kind !== 'element') throw new Error('Expected element');
            layer.attributes['data-design-lock'] = duplicateLock === 'root' ? 'full' : 'content';
        }
        if (image) {
            tree.nodes[layerId] = {
                kind: 'element', namespace: 'html', tag: 'img', children: [], assetId: image.assetId,
                attributes: { alt: 'Dunes', 'data-name': 'Hero image', 'data-design-lock': 'content' },
                styles: { width: '296px', height: '240px', 'object-fit': 'cover', 'object-position': '100% 50%' },
            };
            tree.roots.splice(1, 0, layerId);
            if (secondImage) {
                tree.nodes['second-image'] = {
                    ...tree.nodes[layerId], attributes: { alt: 'Second photo', 'data-name': 'Second photo' },
                };
                tree.roots.splice(2, 0, 'second-image');
            }
            work.assets.push(image.assetId);
        } else {
            const layer = tree.nodes[layerId]!;
            if (layer.kind !== 'element') throw new Error('Expected element');
            layer.styles = { ...layer.styles, translate: '12px 3px', transform: 'rotate(15deg) scale(1.2)' };
            if (background) layer.styles.background = background;
            if (orderedPadding === 'layer') layer.styles = { ...layer.styles, 'padding-left': '10px', padding: '30px' };
            if (locked) layer.attributes['data-design-lock'] = 'full';
        }
        if (orderedPadding === 'frame') frame.styles = { ...frame.styles, 'padding-left': '10px', padding: '30px' };
        if (sameLayersInCheckout) work.frames.checkout!.layerTree = structuredClone(tree);
        if (blank) {
            work.roots = [];
            work.nodes = {};
            work.frames = {};
        }
        let packageBytes = image ? encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image] }) : undefined;
        const opened: DesignArtifactEditorOpened = {
            artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work, canEdit: true,
            ...(observeSaves ? { storageMode: observeSaves } : {}),
            ...(packageBytes ? { media: decodeDesignPackageV1(packageBytes) } : {}),
            ...(handoffs ? { storeCopy: handoffs.storeCopy } : {}),
        };
        let head = opened;
        let savedBy: DesignArtifactEditorOpened['savedBy'];
        const versions = new Map([[opened.revision.bodyVersion, opened]]);
        const historical = vi.fn(async (revision: DesignArtifactEditorOpened['revision']) => {
            const saved = versions.get(revision.bodyVersion);
            if (!saved) throw new Error('Revision unavailable');
            return saved;
        });
        let revisionListener: Parameters<NonNullable<DesignEditorMountInput['watchRevision']>>[1] | undefined;
        let rejectEdit: Error | undefined;
        const status = vi.fn();
        const confirm = vi.fn(async () => true);
        const persist = vi.fn();
        // The registered own-Account Action, run against the Artifact boundary: what the mounted press reaches.
        const artifactBoundary = { signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'owner' },
            services: { storage: { account: { kv: { async get() { return null; } } } },
                actions: { async execute(id: string, value: unknown, options?: { artifactBinaryTransfer?: NonNullable<
                import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> }) {
                if (id === 'artifact.get') {
                    const request = value as { artifactId: string; revision?: typeof head.revision };
                    if (template && request.artifactId === 'template') return { artifact: { artifactId: 'template',
                        header: { kind: template.kind, title: 'Launch kit' }, access: 'owner',
                        body: JSON.stringify(template), revision: opened.revision } };
                    const selected = request.revision;
                    const saved = selected ? versions.get(selected.bodyVersion) : head;
                    if (!saved) return { artifact: null };
                    const bytes = selected && saved !== head
                        ? saved.media && encodeDesignPackageV1({ snapshot: JSON.stringify(saved.work),
                            assets: [...saved.media.assets.values()], fontFaces: saved.media.fontFaces })
                        : packageBytes;
                    if (bytes) options?.artifactBinaryTransfer?.opened?.('work', bytes);
                    return { artifact: { artifactId: 'work', header: { kind: work.kind, title: 'Pricing' }, access: 'owner',
                        body: bytes ? { mime: DESIGN_PACKAGE_MIME_V1 } : JSON.stringify(saved.work), revision: saved.revision } };
                }
                if (id !== 'artifact.update') throw new Error(id);
                beforePersist?.();
                const destination = value as { uploadHandle?: string; expectedRevision: typeof head.revision; body: string };
                expect(destination.expectedRevision).toEqual(head.revision);
                packageBytes = destination.uploadHandle
                    ? options!.artifactBinaryTransfer!.consume!({ artifactId: 'work', expectedRevision: destination.expectedRevision,
                        uploadHandle: destination.uploadHandle })!.bytes : undefined;
                const media = packageBytes && decodeDesignPackageV1(packageBytes);
                const revision = { ...head.revision, bodyVersion: head.revision.bodyVersion + 1 };
                head = { ...head, work: JSON.parse(media?.snapshot ?? destination.body), media, revision, savedBy };
                if (observeSaves) versions.set(revision.bodyVersion, head);
                persist();
                return { artifactId: 'work', revision };
            } } } } as unknown as PluginAccountActionContext;
        const executeAction = vi.fn(async (id: string, value: JsonValue, options?: Pick<PluginUiActionExecutionOptions, 'signal' | 'externalActionTarget'>) => {
            if (observeSaves && id === 'artifact.revisions.list') return {
                revisions: [...versions.keys()].map(bodyVersion => ({ bodyVersion })), historyWriters: [],
            };
            if (id === 'discussion.list') return emptyDiscussions;
            if (template && id === 'artifact.list') return { items: [
                { artifactId: 'template', access: 'owner', filing: {}, header: { kind: template.kind, title: 'Launch kit' } },
            ], nextCursor: null };
            if (id === DESIGN_ACTION_IDS.frame) return designActions[id].run(value, artifactBoundary);
            if (id === 'projects.list' && handoffs) return { v: 1, items: [], coverage: 'complete', truncated: false };
            if (id === DESIGN_ACTION_IDS.assetsRemoveBackground && infer) {
                return designBackgroundRemovalActions[id].run(value, {
                    ...artifactBoundary, signal: options?.signal ?? artifactBoundary.signal,
                    services: { ...artifactBoundary.services, localInference: { run: infer, async status() { throw new Error('Unexpected status request'); } } },
                } as Parameters<typeof designBackgroundRemovalActions[typeof id]['run']>[1]);
            }
            if (id === DESIGN_ACTION_IDS.pages || id === DESIGN_ACTION_IDS.viewports || id === DESIGN_ACTION_IDS.setTokens || id === DESIGN_ACTION_IDS.modes) return designActions[id].run(value, artifactBoundary);
            if (handoffs) {
                if (id === DESIGN_ACTION_IDS.duplicate) return { artifactId: 'copy' };
                if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<main>Pricing</main>' };
                if (id === 'registries.updates.check') return { checkedAt: 1, results: [{ kind: 'designTemplate', key: 'pricing',
                    upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } } }] };
                if (id === 'registries.items.read') {
                    const { version } = value as { version: string };
                    return { item: {
                        summary: { sourceId: 'community', itemId: 'pricing', kind: 'designTemplate', title: 'Pricing', version },
                        payload: { kind: 'designTemplate', version,
                            contentBase64: btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(work)))) }, fetchedAt: 1,
                    } };
                }
            }
            if (rejectEdit && (id === DESIGN_ACTION_IDS.edit || id === DESIGN_ACTION_IDS.update)) throw rejectEdit;
            if (id === DESIGN_ACTION_IDS.update) {
                const revision = { ...head.revision, headerVersion: head.revision.headerVersion + 1 };
                head = { ...head, title: (value as { title: string }).title, revision };
                return { artifactId: 'work', revision };
            }
            if (observeSaves && id === DESIGN_ACTION_IDS.restore) return designActions[id].run(value, artifactBoundary);
            if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
            await beforeEdit?.();
            const action = designActions[DESIGN_ACTION_IDS.edit];
            if (pluginActionRequiresPresentUserIntent(action, 'ui', value, 'present_user') && !await confirm()) {
                throw new PluginError({ code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, message: 'Declined.' });
            }
            return action.run(value, artifactBoundary);
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            host.remove();
            vi.unstubAllGlobals();
        });
        const reopen = vi.fn(async () => head);
        // This device's drafts outlive the page, as the App's store does.
        const stored = new Map<string, JsonValue>();
        const deviceReads = vi.fn(async () => true);
        const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
            const value = structuredClone(stored.get(request.key) ?? null);
            if (request.operation === 'read' && !await deviceReads()) return { status: 'unavailable' as const, reason: 'storage_unavailable' as const };
            if (request.operation === 'read') return { status: 'ready' as const, value };
            if (request.operation === 'remove') stored.delete(request.key);
            if (request.operation === 'write') stored.set(request.key, structuredClone(request.value));
            if (request.operation === 'update') {
                if (request.key.startsWith('designWaitingEdits:') && request.set && refuseWaitingEdit?.()) {
                    return { status: 'unavailable' as const, reason: 'storage_unavailable' as const };
                }
                const next: Record<string, JsonValue> = { ...(value ?? request.initial) as Record<string, JsonValue>, ...request.set };
                for (const field of request.unset ?? []) delete next[field];
                if (request.append) next[request.append.field] = [...(next[request.append.field] ?? []) as JsonValue[], ...request.append.items];
                stored.set(request.key, structuredClone(next));
            }
            return { status: 'ready' as const, value: null };
        };
        let presenceListener: Parameters<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchPresence']>>[1] | undefined;
        const publishCurrentUiContext = vi.fn<NonNullable<NonNullable<DesignEditorMountInput['hostApi']>['publishCurrentUiContext']>>();
        let receiveAction: Parameters<NonNullable<NonNullable<DesignEditorMountInput['hostApi']>['watchCurrentUiAction']>>[0] | undefined;
        let page = new AbortController();
        const mount = () => act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: page.signal, serverId: 'home', chrome: 'studio',
            opened: head, reopen, onStatus: status,
            ...(template ? { readTemplate: async () => ({ work: template, revision: { headerVersion: 1, bodyVersion: 1 } }) } : {}),
            ...(observeSaves ? {
                sessionId: 'side-chat', accountEncryptionMode: observeSaves, selfAccountId: 'owner', readHistoricalWork: historical,
                watchRevision: async (_artifactId, listener) => { revisionListener = listener; return { dispose() {} }; },
            } : {}),
            ...(onImplement ? { onImplement } : {}),
            ...(handoffs ? { openWorkShare: handoffs.openWorkShare, onStoreReplace() {},
                appearanceSource: watchDesignAppearance({
                    signal: page.signal, surface: { colorScheme: 'light', theme: createSurfaceContextFixture().theme },
                    hostApi: { watchContext: async () => ({ dispose() {} }) },
                } as unknown as Parameters<typeof watchDesignAppearance>[0]),
            } : {}),
            watchPresence: async (_location, listener) => { presenceListener = listener; return { dispose() {} }; },
            presentFailure: async error => error.code === 'action_failed' ? saveFailureMessage : undefined,
            ...(browseMedia ? { hostApi: { browseMedia, version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['browseMedia'] }),
                publishCurrentUiContext: async () => {} } as unknown as NonNullable<Parameters<typeof mountDesignEditor>[0]['hostApi']> } : {}),
            ...(device || observeSaves ? { hostApi: { ...(device ? { deviceState } : {}),
                ...(writeClipboard ? { writeClipboard } : {}),
                ...(handoffs ? { openSideChat: handoffs.openSideChat } : {}), publishCurrentUiContext,
                watchCurrentUiAction: async (listener: NonNullable<typeof receiveAction>) => {
                    receiveAction = listener;
                    return { dispose() {} };
                } } as unknown as
                NonNullable<Parameters<typeof mountDesignEditor>[0]['hostApi']> } : {}),
            ...mountOptions,
            editorOptions: { initialSelection: { frameId, layerId }, ...mountOptions?.editorOptions },
        }); });
        await mount();
        /** Close the page and open the Design again on the same device. */
        const reload = async () => {
            await act(async () => { page.abort(); detach?.(); });
            page = new AbortController();
            await mount();
        };
        const key = (key: string, modifiers: KeyboardEventInit = {}, target: EventTarget = host.querySelector('.dce')!) => {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true, ...modifiers });
            target.dispatchEvent(event);
            return event.defaultPrevented;
        };
        const clipboard = (type: 'copy' | 'paste', data: Map<string, string>, files: File[] = [], target: EventTarget = host.querySelector('.dce')!) => {
            const event = new Event(type, { bubbles: true, composed: true, cancelable: true });
            Object.defineProperty(event, 'clipboardData', { value: {
                files, getData: (format: string) => data.get(format) ?? '',
                setData: (format: string, text: string) => data.set(format, text),
            } });
            target.dispatchEvent(event);
            return event.defaultPrevented;
        };
        async function saveObservedEdit(operations: DesignLayerEditV1[], author?: DesignArtifactEditorOpened['savedBy'], target: string | string[] = frameId) {
            const edit = (frameId: string) => ({ frameId, operations });
            const request = {
                ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: head.revision, mutationId: 'outside-' + head.revision.bodyVersion,
                ...(typeof target === 'string'
                    ? { ...edit(target), expectedFrameRevision: head.work.frames[target]!.frameRevision }
                    : { edits: target.map(edit) }),
            };
            savedBy = author;
            try {
                const result = await designActions[DESIGN_ACTION_IDS.edit].run(request,
                    { ...artifactBoundary, accountScope: { serverId: 'home', accountId: author?.accountId ?? 'collaborator' } });
                return () => receiveAction?.({ action: DESIGN_ACTION_IDS.edit, input: request, result });
            } finally {
                savedBy = undefined;
            }
        }
        async function approveDirectAgentText(nodeId: string, text: string) {
            const accountId = 'owner';
            const serverId = 'home';
            const serverIdentityId = 'srv_home';
            const machineId = 'machine';
            const sessionId = 'side-chat';
            const artifactId = 'design-edit-ask';
            const id = { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.edit };
            const qualifiedId = formatQualifiedPluginActionId(id);
            const action = designActions[id.localId];
            const actionInput = {
                ref: { serverId, artifactId: 'work' }, frameId, expectedRevision: head.revision,
                expectedFrameRevision: head.work.frames[frameId]!.frameRevision, mutationId: 'direct-agent-edit',
                operations: [{ op: 'set_text', nodeId, text }],
            };
            // Only the transport and installation ports are in memory. An actual Ask must
            // be created, approved and settled before the Studio sees the persisted Work.
            let stored: TargetActionApprovalRequestV1 | null = null;
            const read = async () => stored;
            const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
                if (!stored) throw new Error('Missing approval');
                const transition = admitTargetActionApprovalTransition(stored, request);
                if (transition.ok) stored = TargetActionApprovalRequestV1Schema.parse(structuredClone(request));
                return transition;
            };
            const createAsk = createTargetActionCurrentIntentAdapter({
                async create(request) { stored = request; return { artifactId }; },
                read, update,
            });
            const occurrenceId = 'installed-design';
            const target = createTargetActionExecutor({
                resolve: () => ({ ...action, ...id, qualifiedId, occurrenceId, input: actionInput, hostAccess: [], accountId,
                    sourceCustody: { kind: 'development', registeredRootId: 'design' }, policyFingerprint: 'a'.repeat(64) }),
                resolveAuthorizationFacts: () => ({ generation: { targetGeneration: occurrenceId,
                    desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                    resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
                resolveHostBinding: async resolved => ({ action: resolved,
                    serviceBinding: createUnavailablePluginInvocationServiceBinding(occurrenceId, 'direct-design-edit') }),
                requestCurrentIntent: request => createAsk({ ...request, executionOriginV1: {
                    v: 1, surface: 'agent', authority: 'account_automation', actionId: ACTION_INVOKE_ACTION_ID_V1,
                    requestId: 'direct-design-edit', accountId, serverId, serverIdentityId, machineId, sessionId,
                    caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, requesterSessionMachineId: machineId,
                    sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'agent-turn', via: 'action' },
                } }),
                invoke: async () => { throw new Error('Direct Agent edit ran before approval'); },
            });
            const pending = await target.execute({ ...id, input: actionInput, surface: 'agent',
                invocationAuthority: 'account_automation', requireCurrentIntent: true,
                replayPlacement: { serverId, machineId, defaultSessionId: sessionId } });
            expect(pending).toMatchObject({ status: 'deferred', artifactId });
            expect(await read()).toMatchObject({ status: 'open', qualifiedActionId: qualifiedId });
            expect(persist).not.toHaveBeenCalled();

            const sent: { sessionId: string; message: string }[] = [];
            const executor = createActionExecutor({
                approvalsGet: read,
                targetActionApprovalReplay: createTargetActionApprovalDecision({
                    read, update,
                    executeApproved: async ({ request, persist: persistApproval, nextTimestamp }) => {
                        expect(parseQualifiedPluginActionId(request.qualifiedActionId)).toEqual(id);
                        const claim = { ...request, status: 'executing' as const, updatedAtMs: nextTimestamp(request) };
                        const refusal = await persistApproval(claim);
                        if (refusal) return refusal;
                        savedBy = artifactWriteAttributionFromActionContextV1({
                            surface: 'ui', authority: 'present_user', runtimeAccountId: accountId,
                            approvedActionReplay: { origin: claim.executionOriginV1 },
                        }, true).savedBy;
                        try {
                            const result = await action.run(StrictJsonValueSchema.parse(claim.input), artifactBoundary);
                            return await settleTargetActionExecution({ request: claim, result: { ok: true, result },
                                operationCredentialUses: [], persist: persistApproval, executedAtMs: nextTimestamp(claim) });
                        } finally {
                            savedBy = undefined;
                        }
                    },
                }),
                sessionSendMessage: async message => {
                    sent.push({ sessionId: message.sessionId, message: message.message });
                    return { status: 'accepted', localId: message.localId! };
                },
            });
            const decision = await executor.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision: 'approve' },
                { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId });
            expect(decision).toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'accepted' } } });
            expect(await read()).toMatchObject({ status: 'executed', execution: {
                ok: true, result: { frameRevision: head.work.frames[frameId]!.frameRevision,
                    result: { inverse: [expect.objectContaining({ op: 'set_text', nodeId })] } },
            } });
            expect(head.savedBy).toEqual({ kind: 'agent', accountId, sessionId });
            expect(sent).toHaveLength(1);
            expect(sent[0]!.sessionId).toBe(sessionId);
            expect(JSON.parse(sent[0]!.message)).toMatchObject({ actionId: qualifiedId, status: 'executed' });
        }
        return { host, reload, deviceReads, executeAction, frameId, layerId, key, clipboard, status, confirm, persist, reopen, historical,
            waitingEdits: createDesignWaitingEdits({ request: deviceState, key: 'designWaitingEdits:["home","work"]' }),
            publishRevision: () => revisionListener?.(head.revision),
            /** The Home announced a newer revision whose read failed. */
            announceUnread: () => revisionListener?.(),
            saveObservedEdit, approveDirectAgentText, publishCurrentUiContext,
            saveObservedText: (nodeId: string, text: string, author?: DesignArtifactEditorOpened['savedBy'], targetFrameId = frameId) =>
                saveObservedEdit([{ op: 'set_text', nodeId, text }], author, targetFrameId),
            async uploadFromAnotherStudio() {
                const author = { kind: 'person', accountId: 'collaborator' } as const;
                savedBy = author;
                try {
                    await designMediaActions[DESIGN_ACTION_IDS.assetsAdd].run({
                        ref: { serverId: 'home', artifactId: 'work' }, expectedRevision: head.revision,
                        mime: 'image/png', data: btoa(String.fromCharCode(...png)),
                    }, { ...artifactBoundary, accountScope: { serverId: 'home', accountId: author.accountId } });
                } finally {
                    savedBy = undefined;
                }
            },
            async addFontFromAnotherStudio(bytes: Uint8Array) {
                const fontUrl = 'https://fonts.gstatic.com/s/instrumentserif/regular.woff2';
                const http = { async request({ url }: { url: string }) {
                    return { status: 200, body: url === fontUrl ? bytes : new TextEncoder()
                        .encode(`@font-face { font-family: 'Instrument Serif'; src: url(${fontUrl}) format('woff2'); }`) };
                } };
                await designMediaActions[DESIGN_ACTION_IDS.fontsAdd].run({
                    artifactId: 'work', expectedRevision: head.revision, family: 'Instrument Serif',
                }, { ...artifactBoundary, services: { ...artifactBoundary.services, http } } as
                    Parameters<typeof designMediaActions[typeof DESIGN_ACTION_IDS.fontsAdd]['run']>[1]);
            },
            /** What the host pushes when the App loses the Home, and when it is connected again. */
            connection: (state: 'lost' | 'back') => presenceListener?.(state === 'lost' ? null : { v: 1, artifactId: 'work', state: 'active', viewers: [] }), nodes: () => head.work.frames[frameId]!.layerTree.nodes,
            editFromAnotherStudio: async (operations: unknown, targetFrameId = frameId) => designActions[DESIGN_ACTION_IDS.edit].run({
                ref: { serverId: 'home', artifactId: 'work' }, frameId: targetFrameId, expectedRevision: head.revision,
                expectedFrameRevision: head.work.frames[targetFrameId]!.frameRevision, mutationId: 'other-studio', operations,
            }, { ...artifactBoundary, accountScope: { serverId: 'home', accountId: 'collaborator' } }),
            media: () => head.media, scene: () => head.work, called: () => executeAction.mock.calls.map(([id]) => id),
            canEdit: (canEdit: boolean) => { head = { ...head, canEdit }; },
            waitingEditCount: () => Object.keys(stored.get('designWaitingEdits:["home","work"]') ?? {}).length,
            conflict: (error?: Error) => { rejectEdit = error ?? new Error('The Design work changed.'); }, recover: () => { rejectEdit = undefined; }, writes: () => executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit) };
    }

    it('uses the saved viewport revision for the next layer edit without reopening the Work', async () => {
        const f = await studio({ viewportId: 'mobile' });
        const button = (label: string) => [...f.host.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
        await act(async () => button('Pricing: rename or link to a Project').click());
        await act(async () => button('Viewports…').click());
        const type = (input: HTMLInputElement, value: string) => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const add = f.host.querySelector<HTMLFormElement>('form[aria-label="Add a size"]')!;
        await act(async () => {
            type(add.querySelector<HTMLInputElement>('[aria-label="Viewport name"]')!, 'Poster');
            type(add.querySelector<HTMLInputElement>('[aria-label=Width]')!, '1000');
            type(add.querySelector<HTMLInputElement>('[aria-label=Height]')!, '1500');
        });
        await act(async () => add.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
        for (const width of ['420', '440']) {
            await act(async () => button('Edit Mobile').click());
            const edit = f.host.querySelector<HTMLFormElement>('form[aria-label="Edit Mobile"]')!;
            const input = edit.querySelector<HTMLInputElement>('[aria-label=Width]')!;
            await act(async () => type(input, width));
            await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
        }
        await act(async () => button('Delete Poster').click());
        expect(f.persist).toHaveBeenCalledTimes(4);
        expect(f.scene().viewports).toEqual([
            { id: 'desktop', name: 'Desktop', width: 1440, height: 900 },
            { id: 'mobile', name: 'Mobile', width: 440, height: 844 },
        ]);
        expect(f.scene().frames[f.frameId]!.frameRevision).toBe(4);
        expect(f.scene().frames.welcome!.frameRevision).toBe(1);
        expect(button('Edit Poster')).toBeUndefined();
        await act(async () => button('Pricing: rename or link to a Project').click());
        await act(async () => { expect(f.key('d', { metaKey: true })).toBe(true); });
        expect(f.writes()).toHaveLength(1);
        expect(f.writes()[0]![1]).toMatchObject({ expectedRevision: { headerVersion: 1, bodyVersion: 5 }, expectedFrameRevision: 4 });
        expect(f.persist).toHaveBeenCalledTimes(5);
        expect(f.scene().frames[f.frameId]!.frameRevision).toBe(6);
        expect(f.reopen, 'confirmed edits must not fetch the Work package again').not.toHaveBeenCalled();
    });

    it('duplicates a subtree with stable IDs, deletes that selection, and replays acknowledged undo and redo', async () => {
        const f = await studio();
        const original = Object.keys(f.nodes());
        await act(async () => { expect(f.key('d', { metaKey: true })).toBe(true); });
        const duplicated = Object.keys(f.nodes());
        expect(duplicated.length).toBeGreaterThan(original.length);
        await act(async () => { f.key('Backspace'); });
        expect(Object.keys(f.nodes())).toEqual(original);
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(Object.keys(f.nodes()).sort()).toEqual(duplicated.sort());
        await act(async () => { f.key('z', { ctrlKey: true, shiftKey: true }); });
        expect(Object.keys(f.nodes())).toEqual(original);
        expect(f.writes()).toHaveLength(4);
    });

    it('keeps flow offsets cumulative and undoes and redoes the resulting style batch', async () => {
        const f = await studio();
        const layer = () => [...f.host.querySelectorAll<HTMLElement>('[data-dce-placement]')]
            .map(host => host.shadowRoot?.querySelector(`[data-sc-layer="${f.layerId}"]`))
            .find(Boolean)!;
        const drag = () => {
            const node = layer();
            for (const [type, x, y] of [['pointerdown', 20, 20], ['pointermove', 30, 25], ['pointerup', 30, 25]] as const) {
                node.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y, altKey: true }));
            }
        };
        await act(async () => drag());
        const afterFirst = f.nodes()[f.layerId]!;
        await act(async () => drag());
        const afterSecond = f.nodes()[f.layerId]!;
        expect(afterSecond).toMatchObject({ styles: { transform: 'rotate(15deg) scale(1.2)' } });
        expect(afterSecond).not.toEqual(afterFirst);
        const firstStyles = (afterFirst.kind === 'element' ? afterFirst.styles.translate : '')!.split(' ').map(value => parseFloat(value));
        const secondStyles = (afterSecond.kind === 'element' ? afterSecond.styles.translate : '')!.split(' ').map(value => parseFloat(value));
        expect(secondStyles[0]! - firstStyles[0]!).toBeCloseTo(firstStyles[0]! - 12);
        expect(secondStyles[1]! - firstStyles[1]!).toBeCloseTo(firstStyles[1]! - 3);
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.nodes()[f.layerId]).toEqual(afterFirst);
        await act(async () => { f.key('y', { ctrlKey: true }); });
        expect(f.nodes()[f.layerId]).toEqual(afterSecond);
    });

    it('invalidates history on conflict and clears redo after a fresh edit', async () => {
        const f = await studio();
        await act(async () => { f.key('d', { ctrlKey: true }); });
        await act(async () => { f.key('z', { ctrlKey: true }); });
        await act(async () => { f.key('Delete'); });
        await act(async () => { f.key('y', { ctrlKey: true }); });
        expect(f.writes()).toHaveLength(3);
        f.conflict();
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.status).toHaveBeenLastCalledWith('The Design work changed.');
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.writes()).toHaveLength(4);
    });

    it('keeps text and image paste out of Play and saves a paste after stopping', async () => {
        const f = await studio();
        const button = (label: string) => [...f.host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
        const original = Object.keys(f.nodes());
        await act(async () => button('Play').click());
        const stop = button('Stop');
        stop.focus();
        const text = new Map([['text/plain', 'Pasted layer']]);
        const image = new File(['<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10"/></svg>'], 'shape.svg', { type: 'image/svg+xml' });
        const handled: boolean[] = [];
        await act(async () => { handled.push(f.clipboard('paste', text, [], stop)); });
        await act(async () => { handled.push(f.clipboard('paste', new Map(), [image], stop)); });
        expect(handled).toEqual([false, false]);
        expect(f.writes()).toHaveLength(0);
        await f.reload();
        expect(Object.keys(f.nodes())).toEqual(original);
        await act(async () => button('Play').click());
        await act(async () => button('Stop').click());
        await act(async () => { f.clipboard('paste', text); });
        expect(f.writes()).toHaveLength(1);
        await f.reload();
        expect(Object.keys(f.nodes())).toEqual(expect.arrayContaining(original));
        expect(Object.values(f.nodes()).filter(node => node.kind === 'text' && node.text === 'Pasted layer')).toHaveLength(1);
    });

    it('copies and pastes layers, imports HTML/SVG/plain text, and refuses an unsafe fragment', async () => {
        const f = await studio();
        const copied = new Map<string, string>();
        expect(f.clipboard('copy', copied)).toBe(true);
        expect(copied.get('text/html')).toContain('Start a Team');
        const original = Object.keys(f.nodes()).length;
        await act(async () => { f.clipboard('paste', copied); });
        expect(Object.keys(f.nodes()).length).toBeGreaterThan(original);
        for (const [format, value] of [
            ['text/html', '<html><body><!--StartFragment--><section><p>Imported</p></section><!--EndFragment--></body></html>'],
            ['text/plain', '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>'],
            ['text/plain', '2 < 3'],
        ] as const) {
            await act(async () => { f.clipboard('paste', new Map([[format, value]])); });
        }
        expect(Object.values(f.nodes())).toEqual(expect.arrayContaining([
            expect.objectContaining({ tag: 'section' }), expect.objectContaining({ namespace: 'svg', tag: 'path' }),
            expect.objectContaining({ kind: 'text', text: '2 < 3' }),
        ]));
        await act(async () => { f.clipboard('paste', new Map([['text/html', '<svg><path d="M0 0" onload="alert(1)"/></svg>']])); });
        expect(f.writes()).toHaveLength(4);
        expect(f.status).toHaveBeenLastCalledWith(expect.stringMatching(/paste/i));
    });

    it.each(['checks', 'PDF'] as const)('uses the saved cutout on the first %s request', async operation => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const source = createDesignPackageAssetV1('image/gif', gif);
        const cutout = createDesignPackageAssetV1('image/png', png);
        const inference = Promise.withResolvers<void>();
        const started = vi.fn();
        const f = await studio({ image: source, cutoutOnSecondPage: operation === 'PDF', infer: async () => {
            started();
            await inference.promise;
            return { image: { mimeType: 'image/png', bytes: png } };
        } });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.trim() === label || button.getAttribute('aria-label') === label)!.click());
        const run = f.executeAction.getMockImplementation()!;
        const render = vi.fn(async (value: JsonValue) => {
            const target = value as Parameters<typeof resolveDesignRenderScene>[1] & {
                pages?: Parameters<typeof resolveDesignRenderScene>[1][];
            };
            const targets = [target, ...(target.pages ?? [])];
            expect(targets.map(page => page.frameId)).toEqual(operation === 'PDF' ? ['checkout', f.frameId, 'welcome', 'connect'] : [f.frameId]);
            const scenes = targets.map(page => resolveDesignRenderScene(f.scene(), page));
            expect(scenes.map(scene => scene.ok ? 'rendered' : scene.code)).toEqual(targets.map(() => 'rendered'));
            const scene = scenes[targets.findIndex(page => page.frameId === f.frameId)]!;
            expect(scene.ok && scene.frame.layerTree.nodes[f.layerId]).toMatchObject({ assetId: cutout.assetId });
            return operation === 'PDF' ? { pdfBase64: btoa('%PDF') } : {
                issues: [], summary: { errors: 0, warnings: 0 },
                checks: { contrast: 'passed', safeZone: 'passed', imageResolution: 'passed', altText: 'passed' },
            };
        });
        f.executeAction.mockImplementation(async (id, value, options) => {
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<h1>Pricing</h1>' };
            if (id === (operation === 'PDF' ? DESIGN_ACTION_IDS.screenshot : DESIGN_ACTION_IDS.lint)) return render(value);
            return run(id, value, options);
        });
        const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
        URL.createObjectURL = () => 'blob:design';
        URL.revokeObjectURL = () => undefined;
        const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        try {
            if (operation === 'PDF') {
                const hero = [...f.host.querySelectorAll('[data-dce-placement]')].map(placement =>
                    placement.shadowRoot?.querySelector('[data-sc-layer="hero-image"]')).find(Boolean)!;
                await act(async () => hero.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 })));
            }
            await press('Style');
            await press('Remove background');
            expect(started).toHaveBeenCalledOnce();
            await press('Export / Code');
            await press('Image');
            if (operation === 'PDF') {
                await press('PDF');
                await press('All frames');
            }
            await press(operation === 'PDF' ? 'Download PDF' : 'Run checks');
            expect(render).not.toHaveBeenCalled();
            await act(async () => inference.resolve());
            expect(f.nodes()[f.layerId]).toMatchObject({ assetId: cutout.assetId });
            expect(render).toHaveBeenCalledOnce();
            // The Action boundary captures assertions as rejected promises, so surface the result here.
            await expect(render.mock.results[0]!.value).resolves.toBeDefined();
            if (operation === 'PDF') expect(download).toHaveBeenCalledOnce();
            expect(f.host.textContent).toContain(operation === 'PDF' ? 'Downloaded all-frames.pdf.' : 'Checks complete.');
        } finally {
            await act(async () => inference.resolve());
            download.mockRestore();
            URL.createObjectURL = urls.create;
            URL.revokeObjectURL = urls.revoke;
        }
    });

    it('saves another layer during background removal and keeps it through cutout Undo', async () => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const source = createDesignPackageAssetV1('image/gif', gif);
        const cutout = createDesignPackageAssetV1('image/png', png);
        const inference = Promise.withResolvers<void>();
        const started = vi.fn();
        const f = await studio({ image: source, secondImage: true, infer: async () => {
            started();
            await inference.promise;
            return { image: { mimeType: 'image/png', bytes: png } };
        } });
        const otherLayerId = layerIdByName(f.scene(), f.frameId, 'Start a Team');
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        const remove = [...f.host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Remove background')!;
        try {
            await act(async () => remove.click());
            expect(started).toHaveBeenCalledOnce();
            const selectSecondImage = () => {
                const second = [...f.host.querySelectorAll('[data-dce-placement]')]
                    .map(placement => placement.shadowRoot?.querySelector('[data-sc-layer="second-image"]')).find(Boolean)!;
                return act(async () => second.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 })));
            };
            const secondButton = () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
                .find(button => button.textContent?.trim() === 'Remove background')!;
            await selectSecondImage();
            expect(secondButton().disabled).toBe(true);
            const otherLayer = [...f.host.querySelectorAll('[data-dce-placement]')]
                .map(placement => placement.shadowRoot?.querySelector(`[data-sc-layer="${otherLayerId}"]`)).find(Boolean)!;
            await act(async () => otherLayer.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 })));
            await act(async () => { expect(f.key('Delete')).toBe(true); });
            expect(f.nodes()[otherLayerId]).toBeUndefined();
            expect(f.nodes()[f.layerId]).toMatchObject({ assetId: source.assetId });
            await act(async () => inference.resolve());
            expect(f.nodes()[otherLayerId]).toBeUndefined();
            expect(f.nodes()[f.layerId]).toMatchObject({ assetId: cutout.assetId });
            await selectSecondImage();
            expect(secondButton().disabled).toBe(false);
            expect(f.status).toHaveBeenLastCalledWith('Background removed.', { label: 'Undo', run: expect.any(Function) });
            const undo = f.status.mock.lastCall![1] as { run(): Promise<void> };
            await act(async () => undo.run());
            expect(f.nodes()[f.layerId]).toMatchObject({ assetId: source.assetId });
            expect(f.nodes()[otherLayerId]).toBeUndefined();
        } finally {
            await act(async () => inference.resolve());
        }
    });

    it('keeps a replacement picture when a queued cutout loses its preceding save', async () => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const source = createDesignPackageAssetV1('image/gif', gif);
        const replacement = createDesignPackageAssetV1('image/png', png);
        const cutout = createDesignPackageAssetV1('image/png', Uint8Array.of(...png, 0));
        const first = Promise.withResolvers<void>();
        const saving = vi.fn();
        const infer = vi.fn(async () => ({ image: { mimeType: 'image/png' as const, bytes: cutout.bytes } }));
        const f = await studio({ image: source, infer, beforeEdit: () => { saving(); return first.promise; } });
        const otherLayerId = layerIdByName(f.scene(), f.frameId, 'Start a Team');
        const select = (nodeId: string) => act(async () => {
            const layer = [...f.host.querySelectorAll('[data-dce-placement]')]
                .map(placement => placement.shadowRoot?.querySelector(`[data-sc-layer="${nodeId}"]`)).find(Boolean)!;
            layer.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, buttons: 1 }));
        });
        const remove = () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.trim() === 'Remove background')!;

        try {
            await select(otherLayerId);
            await act(async () => { expect(f.key('Delete')).toBe(true); });
            expect(saving).toHaveBeenCalledOnce();
            await select(f.layerId);
            await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
                .find(tab => tab.textContent === 'Style')!.click());
            expect(remove().disabled).toBe(false);
            await act(async () => remove().click());
            expect(infer).not.toHaveBeenCalled();

            await f.uploadFromAnotherStudio();
            await f.editFromAnotherStudio([{ op: 'set_asset', nodeId: f.layerId, assetId: replacement.assetId }]);
            expect(f.nodes()[f.layerId]).toMatchObject({ assetId: replacement.assetId });
        } finally {
            await act(async () => first.resolve());
        }

        expect(f.reopen).toHaveBeenCalled();
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: replacement.assetId });
        expect(f.nodes()[otherLayerId]).toBeDefined();
        expect(infer).not.toHaveBeenCalled();
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });

        await select(f.layerId);
        await act(async () => remove().click());
        expect(infer).toHaveBeenCalledOnce();
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: cutout.assetId });
        const undo = f.status.mock.lastCall![1] as { run(): Promise<void> };
        await act(async () => undo.run());
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: replacement.assetId });
    });

    it('keeps the replacement when a collaborator changes the picture during computer choice', async () => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const source = createDesignPackageAssetV1('image/gif', gif);
        const replacement = createDesignPackageAssetV1('image/png', png);
        const cutout = createDesignPackageAssetV1('image/png', Uint8Array.of(...png, 0));
        const selected = {
            kind: 'machineTarget', target: { serverId: 'home', machineId: 'online-machine' },
            machineDisplayName: 'Online computer',
        } as const;
        const choice = Promise.withResolvers<typeof selected>();
        const selectActionInput = vi.fn(() => choice.promise);
        const infer = vi.fn<import('@happier-dev/plugin-sdk').LocalInferenceService['run']>(async () =>
            ({ image: { mimeType: 'image/png', bytes: cutout.bytes } }));
        const f = await studio({ image: source, infer, observeSaves: 'plain',
            mountOptions: { hostApi: { selectActionInput, publishCurrentUiContext: async () => {} } as NonNullable<DesignEditorMountInput['hostApi']> } });
        const run = f.executeAction.getMockImplementation()!;
        // The host refuses the original (offline) target before a daemon or model service sees the request.
        f.executeAction.mockImplementation(async (id, value, options) => {
            if (id === DESIGN_ACTION_IDS.assetsRemoveBackground && !options?.externalActionTarget) {
                throw new PluginError({ code: 'machine_offline' });
            }
            return run(id, value, options);
        });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll('button')]
            .find(button => button.textContent?.trim() === label)!.click());
        await press('Style');
        await press('Remove background');
        await press('Choose Machine');
        expect(selectActionInput).toHaveBeenCalledOnce();

        await act(async () => {
            await f.uploadFromAnotherStudio();
            await f.editFromAnotherStudio([{ op: 'set_asset', nodeId: f.layerId, assetId: replacement.assetId }]);
            f.publishRevision();
        });
        expect(f.reopen).toHaveBeenCalled();
        await act(async () => choice.resolve(selected));

        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: replacement.assetId });
        expect(infer).not.toHaveBeenCalled();
        await press('Remove background');
        expect(infer).toHaveBeenCalledOnce();
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: cutout.assetId });
    });

    it.each(['action_failed', 'network_error'] as const)('reuses the acknowledged first page when the first frame needs a Retry after %s', async code => {
        const f = await studio({ blank: true, observeSaves: 'plain' });
        const run = f.executeAction.getMockImplementation()!;
        let refuseFrame = true;
        f.executeAction.mockImplementation(async (id, value, options) => {
            if (id === DESIGN_ACTION_IDS.frame && refuseFrame) {
                refuseFrame = false;
                throw new PluginError({ code, message: 'Save refused.' });
            }
            return run(id, value, options);
        });
        expect(f.scene().roots).toEqual([]);
        await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Frame"]')!.click());
        await act(async () => {
            const canvas = f.host.querySelector('.dce-canvas')!;
            for (const type of ['pointerdown', 'pointerup']) {
                const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: 300, clientY: 300, button: 0 });
                Object.defineProperty(event, 'pointerId', { value: 1 });
                canvas.dispatchEvent(event);
            }
        });
        expect(f.persist).toHaveBeenCalledOnce();
        const pageId = f.scene().roots[0]!;
        expect(f.scene().nodes[pageId]?.children).toEqual([]);
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        await f.reload();
        const scene = f.scene();
        expect(scene.roots).toEqual([pageId]);
        const frameIds = Object.keys(scene.frames);
        expect(frameIds).toHaveLength(1);
        expect(scene.nodes[pageId]!.children).toEqual(frameIds);
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect((await f.historical({ headerVersion: 1, bodyVersion: 2 })).work.roots).toEqual([pageId]);
        expect((await f.historical({ headerVersion: 1, bodyVersion: 3 })).work.roots).toEqual([pageId]);
    });

    it('keeps the peer version on an ordinary Retry until Studio warns about replacement', async () => {
        const beforePersist = vi.fn().mockImplementationOnce(() => {
            throw new PluginError({ code: 'action_failed', message: 'Save refused.' });
        });
        const f = await studio({ device: true, observeSaves: 'plain', beforePersist });
        const id = layerIdByName(f.scene(), f.frameId, 'Headline');
        const textId = (f.nodes()[id] as { children: string[] }).children[0]!;
        const read = f.reopen.getMockImplementation()!;
        f.reopen.mockImplementationOnce(async () => {
            await f.saveObservedText(textId, 'Peer headline', { kind: 'person', accountId: 'collaborator' });
            return read();
        });
        const headline = [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)).find(Boolean)!;
        await act(async () => {
            headline.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(headline.getAttribute('contenteditable')).toBe('plaintext-only');
            headline.textContent = 'Local headline';
            headline.dispatchEvent(new FocusEvent('blur'));
        });
        expect(f.waitingEditCount()).toBe(1);
        expect(f.status.mock.lastCall?.[0]).not.toContain('Retry replaces the other version');
        const retry = () => {
            const action = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
            expect(action?.label).toBe('Retry');
            return act(async () => action!.run());
        };
        await retry();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Peer headline' });
        expect(f.waitingEditCount()).toBe(1);
        expect(f.status.mock.lastCall?.[0]).toContain('Retry replaces the other version');
        await retry();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local headline' });
        expect(f.waitingEditCount()).toBe(0);
        await f.reload();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local headline' });
        expect((await f.historical({ headerVersion: 1, bodyVersion: 2 })).work.frames[f.frameId]!.layerTree.nodes[textId])
            .toMatchObject({ text: 'Peer headline' });
    });

    it('retries opening a committed cutout without running inference again', async () => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const source = createDesignPackageAssetV1('image/gif', gif);
        const cutout = createDesignPackageAssetV1('image/png', png);
        const infer = vi.fn(async () => ({ image: { mimeType: 'image/png' as const, bytes: png } }));
        const f = await studio({ image: source, infer, observeSaves: 'plain' });
        const button = (label: string) => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
        await act(async () => button('Style').click());
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        await act(async () => button('Remove background').click());
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: cutout.assetId });
        expect(f.media()?.assets.get(cutout.assetId)?.bytes).toEqual(png);
        await act(async () => button('Remove background').click());
        expect(infer).toHaveBeenCalledOnce();
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(infer).toHaveBeenCalledOnce();
        expect(f.persist).toHaveBeenCalledOnce();
        const shown = () => [...f.host.querySelectorAll('[data-dce-placement]')].map(placement =>
            placement.shadowRoot?.querySelector<HTMLImageElement>(`img[data-sc-layer="${f.layerId}"]`)).find(Boolean)?.src;
        expect(shown()).toMatch(/^data:image\/png;base64,/u);
        await act(async () => button('Undo').click());
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: source.assetId });
    });

    it('keeps waiting edits for Retry when another writer changed the same frame', async () => {
        const first = Promise.withResolvers<void>();
        const started = vi.fn();
        const f = await studio({ beforeEdit: () => { started(); return first.promise; } });
        const textId = f.nodes()[f.layerId]!.kind === 'element'
            ? (f.nodes()[f.layerId] as { children: string[] }).children[0]!
            : f.layerId;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const type = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        try {
            await type('Local A');
            expect(started).toHaveBeenCalledOnce();
            await type('Local B');
            await f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator' }]);
        } finally {
            await act(async () => first.resolve());
        }
        expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator' });
        expect(layer().textContent).toBe('Collaborator');
        expect(f.persist).toHaveBeenCalledOnce();
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });

        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
        await act(async () => retry.run());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local B' });
        expect(f.persist).toHaveBeenCalledTimes(3);
        expect(f.status).toHaveBeenLastCalledWith('');
    });

    it('does not reopen an older waiting edit after newer text saves on the same layer', async () => {
        const f = await studio({ device: true, observeSaves: 'plain' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const peerText = Object.keys(f.nodes()).find(id => id !== textId && f.nodes()[id]?.kind === 'text')!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const type = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });

        await f.editFromAnotherStudio([{ op: 'set_text', nodeId: peerText, text: 'Peer first' }]);
        await type('Older waiting text');
        expect(f.status.mock.lastCall?.[1]).toMatchObject({ label: 'Retry' });
        expect(f.waitingEditCount()).toBe(1);

        await f.editFromAnotherStudio([{ op: 'set_text', nodeId: peerText, text: 'Peer second' }]);
        await act(async () => f.publishRevision());
        await type('Newer saved text');
        expect(f.nodes()[textId]).toMatchObject({ text: 'Newer saved text' });

        f.status.mockClear();
        await f.reload();
        expect(f.waitingEditCount()).toBe(0);
        expect(f.status.mock.calls.some(([, action]) => action?.label === 'Retry')).toBe(false);
        expect(f.nodes()[textId]).toMatchObject({ text: 'Newer saved text' });
        expect(f.nodes()[peerText]).toMatchObject({ text: 'Peer second' });
    });

    async function readStudioTestFont() {
        return new Uint8Array(await readFile(resolve(process.cwd(), '../../../apps/website/public/r11/media/design/fonts/instrument-serif.woff2')));
    }

    it.each(['insert', 'undo', 'upload', 'rename', 'single writer', 'reopen Retry', 'peer before Retry'] as const)('keeps template history safe during %s', async scenario => {
        const template = createPricingWork();
        const f = await studio({ observeSaves: 'plain', template });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const startingFrames = Object.keys(f.scene().frames);
        const band = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const reopenAfter = (peerSave: () => Promise<unknown>) => {
            const read = f.reopen.getMockImplementation()!;
            f.reopen.mockImplementationOnce(async () => {
                await peerSave();
                return read();
            });
        };
        const insertTemplate = async () => {
            const panel = await openInsertPanel(f.host, 'templates');
            const insert = () => [...panel.querySelectorAll('button')]
                .find(button => button.textContent?.trim() === `Insert all ${Object.keys(template.frames).length}`);
            if (!insert()) {
                const launch = await vi.waitFor(() => insertChoice(panel, 'Launch kit'));
                await act(async () => launch.click());
            }
            await act(async () => insert()!.click());
        };
        const peerText = () => f.saveObservedText(textId, 'Peer text');
        if (scenario === 'insert') reopenAfter(peerText);
        if (scenario === 'rename') reopenAfter(() => f.executeAction(DESIGN_ACTION_IDS.update, { title: 'Renamed by peer' }));
        const retryingReopen = scenario === 'reopen Retry' || scenario === 'peer before Retry';
        if (retryingReopen) f.reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
        await insertTemplate();
        const framesAfterInsert = Object.keys(f.scene().frames);
        expect(framesAfterInsert).toHaveLength(startingFrames.length + Object.keys(template.frames).length);
        if (retryingReopen) {
            expect(f.persist).toHaveBeenCalledOnce();
            const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
            expect(retry?.label).toBe('Retry');
            if (scenario === 'peer before Retry') await peerText();
            const beforeRetry = f.persist.mock.calls.length;
            await act(async () => retry!.run());
            expect(f.persist).toHaveBeenCalledTimes(beforeRetry);
            expect(Object.keys(f.scene().frames)).toEqual(framesAfterInsert);
            if (scenario === 'peer before Retry') {
                expect(band('Undo').disabled).toBe(true);
                await f.reload();
                expect(f.nodes()[textId]).toMatchObject({ text: 'Peer text' });
                expect(Object.keys(f.scene().frames)).toEqual(framesAfterInsert);
                return;
            }
            expect(band('Undo').disabled).toBe(false);
        }
        if (scenario === 'upload') {
            await insertTemplate();
            expect(Object.keys(f.scene().frames).length).toBeGreaterThan(framesAfterInsert.length);
            const font = await readStudioTestFont();
            reopenAfter(async () => {
                await f.uploadFromAnotherStudio();
                await f.addFontFromAnotherStudio(font);
            });
        }
        if (scenario === 'undo') reopenAfter(peerText);

        const restores = () => f.called().filter(id => id === DESIGN_ACTION_IDS.restore);
        const undoOffered = f.status.mock.calls.some(([, action]) => action?.label === 'Undo');
        await act(async () => band('Undo').click());
        if (scenario === 'undo') await act(async () => band('Redo').click());
        if (scenario === 'upload') {
            expect(f.scene().assets).toHaveLength(2);
            await act(async () => band('Undo').click());
            await act(async () => band('Redo').click());
        }

        await f.reload();
        if (scenario === 'insert' || scenario === 'undo') expect(f.nodes()[textId]).toMatchObject({ text: 'Peer text' });
        if (scenario === 'upload') {
            expect(f.scene().assets).toHaveLength(2);
            expect(f.media()?.fontFaces.map(face => face.family)).toEqual(['Instrument Serif']);
        }
        if (scenario === 'rename') {
            expect(undoOffered).toBe(true);
            expect(f.host.textContent).toContain('Renamed by peer');
        }
        expect(restores()).toHaveLength(scenario === 'insert' ? 0 : 1);
        expect(Object.keys(f.scene().frames)).toEqual(scenario === 'insert' || scenario === 'upload' ? framesAfterInsert : startingFrames);
    });

    it.each(['New frame', 'Add a format'] as const)('reopens the frame saved by %s without replacing a peer edit', async control => {
        const f = await studio({ observeSaves: 'plain', viewportId: 'mobile', fill: control === 'Add a format' });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => (button.getAttribute('aria-label') ?? button.querySelector('b')?.textContent ?? button.textContent?.trim()) === label)!.click());
        const originals = Object.keys(f.scene().frames);
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
        if (control === 'New frame') {
            await press('Frame');
            await press('New frame');
        } else {
            await press('Fill');
            await press('Add a format');
            await press('Instagram portrait');
        }
        expect(f.persist).toHaveBeenCalledOnce();
        const added = Object.keys(f.scene().frames).find(id => !originals.includes(id))!;
        expect(added).toBeDefined();
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await f.editFromAnotherStudio([{ op: 'insert_layers', parentId: null, layerTree: {
            roots: ['peer-text'], nodes: { 'peer-text': { kind: 'text', text: 'Collaborator' } },
        } }], added);
        if (control === 'Add a format') {
            f.reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
            await act(async () => retry!.run());
            await act(async () => { f.connection('lost'); f.connection('back'); });
        } else {
            await act(async () => retry!.run());
        }
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(f.called().filter(id => id === DESIGN_ACTION_IDS.frame)).toHaveLength(1);
        expect(Object.keys(f.scene().frames)).toEqual([...originals, added]);
        await f.reload();
        expect(f.scene().frames[added]?.layerTree.nodes['peer-text']).toMatchObject({ text: 'Collaborator' });
    });

    it('retries a frame creation that received no acknowledgement', async () => {
        const f = await studio({ observeSaves: 'plain' });
        const run = f.executeAction.getMockImplementation()!;
        f.executeAction.mockImplementation(async (id, value, options) => {
            if (id === DESIGN_ACTION_IDS.frame) {
                f.executeAction.mockImplementation(run);
                throw new PluginError({ code: 'network_error' });
            }
            return run(id, value, options);
        });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => (button.getAttribute('aria-label') ?? button.querySelector('b')?.textContent) === label)!.click());
        const startingFrames = Object.keys(f.scene().frames);
        await press('Frame');
        await press('New frame');
        expect(f.persist).not.toHaveBeenCalled();
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(f.persist).toHaveBeenCalledOnce();
        expect(Object.keys(f.scene().frames)).toHaveLength(startingFrames.length + 1);
    });

    it.each(['the same text', 'another text of the frame'] as const)('asks before an open text replaces what somebody else saved meanwhile in %s', async place => {
        const f = await studio({ observeSaves: 'plain', device: true });
        const id = layerIdByName(f.scene(), f.frameId, 'Headline');
        const otherId = layerIdByName(f.scene(), f.frameId, 'Subhead');
        const textOf = (layer: string) => (f.nodes()[layer] as { children: string[] }).children[0]!;
        const peerText = place === 'the same text' ? textOf(id) : textOf(otherId);
        const headline = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)).find(Boolean)!;
        await act(async () => {
            headline().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            headline().textContent = 'Typed here';
        });
        await f.saveObservedText(peerText, 'Saved by somebody else', { kind: 'person', accountId: 'collaborator' });
        await act(async () => f.publishRevision());
        expect(headline().textContent).toBe('Typed here');
        await act(async () => headline().dispatchEvent(new FocusEvent('blur')));
        expect(f.nodes()[peerText]).toMatchObject({ text: 'Saved by somebody else' });
        if (place === 'the same text') {
            expect(f.status.mock.lastCall?.[0]).toContain('Retry replaces the other version');
            const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> };
            await act(async () => retry.run());
        }
        expect(f.nodes()[textOf(id)]).toMatchObject({ text: 'Typed here' });
        expect(f.waitingEditCount()).toBe(0);
    });

    it('says that somebody else’s change could not be read, and Retry brings it in', async () => {
        const f = await studio({ observeSaves: 'plain' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const shown = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!.textContent;
        await f.saveObservedText(textId, 'Saved by somebody else', { kind: 'person', accountId: 'collaborator' });
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'server_unreachable' }));
        await act(async () => f.announceUnread());
        expect(shown()).not.toBe('Saved by somebody else');
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(f.status.mock.lastCall?.[0]).toBeTruthy();
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        await act(async () => vi.waitFor(() => expect(shown()).toBe('Saved by somebody else')));
        expect(f.status.mock.lastCall?.[0]).toBe('');
    });

    it('reopens a saved rebased text edit without overwriting newer text', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true, device: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        await f.saveObservedText(textId, 'Other frame', undefined, 'checkout');
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        await act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = 'Local text';
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local text' });
        expect(f.persist).toHaveBeenCalledTimes(2);
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await f.saveObservedText(textId, 'Newer text');
        await act(async () => retry!.run());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Newer text' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Other frame' });
        expect(f.persist).toHaveBeenCalledTimes(3);
        expect(f.writes()).toHaveLength(1);
        expect(f.waitingEditCount()).toBe(0);
        await f.reload();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Newer text' });
        expect(layer().textContent).toBe('Newer text');
    });

    it.each(['peer changed the heading', 'only our subtitle saved'] as const)(
        'retries the saved subtitle before sending the queued heading when %s', async scenario => {
        const firstSend = Promise.withResolvers<void>();
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true, device: true,
            beforeEdit: () => firstSend.promise });
        const headline = layerIdByName(f.scene(), f.frameId, 'Headline');
        const subhead = layerIdByName(f.scene(), f.frameId, 'Subhead');
        const textNode = (id: string) => (f.nodes()[id] as { children: string[] }).children[0]!;
        const headlineText = textNode(headline);
        const subheadText = textNode(subhead);
        await f.saveObservedText(subheadText, 'Other frame', undefined, 'checkout');
        f.reopen.mockImplementationOnce(async () => {
            if (scenario === 'peer changed the heading') await f.saveObservedText(headlineText, 'Peer heading');
            throw new PluginError({ code: 'design_content_unavailable' });
        });
        const type = (id: string, value: string) => act(async () => {
            const layer = [...f.host.querySelectorAll('[data-dce-placement]')]
                .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)).find(Boolean)!;
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
            layer.textContent = value;
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        const retry = () => {
            const action = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
            expect(action?.label).toBe('Retry');
            return act(async () => action!.run());
        };
        await type(subhead, 'Local subtitle');
        await type(headline, 'Local heading');
        await act(async () => firstSend.resolve());
        expect(f.nodes()[subheadText]).toMatchObject({ text: 'Local subtitle' });
        expect(f.waitingEditCount()).toBe(1);

        await retry();
        if (scenario === 'peer changed the heading') {
            expect(f.nodes()[headlineText]).toMatchObject({ text: 'Peer heading' });
            expect(f.waitingEditCount()).toBe(1);
            expect(f.persist).toHaveBeenCalledTimes(3);
            expect(f.status.mock.lastCall?.[0]).toContain('Retry replaces the other version');
            await retry();
        }
        expect(f.waitingEditCount()).toBe(0);
        await f.reload();
        expect(f.nodes()[headlineText]).toMatchObject({ text: 'Local heading' });
        expect(f.nodes()[subheadText]).toMatchObject({ text: 'Local subtitle' });
        expect(f.scene().frames.checkout!.layerTree.nodes[subheadText]).toMatchObject({ text: 'Other frame' });
    });

    it('reopens a saved rebased Undo and offers its Redo after Retry', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const toolbar = (label: string) => f.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        await act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer().textContent = 'Local text';
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local text' });
        await f.saveObservedText(textId, 'Other frame', undefined, 'checkout');
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        await act(async () => toolbar('Undo').click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Start a Team' });
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(f.writes()).toHaveLength(2);
        expect(toolbar('Redo').disabled).toBe(false);
        await act(async () => toolbar('Redo').click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local text' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Other frame' });
    });

    it('reopens the page saved by Add Page when the first Work read is refused', async () => {
        const f = await studio({ observeSaves: 'plain' });
        const pageNames = () => [...f.host.querySelectorAll('.dce-pg .t')].map(page => page.textContent);
        const startingNames = pageNames();
        const startingRoots = f.scene().roots;
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="New page"]')!.click());
        expect(f.persist).toHaveBeenCalledOnce();
        const savedRoots = f.scene().roots;
        expect(savedRoots).toHaveLength(startingRoots.length + 1);
        const added = f.scene().nodes[savedRoots.at(-1)!]!;
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(f.persist).toHaveBeenCalledOnce();
        expect(f.scene().roots).toEqual(savedRoots);
        expect(pageNames()).toEqual([...startingNames, added.title]);
        await f.reload();
        expect(pageNames()).toEqual([...startingNames, added.title]);
    });

    it.each(['edit', 'view then reopen', 'view then watch'] as const)(
    'preserves a refused edit across revisions with access %s', async access => {
        const f = await studio({ observeSaves: 'plain', device: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const headline = layerIdByName(f.scene(), f.frameId, 'Headline');
        const peerText = (f.nodes()[headline] as { children: string[] }).children[0]!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;

        await f.saveObservedText(peerText, 'First peer edit');
        f.conflict(new PluginError({ code: 'version_mismatch', details: { frameRevision: 2 } }));
        await act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = 'Local edit';
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        expect(f.reopen).toHaveBeenCalledTimes(1);
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };

        const peerMessage = access === 'view then watch' ? 'Third peer edit' : 'Second peer edit';
        await f.saveObservedText(peerText, 'Second peer edit');
        if (access !== 'edit') f.canEdit(false);
        await act(async () => f.publishRevision());
        expect(f.reopen).toHaveBeenCalledTimes(2);
        expect(f.writes()).toHaveLength(1);
        expect(f.waitingEditCount()).toBe(1);
        f.recover();
        await act(async () => retry.run());

        if (access !== 'edit') {
            expect(f.writes()).toHaveLength(1);
            expect(f.waitingEditCount()).toBe(1);
            const writeText = vi.fn(async (_text: string) => {});
            vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
            expect(f.status).toHaveBeenLastCalledWith(expect.stringContaining('Local edit'), { label: 'Copy', run: expect.any(Function) });
            await act(async () => (f.status.mock.lastCall![1] as typeof retry).run());
            expect(writeText).toHaveBeenCalledExactlyOnceWith('Local edit');
            expect(f.waitingEditCount()).toBe(1);

            f.canEdit(true);
            if (access === 'view then reopen') await f.reload();
            else {
                await f.saveObservedText(peerText, peerMessage);
                await act(async () => f.publishRevision());
            }
            expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
            await act(async () => (f.status.mock.lastCall![1] as typeof retry).run());
        }

        expect(f.writes()).toHaveLength(2);
        const latest = access === 'view then watch' ? 4 : 3;
        expect(f.writes()[1]?.[1]).toMatchObject({ expectedRevision: { bodyVersion: latest }, expectedFrameRevision: latest });
        expect(f.waitingEditCount()).toBe(0);
        await f.reload();
        expect(f.writes()).toHaveLength(2);
        expect(f.nodes()[peerText]).toMatchObject({ text: peerMessage });
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local edit' });
        expect(layer().textContent).toBe('Local edit');
    });

    it.each(['Studio', 'phone host'] as const)('saves both queued edits before %s Back leaves the editor', async surface => {
        const first = Promise.withResolvers<void>();
        const second = Promise.withResolvers<void>();
        const beforeEdit = vi.fn()
            .mockImplementationOnce(() => first.promise)
            .mockImplementationOnce(() => second.promise);
        const back = vi.fn();
        const theme = createSurfaceContextFixture().theme;
        const f = await studio({ beforeEdit, mountOptions: {
            appearanceSource: {
                current: () => ({ phone: true, mode: 'light', theme, sideChatDocked: false, back: surface === 'phone host' }),
                subscribe: () => () => {},
            },
            ...(surface === 'Studio' ? { editorOptions: { onBack: back } } : {
                hostApi: { pageBack: async () => { back(); }, publishCurrentUiContext: async () => {} } as NonNullable<DesignEditorMountInput['hostApi']>,
            }),
        } });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const type = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });

        try {
            await type('First edit');
            expect(beforeEdit).toHaveBeenCalledOnce();
            await type('Second edit');
            await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click());
            expect(back).not.toHaveBeenCalled();
            await act(async () => first.resolve());
            expect(f.nodes()[textId]).toMatchObject({ text: 'First edit' });
            expect(back).not.toHaveBeenCalled();
        } finally {
            await act(async () => { first.resolve(); second.resolve(); });
        }

        expect(back).toHaveBeenCalledOnce();
        await f.reload();
        expect(layer().textContent).toBe('Second edit');
    });

    it.each(['disjoint save', 'later same-frame save'] as const)('settles queued edits after a %s', async scenario => {
        const first = Promise.withResolvers<void>();
        const started = vi.fn();
        const f = await studio({ beforeEdit: () => { started(); return first.promise; } });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const type = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        const otherFrameId = 'checkout';
        const [otherTextId] = Object.entries(f.scene().frames[otherFrameId]!.layerTree.nodes)
            .find(([, node]) => node.kind === 'text')!;
        if (scenario === 'later same-frame save') {
            const read = f.reopen.getMockImplementation()!;
            f.reopen.mockImplementationOnce(async () => {
                await f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator on same frame' }]);
                return read();
            });
        }
        try {
            await type('Local A');
            expect(started).toHaveBeenCalledOnce();
            await type('Local B');
            await f.editFromAnotherStudio([{ op: 'set_text', nodeId: otherTextId, text: 'Collaborator on checkout' }], otherFrameId);
        } finally {
            await act(async () => first.resolve());
        }
        expect(f.scene().frames[otherFrameId]!.layerTree.nodes[otherTextId]).toMatchObject({ text: 'Collaborator on checkout' });
        if (scenario === 'later same-frame save') {
            expect(layer().textContent).toBe('Collaborator on same frame');
            expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator on same frame' });
            expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
            const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
            await act(async () => retry.run());
        }
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local B' });
        expect(layer().textContent).toBe('Local B');
        expect(f.status).toHaveBeenLastCalledWith('');
    });

    it('reapplies a refused layer edit onto the saved changes from another Studio', async () => {
        const f = await studio();
        const otherLayerId = Object.entries(f.nodes()).find(([id, node]) => id !== f.layerId && node.kind === 'element'
            && !node.children.includes(f.layerId))![0];
        await f.editFromAnotherStudio([{ op: 'set_styles', nodeId: otherLayerId, styles: { color: '#243b53' } }]);
        await act(async () => { expect(f.key('Delete')).toBe(true); });
        expect(f.nodes()[f.layerId]).toBeDefined();
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });

        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
        await act(async () => retry.run());
        expect(f.nodes()[f.layerId]).toBeUndefined();
        expect(f.nodes()[otherLayerId]).toMatchObject({ styles: { color: '#243b53' } });
        expect(f.status).toHaveBeenLastCalledWith('');
    });

    const offline = () => new PluginError({ code: 'action_failed', message: 'Failed to fetch' });

    /** What the host answers without sending anything once the browser itself says that it is offline. */
    const browserOffline = () => new PluginError({ code: 'action_failed', message: 'server_unreachable' });

    it.each(['another frame', 'the same text', 'a frame saved again after the draft landed'] as const)('shows a waiting Home edit while reopening after a change to %s', async target => {
        const f = await studio({ device: true, sameLayersInCheckout: true });
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const typeHeading = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer().getAttribute('contenteditable')).toBe('plaintext-only');
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        const title = f.nodes()[f.layerId]!;
        if (title.kind !== 'element') throw new Error('Expected the heading layer.');
        const textId = title.children[0]!;
        const conflicts = target === 'the same text';

        f.conflict(browserOffline());
        await typeHeading('Heading from the earlier visit');
        expect(f.waitingEditCount()).toBe(1);
        f.recover();
        f.executeAction.mockClear();
        f.status.mockClear();

        const device = Promise.withResolvers<boolean>();
        const release = Promise.withResolvers<void>();
        const read = f.reopen.getMockImplementation()!;
        onTestFinished(() => { device.resolve(true); release.resolve(); });
        f.reopen.mockImplementationOnce(async () => { await release.promise; return read(); });
        const peerEdit = () => f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator heading' }],
            conflicts ? f.frameId : 'checkout');
        if (conflicts) await peerEdit();
        else f.deviceReads.mockImplementationOnce(() => device.promise);
        await f.reload();
        if (!conflicts) {
            await peerEdit();
            await act(async () => device.resolve(true));
        }
        await vi.waitFor(() => expect(f.reopen).toHaveBeenCalledOnce());
        expect(layer().textContent).toBe('Heading from the earlier visit');
        expect(f.status).toHaveBeenLastCalledWith('Not saved', undefined, true);
        const sends = f.writes().length;
        if (target === 'a frame saved again after the draft landed') {
            expect(f.nodes()[textId]).toMatchObject({ text: 'Heading from the earlier visit' });
            await f.saveObservedText(textId, 'Heading saved after the draft');
            await act(async () => release.resolve());
            expect(f.nodes()[textId]).toMatchObject({ text: 'Heading saved after the draft' });
            expect(layer().textContent).toBe('Heading saved after the draft');
            expect(f.waitingEditCount()).toBe(0);
            expect(f.status).toHaveBeenLastCalledWith('');
            return;
        }

        await typeHeading('Heading typed while reopening');
        expect(layer().textContent).toBe('Heading typed while reopening');
        expect(f.waitingEditCount()).toBeGreaterThan(0);
        expect(f.writes()).toHaveLength(sends);
        expect(f.status).toHaveBeenLastCalledWith('Not saved', undefined, true);
        await act(async () => release.resolve());

        if (conflicts) {
            expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator heading' });
            expect(f.writes()).toHaveLength(0);
            expect(f.status).toHaveBeenLastCalledWith(expect.stringContaining('Retry replaces the other version'),
                { label: 'Retry', run: expect.any(Function) });
            await act(async () => f.status.mock.lastCall![1]!.run());
        } else {
            expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Collaborator heading' });
            expect(f.status.mock.calls.some(([, action]) => action?.label === 'Retry')).toBe(false);
        }
        expect(f.nodes()[textId]).toMatchObject({ text: 'Heading typed while reopening' });
        expect(layer().textContent).toBe('Heading typed while reopening');
        expect(f.waitingEditCount()).toBe(0);
        expect(f.status).toHaveBeenLastCalledWith('');
    });

    it.each(['refused', 'rejected'] as const)('reports a %s device read while reopening a waiting Design edit', async failure => {
        const f = await studio({ device: true });
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const saved = layer().textContent;
        f.conflict(browserOffline());
        await act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer().textContent = 'Text kept on this device';
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        expect(layer().textContent).toBe('Text kept on this device');
        expect(f.persist).not.toHaveBeenCalled();
        f.status.mockClear();
        if (failure === 'refused') f.deviceReads.mockResolvedValue(false);
        else f.deviceReads.mockRejectedValue(new Error('Device unavailable'));
        await f.reload();
        expect(layer().textContent).toBe(saved);
        expect(f.status).toHaveBeenLastCalledWith('Edits kept on this device couldn’t be read. Reopen this design to try again.');
        expect(f.persist).not.toHaveBeenCalled();
        f.deviceReads.mockResolvedValue(true);
        f.recover();
        await f.reload();
        expect(layer().textContent).toBe('Text kept on this device');
        expect(f.persist).toHaveBeenCalledOnce();
    });

    it.each([
        [1, 'en', "Can’t reach this Home", 'Keep this page open until your edits are saved.', '. '],
        [2, 'en', 'Your Home cannot be reached.', 'Keep this page open until your edits are saved.', ' '],
        [1, 'ja', 'このホームに接続できません', '編集内容が保存されるまで、このページを開いたままにしてください。', '。'],
        [1, 'zh-Hans', '无法连接到此主页', '请保持此页面打开，直到修改保存完毕。', '。'],
        [1, 'zh-Hant', '無法連線到此首頁。', '請保持此頁面開啟，直到修改儲存完畢。', ''],
    ] as const)('warns when this device cannot keep waiting edit %i in %s and saves it on reconnect', async (rejected, locale, reason, instruction, separator) => {
        setDesignTranslations({ locale, translations: { 'plugins.design.ui.keepOpenUntilEditsSave': instruction } });
        onTestFinished(() => setDesignTranslations({ locale: 'en', translations: {} }));
        let backups = 0;
        const f = await studio({ device: true, saveFailureMessage: reason, refuseWaitingEdit: () => ++backups === rejected });
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const original = layer().style.translate;
        const drag = () => {
            const node = layer();
            for (const [type, x, y] of [['pointerdown', 20, 20], ['pointermove', 30, 25], ['pointerup', 30, 25]] as const) {
                node.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y, altKey: true }));
            }
        };
        f.conflict(browserOffline());
        await act(async () => drag());
        await act(async () => drag());
        const draft = layer().style.translate;
        expect(draft).not.toBe(original);
        expect(f.persist).not.toHaveBeenCalled();
        expect(f.status).toHaveBeenLastCalledWith(reason + separator + instruction, { label: 'Retry', run: expect.any(Function) });
        f.recover();
        await act(async () => window.dispatchEvent(new Event('online')));
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(f.status).toHaveBeenLastCalledWith('');
        await f.reload();
        expect(layer().style.translate).toBe(draft);
    });

    it.each([['Retry', offline], ['online', offline], ['reopen', offline], ['Retry', browserOffline], ['online', browserOffline]] as const)(
        'keeps two moves and a rename waiting for %s (%o)', async (recovery, offline) => {
        const f = await studio({ device: true });
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const drag = () => {
            const node = layer();
            for (const [type, x, y] of [['pointerdown', 20, 20], ['pointermove', 30, 25], ['pointerup', 30, 25]] as const) {
                node.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y, altKey: true }));
            }
        };
        const titleButton = (title: string) => f.host.querySelector<HTMLButtonElement>(`button[aria-label="${title}: rename or link to a Project"]`);
        const retry = () => {
            expect(f.status).toHaveBeenLastCalledWith('Your Home cannot be reached. Edits are saved on this device.', { label: 'Retry', run: expect.any(Function) });
            return (f.status.mock.lastCall![1] as { run(): Promise<void> }).run;
        };
        const original = layer().style.translate;
        const read = f.reopen.getMockImplementation()!;
        f.reopen.mockRejectedValue(offline());
        f.conflict(offline());
        await act(async () => drag());
        const first = layer().style.translate;
        expect(first).not.toBe(original);
        await act(async () => drag());
        const second = layer().style.translate;
        expect(second).not.toBe(first);
        await act(async () => titleButton('Pricing')!.click());
        await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Rename"]')!.click());
        const field = f.host.querySelector<HTMLInputElement>('[role="dialog"][aria-label="Name and Project"] input[name="title"]')!;
        field.value = 'Pricing 2027';
        await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
        expect(titleButton('Pricing 2027')).not.toBeNull();
        expect(f.persist).not.toHaveBeenCalled();
        expect(f.writes()).toHaveLength(1);
        await act(async () => retry()());
        expect(layer().style.translate).toBe(second);
        expect(titleButton('Pricing 2027')).not.toBeNull();

        if (recovery === 'reopen') {
            await f.reload();
            expect(layer().style.translate).toBe(second);
            expect(titleButton('Pricing 2027')).not.toBeNull();
        }
        f.executeAction.mockClear();
        f.reopen.mockImplementation(read);
        f.recover();
        await act(async () => {
            if (recovery === 'online') window.dispatchEvent(new Event('online'));
            else {
                const run = retry();
                await Promise.all([run(), run()]);
            }
        });
        expect(f.executeAction.mock.calls.map(([id]) => id)).toEqual([
            DESIGN_ACTION_IDS.edit, DESIGN_ACTION_IDS.edit, DESIGN_ACTION_IDS.update,
        ]);
        const sent = f.writes().map(([, request]) => (request as { operations: { styles: { translate: string } }[] }).operations[0]!.styles.translate);
        const style = document.createElement('span').style;
        expect(sent.map(translate => {
            style.translate = translate;
            return style.translate;
        })).toEqual([first, second]);
        expect(f.nodes()[f.layerId]).toMatchObject({ styles: { translate: sent[1] } });
        expect(titleButton('Pricing 2027')).not.toBeNull();
        expect(f.status).toHaveBeenLastCalledWith('');
        await f.reload();
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(f.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.update)).toHaveLength(1);
    });

    it('asks before replaying a waiting move over a collaborator’s edit when the browser comes online', async () => {
        const f = await studio({ device: true });
        const read = f.reopen.getMockImplementation()!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const original = layer().style.translate;
        f.reopen.mockRejectedValue(offline());
        f.conflict(offline());
        await act(async () => {
            const node = layer();
            for (const [type, x, y] of [['pointerdown', 20, 20], ['pointermove', 30, 25], ['pointerup', 30, 25]] as const) {
                node.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y, altKey: true }));
            }
        });
        const moved = layer().style.translate;
        expect(moved).not.toBe(original);
        await f.editFromAnotherStudio([{ op: 'set_styles', nodeId: f.layerId, styles: { translate: '50px 40px' } }]);
        f.reopen.mockImplementation(read);
        f.recover();
        await act(async () => window.dispatchEvent(new Event('online')));
        expect(layer().style.translate).toBe('50px 40px');
        expect(f.persist).toHaveBeenCalledTimes(1);
        expect(f.status).toHaveBeenLastCalledWith(expect.stringContaining('Retry replaces the other version'), {
            label: 'Retry', run: expect.any(Function),
        });
        await act(async () => window.dispatchEvent(new Event('online')));
        expect(f.persist).toHaveBeenCalledTimes(1);
        await act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(layer().style.translate).toBe(moved);
    });

    it('sends a waiting edit once the Home answers, when the browser was online before the App was connected', async () => {
        const f = await studio({ device: true });
        f.conflict(browserOffline());
        await act(async () => { f.key('d', { ctrlKey: true }); });
        await act(async () => window.dispatchEvent(new Event('online')));
        expect(f.persist).not.toHaveBeenCalled();
        f.recover();
        await act(async () => f.connection('lost'));
        expect(f.persist).not.toHaveBeenCalled();
        await act(async () => f.connection('back'));
        expect(f.persist).toHaveBeenCalledTimes(1);
        expect(f.status).toHaveBeenLastCalledWith('');
        await act(async () => f.connection('back'));
        expect(f.persist).toHaveBeenCalledTimes(1);
    });

    it('undoes and redoes a waiting edit while the Home is offline', async () => {
        const f = await studio({ device: true });
        const count = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .reduce((total, placement) => total + (placement.shadowRoot?.querySelectorAll('[data-sc-layer]').length ?? 0), 0);
        const read = f.reopen.getMockImplementation()!;
        f.reopen.mockRejectedValue(offline());
        f.conflict(offline());
        const original = count();
        await act(async () => { f.key('d', { ctrlKey: true }); });
        const duplicated = count();
        expect(duplicated).toBeGreaterThan(original);
        const band = (name: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${name}"]`)!;
        await act(async () => band('Undo').click());
        expect(count()).toBe(original);
        await act(async () => band('Redo').click());
        expect(count()).toBe(duplicated);
        f.reopen.mockImplementation(read);
        f.recover();
        await act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        expect(f.persist).toHaveBeenCalledTimes(3);
        expect(count()).toBe(duplicated);
        await act(async () => band('Undo').click());
        expect(count()).toBe(original);
    });

    it('brings changes the Home never answered back after the page was closed', async () => {
        const f = await studio({ device: true });
        const before = Object.keys(f.nodes());
        const otherLayerId = Object.entries(f.nodes()).find(([id, node]) => id !== f.layerId && node.kind === 'element'
            && !node.children.includes(f.layerId))![0];
        f.conflict(new PluginError({ code: 'action_failed' }));
        f.reopen.mockRejectedValue(new Error('Offline'));
        await act(async () => { f.clipboard('paste', new Map([['text/html', '<section><p>First</p></section>']]));
            f.clipboard('paste', new Map([['text/html', '<aside><p>Second</p></aside>']])); });
        expect(Object.keys(f.nodes())).toEqual(before);

        f.recover();
        f.reopen.mockImplementation(async () => { throw new Error('Unexpected reopen'); });
        await f.reload();
        const tags = () => Object.values(f.nodes()).flatMap(node => node.kind === 'element' ? [node.tag] : []);
        await vi.waitFor(() => expect(tags()).toEqual(expect.arrayContaining(['section', 'aside'])));
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(f.status).not.toHaveBeenLastCalledWith(expect.any(String), expect.anything());

        // Answered changes are gone from the device, so another visit saves nothing again.
        await f.editFromAnotherStudio([{ op: 'delete', nodeId: otherLayerId }]);
        await f.reload();
        expect(f.persist).toHaveBeenCalledTimes(3);
    });

    it('asks before changes from a closed page replace what somebody else saved meanwhile', async () => {
        const f = await studio({ device: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        f.conflict(new PluginError({ code: 'action_failed' }));
        await act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer().textContent = 'Typed offline';
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        f.recover();
        await f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator' }]);
        await f.reload();
        await vi.waitFor(() => expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) }));
        expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator' });
        await act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Typed offline' });
    });

    it.each(['close', 'retry after deletion', 'retry while present'] as const)(
        'settles a text conflict when the person chooses to %s', async choice => {
            const f = await studio({ device: true, observeSaves: 'plain' });
            const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
            const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
                .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
            await f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator' }]);
            await act(async () => {
                layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
                layer().textContent = 'Text still waiting';
                layer().dispatchEvent(new FocusEvent('blur'));
            });
            const run = () => act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
            const retry = { label: 'Retry', run: expect.any(Function) };
            const copy = [expect.stringContaining('Text still waiting'), { label: 'Copy', run: expect.any(Function) }] as const;
            expect(f.status).toHaveBeenLastCalledWith(expect.any(String), retry);
            if (choice !== 'retry while present') {
                await f.editFromAnotherStudio([{ op: 'delete', nodeId: f.layerId }]);
                await act(async () => f.publishRevision());
            }

            if (choice !== 'close') await run();
            if (choice === 'retry while present') {
                expect(f.nodes()[textId]).toMatchObject({ text: 'Text still waiting' });
                expect(f.waitingEditCount()).toBe(0);
                return;
            }

            const writeText = vi.fn(async (_text: string) => {}).mockRejectedValueOnce(new Error('blocked'));
            vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
            if (choice === 'retry after deletion') {
                expect(f.status).toHaveBeenLastCalledWith(...copy);
                await run();
            }
            f.status.mockClear();
            await f.reload();
            expect(f.status).toHaveBeenLastCalledWith(...copy);
            if (choice === 'close') await run();
            expect(f.waitingEditCount()).toBe(1);
            await run();
            expect(writeText).toHaveBeenLastCalledWith('Text still waiting');
            expect(f.waitingEditCount()).toBe(0);
        },
    );

    it.each(['deleted', 'locked'] as const)('gives text back when its layer was %s before it was saved', async state => {
        const f = await studio({ device: true });
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        f.conflict(offline());
        await act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer().textContent = 'Text still waiting';
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        f.recover();
        await f.editFromAnotherStudio(state === 'deleted' ? [{ op: 'delete', nodeId: f.layerId }]
            : [{ op: 'set_attributes', nodeId: f.layerId, attributes: { 'data-design-lock': 'full' } }]);
        const offered = [expect.stringContaining('Text still waiting'), { label: 'Copy', run: expect.any(Function) }];
        const copy = () => act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        const writeText = vi.fn(async (_text: string) => {});
        vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
        writeText.mockRejectedValueOnce(new Error('blocked'));
        for (let visit = 0; visit < 2; visit++) {
            f.status.mockClear();
            await f.reload();
            expect(f.status).toHaveBeenLastCalledWith(...offered);
            await copy();
        }
        expect(writeText).toHaveBeenLastCalledWith('Text still waiting');
        f.status.mockClear();
        await f.reload();
        expect(f.status).not.toHaveBeenCalledWith(...offered);
        expect(f.persist).toHaveBeenCalledOnce();
    });

    it.each(['direct browser', 'hosted frame'] as const)('copies every waiting text from template copies in %s', async clipboard => {
        const writeClipboard = vi.fn(async (_text: string, _options?: { signal?: AbortSignal }) => {});
        const f = await studio({
            device: true,
            sameLayersInCheckout: true,
            ...(clipboard === 'hosted frame' ? { writeClipboard } : {}),
        });
        const type = (frame: string, text: string) => act(async () => {
            const layer = [...f.host.querySelectorAll(`[data-dce-placement^="${frame}:"]`)]
                .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer.textContent = text;
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        f.conflict(offline());
        await type(f.frameId, 'Pricing, first try');
        await type(f.frameId, 'Pricing, waiting');
        await type('checkout', 'Checkout, waiting');
        f.recover();
        await f.editFromAnotherStudio([{ op: 'delete', nodeId: f.layerId }]);
        await f.editFromAnotherStudio([{ op: 'delete', nodeId: f.layerId }], 'checkout');
        const expected = 'Pricing, waiting\n\nCheckout, waiting';
        const writeText = vi.fn(async (_text: string) => {});
        if (clipboard === 'hosted frame') {
            writeText.mockRejectedValue(new DOMException('Clipboard policy denied the write', 'NotAllowedError'));
            writeClipboard.mockRejectedValueOnce(new DOMException('Clipboard is unavailable', 'NotAllowedError'));
        }
        vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
        await f.reload();
        const copy = () => act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        if (clipboard === 'hosted frame') {
            const beforeFailedCopy = f.waitingEditCount();
            await copy();
            expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(expected, { signal: expect.any(AbortSignal) });
            expect(f.waitingEditCount()).toBe(beforeFailedCopy);
            writeClipboard.mockClear();
        }
        await copy();
        if (clipboard === 'hosted frame') {
            expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(expected, { signal: expect.any(AbortSignal) });
        } else {
            expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
        }
        if (clipboard === 'hosted frame') expect(writeText).not.toHaveBeenCalled();
        expect(f.waitingEditCount()).toBe(0);
    });

    it('offers the deleted layer text after a second Retry saves another layer', async () => {
        const f = await studio({ device: true, sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const type = (frame: string, text: string) => act(async () => {
            const layer = [...f.host.querySelectorAll(`[data-dce-placement^="${frame}:"]`)]
                .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer.textContent = text;
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        f.conflict(offline());
        await type(f.frameId, 'Text from the deleted layer');
        await type('checkout', 'Text saved on Retry');
        f.recover();
        await f.editFromAnotherStudio([{ op: 'delete', nodeId: f.layerId }]);
        await f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator' }], 'checkout');
        const writeText = vi.fn(async (_text: string) => {});
        vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
        const run = () => act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        const retry = { label: 'Retry', run: expect.any(Function) };
        await f.reload();
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), retry);
        f.conflict(new PluginError({ code: 'action_failed' }));
        await run();
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), retry);
        f.recover();
        await run();
        const copy = [expect.stringContaining('Text from the deleted layer'), { label: 'Copy', run: expect.any(Function) }];
        expect(f.status).toHaveBeenLastCalledWith(...copy);
        await run();
        expect(writeText).toHaveBeenCalledExactlyOnceWith('Text from the deleted layer');
        f.status.mockClear();
        await f.reload();
        expect(f.status).not.toHaveBeenCalledWith(...copy);
    });

    it('keeps the next change when the device cannot be read while the one before is confirmed', async () => {
        const first = Promise.withResolvers<void>();
        const f = await studio({ device: true, beforeEdit: () => first.promise });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const type = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        try {
            await type('First');
            await type('Second');
            f.persist.mockImplementationOnce(() => f.conflict(offline()));
            f.deviceReads.mockResolvedValue(false);
        } finally {
            await act(async () => first.resolve());
        }
        expect(f.nodes()[textId]).toMatchObject({ text: 'First' });
        expect(f.persist).toHaveBeenCalledOnce();
        f.deviceReads.mockResolvedValue(true);
        f.recover();
        await f.reload();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Second' });
        expect(f.persist).toHaveBeenCalledTimes(2);
        await f.reload();
        expect(f.persist).toHaveBeenCalledTimes(2);
    });

    it('still asks after a refused edit and the one behind it were left without Retry', async () => {
        const first = Promise.withResolvers<void>();
        const f = await studio({ device: true, beforeEdit: () => first.promise });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const layer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const type = (text: string) => act(async () => {
            layer().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer().textContent = text;
            layer().dispatchEvent(new FocusEvent('blur'));
        });
        try {
            await type('Local A');
            await type('Local B');
            await f.editFromAnotherStudio([{ op: 'set_text', nodeId: textId, text: 'Collaborator' }]);
        } finally {
            await act(async () => first.resolve());
        }
        const saves = f.persist.mock.calls.length;
        for (let visit = 0; visit < 2; visit++) {
            f.status.mockClear();
            await f.reload();
            await vi.waitFor(() => expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) }));
            expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator' });
            expect(f.persist).toHaveBeenCalledTimes(saves);
        }
        await act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Local B' });
        const kept = f.persist.mock.calls.length;
        await f.reload();
        expect(f.persist).toHaveBeenCalledTimes(kept);
    });

    it.each([
        ['the same text', 'refused', true], ['the same text', 'offline', true], ['the same deletion', 'offline', true],
        ['the same text', 'offline', false],
    ] as const)('after %s was saved elsewhere, %s here, asks before replacing other work: %s', async (same, answer, touched) => {
        const first = Promise.withResolvers<void>();
        const f = await studio({ device: true, ...(answer === 'refused' ? { beforeEdit: () => first.promise } : {}) });
        const texts = Object.entries(f.nodes()).flatMap(([id, node]) => node.kind === 'element' && node.children.length === 1
            && f.nodes()[node.children[0]!]?.kind === 'text' ? [{ id, textId: node.children[0]! }] : []);
        const heading = { id: f.layerId, textId: (f.nodes()[f.layerId] as { children: string[] }).children[0]! };
        const others = texts.filter(({ id }) => id !== heading.id);
        const [subtitle, footer] = [others[0]!, others.at(-1)!];
        expect(footer.id).not.toBe(subtitle.id);
        const layer = (id: string) => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)).find(Boolean)!;
        const type = (id: string, text: string) => act(async () => {
            layer(id).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer(id).textContent = text;
            layer(id).dispatchEvent(new FocusEvent('blur'));
        });
        if (answer === 'offline') f.conflict(offline());
        try {
            if (same === 'the same text') await type(heading.id, 'Same heading');
            else {
                await act(async () => {
                    layer(heading.id).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
                });
                await act(async () => { f.key('Delete'); });
                expect(layer(heading.id)).toBeUndefined();
            }
            await type(subtitle.id, 'My subtitle');
            await f.editFromAnotherStudio([
                same === 'the same text' ? { op: 'set_text', nodeId: heading.textId, text: 'Same heading' } : { op: 'delete', nodeId: heading.id },
                { op: 'set_text', nodeId: (touched ? subtitle : footer).textId, text: 'Collaborator' },
            ]);
        } finally {
            await act(async () => first.resolve());
        }
        f.recover();
        const saves = f.persist.mock.calls.length;
        if (!touched) {
            await f.reload();
            expect(f.nodes()[subtitle.textId]).toMatchObject({ text: 'My subtitle' });
            expect(f.nodes()[footer.textId]).toMatchObject({ text: 'Collaborator' });
            expect(f.persist).toHaveBeenCalledTimes(saves + 1);
            return;
        }
        for (let visit = 0; visit < 2; visit++) {
            f.status.mockClear();
            await f.reload();
            await vi.waitFor(() => expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) }));
            expect(f.nodes()[subtitle.textId]).toMatchObject({ text: 'Collaborator' });
            expect(f.persist).toHaveBeenCalledTimes(saves);
        }
        await act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
        expect(f.nodes()[subtitle.textId]).toMatchObject({ text: 'My subtitle' });
        const kept = f.persist.mock.calls.length;
        await f.reload();
        expect(f.persist).toHaveBeenCalledTimes(kept);
    });

    it.each(['Edit with an agent', 'Copy to', 'Update available · v2', 'Export / Code', 'Share'] as const)(
        'uses the saved design for %s after a failed save', async action => {
            vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
            const openSideChat = vi.fn(async (_input: OpenSideChatRequest) => {});
            const openWorkShare = vi.fn(async () => {});
            const f = await studio({ device: true, handoffs: { openSideChat, openWorkShare,
                storeCopy: { lineage: { source: { sourceId: 'community', itemId: 'pricing', version: '1' },
                    baseContentHash: 'a'.repeat(64) }, contentHash: 'b'.repeat(64) } } });
            const button = (label: string) => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
                .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
            const press = async () => {
                if (action === 'Copy to') await act(async () => button('Pricing: rename or link to a Project').click());
                const trigger = button(action);
                trigger.getBoundingClientRect = () => new DOMRect(900, 12, 72, 32);
                await act(async () => trigger.click());
                if (action === 'Share') {
                    const share = [...f.host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
                        .find(item => item.textContent?.includes('Share design'));
                    if (share) await act(async () => share.click());
                }
            };
            const calls = (id: string) => f.executeAction.mock.calls.filter(([name]) => name === id);
            f.conflict(offline());
            await act(async () => { f.key('d', { ctrlKey: true }); });
            await press();
            expect(openSideChat).not.toHaveBeenCalled();
            expect(openWorkShare).not.toHaveBeenCalled();
            for (const id of [DESIGN_ACTION_IDS.duplicate, DESIGN_ACTION_IDS.exportCode, 'registries.items.read']) expect(calls(id)).toHaveLength(0);
            expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
            f.recover();
            if (action === 'Export / Code' && f.host.querySelector('.dce-xp')) await press();
            await press();
            expect(f.persist).toHaveBeenCalledOnce();
            const revision = { headerVersion: 1, bodyVersion: 2 };
            if (action === 'Edit with an agent') {
                expect(openSideChat.mock.calls[0]?.[0]).toHaveProperty('seed.currentUiContext.detail.expectedRevision', revision);
            } else if (action === 'Copy to') {
                expect(calls(DESIGN_ACTION_IDS.duplicate)[0]?.[1]).toMatchObject({ revision });
            } else if (action === 'Update available · v2') {
                expect(calls('registries.items.read')).toHaveLength(2);
                const compareAt = f.executeAction.mock.calls.findIndex(([id]) => id === 'registries.items.read');
                expect(f.persist.mock.invocationCallOrder[0]).toBeLessThan(f.executeAction.mock.invocationCallOrder[compareAt]!);
                expect(f.host.textContent).toContain('Your saved copy');
            } else if (action === 'Export / Code') {
                expect(calls(DESIGN_ACTION_IDS.exportCode)[0]?.[1]).toMatchObject({ revision });
            } else {
                expect(openWorkShare).toHaveBeenCalledOnce();
                expect(f.persist.mock.invocationCallOrder[0]).toBeLessThan(openWorkShare.mock.invocationCallOrder[0]!);
            }
        },
    );

    it('saves a waiting edit before Implement, and hands nothing on while the Home is away', async () => {
        const onImplement = vi.fn(async () => {});
        const f = await studio({ device: true, onImplement });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.trim() === label || button.getAttribute('aria-label') === label)!.click());
        const implement = async () => { await press('Export / Code'); await press('Build this'); };
        f.conflict(offline());
        await act(async () => { f.key('d', { ctrlKey: true }); });
        await implement();
        expect(onImplement).not.toHaveBeenCalled();
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
        f.recover();
        await implement();
        expect(f.persist).toHaveBeenCalledOnce();
        expect(onImplement).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ revision: expect.objectContaining({ bodyVersion: 2 }) }), f.frameId);
    });

    it('saves nothing twice when the page closed before the answer to a saved change arrived', async () => {
        const answer = Promise.withResolvers<void>();
        const f = await studio({ device: true });
        const run = f.executeAction.getMockImplementation()!;
        f.executeAction.mockImplementation(async (...args) => {
            const result = await run(...args);
            if (args[0] === DESIGN_ACTION_IDS.edit) await answer.promise;
            return result;
        });
        await act(async () => { f.clipboard('paste', new Map([['text/html', '<section><p>Imported</p></section>']])); });
        const saved = structuredClone(f.nodes());
        f.executeAction.mockImplementation(run);
        await f.reload();
        await act(async () => answer.resolve());
        expect(f.nodes()).toEqual(saved);
        expect(f.persist).toHaveBeenCalledOnce();
        expect(f.status).not.toHaveBeenLastCalledWith(expect.any(String), expect.anything());
    });

    it('keeps a title typed without a connection for the next visit', async () => {
        const f = await studio({ device: true });
        const button = (label: string) => [...f.host.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
        const rename = async (title: string) => {
            await act(async () => button('Pricing: rename or link to a Project').click());
            await act(async () => button('Rename').click());
            const field = f.host.querySelector<HTMLInputElement>('[role="dialog"][aria-label="Name and Project"] input[name="title"]')!;
            field.value = title;
            await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
        };
        f.conflict(new PluginError({ code: 'action_failed' }));
        await rename('Pricing 2027');
        f.recover();
        await f.reload();
        await vi.waitFor(() => expect(button('Pricing 2027: rename or link to a Project')).toBeDefined());
        expect(f.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.update)).toHaveLength(2);
    });

    it('says why an edit failed and Retry saves the same edit', async () => {
        const f = await studio();
        const before = Object.keys(f.nodes()).length;
        f.conflict(new PluginError({ code: 'action_failed' }));
        await act(async () => { f.clipboard('paste', new Map([['text/html', '<section><p>Imported</p></section>']])); });
        expect(Object.keys(f.nodes())).toHaveLength(before);
        expect(f.status).toHaveBeenLastCalledWith('Your Home cannot be reached.', { label: 'Retry', run: expect.any(Function) });
        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
        f.recover();
        await act(async () => retry.run());
        expect(Object.values(f.nodes())).toContainEqual(expect.objectContaining({ tag: 'section' }));
        expect(f.status).toHaveBeenLastCalledWith('');
    });

    it.each([3, 2, 'after the first save'] as const)('finishes a three-file import after a failure (%s)', async (failure) => {
        const needsReopen = failure === 'after the first save';
        const failedFile = needsReopen ? 1 : failure;
        let attempts = 0;
        const f = await studio(needsReopen ? { observeSaves: 'plain', sameLayersInCheckout: true } : {
            beforeEdit: async () => {
                if (++attempts === failedFile) throw new PluginError({ code: 'action_failed' });
            },
        });
        if (needsReopen) {
            const otherText = layerIdByName(f.scene(), 'checkout', 'Headline');
            const text = (f.scene().frames.checkout!.layerTree.nodes[otherText] as { children: string[] }).children[0]!;
            await f.saveObservedText(text, 'Other frame', undefined, 'checkout');
            f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        }
        const panel = await openInsertPanel(f.host, 'uploads');
        await act(async () => insertChoice(panel, 'Import assets').click());

        const chooser = f.host.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
        const files = (['circle', 'rect', 'ellipse'] as const).map(tag => {
            const svg = `<svg viewBox="0 0 10 10"><${tag}/></svg>`;
            const file = new File([svg], tag + '.svg', { type: 'image/svg+xml' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
            return file;
        });
        Object.defineProperty(chooser, 'files', { configurable: true, value: files });
        await act(async () => { chooser.dispatchEvent(new Event('change', { bubbles: true })); });
        const preview = f.host.querySelector<HTMLElement>('[aria-label="Import preview"]')!;
        const submit = [...preview.querySelectorAll('button')].find(button => button.textContent === 'Import into design')!;
        await act(async () => submit.click());

        const names = files.map(file => file.name);
        const placed = () => Object.values(f.nodes()).flatMap(node => node.kind === 'element' && node.tag === 'img' ? [node.attributes.alt] : []);
        const attempted = () => f.writes().map(([, payload]) => {
            const edit = payload as { operations: Array<{ layerTree?: { roots: string[]; nodes: Record<string, { attributes: { alt?: string } }> } }> };
            const tree = edit.operations[0]?.layerTree;
            return tree?.nodes[tree.roots[0]!]!.attributes.alt;
        });
        expect(attempted()).toEqual(names.slice(0, failedFile));
        const savedCount = needsReopen ? failedFile : failedFile - 1;
        expect(placed()).toEqual(names.slice(0, savedCount));
        const retry = f.status.mock.lastCall![1] as { label: string; run(): Promise<void> };
        expect(retry.label).toBe('Retry');
        await act(async () => retry.run());

        expect(attempted()).toEqual([...names.slice(0, failedFile), ...names.slice(savedCount)]);
        expect(placed()).toEqual(names);
        expect(f.host.querySelector('[aria-label="Import preview"]')).toBeNull();

        await f.reload();
        expect(placed()).toEqual(names);
        expect(f.media()!.assets.size).toBe(names.length);
    });

    it('commits two selected editable SVGs in one Work edit', async () => {
        const f = await studio();
        const panel = await openInsertPanel(f.host, 'uploads');
        await act(async () => insertChoice(panel, 'Import assets').click());

        const chooser = f.host.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
        const images = [
            ['mark.svg', '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'],
            ['badge.svg', '<svg viewBox="0 0 10 10"><ellipse cx="5" cy="5" rx="4" ry="3"/></svg>'],
        ] as const;
        const files = images.map(([name, svg]) => {
            const file = new File([svg], name, { type: 'image/svg+xml' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
            return file;
        });
        Object.defineProperty(chooser, 'files', { configurable: true, value: files });
        await act(async () => { chooser.dispatchEvent(new Event('change', { bubbles: true })); });
        const preview = f.host.querySelector<HTMLElement>('[aria-label="Import preview"]')!;
        await act(async () => f.host.querySelector<HTMLInputElement>('input[type=radio][value=editable]')!.click());
        const submit = [...preview.querySelectorAll('button')].find(button => button.textContent === 'Import into design')!;
        await act(async () => submit.click());

        expect(Object.values(f.nodes())).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'element', namespace: 'svg', tag: 'circle' }),
            expect.objectContaining({ kind: 'element', namespace: 'svg', tag: 'ellipse' }),
        ]));
        expect(f.persist).toHaveBeenCalledTimes(1);
        expect(f.writes()).toHaveLength(1);
    });

    it('commits a raster image and its following editable SVG in one Work edit', async () => {
        const f = await studio();
        const panel = await openInsertPanel(f.host, 'uploads');
        await act(async () => insertChoice(panel, 'Import assets').click());

        const chooser = f.host.querySelector<HTMLInputElement>('input[aria-label="Import assets"]')!;
        const svg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
        const editable = new File([svg], 'mark.svg', { type: 'image/svg+xml' });
        Object.defineProperty(editable, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
        Object.defineProperty(chooser, 'files', { configurable: true, value: [imageFile(png), editable] });
        await act(async () => { chooser.dispatchEvent(new Event('change', { bubbles: true })); });
        const preview = f.host.querySelector<HTMLElement>('[aria-label="Import preview"]')!;
        await act(async () => f.host.querySelector<HTMLInputElement>('input[type=radio][value=editable]')!.click());
        const submit = [...preview.querySelectorAll('button')].find(button => button.textContent === 'Import into design')!;
        await act(async () => submit.click());

        expect(Object.values(f.nodes())).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'element', namespace: 'html', tag: 'img', assetId: expect.any(String) }),
            expect.objectContaining({ kind: 'element', namespace: 'svg', tag: 'circle' }),
        ]));
        expect([...f.media()!.assets.values()].map(asset => asset.bytes)).toEqual([png]);
        expect(f.persist).toHaveBeenCalledTimes(1);
        expect(f.writes()).toHaveLength(1);
    });

    it('leaves shortcuts and clipboard native inside a shadow-root editable control', async () => {
        const f = await studio();
        const host = f.host.querySelector('.dce')!.appendChild(document.createElement('div'));
        const input = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('textarea'));
        expect(f.key('d', { ctrlKey: true }, input)).toBe(false);
        expect(f.key('Backspace', {}, input)).toBe(false);
        expect(f.clipboard('copy', new Map(), [], input)).toBe(false);
        expect(f.clipboard('paste', new Map([['text/plain', 'Native']]), [], input)).toBe(false);
        expect(f.writes()).toHaveLength(0);
    });

    it.each(['stop', 'dial'] as const)('cancels the Fill %s drag without an edit or history entry and writes once on release', async gesture => {
        const original = 'linear-gradient(90deg, red 20%, gold 60%)';
        const expected = gesture === 'stop'
            ? 'linear-gradient(90deg, gold 60%, red 80%)'
            : 'linear-gradient(180deg, red 20%, gold 60%)';
        const f = await studio({ background: original });
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        const fill = f.host.querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!;
        await act(async () => fill.click());
        const bar = f.host.querySelector<HTMLElement>('[data-design-fill-bar]')!;
        const stop = bar.querySelector<HTMLElement>('[aria-label="Stop 1"]')!;
        const dial = f.host.querySelector<HTMLElement>('[aria-label="Angle dial"]')!;
        const angle = f.host.querySelector<HTMLInputElement>('input[aria-label="Angle"]')!;
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        bar.getBoundingClientRect = () => new DOMRect(0, 0, 100, 10);
        dial.getBoundingClientRect = () => new DOMRect(0, 0, 40, 40);
        const canvasBackground = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`))
            .find(Boolean)!.style.background;
        const pointer = (type: string, target: EventTarget, x: number, y: number, pointerId = 1) =>
            target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { pointerId }));
        const moveX = gesture === 'stop' ? 80 : 20;
        const moveY = gesture === 'stop' ? 0 : 40;
        const drag = () => {
            if (gesture === 'stop') pointer('pointerdown', stop, 20, 0);
            else pointer('pointerdown', dial, 40, 20);
            pointer('pointermove', window, moveX, moveY);
        };

        const previousBar = bar.style.background;
        expect(canvasBackground()).toBe(original);
        await act(async () => drag());
        expect(canvasBackground()).toBe(expected);
        await act(async () => pointer('pointercancel', window, moveX, moveY, 2));
        expect(canvasBackground()).toBe(expected);
        expect(f.writes()).toHaveLength(0);
        await act(async () => pointer('pointercancel', window, moveX, moveY));
        expect(f.writes()).toHaveLength(0);
        expect(undo().disabled).toBe(true);
        expect(canvasBackground()).toBe(original);
        expect(stop.style.left).toBe('20%');
        expect(bar.style.background).toBe(previousBar);
        expect(angle.value).toBe('90');
        expect(dial.style.getPropertyValue('--a')).toBe('90deg');
        expect(fill.textContent).toContain('Linear · 90°');

        await act(async () => {
            drag();
            pointer('pointerup', window, moveX, moveY);
        });
        expect(f.writes()).toHaveLength(1);
        expect(canvasBackground()).toBe(expected);
        expect(undo().disabled).toBe(false);
        await act(async () => undo().click());
        expect(undo().disabled).toBe(true);
        expect(canvasBackground()).toBe(original);
    });

    it('drives Undo and Redo from the band buttons as acknowledged history allows', async () => {
        const f = await studio();
        const band = (name: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${name}"]`)!;
        expect(band('Undo').disabled).toBe(true);
        expect(band('Redo').disabled).toBe(true);
        const original = Object.keys(f.nodes());
        await act(async () => { f.key('d', { ctrlKey: true }); });
        const duplicated = Object.keys(f.nodes());
        expect(band('Undo').disabled).toBe(false);
        await act(async () => band('Undo').click());
        expect(Object.keys(f.nodes())).toEqual(original);
        expect(band('Undo').disabled).toBe(true);
        expect(band('Redo').disabled).toBe(false);
        await act(async () => band('Redo').click());
        expect(Object.keys(f.nodes()).sort()).toEqual(duplicated.sort());
        expect(f.writes()).toHaveLength(3);
    });

    it.each(['root', 'descendant'] as const)('undoes a duplicate with a locked %s and restores the copy on Redo', async duplicateLock => {
        const f = await studio({ duplicateLock });
        const original = structuredClone(f.nodes());
        await act(async () => { f.key('d', { ctrlKey: true }); });
        const duplicated = structuredClone(f.nodes());
        const copies = Object.keys(duplicated).filter(id => !Object.hasOwn(original, id));
        expect(copies.length).toBeGreaterThan(0);
        expect(copies.map(id => duplicated[id]).filter(node => node?.kind === 'element' && node.attributes['data-design-lock']))
            .toHaveLength(1);
        expect(f.confirm).not.toHaveBeenCalled();

        // Ordinary Delete on the selected copy still respects its lock.
        await act(async () => { f.key('Backspace'); });
        expect(f.nodes()).toEqual(duplicated);
        expect(f.confirm).not.toHaveBeenCalled();

        const band = (name: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${name}"]`)!;
        await act(async () => band('Undo').click());
        expect(f.nodes()).toEqual(original);
        await act(async () => band('Redo').click());
        expect(f.nodes()).toEqual(duplicated);
        expect(f.confirm).not.toHaveBeenCalled();
    });

    const ownAgent = { kind: 'agent', accountId: 'owner', sessionId: 'side-chat' } as const;

    it.each(['Undo', 'Redo'] as const)('retires whole-Design %s after reopening with newly imported media', async direction => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const band = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        await f.saveObservedEdit([{ op: 'set_text', nodeId: textId, text: 'Ordinary Agent save' }], ownAgent, [f.frameId, 'checkout']);
        await act(async () => f.publishRevision());
        expect(band('Undo').disabled).toBe(false);
        if (direction === 'Redo') await act(async () => band('Undo').click());
        expect(band(direction).disabled).toBe(false);

        const font = await readStudioTestFont();
        await f.uploadFromAnotherStudio();
        await f.addFontFromAnotherStudio(font);
        const mediaIds = [...f.scene().assets];
        expect(mediaIds).toHaveLength(2);
        // A refused local write takes the ordinary reopen path before any revision notification arrives.
        const readsBefore = f.reopen.mock.calls.length;
        f.conflict();
        await act(async () => { f.key('d', { ctrlKey: true }); });
        expect(f.reopen).toHaveBeenCalledTimes(readsBefore + 1);
        expect(f.status).toHaveBeenLastCalledWith('The Design work changed.');

        await act(async () => band(direction).click());
        await f.reload();
        expect(f.scene().assets).toEqual(mediaIds);
        expect(f.media()?.fontFaces).toEqual([{ assetId: createDesignPackageAssetV1('font/woff2', font).assetId, family: 'Instrument Serif' }]);
    });

    it.each(['plain', 'e2ee'] as const)('undoes an ordinary Agent save on a %s Design before the canvas edit it followed', async mode => {
        const f = await studio({ observeSaves: mode });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const textOnCanvas = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const original = textOnCanvas().textContent;
        await act(async () => {
            textOnCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            textOnCanvas().textContent = 'Typed before';
            textOnCanvas().dispatchEvent(new FocusEvent('blur'));
        });
        expect(textOnCanvas().textContent).toBe('Typed before');
        await f.saveObservedText(textId, 'Ordinary Agent save', ownAgent);
        await act(async () => f.publishRevision());
        expect(textOnCanvas().textContent).toBe('Ordinary Agent save');
        expect(button('Undo').disabled).toBe(false);
        await act(async () => button('Undo').click());
        expect(textOnCanvas().textContent).toBe('Typed before');
        expect(button('Redo').disabled).toBe(false);
        await act(async () => button('Redo').click());
        expect(textOnCanvas().textContent).toBe('Ordinary Agent save');
        await act(async () => button('Undo').click());
        await act(async () => button('Undo').click());
        expect(textOnCanvas().textContent).toBe(original);
        expect(button('Undo').disabled).toBe(true);
        expect(f.historical).not.toHaveBeenCalled();
    });

    it.each([
        { author: ownAgent, canUndo: true },
        { author: undefined, canUndo: false },
    ])('reconciles two coalesced saves after typing (author: $author)', async ({ author, canUndo }) => {
        const f = await studio({ observeSaves: 'e2ee' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const textOnCanvas = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const original = textOnCanvas().textContent;
        await act(async () => {
            textOnCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            textOnCanvas().textContent = 'Typed before';
            textOnCanvas().dispatchEvent(new FocusEvent('blur'));
        });
        expect(textOnCanvas().textContent).toBe('Typed before');
        expect(button('Undo').disabled).toBe(false);
        await f.saveObservedText(textId, 'Agent one', author);
        await f.saveObservedText(textId, 'Agent two', author);
        await act(async () => f.publishRevision());

        expect(f.historical).toHaveBeenCalledExactlyOnceWith({ bodyVersion: 3, headerVersion: 1 });
        expect(textOnCanvas().textContent).toBe('Agent two');
        expect(button('Redo').disabled).toBe(true);
        expect(button('Undo').disabled).toBe(!canUndo);
        if (!canUndo) return;

        for (const text of ['Agent one', 'Typed before', original]) {
            await act(async () => button('Undo').click());
            expect(textOnCanvas().textContent).toBe(text);
        }
        expect(button('Undo').disabled).toBe(true);
        for (const text of ['Typed before', 'Agent one', 'Agent two']) {
            await act(async () => button('Redo').click());
            expect(textOnCanvas().textContent).toBe(text);
        }
        expect(button('Redo').disabled).toBe(true);
    });

    it.each([
        { kind: 'person', accountId: 'collaborator' },
        { kind: 'agent', accountId: 'collaborator', sessionId: 'another-side-chat' },
        undefined,
    ] as const)('keeps an outside save by %j out of ordinary Agent Undo and refuses the stale step', async author => {
        const f = await studio({ observeSaves: 'e2ee' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        await f.saveObservedText(textId, 'Earlier outside edit', author);
        await act(async () => f.publishRevision());
        expect(undo().disabled).toBe(true);
        await act(async () => { f.key('d', { ctrlKey: true }); });
        expect(undo().disabled).toBe(false);
        await f.saveObservedText(textId, 'Agent edit', ownAgent);
        await act(async () => f.publishRevision());
        expect(undo().disabled).toBe(false);
        await f.saveObservedText(textId, 'Later outside edit', author);
        await act(async () => f.publishRevision());
        expect(undo().disabled).toBe(true);
        await act(async () => undo().click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Later outside edit' });
        expect(f.persist).toHaveBeenCalledTimes(4);
    });

    it.each(['same layer', 'another layer', 'another frame'] as const)('keeps safe text Undo and Redo after a colleague edits %s', async scope => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const textOnCanvas = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const baseline = textOnCanvas().textContent;
        const otherTextId = Object.entries(f.nodes()).find(([id, node]) => id !== textId && node.kind === 'text')![0];
        const targetId = scope === 'another layer' ? otherTextId : textId;
        const targetFrame = scope === 'another frame' ? 'checkout' : f.frameId;
        const peerText = () => f.scene().frames[targetFrame]!.layerTree.nodes[targetId];
        await act(async () => {
            textOnCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            textOnCanvas().textContent = 'Owner text';
            textOnCanvas().dispatchEvent(new FocusEvent('blur'));
        });
        expect(textOnCanvas().textContent).toBe('Owner text');
        expect(button('Undo').disabled).toBe(false);

        await f.saveObservedText(targetId, 'Colleague text', { kind: 'person', accountId: 'collaborator' }, targetFrame);
        await act(async () => f.publishRevision());
        expect(peerText()).toMatchObject({ text: 'Colleague text' });
        if (scope === 'same layer') {
            expect(button('Undo').disabled).toBe(true);
        } else {
            expect(button('Undo').disabled).toBe(false);
            await act(async () => button('Undo').click());
            expect(textOnCanvas().textContent).toBe(baseline);
            expect(peerText()).toMatchObject({ text: 'Colleague text' });
            expect(button('Redo').disabled).toBe(false);
            await act(async () => button('Redo').click());
            expect(textOnCanvas().textContent).toBe('Owner text');
        }
        await f.reload();
        expect(peerText()).toMatchObject({ text: 'Colleague text' });
        expect(textOnCanvas().textContent).toBe(scope === 'same layer' ? 'Colleague text' : 'Owner text');
    });

    it.each([
        ['Undo', 'same layer'], ['Undo', 'another layer'],
        ['Redo', 'same layer'], ['Redo', 'another layer'],
    ] as const)('retries only the pressed %s when an unseen peer edits %s', async (direction, scope) => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const otherTextId = Object.entries(f.nodes()).find(([id, node]) => id !== textId && node.kind === 'text')![0];
        const textOnCanvas = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const baseline = textOnCanvas().textContent;
        const originalOther = f.scene().frames.checkout!.layerTree.nodes[textId];
        const saveOther = async () => {
            await f.saveObservedText(textId, 'Earlier on Other', ownAgent, 'checkout');
            await act(async () => f.publishRevision());
        };
        if (direction === 'Undo') await saveOther();
        await act(async () => {
            textOnCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            textOnCanvas().textContent = 'Local on Hero';
            textOnCanvas().dispatchEvent(new FocusEvent('blur'));
        });
        if (direction === 'Redo') {
            await saveOther();
            await act(async () => button('Undo').click());
            await act(async () => button('Undo').click());
        }
        expect(button(direction).disabled).toBe(false);

        const peerText = scope === 'same layer' ? textId : otherTextId;
        await f.saveObservedText(peerText, 'Unseen peer on Hero', { kind: 'person', accountId: 'collaborator' });
        const persistedBefore = f.persist.mock.calls.length;
        await act(async () => button(direction).click());
        expect(f.persist).toHaveBeenCalledTimes(persistedBefore);
        expect(f.writes().at(-1)?.[1]).toMatchObject({ frameId: f.frameId });
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());

        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toEqual(direction === 'Undo'
            ? { ...originalOther, text: 'Earlier on Other' } : originalOther);
        expect(f.persist).toHaveBeenCalledTimes(persistedBefore + (scope === 'same layer' ? 0 : 1));
        if (scope === 'same layer') {
            expect(f.status).toHaveBeenLastCalledWith('This Design version is unavailable.');
        } else {
            expect(f.writes().at(-1)?.[1]).toMatchObject({ frameId: f.frameId });
        }
        await f.reload();
        expect(textOnCanvas().textContent).toBe(scope === 'same layer' ? 'Unseen peer on Hero'
            : direction === 'Undo' ? baseline : 'Local on Hero');
        expect(f.nodes()[peerText]).toMatchObject({ text: 'Unseen peer on Hero' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toEqual(direction === 'Undo'
            ? { ...originalOther, text: 'Earlier on Other' } : originalOther);
    });

    it('retries the same Undo after an artifact write is temporarily refused', async () => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const textLayer = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`)).find(Boolean)!;
        const baseline = textLayer().textContent;
        const other = { kind: 'agent', accountId: 'owner', sessionId: 'side-chat' } as const;
        await f.saveObservedText(textId, 'Earlier on Other', other, 'checkout');
        await act(async () => f.publishRevision());
        await act(async () => {
            const layer = textLayer();
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer.textContent = 'Local on Hero';
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        expect(textLayer().textContent).toBe('Local on Hero');
        const persistedBeforeUndo = f.persist.mock.calls.length;
        const undo = f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        expect(undo.disabled).toBe(false);
        f.conflict(new PluginError({ code: 'action_failed', message: 'Failed to update artifact: 503' }));
        await act(async () => undo.click());
        expect(f.persist).toHaveBeenCalledTimes(persistedBeforeUndo);
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        f.recover();
        await act(async () => retry!.run());
        expect(f.persist).toHaveBeenCalledTimes(persistedBeforeUndo + 1);
        await f.reload();
        expect(textLayer().textContent).toBe(baseline);
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Earlier on Other' });
    });

    it('refuses the stale Side Chat Undo without touching its earlier edit on Other', async () => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        await f.saveObservedText(textId, 'Earlier on Other', ownAgent, 'checkout');
        await act(async () => f.publishRevision());
        const receipt = await f.saveObservedText(textId, 'Agent on Hero', ownAgent);
        await act(async () => f.publishRevision());
        await act(async () => receipt());
        const offer = f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit;
        expect(offer).toMatchObject({ state: 'applied', input: { frameId: f.frameId } });

        await f.saveObservedText(textId, 'Unseen peer on Hero', { kind: 'person', accountId: 'collaborator' });
        await expect(f.executeAction(DESIGN_ACTION_IDS.edit, offer!.input)).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(f.persist).toHaveBeenCalledTimes(3);
        await f.reload();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Unseen peer on Hero' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Earlier on Other' });
    });

    it('offers Undo for a directly approved Agent edit and keeps the collaborator’s other frame', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.nodes()[textId];
        const shownText = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${f.layerId}"]`))
            .find(Boolean)?.textContent;
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        expect(f.publishCurrentUiContext.mock.lastCall?.[0]?.commands).toEqual(expect.arrayContaining([
            expect.objectContaining({ command: expect.objectContaining({ action: DESIGN_ACTION_IDS.edit }) }),
        ]));

        await f.approveDirectAgentText(textId, 'Direct Agent text');
        await act(async () => f.publishRevision());
        expect(shownText()).toBe('Direct Agent text');
        expect.soft(f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit).toMatchObject({ state: 'applied', observedSessionId: ownAgent.sessionId });
        expect(undo().disabled).toBe(false);

        await f.saveObservedText(textId, 'Collaborator text', { kind: 'person', accountId: 'collaborator' }, 'checkout');
        await act(async () => f.publishRevision());
        await act(async () => undo().click());
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Collaborator text' });
        expect(f.nodes()[textId]).toEqual(original);
    });

    it.each(['before', 'after'] as const)('records one Agent step when the receipt arrives %s the watch', async timing => {
        const f = await studio({ observeSaves: 'plain' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.nodes()[textId];
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const operations = [
            { op: 'set_styles', nodeId: f.layerId, styles: { translate: '20px 4px' } },
            { op: 'set_text', nodeId: textId, text: 'Pinned Agent edit' },
        ] satisfies DesignLayerEditV1[];
        const receipt = await f.saveObservedEdit(operations, ownAgent);
        if (timing === 'before') await act(async () => receipt());
        await act(async () => f.publishRevision());
        if (timing === 'after') {
            expect(f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit).toMatchObject({
                state: 'applied', observedSessionId: ownAgent.sessionId,
            });
            await act(async () => receipt());
        }
        expect(f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit?.input).toMatchObject({
            operations: [expect.objectContaining({ op: 'set_text' }), expect.objectContaining({ op: 'set_styles' })],
        });
        await act(async () => button('Undo').click());
        expect(f.nodes()[textId]).toEqual(original);
        expect(button('Undo').disabled).toBe(true);
        await act(async () => button('Redo').click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Pinned Agent edit' });
        expect(button('Redo').disabled).toBe(true);
        await f.reload();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Pinned Agent edit' });
        expect(button('Undo').disabled).toBe(true);
        expect(f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit).toBeUndefined();
    });

    it('undoes an observed Agent deletion with its original layer IDs and leaves the other frame intact', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const tree = f.scene().frames[f.frameId]!.layerTree;
        const textId = (tree.nodes[f.layerId] as { children: string[] }).children[0]!;
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        await f.saveObservedEdit([{ op: 'delete', nodeId: f.layerId }], ownAgent);
        await act(async () => f.publishRevision());
        expect(f.nodes()[f.layerId]).toBeUndefined();
        await f.saveObservedText(textId, 'Peer text', { kind: 'person', accountId: 'collaborator' }, 'checkout');
        await act(async () => f.publishRevision());
        await act(async () => button('Undo').click());
        expect(f.scene().frames[f.frameId]!.layerTree).toEqual(tree);
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Peer text' });
        await act(async () => button('Redo').click());
        expect(f.nodes()[f.layerId]).toBeUndefined();
    });

    it('keeps whole-version Undo for an observed Agent save to two frames', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.scene().frames;
        await f.saveObservedEdit([{ op: 'set_text', nodeId: textId, text: 'Two frames' }], ownAgent, [f.frameId, 'checkout']);
        await act(async () => f.publishRevision());
        expect(f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit).toBeUndefined();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Two frames' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Two frames' });
        await act(async () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!.click());
        expect(f.scene().frames[f.frameId]!.layerTree).toEqual(original[f.frameId]!.layerTree);
        expect(f.scene().frames.checkout!.layerTree).toEqual(original.checkout!.layerTree);
    });

    it('reopens a version restored from History without requesting Restore again', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const text = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.nodes()[text];
        await f.saveObservedText(text, 'New price');
        await act(async () => f.publishRevision());
        const button = (label: string) => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!;
        await act(async () => button('Pricing: rename or link to a Project').click());
        await act(async () => button('Version history').click());
        await act(async () => f.host.querySelector<HTMLButtonElement>('[role=dialog][aria-label=History] button[data-version="1"]')!.click());

        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        const restores = () => f.called().filter(id => id === DESIGN_ACTION_IDS.restore);
        await act(async () => button('Restore this version').click());
        expect(restores()).toHaveLength(1);
        expect(f.nodes()[text]).toEqual(original);
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });

        await f.editFromAnotherStudio([{ op: 'set_text', nodeId: text, text: 'Peer checkout' }], 'checkout');
        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
        await act(async () => retry.run());
        expect(restores()).toHaveLength(1);
        expect(f.status).toHaveBeenLastCalledWith('');
        await f.reload();
        expect(f.nodes()[text]).toEqual(original);
        expect(f.scene().frames.checkout!.layerTree.nodes[text]).toMatchObject({ text: 'Peer checkout' });
    });

    it('finishes Undo without restoring twice when the saved drawing cannot be read', async () => {
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.nodes()[textId];
        const band = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        await f.saveObservedEdit([{ op: 'set_text', nodeId: textId, text: 'Two frames' }], ownAgent, [f.frameId, 'checkout']);
        await act(async () => f.publishRevision());
        expect(band('Undo').disabled).toBe(false);

        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
        await act(async () => band('Undo').click());
        expect(f.nodes()[textId]).toEqual(original);
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });

        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
        await act(async () => retry.run());
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(band('Redo').disabled).toBe(false);
        await act(async () => band('Redo').click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Two frames' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Two frames' });
        await f.reload();
        expect(f.nodes()[textId]).toMatchObject({ text: 'Two frames' });
    });

    it('keeps a different Session’s observed Agent edit out of the open Side Chat', async () => {
        const f = await studio({ observeSaves: 'plain' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        await f.saveObservedText(textId, 'Other Session', { ...ownAgent, sessionId: 'other' });
        await act(async () => f.publishRevision());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Other Session' });
        expect(f.publishCurrentUiContext.mock.lastCall?.[0]?.agentEdit).toBeUndefined();
        expect(f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!.disabled).toBe(false);
    });

    it('uses the late Agent receipt to undo its frame after a collaborator saves another frame', async () => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.nodes()[textId];
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const receipt = await f.saveObservedText(textId, 'Own Agent text', ownAgent);
        await act(async () => f.publishRevision());
        await f.saveObservedText(textId, 'Collaborator text', { kind: 'person', accountId: 'collaborator' }, 'checkout');
        await act(async () => f.publishRevision());
        await act(async () => receipt());
        await act(async () => button('Undo').click());
        expect(f.nodes()[textId]).toEqual(original);
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Collaborator text' });
        await act(async () => button('Redo').click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Own Agent text' });
        expect(f.scene().frames.checkout!.layerTree.nodes[textId]).toMatchObject({ text: 'Collaborator text' });
    });

    it.each([
        ['early Undo', true], ['late Undo', true], ['Redo', true], ['late Undo', false],
    ] as const)('leaves a collaborator’s shared parameter in place after %s (initial declaration: %s)', async (replay, declared) => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const button = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const setParameter = (value: string): DesignLayerEditV1[] => [
            { op: 'set_parameters', parameters: [{ key: 'heading', label: 'Heading', kind: 'text', defaultValue: value }] },
        ];
        if (declared) {
            await f.saveObservedEdit(setParameter('Initial'), { kind: 'person', accountId: 'owner' });
            await act(async () => f.publishRevision());
        }
        const receipt = await f.saveObservedEdit(setParameter('Mine'), ownAgent);
        await act(async () => f.publishRevision());
        if (replay !== 'late Undo') {
            await act(async () => receipt());
            expect(button('Undo').disabled).toBe(false);
        }
        if (replay === 'Redo') {
            await act(async () => button('Undo').click());
            expect(f.scene().parameters).toEqual([{ key: 'heading', label: 'Heading', kind: 'text', defaultValue: 'Initial' }]);
            expect(button('Redo').disabled).toBe(false);
        }

        await f.saveObservedEdit(setParameter('Peer'), { kind: 'person', accountId: 'collaborator' }, 'checkout');
        await act(async () => f.publishRevision());
        if (replay === 'late Undo') await act(async () => receipt());
        await act(async () => button(replay === 'Redo' ? 'Redo' : 'Undo').click());

        expect(f.scene().parameters).toEqual([{ key: 'heading', label: 'Heading', kind: 'text', defaultValue: 'Peer' }]);
        expect(button(replay === 'Redo' ? 'Redo' : 'Undo').disabled).toBe(true);
    });

    it.each([
        ['early', 'bind'], ['late', 'bind'], ['early', 'change'], ['late', 'change'],
    ] as const)('keeps the token a collaborator edits with the %s Agent receipt (%s)', async (timing, peerEdit) => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true, background: '#123456' });
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        const modeId = f.scene().themeModes[0]!.id;
        const token = '--sc-shared-accent';
        const operations: DesignLayerEditV1[] = [
            { op: 'make_token', nodeId: f.layerId, modeId, token, value: '#123456' },
        ];
        const receipt = await f.saveObservedEdit(operations, ownAgent);
        await act(async () => f.publishRevision());
        if (timing === 'early') await act(async () => receipt());

        const peerOperations: DesignLayerEditV1[] = peerEdit === 'bind' ? operations : [
            { op: 'restore_token_binding', modeId, token, value: '#0022ff', layers: { [f.layerId]: { background: `var(${token})` } } },
        ];
        await f.saveObservedEdit(peerOperations, { kind: 'person', accountId: 'collaborator' }, 'checkout');
        await act(async () => f.publishRevision());
        if (timing === 'late') await act(async () => receipt());
        await act(async () => undo().click());

        expect(f.scene().themeModes[0]!.tokens[token]).toBe(peerEdit === 'bind' ? '#123456' : '#0022ff');
        expect(f.scene().frames.checkout!.layerTree.nodes[f.layerId]).toMatchObject({ styles: { background: `var(${token})` } });
        expect(undo().disabled).toBe(true);
    });

    it.each(['Light', 'Light and Dark'] as const)('a token form saves %s beside the colours a colleague added while it was open', async edited => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true, mountOptions: { editorOptions: { initialSelection: null } } });
        const mode = (kind: 'light' | 'dark') => f.scene().themeModes.find(candidate => candidate.kind === kind)!;
        const press = (label: string) => act(async () => [...f.host.querySelectorAll('button')]
            .find(button => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label)!.click());
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-toklist [role="option"]')]
            .find(row => row.querySelector('.n')?.textContent === '--primary')!.click());
        const enter = (label: string, value: string) => act(async () => {
            const field = f.host.querySelector<HTMLInputElement>(`.dce-tokform input[aria-label="${label} value"]`)!;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await enter('Light', '#112233');
        if (edited !== 'Light') await enter('Dark', '#445566');

        const colleague = { kind: 'person', accountId: 'collaborator' } as const;
        const binding = (modeId: string, token: string, value: string): DesignLayerEditV1[] => [
            { op: 'restore_token_binding', modeId, token, value, layers: { [f.layerId]: { background: `var(${token})` } } },
        ];
        await f.saveObservedEdit(binding(mode('light').id, '--sc-team', '#654321'), colleague, 'checkout');
        await f.saveObservedEdit(binding(mode('dark').id, '--sc-team', '#fedcba'), colleague, 'checkout');
        if (edited === 'Light') await f.saveObservedEdit(binding(mode('dark').id, '--sc-primary', '#0022ff'), colleague, 'checkout');
        await act(async () => f.publishRevision());
        expect(f.host.querySelector<HTMLInputElement>('.dce-tokform input[aria-label="Light value"]')?.value).toBe('#112233');
        await press('Save token');

        await vi.waitFor(() => expect(mode('light').tokens).toMatchObject({ '--sc-primary': '#112233', '--sc-team': '#654321' }));
        expect(mode('dark').tokens).toMatchObject({ '--sc-primary': edited === 'Light' ? '#0022ff' : '#445566', '--sc-team': '#fedcba' });
        await press('Undo');
        await vi.waitFor(() => expect(mode('light').tokens['--sc-primary']?.toLowerCase()).toBe('#2d4a3e'));
        expect(mode('light').tokens).toMatchObject({ '--sc-team': '#654321' });
    });

    it.each(['before', 'after', 'after edit on the same frame'] as const)(
    'reconciles an Agent receipt %s a collaborator’s picture arrives', async timing => {
        const f = await studio({ observeSaves: 'plain' });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.nodes()[textId];
        const band = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const receipt = await f.saveObservedText(textId, 'Own Agent text', ownAgent);
        await act(async () => f.publishRevision());
        if (timing === 'before') await act(async () => receipt());
        await f.uploadFromAnotherStudio();
        if (timing === 'after edit on the same frame') {
            await f.saveObservedText(textId, 'Collaborator text', { kind: 'person', accountId: 'collaborator' });
        }
        await act(async () => f.publishRevision());
        await act(async () => receipt());
        const assets = [createDesignPackageAssetV1('image/png', png).assetId];
        expect(f.scene().assets).toEqual(assets);
        if (timing === 'after edit on the same frame') {
            expect(band('Undo').disabled).toBe(true);
            expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator text' });
            return;
        }
        await act(async () => receipt());
        expect(band('Undo').disabled).toBe(false);
        await act(async () => band('Undo').click());
        expect(f.nodes()[textId]).toEqual(original);
        expect(f.scene().assets).toEqual(assets);
        expect(band('Undo').disabled).toBe(true);
        await act(async () => band('Redo').click());
        expect(f.nodes()[textId]).toMatchObject({ text: 'Own Agent text' });
        expect(f.scene().assets).toEqual(assets);
    });

    it.each(['separate', 'joined'] as const)('withdraws Agent Undo after a collaborator upload with %s notifications', async notifications => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        await f.saveObservedEdit([{ op: 'set_text', nodeId: textId, text: 'Agent edit' }], ownAgent, [f.frameId, 'checkout']);
        if (notifications === 'separate') {
            await act(async () => f.publishRevision());
            expect(undo().disabled).toBe(false);
        }
        await f.uploadFromAnotherStudio();
        await act(async () => f.publishRevision());
        if (notifications === 'joined') {
            expect(f.historical).toHaveBeenCalledExactlyOnceWith({ bodyVersion: 2, headerVersion: 1 });
        }
        const uploads = await openInsertPanel(f.host, 'uploads');
        expect(insertChoice(uploads, 'Image')).toBeDefined();
        await act(async () => undo().click());
        expect(f.scene().assets).toEqual([createDesignPackageAssetV1('image/png', png).assetId]);
        expect(f.nodes()[textId]).toMatchObject({ text: 'Agent edit' });
        expect(f.called()).not.toContain(DESIGN_ACTION_IDS.restore);
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(undo().disabled).toBe(true);
    });

    it.each(['restore conflict', 'Retry after a failed read', 'delayed notice after a failed read', 'rebased layer edit'] as const)(
    'withdraws Agent Undo after a collaborator upload first discovered by %s', async recovery => {
        const f = await studio({ observeSaves: 'e2ee', sameLayersInCheckout: true });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        await f.saveObservedEdit([{ op: 'set_text', nodeId: textId, text: 'Agent edit' }], ownAgent, [f.frameId, 'checkout']);
        await act(async () => f.publishRevision());
        expect(undo().disabled).toBe(false);
        await f.uploadFromAnotherStudio();

        if (recovery !== 'rebased layer edit') {
            if (recovery !== 'restore conflict') f.reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
            await act(async () => undo().click());
            expect(f.persist).toHaveBeenCalledTimes(2);
            if (recovery === 'restore conflict') {
                expect(f.status).toHaveBeenLastCalledWith('This step can no longer be undone, because that would also take out newer changes.');
            } else {
                const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
                expect(retry?.label).toBe('Retry');
                if (recovery === 'Retry after a failed read') await act(async () => retry!.run());
            }
            await act(async () => f.publishRevision());
        } else {
            const original = Object.keys(f.nodes());
            await act(async () => { f.key('d', { ctrlKey: true }); });
            expect(Object.keys(f.nodes()).length).toBeGreaterThan(original.length);
            await act(async () => undo().click());
            expect(Object.keys(f.nodes())).toEqual(original);
        }
        await act(async () => undo().click());
        expect(f.scene().assets).toEqual([createDesignPackageAssetV1('image/png', png).assetId]);
        expect(f.nodes()[textId]).toMatchObject({ text: 'Agent edit' });
        expect(undo().disabled).toBe(true);
        if (recovery !== 'rebased layer edit') expect(f.persist).toHaveBeenCalledTimes(2);
    });

    const reorderPadding = (scope: 'frame' | 'layer', nodeId: string): DesignLayerEditV1[] => {
        const target = scope === 'frame' ? { op: 'set_frame_styles' } as const : { op: 'set_styles', nodeId } as const;
        return [null, '10px'].map(value => ({ ...target, styles: { 'padding-left': value } }));
    };

    function renderedPadding(f: Awaited<ReturnType<typeof studio>>, scope: 'frame' | 'layer') {
        const selector = scope === 'frame' ? '[data-sc-frame]' : `[data-sc-layer="${f.layerId}"]`;
        return [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(selector)).find(Boolean)!.style.paddingLeft;
    }

    it.each(['frame', 'layer'] as const)('preserves a collaborator’s ordered %s styles when undoing an Agent save', async scope => {
        const f = await studio({ observeSaves: 'plain', orderedPadding: scope });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const undo = () => f.host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
        expect(renderedPadding(f, scope)).toBe('30px');
        await f.saveObservedText(textId, 'Agent edit', ownAgent);
        await act(async () => f.publishRevision());
        expect(undo().disabled).toBe(false);
        await f.editFromAnotherStudio(reorderPadding(scope, f.layerId));
        await act(async () => f.publishRevision());
        expect(renderedPadding(f, scope)).toBe('10px');

        await act(async () => undo().click());

        expect(renderedPadding(f, scope)).toBe('10px');
        expect(f.nodes()[textId]).toMatchObject({ text: 'Agent edit' });
        expect(f.persist).toHaveBeenCalledTimes(2);
        expect(undo().disabled).toBe(true);
    });

    it.each(['frame', 'layer'] as const)('offers Retry for a kept %s declaration reorder after another writer saves', async scope => {
        const f = await studio({ device: true, orderedPadding: scope });
        const textId = (f.nodes()[f.layerId] as { children: string[] }).children[0]!;
        const original = f.scene();
        const { frameRevision } = original.frames[f.frameId]!;
        const operations = reorderPadding(scope, f.layerId);
        const { inverse } = editDesignWorkLayers(original, f.frameId, operations, frameRevision + 1);
        const kept = f.waitingEdits.keep({ frameId: f.frameId, frameRevision, operations, inverse });
        expect(await kept?.deviceSaved).toBe(true);
        await f.saveObservedText(textId, 'Collaborator edit');

        await f.reload();

        expect(f.persist).toHaveBeenCalledTimes(1);
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        await f.reload();
        expect(renderedPadding(f, scope)).toBe('10px');
        expect(f.nodes()[textId]).toMatchObject({ text: 'Collaborator edit' });
        expect(f.persist).toHaveBeenCalledTimes(2);
    });

    it.each(['same', 'order', 'value'] as const)('reopens a waiting deletion after the peer saved the %s styles', async change => {
        const f = await studio({ device: true, orderedPadding: 'layer' });
        const heading = Object.entries(f.nodes()).find(([id, node]) => id !== f.layerId && node.kind === 'element'
            && node.children.length === 1 && f.nodes()[node.children[0]!]?.kind === 'text')!;
        const textId = (heading[1] as { children: string[] }).children[0]!;
        const layer = (id: string) => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`)).find(Boolean)!;
        expect(renderedPadding(f, 'layer')).toBe('30px');
        f.conflict(offline());
        await act(async () => {
            layer(heading[0]).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            layer(heading[0]).textContent = 'Local';
            layer(heading[0]).dispatchEvent(new FocusEvent('blur'));
        });
        await act(async () => layer(f.layerId).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })));
        await act(async () => { f.key('Delete'); });
        expect(f.waitingEditCount()).toBe(2);

        const peerEdits = reorderPadding('layer', f.layerId);
        if (change === 'value') peerEdits[1] = { op: 'set_styles', nodeId: f.layerId, styles: { 'padding-left': '11px' } };
        await f.editFromAnotherStudio([
            { op: 'set_text', nodeId: textId, text: 'Local' },
            ...(change === 'same' ? [] : peerEdits),
        ]);
        f.recover();

        for (let visit = 0; visit < 2; visit++) {
            f.status.mockClear();
            await f.reload();
            expect(f.nodes()[textId]).toMatchObject({ text: 'Local' });
            if (change === 'same') {
                expect(f.nodes()[f.layerId]).toBeUndefined();
                expect(f.persist).toHaveBeenCalledTimes(2);
                expect(f.waitingEditCount()).toBe(0);
            } else {
                expect(f.nodes()[f.layerId]).toBeDefined();
                expect(renderedPadding(f, 'layer')).toBe(change === 'order' ? '10px' : '11px');
                expect(f.persist).toHaveBeenCalledTimes(1);
                expect(f.waitingEditCount()).toBe(1);
                expect(f.status).toHaveBeenLastCalledWith(expect.any(String), { label: 'Retry', run: expect.any(Function) });
            }
        }
        if (change !== 'same') {
            await act(async () => (f.status.mock.lastCall![1] as { run(): Promise<void> }).run());
            expect(f.nodes()[f.layerId]).toBeUndefined();
            expect(f.waitingEditCount()).toBe(0);
        }
    });

    it('inserts a shape and a chosen image from the Insert panel through the layer edit Action', async () => {
        const f = await studio();
        const insert = async (name: string) => {
            const panel = await openInsertPanel(f.host, 'icons');
            await act(async () => insertChoice(panel, name).click());
        };
        await act(async () => { f.key('Escape'); });
        await insert('Rectangle');
        expect(Object.values(f.nodes())).toContainEqual(expect.objectContaining({
            tag: 'div', attributes: { 'data-name': 'Rectangle' }, styles: expect.objectContaining({ width: '160px', height: '100px' }),
        }));
        const chooser = (await openInsertPanel(f.host, 'uploads')).querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
        const svg = '<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>';
        const file = new File([svg], 'shape.svg', { type: 'image/svg+xml' });
        Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
        Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
        await act(async () => { chooser.dispatchEvent(new Event('change', { bubbles: true })); });
        expect(Object.values(f.nodes()).some(node => node.kind === 'element' && node.namespace === 'svg' && node.tag === 'rect')).toBe(true);
        expect(f.writes()).toHaveLength(2);
    });

    it('adds the remaining canvas drop after a saved picture cannot reopen', async () => {
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-test-image',
            revokeObjectURL: () => {},
        }));
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const sibling = layerIdByName(f.scene(), 'checkout', 'Headline');
        const text = (f.scene().frames.checkout!.layerTree.nodes[sibling] as { children: string[] }).children[0]!;
        await f.saveObservedText(text, 'New sibling text', undefined, 'checkout');
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        const files = ['first.png', 'second.png'].map(name => {
            const file = new File([new Uint8Array(png)], name, { type: 'image/png' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array(png).buffer });
            return file;
        });

        const canvas = f.host.querySelector<HTMLElement>('.dce-canvas')!;
        const world = canvas.querySelector<HTMLElement>('.dce-world')!;
        const frame = world.querySelector(`[data-dce-placement^="${f.frameId}:"]`)!.closest<HTMLElement>('.dce-fr')!;
        const [, translateX, translateY, scale] = world.style.transform.match(/^translate3d\(([^,]+)px, ([^,]+)px, 0px\) scale\(([^)]+)\)$/)!;
        const box = canvas.getBoundingClientRect();
        const drop = new MouseEvent('drop', {
            bubbles: true, cancelable: true,
            clientX: Math.round(box.x + Number(translateX) + (parseFloat(frame.style.left) + 40) * Number(scale)),
            clientY: Math.round(box.y + Number(translateY) + (parseFloat(frame.style.top) + 40) * Number(scale)),
        });
        Object.defineProperty(drop, 'dataTransfer', { value: { files } });
        await act(async () => { canvas.dispatchEvent(drop); });

        const pictures = () => Object.values(f.nodes()).flatMap(node => node.kind === 'element' && node.tag === 'img' ? [node.attributes.alt] : []);
        expect(f.writes()).toHaveLength(1);
        expect(pictures()).toEqual(['first.png']);
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        await vi.waitFor(() => expect(pictures()).toEqual(['first.png', 'second.png']));
        expect(f.writes()).toHaveLength(2);
        await f.reload();
        expect(pictures()).toEqual(['first.png', 'second.png']);
    });

    it('keeps Redo when a grouped picture drop was undone but its reopen failed', async () => {
        vi.stubGlobal('Image', class {
            src = '';
            naturalWidth = 1;
            naturalHeight = 1;
            async decode() {}
        });
        const f = await studio({ observeSaves: 'plain', sameLayersInCheckout: true });
        const before = f.scene();
        const canvas = f.host.querySelector<HTMLElement>('.dce-canvas')!;
        const box = canvas.getBoundingClientRect();
        const drop = new MouseEvent('drop', {
            bubbles: true, cancelable: true, clientX: box.left - 10000, clientY: box.top - 10000,
        });
        const other = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'), char => char.charCodeAt(0));
        const files = [png, other].map((image, index) => {
            const bytes = new Uint8Array(image);
            const file = new File([bytes], `image-${index}.png`, { type: 'image/png' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
            return file;
        });
        Object.defineProperty(drop, 'dataTransfer', { value: { files } });
        await act(async () => canvas.dispatchEvent(drop));

        const added = () => Object.keys(f.scene().frames).filter(id => !before.frames[id]);
        await act(async () => vi.waitFor(() => expect(added(), String(f.status.mock.lastCall?.[0])).toHaveLength(2)));
        const addedFrames = added();
        expect(f.scene().assets).toHaveLength(before.assets.length + 2);
        const band = (label: string) => f.host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${label}"]`)!;
        const restores = () => f.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.restore).length;
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        await act(async () => band('Undo').click());
        expect(restores()).toBe(1);
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(restores()).toBe(1);
        expect(f.scene().assets).toEqual(before.assets);
        expect(band('Redo').disabled).toBe(false);
        await act(async () => band('Redo').click());
        expect(restores()).toBe(2);
        await f.reload();
        expect(Object.keys(f.scene().frames)).toEqual(expect.arrayContaining(addedFrames));
        expect(f.scene().assets).toHaveLength(before.assets.length + 2);
    });

    it('keeps an offline picture available to Retry before the following layer edit', async () => {
        const f = await studio({ device: true });
        f.conflict(offline());
        const chooser = (await openInsertPanel(f.host, 'uploads')).querySelector<HTMLInputElement>('input[type="file"][aria-label="Insert image"]')!;
        Object.defineProperty(chooser, 'files', { configurable: true, value: [imageFile(png)] });
        await act(async () => { chooser.dispatchEvent(new Event('change', { bubbles: true })); });
        const retry = f.status.mock.lastCall![1] as { run(): Promise<void> };
        expect(f.status).toHaveBeenLastCalledWith('Your Home cannot be reached.', { label: 'Retry', run: expect.any(Function) });
        expect(f.media()).toBeUndefined();
        await act(async () => { f.clipboard('paste', new Map([['text/html', '<section>Next edit</section>']])); });

        f.recover();
        await act(async () => retry.run());
        expect([...f.media()!.assets.values()].map(asset => asset.bytes)).toEqual([png]);
        expect(Object.values(f.nodes())).toContainEqual(expect.objectContaining({ kind: 'text', text: 'Next edit' }));
        expect(f.persist).toHaveBeenCalledTimes(2);
    });

    it.each(['Upload', 'drop'] as const)('reports editable SVG conversion loss from %s before placing the original', async entry => {
        const f = await studio();
        const insert = async (svg: string, name: string) => {
            const bytes = new TextEncoder().encode(svg);
            const file = new File([bytes], name, { type: 'image/svg+xml' });
            Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
            if (entry === 'Upload') {
                const panel = await openInsertPanel(f.host, 'uploads');
                await act(async () => insertChoice(panel, 'Upload an image').click());
                const chooser = panel.querySelector<HTMLInputElement>('input[aria-label="Insert image"]')!;
                Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
                await act(async () => { chooser.dispatchEvent(new Event('change', { bubbles: true })); });
            } else {
                const canvas = f.host.querySelector<HTMLElement>('.dce-canvas')!;
                const world = canvas.querySelector<HTMLElement>('.dce-world')!;
                const frame = world.querySelector(`[data-dce-placement^="${f.frameId}:"]`)!.closest<HTMLElement>('.dce-fr')!;
                const [, translateX, translateY, scale] = world.style.transform.match(/^translate3d\(([^,]+)px, ([^,]+)px, 0px\) scale\(([^)]+)\)$/)!;
                const box = canvas.getBoundingClientRect();
                const drop = new MouseEvent('drop', {
                    bubbles: true, cancelable: true,
                    clientX: Math.round(box.x + Number(translateX) + (parseFloat(frame.style.left) + 40) * Number(scale)),
                    clientY: Math.round(box.y + Number(translateY) + (parseFloat(frame.style.top) + 40) * Number(scale)),
                });
                Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
                await act(async () => { canvas.dispatchEvent(drop); });
            }
            return bytes;
        };

        const circle = '<circle cx="10" cy="10" r="9" fill="red"/>';
        const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">${body}</svg>`;
        await insert(svg(circle), 'circle.svg');
        expect(Object.values(f.nodes())).toContainEqual(expect.objectContaining({ namespace: 'svg', tag: 'circle' }));
        expect(f.host.querySelector('[aria-label="Import preview"]')).toBeNull();

        const before = structuredClone(f.nodes());
        const bytes = await insert(svg(`<switch>${circle}</switch>`), 'wrapped.svg');
        expect(f.nodes()).toEqual(before);
        const preview = f.host.querySelector<HTMLElement>('[aria-label="Import preview"]')!;
        expect(preview).not.toBeNull();
        expect(preview.querySelector('[role="status"]')).not.toBeNull();
        expect(preview.querySelector('details')?.textContent).toContain('<switch>');
        const dialog = preview.closest('[role="dialog"]')!;
        await act(async () => dialog.querySelector<HTMLInputElement>('input[type=radio][value=keep-original]')!.click());
        const submit = [...preview.querySelectorAll('button')].find(button => button.textContent === 'Import into design')!;
        await act(async () => submit.click());

        const asset = createDesignPackageAssetV1('image/svg+xml', bytes);
        const original = () => Object.values(f.nodes()).find(node => node.kind === 'element' && node.tag === 'img' && node.assetId === asset.assetId);
        expect(original()).toBeDefined();
        expect(Array.from(f.media()?.assets.get(asset.assetId)?.bytes ?? [])).toEqual(Array.from(bytes));
        if (entry === 'drop') {
            const editableSvg = Object.values(before).find(node =>
                node.kind === 'element' && node.tag === 'svg' && node.attributes['data-name'] === 'circle.svg');
            expect(editableSvg).toMatchObject({ styles: { position: 'absolute' } });
            if (editableSvg?.kind !== 'element') throw new Error('Expected the dropped SVG layer');
            const { position, left, top } = editableSvg.styles;
            expect(original()).toMatchObject({ styles: { position, left, top } });
        } else {
            await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="Close insert"]')?.click());
        }
        expect(f.host.querySelector('[role="treeitem"][aria-selected="true"] .t')?.textContent).toBe('Image');
        expect(f.host.querySelector('[aria-label="Import preview"]')).toBeNull();
        await f.reload();
        const reopened = [...f.host.querySelectorAll(`[data-dce-placement^="${f.frameId}:"]`)]
            .some(placement => placement.shadowRoot?.querySelector('img[alt="wrapped.svg"]'));
        expect(reopened).toBe(true);
        expect(Array.from(f.media()?.assets.get(asset.assetId)?.bytes ?? [])).toEqual(Array.from(bytes));
    });

    it.each(['place directly', 'keep original', 'editable layers', 'replace image'] as const)(
        'places a saved Library illustration with its attribution when choosing %s', async choice => {
            const svg = (body: string) => Uint8Array.from(
                new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">${body}</svg>`),
            );
            const circle = '<circle cx="10" cy="10" r="9" fill="red"/>';
            const wrapped = svg(`<switch>${circle}</switch>`);
            const author = { text: 'Mina Chen', url: 'https://example.com/mina' };
            const licence = { label: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/' };
            const saved = createDesignAssetPackArtifactInput({ name: 'Studio illustrations', itemType: 'illustration', author, licence,
                items: [
                    { label: 'Red circle', mime: 'image/svg+xml', bytes: svg(circle) },
                    { label: 'Wrapped circle', mime: 'image/svg+xml', bytes: wrapped },
                    { label: 'Green polygon', mime: 'image/svg+xml', bytes: svg('<polygon points="0,0 20,0 10,20" fill="green" paint-order="stroke"/>') },
                ],
            });
            if (!('body' in saved)) throw new Error('Expected an inline Asset Pack');
            const pack = RegistryAssetPackPayloadV1Schema.parse(JSON.parse(saved.body));
            const source = { sourceId: 'happier.packs', kind: pack.itemType, name: 'Library', delivery: 'copied', offline: true } as const;
            type Browse = NonNullable<NonNullable<Parameters<typeof studio>[0]>['browseMedia']>;
            // Supply the installed pack through the hosted browse boundary, using the bytes the pack serializer wrote.
            const browseMedia = (async (request: Parameters<Browse>[0]): ReturnType<Browse> => {
                if (request.op === 'sources') return { kind: 'sources', sources: request.kinds.includes(source.kind) ? [source] : [] };
                if (request.op === 'search') return { kind: 'results', items: pack.items.map(item => ({
                    itemRef: item.id, label: item.label, collection: 'local-pack',
                })), collections: [{ id: 'local-pack', title: 'Studio illustrations', own: true }] };
                const member = pack.items.find(item => item.id === request.itemRef);
                return member ? { kind: 'bytes', mediaType: member.mediaType, contentBase64: member.contentBase64,
                    rights: pack.rights!, credit: pack.credit! } : { kind: 'refused', code: 'pack_asset_unavailable' };
            }) as Browse;
            const replacing = choice === 'replace image';
            const f = await studio({ browseMedia, ...(replacing ? { image: createDesignPackageAssetV1('image/png', png) } : {}) });
            const artwork = () => f.host.querySelector<HTMLElement>('[aria-label="Import preview"]');
            const target = layerIdByName(f.scene(), f.frameId, 'Tiers');
            const chooseLayer = (name: string) => [...f.host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
                .find(row => row.querySelector('.t')?.textContent === name)!.click();
            if (replacing) {
                await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')].find(tab => tab.textContent === 'Style')!.click());
                await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
            } else {
                await act(async () => chooseLayer('Tiers'));
            }
            const place = async (label: string) => {
                const panel = await openInsertPanel(f.host, 'illustrations');
                const tile = await vi.waitFor(() => insertChoice(panel, label));
                await act(async () => tile.click());
            };
            const credit = {
                'data-design-credit': author.text, 'data-design-credit-url': author.url,
                'data-design-rights': licence.label, 'data-design-rights-url': licence.termsUrl,
                'data-design-media-provider': source.sourceId,
            };
            const byName = (name: string) => Object.entries(f.nodes()).find(([, node]) =>
                node.kind === 'element' && node.attributes['data-name'] === name);
            if (choice === 'place directly') {
                await place('Red circle');
                expect(artwork()).toBeNull();
                const direct = byName('Red circle')?.[1];
                expect(direct).toMatchObject({ namespace: 'svg', tag: 'svg', attributes: credit, styles: { width: '320px' } });
                if (direct?.kind !== 'element') throw new Error('Expected the editable red circle');
                expect(direct.children.map(id => f.nodes()[id])).toContainEqual(expect.objectContaining({ tag: 'circle', attributes: expect.objectContaining({ fill: 'red' }) }));
                return;
            }
            const before = structuredClone(f.nodes());
            const polygon = choice === 'editable layers';
            await place(polygon ? 'Green polygon' : 'Wrapped circle');
            if (replacing) {
                expect(artwork()).toBeNull();
                expect(Object.keys(f.nodes())).toEqual(Object.keys(before));
                expect(f.nodes()[f.layerId]).toMatchObject({ tag: 'img', styles: (before[f.layerId] as { styles: unknown }).styles });
            } else {
                const preview = artwork();
                expect(preview).not.toBeNull();
                expect(preview!.querySelector('details')?.textContent).toContain(polygon ? 'paint-order' : '<switch>');
                expect(f.nodes()).toEqual(before);
                if (!polygon) await act(async () => preview!.closest('[role="dialog"]')!.querySelector<HTMLInputElement>('input[value="keep-original"]')!.click());
                const submit = [...artwork()!.querySelectorAll('button')].find(button => button.textContent === 'Import into design')!;
                await act(async () => submit.click());
            }
            await f.reload();
            const assetId = createDesignPackageAssetV1('image/svg+xml', wrapped).assetId;
            const [placedId, placed] = replacing ? [f.layerId, f.nodes()[f.layerId]] : polygon ? byName('Green polygon') ?? []
                : Object.entries(f.nodes()).find(([, node]) => node.kind === 'element' && node.assetId === assetId) ?? [];
            expect(placed).toMatchObject({ attributes: credit });
            if (!replacing) expect(f.nodes()[target]).toMatchObject({ children: expect.arrayContaining([placedId]) });
            if (polygon) {
                if (placed?.kind !== 'element') throw new Error('Expected the reviewed editable polygon');
                expect(placed).toMatchObject({ tag: 'svg' });
                expect(placed.children.map(id => f.nodes()[id])).toContainEqual(expect.objectContaining({ tag: 'polygon' }));
            } else {
                expect(placed).toMatchObject({ tag: 'img', assetId, ...(replacing ? {} : { styles: { width: '320px' } }) });
                expect(Array.from(f.media()?.assets.get(assetId)?.bytes ?? [])).toEqual(Array.from(wrapped));
                const drawn = [...f.host.querySelectorAll('[data-dce-placement]')]
                    .map(placement => placement.shadowRoot?.querySelector(`img[data-sc-layer="${placedId}"]`)).find(Boolean);
                expect(drawn?.getAttribute('src')).toContain('data:image/svg+xml;base64,');
            }
        },
    );

    it('inserts a chosen SVG File through the sanitizer and the layer edit Action', async () => {
        const f = await studio();
        const svg = '<svg viewBox="0 0 10 10"><circle r="4"/></svg>';
        const file = new File([svg], 'shape.svg', { type: 'image/svg+xml' });
        Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(svg).buffer });
        await act(async () => { f.clipboard('paste', new Map(), [file]); });
        expect(Object.values(f.nodes()).some(node => node.kind === 'element' && node.namespace === 'svg' && node.tag === 'circle')).toBe(true);
        expect(f.writes()).toHaveLength(1);
    });
    it('H-R4-1 saves raster bytes and the img layer in one own-Account Design edit', async () => {
        const f = await studio();
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-test-image',
            revokeObjectURL: () => {},
        }));
        await act(async () => { f.clipboard('paste', new Map(), [imageFile(png)]); });
        const asset = [...f.media()!.assets.values()][0]!;
        expect(asset.bytes).toEqual(png);
        expect(f.scene().assets).toContain(asset.assetId);
        expect(Object.values(f.nodes())).toContainEqual(expect.objectContaining({ tag: 'img', assetId: asset.assetId }));
        // The guest never writes the Artifact itself: that host write is the one that asked for approval.
        expect(f.called().filter(id => id.startsWith('artifact.'))).toEqual([]);
        expect(f.writes()).toHaveLength(1);
        await act(async () => { f.clipboard('paste', new Map(), [imageFile(Uint8Array.of(1, 2, 3))]); });
        expect(f.writes()).toHaveLength(1);
        expect(f.status).toHaveBeenLastCalledWith('The image does not match its file type.');
    });

    it.each(['unchanged', 'changed by a colleague'] as const)(
      'reopens a saved picture replacement with the picture %s', async picture => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const original = createDesignPackageAssetV1('image/gif', gif);
        const replacement = createDesignPackageAssetV1('image/png', png);
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-test-image',
            revokeObjectURL: () => {},
        }));
        const f = await studio({ image: original, observeSaves: 'plain', sameLayersInCheckout: true });
        const otherText = layerIdByName(f.scene(), 'checkout', 'Headline');
        const text = (f.scene().frames.checkout!.layerTree.nodes[otherText] as { children: string[] }).children[0]!;
        await f.saveObservedText(text, 'Other frame', undefined, 'checkout');
        f.reopen.mockRejectedValueOnce(new PluginError({ code: 'design_content_unavailable' }));
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
        const picker = f.host.querySelector<HTMLInputElement>('.dci input[aria-label="Replace image file"]')!;
        Object.defineProperty(picker, 'files', { configurable: true, value: [imageFile(png)] });
        await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
        const retry = f.status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: replacement.assetId });
        if (picture === 'changed by a colleague') {
            await f.saveObservedEdit([{ op: 'set_asset', nodeId: f.layerId, assetId: original.assetId }]);
        }
        await act(async () => retry!.run());
        expect(f.writes()).toHaveLength(1);
        if (picture === 'unchanged') {
            expect(f.nodes()[f.layerId]).toMatchObject({ assetId: replacement.assetId });
            await act(async () => { f.key('z', { ctrlKey: true }); });
        }
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: original.assetId });
        await f.reload();
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: original.assetId });
    });

    it.each(['the selected picture', 'another picture'] as const)('finishes a slow Home Replace after a colleague changes %s', async changed => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const original = createDesignPackageAssetV1('image/gif', gif);
        const peer = createDesignPackageAssetV1('image/png', png);
        const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
        const local = createDesignPackageAssetV1('image/png', bytes);
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-test-image', revokeObjectURL() {},
        }));
        const f = await studio({ image: original, secondImage: true, observeSaves: 'plain' });
        await f.uploadFromAnotherStudio();
        await act(async () => f.publishRevision());
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
        const picker = f.host.querySelector<HTMLInputElement>('.dci input[aria-label="Replace image file"]')!;
        const reading = Promise.withResolvers<void>();
        const release = Promise.withResolvers<ArrayBuffer>();
        onTestFinished(() => release.resolve(bytes.buffer));
        const picked = new File([bytes], 'image.png', { type: 'image/png' });
        Object.defineProperty(picked, 'arrayBuffer', { value: () => { reading.resolve(); return release.promise; } });
        Object.defineProperty(picker, 'files', { configurable: true, value: [picked] });
        await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
        await reading.promise;

        const same = changed === 'the selected picture';
        const peerTarget = same ? f.layerId : 'second-image';
        await f.saveObservedEdit([{ op: 'set_asset', nodeId: peerTarget, assetId: peer.assetId }]);
        await act(async () => f.publishRevision());
        await act(async () => release.resolve(bytes.buffer));
        expect(f.writes()).toHaveLength(same ? 0 : 1);
        if (same) {
            const retry = f.status.mock.lastCall?.[1];
            expect(retry?.label).toBe('Retry');
            expect(f.status.mock.lastCall?.[0]).toContain('Retry replaces the other version');
            const reopened = await f.reopen();
            expect(reopened.work.frames[f.frameId]!.layerTree.nodes[f.layerId]).toMatchObject({ assetId: peer.assetId });
            expect(reopened.media?.assets.get(peer.assetId)?.bytes).toEqual(peer.bytes);
            await act(async () => retry!.run());
            expect(f.writes()).toHaveLength(1);
            const replaced = await f.reopen();
            expect(replaced.work.frames[f.frameId]!.layerTree.nodes[f.layerId]).toMatchObject({ assetId: local.assetId });
            expect(replaced.media?.assets.get(local.assetId)?.bytes).toEqual(local.bytes);
            await act(async () => { f.key('z', { ctrlKey: true }); });
        }

        await f.reload();
        const saved = same ? peer : local;
        expect(f.nodes()[f.layerId]).toMatchObject({ assetId: saved.assetId });
        expect(f.media()?.assets.get(saved.assetId)?.bytes).toEqual(saved.bytes);
        expect(f.nodes()[peerTarget]).toMatchObject({ assetId: peer.assetId });
        expect(f.media()?.assets.get(peer.assetId)?.bytes).toEqual(peer.bytes);
    });

    it('replaces image bytes and layer in one Work write and replays the acknowledged swap', async () => {
        const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0));
        const previous = createDesignPackageAssetV1('image/gif', gif);
        vi.stubGlobal('URL', Object.assign(class extends URL {}, {
            createObjectURL: () => 'blob:design-test-image',
            revokeObjectURL: () => {},
        }));
        const f = await studio({ image: previous });
        const before = f.scene().frames[f.frameId]!.layerTree;
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')]
            .find(tab => tab.textContent === 'Style')!.click());
        const select = async (bytes: Uint8Array<ArrayBuffer>) => {
            await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
            const picker = f.host.querySelector<HTMLInputElement>('.dci input[aria-label="Replace image file"]')!;
            Object.defineProperty(picker, 'files', { configurable: true, value: [imageFile(bytes)] });
            await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
        };
        await select(png);
        const added = createDesignPackageAssetV1('image/png', png);
        expect(f.writes().map(([, value]) => value)).toEqual([expect.objectContaining({
            operations: [{ op: 'set_asset', nodeId: f.layerId, assetId: added.assetId }],
            image: { mime: 'image/png', data: expect.any(String) },
        })]);
        expect(f.persist).toHaveBeenCalledTimes(1);
        const replaced = f.scene().frames[f.frameId]!.layerTree;
        expect(replaced).toEqual({ ...before, nodes: { ...before.nodes, [f.layerId]: { ...before.nodes[f.layerId], assetId: added.assetId } } });
        expect(f.media()!.assets.get(added.assetId)?.bytes).toEqual(png);
        expect(f.confirm).not.toHaveBeenCalled();
        const drawnImage = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .map(placement => placement.shadowRoot?.querySelector<HTMLImageElement>(`[data-sc-layer="${f.layerId}"]`))
            .find(Boolean);
        expect(drawnImage()?.src).toMatch(/^data:image\/png;base64,/u);
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.scene().frames[f.frameId]!.layerTree).toEqual(before);
        expect(f.media()!.assets.get(previous.assetId)?.bytes).toEqual(gif);
        expect(drawnImage()?.src).toMatch(/^data:image\/gif;base64,/u);
        await act(async () => { f.key('y', { ctrlKey: true }); });
        expect(f.scene().frames[f.frameId]!.layerTree).toEqual(replaced);
        f.status.mockClear();
        await select(Uint8Array.of(1, 2, 3));
        expect(f.persist).toHaveBeenCalledTimes(3);
        expect(f.scene().frames[f.frameId]!.layerTree).toEqual(replaced);
        // The picker stays open for another choice and says why this one was refused.
        expect(f.host.querySelector('.dci [role=alert]')?.textContent).toBe('The image does not match its file type.');
        expect(f.status).not.toHaveBeenCalled();
    });

    it('replaces a content-only image from a source in one Undo step, swapping its credit and keeping everything else', async () => {
        const previous = createDesignPackageAssetV1('image/gif', Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), char => char.charCodeAt(0)));
        const browseMedia = (async (request: { op: string; kinds?: string[]; kind?: string }) => {
            if (request.op === 'sources') return { kind: 'sources', sources: [{ sourceId: 'happier.pexels', kind: 'photo', name: 'Pexels', delivery: 'copied' },
                { sourceId: 'packs', kind: 'sticker', name: 'Stickers', delivery: 'copied', offline: true }].filter(source => request.kinds!.includes(source.kind)) };
            if (request.op === 'search') return { kind: 'results', items: [{ itemRef: 'one', label: request.kind === 'photo' ? 'City at night' : 'Red ship' }] };
            return request.kind === 'photo'
                ? { kind: 'bytes', mediaType: 'image/png', contentBase64: btoa(String.fromCharCode(...png)),
                    rights: { label: 'Pexels License', termsUrl: 'https://www.pexels.com/license/' },
                    credit: { text: 'Marco Silva on Pexels', url: 'https://www.pexels.com/@marco/' } }
                : { kind: 'bytes', mediaType: 'image/svg+xml', contentBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><path d="M0 0h2v2z"/></svg>'),
                    rights: { label: 'CC0' }, credit: null };
        }) as unknown as NonNullable<NonNullable<Parameters<typeof studio>[0]>['browseMedia']>;
        const f = await studio({ image: previous, browseMedia });
        const before = f.nodes()[f.layerId]!;
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('.dce-itabs button')].find(tab => tab.textContent === 'Style')!.click());
        const replaceWith = async (category: 'photos' | 'stickers', name: string) => {
            await act(async () => f.host.querySelector<HTMLButtonElement>('button[aria-label="Replace image"]')!.click());
            const panel = await openInsertPanel(f.host, category);
            const choice = await vi.waitFor(() => insertChoice(panel, name));
            await act(async () => choice.click());
            await vi.waitFor(() => expect(f.host.querySelector('.dci')).toBeNull());
        };
        await replaceWith('photos', 'City at night');
        const photo = f.nodes()[f.layerId]!;
        if (before.kind !== 'element' || photo.kind !== 'element') throw new Error('Expected the image');
        const photoAssetId = createDesignPackageAssetV1('image/png', png).assetId;
        expect(photo).toEqual({ ...before, assetId: photoAssetId,
            attributes: { ...before.attributes, 'data-design-credit': 'Marco Silva on Pexels', 'data-design-media-provider': 'happier.pexels',
                'data-design-credit-url': 'https://www.pexels.com/@marco/', 'data-design-rights': 'Pexels License',
                'data-design-rights-url': 'https://www.pexels.com/license/', 'data-design-credit-asset': photoAssetId } });
        const attributionLinks = () => [...f.host.querySelectorAll('[data-dce-placement]')]
            .flatMap(placement => [...placement.shadowRoot?.querySelectorAll('figcaption a') ?? []])
            .map(link => [link.textContent, link.getAttribute('href')]);
        expect(attributionLinks()).toContainEqual(['Marco Silva on Pexels', 'https://www.pexels.com/@marco/']);
        expect(attributionLinks()).toContainEqual(['Pexels License', 'https://www.pexels.com/license/']);
        expect(f.persist).toHaveBeenCalledTimes(1);
        // A sticker with no credit leaves none of the photo's behind.
        await replaceWith('stickers', 'Red ship');
        const sticker = f.nodes()[f.layerId]!;
        if (sticker.kind !== 'element') throw new Error('Expected the image');
        expect(sticker.styles).toEqual(before.styles);
        expect(sticker.attributes).toMatchObject({ alt: 'Dunes', 'data-name': 'Hero image', 'data-design-lock': 'content' });
        expect(sticker.attributes).not.toHaveProperty('data-design-credit');
        expect(sticker.attributes).not.toHaveProperty('data-design-credit-url');
        expect(sticker.attributes).not.toHaveProperty('data-design-rights-url');
        expect(sticker.attributes).toHaveProperty('data-design-rights', 'CC0');
        expect(attributionLinks()).not.toContainEqual(['Marco Silva on Pexels', 'https://www.pexels.com/@marco/']);
        expect(f.persist).toHaveBeenCalledTimes(2);
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.nodes()[f.layerId]).toEqual(photo);
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.nodes()[f.layerId]).toEqual(before);
        expect(f.confirm).not.toHaveBeenCalled();
    });

    it('unlocks on the person\'s press, and undoes and redoes it, without a second question', async () => {
        const f = await studio({ locked: true });
        const before = f.nodes()[f.layerId];
        await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Unlock')!.click());
        const unlocked = f.nodes()[f.layerId];
        expect(unlocked).not.toEqual(before);
        await act(async () => { f.key('z', { ctrlKey: true }); });
        expect(f.nodes()[f.layerId]).toEqual(before);
        await act(async () => { f.key('y', { ctrlKey: true }); });
        expect(f.nodes()[f.layerId]).toEqual(unlocked);
        expect(f.confirm).not.toHaveBeenCalled();
    });

    it.each(['Design', 'Fill'] as const)('copies the hosted %s Code through the host clipboard', async surface => {
        const writeClipboard = vi.fn(async (_text: string, _options?: { signal?: AbortSignal }) => {});
        const writeText = vi.fn(async (_text: string) => { throw new DOMException('Clipboard policy denied the write', 'NotAllowedError'); });
        vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
        const f = await studio({ device: true, fill: true, writeClipboard });
        const execute = f.executeAction.getMockImplementation()!;
        f.executeAction.mockImplementation(async (id, value, options) => {
            if (id === DESIGN_ACTION_IDS.exportCode) return { code: '<main>Pricing</main>' };
            return execute(id, value, options);
        });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.trim() === label || button.getAttribute('aria-label') === label)!.click());
        if (surface === 'Fill') await press('Fill');
        await press('Export / Code');
        const code = f.host.querySelector('pre.dce-code')?.textContent;
        expect(code).toBe('<main>Pricing</main>');
        await press('Copy');
        expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(code, { signal: expect.any(AbortSignal) });
        expect(writeText).not.toHaveBeenCalled();
    });

    it('waits for a pending scene save before previewing code, downloading it or checking the frame', async () => {
        const f = await studio({ locked: true });
        const run = f.executeAction.getMockImplementation()!;
        let save!: () => void;
        const saving = new Promise<void>(resolve => { save = resolve; });
        const exported: JsonValue[] = [];
        const checked: JsonValue[] = [];
        f.executeAction.mockImplementation(async (id, value) => {
            if (id === DESIGN_ACTION_IDS.exportCode) {
                exported.push(value);
                const { revision } = value as { revision: { bodyVersion: number } };
                return { code: `saved scene ${revision.bodyVersion}` };
            }
            if (id === DESIGN_ACTION_IDS.lint) {
                checked.push(value);
                return { issues: [], summary: { errors: 0, warnings: 0 } };
            }
            if (id === DESIGN_ACTION_IDS.edit) await saving;
            return run(id, value);
        });
        const press = (label: string) => act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.trim() === label || button.getAttribute('aria-label') === label)!.click());
        const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
        let downloaded: Blob | undefined;
        URL.createObjectURL = (blob: Blob | MediaSource) => { downloaded = blob as Blob; return 'blob:design'; };
        URL.revokeObjectURL = () => undefined;
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        try {
            await press('Unlock');
            await press('Export / Code');
            await press('Download');
            await act(async () => [...f.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
                .find(button => button.textContent?.includes('design.html'))!.click());
            expect(exported).toEqual([]);
            await act(async () => { save(); await saving; });
            expect(f.host.textContent).toContain('saved scene 2');
            expect(downloaded).toBeDefined();
            const file = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.readAsText(downloaded!);
            });
            expect(file).toBe('saved scene 2');
            await press('Image');
            await press('Run checks');
            expect(checked).toEqual([expect.objectContaining({ revision: { headerVersion: 1, bodyVersion: 2 } })]);
        } finally {
            save();
            click.mockRestore();
            URL.createObjectURL = urls.create;
            URL.revokeObjectURL = urls.revoke;
        }
    });

    it('submits a parameterized repository Work from Studio Fill using the template Action contract', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const host = document.createElement('div');
        document.body.appendChild(host);
        const lifetime = new AbortController();
        const ref = { kind: 'repo' as const, workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/launch/work.json' };
        const work = DesignWorkV1Schema.parse({
            v: 1,
            kind: 'design_work.v1',
            roots: ['pricing-page'],
            nodes: { 'pricing-page': { kind: 'frame', title: 'Pricing', children: [] } },
            frames: {
                'pricing-page': {
                    frameId: 'pricing-page', frameRevision: 1, styles: {}, stylesheet: '',
                    layerTree: importDesignHtml('<h1 data-design-param="headline">Before</h1>'),
                },
            },
            viewports: [],
            assets: [],
            themeModes: [],
            parameters: [{ key: 'headline', label: 'Headline', kind: 'text', defaultValue: 'Launch' }],
        });
        const repoSaveBasis = {
            manifestHash: 'a'.repeat(64),
            files: { 'frames/pricing.html': '1'.repeat(64) },
        };
        const updatedBasis = {
            manifestHash: 'b'.repeat(64),
            files: { 'frames/pricing.html': '2'.repeat(64) },
        };
        const repoTokenModes = [
            { id: 'light', name: 'Light', kind: 'light' as const, tokens: { '--bg': '#ffffff' } },
            { id: 'dark', name: 'Dark', kind: 'dark' as const, tokens: { '--bg': '#111111' } },
        ];
        const statuses: string[] = [];
        const save = vi.fn(async () => ({ repoSaveBasis: updatedBasis, frameRevisions: {} }));
        const actionContext = {
            accountScope: { serverId: 'home', accountId: 'designer' },
            signal: lifetime.signal,
            services: { actions: { async execute(action: { localId: string }, value: unknown) {
                if (action.localId === DESIGN_ACTION_IDS.repoRead) {
                    return { ref, title: 'Pricing', work, repoSaveBasis, diagnostics: [] };
                }
                expect(action.localId).toBe(DESIGN_ACTION_IDS.repoSave);
                expect(value).toMatchObject({ ref, repoSaveBasis });
                expect(value).not.toHaveProperty('title');
                return save();
            } } },
        } as unknown as PluginAccountActionContext;
        const executeAction = vi.fn(async (id: string, value: JsonValue) => {
            if (id === DESIGN_ACTION_IDS.templateApply) {
                return designActions[DESIGN_ACTION_IDS.templateApply].run(value, actionContext);
            }
            return {};
        });
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
        });
        await act(async () => {
            detach = mountDesignEditor({
                element: host,
                executeAction,
                signal: lifetime.signal,
                serverId: 'home',
                chrome: 'studio',
                onStatus(message) { statuses.push(message); },
                opened: {
                    ref,
                    repoSaveBasis,
                    work,
                    title: 'Pricing',
                    canEdit: true,
                    diagnostics: [],
                    repoTokenModes,
                    breakpointProjection: { breakpoints: [1440, 390], personalBreakpoints: [] },
                },
            });
        });

        // Linked repo Light/Dark modes appear in the Studio ModeSwitch even when local work.themeModes is empty.
        const modeGroup = host.querySelector('[role="radiogroup"][aria-label="Mode"]');
        expect(modeGroup).not.toBeNull();
        expect(modeGroup?.querySelector('button[aria-label="Light"]')).not.toBeNull();
        expect(modeGroup?.querySelector('button[aria-label="Dark"]')).not.toBeNull();

        // Fill button is available for parameterized repo-backed Works (not Artifact-only).
        const fillButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
            button => button.textContent?.trim() === 'Fill',
        );
        expect(fillButton).toBeDefined();
        await act(async () => fillButton!.click());
        const create = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
            button => button.textContent?.trim() === 'Create design',
        );
        expect(create?.disabled, host.querySelector('[role=alert]')?.textContent ?? '').toBe(false);
        await act(async () => create!.click());
        expect(executeAction).toHaveBeenCalledWith(
            DESIGN_ACTION_IDS.templateApply, expect.objectContaining({ ref, repoSaveBasis }), expect.anything(),
        );
        expect(statuses.at(-1)).toBe('Updated Pricing.');
        expect(save).toHaveBeenCalledOnce();
    });

});

describe('Studio Inspector token saves', () => {
    it.each(['queued colours', 'recovered draft', 'adding a name taken since the draft'] as const)('preserves the rest of the mode after %s', async scenario => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const { mkdtemp, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { openLocalWorktreeCheckout } = await import('../../../../../apps/cli/src/rpc/handlers/fileSystem/worktreeCheckout');
        const { OS_USER_FILESYSTEM_ACCESS_POLICY } = await import('../../../../../apps/cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy');
        const { copyDesignWorkToRepo } = await import('../actions/designRepoWork.js');
        const { DesignRepoWorkReadResultSchema } = await import('../actions/designRepoContracts.js');
        const { readRepoDesignEditor } = await import('./repoDesignEditor.js');
        const design = await import('../manifest.js');
        const directory = await mkdtemp(resolve(tmpdir(), 'happier-design-studio-tokens-'));
        const host = document.createElement('main');
        document.body.append(host);
        const lifetime = new AbortController();
        const releaseFirstSave = Promise.withResolvers<void>();
        let detach: (() => void) | undefined;
        onTestFinished(async () => {
            releaseFirstSave.resolve();
            await act(async () => detach?.());
            lifetime.abort();
            host.remove();
            vi.unstubAllGlobals();
            await rm(directory, { recursive: true, force: true });
        });

        const disk = await openLocalWorktreeCheckout({ rootPath: directory, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!disk) throw new Error('Temporary checkout could not be opened.');
        const checkout = { ...disk, async readFiles(paths: readonly string[]) {
            return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
        } };
        const ref = { kind: 'repo', workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/pricing/work.json' } as const;
        const frameId = 'pricing-page';
        const work = createPricingWork();
        work.frames[frameId]!.layerTree = importDesignHtml(
            '<h1 data-node-id="headline">Pricing</h1><p data-node-id="badge" style="color: #654321">Team</p>',
            { repo: { issue: () => {}, frameStyles: () => {} } },
        );
        await copyDesignWorkToRepo(checkout, { ref, title: 'Pricing', work });

        const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
            worktreeEnvironment: { readDotenv: async () => undefined, listDotenv: async () => undefined,
                admitCheckout: async ({ machineId, workspaceId }) =>
                    machineId === ref.machineId && workspaceId === ref.workspaceId ? checkout : undefined },
        } });
        const openAccount = async (accountId: string) => {
            const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
                actions: { async execute(id: string | { localId: string }, value: JsonValue) {
                    if (typeof id === 'string') throw new Error(id);
                    return daemon.invokeAction(id.localId, value, { surface: 'plugin', requesterAccount: { accountId } });
                } } as PluginAccountActionContext['services']['actions'],
                storage: { account: { kv: { async get() { return null; } } } } as PluginAccountActionContext['services']['storage'],
            } });
            onTestFinished(() => account.dispose());
            return (id: string, value: JsonValue) => account.invokeAction(
                id, value, { surface: 'ui', accountScope: { serverId: 'home', accountId } },
            );
        };
        onTestFinished(() => daemon.dispose());
        const invoke = await openAccount('designer');
        const read = async (execute = invoke) => DesignRepoWorkReadResultSchema.parse(
            await execute(DESIGN_ACTION_IDS.read, { ref, includeAssets: 'scene' }),
        );
        const tokenWrites: ReturnType<typeof invoke>[] = [];
        let sceneReads = 0;
        const executeAction = async (id: string, value: JsonValue) => {
            if (id.startsWith('discussion.')) return emptyDiscussions;
            if (id === DESIGN_ACTION_IDS.read) sceneReads++;
            const write = invoke(id, value);
            if (id !== DESIGN_ACTION_IDS.setTokens && id !== DESIGN_ACTION_IDS.modes) return write;
            tokenWrites.push(write);
            if (scenario === 'queued colours' && tokenWrites.length === 1) {
                const result = await write;
                await releaseFirstSave.promise;
                return result;
            }
            return write;
        };
        const opened = await readRepoDesignEditor(executeAction, ref, lifetime.signal);
        await act(async () => { detach = mountDesignEditor({
            element: host, executeAction, signal: lifetime.signal, serverId: 'home', chrome: 'studio', appearance: 'light',
            opened, onStatus() {}, editorOptions: { initialSelection: null },
        }); });
        const layer = (id: string) => host.querySelector(`[data-dce-placement^="${frameId}:"]`)
            ?.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${id}"]`);
        const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')]
            .find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label);
        const press = async (label: string) => {
            const control = button(label);
            expect(control, label).toBeDefined();
            await act(async () => control!.click());
        };
        const changeColour = async (name: string, value: string) => {
            const row = [...host.querySelectorAll<HTMLButtonElement>('.dce-toklist [role="option"]')]
                .find(node => node.querySelector('.n')?.textContent === name);
            expect(row, name).toBeDefined();
            await act(async () => row!.click());
            const well = host.querySelector<HTMLInputElement>('input[type="color"][aria-label="Light colour"]');
            expect(well, name).not.toBeNull();
            await act(async () => {
                well!.value = value;
                well!.dispatchEvent(new Event('input', { bubbles: true }));
                well!.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await press('Save token');
        };
        const lightTokens = (current: typeof work) => current.themeModes.find(mode => mode.id === 'light')?.tokens;

        if (scenario === 'queued colours') {
            await changeColour('--primary', '#112233');
            await vi.waitFor(() => expect(tokenWrites).toHaveLength(1));
            await tokenWrites[0];
            await changeColour('--accent', '#445566');
            expect(tokenWrites).toHaveLength(1);
            await act(async () => releaseFirstSave.resolve());
        } else {
            const editAsPeer = await openAccount('teammate');
            const peer = await read(editAsPeer);
            await editAsPeer(DESIGN_ACTION_IDS.edit, {
                ref, repoSaveBasis: peer.repoSaveBasis, frameId, expectedFrameRevision: peer.work.frames[frameId]!.frameRevision,
                mutationId: 'bind-peer-colour',
                operations: [{ op: 'make_token', nodeId: 'badge', modeId: 'light', token: '--sc-team', value: '#654321' }],
            });
            const headline = layer('headline')!;
            await act(async () => {
                headline.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
                expect(headline.getAttribute('contenteditable')).toBe('plaintext-only');
                headline.textContent = 'Local draft headline';
                headline.dispatchEvent(new FocusEvent('blur'));
            });
            await vi.waitFor(() => expect(button('Refresh')).toBeDefined());
            await press('Refresh');
            await vi.waitFor(() => expect(layer('headline')?.textContent).toBe('Pricing'));
            await press('Undo');
            expect(layer('headline')?.textContent).toBe('Local draft headline');
            await press('Tokens');
            if (scenario === 'recovered draft') {
                await changeColour('--primary', '#112233');
            } else {
                const readsBeforeAdd = sceneReads;
                await press('Add a colour token');
                const name = host.querySelector<HTMLInputElement>('input[aria-label="Token name"]')!;
                const typeName = (value: string) => act(async () => {
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, value);
                    name.dispatchEvent(new Event('input', { bubbles: true }));
                });
                await typeName('team');
                expect(button('Add token')?.disabled).toBe(false);
                await press('Add token');
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(tokenWrites.length > 0 || button('Add token')?.disabled).toBe(true);
                });
                await act(async () => { await Promise.all(tokenWrites); });
                const restored = (await read()).work;
                expect(lightTokens(restored)).toMatchObject({ '--sc-team': '#654321' });
                expect(button('Add token')?.disabled).toBe(true);
                const explanation = host.querySelector('.dce-tokform [role="alert"]');
                expect(explanation?.textContent).toBe('This name is already in use.');
                expect(name.getAttribute('aria-describedby')).toBe(explanation?.id);
                expect(tokenWrites).toHaveLength(0);
                await typeName('fresh');
                expect(button('Add token')?.disabled).toBe(false);
                expect(host.querySelector('.dce-tokform [role="alert"]')).toBeNull();
                await press('Add token');
                await act(async () => {
                    await vi.waitFor(() => expect(tokenWrites).toHaveLength(1));
                    await Promise.all(tokenWrites);
                });
                expect(sceneReads).toBe(readsBeforeAdd);
            }
        }

        await act(async () => {
            await vi.waitFor(() => expect(tokenWrites).toHaveLength(scenario === 'queued colours' ? 2 : 1));
            await Promise.allSettled(tokenWrites);
        });
        const saved = (await read()).work;
        expect(lightTokens(saved)).toMatchObject({
            'queued colours': { '--sc-primary': '#112233', '--sc-accent': '#445566' },
            'recovered draft': { '--sc-primary': '#112233', '--sc-team': '#654321' },
            'adding a name taken since the draft': { '--sc-team': '#654321', '--sc-fresh': '#808080' },
        }[scenario]);
        if (scenario !== 'queued colours') {
            expect(saved.frames[frameId]?.layerTree.nodes.badge).toMatchObject({ styles: { color: 'var(--sc-team)' } });
            expect(layer('headline')?.textContent).toBe('Local draft headline');
        }
    });
});
