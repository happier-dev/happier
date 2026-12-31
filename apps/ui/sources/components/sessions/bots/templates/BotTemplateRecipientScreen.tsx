import * as React from 'react';
import { v5 as uuidv5 } from 'uuid';
import type { BotTemplateReleaseSourceV2, BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { BotTemplateExportFileResultV1Schema, type BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { decodeBase64 } from '@/encryption/base64';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { buildOwnWordsBotInstructions, NEW_BOT_SEED } from '@/components/sessions/bots/newBotDraft';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useBotTemplateTry } from './useBotTemplateTry';
import { readBotTemplateAgentTarget, useBotTemplateTryTarget } from './useBotTemplateTryTarget';
import { getSessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { readNewSessionDraftFromRepository, writeNewSessionBotTemplateToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import type { BotDraftNeed } from '../draft/botTemplateDraftModel';
import { navigateToSavedNewSessionDraft } from '@/components/sessions/drafts/newSessionDraftNavigation';
import { BotTemplateHeader } from './BotTemplateHeader';
import { isBundledBotTemplateSource } from '@happier-dev/plugins-bot-templates/catalog';
import { BotTemplatePreview, type BotTemplatePreviewProps } from './BotTemplatePreview';
import { BotTemplatePageLayout, BotTemplateWhatItDoes } from './BotTemplatePageLayout';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import { EMPTY_BOT_TEMPLATE_SETUP, useBotTemplateNeeds } from './useBotTemplateNeeds';
import { BotTemplateOpenFailure } from './BotTemplateOpenFailure';
import { useBotNewWorkEnabled } from '@/hooks/server/useFeatureDecision';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

function botTemplateDraftId(source: BotTemplateReleaseSourceV2, words?: string): string {
    return uuidv5(JSON.stringify(['happier.bot-template-draft.v1', source, ...(words === undefined ? [] : [words])]), uuidv5.URL);
}

const UpdateReview = React.lazy(() => import('./BotTemplateUpdateReview').then(module => ({ default: module.BotTemplateUpdateReview })));

type BotTemplateRecipientProps = Readonly<{
    source: BotTemplateReleaseSourceV2;
    serverId: string;
    sessionRef?: BotTemplateSourceSessionRefV1;
    /** The Bot's own draft is open: the window that showed the template can close. */
    onDraftOpened?: () => void;
    ownWords?: BotTemplateOwnWords;
}>;

/** The person's own words for the job this template does: they lead its page and start its Bot's first message and instructions. */
export type BotTemplateOwnWords = Readonly<{ words: string; name: string }>;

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
    return <Recipient key={JSON.stringify([home, props.source])} source={props.source} serverId={home} onDraftOpened={props.onDraftOpened} ownWords={props.ownWords} />;
}

function Recipient({ source, serverId, onDraftOpened, ownWords }: Pick<BotTemplateRecipientProps, 'source' | 'serverId' | 'onDraftOpened' | 'ownWords'>) {
    const reader = useBotTemplateRecipient(source, serverId);
    return <RecipientWithSetup key={JSON.stringify([reader.execution.binding?.scope, reader.execution.binding?.revision,
        reader.preview?.release.version, reader.preview?.revision])}
        reader={reader} source={source} serverId={serverId} onDraftOpened={onDraftOpened} ownWords={ownWords} />;
}

function RecipientWithSetup({ reader, ...props }: Pick<React.ComponentProps<typeof BotTemplateRecipientBody>,
    'reader' | 'source' | 'serverId' | 'onDraftOpened' | 'ownWords'>) {
    const [selections, setSelections] = React.useState(EMPTY_BOT_TEMPLATE_SETUP);
    const working = React.useState<string | null>(null);
    const presented = useLayoutPresentationActive();
    const { preview, execution } = reader;
    const content = preview?.release.content;
    const scope = presented && execution.ready ? execution.binding?.scope ?? null : null;
    const target = useBotTemplateTryTarget(content ? scope : null, content ?? null);
    const words = props.ownWords?.words;
    const draftId = React.useMemo(() => botTemplateDraftId(props.source, words), [props.source, words]);
    const releaseKey = preview ? JSON.stringify([preview.release.version, preview.revision]) : null;
    const draft = React.useMemo(() => scope && releaseKey ? {
        scope, address: { kind: 'newSession' as const, draftId }, releaseKey,
    } : null, [scope, draftId, releaseKey]);
    const tryIt = useBotTemplateTry({
        draft,
        templateKey: scope && preview ? JSON.stringify([scope, execution.binding?.revision, draftId, preview.source, preview.release.version, preview.revision]) : null,
        instructions: content ? readRoleInlineInstructionsV1(content.startsAs.role.instructions) : '',
        target,
        getSignal: execution.getSignal,
    });
    const { needs, repair } = useBotTemplateNeeds({ content, setup: selections, onChange: setSelections,
        execution: reader.execution, working });
    const software = React.useMemo(() => (content?.needs.software ?? []).map((need): BotDraftNeed => ({
        key: `software:${need.key}`, kind: 'software', name: need.name, purpose: need.purpose, requirement: need.requirement,
        state: 'unknown', canRepair: false,
    })), [content?.needs.software]);
    return <BotTemplateRecipientBody {...props} reader={reader} tryIt={tryIt}
        selections={selections.accounts.length || selections.mcpServers.length ? selections : undefined}
        setup={{ needs: [...software, ...needs], onRepair: key => { void repair(key); } }} />;
}

function mergeByNeedKey<T extends { key: string }>(existing: readonly T[], chosen: readonly T[]): T[] {
    const byKey = new Map(existing.map(item => [item.key, item]));
    for (const item of chosen) byKey.set(item.key, item);
    return [...byKey.values()];
}

/** The previewed release; the dev specimen renders it with seed data. */
export function BotTemplateRecipientBody({ reader, source, serverId, onDraftOpened, onMakeOwn, setup, tryIt, selections, ownWords }: Readonly<{
    reader: ReturnType<typeof useBotTemplateRecipient>;
    source: BotTemplateReleaseSourceV2;
    serverId: string;
    onDraftOpened?: () => void;
    /** The dev specimen's own press, in place of opening a draft. */
    onMakeOwn?: () => void;
    setup?: BotTemplatePreviewProps['setup'];
    selections?: BotTemplateSetupSelectionsV1;
    tryIt?: BotTemplatePreviewProps['tryIt'];
    ownWords?: BotTemplateOwnWords;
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
        if (!binding || !execution.isCurrent()) return;
        const draftId = botTemplateDraftId(source, ownWords?.words);
        // Making it again returns to the Bot already begun, with the person's own edits; a sent draft is gone and starts fresh.
        if (getSessionDraftSnapshot(binding.scope, { kind: 'newSession', draftId })?.materialized) {
            if (selections) {
                const botTemplate = readNewSessionDraftFromRepository({ scope: binding.scope, draftId })?.botTemplate;
                if (botTemplate) {
                    const current = botTemplate.setup ?? EMPTY_BOT_TEMPLATE_SETUP;
                    writeNewSessionBotTemplateToRepository({ scope: binding.scope, draftId, botTemplate: {
                        ...botTemplate,
                        setup: { ...current, accounts: mergeByNeedKey(current.accounts, selections.accounts),
                            mcpServers: mergeByNeedKey(current.mcpServers, selections.mcpServers) },
                    } });
                }
            }
            if (await navigateToSavedNewSessionDraft(draftId, binding.scope, execution.isCurrent)) onDraftOpened?.();
            return;
        }
        const agentTarget = readBotTemplateAgentTarget(preview.release.content);
        const { content, version } = preview.release;
        const outcome = await openSessionAuthoringSeed({
            seed: { ...NEW_BOT_SEED, sessionName: ownWords?.name ?? content.identity.name, ...(agentTarget ? { agentTarget } : {}),
                ...(ownWords ? { prompt: ownWords.words } : content.firstTask?.trim() ? { prompt: content.firstTask } : {}),
                initialSessionFacts: { ...NEW_BOT_SEED.initialSessionFacts,
                    ...(content.identity.face ? { botFace: content.identity.face } : {}) } },
            botTemplate: { source: preview.source, version, ...(preview.revision ? { revision: preview.revision } : {}),
                ...(selections ? { setup: selections } : {}),
                ...(ownWords ? { instructions: buildOwnWordsBotInstructions(
                    ownWords.words, readRoleInlineInstructionsV1(content.startsAs.role.instructions),
                ) } : {}) },
            scope: binding.scope, signal: execution.getSignal(), isCurrent: execution.isCurrent,
            accountLifetime: binding,
            createDraftId: () => draftId,
        });
        if (outcome.kind === 'opened') onDraftOpened?.();
    }, [preview, source, onMakeOwn, onDraftOpened, execution.binding, execution.getSignal, execution.isCurrent, selections, ownWords]);
    const release = preview?.release.content;
    const content = React.useMemo(() => release && ownWords
        ? { ...release, identity: { ...release.identity, name: ownWords.name, description: ownWords.words } } : release, [release, ownWords]);
    const failure = reader.failed ? <BotTemplateOpenFailure testID="bot-template-recipient-load" refusal={reader.refusal} retry={reader.reload} /> : null;
    if (!preview || !content) return failure ?? <SurfaceStateCard testID="bot-template-recipient-load" kind="loading" title={t('common.loading')} />;
    // One primary: beside the identity on wide layouts, pinned full width under the scroll on a phone.
    const makeOwnButton = onMakeOwn || canCreateBot
        ? <RoundButton testID="bot-template-make-own" title={t('botTemplates.makeOwnEllipsis')}
            disabled={!execution.ready || reader.failed} onPress={makeOwn} />
        : undefined;
    const bundled = preview.source.kind === 'plugin' && isBundledBotTemplateSource(preview.source);
    return <BotTemplatePageLayout testID="bot-template-recipient" content={content}
        footer={phone ? makeOwnButton : undefined}
        header={<BotTemplateHeader identity={content.identity} pet={content.pet} version={preview.release.version}
            madeFromWordsLike={ownWords ? preview.release.content.identity.name : undefined}
            author={bundled ? t('botTemplates.fromHappier') : undefined}
            fromHappier={bundled}
            presentation={preview.presentation} descriptionPlacement="body"
            actions={phone ? undefined : makeOwnButton} />}
        notice={failure}>
        {({ sideBySide }) => <>
            <BotTemplateWhatItDoes description={content.identity.description} />
            <BotTemplatePreview content={content} summaryBeside={sideBySide} setup={setup} tryIt={tryIt}
                exampleNote={ownWords ? t('botTemplates.nothingRunYet') : undefined}
                onDownloadFile={(skillKey, path) => { void download(skillKey, path); }} />
        </>}
    </BotTemplatePageLayout>;
}
