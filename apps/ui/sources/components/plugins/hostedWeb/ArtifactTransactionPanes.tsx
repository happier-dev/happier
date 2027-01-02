import * as React from 'react';
import { StyleSheet, View } from 'react-native';

import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import type { LocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/url';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readBundledHostedWebArtifactPolicy } from '@/sync/domains/plugins/availability/bundledAppExactArtifactSource';
import type { PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import type { PluginNativeArtifactResourceHandle } from '@/sync/domains/plugins/availability/nativeArtifactResource';
import type { PluginBrowserHostedWebArtifactHandle } from '@/sync/domains/plugins/availability/hostedWebArtifactLease';
import type { PluginAccountHostedArtifactPublicationResult } from '@/sync/domains/plugins/availability/accountHostedArtifactPublication';
import {
    issueActivePluginAccountHostedArtifactBrowserFrame,
    type ActivePluginAccountHostedArtifactBrowserFrameIssueInput,
    type ActivePluginAccountHostedArtifactBrowserFrameIssueResult,
} from '@/sync/api/plugins/availability/activePluginAccountHostedArtifactBrowserFrame';
import {
    createPluginUiHostedWebArtifactRequestFactsKey,
    PluginUiArtifactAdoptionOwner,
    type PluginUiArtifactAdoption,
    type PluginUiArtifactDaemonSource,
    type PluginUiHostedWebArtifactTechnicalAdmission,
} from '@/sync/domains/plugins/ui/artifactAdoption';
import { PluginHostedWebPane } from './PluginHostedWebPane';
import { resolveHostedWebFrameAvailability } from './hostedWebFrameCapability.web';
import { PluginHostedWebUnavailable } from './PluginHostedWebUnavailable';

function isNativeHostedArtifactPlatform(platform: LocalServicePreviewPlatform | undefined): boolean {
    return platform === 'ios' || platform === 'android' || platform === 'desktop';
}

type MountedHostedArtifact = Readonly<{
    key: string;
    adoption: PluginUiArtifactAdoption<'hostedWebNative', PluginNativeArtifactResourceHandle>
        | PluginUiArtifactAdoption<'hostedWebBrowser', PluginBrowserHostedWebArtifactHandle>;
    loadedRuntimeIdentity: Readonly<{
        pluginId: string;
        contributionId: string;
        artifactDigest: PluginUiHostedWebArtifactTechnicalAdmission['artifactGraph']['digest'];
    }>;
}>;

const artifactAdoptionStyles = StyleSheet.create({
    frame: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    pendingFrame: {
        ...StyleSheet.absoluteFill,
        opacity: 0,
    },
});

/**
 * Thin renderer consumer of the UI-sync Artifact adoption owner. It holds only
 * React presentation state; source selection, cache, technical admission, and
 * consumer retirement remain in their existing canonical owners.
 */
type PluginHostedWebArtifactAdoptionPaneProps = Readonly<{
    accountEncryptionMode: 'plain' | 'e2ee';
    paneProps: React.ComponentProps<typeof PluginHostedWebPane>;
    platform: LocalServicePreviewPlatform | undefined;
    reader: PluginAccountAvailabilityReader | null;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    exactArtifactSource: PluginUiArtifactDaemonSource | null;
    executionOrigin: PluginMachineExecutionOriginV1 | null;
    artifactSources: readonly PluginUiArtifactDaemonSource[];
    onAccountHosting: (completion: Promise<PluginAccountHostedArtifactPublicationResult>) => void;
    admission: PluginUiHostedWebArtifactTechnicalAdmission | null;
    renderAcquisitionFallback?: () => React.ReactNode;
    /** The bound surface controller remains the lifetime authority. */
    isCurrent: () => boolean;
}>;

export function PluginHostedWebArtifactAdoptionPane(props: PluginHostedWebArtifactAdoptionPaneProps): React.ReactElement {
    const [mountedArtifact, setMountedArtifact] = React.useState<MountedHostedArtifact | null>(null);
    const [pendingArtifact, setPendingArtifact] = React.useState<MountedHostedArtifact | null>(null);
    const pendingArtifactRef = React.useRef<MountedHostedArtifact | null>(null);
    const [unavailableDiagnosticCode, setUnavailableDiagnosticCode] = React.useState<string | null>(null);
    const [acquisitionRevision, setAcquisitionRevision] = React.useState(0);
    const [bundledPolicy, setBundledPolicy] = React.useState<Readonly<{
        pluginId: string;
        status: Awaited<ReturnType<typeof readBundledHostedWebArtifactPolicy>>['status'] | 'unavailable';
    }> | null>(null);
    const currentnessRef = React.useRef(props.isCurrent);
    currentnessRef.current = props.isCurrent;
    const isCurrent = React.useCallback(() => currentnessRef.current(), []);
    const ownerRef = React.useRef<PluginUiArtifactAdoptionOwner | null>(null);
    const nativePlatform = isNativeHostedArtifactPlatform(props.platform);
    const plainWeb = props.platform === 'web' && props.accountEncryptionMode === 'plain';
    const policyPluginId = plainWeb || props.renderAcquisitionFallback
        ? props.admission?.cacheIdentity.pluginId
        : undefined;
    const policyStatus = bundledPolicy?.pluginId === policyPluginId ? bundledPolicy?.status : undefined;
    const waitingForPolicy = policyPluginId !== undefined && policyStatus === undefined;
    React.useEffect(() => {
        if (!policyPluginId) return;
        let current = true;
        void readBundledHostedWebArtifactPolicy(policyPluginId).then(
            ({ status }) => { if (current) setBundledPolicy({ pluginId: policyPluginId, status }); },
            () => { if (current) setBundledPolicy({ pluginId: policyPluginId, status: 'unavailable' }); },
        );
        return () => { current = false; };
    }, [policyPluginId]);

    // Availability's exact Account link selects hosted delivery. A pending or
    // mounted byte document keeps its continuity when publication adds a link.
    // Managed package pages require the byte verifier before any frame mounts.
    const browserRequest = !mountedArtifact && !pendingArtifact && plainWeb && policyStatus === 'installed'
        ? readBrowserHostedArtifactFrameRequest({ reader: props.reader, admission: props.admission })
        : null;
    const nativeArtifactMountInstanceKey = nativePlatform ? props.paneProps.mountInstanceKey : undefined;
    const artifactRequestFactsKey = createPluginUiHostedWebArtifactRequestFactsKey({
        platform: props.platform,
        admission: props.admission,
    });

    const acquisitionEligible = !browserRequest && !waitingForPolicy && (nativePlatform || props.platform === 'web')
        && Boolean(props.reader && props.accountLifetime && props.admission);
    const acquisitionRouteKey = JSON.stringify({
        executionOrigin: props.executionOrigin,
        source: props.exactArtifactSource,
        sources: props.artifactSources,
    });
    const previousAcquisitionRouteKey = React.useRef(acquisitionRouteKey);
    React.useEffect(() => {
        const changed = previousAcquisitionRouteKey.current !== acquisitionRouteKey;
        previousAcquisitionRouteKey.current = acquisitionRouteKey;
        // A newly available route can recover a source-less attempt. Once bytes
        // have a pane, route resolution cannot retire that same document.
        if (changed && !mountedArtifact && !pendingArtifact) {
            setAcquisitionRevision((revision) => revision + 1);
        }
    }, [acquisitionRouteKey, mountedArtifact, pendingArtifact]);

    React.useEffect(() => {
        let active = true;
        setUnavailableDiagnosticCode(null);
        pendingArtifactRef.current = null;
        setPendingArtifact(null);

        if (!acquisitionEligible || !isCurrent()) {
            ownerRef.current?.retire('withdrawn');
            ownerRef.current = null;
            setMountedArtifact(null);
            setPendingArtifact(null);
            return () => {
                active = false;
            };
        }

        const owner = ownerRef.current ?? new PluginUiArtifactAdoptionOwner({ isCurrent });
        ownerRef.current = owner;

        void (async () => {
            let documentPlatform: 'web' | 'desktop' | undefined = props.platform === 'web' ? 'web' : undefined;
            if (props.platform === 'desktop') {
                const frame = await resolveHostedWebFrameAvailability();
                if (!active || !isCurrent()) return;
                if (frame?.kind !== 'available') {
                    setUnavailableDiagnosticCode(frame?.code ?? 'transport_unavailable');
                    return;
                }
                if (frame.capability.adapter === 'domIframe') documentPlatform = 'desktop';
            }
            const adoptionInput = {
                reader: props.reader!,
                executionOrigin: props.executionOrigin,
                artifactGraph: props.admission!.artifactGraph,
                cacheIdentity: props.admission!.cacheIdentity,
                accountLifetime: props.accountLifetime!,
                hostedWebPolicy: props.admission!.hostedWebPolicy,
                daemons: props.artifactSources,
                ...(props.admission!.daemonProjectionSelection
                    ? {
                        daemonProjectionSelection: {
                            ...props.admission!.daemonProjectionSelection,
                            isCurrent,
                        },
                    }
                    : {}),
                // The Artifact producer may use its incumbent verified cache
                // without a daemon. A daemon candidate needs the selected
                // transport; Account materialization provenance is optional.
                // Host never supplies app or Account byte-source adapters.
                ...(props.exactArtifactSource
                    ? {
                        daemon: props.exactArtifactSource,
                    }
                    : {}),
            };
            const acquired = documentPlatform
                ? await owner.adoptHostedWebBrowser({ ...adoptionInput, platform: documentPlatform })
                : await owner.adoptHostedWebNative(adoptionInput);
            if (acquired.kind !== 'available') {
                if (active && isCurrent()) {
                    setUnavailableDiagnosticCode(acquired.code);
                }
                return;
            }
            if (acquired.adoption.handle.accountHosting) props.onAccountHosting(acquired.adoption.handle.accountHosting);
            if (!active || !isCurrent()) {
                acquired.adoption.dispose();
                return;
            }
            const admission = props.admission!;
            const mounted = Object.freeze({
                key: JSON.stringify([artifactRequestFactsKey, acquisitionRevision]),
                adoption: acquired.adoption,
                loadedRuntimeIdentity: Object.freeze({
                    pluginId: admission.cacheIdentity.pluginId,
                    contributionId: admission.cacheIdentity.contributionId,
                    artifactDigest: admission.artifactGraph.digest,
                }),
            });
            pendingArtifactRef.current = mounted;
            setPendingArtifact(mounted);
        })().catch(() => {
            if (active && isCurrent()) setUnavailableDiagnosticCode('transport_unavailable');
        });

        return () => {
            active = false;
        };
    // Observation wrappers change on Availability pushes; their scope-bound
    // reader stays live. Document changes and unacquired route retries start acquisition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        props.accountLifetime,
        props.reader?.readCurrentArtifact,
        acquisitionRevision,
        isCurrent,
        nativeArtifactMountInstanceKey,
        artifactRequestFactsKey,
        acquisitionEligible,
    ]);

    React.useEffect(() => () => {
        pendingArtifactRef.current = null;
        ownerRef.current?.dispose();
        ownerRef.current = null;
    }, []);

    if (browserRequest) return <PluginHostedWebBrowserArtifactFramePane
        paneProps={props.paneProps}
        accountLifetime={props.accountLifetime}
        admission={props.admission}
        request={browserRequest}
        isCurrent={props.isCurrent}
    />;

    const retry = () => setAcquisitionRevision((revision) => revision + 1);
    const quickPreview = policyStatus === 'appPinned' && !mountedArtifact
        ? props.renderAcquisitionFallback?.()
        : null;
    const rejectCandidate = (mounted: MountedHostedArtifact, code: string) => {
        if (pendingArtifactRef.current !== mounted || !isCurrent()) return;
        pendingArtifactRef.current = null;
        mounted.adoption.fail(code);
        setPendingArtifact(null);
        setUnavailableDiagnosticCode(code);
    };
    const renderPane = (
        mounted: MountedHostedArtifact | null,
        candidate: boolean,
    ) => (
        <PluginHostedWebPane
            {...props.paneProps}
            nativeArtifactAdoption={mounted?.adoption.kind === 'hostedWebNative' ? mounted.adoption : null}
            browserArtifactAdoption={mounted?.adoption.kind === 'hostedWebBrowser' ? mounted.adoption : null}
            nativeArtifactLoadedRuntimeIdentity={mounted?.loadedRuntimeIdentity ?? null}
            unavailableDiagnosticCode={candidate ? null : unavailableDiagnosticCode}
            onUnavailableRetry={retry}
            {...(candidate && mounted ? {
                focusEligible: false,
                artifactCandidatePreparing: true,
                onArtifactCandidateReady: () => {
                    if (pendingArtifactRef.current !== mounted || !isCurrent()) return;
                    if (!mounted.adoption.commit()) {
                        rejectCandidate(mounted, 'load_failed');
                        return;
                    }
                    pendingArtifactRef.current = null;
                    setMountedArtifact(mounted);
                    setPendingArtifact(null);
                    setUnavailableDiagnosticCode(null);
                },
                onArtifactCandidateFailure: (code: string) => rejectCandidate(mounted, code),
            } : {})}
        />
    );
    // No source is expected while the admitted acquisition is still pending.
    // Keep terminal diagnostics for settled refusals, not this initial wait.
    if (!mountedArtifact && !pendingArtifact && unavailableDiagnosticCode === null
        && !quickPreview && (acquisitionEligible || waitingForPolicy) && isCurrent()) {
        return <BrowserFrameLoading testID="plugin-hosted-web-frame" />;
    }
    const unavailable = unavailableDiagnosticCode ? (
        <PluginHostedWebUnavailable
            diagnosticCode={unavailableDiagnosticCode}
            onRetry={retry}
            preferRetry={Boolean(quickPreview)}
            recoveryAction={props.paneProps.unavailableAction}
            webRecoveryAction={props.paneProps.webRecoveryAction}
        />
    ) : null;
    return (
        <>
            {quickPreview && unavailable ? <SurfaceStateSizeProvider size="line">{unavailable}</SurfaceStateSizeProvider> : unavailable}
            {quickPreview}
            {/* Keep the native parent when promotion removes opacity and changes presentation. */}
            {[mountedArtifact, pendingArtifact].filter((artifact) => artifact !== null).map((artifact) => {
                const candidate = artifact === pendingArtifact;
                const hidden = candidate && (mountedArtifact !== null || Boolean(quickPreview));
                return (
                    <View key={artifact.key} collapsable={false} pointerEvents={hidden ? 'none' : undefined}
                        aria-hidden={hidden || undefined}
                        accessibilityElementsHidden={hidden}
                        importantForAccessibility={hidden ? 'no-hide-descendants' : undefined}
                        style={hidden ? artifactAdoptionStyles.pendingFrame : artifactAdoptionStyles.frame}>
                        {renderPane(artifact, candidate)}
                    </View>
                );
            })}
            {!quickPreview && !mountedArtifact && !pendingArtifact && !unavailableDiagnosticCode ? renderPane(null, false) : null}
        </>
    );
}

type BrowserHostedArtifactFrameRequest = Omit<
    ActivePluginAccountHostedArtifactBrowserFrameIssueInput,
    'accountLifetime' | 'signal'
>;

/**
 * Availability selects the release coordinate; the generated projection
 * supplies the independently admitted Artifact graph. Browser capability
 * issuance proceeds only when those two owners agree exactly. This validates
 * their handoff without selecting bytes, a cache, or a transport fallback.
 */
function readBrowserHostedArtifactFrameRequest(input: Readonly<{
    reader: PluginAccountAvailabilityReader | null;
    admission: PluginUiHostedWebArtifactTechnicalAdmission | null;
}>): BrowserHostedArtifactFrameRequest | null {
    const { reader, admission } = input;
    if (!reader || !admission) return null;
    const { artifactGraph, cacheIdentity } = admission;
    if (
        artifactGraph.tier !== 'hostedWeb'
        || cacheIdentity.platform !== 'web'
        || cacheIdentity.artifactId !== artifactGraph.artifactId
        || cacheIdentity.artifactDigest !== artifactGraph.digest
    ) {
        return null;
    }

    let currentArtifact: ReturnType<PluginAccountAvailabilityReader['readCurrentArtifact']>;
    try {
        currentArtifact = reader.readCurrentArtifact({
            pluginId: cacheIdentity.pluginId,
            contributionId: cacheIdentity.contributionId,
            tier: artifactGraph.tier,
            platform: cacheIdentity.platform,
        });
    } catch {
        return null;
    }
    if (currentArtifact.kind !== 'available') return null;

    const selected = currentArtifact.artifact;
    if (!selected.accountArtifactId) return null;
    if (
        selected.pluginId !== cacheIdentity.pluginId
        || selected.contributionId !== cacheIdentity.contributionId
        || selected.artifactId !== artifactGraph.artifactId
        || selected.tier !== artifactGraph.tier
        || selected.platform !== cacheIdentity.platform
        || selected.digest !== artifactGraph.digest
        || selected.digest !== cacheIdentity.artifactDigest
    ) {
        return null;
    }

    return Object.freeze({
        release: Object.freeze({
            pluginId: selected.pluginId,
            version: selected.releaseVersion,
        }),
        slot: Object.freeze({
            contributionId: selected.contributionId,
            artifactId: selected.artifactId,
            tier: selected.tier,
            platform: selected.platform,
        }),
        expectedArtifactDigest: selected.digest,
    });
}

function browserHostedArtifactFrameRequestKey(
    request: BrowserHostedArtifactFrameRequest | null,
): string | null {
    if (!request) return null;
    return [
        request.release.pluginId,
        request.release.version,
        request.slot.contributionId,
        request.slot.tier,
        request.slot.platform,
        request.expectedArtifactDigest,
    ].join('\u001f');
}

/**
 * Browser-only presentation consumer for the issued Artifact capability URL.
 * Its state is mount-local and cleared on the incumbent Account retirement;
 * the issuer and server remain the sole capability/byte-source owners.
 */
function PluginHostedWebBrowserArtifactFramePane(props: Readonly<{
    paneProps: React.ComponentProps<typeof PluginHostedWebPane>;
    request: BrowserHostedArtifactFrameRequest;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    admission: PluginUiHostedWebArtifactTechnicalAdmission | null;
    /** The bound surface controller remains the lifetime authority. */
    isCurrent: () => boolean;
}>): React.ReactElement {
    const [frame, setFrame] = React.useState<ActivePluginAccountHostedArtifactBrowserFrameIssueResult | null>(null);
    const [pendingFrame, setPendingFrame] = React.useState<Extract<
        ActivePluginAccountHostedArtifactBrowserFrameIssueResult,
        { kind: 'available' }
    > | null>(null);
    const [candidateFailure, setCandidateFailure] = React.useState<string | null>(null);
    const pendingFrameRef = React.useRef(pendingFrame);
    pendingFrameRef.current = pendingFrame;
    const [expiredFrame, setExpiredFrame] = React.useState<Extract<
        ActivePluginAccountHostedArtifactBrowserFrameIssueResult,
        { kind: 'available' }
    > | null>(null);
    const [issuanceRevision, setIssuanceRevision] = React.useState(0);
    const currentnessRef = React.useRef(props.isCurrent);
    currentnessRef.current = props.isCurrent;
    const isCurrent = React.useCallback(() => currentnessRef.current(), []);
    const request = props.request;
    const requestRef = React.useRef(request);
    requestRef.current = request;
    const requestKey = browserHostedArtifactFrameRequestKey(request);
    const technicalAdmissionKey = createPluginUiHostedWebArtifactRequestFactsKey({
        platform: 'web',
        admission: props.admission,
    });
    const mountInstanceKey = props.paneProps.mountInstanceKey;

    React.useLayoutEffect(() => {
        const currentRequest = requestRef.current;
        const accountLifetime = props.accountLifetime;
        const controller = new AbortController();
        let mounted = true;
        const retire = () => {
            controller.abort();
            if (mounted) {
                setFrame(null);
                setPendingFrame(null);
                setExpiredFrame(null);
            }
        };

        if (!currentRequest || !accountLifetime || !accountLifetime.isCurrent() || !isCurrent()) {
            setFrame(null);
            setPendingFrame(null);
            setExpiredFrame(null);
            return () => {
                mounted = false;
                controller.abort();
            };
        }

        const retirement = accountLifetime.onRetire(retire);
        void issueActivePluginAccountHostedArtifactBrowserFrame({
            ...currentRequest,
            accountLifetime,
            signal: controller.signal,
        }).then((result) => {
            if (!mounted || controller.signal.aborted || !accountLifetime.isCurrent() || !isCurrent()) {
                return;
            }
            if (result.kind === 'available') {
                setPendingFrame(result);
                setCandidateFailure(null);
            } else {
                setCandidateFailure(result.code);
                setFrame((current) => current ?? result);
            }
        }).catch(() => {
            if (!mounted || controller.signal.aborted || !accountLifetime.isCurrent() || !isCurrent()) {
                return;
            }
            setCandidateFailure('transport_unavailable');
            setFrame((current) => current ?? Object.freeze({ kind: 'unavailable' as const, code: 'transport_unavailable' as const }));
        });

        return () => {
            mounted = false;
            controller.abort();
            retirement.dispose();
        };
    // These keys contain the issued coordinate and the existing technical
    // admission facts. `issuanceRevision` changes only when the user invokes
    // the unavailable state's Retry; expiry itself never starts renewal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        props.accountLifetime,
        issuanceRevision,
        isCurrent,
        mountInstanceKey,
        requestKey,
        technicalAdmissionKey,
    ]);

    const availableFrame = frame?.kind === 'available' ? frame : null;
    React.useEffect(() => {
        if (!availableFrame) return;
        const remainingMs = availableFrame.value.expiresAt - Date.now();
        if (remainingMs <= 0) {
            setExpiredFrame(availableFrame);
            return;
        }
        const timeout = setTimeout(
            () => {
                setExpiredFrame(availableFrame);
            },
            Math.min(remainingMs, 2_147_483_647),
        );
        return () => {
            clearTimeout(timeout);
        };
    }, [availableFrame]);
    const unavailableDiagnosticCode = candidateFailure ?? (availableFrame !== null && expiredFrame === availableFrame
        ? 'hosted_web_preview_expired'
        : frame?.kind === 'unavailable' ? frame.code : null);
    const appliedFrame = availableFrame !== null && expiredFrame !== availableFrame ? availableFrame : null;
    const retry = () => setIssuanceRevision((revision) => revision + 1);
    const renderFramePane = (
        candidate: Extract<ActivePluginAccountHostedArtifactBrowserFrameIssueResult, { kind: 'available' }> | null,
        pending: boolean,
    ) => (
        <PluginHostedWebPane
            {...props.paneProps}
            endpointUrl={candidate?.value.url ?? null}
            expiresAt={candidate?.value.expiresAt ?? null}
            opaqueArtifactFrame
            unavailableDiagnosticCode={pending ? null : unavailableDiagnosticCode}
            onUnavailableRetry={unavailableDiagnosticCode === null ? undefined : retry}
            {...(pending && candidate ? {
                focusEligible: false,
                artifactCandidatePreparing: true,
                onArtifactCandidateReady: () => {
                    if (pendingFrameRef.current !== candidate) return;
                    setFrame(candidate);
                    setPendingFrame(null);
                    setExpiredFrame(null);
                    setCandidateFailure(null);
                },
                onArtifactCandidateFailure: (code: string) => {
                    if (pendingFrameRef.current !== candidate) return;
                    setPendingFrame(null);
                    setCandidateFailure(code);
                },
            } : {})}
        />
    );
    if (frame === null && pendingFrame === null && unavailableDiagnosticCode === null
        && request !== null && props.accountLifetime?.isCurrent() && isCurrent()) {
        return <BrowserFrameLoading testID="plugin-hosted-web-frame" />;
    }
    return (
        <>
            {appliedFrame && unavailableDiagnosticCode ? (
                <PluginHostedWebUnavailable
                    diagnosticCode={unavailableDiagnosticCode}
                    onRetry={retry}
                    recoveryAction={props.paneProps.unavailableAction}
                />
            ) : null}
            {[appliedFrame, pendingFrame].filter((candidate) => candidate !== null).map((candidate) => {
                const pending = candidate === pendingFrame;
                const hidden = pending && appliedFrame !== null;
                return (
                    <View key={candidate.value.url} collapsable={false} pointerEvents={hidden ? 'none' : undefined}
                        style={hidden ? artifactAdoptionStyles.pendingFrame : artifactAdoptionStyles.frame}>
                        {renderFramePane(candidate, pending)}
                    </View>
                );
            })}
            {!appliedFrame && !pendingFrame ? renderFramePane(null, false) : null}
        </>
    );
}
