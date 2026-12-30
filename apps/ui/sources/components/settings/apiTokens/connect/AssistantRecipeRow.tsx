import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SetupSteps, type SetupStep } from '@/components/ui/setupBlocks/SetupSteps';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import { isClipboardWriteCopied } from '@/utils/ui/clipboard';

import { assistantNativeSetup, cursorOAuthSetup, assistantTokenSetup, CHATGPT_CONNECT_URL, claudeConnectUrl, type AssistantRecipe } from './assistantRecipes';

const MARK_PX = 20;

/** The logo says which assistant the steps are for, nothing about a connection. */
function AssistantMark(props: Readonly<{ id: AssistantRecipe['id'] }>) {
    const { theme } = useUnistyles();
    switch (props.id) {
        case 'claude':
        case 'claudeCode':
            return <AgentIcon agentId="claude" size={MARK_PX} color={theme.colors.text.primary} />;
        case 'chatgpt':
            return <ConnectedServiceMark legacyServiceId={null} service={OPENAI_CONNECTED_ACCOUNT_SERVICE} size="title" />;
        case 'grokBot':
            return <AgentIcon agentId="grok" size={MARK_PX} color={theme.colors.text.primary} />;
        case 'cursor':
            return <AgentIcon agentId="cursor" size={MARK_PX} color={theme.colors.text.primary} />;
        case 'codex':
            return <AgentIcon agentId="codex" size={MARK_PX} color={theme.colors.text.primary} />;
        case 'other':
            return <Icon name="link" size={ICON_SIZE.md} color={theme.colors.text.secondary} />;
    }
}

function recipeSummary(recipe: AssistantRecipe): string {
    switch (recipe.id) {
        case 'claude': return t('connectAssistant.summary.claude');
        case 'chatgpt': return t('connectAssistant.summary.chatgpt');
        case 'grokBot': return t('connectAssistant.summary.grokBotOAuth');
        case 'cursor': return t('connectAssistant.summary.cursorOAuth');
        case 'codex':
        case 'claudeCode': return t('connectAssistant.summary.terminal', { app: recipe.name });
        case 'other': return t('connectAssistant.summary.other');
    }
}

/**
 * One assistant on the Connect page: how it connects in one line, and its numbered steps in place. The step's button is
 * bordered, because several recipes can be open and a page has one primary at most.
 */
export const AssistantRecipeRow = React.memo(function AssistantRecipeRow(props: Readonly<{
    recipe: AssistantRecipe;
    scope: ServerAccountScope | null;
    /** The Home's address; null while it isn't known, and every step that uses it waits. */
    address: string | null;
    /** This assistant calls from outside and the address can't be reached from there. */
    outOfReach: boolean;
    /** The address could not be read, so no assistant can be connected until a retry reads it. */
    unavailable?: boolean;
    showDivider?: boolean;
    onCreateToken: () => void;
}>) {
    const { recipe } = props;
    const [expanded, setExpanded] = React.useState(false);
    const testID = `connect-assistant.${recipe.id}`;
    return (
        <ExpandableItem
            testID={`${testID}.row`}
            expanded={expanded && !props.unavailable}
            onExpandedChange={setExpanded}
            showDivider={props.showDivider}
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    testID={testID}
                    disabled={props.unavailable}
                    icon={<AssistantMark id={recipe.id} />}
                    title={recipe.name ?? t('connectAssistant.otherName')}
                    subtitle={props.outOfReach ? t('connectAssistant.reach.needsPublic') : recipeSummary(recipe)}
                    subtitleLines={0}
                />
            )}
        >
            {expanded && !props.unavailable ? <AssistantRecipeSteps {...props} testID={testID} /> : null}
        </ExpandableItem>
    );
});

function AssistantRecipeSteps(props: React.ComponentProps<typeof AssistantRecipeRow> & Readonly<{ testID: string }>) {
    const { recipe, scope, address, testID } = props;
    const writeClipboard = useClipboardWriteResult(scope);
    const [tokenExpanded, setTokenExpanded] = React.useState(false);
    const unavailable = address === null || props.outOfReach;

    const open = (url: string) => openExternalUrlWithFeedback(url, scope
        ? { serverId: scope.serverId, expectedAccountId: scope.accountId } : undefined);
    const handoff = (title: string, run: (value: string) => Promise<void>) => (
        <RoundButton
            testID={`${testID}.handoff`}
            size="small"
            display="secondary"
            title={title}
            trailing={<HandoffGlyph />}
            disabled={unavailable}
            action={async () => { if (address !== null) await run(address); }}
        />
    );
    const copyThenOpen = async (value: string, url: string) => {
        const result = await writeClipboard(value);
        // The next page is where the address gets pasted: without the copy, opening it would strand the person there.
        if (isClipboardWriteCopied(result)) await open(url);
        else presentActionExecutionResult(result);
    };
    const createToken = (app: string): SetupStep => ({
        key: 'token',
        state: props.outOfReach ? 'upcoming' : 'current',
        title: t('connectAssistant.step.createToken'),
        detail: t('connectAssistant.step.createTokenBody', { app }),
        action: (
            <RoundButton testID={`${testID}.create-token`} size="small" display="secondary"
                title={t('settingsApiTokens.create.button')} disabled={props.outOfReach} onPress={props.onCreateToken} />
        ),
    });
    const approve = (app: string): SetupStep => ({
        key: 'approve',
        title: t('connectAssistant.step.approve'),
        detail: t('connectAssistant.step.approveBody', { app }),
    });

    const commandBlock = (code: string, language: string, segment: string) => (
        <CodeBlockView code={code} language={language} showHeaderRow={false} wrap
            showCopyButton={address !== null} scrollTestID={`${testID}.${segment}`} />
    );
    const offersToken = recipe.id === 'codex' || recipe.id === 'claudeCode' || recipe.id === 'cursor' || recipe.id === 'grokBot';
    const steps = ((): readonly SetupStep[] => {
        const first = unavailable ? 'upcoming' : 'current';
        switch (recipe.id) {
            case 'claude':
                return [
                    { key: 'open', state: first, title: t('connectAssistant.step.openClaude'), detail: t('connectAssistant.step.openClaudeBody'),
                        action: handoff(t('connectAssistant.step.openClaude'), value => open(claudeConnectUrl(value))) },
                    { key: 'add', title: t('connectAssistant.step.addClaude'), detail: t('connectAssistant.step.addClaudeBody') },
                    { key: 'try', title: t('connectAssistant.step.tryIt'), detail: t('connectAssistant.step.tryItBody') },
                ];
            case 'chatgpt':
                return [
                    { key: 'copy', state: first, title: t('connectAssistant.step.copyChatgpt'), detail: t('connectAssistant.step.copyChatgptBody'),
                        action: handoff(t('connectAssistant.step.copyAndOpen'), value => copyThenOpen(value, CHATGPT_CONNECT_URL)) },
                    { key: 'add', title: t('connectAssistant.step.addChatgpt'), detail: t('connectAssistant.step.addChatgptBody') },
                    approve(recipe.name),
                ];
            case 'grokBot':
                return [
                    { key: 'add', state: first, title: t('connectAssistant.step.addGrokBot'), detail: t('connectAssistant.step.addGrokBotOAuthBody') },
                    approve(recipe.name),
                ];
            case 'cursor':
                return [
                    { key: 'add', state: first, title: t('connectAssistant.step.addCursor'), detail: t('connectAssistant.step.addCursorOAuthBody'),
                        body: commandBlock(cursorOAuthSetup(address ?? '…'), 'json', 'setup') },
                    approve(recipe.name),
                ];
            case 'codex':
            case 'claudeCode': {
                const setup = assistantNativeSetup(recipe.id, address ?? '…');
                return [
                    { key: 'add', state: first, title: t('connectAssistant.step.addTerminal'),
                        detail: t('connectAssistant.step.addTerminalNativeBody', { app: recipe.name }),
                        body: commandBlock(setup.add, 'bash', 'setup') },
                    { key: 'login', title: t('connectAssistant.step.signInTerminal'),
                        detail: t('connectAssistant.step.signInTerminalBody'),
                        body: commandBlock(setup.login, 'bash', 'login') },
                ];
            }
            case 'other':
                return [{
                    key: 'paste', state: first, title: t('connectAssistant.step.pasteAddress'), detail: t('connectAssistant.step.pasteAddressBody'),
                    action: <RoundButton testID={`${testID}.create-token`} size="small" display="secondary"
                        title={t('settingsApiTokens.create.button')} onPress={props.onCreateToken} />,
                }];
        }
    })();

    const tokenSteps = offersToken && tokenExpanded ? (() => {
        const token = createToken(recipe.name);
        if (recipe.id === 'grokBot') return [token, {
            key: 'bearer', title: t('connectAssistant.step.addGrokBot'), detail: t('connectAssistant.step.addGrokBotBody'),
        }];
        if (recipe.id !== 'codex' && recipe.id !== 'claudeCode' && recipe.id !== 'cursor') return null;
        const setup = assistantTokenSetup(recipe.id, address ?? '…');
        return [{
            ...token,
            detail: recipe.id === 'cursor' ? t('connectAssistant.step.addCursorBody') : t('connectAssistant.step.addTerminalBody', { app: recipe.name }),
            body: commandBlock(setup.code, setup.language, 'token-setup'),
        }];
    })() : null;

    return (
        <SectionContentRow showDivider={false} continuesRow leading={<RecipeGutter />}>
            <SetupSteps steps={steps} testID={`${testID}.steps`} />
            {offersToken ? (
                <View style={styles.tokenFallback}>
                    <TextLinkButton
                        testID={`${testID}.token-fallback`}
                        label={t('connectAssistant.step.useTokenInstead')}
                        size="body"
                        expanded={tokenExpanded}
                        onPress={() => setTokenExpanded(value => !value)}
                    />
                    {tokenSteps ? <SetupSteps steps={tokenSteps} plain /> : null}
                </View>
            ) : null}
        </SectionContentRow>
    );
}

/** The steps stand under the row's title: its mark's column stays empty beside them. */
function RecipeGutter() {
    return null;
}

function HandoffGlyph() {
    const { theme } = useUnistyles();
    return <Icon name="arrow-square-out" size={ICON_SIZE.xs} color={theme.colors.text.primary} />;
}

const styles = StyleSheet.create((theme) => ({
    tokenFallback: {
        marginTop: theme.space.s12,
        gap: theme.space.s12,
    },
}));
