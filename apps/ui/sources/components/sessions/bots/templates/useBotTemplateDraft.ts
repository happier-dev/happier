import * as React from 'react';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { BotTemplateInstantiateResultV1Schema,
    BotTemplateStartRefusalDetailsV1Schema, type BotTemplateSavedSetupV1,
    type BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { BotTemplateContentV1, BotTemplateMcpNeedV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { prepareBotTemplateSetupV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { readSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { projectSessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { Modal } from '@/modal';
import type { ValueRefV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { storage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionSpawnNewActionExecutor } from '@/sync/ops/actions/sessionSpawnNewAction';
import type { NewSessionDraftBotTemplateV1 } from '@/components/sessions/new/newSessionDraftSeed';
import type { BotDraftNeed, BotDraftNeedInputs, BotTemplateDraftModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { readNewSessionDraftFromRepository, writeNewSessionBotTemplateToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import { selectBotTemplateMcpSecretInput } from './selectBotTemplateMcpSecretInput';
import { parseRecipeInputEdit, recipeInputEditor, recipeInputs, useBotTemplateSoftwareSetup } from './useBotTemplateSoftwareSetup';
import { BotTemplateSetupDraftPatchSchema, useBotTemplateDraftCommands } from './useBotTemplateDraftCommands';

const PET_FEATURES = ['pets.companion', 'pets.sync'] as const;
const NO_SOFTWARE_NEEDS: BotTemplateContentV1['needs']['software'] = [];
const EMPTY_SETUP: BotTemplateSetupSelectionsV1 = { software: [], accounts: [], mcpServers: [] };
type ResumeSend = (leaveRequiredNeedsOpen?: true) => Promise<void>;
type HeldSend = Readonly<{ send: ResumeSend; reject(): void }>;
type NeedValue = BotDraftNeedInputs['value'];
type SetupNeed = BotDraftNeed & Readonly<{ needKey: string }>;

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

export function useBotTemplateDraft({ address: openedAddress, draftId, scope, serverId, machineId, computer }: Readonly<{
    address?: NewSessionDraftBotTemplateV1;
    draftId: string;
    scope?: ServerAccountScope | null;
    serverId?: string | null;
    machineId: string | null;
    computer: BotTemplateDraftModel['computer'];
}>) {
    const draftServerId = scope?.serverId;
    const draftAccountId = scope?.accountId;
    const hasAddress = Boolean(openedAddress);
    const subscribe = React.useCallback((listener: () => void) => draftServerId && draftAccountId && hasAddress
        ? subscribeSessionDraft({ serverId: draftServerId, accountId: draftAccountId }, { kind: 'newSession', draftId }, listener)
        : () => {}, [draftServerId, draftAccountId, draftId, hasAddress]);
    const readAddress = React.useCallback(() => draftServerId && draftAccountId && openedAddress
        ? readNewSessionDraftFromRepository({ scope: { serverId: draftServerId, accountId: draftAccountId }, draftId })?.botTemplate ?? openedAddress
        : openedAddress, [draftServerId, draftAccountId, draftId, openedAddress]);
    const address = React.useSyncExternalStore(subscribe, readAddress, readAddress);
    const { preview, failed, refusal, reload, execution } = useBotTemplateRecipient(openedAddress?.source, serverId ?? undefined);
    const [changed, setChanged] = React.useState(false);
    const [sendHeld, setSendHeld] = React.useState(false);
    const [working, setWorking] = React.useState<string | null>(null);
    const heldSend = React.useRef<HeldSend | null>(null);
    const setup = address?.setup ?? EMPTY_SETUP;
    const readSetup = React.useCallback(() => readAddress()?.setup ?? EMPTY_SETUP, [readAddress]);
    const changeSetup = React.useCallback((next: BotTemplateSetupSelectionsV1) => {
        const previous = readAddress();
        if (scope && previous) writeNewSessionBotTemplateToRepository({ scope, draftId, botTemplate: { ...previous, setup: next } });
    }, [draftId, scope, readAddress]);
    const savedSetup = React.useRef<{ key: string; value: BotTemplateSavedSetupV1 } | null>(null);
    const draftKey = JSON.stringify([scope, draftId, address?.source]);
    const releaseKey = JSON.stringify([draftKey, address?.version, address?.revision]);
    const activeRelease = React.useRef(releaseKey);
    activeRelease.current = releaseKey;
    React.useEffect(() => {
        setChanged(false);
    }, [draftKey]);
    React.useEffect(() => {
        savedSetup.current = null;
        setSendHeld(false);
        setWorking(null);
        return () => {
            heldSend.current?.reject();
            heldSend.current = null;
        };
    }, [releaseKey]);

    const petDecisions = useFeatureDecisions(PET_FEATURES, { scopeKind: 'spawn', serverId: address ? serverId ?? undefined : undefined });
    const petsAvailable = Boolean(serverId) && petDecisions['pets.companion']?.state === 'enabled'
        && petDecisions['pets.sync']?.state === 'enabled';
    const content = preview?.release.content;
    const hasUpkeep = content?.pausedWorkflows?.some(workflow => workflow.kind === 'memoryUpkeep');
    const scopedStart = useServerScopedMachine(serverId, hasUpkeep ? machineId : null,
        machine => machine?.access?.sessionStart === 'scoped');
    const changeSoftware = React.useCallback((software: BotTemplateSetupSelectionsV1['software']) => {
        changeSetup({ ...(readAddress()?.setup ?? EMPTY_SETUP), software });
    }, [changeSetup, readAddress]);
    const software = useBotTemplateSoftwareSetup({ needs: content?.needs.software ?? NO_SOFTWARE_NEEDS,
        value: setup.software, onChange: changeSoftware, machineId, machineOnline: computer.state === 'ready',
        serverId: serverId ?? null, execution });
    useBotTemplateDraftCommands({
        kind: 'setup',
        enabled: Boolean(address && preview && !failed),
        isCurrent: () => Boolean(address && preview && !failed) && activeRelease.current === releaseKey && execution.isCurrent(),
        read: () => ({
            source: preview?.source,
            expectedVersion: preview?.release.version,
            ...(preview?.revision ? { expectedRevision: preview.revision } : {}),
            selections: readSetup(),
        }),
        patch: input => {
            const parsed = BotTemplateSetupDraftPatchSchema.safeParse(input);
            if (!parsed.success || !content) return false;
            if (parsed.data.selections !== undefined) {
                try {
                    prepareBotTemplateSetupV1(content.needs, parsed.data.selections, true);
                } catch {
                    return false;
                }
                changeSetup(parsed.data.selections);
            }
            return true;
        },
    });
    const needs: readonly SetupNeed[] = React.useMemo(() => {
        if (!content) return [];
        return [
            ...content.needs.software.map((need, index): SetupNeed => {
                const fact = software.facts[index];
                const selection = setup.software.find(item => item.key === need.key)?.selection;
                const recipe = software.recipeFor(need);
                const defaults = recipeInputs(recipe);
                const defaultsValid = software.isSelectionValid(need.key, { action: 'install', inputs: defaults });
                const install = selection?.action === 'install' ? selection : undefined;
                const selectedValid = install && software.isSelectionValid(need.key, install);
                const foundWithDefaults = fact?.status === 'found' && defaultsValid
                    && (!install || sameStrictJsonValue(install.inputs, defaults));
                const editor = recipe && !foundWithDefaults ? recipeInputEditor(recipe, install ? install.inputs : defaults) : null;
                return {
                    key: `software:${need.key}`, needKey: need.key, kind: 'software', name: need.name, purpose: need.purpose, requirement: need.requirement,
                    state: selectedValid || (need.requirement === 'optional' && foundWithDefaults) ? 'ready'
                        : fact?.status === 'found' && editor ? 'needsInput'
                        : fact?.status === 'found' && (software.catalogPending || foundWithDefaults) ? 'checking'
                        : fact?.status === 'missing' ? 'missing' : 'unknown',
                    canRepair: Boolean(recipe) && execution.ready && computer.state === 'ready',
                    ...(editor ? { inputs: { hints: editor.hints, value: editor.value, isComplete: value => {
                        const inputs = parseRecipeInputEdit(value, install?.inputs);
                        return inputs !== undefined && software.isSelectionValid(need.key, { action: 'install', inputs });
                    } } } : {}),
                };
            }),
            ...content.needs.connectedAccounts.map((need): SetupNeed => ({
                key: `account:${need.key}`, needKey: need.key, kind: 'account', name: need.name, purpose: need.purpose, serviceId: need.serviceId,
                requirement: need.requirement, state: working === `account:${need.key}` ? 'working'
                    : setup.accounts.some(item => item.key === need.key && item.selection.action === 'connect') ? 'ready' : 'missing',
                canRepair: execution.ready && Boolean(resolveQualifiedConnectedAccountServiceKey(need.serviceId)),
            })),
            ...content.needs.mcpServers.map((need): SetupNeed => {
                const selection = setup.mcpServers.find(item => item.key === need.key)?.selection;
                const inputs = selection?.action === 'bind' ? selection.inputs : {};
                const fields = mcpInputFields(need);
                const value = Object.fromEntries(fields.flatMap(({ key, hint }) => {
                    const input = inputs[key];
                    return input?.t === 'literal' ? [[hint.path, input.v] as const] : [];
                }));
                const missing = need.definition.inputs.some(input => input.required && !inputs[input.key]);
                return {
                    key: `mcp:${need.key}`, needKey: need.key, kind: 'mcp', name: need.name, purpose: need.purpose, requirement: need.requirement,
                    state: working === `mcp:${need.key}` ? 'working'
                        : selection?.action === 'bind' && !missing ? 'ready' : 'missing',
                    canRepair: execution.ready,
                    ...(need.requirement === 'optional' && selection?.action === 'bind' && fields.length === 0
                        ? { onRemove: () => {
                            const current = readSetup();
                            changeSetup({ ...current, mcpServers: current.mcpServers.filter(item => item.key !== need.key) });
                        } } : {}),
                    ...(fields.length ? { inputs: { hints: { fields: fields.map(({ hint }) => hint) }, value,
                        isComplete: value => readMcpTextBindings(fields, value) !== null } } : {}),
                };
            }),
        ];
    }, [changeSetup, computer.state, content, execution.ready, readSetup, software, setup.accounts, setup.mcpServers, setup.software, working]);
    const nextRequiredNeed = needs.find(need => need.requirement === 'required' && need.state !== 'ready')?.key;
    const checkingRequiredSoftware = needs.some(need => need.kind === 'software' && need.requirement === 'required' && need.state === 'checking');
    const askedAtSend = sendHeld && !checkingRequiredSoftware ? nextRequiredNeed ?? null : null;
    const resume = React.useCallback((leaveRequiredNeedsOpen?: true) => {
        const pending = heldSend.current;
        if (!pending) return;
        heldSend.current = null;
        setSendHeld(false);
        void pending.send(leaveRequiredNeedsOpen);
    }, []);
    React.useEffect(() => {
        if (sendHeld && !nextRequiredNeed) resume();
    }, [sendHeld, nextRequiredNeed, resume]);
    const repair = async (key: string, value?: NeedValue) => {
        const row = needs.find(need => need.key === key);
        if (!row?.canRepair || row.state === 'working') return;
        const needKey = row.needKey;
        let next: BotTemplateSetupSelectionsV1;
        if (row.kind === 'software') {
            const need = content?.needs.software.find(item => item.key === needKey);
            if (!need || activeRelease.current !== releaseKey || !execution.isCurrent()) return;
            const selected = readSetup().software.find(item => item.key === needKey)?.selection;
            const inputs = value === undefined ? undefined : parseRecipeInputEdit(value, selected?.action === 'install' ? selected.inputs : undefined);
            const install = value === undefined ? software.defaultInstall(need)
                : inputs === undefined ? null : { action: 'install' as const, inputs };
            if (!install || value !== undefined && !software.isSelectionValid(needKey, install)) return;
            next = { ...readSetup(), software: [
                ...readSetup().software.filter(item => item.key !== needKey), { key: needKey, selection: install },
            ] };
        } else if (row.kind === 'account' && row.serviceId) {
            const service = parseQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceKey(row.serviceId));
            if (!service || !execution.binding) return;
            setWorking(key);
            try {
                const outcome = await presentConnectSheet({ scope: execution.binding.scope, service, intent: 'link' });
                if (activeRelease.current !== releaseKey || !execution.isCurrent() || outcome.kind === 'dismissed') return;
                next = { ...readSetup(), accounts: [
                    ...readSetup().accounts.filter(item => item.key !== needKey),
                    { key: needKey, selection: { action: 'connect', binding: { source: 'connected', selection: 'profile', profileId: outcome.account.accountId } } },
                ] };
            } finally {
                if (activeRelease.current === releaseKey) setWorking(null);
            }
        } else if (row.kind === 'mcp') {
            const need = content?.needs.mcpServers.find(item => item.key === needKey);
            const binding = execution.binding;
            if (!need || !binding) return;
            const selected = readSetup().mcpServers.find(item => item.key === needKey)?.selection;
            let inputs = { ...(selected?.action === 'bind' ? selected.inputs : {}) };
            if (value !== undefined) {
                const fields = mcpInputFields(need);
                const typed = readMcpTextBindings(fields, value);
                if (!typed) return;
                for (const { key } of fields) delete inputs[key];
                inputs = { ...inputs, ...typed };
            }
            const missing = need.definition.inputs.filter(input => input.required && !inputs[input.key]);
            if (missing.some(input => !input.secret) || !execution.isCurrent()) return;
            setWorking(key);
            try {
                for (const input of missing) {
                    const value = await selectBotTemplateMcpSecretInput({ scope: binding.scope, label: input.label });
                    if (!value || activeRelease.current !== releaseKey || !execution.isCurrent()) return;
                    inputs[input.key] = value;
                }
                next = { ...readSetup(), mcpServers: [
                    ...readSetup().mcpServers.filter(item => item.key !== needKey),
                    { key: needKey, selection: { action: 'bind', inputs } },
                ] };
            } finally {
                if (activeRelease.current === releaseKey) setWorking(null);
            }
        } else {
            return;
        }
        changeSetup(next);
    };
    const requestSend = (send: ResumeSend, reject: () => void): Promise<void> => {
        if (!address) return send();
        if (!preview || failed) {
            reject();
            return Promise.resolve();
        }
        if (!nextRequiredNeed) return send();
        return new Promise((resolve, fail) => {
            heldSend.current?.reject();
            heldSend.current = {
                reject: () => { reject(); resolve(); },
                send: async leaveRequiredNeedsOpen => {
                    try {
                        await send(leaveRequiredNeedsOpen);
                        resolve();
                    } catch (error) { fail(error); }
                },
            };
            setSendHeld(true);
        });
    };
    const execute = (leaveRequiredNeedsOpen?: true, personWillSendFirstInput?: true): SessionSpawnNewActionExecutor => async (creation, context) => {
        if (!address || !preview || !execution.binding || !execution.isCurrent()
            || execution.binding.scope.accountId !== context.expectedAccountId) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed', effectAttempted: false };
        }
        const instructions = readAddress()?.instructions;
        const key = JSON.stringify([releaseKey, creation.title]);
        const saved = savedSetup.current?.key === key ? savedSetup.current.value : undefined;
        const overrideInstructions = instructions !== undefined && (saved !== undefined
            || instructions !== readRoleInlineInstructionsV1(preview.release.content.startsAs.role.instructions));
        const result = await execution.execute(BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, {
            source: address.source, expectedVersion: address.version,
            ...(address.revision ? { expectedRevision: address.revision } : {}),
            creation: projectSessionSpawnNewActionAuthoringInputV2(creation),
            ...(personWillSendFirstInput ? { personWillSendFirstInput } : {}),
            ...(leaveRequiredNeedsOpen ? { leaveRequiredNeedsOpen } : {}),
            ...(overrideInstructions ? { instructions } : {}),
            setup: petsAvailable ? readSetup() : { ...readSetup(), pet: false },
            ...(saved ? { savedSetup: saved } : {}),
            ...(creation.title ? { name: creation.title } : {}),
            ...(creation.identity?.botFace ? { face: creation.identity.botFace } : {}),
        }, { confirmed: true, actionRequestId: context.actionRequestId, signal: context.signal });
        if (!result.ok) {
            const partial = BotTemplateStartRefusalDetailsV1Schema.safeParse(result.details);
            if (partial.success) {
                if (activeRelease.current === releaseKey && execution.isCurrent()) savedSetup.current = { key, value: partial.data.savedSetup };
                const { details: _copyDetails, ...refused } = result;
                return { ...refused, effectAttempted: false,
                    ...(partial.data.refusal === undefined ? {} : { details: partial.data.refusal }) };
            }
            if (result.errorCode === 'version_mismatch') {
                const replacement = await reload();
                if (replacement && scope && activeRelease.current === releaseKey && execution.isCurrent()) {
                    writeNewSessionBotTemplateToRepository({ scope, draftId, botTemplate: {
                        source: replacement.source, version: replacement.release.version,
                        ...(replacement.revision ? { revision: replacement.revision } : {}),
                    } });
                    setChanged(true);
                }
            }
            return result;
        }
        savedSetup.current = null;
        const parsed = BotTemplateInstantiateResultV1Schema.parse(result.result);
        const { petOutcome, ...spawned } = parsed.type === 'success' ? parsed : { ...parsed, petOutcome: undefined };
        if (petOutcome?.kind === 'added') storage.getState().upsertAccountPet(petOutcome.pet);
        if (content?.pet && petOutcome && petOutcome.kind !== 'added') {
            const bot = creation.title || content.identity.name;
            Modal.alert(petOutcome.kind === 'library_full' ? t('petShare.copyLibraryFull', { bot })
                : petOutcome.kind === 'pet_sync_off' ? t('petShare.copySyncOff', { bot })
                    : t('petShare.copyCouldNotAdd', { name: content.pet.name, bot }));
        }
        return { ok: true, result: readSessionSpawnNewActionResultV1(spawned) };
    };
    const model: BotTemplateDraftModel | undefined = address ? {
        status: failed ? 'unavailable' : preview ? 'ready' : 'loading',
        ...(failed ? { refusal: { reason: refusal ?? 'unavailable', ...(refusal ? {} : { retry: () => { void reload(); } }) } } : {}),
        name: content?.identity.name ?? '',
        version: address.version, authorName: preview?.presentation?.ownerDisplayName,
        changed, acknowledgeChange: () => setChanged(false),
        ...(content?.pet ? { pet: { name: content.pet.name,
            included: petsAvailable && setup.pet !== false,
            ...(!petsAvailable ? { disabled: true, disabledReason: t('petShare.copyRowUnavailable') } : {}),
            onChange: included => {
                if (petsAvailable) changeSetup({ ...readSetup(), pet: included });
            } } } : {}),
        computer: checkingRequiredSoftware ? { ...computer, state: 'checking' } : computer, needs,
        ...(hasUpkeep ? { upkeep: scopedStart ? 'startsOff' : 'followsSetting' } : {}),
        repair: (key, value) => { void repair(key, value); },
        askedAtSend,
        repairAndSend: value => { if (askedAtSend) void repair(askedAtSend, value); },
        sendAnyway: () => resume(true),
    } : undefined;
    return {
        model, requestSend,
        execute: address ? execute : undefined,
        instructions: address ? { value: address.instructions ?? (content ? readRoleInlineInstructionsV1(content.startsAs.role.instructions) : ''),
            onChange: instructions => {
                const previous = readAddress();
                if (scope && previous) writeNewSessionBotTemplateToRepository({ scope, draftId, botTemplate: { ...previous, instructions } });
            } } : undefined,
    };
}
