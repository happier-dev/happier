import { readAccountNameFromLegacyProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { decryptDataKeyFromPublicShare } from '@/sync/encryption/publicShareEncryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { EncryptionCache } from '@/sync/encryption/encryptionCache';
import { SessionEncryption } from '@/sync/encryption/sessionEncryption';

import {
    normalizeRawMessages,
    type NormalizedMessage,
    type RawMessageNormalizationInput,
} from "@happier-dev/session-core/raw";
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useAuth } from '@/auth/context/AuthContext';
import type { ReducerState } from "@happier-dev/session-core/reducer";
import { TranscriptList } from '@/components/sessions/transcript/TranscriptList';
import { isOwnerOnlyEvent } from '@/components/sessions/transcript/events/visitorTranscriptRows';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { PaneHeaderScrollScope } from '@/components/appShell/panes/paneHeaderScroll';
import type { Message } from "@happier-dev/session-core/messages";
import { acquireHomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { createHomeIdentityMismatchFailure } from '@/auth/flows/authenticationFailure';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import {
    createServerFetchAtEndpoint,
    createServerFetchForActiveServer,
    readHomeTransportFailure,
    ServerFetchAbortedForServerSwitchError,
    StaleServerGenerationError,
} from '@/sync/http/client';
import { verifyHomeEndpointIdentity } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveIndependentHttpsServerOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { isServerRuntimeTransportPublished, resolveActiveServerRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import type { TranscriptOlderPageLoadResult } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';
import type { AgentState } from '@happier-dev/session-core/state';
import { createPublicSharePresentationAgentState, reducePublicShareTranscript } from '@/components/sessions/sharing/publicShareTranscript';
import {
    parseDecryptedSessionMetadata,
    parsePlainSessionMetadata,
} from '@/sync/engine/sessions/parsePlainSessionPayload';
import { readStoredSessionRawRecord } from '@/sync/runtime/readStoredSessionContent';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import { useConnectFamilyGoHome } from '@/components/connectFamily/useConnectFamilyGoHome';
import { resolveHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';


type ShareOwner = {
    name?: string | null;
    username: string | null;
    firstName: string | null;
    lastName: string | null;
    avatar: string | null;
};

type PublicShareResponse = {
    session: {
        id: string;
        seq: number;
        encryptionMode: 'e2ee' | 'plain';
        createdAt: number;
        updatedAt: number;
        active: boolean;
        activeAt: number;
        metadata: string;
        metadataVersion: number;
        metadataLayoutVersion?: number;
        agentState?: string | null;
        agentStateVersion?: number;
    };
    owner: ShareOwner;
    accessLevel: 'view';
    encryptedDataKey: string | null;
    isConsentRequired: boolean;
    messagesAccessToken?: string | null;
};

type PublicShareConsentResponse = {
    error: string;
    requiresConsent: true;
    sessionId: string;
    owner: ShareOwner | null;
};

type PublicShareMessagesResponse = {
    messages: SessionMessageV1[];
    hasMore?: boolean;
    nextBeforeSeq?: number | null;
};

type PublicShareHome = Pick<ReturnType<typeof getActiveServerSnapshot>, 'serverId' | 'serverUrl'>;

/** Still the same Home after it learned its identity or an address to share. */
function isSameHome(left: PublicShareHome, right: PublicShareHome): boolean {
    return left.serverUrl === right.serverUrl && areServerProfileIdentifiersEquivalent(left.serverId, right.serverId);
}

type PublicShareDataset = Readonly<{
    home: PublicShareHome;
    signedIn: boolean;
    withConsent: boolean;
    share: PublicShareResponse;
    decryptedMetadata: Metadata | null;
    /** Presentation-reduced rows for every page loaded so far, oldest first. */
    messages: Message[];
    /** The actual fold state owns tool-route and sidechain relationships for this dataset. */
    reducerState: ReducerState;
    agentState: AgentState;
    /** Decrypts an older e2ee page; `null` for a plaintext share. */
    sessionEncryption: SessionEncryption | null;
    hasMore: boolean;
    nextBeforeSeq: number | null;
    loadGeneration: number;
    tokenParam: string;
}>;

type PublicShareProblem =
    | Readonly<{ kind: 'gone'; retryable?: boolean }>
    | Readonly<{ kind: 'error' | 'transcript_unavailable' | 'metadata_privacy_upgrade_required'; reason: string; retryable?: boolean }>
    | Readonly<{ kind: 'unavailable' }>;

const PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER = 'x-public-share-messages-access-token';

type PublicShareReader = Readonly<{
    read: (path: string, headers: HeadersInit) => Promise<Response>;
    /** Called once every answer has been read. */
    close: () => Promise<void>;
}>;

/**
 * A signed-out visit owns any certificate lease through the last response body it reads.
 * A published address can already be in use before a signed-in connection prepares its certificate.
 */
async function openPublicShareReader(home: PublicShareHome, signedIn: boolean): Promise<PublicShareReader> {
    const close = async () => {};
    const requireHome = () => {
        const snapshot = getActiveServerSnapshot();
        if (!isSameHome(snapshot, home)) throw new StaleServerGenerationError();
        return snapshot;
    };
    const snapshot = requireHome();
    if (isDemoRuntimeInstalled()) {
        return {
            read: async (path, headers) => {
                requireHome();
                return await runtimeFetch(path, { method: 'GET', headers });
            },
            close,
        };
    }

    const read: PublicShareReader['read'] = async (path, headers) => {
        const current = requireHome();
        try {
            return await createServerFetchForActiveServer(current)(path, { method: 'GET', headers }, { includeAuth: signedIn, retry: 'none' });
        } catch (cause) {
            // The same Home learned a new fact about itself, or its connection was set up: ask again.
            const interrupted = cause instanceof ServerFetchAbortedForServerSwitchError
                || (cause instanceof StaleServerGenerationError && requireHome().generation !== current.generation);
            if (!interrupted) throw cause;
            return await read(path, headers);
        }
    };
    const activeReader = { read, close };
    if (signedIn || snapshot.carrier === 'iroh') return activeReader;

    const published = isServerRuntimeTransportPublished(snapshot);
    const exactAddress = published ? resolveIndependentHttpsServerOrigin(resolveActiveServerRuntimeOrigin(snapshot)) : null;
    const target = !published || exactAddress
        ? resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: home.serverId }) : null;
    const connection = exactAddress
        ? { runtimeOrigin: exactAddress }
        : target && { serverIdentityId: target.serverIdentityId, canonicalServerUrl: target.canonicalServerUrl };
    if (!connection) return activeReader;

    const admitted = await acquireHomeAuthenticationTransport({ ...connection, certificateScope: 'home' });
    const release = () => admitted.close().catch(() => {});
    try {
        requireHome();
        if (exactAddress) {
            const { certificateEndpoint } = admitted.transport;
            if (!certificateEndpoint) {
                await release();
                return activeReader;
            }
            if (target) {
                const identity = await verifyHomeEndpointIdentity({
                    canonicalServerUrl: target.canonicalServerUrl,
                    runtimeOrigin: exactAddress,
                    serverIdentityId: target.serverIdentityId,
                    serverId: target.serverId,
                    certificateEndpoint,
                    redirect: 'error',
                    reuseVerifiedHttps: true,
                });
                if (identity.kind === 'identity_mismatch') throw createHomeIdentityMismatchFailure();
                if (identity.kind !== 'verified') throw new ServerScopedTransportUnavailableError();
            }
        }

        const request = createServerFetchAtEndpoint({
            endpointUrl: target?.endpointUrl ?? snapshot.serverUrl,
            ...admitted.transport,
            runtimeOrigin: admitted.transport.runtimeOrigin ?? undefined,
            serverId: target?.serverId ?? snapshot.serverId,
            credentials: null,
            isCurrent: () => isSameHome(getActiveServerSnapshot(), home),
        });
        return {
            read: (path, headers) => request(path, { method: 'GET', headers }, { includeAuth: false, retry: 'none' }),
            close: release,
        };
    } catch (error) {
        await release();
        throw error;
    }
}

export function resolvePublicShareTokenParam(
    routeToken: string | null | undefined,
    pathname: string | null | undefined,
): string | null {
    const normalizedRouteToken = typeof routeToken === 'string' ? routeToken.trim() : '';
    if (normalizedRouteToken && normalizedRouteToken !== ':token' && normalizedRouteToken !== '[token]') {
        return normalizedRouteToken;
    }

    const match = typeof pathname === 'string' ? pathname.match(/\/share\/([^/?#]+)\/?$/) : null;
    if (!match?.[1]) return null;
    try {
        const decoded = decodeURIComponent(match[1]).trim();
        return decoded && decoded !== ':token' && decoded !== '[token]' ? decoded : null;
    } catch {
        return null;
    }
}

function normalizeMessageSeq(message: Readonly<{ seq?: number | null }>): number | undefined {
    return typeof message.seq === 'number' && Number.isFinite(message.seq)
        ? Math.trunc(message.seq)
        : undefined;
}

function comparePublicShareRawInputsOldestFirst(
    a: RawMessageNormalizationInput,
    b: RawMessageNormalizationInput,
): number {
    const aSeq = typeof a.seq === 'number' && Number.isFinite(a.seq) ? Math.trunc(a.seq) : null;
    const bSeq = typeof b.seq === 'number' && Number.isFinite(b.seq) ? Math.trunc(b.seq) : null;
    if (aSeq !== null && bSeq !== null && aSeq !== bSeq) return aSeq - bSeq;
    if (aSeq !== null && bSeq === null) return -1;
    if (aSeq === null && bSeq !== null) return 1;
    return a.createdAt - b.createdAt;
}

function normalizePublicShareRawInputs(inputs: RawMessageNormalizationInput[]): NormalizedMessage[] {
    inputs.sort(comparePublicShareRawInputsOldestFirst);
    return normalizeRawMessages(inputs);
}


async function normalizePlainPublicShareMessages(messages: ReadonlyArray<SessionMessageV1>, agentId: string | null): Promise<NormalizedMessage[]> {
    const inputs: RawMessageNormalizationInput[] = [];
    for (const message of messages) {
        if (!message) continue;

        const content = await readStoredSessionRawRecord({ content: message.content });
        if (!content) continue;

        inputs.push({
            id: message.id,
            localId: message.localId ?? null,
            createdAt: message.createdAt,
            raw: content,
            agentId,
            seq: normalizeMessageSeq(message),
            messageRole: message.messageRole ?? undefined,
        });
    }

    return normalizePublicShareRawInputs(inputs);
}

/**
 * Decrypts one e2ee page. A row that will not decrypt fails the whole page rather than
 * being dropped: silently serving a hole is exactly the truncation this viewer is fixing.
 */
async function normalizeEncryptedPublicShareMessages(
    sessionEncryption: SessionEncryption,
    messages: ReadonlyArray<SessionMessageV1>,
    agentId: string | null,
): Promise<NormalizedMessage[] | null> {
    const decryptedMessages = await sessionEncryption.decryptMessages([...messages]);
    const inputs: RawMessageNormalizationInput[] = [];
    for (const m of decryptedMessages) {
        if (!m || !m.content) return null;
        inputs.push({
            id: m.id,
            localId: m.localId ?? null,
            createdAt: m.createdAt,
            raw: m.content,
            agentId,
            seq: normalizeMessageSeq(m),
            messageRole: m.messageRole ?? undefined,
        });
    }
    return normalizePublicShareRawInputs(inputs);
}

function buildPublicShareMessagesPath(params: Readonly<{
    token: string;
    withConsent: boolean;
    beforeSeq?: number | null;
}>): string {
    const query = new URLSearchParams();
    if (params.withConsent) query.set('consent', 'true');
    if (typeof params.beforeSeq === 'number' && Number.isFinite(params.beforeSeq)) {
        query.set('beforeSeq', String(Math.trunc(params.beforeSeq)));
    }
    const search = query.toString();
    return `/v1/public-share/${params.token}/messages${search ? `?${search}` : ''}`;
}

function PublicShareTranscript(props: Readonly<{
    dataset: PublicShareDataset;
    datasetKey: string;
    loadOlder: () => Promise<TranscriptOlderPageLoadResult>;
}>) {
    const snapshot = useMemo(() => ({
        messages: props.dataset.messages.filter(message =>
            message.kind !== 'agent-event' || !isOwnerOnlyEvent(message.event, message.localId)),
        reducerState: props.dataset.reducerState,
        metadata: props.dataset.decryptedMetadata,
        agentState: props.dataset.agentState,
        metadataLayoutVersion: props.dataset.share.session.metadataLayoutVersion,
        workspacePath: null,
        authorship: { viewerScope: null, hasOtherNamedCollaborator: false } as const,
        historyState: {
            isLoaded: true,
            hasOlder: props.dataset.hasMore && props.dataset.nextBeforeSeq !== null,
            // The source's loadOlder wrapper owns the pending-page fact.
            isLoadingOlder: false,
        },
    }), [props.dataset]);
    const [source] = useState(() => createReadOnlySessionTranscriptSource({
        sessionId: props.dataset.share.session.id,
        loadOlder: props.loadOlder,
        ...snapshot,
    }));
    const publishedSnapshot = useRef(snapshot);
    React.useLayoutEffect(() => {
        if (publishedSnapshot.current === snapshot) return;
        publishedSnapshot.current = snapshot;
        source.update(snapshot);
    }, [snapshot, source]);

    return (
        <SessionTranscriptSourceProvider source={source}>
            <TranscriptList
                datasetKey={props.datasetKey}
                metadata={props.dataset.decryptedMetadata}
                messages={snapshot.messages}
                bottomNotice={{
                    title: t('session.sharing.publicReadOnlyTitle'),
                    body: t('session.sharing.publicReadOnlyBody'),
                }}
            />
        </SessionTranscriptSourceProvider>
    );
}

export default memo(function PublicShareViewerScreen() {
    const { token } = useLocalSearchParams<{ token: string }>();
    const { credentials } = useAuth();
    const activeHome = useActiveServerSnapshot();
    const [home, setHome] = useState<PublicShareHome>(activeHome);
    if (!isSameHome(home, activeHome)) setHome(activeHome);
    const router = useRouter();
    const leaveHome = useConnectFamilyGoHome();
    const { theme } = useUnistyles();
    const tokenParam = resolvePublicShareTokenParam(
        typeof token === 'string' ? token : null,
        typeof window === 'undefined' ? null : window.location.pathname,
    );

    const [isLoading, setIsLoading] = useState(true);
    const [problem, setProblem] = useState<PublicShareProblem | null>(null);
    const [consentInfo, setConsentInfo] = useState<PublicShareConsentResponse | null>(null);
    const [dataset, setDataset] = useState<PublicShareDataset | null>(null);
    const loadGenerationRef = useRef(0);
    const datasetRef = useRef<PublicShareDataset | null>(dataset);
    datasetRef.current = dataset;
    const consentedRef = useRef(false);
    /** The visit on screen, with the sign-in its Home keeps for this person. */
    const visitRef = useRef<{ home: PublicShareHome; tokenParam: string | null; signIn: Promise<string | null>; unavailable?: true } | null>(null);
    const admittedVisitRef = useRef<{
        home: PublicShareHome;
        token: string;
        authToken: string | null;
        withConsent: boolean;
        share: PublicShareResponse;
    } | null>(null);

    const authToken = credentials?.token || null;

    const load = useCallback(async (withConsent: boolean) => {
        const loadGeneration = ++loadGenerationRef.current;
        const requestedTokenParam = tokenParam;
        const isCurrentLoad = () => loadGenerationRef.current === loadGeneration;
        const signIn = TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId })
            .then(stored => stored?.token || null, () => null);
        visitRef.current = { home, tokenParam: requestedTokenParam, signIn };
        setProblem(null);

        if (!requestedTokenParam) {
            setConsentInfo(null);
            setDataset(null);
            setProblem({ kind: 'gone' });
            setIsLoading(false);
            return;
        }

        consentedRef.current = withConsent;
        setIsLoading(true);
        // The answered question stays while the Session opens behind it.
        if (!withConsent) setConsentInfo(null);
        setDataset(null);

        const visitToken = await signIn;
        if (!isCurrentLoad()) return;
        const signedIn = visitToken !== null;
        const visit = admittedVisitRef.current;
        const admittedShare = visit?.home === home
            && visit.token === requestedTokenParam && visit.authToken === visitToken && visit.withConsent === withConsent
            ? visit.share : null;
        if (!admittedShare) admittedVisitRef.current = null;

        const failUnavailable = () => {
            if (!isCurrentLoad()) return;
            if (visitRef.current) visitRef.current.unavailable = true;
            setProblem({ kind: 'unavailable' });
            setIsLoading(false);
        };
        let reader: PublicShareReader;
        try {
            reader = await openPublicShareReader(home, signedIn);
        } catch {
            // After a change of Home the next visit takes over.
            if (isSameHome(getActiveServerSnapshot(), home)) failUnavailable();
            return;
        }

        const read = async (path: string, headers: HeadersInit, usesAdmittedVisit = false): Promise<Response | null> => {
            let response: Response;
            try {
                response = await reader.read(path, headers);
            } catch (cause) {
                if (!readHomeTransportFailure(cause)) throw cause;
                failUnavailable();
                return null;
            }

            if (!isCurrentLoad()) return null;
            if (usesAdmittedVisit && response.status < 500) admittedVisitRef.current = null;
            if (response.ok) return response;

            // Transcript refusals also use 404, so look for a typed cause before falling back to status.
            const data = await response.json().catch(() => null);
            if (!isCurrentLoad()) return null;
            if (response.status === 409 && data?.code === 'metadata_privacy_upgrade_required') {
                setProblem({ kind: 'metadata_privacy_upgrade_required', reason: t('shareSheet.publicLink.ownerUpdateRequiredDescription') });
            } else if (data?.code === 'session_transcript_unavailable') {
                setProblem({ kind: 'transcript_unavailable', reason: t('externalSessions.sharingTranscriptUnavailable') });
            } else if (response.status === 403 && data?.requiresConsent === true) {
                const consent = data as PublicShareConsentResponse;
                const owner = consent.owner
                    ? { ...consent.owner, name: readAccountNameFromLegacyProfileV1(consent.owner) }
                    : null;
                setConsentInfo({ ...consent, owner });
            } else if (response.status === 404 || response.status === 410 || isDemoUnavailable(data)) {
                setProblem({ kind: 'gone', retryable: usesAdmittedVisit });
            } else {
                setProblem({ kind: 'error', reason: t('errors.operationFailed'), retryable: usesAdmittedVisit });
            }
            setIsLoading(false);
            return null;
        };

        try {
            if (!isCurrentLoad()) return;
            const path = withConsent
                ? `/v1/public-share/${requestedTokenParam}?consent=true`
                : `/v1/public-share/${requestedTokenParam}`;

            let data = admittedShare;
            if (!data) {
                const response = await read(path, {});
                if (!response || !isCurrentLoad()) return;

                const share = (await response.json()) as PublicShareResponse;
                share.owner = { ...share.owner, name: readAccountNameFromLegacyProfileV1(share.owner) };
                data = share;
            }
            if (!isCurrentLoad()) return;

            const messagesPath = buildPublicShareMessagesPath({
                token: requestedTokenParam,
                withConsent,
            });
            const messagesHeaders: Record<string, string> = {};
            if (typeof data.messagesAccessToken === 'string' && data.messagesAccessToken.trim().length > 0) {
                messagesHeaders[PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER] = data.messagesAccessToken;
                admittedVisitRef.current = { home, token: requestedTokenParam, authToken: visitToken, withConsent, share: data };
            }
            const messagesResponse = await read(messagesPath, messagesHeaders, admittedVisitRef.current !== null);
            if (!isCurrentLoad()) return;
            if (!messagesResponse) return;
            const messagesData = (await messagesResponse.json()) as PublicShareMessagesResponse;
            if (!isCurrentLoad()) return;
            const shareMessages = Array.isArray(messagesData.messages) ? messagesData.messages : null;
            if (!shareMessages) {
                setProblem({ kind: 'error', reason: t('errors.operationFailed') });
                setIsLoading(false);
                return;
            }

            const sessionEncryptionMode = data.session.encryptionMode === 'plain' ? 'plain' : 'e2ee';
            const plainMetadata = sessionEncryptionMode === 'plain'
                ? parsePlainSessionMetadata(
                    data.session.metadata,
                    data.session.metadataLayoutVersion,
                )
                : null;
            const plainAgentState = createPublicSharePresentationAgentState(
                plainMetadata,
                data.session.metadataLayoutVersion,
            );

            const hasMore = messagesData.hasMore === true;
            const nextBeforeSeq = typeof messagesData.nextBeforeSeq === 'number'
                ? messagesData.nextBeforeSeq
                : null;

            if (sessionEncryptionMode === 'plain') {
                const normalized = await normalizePlainPublicShareMessages(shareMessages, readSessionPresentationAgentId({
                    metadata: plainMetadata,
                    metadataLayoutVersion: data.session.metadataLayoutVersion,
                }));
                if (!isCurrentLoad()) return;

                setDataset({
                    home,
                    signedIn,
                    withConsent,
                    share: data,
                    decryptedMetadata: plainMetadata,
                    ...reducePublicShareTranscript(null, normalized, plainAgentState, messagesData.hasMore === false),
                    agentState: plainAgentState,
                    sessionEncryption: null,
                    hasMore,
                    nextBeforeSeq,
                    loadGeneration,
                    tokenParam: requestedTokenParam,
                });
                setIsLoading(false);
                return;
            } else {
                if (!data.encryptedDataKey) {
                    setProblem({ kind: 'error', reason: t('session.sharing.failedToDecrypt') });
                    setIsLoading(false);
                    return;
                }

                const decryptedKey = await decryptDataKeyFromPublicShare(data.encryptedDataKey, requestedTokenParam);
                if (!isCurrentLoad()) return;
                if (!decryptedKey) {
                    setProblem({ kind: 'error', reason: t('session.sharing.failedToDecrypt') });
                    setIsLoading(false);
                    return;
                }

                const sessionEncryptor = new AES256Encryption(decryptedKey);
                const cache = new EncryptionCache();
                const sessionEncryption = new SessionEncryption(data.session.id, sessionEncryptor, cache);

                const e2eeMetadata = parseDecryptedSessionMetadata(
                    await sessionEncryption.decryptMetadataPayload(
                        data.session.metadataVersion,
                        data.session.metadata
                    ),
                    data.session.metadataLayoutVersion,
                );
                if (!isCurrentLoad()) return;
                if (!e2eeMetadata) {
                    setProblem({ kind: 'error', reason: t('session.sharing.failedToDecrypt') });
                    setIsLoading(false);
                    return;
                }

                const e2eePresentationAgentState = createPublicSharePresentationAgentState(
                    e2eeMetadata,
                    data.session.metadataLayoutVersion,
                );

                const normalized = await normalizeEncryptedPublicShareMessages(
                    sessionEncryption,
                    shareMessages,
                    readSessionPresentationAgentId({
                        metadata: e2eeMetadata,
                        metadataLayoutVersion: data.session.metadataLayoutVersion,
                    }),
                );
                if (!isCurrentLoad()) return;
                if (!normalized) {
                    setProblem({ kind: 'error', reason: t('session.sharing.failedToDecrypt') });
                    setIsLoading(false);
                    return;
                }

                setDataset({
                    home,
                    signedIn,
                    withConsent,
                    share: data,
                    decryptedMetadata: e2eeMetadata,
                    ...reducePublicShareTranscript(null, normalized, e2eePresentationAgentState, messagesData.hasMore === false),
                    agentState: e2eePresentationAgentState,
                    sessionEncryption,
                    hasMore,
                    nextBeforeSeq,
                    loadGeneration,
                    tokenParam: requestedTokenParam,
                });
                setIsLoading(false);
                return;
            }
        } catch {
            if (!isCurrentLoad() || !isSameHome(getActiveServerSnapshot(), home)) return;
            setProblem({ kind: 'error', reason: t('errors.operationFailed') });
            setIsLoading(false);
        } finally {
            await reader.close();
        }
    }, [home, tokenParam]);

    useEffect(() => {
        const visit = visitRef.current;
        let superseded = false;
        void (async () => {
            const sameVisit = visit?.home === home && visit.tokenParam === tokenParam && await visit.signIn === authToken;
            // The App's sign-in and connection follow a change of Home. Reading again would use up another visit of a
            // limited link, so only a visit that did not reach its Home starts over.
            if (superseded || (sameVisit && !visit.unavailable)) return;
            await load(sameVisit && consentedRef.current);
        })();
        return () => { superseded = true; };
    }, [activeHome.carrier, activeHome.runtimeOrigin, authToken, home, load, tokenParam]);
    useEffect(() => () => {
        loadGenerationRef.current += 1;
        visitRef.current = null;
        admittedVisitRef.current = null;
    }, []);

    const loadOlder = useCallback(async (): Promise<TranscriptOlderPageLoadResult> => {
        const current = datasetRef.current;
        if (current?.home !== home || current.tokenParam !== tokenParam) {
            return { loaded: 0, hasMore: true, status: 'not_ready' };
        }
        if (!current.hasMore || current.nextBeforeSeq === null) {
            return { loaded: 0, hasMore: false, status: 'no_more' };
        }
        // The page grant issued by the share read is reused for every page: paging is one
        // authorized visit, not a new use per screenful.
        const headers: Record<string, string> = {};
        const accessToken = current.share.messagesAccessToken;
        if (typeof accessToken === 'string' && accessToken.trim().length > 0) {
            headers[PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER] = accessToken;
        }
        const isCurrentDataset = () => (
            datasetRef.current === current
            && loadGenerationRef.current === current.loadGeneration
        );
        let reader: PublicShareReader | null = null;
        try {
            reader = await openPublicShareReader(current.home, current.signedIn);
            const response = await reader.read(buildPublicShareMessagesPath({
                token: current.tokenParam,
                withConsent: current.withConsent,
                beforeSeq: current.nextBeforeSeq,
            }), headers);
            if (!isCurrentDataset()) {
                return { loaded: 0, hasMore: true, status: 'not_ready' };
            }
            if (!response.ok) {
                return { loaded: 0, hasMore: true, status: 'retryable_error' };
            }
            const page = (await response.json()) as PublicShareMessagesResponse;
            if (!isCurrentDataset()) {
                return { loaded: 0, hasMore: true, status: 'not_ready' };
            }
            const pageMessages = Array.isArray(page.messages) ? page.messages : null;
            if (!pageMessages) {
                return { loaded: 0, hasMore: true, status: 'retryable_error' };
            }
            const agentId = readSessionPresentationAgentId({
                metadata: current.decryptedMetadata,
                metadataLayoutVersion: current.share.session.metadataLayoutVersion,
            });
            const normalizedPage = current.sessionEncryption
                ? await normalizeEncryptedPublicShareMessages(
                    current.sessionEncryption,
                    pageMessages,
                    agentId,
                )
                : await normalizePlainPublicShareMessages(pageMessages, agentId);
            if (!isCurrentDataset()) {
                return { loaded: 0, hasMore: true, status: 'not_ready' };
            }
            if (!normalizedPage) {
                return { loaded: 0, hasMore: true, status: 'retryable_error' };
            }
            const hasMore = page.hasMore === true;
            const nextBeforeSeq = typeof page.nextBeforeSeq === 'number'
                ? page.nextBeforeSeq
                : null;
            setDataset({
                ...current,
                ...reducePublicShareTranscript(current, normalizedPage, current.agentState, page.hasMore === false),
                hasMore,
                nextBeforeSeq,
            });
            return {
                loaded: normalizedPage.length,
                hasMore,
                status: hasMore && nextBeforeSeq !== null ? 'loaded' : 'no_more',
            };
        } catch {
            if (!isCurrentDataset() || !isSameHome(getActiveServerSnapshot(), current.home)) {
                return { loaded: 0, hasMore: true, status: 'not_ready' };
            }
            return { loaded: 0, hasMore: true, status: 'retryable_error' };
        } finally {
            await reader?.close();
        }
    }, [home, tokenParam]);

    const hasCurrentPublishedDataset = dataset?.tokenParam === tokenParam && dataset.home === home;
    const publicDatasetKey = dataset && hasCurrentPublishedDataset
        ? `public-share:${dataset.share.session.id}:${dataset.loadGeneration}`
        : null;

    const question = dataset === null && consentInfo?.requiresConsent ? consentInfo : null;
    if ((isLoading && !question) || (dataset !== null && !hasCurrentPublishedDataset)) {
        return (
            <View style={styles.center}>
                <ActivitySpinner size="large" color={theme.colors.text.link} />
            </View>
        );
    }

    // The connect family with the shared link at the end of the line: consent is its question, and a link that leads
    // nowhere is its problem, with one way on and Go to Home.
    // The frame's own Back (the sheet's close when signed in): this route draws no bar of its own.
    const leaveLink = () => safeRouterBack({ router, fallbackHref: '/' });
    if (problem) {
        const goHome = { testID: 'public-share-go-home', label: t('terminal.goToHome'), onPress: leaveHome };
        const retry = { testID: 'public-share-retry', label: t('surfaceState.tryAgain'), onPress: () => { void load(consentedRef.current); }, iconName: null };
        if (problem.kind === 'unavailable') {
            // The Home by the same label Connect uses for it ("this Home" while it has no name), never its address.
            const homeLabel = resolveHomeSentenceLabel(getServerProfileById(home.serverId), home.serverId);
            return (
                <ConnectFamilyFrame
                    testID="public-share-home-unavailable"
                    end="link"
                    phase="problem"
                    problem
                    title={t('welcome.homeUnreachableTitle', { home: homeLabel })}
                    subtitle={t('session.sharing.shareNotCheckedBody', { home: homeLabel })}
                    primary={retry}
                    secondary={goHome}
                    onBack={leaveLink}
                />
            );
        }
        const title = problem.kind === 'metadata_privacy_upgrade_required'
            ? t('shareSheet.publicLink.ownerUpdateRequired')
            : problem.kind === 'transcript_unavailable'
                ? t('externalSessions.sharingTranscriptUnavailableTitle')
                : problem.kind === 'gone' ? t('session.sharing.shareNotFound') : t('common.error');
        const canRetry = problem.kind === 'metadata_privacy_upgrade_required' || problem.retryable === true;
        return (
            <ConnectFamilyFrame
                testID="public-share-problem"
                end="link"
                phase="problem"
                problem
                title={title}
                subtitle={problem.kind === 'gone' ? t('session.sharing.shareNotFoundBody') : problem.reason}
                primary={canRetry ? retry : { ...goHome, iconName: null }}
                secondary={canRetry ? goHome : undefined}
                onBack={leaveLink}
            />
        );
    }

    if (question) {
        const name = question.owner ? formatAccountDisplayName(question.owner) : null;
        return (
            <ConnectFamilyFrame
                testID="public-share-consent"
                end="link"
                phase={isLoading ? 'running' : 'ready'}
                title={name ? t('session.sharing.openNamedSession', { name }) : t('session.sharing.openSharedSession')}
                subtitle={t('session.sharing.consentNotice', { name: name ?? t('accountDisplay.unnamed') })}
                primary={{
                    testID: 'public-share-accept',
                    label: isLoading ? t('session.sharing.openingSession') : t('session.sharing.acceptAndView'),
                    onPress: () => { void load(true); },
                    loading: isLoading,
                    disabled: isLoading,
                }}
                secondary={isLoading ? undefined : { testID: 'public-share-cancel', label: t('session.sharing.dontOpen'), onPress: leaveLink }}
                onBack={leaveLink}
            />
        );
    }

    if (!dataset || !publicDatasetKey) {
        return null;
    }

    const { share, decryptedMetadata } = dataset;
    const ownerName = formatAccountDisplayName(share.owner) ?? t('accountDisplay.unnamed');
    const sessionName = readSessionTitleInMetadata(decryptedMetadata) || decryptedMetadata?.path || t('session.sharing.session');

    return (
        <>
            <View style={{ flex: 1 }}>
                <PaneHeaderScrollScope>
                {/* The header takes its own room, so it can grow with large text without covering the transcript. */}
                <PaneHeader
                    testID="share-header"
                    title={sessionName}
                    subtitle={t('session.sharing.sharedBy', { name: ownerName })}
                    navigation={{ onBack: () => router.back(), includeTopInset: true }}
                />
                <View style={{ flex: 1 }}>
                    <PublicShareTranscript
                        key={publicDatasetKey}
                        dataset={dataset}
                        datasetKey={publicDatasetKey}
                        loadOlder={loadOlder}
                    />
                </View>
                </PaneHeaderScrollScope>
            </View>
        </>
    );
});

const styles = StyleSheet.create(() => ({
    center: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
    },
}));
