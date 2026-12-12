import * as React from 'react';
import type { BotTemplateInstance, BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { isBundledBotTemplateSource } from '@happier-dev/plugins-bot-templates/catalog';
import { BotTemplateFollowResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { t } from '@/text';
import { describeRegistrySourceFailure, type RegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import { buildBotTemplateRecipientRoute } from './botTemplateRecipientDestination';
import { useBotTemplateFollowState, type BotTemplateFollowOffer } from './useBotTemplateFollowOffer';

const PluginFollowOffer = React.lazy(() => import('./BotTemplatePluginFollowOffer'));

export type BotTemplateRecipientInfoPresentation = Readonly<{
    name: string | null;
    author: string | null;
    availableVersion: string | null;
    review: () => void;
    details: React.ReactNode;
}>;

export function BotTemplateRecipientInfo({ instance: suppliedInstance, serverId, sessionRef, renderTemplate }: Readonly<{
    instance: BotTemplateInstance; serverId: string; sessionRef: BotTemplateSourceSessionRefV1;
    renderTemplate?: (facts: BotTemplateRecipientInfoPresentation) => React.ReactNode;
}>) {
    const router = useRouter();
    const key = JSON.stringify([sessionRef, suppliedInstance]);
    const [settled, setSettled] = React.useState<Readonly<{ key: string; instance: BotTemplateInstance }> | null>(null);
    const instance = settled?.key === key ? settled.instance : suppliedInstance;
    const follow = useBotTemplateFollowState(instance);
    const displayedInstance = React.useMemo<BotTemplateInstance>(() => instance.source.kind === 'artifact' && follow.registrySource
        ? { ...instance, v: 2, source: follow.registrySource } : instance, [instance, follow.registrySource]);
    const review = () => router.pushRetainingCurrent(buildBotTemplateRecipientRoute(displayedInstance.source, serverId, sessionRef) as Href);
    const present = (current: BotTemplateFollowOffer | null, failure?: Readonly<{ status: RegistryFailureStatus | null }>) => {
        const availableVersion = instance.follow && current?.offer === 'available' ? current.version : null;
        const restricted = failure?.status?.state === 'restricted';
        const details = <>
        <Item testID="bot-template-source" title={t('botTemplateRecipient.source')}
            onPress={() => router.pushRetainingCurrent(buildBotTemplateRecipientRoute(displayedInstance.source, serverId) as Href)} />
        <Item testID="bot-template-accepted-preview" title={t('botTemplateRecipient.acceptedVersion', { version: instance.acceptedVersion })}
            onPress={() => router.pushRetainingCurrent(buildBotTemplateRecipientRoute({ kind: 'artifact', ...instance.acceptedBase }, serverId) as Href)} />
        <Item title={t('botTemplateRecipient.follow')} subtitle={instance.follow ? undefined : t('botTemplateRecipient.independentCopy')}
            detail={t(instance.follow ? 'common.on' : 'common.off')} mode="info" showChevron={false} />
        {failure ? <Item testID="bot-template-update-refusal"
            title={t(restricted ? 'capabilities.store.community.listing.restrictedTitle' : 'common.update')}
            subtitle={describeRegistrySourceFailure(failure.status)} mode="info" showChevron={false} /> : null}
        {instance.follow && !restricted && current?.offer !== 'current' && current?.offer !== 'skipped' && (!renderTemplate || !availableVersion)
            ? <Item testID="bot-template-review-updates"
                title={t(availableVersion ? 'botTemplateRecipient.updatesTitle' : 'botTemplateRecipient.reviewUpdates')}
                onPress={review} /> : null}
        {instance.follow ? <StopFollowing sessionRef={sessionRef} onStopped={instance => setSettled({ key, instance })} /> : null}
        </>;
        return renderTemplate ? renderTemplate({ name: current?.name ?? null, author: current?.author ?? null, availableVersion, review, details }) : details;
    };
    return displayedInstance.follow && (displayedInstance.source.kind === 'registry'
        || displayedInstance.source.kind === 'plugin' && !isBundledBotTemplateSource(displayedInstance.source))
        ? <React.Suspense fallback={present(null)}><PluginFollowOffer instance={{ ...displayedInstance, source: displayedInstance.source }} serverId={serverId}>
            {present}</PluginFollowOffer></React.Suspense> : present(follow.offer);
}

/** Stopping uses only the recipient's private instance, so an unavailable source cannot hide recovery. */
function StopFollowing(props: Readonly<{ sessionRef: BotTemplateSourceSessionRefV1; onStopped: (instance: BotTemplateInstance) => void }>) {
    const execution = useMountedActionExecution(props.sessionRef.serverId);
    const [busy, setBusy] = React.useState(false);
    const [errorCode, setErrorCode] = React.useState<string | null>(null);
    const stop = async () => {
        setBusy(true); setErrorCode(null);
        try {
            const result = await execution.execute('template.follow.stop', { sessionRef: props.sessionRef }, { confirmed: true });
            if (!execution.isCurrent()) return;
            const parsed = result.ok ? BotTemplateFollowResultV1Schema.safeParse(result.result) : null;
            if (parsed?.success) props.onStopped(parsed.data.instance);
            else setErrorCode(result.ok ? 'invalid_result' : result.errorCode ?? 'template_update_unavailable');
        } catch (error) {
            if (execution.isCurrent()) setErrorCode(readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'unexpected_error');
        } finally { if (execution.isCurrent()) setBusy(false); }
    };
    return <>
        {errorCode ? <SurfaceStateCard kind="error" title={t('botTemplates.unavailable')} diagnosticCode={errorCode} /> : null}
        <Item testID="bot-template-info-stop-following" title={t('botTemplateRecipient.stopFollowing')}
            disabled={busy || !execution.ready} onPress={() => { void stop(); }} showChevron={false} />
    </>;
}
