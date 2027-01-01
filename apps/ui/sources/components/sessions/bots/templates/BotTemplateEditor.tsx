import * as React from 'react';
import { readRoleInlineInstructionsV1, replaceRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';
import { BotTemplateActionOutputSchemasV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectBotTemplateContentV1, projectBotTemplateFaceV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { NewBotDraftFace } from '@/components/sessions/bots/NewBotDraftHeader';
import type { BotFaceChangeHandler, BotFacePickerStatus } from '@/components/sessions/bots/BotFacePicker';
import { PAGE_HEADER_MARK_SLOT_SIZE_PX } from '@/components/ui/layout/PageHeaderMarkSlot';
import { BotTemplateFace, botTemplateFaceSeed } from './BotTemplateFace';
import { BotTemplateHeader } from './BotTemplateHeader';
import { BotTemplateDisclosure, BotTemplatePreview } from './BotTemplatePreview';
import { BotTemplatePinnedFooter, BotTemplateWhatYouGet } from './BotTemplatePageLayout';
import { PageAsideColumns } from '@/components/ui/layout/PageAsideColumns';
import { useDeviceType } from '@/utils/platform/responsive';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { BotTemplatePublishButton } from './BotTemplatePublishButton';
import { useBotTemplateEditor, useBotTemplateEditorValue, useBotTemplateInstructionDifferences } from './useBotTemplateEditor';
import type { BotTemplateEditorBuffer, BotTemplateSave } from './botTemplateEditorBuffer';
import { buildBotTemplateEditorRoute } from './botTemplateEditorDestination';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { transcriptToolCallsOptionsWithDefault } from '@/components/sessions/transcript/toolCalls/transcriptToolCallsOptions';
import { Item } from '@/components/ui/lists/Item';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { Text } from '@/components/ui/text/Text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { Typography } from '@/constants/Typography';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import { readUiBotTemplateAuthorDraft, readUiBotTemplatePet } from '@/sync/ops/actions/botTemplateActionDeps';
import { BotTemplateMemorySection, BotTemplateSkillsSection } from './BotTemplateCandidateSections';
import { BotTemplateNeedsSection } from './BotTemplateNeedsSection';
import { BotTemplateAgentSection } from './BotTemplateAgentSection';
import { requestBotTemplateDraft } from './botTemplateDraftActions';
import { describeBotTemplateOpenRefusal } from './botTemplateOpenRefusal';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { showBotTemplateDraftCopy } from './botTemplateDraftDestination';
import { useDeleteBotTemplateDraft } from './useDeleteBotTemplate';
import { useBotTemplateReleasedHeader, type BotTemplateReleasedHeader } from './useBotTemplateFollowOffer';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { storage } from '@/sync/domains/state/storageStore';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, minHeight: 0 },
    field: { ...Typography.variant('body'), color: theme.colors.text.primary },
    footer: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12, gap: theme.space.s8 },
    saveState: { flex: 1, minWidth: 0 },
    saveText: { color: theme.colors.text.secondary },
}));

export function BotTemplateEditor(props: Readonly<{ artifactId: string; serverId: string; sourceSessionId?: string; presentation?: 'pane' | 'page' }>) {
    const editor = useBotTemplateEditor(props.artifactId, props.serverId);
    const createTemplate = props.sourceSessionId && editor.errorCode === 'artifact_not_found'
        ? { label: t('botTemplates.createTemplate'), onPress: async () => {
            // Read at the press: the editor holds only the source Session's id, never a live subscription to it.
            const session = selectHomeQualifiedSession(storage.getState(), props.sourceSessionId!, props.serverId, getActiveServerSnapshot().serverId);
            const result = session ? await requestBotTemplateDraft(editor.execute, session, props.serverId) : null;
            if (!result?.ok) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(result, t('botTemplates.unavailable'), { closedCodesOnly: true }));
        } } : null;
    // Retrying can't open it: the person reads what this Account needs instead.
    if (editor.needsEncryption) return <SurfaceStateCard testID="bot-template-load" kind="unavailable" iconName="lock"
        title={t('botTemplates.unavailable')} reason={describeBotTemplateOpenRefusal('plain_account')} />;
    if (!editor.buffer || !editor.scope) return <SurfaceStateCard testID="bot-template-load" kind={editor.failed ? 'error' : 'loading'}
        title={editor.errorCode === 'update_required' ? t('connect.updateRequiredTitle')
            : editor.failed ? t('botTemplates.unavailable') : t('common.loading')}
        action={createTemplate ?? (editor.failed ? { label: t('common.retry'), onPress: editor.retry } : undefined)} />;
    return <BotTemplateEditorBody {...props} buffer={editor.buffer} scope={editor.scope} save={editor.save} execute={editor.execute} />;
}

export type BotTemplateEditorBodyProps = Readonly<{ artifactId: string; serverId: string; presentation?: 'pane' | 'page'; buffer: BotTemplateEditorBuffer;
    scope: ServerAccountScope; save: BotTemplateSave; execute: ReturnType<typeof useBotTemplateEditor>['execute'] }>;

type LoadedProps = BotTemplateEditorBodyProps;
/** The loaded editor plus the version its draft last shared, read once for the header, footer and Give a copy. */
type BodyProps = LoadedProps & Readonly<{ released: BotTemplateReleasedHeader | null }>;

/** The loaded editor; the dev specimen renders it with seed data. */
export function BotTemplateEditorBody(props: LoadedProps) {
    const team = useBotTemplateEditorValue(props.buffer, state => state.team);
    if (team && !team.canEdit) return <TeamBotTemplatePreview {...props} team={team} />;
    return <EditableBotTemplateBody {...props} />;
}

function EditableBotTemplateBody(props: LoadedProps) {
    const released = useReleasedTemplate(props);
    return props.presentation === 'page' ? <EditorPageBack {...props}><EditorBody {...props} released={released} /></EditorPageBack>
        : <EditorBody {...props} released={released} />;
}

/** A phone reaches the full page with no tab bar route back; its header carries Back, and a direct load returns to the Bot. */
function EditorPageBack(props: LoadedProps & Readonly<{ children: React.ReactNode }>) {
    const source = useBotTemplateEditorValue(props.buffer, state => state.draft.sourceSessionRef);
    const inheritedBack = useNavigationBackControl();
    const phoneBack = usePhoneDestinationBack('bot-template-editor:back',
        buildScopedSessionRouteHref({ sessionId: source.sessionId, serverId: source.serverId }));
    return <NavigationBackChromeProvider control={phoneBack ?? inheritedBack}>{props.children}</NavigationBackChromeProvider>;
}

function EditorBody(props: BodyProps) {
    const compact = useDeviceType() === 'phone';
    const team = useBotTemplateEditorValue(props.buffer, state => state.team);
    const renderBody = (controls: React.ReactNode, action: React.ReactNode) => <View style={styles.root} testID="bot-template-editor">
            <EditorLeaveGuard buffer={props.buffer} save={props.save} />
            <ItemList keyboardAware {...(props.presentation === 'page' ? { pageColumn: 'wide' as const } : {})}>
                <EditorIdentity {...props} />
                {props.presentation === 'page'
                    // The full page sets the sections beside what the recipient gets (lab r2 make-page); the pane stays one column.
                    ? <PageAsideColumns compact={compact} aside={<AuthorAside buffer={props.buffer} />}>
                        <EditorSections {...props} />
                        {controls}
                    </PageAsideColumns>
                    : <><EditorSections {...props} />{controls}</>}
            </ItemList>
            {props.presentation === 'page'
                ? <BotTemplatePinnedFooter column="wide" note={<SaveState {...props} />}>{team ? null : <BotTemplatePublishButton {...props} />}{action}</BotTemplatePinnedFooter>
                : <KeyboardStickyFooter style={styles.footer}><View style={styles.saveState}><SaveState {...props} /></View>{team ? null : <BotTemplatePublishButton {...props} />}{action}</KeyboardStickyFooter>}
        </View>;
    return team ? renderBody(null, null) : <ReleaseControls {...props}>{renderBody}</ReleaseControls>;
}

function useBotTemplateCopy(props: Pick<LoadedProps, 'artifactId' | 'scope' | 'serverId'>) {
    const router = useRouter();
    const execution = useMountedActionExecution(props.scope);
    return () => {
        if (!execution.isCurrent()) return;
        showBotTemplateDraftCopy(props.scope, async () => {
            const { draft } = await readUiBotTemplateAuthorDraft({ serverId: props.serverId, artifactId: props.artifactId,
                expectedAccountId: props.scope.accountId, allowTeamView: true }, execution.getSignal());
            return draft;
        }, address => router.pushRetainingCurrent(buildBotTemplateEditorRoute(address) as never), execution.isCurrent);
    };
}

function TeamBotTemplatePreview(props: LoadedProps & Readonly<{
    team: NonNullable<ReturnType<BotTemplateEditorBuffer['getSnapshot']>['team']>;
}>) {
    const draft = useBotTemplateEditorValue(props.buffer, state => state.draft);
    const content = React.useMemo(() => projectBotTemplateContentV1(draft), [draft]);
    const copy = useBotTemplateCopy(props);
    return <ItemList testID="bot-template-team-preview" pageColumn="wide">
        <BotTemplateHeader identity={content.identity} pet={content.pet} author={props.team.name ?? undefined}
            version="1.0.0" sharing={t('botTemplates.draftKind')}
            actions={<RoundButton title={t('artifacts.browser.actions.copyTo')} testID="bot-template-editor:copy-to"
                onPress={copy} />} />
        <ItemGroup><Item title={t('crews.viewOnly')} mode="info" /></ItemGroup>
        <BotTemplatePreview content={content} showNeeds />
    </ItemList>;
}

function EditorLeaveGuard({ buffer, save }: Pick<LoadedProps, 'buffer' | 'save'>) {
    const status = useBotTemplateEditorValue(buffer, state => state.status);
    const navigation = useNavigation();
    const isDirty = status !== 'saved';
    const isDirtyRef = React.useRef(isDirty);
    isDirtyRef.current = isDirty;
    const requestDecision = React.useCallback(() => promptUnsavedChangesAlert(
        (title, message, buttons) => Modal.alert(title, message, buttons), {
            title: t('botTemplates.unsaved'), message: t('botTemplates.leavePrompt'),
            discardText: t('botTemplates.leaveKept'), saveText: t('common.save'), keepEditingText: t('common.keepEditing'),
        }), []);
    const onSave = React.useCallback(async () => {
        await buffer.commit(save);
        return buffer.getSnapshot().status === 'saved';
    }, [buffer, save]);
    const onContinue = React.useCallback((action: unknown) => {
        const dispatch = (navigation as Readonly<{ dispatch?: (action: unknown) => void }>).dispatch;
        if (action && dispatch) dispatch(action);
    }, [navigation]);
    useUnsavedChangesBeforeRemoveGuard({ isDirty, isDirtyRef, requestDecision, onSave, onContinue,
        tag: 'BotTemplateEditor.beforeRemove' });
    return null;
}

function EditorSections(props: LoadedProps) {
    return <>
        <BotTemplateAgentSection buffer={props.buffer} save={props.save} execute={props.execute}
            instructions={<TemplateField buffer={props.buffer} save={props.save} execute={props.execute} field="instructions" />}>
            <BotTemplateSkillsSection buffer={props.buffer} save={props.save} scope={props.scope} />
            <BotTemplateToolCalls buffer={props.buffer} save={props.save} />
        </BotTemplateAgentSection>
        <BotTemplateMemorySection buffer={props.buffer} save={props.save} />
        <BotTemplateNeedsSection buffer={props.buffer} save={props.save} scope={props.scope} />
        <TemplateField buffer={props.buffer} save={props.save} field="firstTask" />
    </>;
}

function BotTemplateToolCalls({ buffer, save }: Pick<LoadedProps, 'buffer' | 'save'>) {
    const toolCalls = useBotTemplateEditorValue(buffer, (state) => state.draft.content.startsAs.preset.toolCalls);
    return <SegmentedChoiceItem
        title={t('session.toolCallActions.title')}
        options={transcriptToolCallsOptionsWithDefault()}
        value={toolCalls ?? 'default'}
        onChange={(choice) => {
            buffer.edit((draft) => ({ ...draft, content: {
                ...draft.content, startsAs: { ...draft.content.startsAs,
                    preset: { ...draft.content.startsAs.preset, toolCalls: choice === 'default' ? undefined : choice },
                },
            } }));
            void buffer.commit(save);
        }}
    />;
}

/** The recipient's summary of this draft, said once beside the sections it summarises. */
function AuthorAside({ buffer }: Readonly<{ buffer: BotTemplateEditorBuffer }>) {
    const draft = useBotTemplateEditorValue(buffer, state => state.draft);
    const content = React.useMemo(() => projectBotTemplateContentV1(draft), [draft]);
    return <BotTemplateWhatYouGet content={content} />;
}

/** The template's face is its own control, as on the New bot draft: press it to choose another. */
function EditorFace({ buffer, save, serverId }: Pick<LoadedProps, 'buffer' | 'save' | 'serverId'>) {
    const identity = useBotTemplateEditorValue(buffer, state => state.draft.content.identity);
    const pet = useBotTemplateEditorValue(buffer, state => state.draft.content.pet);
    const [status, setStatus] = React.useState<BotFacePickerStatus>('idle');
    const choice = React.useRef(0);
    const change: BotFaceChangeHandler = async (next, travellingPet) => {
        const current = ++choice.current;
        let travels = travellingPet;
        if (next?.pet?.kind === 'accountPet') {
            // Only this Account can read its own pet, so the template takes the pet itself along, as its first draft does.
            setStatus('saving');
            const read = await readUiBotTemplatePet(serverId, next.pet.accountPetId).catch(() => null);
            if (current !== choice.current) return;
            if (!read?.ok) { setStatus('failed'); return; }
            travels = read.pet;
        }
        setStatus('idle');
        buffer.edit(draft => ({ ...draft, content: { ...draft.content, pet: travels,
            identity: { ...draft.content.identity, face: next ? projectBotTemplateFaceV1(next) : undefined } } }));
        void buffer.commit(save);
    };
    return <NewBotDraftFace face={identity.face ?? null} seed={botTemplateFaceSeed(identity)} travellingPet={pet} status={status} onFaceChange={change}>
        <BotTemplateFace identity={identity} pet={pet} size={PAGE_HEADER_MARK_SLOT_SIZE_PX.page} />
    </NewBotDraftFace>;
}

const FIRST_TEMPLATE_VERSION = '1.0.0';

function EditorIdentity(props: BodyProps) {
    const identity = useBotTemplateEditorValue(props.buffer, state => state.draft.content.identity);
    const version = useBotTemplateEditorValue(props.buffer, state => state.releaseOptions.version);
    const released = props.released;
    const source = useBotTemplateEditorValue(props.buffer, state => state.draft.sourceSessionRef);
    const profile = useShareViewerProfile(props.scope);
    const author = presentSharePrincipal({ ref: { kind: 'account', accountId: props.scope.accountId }, profile,
        viewerAccountId: props.scope.accountId }).displayName;
    const router = useRouter();
    const copy = useBotTemplateCopy(props);
    const team = useBotTemplateEditorValue(props.buffer, state => state.team);
    const remove = useDeleteBotTemplateDraft((team ? team.canDelete : getArtifactKindPolicyV1(BOT_TEMPLATE_ARTIFACT_KIND_V1).ownerDeleteAllowed)
        ? { serverId: props.serverId, artifactId: props.artifactId, sessionId: source.sessionId } : null, props.presentation === 'page' ? source : undefined);
    const edit = (key: 'name' | 'description', value: string) => props.buffer.edit(draft => ({ ...draft,
        content: { ...draft.content, identity: { ...draft.content.identity, [key]: value } } }));
    // Once a version is shared, the header names that version and says so; until then it is the private draft.
    return <BotTemplateHeader identity={identity} leading={<EditorFace {...props} />} author={team ? team.name ?? undefined : author} version={released?.version ?? version ?? FIRST_TEMPLATE_VERSION}
        sharing={t(team ? 'botTemplates.draftKind' : released ? 'botTemplates.shared' : 'botTemplates.privateDraft')}
        titleEditor={{ value: identity.name, placeholder: t('common.name'), accessibilityLabel: t('common.name'),
            onChangeText: value => edit('name', value), onCommit: () => { void props.buffer.commit(props.save); }, testID: 'bot-template-name' }}
        descriptionEditor={{ value: identity.description, placeholder: t('botTemplates.descriptionPlaceholder'), accessibilityLabel: t('botTemplates.description'),
            onChangeText: value => edit('description', value), onCommit: () => { void props.buffer.commit(props.save); }, testID: 'bot-template-description' }}
        actions={<>
            {props.presentation === 'pane' ? <IconButton testID="bot-template-expand" variant="plain" iconName="arrows-out"
                accessibilityLabel={t('common.expand')} tooltip={t('common.expand')} tooltipPlacement="bottom"
                onPress={() => router.pushRetainingCurrent(buildBotTemplateEditorRoute({ draftArtifactId: props.artifactId,
                    sourceSessionRef: props.buffer.getSnapshot().draft.sourceSessionRef, presentation: 'page' }) as never)} /> : null}
            <ItemRowActions title={t('common.moreActions')} overflowOnly overflowTriggerTestID="bot-template-editor:more"
                overflowTriggerAccessibilityLabel={t('common.moreActions')}
                actions={[{ id: 'bot-template-editor:copy-to', title: t('artifacts.browser.actions.copyTo'), icon: 'copy', onPress: copy },
                    ...(remove ? [{ id: 'bot-template-editor:delete', title: t('botTemplates.deleteTemplateEllipsis'), icon: 'trash' as const,
                        destructive: true, onPress: () => { void remove(); } }] : [])]} />
        </>} />;
}

function TemplateField(props: Readonly<{ buffer: BotTemplateEditorBuffer; save: BotTemplateSave }> & (
    | Readonly<{ field: 'instructions'; execute: LoadedProps['execute'] }>
    | Readonly<{ field: 'firstTask'; execute?: never }>
)) {
    const value = useBotTemplateEditorValue(props.buffer, state => props.field === 'instructions'
        ? readRoleInlineInstructionsV1(state.draft.content.startsAs.role.instructions) : state.draft.content.firstTask ?? '');
    const differenceCount = useBotTemplateInstructionDifferences(props.buffer, props.execute, value);
    const label = t(props.field === 'instructions' ? 'botTemplates.instructions' : 'botTemplates.firstTask');
    const field = <SectionContentRow><InlineTextField multiline style={styles.field} editor={{ value,
        placeholder: label, accessibilityLabel: label, testID: `bot-template-${props.field}`,
        onChangeText: text => props.buffer.edit(draft => ({ ...draft, content: { ...draft.content,
            ...(props.field === 'instructions' ? { startsAs: { ...draft.content.startsAs,
                role: { ...draft.content.startsAs.role,
                    instructions: replaceRoleInlineInstructionsV1(draft.content.startsAs.role.instructions, text) },
            } } : { firstTask: text }) } })),
        onCommit: () => { void props.buffer.commit(props.save); } }} /></SectionContentRow>;
    return props.field === 'instructions'
        // A row of the Starts as group: the copy's instructions open in place under its Role.
        ? <BotTemplateDisclosure testID="bot-template-instructions-disclosure" title={label}
            detail={joinHappierFacts(t('botTemplates.generalCopyDetail'),
                differenceCount ? t('botTemplates.instructionLinesDiffer', { count: differenceCount }) : undefined)}>
            {field}
        </BotTemplateDisclosure>
        : <ItemGroup title={label}>{field}</ItemGroup>;
}

/** The version this draft last shared, from its release's header; null while nothing has been shared. */
function useReleasedTemplate(props: Pick<LoadedProps, 'buffer' | 'serverId'>) {
    const releaseArtifactId = useBotTemplateEditorValue(props.buffer, state => state.draft.releaseArtifactId);
    const source = React.useMemo(() => ({ serverId: props.serverId, artifactId: releaseArtifactId }), [props.serverId, releaseArtifactId]);
    return useBotTemplateReleasedHeader(source);
}

function SaveState(props: BodyProps) {
    const status = useBotTemplateEditorValue(props.buffer, state => state.status);
    const released = props.released;
    const [reviewing, setReviewing] = React.useState(false);
    const review = async () => {
        setReviewing(true);
        try {
            const { draft: other, revision } = await readUiBotTemplateAuthorDraft({ serverId: props.serverId,
                artifactId: props.artifactId, expectedAccountId: props.scope.accountId });
            // Include every changed section in the other revision, even if the author starts editing it during review.
            const changedSections = joinHappierFacts(...Array.from(props.buffer.reviewRevision(other), key => t(key)));
            const reviewText = [changedSections, other.content.identity.name,
                readRoleInlineInstructionsV1(other.content.startsAs.role.instructions), other.content.firstTask]
                .filter(Boolean).join('\n\n');
            const useBase = await Modal.confirm(t('botTemplates.reviewOther'), reviewText,
                { confirmText: t('botTemplates.useOtherBase') });
            if (useBase) props.buffer.useRevision({ draft: other, revision });
        } catch { await Modal.alert(t('common.error'), t('botTemplates.unavailable')); }
        finally { setReviewing(false); }
    };
    return <>
        {status === 'conflict' ? <AttentionBanner testID="bot-template-conflict" title={t('botTemplates.conflict')} tone="warning"
            action={{ label: t('botTemplates.reviewOther'), onPress: () => { void review(); }, loading: reviewing }} />
            : status === 'failed' ? <AttentionBanner testID="bot-template-save-failed" title={t('botTemplates.saveFailed')} tone="danger"
                action={{ label: t('common.retry'), onPress: () => { void props.buffer.commit(props.save); } }} />
                : <Text variant="meta" style={styles.saveText} numberOfLines={2} accessibilityLiveRegion="polite" testID="bot-template-save-state">
                    {status === 'saving' ? t('botTemplates.saving') : status === 'unsaved' ? t('botTemplates.unsaved')
                        : released ? t('botTemplates.sharedSavedAsYouEdit', { version: released.version }) : t('botTemplates.savedAsYouEdit')}</Text>}
    </>;
}

function ReleaseControls(props: BodyProps & Readonly<{ children: (controls: React.ReactNode, action: React.ReactNode) => React.ReactNode }>) {
    const options = useBotTemplateEditorValue(props.buffer, state => state.releaseOptions);
    const { changelog } = options;
    const setVersion = (value: string) => props.buffer.editRelease({ ...props.buffer.getSnapshot().releaseOptions, version: value });
    const setChangelog = (value: string) => props.buffer.editRelease({ ...props.buffer.getSnapshot().releaseOptions, changelog: value });
    const [releasing, setReleasing] = React.useState(false);
    const [releasedHere, setReleasedHere] = React.useState<Pick<BotTemplateReleasedHeader, 'title' | 'version'> | null>(null);
    const released = props.released ?? releasedHere;
    const fallbackVersion = released?.version ?? FIRST_TEMPLATE_VERSION;
    const version = options.version ?? fallbackVersion;
    const sharePublished = (published: NonNullable<typeof released>, anchor?: ShareSheetAnchor) => {
        showDocumentShareSheet({ artifactId: props.buffer.getSnapshot().draft.releaseArtifactId, kind: 'bot_template.v1', scope: props.scope,
            ...(anchor ? { anchor } : {}),
            name: published.title, kindLabel: t('botTemplates.templateSection'), subtitle: `v${published.version}`,
            description: `${t('botTemplates.sharedSavedAsYouEdit', { version: published.version })} ${t('botTemplates.templateSectionDescription', { name: published.title })} ${t('botTemplates.notIncluded')}` });
    };
    const release = (anchor?: ShareSheetAnchor) => {
        if (releasing || !version.trim()) return;
        if (released?.version === version.trim()) {
            sharePublished(released, anchor);
            return;
        }
        const draft = props.buffer.getSnapshot().draft;
        showDocumentShareSheet({ artifactId: draft.releaseArtifactId, kind: 'bot_template.v1', scope: props.scope,
            ...(anchor ? { anchor } : {}),
            name: draft.content.identity.name, kindLabel: t('botTemplates.templateSection'), subtitle: `v${version.trim()}`,
            description: `${t('botTemplates.templateSectionDescription', { name: draft.content.identity.name })} ${t('botTemplates.notIncluded')}`,
            reviewedSelection: { onSubmit: async selection => {
                setReleasing(true);
                const releaseOptions = props.buffer.getSnapshot().releaseOptions;
                try {
                    await props.buffer.commit(props.save);
                    const state = props.buffer.getSnapshot();
                    if (state.status !== 'saved') throw new Error('template_draft_not_saved');
                    let shareUrl: string | undefined;
                    const result = await props.execute('template.release', { draftArtifactId: props.artifactId,
                        expectedRevision: state.revision, version: releaseOptions.version ?? fallbackVersion, changelog: releaseOptions.changelog,
                        share: { recipients: [...selection.recipients], ...(selection.signedInLink ? { signedInLink: true } : {}) } },
                        { confirmed: true, executorOptions: { onPublicLinkIssued: issued => { shareUrl = issued.url; } } });
                    if (!result.ok) throw createActionExecuteFailureError(result);
                    const published = BotTemplateActionOutputSchemasV1['template.release'].safeParse(result.result);
                    if (!published.success) throw new Error('template_release_failed');
                    setReleasedHere({ title: published.data.release.content.identity.name, version: published.data.release.version });
                    return { ...(shareUrl ? { shareUrl } : {}) };
                } finally { setReleasing(false); }
            } } });
    };
    return props.children(<ItemGroup title={t('botTemplates.giveCopy')}>
        <Item title={t('botTemplates.version')} rightElement={<InlineTextField style={styles.field} editor={{ value: version,
            placeholder: FIRST_TEMPLATE_VERSION, accessibilityLabel: t('botTemplates.version'), onChangeText: setVersion, testID: 'bot-template-version' }} />} />
        <Item title={t('botTemplates.notes')} accessoryLayout="stacked" rightElement={<InlineTextField multiline style={styles.field}
            editor={{ value: changelog, placeholder: t('botTemplates.notes'), accessibilityLabel: t('botTemplates.notes'), onChangeText: setChangelog }} />} />
        {released ? <Item title={t('shareSheet.documents.title')} subtitle={t('botTemplates.shared')}
            onPress={event => sharePublished(released, resolvePressTriggerAnchor(event))} /> : null}
    </ItemGroup>, <RoundButton size="normal" title={t('botTemplates.shareEllipsis')} loading={releasing}
            disabled={!version.trim() || releasing} onPress={event => release(resolvePressTriggerAnchor(event))} testID="bot-template-release" />
    );
}
