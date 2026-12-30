/**
 * The consent sheet an assistant opens through Home's OAuth (Connect an assistant, lab mcp-connect-1212 r4 `a-read`).
 * `{app}` is the name the app gave itself, never verified; `{home}` is the Home's display label.
 */
export type McpOAuthConsentCopy = Readonly<{
    notYou: string;
    /** Under the app's end of the picture: its name is its own claim, and approving sends the person back to `{host}`. */
    nameFromApp: string;
    returnsTo: string;
    title: string;
    lead: string;
    accessLabel: string;
    readOnly: Readonly<{ title: string }>;
    full: Readonly<{ title: string; description: string }>;
    limited: Readonly<{ title: string; description: string }>;
    /** Why the Home won't let a saved profile decide for this connection. */
    profiles: Readonly<{ notOwnerExclusive: string; profileUnavailable: string }>;
    approveOn: string;
    approveOnWithBackgroundRuns: string;
    approveOff: string;
    /** The one line beside Connect that restates the answer while the choices are scrolled away (lab r5 `a-phone-summary`). */
    summaryApprove: string;
    summaryChoose: string;
    summaryFull: string;
    /** Limited's Action step (lab r4 `a-chooser`). */
    stepTitle: string;
    stepLead: string;
    /** r5b: the encrypted-content choice restated beside Connect on encrypted Accounts. */
    summaryEncryptedAllowed: string;
    summaryEncryptedRefused: string;
    encryptedAccount: string;
    /** Beside it when the answer reaches commands or files on the computer (owner decision 14 December). */
    connect: string;
    deny: string;
    checking: string;
    /** Signed out, before Welcome (lab r2 `a-signedout`). Home names the app only to an Account, so these words don't. */
    signedOut: Readonly<{ title: string; body: string; you: string }>;
    refusals: Readonly<{ chooseAccess: string; encryptedContentUnavailable: string; other: string }>;
    problems: Readonly<{
        expiredTitle: string; expiredBody: string;
        otherHomeTitle: string; otherHomeBody: string; otherHomeUnnamed: string;
        unreachableTitle: string; unreachableBody: string;
        framedTitle: string; framedBody: string;
        refusedTitle: string; refusedBody: string;
        brokenTitle: string; brokenBody: string;
        clientMetadataTimeoutTitle: string; clientMetadataTimeoutBody: string;
    }>;
    goHome: string;
    tryAgain: string;
}>;

export function createMcpOAuthConsentTranslations(copy: McpOAuthConsentCopy) {
    const format = (value: string, parameters: Readonly<Record<string, string>>) =>
        value.replace(/\{(app|home|host|count)\}/g, (match, name: string) => parameters[name] ?? match);
    const app = (value: string) => (parameters: Readonly<{ app: string }>) => format(value, parameters);
    const home = (value: string) => (parameters: Readonly<{ home: string }>) => format(value, parameters);
    const host = (value: string) => (parameters: Readonly<{ host: string }>) => format(value, parameters);
    return {
        mcpOAuthConsent: {
            ...copy,
            title: app(copy.title),
            returnsTo: host(copy.returnsTo),
            lead: (parameters: Readonly<{ app: string; count: string }>) => format(copy.lead, parameters),
            accessLabel: app(copy.accessLabel),
            stepTitle: app(copy.stepTitle),
            approveOn: app(copy.approveOn),
            approveOnWithBackgroundRuns: app(copy.approveOnWithBackgroundRuns),
            connect: app(copy.connect),
            refusals: { ...copy.refusals, chooseAccess: app(copy.refusals.chooseAccess), other: home(copy.refusals.other) },
            problems: {
                ...copy.problems,
                unreachableTitle: home(copy.problems.unreachableTitle),
                otherHomeBody: host(copy.problems.otherHomeBody),
                refusedTitle: home(copy.problems.refusedTitle),
            },
        },
    };
}
