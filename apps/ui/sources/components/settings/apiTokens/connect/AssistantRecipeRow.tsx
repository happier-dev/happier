import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SetupSteps, type SetupStep } from '@/components/ui/setupBlocks/SetupSteps';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionResult } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { isClipboardWriteCopied } from '@/utils/ui/clipboard';

import { assistantTokenSetup, CHATGPT_CONNECT_URL, claudeConnectUrl, type AssistantRecipe } from './assistantRecipes';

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

function recipeSummary(id: AssistantRecipe['id']): string {
    switch (id) {
        case 'claude': return t('connectAssistant.summary.claude');
        case 'chatgpt': return t('connectAssistant.summary.chatgpt');
        case 'grokBot': return t('connectAssistant.summary.grokBot');
        case 'cursor': return t('connectAssistant.summary.cursor');
        case 'codex':
        case 'claudeCode': return t('connectAssistant.summary.terminal');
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
    showDivider?: boolean;
    onCreateToken: () => void;
}>) {
    const { recipe } = props;
    const [expanded, setExpanded] = React.useState(false);
    const testID = `connect-assistant.${recipe.id}`;
    return (
        <ExpandableItem
            testID={`${testID}.row`}
            expanded={expanded}
            onExpandedChange={setExpanded}
            showDivider={props.showDivider}
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    testID={testID}
                    icon={<AssistantMark id={recipe.id} />}
                    title={recipe.name ?? t('connectAssistant.otherName')}
                    subtitle={props.outOfReach ? t('connectAssistant.reach.needsPublic') : recipeSummary(recipe.id)}
                    subtitleLines={0}
                />
            )}
        >
            {expanded ? <AssistantRecipeSteps {...props} testID={testID} /> : null}
        </ExpandableItem>
    );
});

function AssistantRecipeSteps(props: React.ComponentProps<typeof AssistantRecipeRow> & Readonly<{ testID: string }>) {
    const { recipe, scope, address, testID } = props;
    const writeClipboard = useClipboardWriteResult(scope);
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
        body: (
            <RoundButton testID={`${testID}.create-token`} size="small" display="secondary"
                title={t('settingsApiTokens.create.button')} disabled={props.outOfReach} onPress={props.onCreateToken} />
        ),
    });
    const approve = (app: string): SetupStep => ({
        key: 'approve',
        title: t('connectAssistant.step.approve'),
        detail: t('connectAssistant.step.approveBody', { app }),
    });

    const steps = ((): readonly SetupStep[] => {
        const first = unavailable ? 'upcoming' : 'current';
        switch (recipe.id) {
            case 'claude':
                return [
                    { key: 'open', state: first, title: t('connectAssistant.step.openClaude'), detail: t('connectAssistant.step.openClaudeBody'),
                        body: handoff(t('connectAssistant.step.openClaude'), value => open(claudeConnectUrl(value))) },
                    { key: 'add', title: t('connectAssistant.step.addClaude'), detail: t('connectAssistant.step.addClaudeBody') },
                    approve(recipe.name),
                    { key: 'try', title: t('connectAssistant.step.tryIt'), detail: t('connectAssistant.step.tryItBody') },
                ];
            case 'chatgpt':
                return [
                    { key: 'copy', state: first, title: t('connectAssistant.step.copyChatgpt'), detail: t('connectAssistant.step.copyChatgptBody'),
                        body: handoff(t('connectAssistant.step.copyAndOpen'), value => copyThenOpen(value, CHATGPT_CONNECT_URL)) },
                    { key: 'add', title: t('connectAssistant.step.addChatgpt'), detail: t('connectAssistant.step.addChatgptBody') },
                    approve(recipe.name),
                ];
            case 'grokBot':
                return [
                    createToken(recipe.name),
                    { key: 'add', title: t('connectAssistant.step.addGrokBot'), detail: t('connectAssistant.step.addGrokBotBody') },
                ];
            case 'cursor':
            case 'codex':
            case 'claudeCode': {
                // Until the address is known the block keeps its place; there is nothing right to copy yet.
                const setup = assistantTokenSetup(recipe.id, address ?? '…');
                const cursor = recipe.id === 'cursor';
                return [
                    createToken(recipe.name),
                    {
                        key: 'add',
                        title: t(cursor ? 'connectAssistant.step.addCursor' : 'connectAssistant.step.addTerminal'),
                        detail: cursor ? t('connectAssistant.step.addCursorBody') : t('connectAssistant.step.addTerminalBody', { app: recipe.name }),
                        body: <CodeBlockView code={setup.code} language={setup.language} showHeaderRow={false}
                            showCopyButton={address !== null} scrollTestID={`${testID}.setup`} />,
                    },
                ];
            }
            case 'other':
                return [{
                    key: 'paste', state: first, title: t('connectAssistant.step.pasteAddress'), detail: t('connectAssistant.step.pasteAddressBody'),
                    body: <RoundButton testID={`${testID}.create-token`} size="small" display="secondary"
                        title={t('settingsApiTokens.create.button')} onPress={props.onCreateToken} />,
                }];
        }
    })();

    return (
        <SectionContentRow showDivider={false} continuesRow leading={<RecipeGutter />}>
            <SetupSteps steps={steps} testID={`${testID}.steps`} />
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
