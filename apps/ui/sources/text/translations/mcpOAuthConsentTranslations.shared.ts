/**
 * The consent sheet an assistant opens through Home's OAuth (Connect an assistant, lab mcp-connect-1212 r4 `a-read`).
 * `{app}` is the name the app gave itself, never verified; `{home}` is the Home's display label.
 */
export type McpOAuthConsentCopy = Readonly<{
    notYou: string;
    notYouTitle: string;
    notYouBody: string;
    signOut: string;
    nameFromApp: string;
    /** One short clause per end of the picture: what it does, never a host (FO caption ruling 19:43). */
    captionYou: string;
    captionHome: string;
    captionApp: string;
    /** The request's security facts under the subtitle. */
    factAccount: string;
    factHome: string;
    factName: string;
    factReturnsTo: string;
    onThisDevice: string;
    title: string;
    lead: string;
    openUntil: string;
    factLasts: string;
    lastsDays: string;
    accessLabel: string;
    readOnly: Readonly<{ title: string; description: string }>;
    full: Readonly<{ title: string; description: string }>;
    limited: Readonly<{ title: string; description: string }>;
    profiles: Readonly<{
        label: string; loading: string; empty: string; unavailable: string; makeCopy: string;
        selected: string; inherit: string; notOwnerExclusive: string; profileUnavailable: string;
    }>;
    approveOn: string;
    /** The one line beside Connect that restates the answer while the choices are scrolled away (lab r5 `a-phone-summary`). */
    summaryApprove: string;
    summaryChooseProfile: string;
    /** r5b: the encrypted-content choice restated beside Connect on encrypted Accounts. */
    summaryEncryptedAllowed: string;
    summaryEncryptedRefused: string;
    encryptedAccount: string;
    /** Beside it when the answer reaches commands or files on the computer (owner decision 14 December). */
    encryptedComputer: string;
    connect: string;
    deny: string;
    checking: string;
    refusals: Readonly<{ chooseAccess: string; profileUnusable: string; encryptedContentUnavailable: string; other: string }>;
    problems: Readonly<{
        expiredTitle: string; expiredBody: string;
        otherHomeTitle: string; otherHomeBody: string; otherHomeUnnamed: string;
        unreachableTitle: string; unreachableBody: string;
        framedTitle: string; framedBody: string;
        refusedTitle: string; refusedBody: string;
        brokenTitle: string; brokenBody: string;
    }>;
    goHome: string;
    tryAgain: string;
}>;

export function createMcpOAuthConsentTranslations(copy: McpOAuthConsentCopy) {
    const format = (value: string, parameters: Readonly<Record<string, string>>) =>
        value.replace(/\{(app|home|host|time|count|name)\}/g, (match, name: string) => parameters[name] ?? match);
    const app = (value: string) => (parameters: Readonly<{ app: string }>) => format(value, parameters);
    const home = (value: string) => (parameters: Readonly<{ home: string }>) => format(value, parameters);
    const host = (value: string) => (parameters: Readonly<{ host: string }>) => format(value, parameters);
    const count = (value: string) => (parameters: Readonly<{ count: string }>) => format(value, parameters);
    return {
        mcpOAuthConsent: {
            ...copy,
            title: app(copy.title),
            notYouTitle: home(copy.notYouTitle),
            openUntil: (parameters: Readonly<{ time: string }>) => format(copy.openUntil, parameters),
            lastsDays: count(copy.lastsDays),
            accessLabel: app(copy.accessLabel),
            profiles: { ...copy.profiles, selected: count(copy.profiles.selected), inherit: count(copy.profiles.inherit),
                makeCopy: (parameters: Readonly<{ name: string }>) => format(copy.profiles.makeCopy, parameters) },
            approveOn: app(copy.approveOn),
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
