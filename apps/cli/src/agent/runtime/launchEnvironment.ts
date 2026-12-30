import { AgentLaunchEnvironmentV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { AgentLaunchEnvironment } from '@happier-dev/plugin-sdk/agents/runtime';

import { WITHHELD_SESSION_ACCOUNT } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { buildScopedProcessEnv, normalizeUnsetEnvKeys, stripUnsetEnvironmentVariables, type ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { projectInheritedConnectedServiceEnvironment } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { readProviderOwnedEnvironmentKeys } from '@/plugins/runtime/providerBindings/invocationAccess';
import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { finalizeSessionChildEnvironment, isSessionStackEnvironmentKey } from '@/session/runtime/control/finalizeSessionChildEnvironment';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';

import { readWithheldHostEnvironmentNames } from '@/daemon/spawn/withheldHostEnvironment';

type AgentSignInDeclaration = Pick<ResolvedAgentContribution, 'cliMetadata'> & Readonly<{
    definition?: Pick<ResolvedAgentContribution['definition'], 'providerRequirements'>;
}>;

/**
 * A picked account, key or Provider is the Agent's only sign-in. These are the names under which
 * the Agent reads any other one, its address, or a switch to another cloud, so an exported value
 * can't compete with the picked one, redirect it or replace it when it fails. A launch that has
 * something picked unsets them; with nothing picked the Agent itself decides.
 */
export function readProviderNamesOfPickedLaunch(
    agents: readonly (AgentSignInDeclaration | null | undefined)[],
    supplied: Readonly<Record<string, string>>,
): readonly string[] {
    return [...new Set(agents.flatMap(agent => {
        const requirements = AgentProviderRequirementsV1Schema.safeParse(agent?.definition?.providerRequirements);
        return [...agent?.cliMetadata?.auth.environmentVariables ?? [],
            ...(requirements.success ? readProviderOwnedEnvironmentKeys(requirements.data.authIsolation) : [])];
    }))].filter(name => !Object.hasOwn(supplied, name));
}

/**
 * Whether a start's own values pick the Agent's sign-in. A secret, account or Provider value picks
 * it under any name above; a plain variable only under a name that holds a sign-in, so a Preset
 * that sets just an address keeps the person's own sign-in working behind that address.
 */
export function picksAgentSignIn(
    agents: readonly (AgentSignInDeclaration | null | undefined)[],
    start: Readonly<{ plain?: Readonly<Record<string, string | undefined>>; secretNames: readonly string[] }>,
): boolean {
    return agents.some(agent => agent?.cliMetadata?.auth.environmentVariables?.some(name => start.plain?.[name]?.trim()))
        || readProviderNamesOfPickedLaunch(agents, {}).some(name => start.secretNames.includes(name));
}

/** Whether one of the start's connected accounts signs in this Agent, and not only a tool beside it. */
export function hasAgentConnectedAccount(
    agent: Readonly<{ identity?: Readonly<{ pluginId: string; localId: string }> }> | null | undefined,
    bindings: readonly Readonly<{ purpose: Readonly<{ consumer: Readonly<{ pluginId: string; localId: string }> }> }>[] | undefined,
): boolean {
    const identity = agent?.identity;
    return identity !== undefined && (bindings ?? []).some(({ purpose: { consumer } }) =>
        consumer.pluginId === identity.pluginId && consumer.localId === identity.localId);
}

/**
 * An account or Provider picked for this start wins over the Preset's saved key for the same
 * sign-in: the key stays out of the launch. Its other secrets stay.
 */
export function withoutReplacedPresetKeys(
    agents: readonly (AgentSignInDeclaration | null | undefined)[],
    environment: Readonly<Record<string, string>>,
    secretNames: readonly string[],
): Record<string, string> {
    const signInNames = new Set(readProviderNamesOfPickedLaunch(agents, {}));
    return Object.fromEntries(Object.entries(environment).filter(([name]) => !secretNames.includes(name) || !signInNames.has(name)));
}

/** Whether the Agent starts without the key, or its address, that its person saved for it or exported. */
export function leavesOwnSignInOut(
    agents: readonly (AgentSignInDeclaration | null | undefined)[],
    own: Readonly<Record<string, string | undefined>>,
    launched: Readonly<Record<string, string | undefined>>,
): boolean {
    return readProviderNamesOfPickedLaunch(agents, {}).some(name => own[name]?.trim() && own[name] !== launched[name]);
}

/** Prepare the authored environment and the inherited names the Agent must never receive. */
export function prepareAgentLaunchEnvironment(input: Readonly<{
    processEnv: ProcessEnvInput;
    environment: ProcessEnvInput;
    pickedSignIn?: Readonly<{
        agents: readonly (AgentSignInDeclaration | null | undefined)[];
        values: Readonly<Record<string, string>>;
    }>;
    connectedAccountUnsets?: readonly string[];
    providerUnsets?: readonly string[];
    hostSignIn: Readonly<{ kind: 'own' }> | Readonly<{
        kind: 'withheld';
        agentCliPathKey?: string;
        windowsRequesterProfile?: string;
    }>;
}>) {
    const providerUnsets = [
        ...input.providerUnsets ?? [],
        ...(input.pickedSignIn ? readProviderNamesOfPickedLaunch(input.pickedSignIn.agents, input.pickedSignIn.values) : []),
    ];
    const selectedUnsets = [...input.connectedAccountUnsets ?? [], ...providerUnsets];
    const authored = stripUnsetEnvironmentVariables(input.environment, selectedUnsets);
    if (input.hostSignIn.kind === 'withheld' && process.platform === 'win32' && input.hostSignIn.windowsRequesterProfile) {
        authored.USERPROFILE = input.hostSignIn.windowsRequesterProfile;
    }
    const withheld = input.hostSignIn.kind === 'withheld' ? readWithheldHostEnvironmentNames({
        processEnv: input.processEnv, launchEnvironment: authored, agentCliPathKey: input.hostSignIn.agentCliPathKey,
    }) : [];
    const unset = normalizeUnsetEnvKeys([...selectedUnsets, ...withheld]);
    return {
        values: authored,
        unset,
        providerUnsets,
    };
}

/**
 * The environment of a person's own Session or Run: everything they exported on their computer,
 * as when they start the Agent by hand, without Happier's own controls and without what was
 * prepared for another launch. Names a launch must not get arrive as unsets: a picked sign-in's
 * competitors (above) and, for anybody but the computer's owner, every host value
 * (`withheldHostEnvironment.ts`).
 */
export function resolveNativeAgentLaunchEnvironment(input: Readonly<{
    processEnv: Readonly<NodeJS.ProcessEnv>;
    environmentVariables?: Readonly<Record<string, string>>;
    unsetEnvironmentVariables?: readonly string[];
    platform?: NodeJS.Platform;
}>): AgentLaunchEnvironment {
    const platform = input.platform ?? process.platform;
    const defined = Object.fromEntries(Object.entries(input.processEnv)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    const inherited = projectInheritedConnectedServiceEnvironment(defined, platform);
    const inheritedEnvironment = Object.fromEntries(Object.entries(finalizeSessionChildEnvironment({
        environment: inherited.values, stackProcessKind: null,
    })).filter(([key]) => !isSessionStackEnvironmentKey(key)));
    // A Session started without its person's sign-in keeps saying so to the `happier` commands its Agent runs.
    for (const [key, value] of Object.entries(defined)) {
        const name = platform === 'win32' ? key.toUpperCase() : key;
        if (name === 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE' && value === WITHHELD_SESSION_ACCOUNT) inheritedEnvironment[key] = value;
    }
    const selectedUnsets = normalizeUnsetEnvKeys(input.unsetEnvironmentVariables, platform);
    const values = buildScopedProcessEnv({
        baseEnv: inheritedEnvironment,
        explicitEnv: input.environmentVariables,
        unsetEnvKeys: selectedUnsets,
        platform,
    });
    const unset = normalizeUnsetEnvKeys([
        ...selectedUnsets,
        ...inherited.unset.filter(key => !Object.hasOwn(values, key)),
    ], platform);
    return AgentLaunchEnvironmentV1Schema.parse({ values, unset });
}
