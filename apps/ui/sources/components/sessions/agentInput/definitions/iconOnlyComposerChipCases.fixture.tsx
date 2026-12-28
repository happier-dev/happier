import type { AgentInputExtraActionChip, AgentInputExtraActionChipRenderContext } from '../agentInputContracts';
import { getAgentInputActionShortcutDefinition } from '../sessionActions/agentInputActionShortcutPlacements';
import { createAgentInputActionShortcutChip } from '../sessionActions/createAgentInputActionShortcutChip';
import { createBrowserContextState } from '@/sync/domains/browser/context';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { t } from '@/text';
import { getPublishActionChipPlacement } from './agentInputActionChipPlacements';
import { createBrowserContextActionChip } from './createBrowserContextActionChip';
import { createConnectedServicesAuthActionChip } from './createConnectedServicesAuthActionChip';
import { createEnvVarsActionChip } from './createEnvVarsActionChip';
import { createLinkedFilesActionChip, createNewSessionLinkedFilesActionChip } from './createLinkedFilesActionChip';
import { createProfileActionChip } from './createProfileActionChip';
import { createReviewCommentsActionChip } from './createReviewCommentsActionChip';
import { createServerActionChip } from './createServerActionChip';

const noOp = () => {};
const renderContext = {
    showLabel: false, chipStyle: () => ({}), iconColor: '#000',
    textStyle: {}, countTextStyle: {}, popoverAnchorRef: { current: null },
} satisfies AgentInputExtraActionChipRenderContext;

export function iconOnlyComposerChipCases() {
    const render = (chip: AgentInputExtraActionChip) => chip.render(renderContext);
    const reviewStart = getAgentInputActionShortcutDefinition('newSession', 'review.start');
    const fork = getAgentInputActionShortcutDefinition('session', 'session.fork');
    const { title: publish, icon: publishIcon } = getPublishActionChipPlacement();
    const draft: ReviewCommentDraft = {
        id: 'one', filePath: 'src/notes.ts', source: 'file', anchor: { kind: 'fileLine', startLine: 12 },
        snapshot: { selectedLines: ['const n = 1;'], beforeContext: [], afterContext: [] },
        body: 'Check the number.', createdAt: 1,
    };
    const review = createReviewCommentsActionChip({
        reviewCommentDrafts: [draft, { ...draft, id: 'two' }],
        onSetDraftIncluded: noOp, onUpdateDraft: noOp, onDeleteDraft: noOp,
    })!;
    const linkFile = t('common.linkFile');
    const route = 'Connected account';
    const server = 'Team Home';
    const startAs = t('newSession.wizardSection.startAs');
    const unavailable = `${startAs}: ${t('newSession.wizardSection.profile')}, Unlisted Preset`;
    const profile = (profileLabel: string, accessibilityLabel?: string) => createProfileActionChip({
        ...renderContext, anchorRef: { current: null }, profileIcon: 'code', tint: '#000',
        profileLabel, accessibilityLabel, onPress: noOp,
    });
    const env = t('agentInput.envVars.title');

    return [
        ['new Session shortcut', reviewStart.label, render(createAgentInputActionShortcutChip({ ...reviewStart, onPress: noOp, layout: 'row' }))],
        ['existing Session shortcut', fork.label, render(createAgentInputActionShortcutChip({ ...fork, onPress: noOp }))],
        ['Publish', publish, render(createAgentInputActionShortcutChip({ key: 'publish', label: publish, icon: publishIcon, layout: 'row', onPress: noOp }))],
        ['link a file in a Session', linkFile, render(createLinkedFilesActionChip({ sessionId: 'session', disabled: false, onPickPath: noOp }))],
        ['link a file before launch', linkFile, render(createNewSessionLinkedFilesActionChip({
            machineId: 'machine', rootDirectoryPath: '/project', disabled: false, onPickPath: noOp,
        }))],
        ['connected services', route, render(createConnectedServicesAuthActionChip({
            label: route, connectedCount: 1, authSource: 'connected', popoverContent: () => null,
        }))],
        ['browser context', t('browserContext.composer.attachPageReference'), render(createBrowserContextActionChip({
            state: createBrowserContextState(), onAttachPageReference: noOp,
        }).actionChip)],
        ['review comments', t('files.reviewComments.draftsChipLabel', { count: 2 }), render(review.actionChip)],
        ['Server', server, render(createServerActionChip({ label: server, popoverContent: () => null }))],
        ['Start As', `${startAs}: Standard Preset`, profile('Standard Preset')],
        ['unavailable Start As', unavailable, profile('Unlisted Preset', unavailable)],
        ['environment variables', env, createEnvVarsActionChip({
            ...renderContext, anchorRef: { current: null }, tint: '#000', onPress: noOp,
        })],
    ] as const;
}
