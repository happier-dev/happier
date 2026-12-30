import * as React from 'react';

import type { InteractionTransientQuestionArtifactReferenceV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';
import type { PluginUiProposeAnswerRequestV1 } from '@happier-dev/protocol/plugins/ui';

import { resolveHostedFrameHostOrigin } from '@/components/ui/surfaces/framed/hostOrigin';
import { HostedHtmlSurfaceAdapter, type CallerHostedHtmlRuntime } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { isHostedInlineDocumentFrameAvailable } from '@/components/ui/surfaces/hostedHtml/hostedInlineDocumentFrameCapability';
import { useCallerHostedHtmlRuntimeAccount } from '@/components/ui/surfaces/hostedHtml/useCallerHostedHtmlRuntimeAccount';
import { resolveScopedPluginSettingsServerIdentity } from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import {
    useServerCredentialAccountScopeBinding,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ArtifactHtmlPreview } from '@/sync/domains/artifacts/artifactTypes';
import { readArtifactViewThroughAction } from '@/sync/ops/actions/lazyDefaultActionExecutor';

import { createQuestionPageRequestController } from './questionPageRequestController';

type QuestionPageFramePhase = 'loading' | 'unavailable' | 'ready';
type QuestionPageFrameProps = Readonly<{
    sessionId: string;
    serverId: string;
    /** Exact occurrence and question, supplied by the owning editor. */
    questionKey: string;
    title: string;
    page: InteractionTransientQuestionArtifactReferenceV1;
    isSecret?: boolean;
    initial: PluginUiProposeAnswerRequestV1 & { choices?: readonly { id: string; label: string }[] };
    onProposal: (proposal: PluginUiProposeAnswerRequestV1) => boolean;
    onHeight?: (height: number) => void;
    onPhaseChange?: (phase: QuestionPageFramePhase) => void;
    testID?: string;
}>;

type OpenedPage = Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    artifactId: string;
    bodyVersion: number;
    html: ArtifactHtmlPreview | null;
}>;

export function QuestionPageFrame(props: QuestionPageFrameProps) {
    const { artifactId, bodyVersion } = props.page;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
    const [opened, setOpened] = React.useState<OpenedPage>();
    React.useEffect(() => {
        const account = binding;
        if (!account?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = account.onRetire(() => {
            controller.abort();
            setOpened(current => current?.binding === account ? undefined : current);
        });
        const publish = (html: ArtifactHtmlPreview | null): void => {
            if (!controller.signal.aborted) setOpened({ binding: account, artifactId, bodyVersion, html });
        };
        void readArtifactViewThroughAction(artifactId, account.scope, controller.signal, { bodyVersion }).then(
            result => publish(result?.htmlPreview ?? null),
            () => publish(null),
        );
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [artifactId, bodyVersion, binding]);
    const current = opened?.binding === binding && opened?.artifactId === artifactId
        && opened.bodyVersion === bodyVersion && binding?.isCurrent() ? opened : undefined;
    const accountMode = useCallerHostedHtmlRuntimeAccount(binding);
    const hostOrigin = resolveHostedFrameHostOrigin();
    const serverIdentityId = binding ? resolveScopedPluginSettingsServerIdentity(binding.serverId) : null;
    const frameAvailable = Boolean(hostOrigin && serverIdentityId) && isHostedInlineDocumentFrameAvailable();
    const fallbackPhase = current?.html && frameAvailable && accountMode.status === 'ready'
        ? null
        : current?.html === null || accountMode.status === 'unavailable'
            || (binding === null && resolution.kind !== 'resolving')
            || (binding !== null && !frameAvailable)
            ? 'unavailable'
            : 'loading';
    React.useEffect(() => {
        if (fallbackPhase !== null) props.onPhaseChange?.(fallbackPhase);
    }, [fallbackPhase, props.onPhaseChange]);

    if (!frameAvailable || !current?.html || !binding || accountMode.status !== 'ready' || !hostOrigin || !serverIdentityId) return null;
    const frameKey = JSON.stringify([binding.serverId, binding.accountId, binding.revision, props.sessionId,
        props.questionKey, artifactId, bodyVersion, props.isSecret === true]);
    return <OpenedQuestionPage key={frameKey} {...props} binding={binding} html={current.html}
        recordRevision={frameKey} serverIdentityId={serverIdentityId} hostOrigin={hostOrigin} accountEncryptionMode={accountMode.mode} />;
}

function OpenedQuestionPage(props: QuestionPageFrameProps & Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    html: ArtifactHtmlPreview;
    recordRevision: string;
    serverIdentityId: string;
    hostOrigin: string;
    accountEncryptionMode: CallerHostedHtmlRuntime['accountEncryptionMode'];
}>) {
    const [input] = React.useState(() => {
        const { choices, values, freeText, note } = props.initial;
        return {
            questionKey: props.questionKey,
            title: props.title,
            choices: choices?.map(choice => ({ ...choice })) ?? [],
            initial: props.isSecret ? {} : {
                ...(values === undefined ? {} : { values: [...values] }),
                ...(freeText === undefined ? {} : { freeText }),
                ...(note === undefined ? {} : { note }),
            },
        };
    });
    const onProposal = React.useRef(props.onProposal);
    onProposal.current = props.onProposal;
    const { binding, serverIdentityId, hostOrigin, accountEncryptionMode } = props;
    const runtime = React.useMemo<CallerHostedHtmlRuntime>(() => ({
        serverIdentityId,
        hostOrigin,
        accountEncryptionMode,
        accountId: binding.accountId,
        purpose: 'questionPage',
        admittedHostMethods: [],
        lifetime: binding,
        createRequestController: () => createQuestionPageRequestController(proposal => onProposal.current(proposal)),
    }), [binding, serverIdentityId, hostOrigin, accountEncryptionMode]);
    return <HostedHtmlSurfaceAdapter
        sessionId={props.sessionId}
        title={props.title}
        recordRevision={props.recordRevision}
        approvalSubject={props.questionKey}
        source={props.html.bundle}
        requestedCapabilities={props.html.bundle.requestedCapabilities}
        input={input}
        target={{ kind: 'session', sessionId: props.sessionId }}
        runtime={runtime}
        onIntrinsicHeightChange={props.onHeight}
        onFramePhaseChange={props.onPhaseChange}
        testID={props.testID ?? 'question-page-frame'}
    />;
}
