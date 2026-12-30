import * as React from 'react';
import type { BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { BotTemplateContentV1, BotTemplateMcpNeedV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { isQualifiedConnectedAccountProfileUsableV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ValueRefV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { BotDraftNeed, BotDraftNeedInputs } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { useQualifiedConnectedAccountTargetPresentations, type QualifiedConnectedAccountPresentationTarget } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { getConnectedAccountAuthentication, getConnectedServiceRegistrySnapshot, resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { selectBotTemplateMcpSecretInput } from './selectBotTemplateMcpSecretInput';

export const EMPTY_BOT_TEMPLATE_SETUP: BotTemplateSetupSelectionsV1 = { software: [], accounts: [], mcpServers: [] };
type NeedValue = BotDraftNeedInputs['value'];
type SetupUpdate = (current: BotTemplateSetupSelectionsV1) => BotTemplateSetupSelectionsV1;

function mcpInputFields(need: BotTemplateMcpNeedV1) {
    return need.definition.inputs.flatMap((input, index) => input.secret ? [] : [{
        key: input.key,
        hint: { path: `input${index}`, title: input.label, description: input.purpose, widget: 'text' as const, required: input.required },
    }]);
}

function readMcpTextBindings(fields: ReturnType<typeof mcpInputFields>, value: NeedValue): Record<string, ValueRefV1> | null {
    const entries: [string, ValueRefV1][] = [];
    for (const { key, hint } of fields) {
        const text = value[hint.path];
        if (typeof text === 'string' && text !== '') entries.push([key, { t: 'literal', v: text }]);
        else if (hint.required) return null;
    }
    return Object.fromEntries(entries);
}

export function useBotTemplateNeeds({ content, setup, onChange, execution, working: [working, setWorking] }: Readonly<{
    content: BotTemplateContentV1 | undefined;
    setup: BotTemplateSetupSelectionsV1;
    onChange: (update: SetupUpdate) => void;
    execution: Pick<ReturnType<typeof useMountedActionExecution>, 'binding' | 'ready' | 'isCurrent'>;
    working: readonly [string | null, (key: string | null) => void];
}>): { needs: BotDraftNeed[]; repair: (key: string, value?: NeedValue) => Promise<void> } {
    const { binding, ready, isCurrent } = execution;
    const accountNeeds = React.useMemo(() => (content?.needs.connectedAccounts ?? []).map(need => {
        const key = `account:${need.key}`;
        const serviceKey = resolveQualifiedConnectedAccountServiceKey(need.serviceId);
        const service = parseQualifiedPluginContributionKey(serviceKey);
        const selection = setup.accounts.find(item => item.key === need.key)?.selection;
        return { need, key, serviceKey, service, selection };
    }), [content?.needs.connectedAccounts, setup.accounts]);
    const targets = React.useMemo(() => accountNeeds.flatMap(({ key, service, selection }): QualifiedConnectedAccountPresentationTarget[] => {
        if (!service || selection?.action !== 'connect' || selection.binding.source !== 'connected'
            || selection.binding.selection !== 'profile') return [];
        return [{ key, target: { kind: 'account', account: { service, accountId: selection.binding.profileId } } }];
    }), [accountNeeds]);
    const { accounts, presentationsByKey } = useQualifiedConnectedAccountTargetPresentations({
        binding, targets, readAccounts: accountNeeds.some(({ service }) => service !== null), allowProfileFetch: false,
    });
    const projectedRegistry = useProjectedConnectedServicesRegistry();
    const registry = React.useMemo(() => binding ? getConnectedServiceRegistrySnapshot(binding.scope) : projectedRegistry,
        [binding, projectedRegistry]);
    const accountsByNeed = React.useMemo(() => {
        const now = Date.now();
        return accountNeeds.map(entry => {
            const authentication = entry.service && getConnectedAccountAuthentication(entry.service, registry);
            const usable = authentication ? accounts.filter(profile => buildQualifiedPluginContributionKey(profile.ref.service) === entry.serviceKey
                && isQualifiedConnectedAccountProfileUsableV4({ profile, authentication, now })) : [];
            return { ...entry, usable };
        });
    }, [accountNeeds, accounts, registry]);

    const accountRows = React.useMemo(() => accountsByNeed.map(({ need, key, service, selection, usable }): BotDraftNeed => {
        const selected = selection?.action === 'connect';
        const presentation = presentationsByKey[key];
        return {
            key, kind: 'account', name: need.name, purpose: need.purpose, serviceId: need.serviceId, requirement: need.requirement,
            state: working === key ? 'working' : selected ? 'ready' : 'missing',
            canRepair: ready && service !== null,
            ...(usable.length ? { alreadyConnected: true } : {}),
            ...(selected && presentation && !presentation.targetMissing ? { connectedAs: presentation.primaryLabel } : {}),
            ...(selected ? { onRemove: () => {
                if (isCurrent()) onChange(current => ({ ...current, accounts: current.accounts.filter(item => item.key !== need.key) }));
            } } : {}),
        };
    }), [accountsByNeed, presentationsByKey, ready, isCurrent, working, onChange]);

    const mcpNeeds = React.useMemo(() => (content?.needs.mcpServers ?? []).map(need => {
        const key = `mcp:${need.key}`;
        const selection = setup.mcpServers.find(item => item.key === need.key)?.selection;
        const inputs = selection?.action === 'bind' ? selection.inputs : {};
        return { need, key, selection, inputs, fields: mcpInputFields(need) };
    }), [content?.needs.mcpServers, setup.mcpServers]);
    const mcpRows = React.useMemo(() => mcpNeeds.map(({ need, key, selection, fields, inputs }): BotDraftNeed => {
        const value = Object.fromEntries(fields.flatMap(({ key, hint }) => {
            const input = inputs[key];
            return input?.t === 'literal' ? [[hint.path, input.v] as const] : [];
        }));
        const missing = need.definition.inputs.some(input => input.required && !inputs[input.key]);
        return {
            key, kind: 'mcp', name: need.name, purpose: need.purpose, requirement: need.requirement,
            state: working === key ? 'working' : selection?.action === 'bind' && !missing ? 'ready' : 'missing',
            canRepair: ready,
            ...(need.requirement === 'optional' && selection?.action === 'bind' && fields.length === 0 ? { onRemove: () => {
                if (isCurrent()) onChange(current => ({ ...current, mcpServers: current.mcpServers.filter(item => item.key !== need.key) }));
            } } : {}),
            ...(fields.length ? { inputs: { hints: { fields: fields.map(({ hint }) => hint) }, value,
                isComplete: value => readMcpTextBindings(fields, value) !== null } } : {}),
        };
    }), [mcpNeeds, ready, isCurrent, working, onChange]);

    const needs = React.useMemo(() => [...accountRows, ...mcpRows], [accountRows, mcpRows]);
    const repair = async (key: string, value?: NeedValue) => {
        if (!binding || !ready || working === key || !isCurrent()) return;
        const account = accountsByNeed.find(entry => entry.key === key);
        if (account?.service) {
            const select = (profileId: string) => onChange(current => ({ ...current, accounts: [
                ...current.accounts.filter(item => item.key !== account.need.key),
                { key: account.need.key, selection: { action: 'connect', binding: { source: 'connected', selection: 'profile', profileId } } },
            ] }));
            if (account.usable.length === 1) {
                select(account.usable[0].ref.accountId);
                return;
            }
            setWorking(key);
            try {
                const outcome = await presentConnectSheet({ scope: binding.scope, service: account.service, intent: 'link' });
                if (isCurrent() && outcome.kind !== 'dismissed') select(outcome.account.accountId);
            } finally {
                if (isCurrent()) setWorking(null);
            }
            return;
        }
        const mcp = mcpNeeds.find(entry => entry.key === key);
        if (!mcp) return;
        const { need, fields } = mcp;
        let inputs = { ...mcp.inputs };
        if (value !== undefined) {
            const typed = readMcpTextBindings(fields, value);
            if (!typed) return;
            for (const { key } of fields) delete inputs[key];
            inputs = { ...inputs, ...typed };
        }
        const missing = need.definition.inputs.filter(input => input.required && !inputs[input.key]);
        if (missing.some(input => !input.secret)) return;
        setWorking(key);
        try {
            for (const input of missing) {
                const value = await selectBotTemplateMcpSecretInput({ scope: binding.scope, label: input.label });
                if (!value || !isCurrent()) return;
                inputs[input.key] = value;
            }
            onChange(current => ({ ...current, mcpServers: [
                ...current.mcpServers.filter(item => item.key !== need.key),
                { key: need.key, selection: { action: 'bind', inputs } },
            ] }));
        } finally {
            if (isCurrent()) setWorking(null);
        }
    };
    return { needs, repair };
}
