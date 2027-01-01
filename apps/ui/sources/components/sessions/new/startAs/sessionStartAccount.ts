import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionStartProvenanceV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { presentSessionRouteSource, type resolveSessionRoutePresentation } from '@/providers/session/resolveSessionRoutePresentation';

type Source = SessionStartProvenanceV1['target'];

/** The account a start's model runs through, named as the composer names it. */
export type SessionStartAccount = Readonly<{
    value: string;
    /** A Team's key pays, so the line says that. */
    paidBy?: true;
    source?: Source;
    /** It was chosen together with the model and has the model's source. */
    withModel?: true;
    /** The person's own single account, whose usage can be known here. A pool or somebody else's account has none. */
    usageRef?: QualifiedConnectedAccountRef;
    /** The model of the start, when it names one: some limits count for some models only. */
    modelId?: string;
}>;

/** Null for the Agent's own sign-in and for a route nothing names: neither is a choice worth a line. */
export function readSessionStartAccount(input: Readonly<{
    route: ReturnType<typeof resolveSessionRoutePresentation>;
    modelId: string | null | undefined;
    native: Parameters<typeof presentSessionRouteSource>[1];
    bindings: ConnectedServiceBindingsV2 | null;
    sourcesByServiceId?: Readonly<Record<string, Source | undefined>>;
    teamKey?: Readonly<{ teamName: string | null; keyName: string | null }> | null;
}>): SessionStartAccount | null {
    const shown = presentSessionRouteSource(input.route, input.native);
    if (shown?.kind !== 'source') return null;
    const { applied } = input.route;
    if (applied.kind === 'team') {
        return input.teamKey?.teamName
            ? { value: joinHappierFacts(input.teamKey.teamName, input.teamKey.keyName), paidBy: true, withModel: true }
            : { value: shown.source, withModel: true };
    }
    const modelTarget = applied.kind === 'provider' ? applied.connectedAccountBindings?.[0]?.target : undefined;
    if (applied.kind === 'provider' && !modelTarget) return { value: shown.source, withModel: true };
    const modelService = modelTarget && buildQualifiedPluginContributionKey(modelTarget.kind === 'account' ? modelTarget.account.service : modelTarget.service);
    const used = Object.entries(input.bindings?.bindingsByServiceId ?? {})
        .filter(([service, binding]) => binding.source !== 'native' && (!modelService || service === modelService));
    const sources = new Set(used.map(([service]) => input.sourcesByServiceId?.[service]));
    const [only] = used.length === 1 ? used : [];
    const service = only && parseQualifiedPluginContributionKey(only[0]);
    return {
        value: shown.source,
        // Several accounts from different places have no one source.
        source: sources.size === 1 ? [...sources][0] : undefined,
        ...(service && only[1].source === 'connected' && only[1].selection === 'profile'
            ? { usageRef: { service, accountId: only[1].profileId }, ...(input.modelId ? { modelId: input.modelId } : {}) } : {}),
    };
}
