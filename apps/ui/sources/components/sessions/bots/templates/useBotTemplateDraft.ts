import * as React from 'react';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { BotTemplateInstantiateResultV1Schema,
    BotTemplateStartRefusalDetailsV1Schema, type BotTemplateSavedSetupV1,
    type BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { isBundledBotTemplateSource } from '@happier-dev/plugins-bot-templates/catalog';
import { prepareBotTemplateSetupV1, projectBotTemplateInitialTriggersV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { readRoleInlineInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { readSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { projectSessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { Modal } from '@/modal';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { storage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionSpawnNewActionExecutor } from '@/sync/ops/actions/sessionSpawnNewAction';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { NewSessionDraftBotTemplateV1 } from '@/components/sessions/new/newSessionDraftSeed';
import type { BotDraftInstructions, BotDraftNeed, BotDraftNeedInputs, BotTemplateDraftModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { readNewSessionDraftFromRepository, writeNewSessionBotTemplateToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import type { SessionSpawnNewInitialInputV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { canPrepareBotStartWhileOffline, readUiPreparedBirthTarget } from '@/sync/ops/actions/preparedSessionBirth';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import { EMPTY_BOT_TEMPLATE_SETUP, useBotTemplateNeeds } from './useBotTemplateNeeds';
import { parseRecipeInputEdit, recipeInputEditor, recipeInputs, useBotTemplateSoftwareSetup } from './useBotTemplateSoftwareSetup';
import { BotTemplateSetupDraftPatchSchema, useBotTemplateDraftCommands } from './useBotTemplateDraftCommands';

const PET_FEATURES = ['pets.companion', 'pets.sync'] as const;
const NO_SOFTWARE_NEEDS: BotTemplateContentV1['needs']['software'] = [];
type ResumeSend = (leaveRequiredNeedsOpen?: true) => Promise<void>;
type HeldSend = Readonly<{ send: ResumeSend; reject(): void }>;
type NeedValue = BotDraftNeedInputs['value'];
type SetupNeed = BotDraftNeed & Readonly<{ needKey: string }>;

export function useBotTemplateDraft({ address: openedAddress, draftId, scope, serverId, machineId, computer, directoryKind = 'managed' }: Readonly<{
    address?: NewSessionDraftBotTemplateV1;
    draftId: string;
    scope?: ServerAccountScope | null;
    serverId?: string | null;
    machineId: string | null;
    directoryKind?: SessionDirectoryIntentV1['kind'];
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
    const working = React.useState<string | null>(null);
    const [, setWorking] = working;
    const heldSend = React.useRef<HeldSend | null>(null);
    const setup = address?.setup ?? EMPTY_BOT_TEMPLATE_SETUP;
    const readSetup = React.useCallback(() => readAddress()?.setup ?? EMPTY_BOT_TEMPLATE_SETUP, [readAddress]);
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
    const canPrepareSetup = React.useMemo(() => {
        if (!content) return false;
        try {
            return prepareBotTemplateSetupV1(content.needs, setup, true).machineSetup === undefined;
        } catch {
            return false;
        }
    }, [content, setup]);
    const hasInitialTriggers = React.useMemo(() =>
        projectBotTemplateInitialTriggersV1(content?.pausedWorkflows).length > 0, [content?.pausedWorkflows]);
    const recipientAccountId = execution.binding?.scope.accountId;
    const offlineTarget = canPrepareSetup && computer.state === 'offline' && serverId && machineId && recipientAccountId
        ? JSON.stringify([releaseKey, serverId, recipientAccountId, machineId, directoryKind, hasInitialTriggers]) : null;
    const [preparedTarget, setPreparedTarget] = React.useState<{ key: string; startsWhenOn: boolean } | null>(null);
    const preparedTargetRead = React.useRef<{ key: string; read: () => Promise<boolean> } | null>(null);
    React.useEffect(() => {
        setPreparedTarget(null);
        if (!offlineTarget || !serverId || !machineId || !recipientAccountId) return;
        const controller = new AbortController();
        const readTarget = async () => {
            const account = await captureLazyActionAccountContext(serverId, controller.signal, undefined, { serverId, accountId: recipientAccountId });
            try {
                const target = await readUiPreparedBirthTarget(account, machineId, controller.signal);
                if (controller.signal.aborted) return false;
                const startsWhenOn = canPrepareBotStartWhileOffline(target, { directoryKind, hasInitialTriggers });
                setPreparedTarget({ key: offlineTarget, startsWhenOn });
                return startsWhenOn;
            } finally {
                account.dispose();
            }
        };
        let request: Promise<boolean> | undefined;
        const read = () => request ??= readTarget().catch(() => {
            // Share the pending read. If it fails, the next Send can ask the same Home again.
            request = undefined;
            return false;
        });
        preparedTargetRead.current = { key: offlineTarget, read };
        void read();
        return () => {
            preparedTargetRead.current = null;
            controller.abort();
        };
    }, [directoryKind, hasInitialTriggers, machineId, offlineTarget, recipientAccountId, serverId]);
    const readOfflinePreparation = React.useCallback(async () => {
        const current = preparedTargetRead.current;
        return current !== null && current.key === offlineTarget
            && await current.read() && preparedTargetRead.current === current;
    }, [offlineTarget]);
    const preparedTargetDecision = preparedTarget && preparedTarget.key === offlineTarget ? preparedTarget.startsWhenOn : undefined;
    const hasUpkeep = content?.pausedWorkflows?.some(workflow => workflow.kind === 'memoryUpkeep');
    const scopedStart = useServerScopedMachine(serverId, hasUpkeep ? machineId : null,
        machine => machine?.access?.sessionStart === 'scoped');
    const changeSoftware = React.useCallback((software: BotTemplateSetupSelectionsV1['software']) => {
        changeSetup({ ...(readAddress()?.setup ?? EMPTY_BOT_TEMPLATE_SETUP), software });
    }, [changeSetup, readAddress]);
    const software = useBotTemplateSoftwareSetup({ needs: content?.needs.software ?? NO_SOFTWARE_NEEDS,
        value: setup.software, onChange: changeSoftware, machineId, machineOnline: computer.state === 'ready',
        serverId: serverId ?? null, execution, followCatalogChanges: true });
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
    const isCurrent = React.useCallback(() => activeRelease.current === releaseKey && execution.isCurrent(), [releaseKey, execution.isCurrent]);
    const updateNeeds = React.useCallback((update: (current: BotTemplateSetupSelectionsV1) => BotTemplateSetupSelectionsV1) => {
        changeSetup(update(readSetup()));
    }, [changeSetup, readSetup]);
    const connections = useBotTemplateNeeds({ content, setup, onChange: updateNeeds,
        execution: { binding: execution.binding, ready: execution.ready, isCurrent }, working });
    const softwareNeeds: readonly SetupNeed[] = React.useMemo(() => {
        if (!content) return [];
        return content.needs.software.map((need, index): SetupNeed => {
            const fact = software.facts[index];
            const selection = setup.software.find(item => item.key === need.key)?.selection;
            const recipe = software.recipeFor(need);
            const missingRecipe = software.missingRecipeFor(need);
            const defaults = recipeInputs(recipe);
            const defaultsValid = software.isSelectionValid(need.key, { action: 'install', inputs: defaults });
            const install = selection?.action === 'install' ? selection : undefined;
            const selectedValid = install && software.isSelectionValid(need.key, install);
            const foundWithDefaults = fact?.status === 'found' && defaultsValid
                && (!install || sameStrictJsonValue(install.inputs, defaults));
            const editor = recipe && !foundWithDefaults ? recipeInputEditor(recipe, install ? install.inputs : defaults) : null;
            return {
                key: `software:${need.key}`, needKey: need.key, kind: 'software', name: need.name, purpose: need.purpose, requirement: need.requirement,
                state: missingRecipe ? 'missing'
                    : software.catalogPending && need.requirement === 'required' ? 'checking'
                    : selectedValid || (need.requirement === 'optional' && foundWithDefaults) ? 'ready'
                    : fact?.status === 'found' && editor ? 'needsInput'
                    : fact?.status === 'found' && (software.catalogPending || foundWithDefaults) ? 'checking'
                    : fact?.status === 'missing' ? 'missing' : 'unknown',
                ...(missingRecipe ? { missingRecipe } : {}),
                canRepair: Boolean(recipe) && execution.ready && computer.state === 'ready',
                ...(editor ? { inputs: { hints: editor.hints, value: editor.value, isComplete: value => {
                    const inputs = parseRecipeInputEdit(value, install?.inputs);
                    return inputs !== undefined && software.isSelectionValid(need.key, { action: 'install', inputs });
                } } } : {}),
            };
        });
    }, [computer.state, content, execution.ready, software, setup.software]);
    const needs = React.useMemo(() => [...softwareNeeds, ...connections.needs], [softwareNeeds, connections.needs]);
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
    const repair = (key: string, value?: NeedValue) => {
        const row = softwareNeeds.find(need => need.key === key);
        if (!row) {
            void connections.repair(key, value);
            return;
        }
        const needKey = row.needKey;
        const need = content?.needs.software.find(item => item.key === needKey);
        if (!row.canRepair || !need || !isCurrent()) return;
        const current = readSetup().software;
        const selected = current.find(item => item.key === needKey)?.selection;
        const inputs = value === undefined ? undefined : parseRecipeInputEdit(value, selected?.action === 'install' ? selected.inputs : undefined);
        const install = value === undefined ? software.defaultInstall(need)
            : inputs === undefined ? null : { action: 'install' as const, inputs };
        if (!install || value !== undefined && !software.isSelectionValid(needKey, install)) return;
        changeSoftware([...current.filter(item => item.key !== needKey), { key: needKey, selection: install }]);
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
    const execute = (leaveRequiredNeedsOpen?: true, personWillSendFirstInput?: true,
        preparedFirstInput?: SessionSpawnNewInitialInputV1): SessionSpawnNewActionExecutor => async (creation, context) => {
        if (!address || !preview || !execution.binding || !execution.isCurrent()
            || execution.binding.scope.accountId !== context.expectedAccountId) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed', effectAttempted: false };
        }
        const instructions = readAddress()?.instructions;
        const key = JSON.stringify([releaseKey, creation.title]);
        const saved = savedSetup.current?.key === key ? savedSetup.current.value : undefined;
        const overrideInstructions = instructions !== undefined && (saved !== undefined
            || instructions !== readRoleInlineInstructionsV1(preview.release.content.startsAs.role.instructions));
        const { initialInput: _privateFirstInput, ...creationWithoutMessage } = creation;
        const actionInput = {
            source: address.source, expectedVersion: address.version,
            ...(address.revision ? { expectedRevision: address.revision } : {}),
            creation: projectSessionSpawnNewActionAuthoringInputV2(preparedFirstInput ? creationWithoutMessage : creation),
            ...(personWillSendFirstInput ? { personWillSendFirstInput } : {}),
            ...(leaveRequiredNeedsOpen ? { leaveRequiredNeedsOpen } : {}),
            ...(overrideInstructions ? { instructions } : {}),
            setup: petsAvailable ? readSetup() : { ...readSetup(), pet: false },
            ...(saved ? { savedSetup: saved } : {}),
            ...(creation.title ? { name: creation.title } : {}),
            ...(creation.identity?.botFace ? { face: creation.identity.botFace } : {}),
        };
        const operation = { confirmed: true, actionRequestId: context.actionRequestId ?? undefined, signal: context.signal } satisfies UiActionOperation;
        const result = preparedFirstInput
            ? await execution.executeForCaller(BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, actionInput, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                botTemplatePreparedFirstInput: preparedFirstInput,
            }, operation)
            : await execution.execute(BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, actionInput, operation);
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
        version: address.version, authorName: preview?.source.kind === 'plugin' && isBundledBotTemplateSource(preview.source)
            ? 'Happier' : preview?.presentation?.ownerDisplayName ?? undefined,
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
    const instructions: BotDraftInstructions | undefined = address ? {
        value: address.instructions ?? (content ? readRoleInlineInstructionsV1(content.startsAs.role.instructions) : ''),
        onChange: instructions => {
            const previous = readAddress();
            if (scope && previous) writeNewSessionBotTemplateToRepository({ scope, draftId, botTemplate: { ...previous, instructions } });
        },
    } : undefined;
    return {
        model, requestSend,
        startsWhenOn: preparedTargetDecision === true,
        readOfflinePreparation: offlineTarget !== null && preparedTargetDecision !== false ? readOfflinePreparation : undefined,
        requiredSoftware: content?.needs.software.filter(need => need.requirement === 'required'),
        execute: address ? execute : undefined,
        instructions,
    };
}
