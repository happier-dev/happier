import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    McpOAuthWebConsentInfoV1Schema,
    McpOAuthWebConsentRefusalV1Schema,
} from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';

import type { McpOAuthConsentProblem, McpOAuthConsentState } from '@/auth/routing/useMcpOAuthConsent';
import { setApiTokenGrantProfile } from '@/components/settings/apiTokens/grant/apiTokenGrantDraft';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import {
    McpOAuthConsentChecking,
    McpOAuthConsentProblemSheet,
    McpOAuthConsentReviewSheet,
    McpOAuthConsentSignInSheet,
    MCP_OAUTH_CONSENT_INITIAL_DRAFT,
    type McpOAuthConsentContext,
    type McpOAuthConsentDraft,
} from '@/components/auth/mcpOAuth/McpOAuthConsentSheet';

const noop = () => {};
const readHash = () => (typeof window === 'undefined' ? '' : window.location.hash.slice(1));
const subscribeHash = (listener: () => void) => {
    if (typeof window === 'undefined') return noop;
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
};
const submit = async () => {};

const CLAUDE = McpOAuthWebConsentInfoV1Schema.parse({
    clientName: 'Claude',
    nameOrigin: 'app',
    returnsTo: { host: 'claude.ai', loopback: false },
    resource: 'https://home.mirakovac.dev/mcp',
    expiresAt: '2026-12-14T14:32:00.000Z',
    tokenLifetimeDays: 30,
});
const CODEX = McpOAuthWebConsentInfoV1Schema.parse({
    clientName: 'Codex CLI',
    nameOrigin: 'app',
    returnsTo: { host: '127.0.0.1:33418', loopback: true },
    resource: 'https://home.mirakovac.dev/mcp',
    expiresAt: '2026-12-14T14:32:00.000Z',
    tokenLifetimeDays: 30,
});
const LONG = McpOAuthWebConsentInfoV1Schema.parse({
    clientName: 'Research assistant for the Kovač Studio client projects',
    nameOrigin: 'app',
    returnsTo: { host: 'assistant.internal.kovac-studio-client-projects.example.com:8443', loopback: false },
    resource: 'https://home.kovac-studio-client-projects.example.com/mcp',
    expiresAt: '2026-12-14T14:32:00.000Z',
    tokenLifetimeDays: 30,
});

function profile(id: string, name: string, access: ReadableApprovalProfileV1['access'], unlistedDefault: 'off' | 'inherit', count: number): ReadableApprovalProfileV1 {
    const actions = Object.fromEntries(Array.from({ length: count }, (_, index) => [`fixture.action${index}`, { enabled: true }]));
    return { id, access, revision: { headerVersion: 1, bodyVersion: 1 }, profile: { id, name, unlistedDefault, actions } };
}
const PROFILES: readonly ReadableApprovalProfileV1[] = [
    profile('docs-bot', 'Docs bot', 'owner', 'off', 12),
    profile('careful-agent', 'Careful agent', 'owner', 'inherit', 4),
    profile('release-reviews', 'Release reviews', 'edit', 'off', 9),
];
const DOCS_BOT = setApiTokenGrantProfile(API_TOKEN_FULL_GRANT_V1, PROFILES[0]!);
const CUSTOM = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list', 'session.message.send'] } };

const CONTEXT: McpOAuthConsentContext = {
    homeName: 'Mira’s Home',
    homeHost: 'home.mirakovac.dev',
    accountName: 'Mira Kovač',
    accountHint: 'mira',
    encrypted: false,
    profiles: {
        rows: PROFILES, ready: true, unavailable: false,
        eligibility: {
            profiles: [
                { profileId: 'docs-bot', ownerExclusive: true },
                { profileId: 'careful-agent', ownerExclusive: true },
                { profileId: 'release-reviews', ownerExclusive: false, reason: 'not_owner_exclusive' },
            ],
            unlistedReason: 'profile_unavailable',
        },
    },
};
const LONG_CONTEXT: McpOAuthConsentContext = {
    ...CONTEXT,
    homeName: 'Kovač Studio — Client Projects',
    homeHost: 'home.kovac-studio-client-projects.example.com',
    encrypted: true,
};

type ReviewScene = Readonly<{
    info: typeof CLAUDE;
    context?: McpOAuthConsentContext;
    draft?: Partial<McpOAuthConsentDraft>;
    submitting?: boolean;
    refusal?: unknown;
}>;

const REVIEW: Readonly<Record<string, ReviewScene>> = {
    'a-read': { info: CLAUDE },
    'a-full': { info: CLAUDE, draft: { access: 'full' } },
    'a-approve': { info: CLAUDE, draft: { approve: true } },
    'a-app': { info: CODEX },
    'a-limited': { info: CLAUDE, draft: { access: 'limited', limited: DOCS_BOT } },
    'a-limited-start': { info: CLAUDE, draft: { access: 'limited' } },
    'a-chooser': { info: CLAUDE, draft: { access: 'limited', limited: DOCS_BOT, picker: 'actions' } },
    'a-custom': { info: CLAUDE, draft: { access: 'limited', limited: CUSTOM, picker: 'actionList' } },
    'a-chooser-empty': { info: CLAUDE, draft: { access: 'limited', picker: 'actions' }, context: { ...CONTEXT, profiles: { rows: [], ready: true, unavailable: false } } },
    'a-chooser-loading': { info: CLAUDE, draft: { access: 'limited', picker: 'actions' }, context: { ...CONTEXT, profiles: { rows: [], ready: false, unavailable: false } } },
    'a-encrypted': { info: CLAUDE, context: { ...CONTEXT, encrypted: true } },
    'a-encrypted-full': { info: CLAUDE, context: { ...CONTEXT, encrypted: true }, draft: { access: 'full' } },
    'a-encrypted-on': { info: CLAUDE, context: { ...CONTEXT, encrypted: true }, draft: { encryptedContent: true } },
    'a-encrypted-unavailable': {
        info: CLAUDE, context: { ...CONTEXT, encrypted: true }, draft: { encryptedContent: true },
        refusal: { error: 'invalid_request', reason: 'encrypted_content_unavailable' },
    },
    'a-long': { info: LONG, context: LONG_CONTEXT, draft: { access: 'limited', limited: DOCS_BOT, approve: true } },
    'a-refused': {
        info: CLAUDE,
        draft: { access: 'limited', limited: DOCS_BOT },
        refusal: { error: 'invalid_request', reason: 'approval_profile_changed' },
    },
    'a-connecting': { info: CLAUDE, submitting: true },
};

const PROBLEMS: Readonly<Record<string, McpOAuthConsentProblem>> = {
    'p-expired': { kind: 'oauth', ...McpOAuthWebConsentRefusalV1Schema.parse({ error: 'invalid_request', reason: 'consent_expired' }) },
    'p-refused': { kind: 'oauth', ...McpOAuthWebConsentRefusalV1Schema.parse({ error: 'invalid_client' }) },
    'p-error': { kind: 'oauth', ...McpOAuthWebConsentRefusalV1Schema.parse({ error: 'server_error' }) },
    'p-other-home': { kind: 'other_home' },
    'p-unreachable': { kind: 'home_unreachable' },
    'p-framed': { kind: 'framed' },
    'p-broken': { kind: 'invalid_response' },
};

function ReviewSpecimen(props: Readonly<{ scene: ReviewScene }>) {
    const { scene } = props;
    const [draft, setDraft] = React.useState<McpOAuthConsentDraft>({ ...MCP_OAUTH_CONSENT_INITIAL_DRAFT, ...scene.draft });
    const refusal = scene.refusal === undefined ? undefined : McpOAuthWebConsentRefusalV1Schema.parse(scene.refusal);
    const state: Extract<McpOAuthConsentState, { kind: 'review' }> = {
        kind: 'review', info: scene.info, submitting: scene.submitting === true, submit, readProfileEligibility: async () => null,
        ...(refusal ? { refusal } : {}),
    };
    return <McpOAuthConsentReviewSheet state={state} context={scene.context ?? CONTEXT} draft={draft}
        onDraft={(patch) => setDraft((current) => ({ ...current, ...patch }))} onNotYou={noop} />;
}

/**
 * The other consumer of the head's captions, Terminal connect's How it works, with FO-VIS-06's terminal copy as fixture
 * text (its strings are not on origin yet): shows a caption change on both consumers in one capture.
 */
function TerminalHowSpecimen() {
    return (
        <ConnectFamilyFrame
            signedIn
            end="machine"
            phase="ready"
            testID="mcp-oauth-consent"
            captions={[
                { name: 'You', says: 'seal your key with the secret in the link' },
                { name: 'Your Home', says: 'passes it on and can’t open it' },
                { name: 'devbox-ams', says: 'opens it, so it can run your Sessions' },
            ]}
            title="Your key travels sealed"
            subtitle="The secret in the link is never sent to your Home. Your Home does see that a machine joined, and when."
            primary={{ label: 'Back', onPress: noop }}
        />
    );
}

/**
 * Dev specimen of the consent sheet: `?s=<scene>` mounts the real sheet presentation with fixture data, one scene per
 * state the hook returns (`a-read`, `a-full`, `a-limited`, `a-refused`, `checking`, `p-expired`, `p-unreachable`, …).
 * No Account and no Home: the request and its surroundings are fixtures shaped by the wire schemas.
 */
export default function McpOAuthConsentSpecimen() {
    const { s } = useLocalSearchParams<{ s?: string }>();
    // On web `#<scene>` switches scenes without a reload, so a capture walks every state on one loaded page.
    const hash = React.useSyncExternalStore(subscribeHash, readHash, () => '');
    const scene = hash || s || 'a-read';
    if (scene === 'checking') return <McpOAuthConsentChecking />;
    if (scene === 'signed-out') return <McpOAuthConsentSignInSheet homeName={CONTEXT.homeName} homeHost={CONTEXT.homeHost} onSignIn={noop} onClose={noop} />;
    if (scene === 't-how') return <TerminalHowSpecimen />;
    const problem = PROBLEMS[scene];
    if (problem) {
        return <McpOAuthConsentProblemSheet cause={problem} retry={noop} homeName={CONTEXT.homeName} homeHost={CONTEXT.homeHost}
            accountName={CONTEXT.accountName} accountHint={CONTEXT.accountHint}
            requestHost="home.kovac-studio.example.com" onGoHome={noop} />;
    }
    const review = REVIEW[scene] ?? REVIEW['a-read']!;
    return <ReviewSpecimen key={scene} scene={review} />;
}
