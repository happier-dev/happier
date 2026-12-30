import * as React from 'react';
import { v5 as uuidv5 } from 'uuid';
import type { BotTemplateReleaseSourceV2, BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { BotTemplateExportFileResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { decodeBase64 } from '@/encryption/base64';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { NEW_BOT_SEED } from '@/components/sessions/bots/newBotDraft';
import { roleEngineToSessionSelectionV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveAgentExecutionTargetForPersistedSelection } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { getSessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { navigateToSavedNewSessionDraft } from '@/components/sessions/drafts/newSessionDraftNavigation';
import { BotTemplateHeader } from './BotTemplateHeader';
import { isBundledBotTemplateSource } from '@happier-dev/plugins-bot-templates/catalog';
import { BotTemplatePreview } from './BotTemplatePreview';
import { BotTemplatePageLayout, BotTemplateWhatItDoes } from './BotTemplatePageLayout';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import { BotTemplateOpenFailure } from './BotTemplateOpenFailure';
import { useBotNewWorkEnabled } from '@/hooks/server/useFeatureDecision';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

const UpdateReview = React.lazy(() => import('./BotTemplateUpdateReview').then(module => ({ default: module.BotTemplateUpdateReview })));

type BotTemplateRecipientProps = Readonly<{
    source: BotTemplateReleaseSourceV2;
    serverId: string;
    sessionRef?: BotTemplateSourceSessionRefV1;
    /** The Bot's own draft is open: the window that showed the template can close. */
    onDraftOpened?: () => void;
}>;

export function BotTemplateRecipientScreen(props: BotTemplateRecipientProps) {
    // A phone has no tab bar route back from a template page (preview, setup, What's new): its header carries Back,
    // and a direct load with no history goes Home.
    const inheritedBack = useNavigationBackControl();
    const phoneBack = usePhoneDestinationBack('bot-template:back');
    return <NavigationBackChromeProvider control={phoneBack ?? inheritedBack}>
        <BotTemplateRecipientContent {...props} />
    </NavigationBackChromeProvider>;
}

/** Recipient content for a host that owns its own navigation. */
export function BotTemplateRecipientContent(props: BotTemplateRecipientProps) {
    if (props.sessionRef) return <React.Suspense fallback={<SurfaceStateCard kind="loading" title={t('common.loading')} />}>
        <UpdateReview key={JSON.stringify(props.sessionRef)} sessionRef={props.sessionRef} />
    </React.Suspense>;
    const home = props.source.kind === 'artifact' ? props.source.serverId : props.serverId;
    return <Recipient key={JSON.stringify([home, props.source])} source={props.source} serverId={home} onDraftOpened={props.onDraftOpened} />;
}

function Recipient({ source, serverId, onDraftOpened }: Pick<BotTemplateRecipientProps, 'source' | 'serverId' | 'onDraftOpened'>) {
    const reader = useBotTemplateRecipient(source, serverId);
    return <BotTemplateRecipientBody key={JSON.stringify([reader.execution.binding?.scope, reader.execution.binding?.revision])}
        reader={reader} source={source} serverId={serverId} onDraftOpened={onDraftOpened} />;
}

/** The previewed release; the dev specimen renders it with seed data. */
export function BotTemplateRecipientBody({ reader, source, serverId, onDraftOpened, onMakeOwn }: Readonly<{
    reader: ReturnType<typeof useBotTemplateRecipient>;
    source: BotTemplateReleaseSourceV2;
    serverId: string;
    onDraftOpened?: () => void;
    /** The dev specimen's own press, in place of opening a draft. */
    onMakeOwn?: () => void;
}>) {
    const { preview, execution } = reader;
    const canCreateBot = useBotNewWorkEnabled(!onMakeOwn);
    const phone = useDeviceType() === 'phone';
    const download = React.useCallback(async (skillKey: string, path: string) => {
        try {
            const file = BotTemplateExportFileResultV1Schema.parse(await execution.executeValue('template.export_file', { source, skillKey, path }));
            await saveFileBytes({ fileName: file.fileName, mimeType: file.contentKind === 'utf8' ? 'text/plain' : 'application/octet-stream',
                bytes: decodeBase64(file.contentBase64), isCurrent: execution.isCurrent });
        } catch (error) {
            if (execution.isCurrent()) {
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('botTemplates.unavailable'), { closedCodesOnly: true }));
            }
        }
    }, [source, execution.executeValue, execution.isCurrent]);
    const makeOwn = React.useCallback(async () => {
        if (!preview) return;
        if (onMakeOwn) { onMakeOwn(); return; }
        const { binding } = execution;
        if (!binding) return;
        const draftId = uuidv5(JSON.stringify(['happier.bot-template-draft.v1', source]), uuidv5.URL);
        // Making it again returns to the Bot already begun, with the person's own edits; a sent draft is gone and starts fresh.
        if (getSessionDraftSnapshot(binding.scope, { kind: 'newSession', draftId })?.materialized) {
            if (await navigateToSavedNewSessionDraft(draftId, binding.scope, execution.isCurrent)) onDraftOpened?.();
            return;
        }
        const { role, preset } = preview.release.content.startsAs;
        const agentTarget = roleEngineToSessionSelectionV1(role.engine).agentTarget
            ?? (preset.preferredAgentTargetKey ? resolveAgentExecutionTargetForPersistedSelection({
                backendTarget: readBackendTargetRefV2(preset.preferredAgentTargetKey),
            }) : null);
        const { content, version } = preview.release;
        const outcome = await openSessionAuthoringSeed({
            seed: { ...NEW_BOT_SEED, sessionName: content.identity.name, ...(agentTarget ? { agentTarget } : {}),
                ...(content.firstTask?.trim() ? { prompt: content.firstTask } : {}),
                initialSessionFacts: { ...NEW_BOT_SEED.initialSessionFacts,
                    ...(content.identity.face ? { botFace: content.identity.face } : {}) } },
            botTemplate: { source: preview.source, version, ...(preview.revision ? { revision: preview.revision } : {}) },
            scope: binding.scope, signal: execution.getSignal(), isCurrent: execution.isCurrent,
            accountLifetime: binding,
            createDraftId: () => draftId,
        });
        if (outcome.kind === 'opened') onDraftOpened?.();
    }, [preview, source, onMakeOwn, onDraftOpened, execution.binding, execution.getSignal, execution.isCurrent]);
    const failure = reader.failed ? <BotTemplateOpenFailure testID="bot-template-recipient-load" refusal={reader.refusal} retry={reader.reload} /> : null;
    if (!preview) return failure ?? <SurfaceStateCard testID="bot-template-recipient-load" kind="loading" title={t('common.loading')} />;
    // One primary: beside the identity on wide layouts, pinned full width under the scroll on a phone.
    const makeOwnButton = onMakeOwn || canCreateBot
        ? <RoundButton testID="bot-template-make-own" title={t('botTemplates.makeOwnEllipsis')}
            disabled={!execution.ready || reader.failed} onPress={makeOwn} />
        : undefined;
    const bundled = preview.source.kind === 'plugin' && isBundledBotTemplateSource(preview.source);
    return <BotTemplatePageLayout testID="bot-template-recipient" content={preview.release.content}
        footer={phone ? makeOwnButton : undefined}
        header={<BotTemplateHeader identity={preview.release.content.identity} pet={preview.release.content.pet} version={preview.release.version}
            author={bundled ? t('botTemplates.fromHappier') : undefined}
            fromHappier={bundled}
            presentation={preview.presentation} descriptionPlacement="body"
            actions={phone ? undefined : makeOwnButton} />}
        notice={failure}>
        {({ sideBySide }) => <>
            <BotTemplateWhatItDoes description={preview.release.content.identity.description} />
            <BotTemplatePreview content={preview.release.content} summaryBeside={sideBySide}
                onDownloadFile={(skillKey, path) => { void download(skillKey, path); }} />
        </>}
    </BotTemplatePageLayout>;
}
