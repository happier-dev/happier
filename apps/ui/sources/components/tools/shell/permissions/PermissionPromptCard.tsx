import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { useHappierHitArea } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { Metadata } from '@happier-dev/session-core/state';
import { getSessionWorkContext, type PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { useSessionSelector } from '@/sync/store/hooks';

import { ApprovalPromptChrome } from '@/components/tools/shell/approvals/ApprovalPromptChrome';
import { NativePlanApprovalScope, useNativePlanAnsweredByCard } from '@/components/sessions/plans/NativePlanApprovalScope';
import { PermissionFooter } from '@/components/tools/shell/permissions/PermissionFooter';
import { ExitPlanPrompt } from '@/components/tools/renderers/workflow/ExitPlanToolView';
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';
import { buildPermissionToolCallRoute, canOpenPermissionToolCallRoute } from '@/utils/sessions/permissions/buildPermissionToolCallRoute';
import { t } from '@/text';
import { usePermissionPromptModel } from '@/components/tools/shell/permissions/presentation/usePermissionPromptModel';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readToolCallPurpose } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { formatPermissionRequestDisplayHeadline } from '@/components/tools/shell/permissions/presentation/permissionRequestDisplaySummary';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ActionApprovalFieldsCard } from '@/components/approvals/ActionApprovalFieldsCard';
import { McpToolDecisionBadges } from '@/components/settings/mcpServers/tools/McpToolDecisionBadges';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { InlineDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { useSetting } from '@/sync/domains/state/storage';
import { resolveToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';
import { LazyToolInlineBody } from '@/components/tools/shell/views/LazyToolInlineBody';
import { CommandViewPresentationProvider } from '@/components/sessions/transcript/CommandView';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import {
    resolveToolViewDetailLevelDefaultForChromeMode,
    type ToolViewDetailLevelSetting,
} from '@/components/tools/normalization/policy/resolveToolViewDetailDefaultsForChromeMode';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2';
import { isShellToolNameAlias } from '@happier-dev/protocol/tools/v2/aliases';
import { Icon } from '@/components/ui/icons/Icon';
import type { PromptResponseOrigin } from './executionRunPromptResponseTarget';
import { isAnswerKeptForRequest, type TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';

const PROMPT_CARD_ICON_SIZE = 18;

export const PermissionPromptCard = React.memo(function PermissionPromptCard(props: PromptResponseOrigin & {
    request: PendingPermissionRequest;
    location: PermissionToolCallMessageLocation | null;
    serverId?: string;
    metadata: Metadata | null;
    canApprovePermissions: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
    chrome?: 'card' | 'inline';
}) {
    const { theme } = useUnistyles();
    const transcriptSource = useSessionTranscriptSource();
    const viewButtonHitArea = useHappierHitArea({ restingStyle: () => null });

    const toolViewDetailLevelDefault = useSetting('toolViewDetailLevelDefault');
    const toolViewDetailLevelDefaultLocalControl = useSetting('toolViewDetailLevelDefaultLocalControl');
    const toolViewDetailLevelByToolName = useSetting('toolViewDetailLevelByToolName');

    // An MCP tool named by the catalog reads as that tool, with its server's default (P8 U8.5, lab xa A).
    const scopeResolution = useServerCredentialAccountScopeResolution(props.serverId ?? transcriptSource.serverId ?? undefined);
    const [nowMs] = React.useState(() => Date.now());
    const { model } = usePermissionPromptModel({ request: props.request, metadata: props.metadata, nowMs,
        scope: scopeResolution.kind === 'bound' ? scopeResolution.scope : null });
    const headerText = model.headerText;
    const inputPreview = model.inputPreview;
    const mcp = model.mcp ?? null;
    // What is asked ("Edit: src/billing/webhooks.ts", "Run: …"), from the one request-summary owner; a
    // request that only has the generic line keeps the tool's own title.
    const headline = React.useMemo(() => formatPermissionRequestDisplayHeadline({
        toolName: props.request.tool, toolInput: props.request.arguments, metadata: props.metadata }),
    [props.metadata, props.request.arguments, props.request.tool]);
    // A call that came without its own details: the Agent's words stand there as its words, never as the operation.
    const { agentWords, shellCommand } = React.useMemo(() => buildAgentRequestSemanticSummary({ kind: 'permission',
        toolName: props.request.tool, toolInput: props.request.arguments }), [props.request.arguments, props.request.tool]);
    const mcpFacts = React.useMemo(() => mcp ? { unrepresentable: null, rows: mcp.argumentFacts.map(fact => ({
        kind: 'value' as const, path: fact.key, title: fact.label, value: fact.value })) } : null, [mcp]);
    const mcpEffect = mcp?.badges.includes('destructive') ? 'destructive' as const : mcp?.badges.includes('read_only') ? 'read' as const : null;
    const openToolSettings = React.useCallback(() => {
        if (!mcp) return;
        navigateWithBlurOnWeb(() => { transcriptSource.navigate?.(mcpServerRoute(mcp.serverId)); });
    }, [mcp, transcriptSource]);

    const onViewTool = React.useCallback(() => {
        if (props.sessionId === undefined) return;
        const sessionId = props.sessionId;
        navigateWithBlurOnWeb(() => {
            transcriptSource.navigate?.(buildPermissionToolCallRoute({ sessionId, serverId: props.serverId, location: props.location }));
        });
    }, [props.location, props.sessionId, props.serverId, transcriptSource]);
    // A tool-call route is a Session transcript location; an Execution Run has none.
    const canOpenToolRoute = transcriptSource.navigate !== null && props.sessionId !== undefined && canOpenPermissionToolCallRoute(props.location);

    const previewDetailLevel = React.useMemo(() => {
        const normalizedToolViewDetailLevelDefaultSetting: ToolViewDetailLevelSetting =
            toolViewDetailLevelDefault === 'default' ||
            toolViewDetailLevelDefault === 'title' ||
            toolViewDetailLevelDefault === 'compact' ||
            toolViewDetailLevelDefault === 'summary' ||
            toolViewDetailLevelDefault === 'full'
                ? toolViewDetailLevelDefault
                : 'default';
        const resolvedDetailLevelDefault = resolveToolViewDetailLevelDefaultForChromeMode({
            chromeMode: 'cards',
            setting: normalizedToolViewDetailLevelDefaultSetting,
        });

        return resolveToolViewDetailLevel({
            toolName: headerText.normalizedToolName,
            toolInput: model.tool.input,
            detailLevelDefault: resolvedDetailLevelDefault,
            detailLevelDefaultLocalControl: toolViewDetailLevelDefaultLocalControl,
            detailLevelByToolName: toolViewDetailLevelByToolName as any,
        });
    }, [
        headerText.normalizedToolName,
        model.tool.input,
        toolViewDetailLevelByToolName,
        toolViewDetailLevelDefault,
        toolViewDetailLevelDefaultLocalControl,
    ]);
    const inlineDetailLevel =
        isGenericSubAgentToolName(headerText.normalizedToolName) && previewDetailLevel === 'full'
            ? 'summary'
            : previewDetailLevel;
    const isPreviewVisible = inlineDetailLevel !== 'title' && inlineDetailLevel !== 'compact';
    // The whole command stands right below: the title says what it is for instead of repeating it (the transcript row's
    // own words for the call), or only that a command wants to run. With nothing below, the title is the command.
    const commandTitle = React.useMemo(() => {
        if (!shellCommand || !isShellToolNameAlias(props.request.tool.trim()) || !(inputPreview || isPreviewVisible)) return null;
        const purpose = readToolCallPurpose(normalizeToolCallForRendering(model.tool).description, shellCommand);
        const text = formatPermissionRequestDisplayHeadline({ toolName: props.request.tool, toolInput: props.request.arguments,
            metadata: props.metadata, commandBelow: { purpose } });
        return text ? { text, lines: purpose ? 2 : 1 } : null;
    }, [inputPreview, isPreviewVisible, model.tool, props.metadata, props.request.arguments, props.request.tool, shellCommand]);

    // Who is asking and where ("Codex · nl2"), from the Work byline owner, so the card names its subject
    // on every width even when the command preview is hidden (lab mb B: "{Agent} wants to … on {machine}").
    const contextServerId = props.serverId ?? transcriptSource.serverId ?? null;
    const workContext = useSessionSelector(props.sessionId ?? '', contextServerId,
        session => session ? getSessionWorkContext(session, contextServerId) : null);
    const origin = props.request.nativeChoices?.origin;
    const subagentLabel = origin?.subagentLabel ?? (props.location?.kind === 'nested' ? props.location.subagentLabel : undefined);
    const fromSubagent = subagentLabel !== undefined
        || (origin !== undefined && (origin.subagentId !== undefined || origin.sessionId !== props.sessionId));
    const effectiveSubtitle = React.useMemo(() => {
        const subtitle = (() => {
            if (mcp) return mcp.serverTitle;
            const base = headerText.subtitle;
            if (!base) return null;
            if (!isPreviewVisible) return base;
            const normalizedLower = headerText.normalizedToolName.trim().toLowerCase();
            const isShellTool = normalizedLower === 'bash' || normalizedLower === 'execute' || normalizedLower === 'shell' || normalizedLower === 'codexbash';
            // The question card's own body already leads with the question and its header.
            const isQuestionTool = normalizedLower === 'askuserquestion';
            return isShellTool || isQuestionTool ? null : base;
        })();
        // A subagent's request names the subagent first (lab mb B `mbAppr:child`).
        if (!fromSubagent) return [workContext, subtitle].filter(Boolean).join(' · ') || null;
        return t('capabilities.session.toolAsk.fromSubagent', { subtitle: subtitle ?? '', subagent: subagentLabel }).replace(/\s*·\s*$/, '');
    }, [fromSubagent, subagentLabel, mcp?.serverTitle, headerText.normalizedToolName, headerText.subtitle, isPreviewVisible, workContext]);
    // The viewer's availability is the caller-specific projection on the pending request, never re-decided here.
    const nativeChoiceAvailability = props.request.nativeChoiceAvailability;
    const permissionOwnerLabel = props.request.permissionOwnerLabel;
    const footerPermission = React.useMemo(() => nativeChoiceAvailability || permissionOwnerLabel
        ? { ...model.tool.permission, ...(nativeChoiceAvailability ? { nativeChoiceAvailability } : {}),
            ...(permissionOwnerLabel ? { permissionOwnerLabel } : {}) } : model.tool.permission,
    [model.tool.permission, nativeChoiceAvailability, permissionOwnerLabel]);

    const [headerActions, setHeaderActions] = React.useState<React.ReactNode | null>(null);
    const chrome = props.chrome ?? 'card';
    const answerWaits = Boolean(transcriptSource.useWaitingAnswer?.(props.executionRun === undefined && footerPermission
        ? { id: footerPermission.id, turnId: footerPermission.turnId } : null));
    const sourceInteraction = transcriptSource.useInteraction();
    transcriptSource.useWaitingAnswersRead?.(props.executionRun === undefined && isAnswerKeptForRequest(sourceInteraction, props.request));

    if (props.disabledReason === 'inactive' && !answerWaits) {
        return null;
    }

    const interaction = {
        canSendMessages: false,
        canApprovePermissions: props.canApprovePermissions,
        permissionDisabledReason: props.disabledReason,
    };
    // In the composer tray a command is one quiet row; the card gives it its own block. Both show all of it.
    const inlineBody = (
        <CommandViewPresentationProvider presentation={chrome === 'inline' ? 'line' : 'block'}>
        <LazyToolInlineBody
            mode="timeline"
            tool={model.tool}
            normalizedToolName={headerText.normalizedToolName}
            metadata={props.metadata}
            messages={[]}
            sessionId={props.sessionId}
            serverId={props.serverId}
            interaction={interaction}
            detailLevel={inlineDetailLevel === 'full' ? 'full' : 'summary'}
            sectionSpacing="compact"
            setHeaderActions={setHeaderActions}
        />
        </CommandViewPresentationProvider>
    );

    const viewTool = canOpenToolRoute ? (
        <Pressable
            testID="permission-prompt-view-tool"
            onPress={onViewTool}
            hitSlop={viewButtonHitArea.hitSlop}
            onLayout={viewButtonHitArea.onLayout}
            accessibilityRole="button"
            accessibilityLabel={t('toolView.open')}
            style={({ pressed }) => [
                styles.viewButton,
                pressed && styles.viewButtonPressed,
            ]}
        >
            {viewButtonHitArea.frame}
            <Icon name="arrow-square-out" size={PROMPT_CARD_ICON_SIZE} color={theme.colors.text.secondary} />
        </Pressable>
    ) : null;
    const title = headline ?? (mcp ? mcp.title : headerText.title);
    const request = (
        <View role="group" accessibilityLabel={title}>
        <ApprovalPromptChrome
            testID="permission-prompt-card"
            // An agent's ask the person did not start: the shared needs-you edge, for whoever can answer it.
            tone={props.canApprovePermissions && !answerWaits ? 'attention' : 'neutral'}
            title={commandTitle?.text ?? title}
            titleNumberOfLines={commandTitle?.lines}
            subtitle={effectiveSubtitle}
            icon="lock"
            chrome={chrome}
            bodyBottomInset={0}
            headerAccessory={(
                <>
                    {mcpEffect ? <McpToolDecisionBadges effect={mcpEffect} testID="permission-prompt-mcp-badge" /> : null}
                    {headerActions && !mcp ? <View style={styles.headerActions}>{headerActions}</View> : null}
                    {inputPreview ? null : viewTool}
                </>
            )}
            footer={(
                <PermissionFooter
                    {...(props.executionRun === undefined
                        ? { sessionId: props.sessionId }
                        : { executionRun: props.executionRun })}
                    embedded={true}
                    alignFirstButtonToStart={true}
                    permission={footerPermission}
                    serverId={props.serverId}
                    toolName={props.request.tool}
                    toolInput={props.request.arguments}
                    metadata={props.metadata || null}
                    canApprovePermissions={props.canApprovePermissions}
                    disabledReason={props.disabledReason}
                />
            )}
        >
            {props.request.promptDescription ? (
                <Text variant="meta" selectable style={styles.requestText}>{props.request.promptDescription}</Text>
            ) : null}
            {inputPreview ? (
                <View style={styles.mcpBody}>
                    {/* The comparison of both versions names what changes; the start and end of its input would not. */}
                    {headerText.normalizedToolName === 'Edit' ? inlineBody : <>
                        <Text variant="meta">{t('capabilities.session.toolAsk.shortenedInput', { size: inputPreview.originalBytes })}</Text>
                        <CodeBlockView
                            code={`${inputPreview.head}\n${t('capabilities.session.toolAsk.omittedInput', { size: inputPreview.omittedBytes })}\n${inputPreview.tail}`}
                            wrap
                            showHeaderRow={false}
                            showCopyButton={false}
                        />
                    </>}
                    <InlineDetailsDisclosure
                        key={props.request.id}
                        testID="permission-prompt-open-full-input"
                        title={t('capabilities.session.toolAsk.openFullInput')}
                    >
                        <CodeBlockView code={inputPreview.fullInput} wrap showCopyButton />
                    </InlineDetailsDisclosure>
                </View>
            ) : mcp && mcpFacts ? (
                <View style={styles.mcpBody}>
                    {mcpFacts.rows.length > 0 ? <ActionApprovalFieldsCard presentation={mcpFacts} serverId={props.serverId ?? transcriptSource.serverId ?? null} /> : null}
                    {mcp.serverDefault ? (
                        <View style={styles.mcpDefault}>
                            <Icon name="shield-check" size={14} color={theme.colors.text.secondary} />
                            <Text variant="meta" style={styles.mcpDefaultText} numberOfLines={1}>
                                {`${mcp.serverTitle}: ${t(mcp.serverDefault === 'ask' ? 'capabilities.mcp.tools.defaultAsk'
                                    : mcp.serverDefault === 'allow_read_only' ? 'capabilities.mcp.tools.defaultReadOnly' : 'capabilities.mcp.tools.defaultAll')}`}
                            </Text>
                            {transcriptSource.navigate ? <TextLinkButton testID="permission-prompt-tool-settings" size="meta" tone="strong"
                                label={t('capabilities.session.toolAsk.toolSettings')} onPress={openToolSettings} /> : null}
                        </View>
                    ) : null}
                </View>
            ) : agentWords ? (
                <Text variant="meta" testID="permission-prompt-agent-words" selectable style={styles.requestText}>
                    {t('tools.common.permissionSummary.agentSays', { words: agentWords })}
                </Text>
            ) : isPreviewVisible ? (
                inlineBody
            ) : null}
        </ApprovalPromptChrome>
        </View>
    );
    return (
        <NativePlanApprovalScope toolName={props.request.tool} input={props.request.arguments} answersWithCard
            request={props.executionRun === undefined ? { ...props.request, status: 'pending' } : null}>
            <PlanOrRequest requestId={props.request.id}
                runPlan={props.executionRun !== undefined && headerText.normalizedToolName === 'ExitPlanMode'} request={request} plan={() => (
                <ExitPlanPrompt
                    tool={{ ...model.tool, permission: footerPermission }}
                    metadata={props.metadata}
                    messages={[]}
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    interaction={interaction}
                    executionRun={props.executionRun}
                    renderFrame={(body, footer, headerAction) => (
                        <ApprovalPromptChrome
                            testID="permission-prompt-card"
                            tone={props.canApprovePermissions && !answerWaits ? 'attention' : 'neutral'}
                            title={t('session.planOutput.title')}
                            subtitle={effectiveSubtitle}
                            icon="list-checks"
                            chrome={chrome}
                            headerAccessory={<>{headerAction}{viewTool}</>}
                            footer={footer}
                        >
                            {body}
                        </ApprovalPromptChrome>
                    )}
                />
            )} />
        </NativePlanApprovalScope>
    );
});

/** A plan is asked with its own card; every other request with its facts and permission row. */
function PlanOrRequest(props: Readonly<{ requestId: string; runPlan: boolean; request: React.ReactElement; plan: () => React.ReactElement }>) {
    const sessionPlan = useNativePlanAnsweredByCard(props.requestId);
    return props.runPlan || sessionPlan ? props.plan() : props.request;
}

const styles = StyleSheet.create((theme) => ({
    viewButton: {
        padding: theme.space.s6,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    viewButtonPressed: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    requestText: {
        color: theme.colors.text.secondary,
        marginBottom: theme.space.s8,
    },
    mcpBody: {
        gap: theme.space.s8,
    },
    mcpDefault: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    mcpDefaultText: {
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
}));
