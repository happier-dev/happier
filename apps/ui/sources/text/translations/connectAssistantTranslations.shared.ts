/**
 * Connect an assistant (Settings → API tokens, lab mcp-connect-1212 r3 `c-*`, r5 `c-two-neutral`). `{home}` is the
 * Home's label and `{app}` the assistant a recipe is for. No line says that Happier checked an app's identity.
 */
export type ConnectAssistantCopy = Readonly<{
    title: string;
    description: string;
    /** The row on the token list and under the empty state's title. */
    entry: string;
    address: string;
    addressHint: string;
    addressReading: string;
    reach: Readonly<{
        networkTitle: string; networkBody: string;
        insecureTitle: string; insecureBody: string;
        tailscaleTitle: string; tailscaleBody: string;
        open: string;
        askAdministrator: string;
        needsPublic: string;
    }>;
    problem: Readonly<{
        unsupportedTitle: string; unsupportedBody: string;
        unreachableTitle: string; unreachableBody: string;
        failedTitle: string; failedBody: string;
    }>;
    footnote: string;
    manage: string;
    summary: Readonly<{ claude: string; chatgpt: string; grokBotOAuth: string; cursorOAuth: string; terminal: string; other: string }>;
    otherName: string;
    step: Readonly<{
        openClaude: string; openClaudeBody: string;
        addClaude: string; addClaudeBody: string;
        copyChatgpt: string; copyChatgptBody: string; copyAndOpen: string;
        addChatgpt: string; addChatgptBody: string;
        approve: string; approveBody: string;
        createToken: string; createTokenBody: string;
        addGrokBot: string; addGrokBotBody: string; addGrokBotOAuthBody: string;
        addCursor: string; addCursorBody: string; addCursorOAuthBody: string;
        addTerminal: string; addTerminalBody: string; addTerminalNativeBody: string; useTokenInstead: string;
        signInTerminal: string; signInTerminalBody: string;
        pasteAddress: string; pasteAddressBody: string;
        tryIt: string; tryItBody: string;
    }>;
}>;

export function createConnectAssistantTranslations(copy: ConnectAssistantCopy) {
    // An unnamed Home reads "this Home" in a sentence and "This Home" where it starts one, which differs by language.
    const named = (template: string) => ({ home, homeFirst }: { home: string; homeFirst: string }) =>
        template.replace('{home}', () => (template.startsWith('{home}') ? homeFirst : home));
    const forApp = (template: string) => ({ app }: { app: string }) => template.replace('{app}', () => app);
    return {
        connectAssistant: {
            ...copy,
            description: named(copy.description),
            addressHint: named(copy.addressHint),
            summary: { ...copy.summary, terminal: forApp(copy.summary.terminal) },
            addressReading: named(copy.addressReading),
            reach: { ...copy.reach, askAdministrator: named(copy.reach.askAdministrator) },
            problem: {
                ...copy.problem,
                unsupportedTitle: named(copy.problem.unsupportedTitle),
                unreachableTitle: named(copy.problem.unreachableTitle),
                failedTitle: named(copy.problem.failedTitle),
            },
            step: {
                ...copy.step,
                approveBody: forApp(copy.step.approveBody),
                createTokenBody: forApp(copy.step.createTokenBody),
                addTerminalBody: forApp(copy.step.addTerminalBody),
                addTerminalNativeBody: forApp(copy.step.addTerminalNativeBody),
            },
        },
    } as const;
}
