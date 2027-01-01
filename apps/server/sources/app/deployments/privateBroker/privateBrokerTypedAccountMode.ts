import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { hostedBrokerPluginDeclarations } from '@happier-dev/protocol/broker/hostedBrokerPluginDeclarations.generated';

type Declaration = Readonly<{
    actions: Readonly<Record<string, Readonly<{ authenticationModeIds: Readonly<Record<string, readonly string[]>> }>>>;
    oauth: Readonly<Record<string, readonly string[]>>;
    operatorApp?: string;
}>;

const declarations: Readonly<Record<string, Declaration>> = hostedBrokerPluginDeclarations;

/** An installed Account key supported by the Broker's typed entry path. */
export function isBrokerTypedAccountModeV1(service: QualifiedConnectedAccountServiceRef, mode: string): boolean {
    const { pluginId, localId } = service;
    if (!Object.hasOwn(declarations, pluginId)) return false;
    const declaration = declarations[pluginId]!;
    if (declaration.operatorApp !== undefined
        || (Object.hasOwn(declaration.oauth, localId) && declaration.oauth[localId]?.includes(mode))) return false;
    return Object.values(declaration.actions).some(({ authenticationModeIds }) =>
        Object.hasOwn(authenticationModeIds, localId) && authenticationModeIds[localId]?.includes(mode));
}
