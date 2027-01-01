import * as React from 'react';
import { Platform } from 'react-native';
import { router as appRouter } from 'expo-router';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ArtifactSignedInLinkOpenedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { isDesignArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { HostedJoinedArtifact } from '@/sync/api/plugins/data/hostedWebArtifactBinary';
import { getArtifactUseTargetV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { resolveArtifactOpenRoute } from '@/components/artifacts/artifactBrowserModel';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { resolveSignInRouteReturningTo } from '@/auth/routing/signInRouteReturningTo';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { captureArtifactSignedInLinkSecret, holdArtifactSignedInLinkSecret, takePendingArtifactSignedInLinkSecret } from '@/utils/url/artifactSignedInLinkSecret';
import { describeBotTemplateOpenRefusal, readBotTemplateOpenRefusal, type BotTemplateOpenRefusal } from '@/components/sessions/bots/templates/botTemplateOpenRefusal';
import { presentActionExecutionFailure, resolveActionExecutionFailureTitle } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

const Recipient = React.lazy(() => import('@/components/sessions/bots/templates/BotTemplateRecipientScreen')
    .then(module => ({ default: module.BotTemplateRecipientScreen })));

const Studio = React.lazy(() => import('@/components/appShell/plugins/PluginAppPageScreen')
    .then(module => ({ default: module.PluginAppPageScreen })));

type OpenedRecipient = Readonly<{ binding: ServerCredentialAccountScopeBinding }> & (
    | Readonly<{ kind: 'bot_template'; value: ArtifactSignedInLinkOpenedV1 }>
    | Readonly<{ kind: 'design'; pluginId: string; localId: string; subPath: string; joinedArtifact: HostedJoinedArtifact }>
);

/** The link's key and opened release remain with this mounted surface. */
export function ArtifactSignedInLinkScreen(props: Readonly<{ lookupId: string; serverId?: string }>) {
    const activeScope = useActiveServerAccountScope();
    const router = useRouter();
    const execution = useMountedActionExecution(props.serverId ?? activeScope?.serverId);
    const [secret] = React.useState(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hash) {
            return captureArtifactSignedInLinkSecret({ lookupId: props.lookupId, url: window.location.href,
                replaceUrl: path => window.history.replaceState(window.history.state, '', path) });
        }
        return takePendingArtifactSignedInLinkSecret(props.lookupId);
    });
    const signedOut = useOptionalAuth()?.isAuthenticated === false;
    const secretMounted = React.useRef(false);
    const heldForSignIn = React.useRef(false);
    React.useEffect(() => {
        secretMounted.current = true;
        return () => {
            secretMounted.current = false;
            // React replays effects on the same mounted surface in development.
            // Retire custody only after that synchronous replay can reclaim it.
            queueMicrotask(() => { if (!secretMounted.current && !heldForSignIn.current) secret?.dispose(); });
        };
    }, [secret]);
    const [opened, setOpened] = React.useState<OpenedRecipient | null>(null);
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<'reopen' | BotTemplateOpenRefusal | ActionExecuteFailure | null>(null);
    const openedCurrent = Boolean(opened && opened.binding === execution.binding && execution.isCurrent());
    React.useEffect(() => {
        if (!opened) return;
        const discardOpened = () => { setOpened(null); setFailure('reopen'); };
        if (!openedCurrent) { discardOpened(); return; }
        const retirement = opened.binding.onRetire(discardOpened);
        return () => retirement.dispose();
    }, [opened, openedCurrent]);
    const signIn = () => {
        if (!secret) return;
        heldForSignIn.current = true;
        holdArtifactSignedInLinkSecret(props.lookupId, secret);
        appRouter.replace(resolveSignInRouteReturningTo({
            path: `/share/artifact/${encodeURIComponent(props.lookupId)}`, homeId: getActiveServerId() || null }) as never);
    };
    const open = async () => {
        if (!execution.ready || !secret || pending || failure) return;
        setPending(true);
        try {
            const result = await execution.execute('artifact.public_link.join', { lookupId: props.lookupId }, { confirmed: true,
                executorOptions: { consumeArtifactSignedInLinkSecret: secret.consumeSecret,
                    onArtifactSignedInLinkOpened: async (value, readBinary, readOwnerDisplayName) => {
                        const { artifact } = value;
                        const binding = execution.binding;
                        if (!execution.isCurrent() || !binding) return;
                        if (getArtifactUseTargetV1(artifact, 'signed_in').kind === 'bot_template') {
                            setOpened({ kind: 'bot_template', value, binding });
                            return;
                        }
                        // Whoever opens the link to their own Design gets the Design itself, not what others see of it.
                        if (isDesignArtifactKindV1(artifact.header.kind) && artifact.ownerAccountId !== binding.scope.accountId) {
                            const [design, ownerDisplayName] = await Promise.all([import('@happier-dev/plugins-design/studio-paths'), readOwnerDisplayName()]);
                            if (!execution.isCurrent()) return;
                            const subPath = design.resolveDesignStudioArtifactPath(artifact.header.kind, artifact.artifactId);
                            if (subPath) {
                                setOpened({ kind: 'design', binding, pluginId: design.DESIGN_PLUGIN_ID, localId: design.DESIGN_STUDIO_ID,
                                    subPath, joinedArtifact: { scope: binding.scope, artifact, ownerDisplayName, readBinary } });
                                return;
                            }
                        }
                        router.replace(resolveArtifactOpenRoute({ id: artifact.artifactId, header: artifact.header,
                            rawHeader: artifact.header, sourceServerId: binding.scope.serverId }) as never);
                    } } });
            if (!result.ok && execution.isCurrent()) {
                const presentTypedFailure = result.errorCode === 'recipient_key_unavailable' || Boolean(resolveActionExecutionFailureTitle(result, ''));
                setFailure(presentTypedFailure ? result : readBotTemplateOpenRefusal(result) ?? 'reopen');
            }
        } catch { if (execution.isCurrent()) setFailure('reopen'); }
        finally { if (execution.isCurrent()) setPending(false); }
    };
    if (opened && openedCurrent) return <React.Suspense fallback={<SurfaceStateCard kind="loading" title={t('common.loading')} />}>
        {opened.kind === 'design'
            ? <Studio pluginId={opened.pluginId} localId={opened.localId} subPath={opened.subPath} joinedArtifact={opened.joinedArtifact} />
            : <Recipient source={{ kind: 'artifact', serverId: opened.binding.scope.serverId, artifactId: opened.value.source.artifactId }}
                serverId={opened.binding.scope.serverId} />}
    </React.Suspense>;
    const openingFailure = opened && !openedCurrent ? 'reopen' : failure;
    const typedFailure = openingFailure && typeof openingFailure === 'object' ? openingFailure : null;
    const presented = typedFailure ? presentActionExecutionFailure(typedFailure, t('botTemplates.reopenLink'), {
        closedCodesOnly: true, detailsAudience: 'recipient', safeToRetry: typedFailure.effectAttempted === false,
    }) : null;
    return <ItemList>
        <SurfaceStateCard kind={openingFailure || !secret ? 'error' : 'empty'} title={t('botTemplates.signedInLink')}
            testID={typedFailure ? 'artifact-signed-in-link-refusal' : undefined}
            reason={presented?.reason ?? (typeof openingFailure === 'string' && openingFailure !== 'reopen'
                ? describeBotTemplateOpenRefusal(openingFailure) : openingFailure || !secret ? t('botTemplates.reopenLink')
                : !execution.ready ? t('botTemplates.signInRequired') : t('botTemplates.signedInLinkOpen'))}
            detail={presented ? t('botTemplates.reopenLink') : undefined}
            diagnosticCode={typedFailure?.errorCode}
            diagnosticDetail={presented?.technicalDetails.filter(line => line.key !== 'code').map(line => `${line.label}: ${line.value}`).join('\n')}
            action={secret && signedOut && !openingFailure ? { testID: 'artifact-signed-in-link-sign-in', label: t('localServices.publicPreview.landing.signInCta'),
                invitation: true, onPress: signIn } : secret && !openingFailure ? { testID: 'artifact-signed-in-link-open', label: t('common.open'), invitation: true,
                busy: pending, disabled: !execution.ready || pending, onPress: () => { void open(); } } : undefined} />
    </ItemList>;
}
