import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import type { RunBrowserSecretFillRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierApprovalFirstFactContext, joinHappierFacts, useHappierApprovalFactsReveal, type HappierApprovalPromptChromeProps } from '@happier-dev/plugin-ui/presentation';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import { PrivateActionInputContinuationV1Schema, PrivateSecretContinuationV1Schema, type PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';

import { FieldInlineIconActions, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SectionRowBleedContext } from '@/components/ui/lists/bareRowBleed';
import { ITEM_ROW_PADDING_HORIZONTAL } from '@/components/ui/lists/itemDensityMetrics';
import { useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { HomeReachabilityGate, useFailureExplainedByUnreachableHome } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { Text } from '@/components/ui/text/Text';
import { ApprovalDecisionBar } from './ApprovalDecisionBar';
import { ConfidentialEntryNotice, useConfidentialHomeSignIn } from './ConfidentialEntryNotice';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PrivateEntryFormContext, usePrivateEntry } from '@/components/ui/forms/privateEntry';
import { SecretsList } from '@/components/secrets/SecretsList';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { continueConfidentialActionInputs, continueConfidentialSecretFill, type ConfidentialActionInputsContinuationResult,
    type ConfidentialSecretContinuationResult } from '@/sync/ops/actions/confidentialSecretContinuation';
import { maySendSavedSecretToComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { createSavedSecretComputerInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readOtherMachineOwner } from '@/components/machines/setup/machineSignInScope';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { t } from '@/text';
import { confidentialEntryBlockTakesAnswer, readConfidentialPreparationBlock, resolveConfidentialFillOutcome, resolveConfidentialInputsOutcome,
    resolveConfidentialSecretSaveName, resolveConfidentialSubmitOutcome, type ConfidentialEntryBlock, type ConfidentialActionInput, type ConfidentialActionInputsApproval, type ConfidentialSecretApproval as ReviewedFill } from './confidentialSecretApprovalModel';

type Account = Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
type SavedChoice = Extract<PrivateSecretChoiceV1, { kind: 'saved' }>;
type FillReference = RunBrowserSecretFillRequestV1['savedSecretReference'];
const readComputerName = (machine: Parameters<typeof getMachineDisplayName>[0] | null) => machine ? getMachineDisplayName(machine) : undefined;
type SelectSaved = (choice: SavedChoice, name: string | null) => void;

/** The picker consumes the captured Account's resource catalog directly. */
function SavedChoicePicker(props: Readonly<{ account: Account;
    selected: SavedChoice | null; disabled: boolean; onSelect: SelectSaved; initialReference?: FillReference; referenceOnly?: boolean; custodianAccountId?: string }>) {
    const catalog = useSavedSecretCatalog({ scope: props.account.accountLifetime.scope });
    const { custodianAccountId, account } = props;
    const computer = React.useMemo(() => custodianAccountId === undefined ? undefined
        : createSavedSecretComputerInContext(account, custodianAccountId), [account, custodianAccountId]);
    const [sendable, setSendable] = React.useState<ReadonlySet<string> | null>(null);
    React.useEffect(() => {
        if (!computer) return;
        let current = true;
        void Promise.all(catalog.sharedEntries.map(async entry => await maySendSavedSecretToComputerV1(entry, computer) ? [entry.ref] : []))
            .then(refs => { if (current) setSendable(new Set(refs.flat())); });
        return () => { current = false; };
    }, [catalog.sharedEntries, computer]);
    const sharedEntries = React.useMemo(() => computer ? catalog.sharedEntries.filter(entry => sendable?.has(entry.ref))
        : catalog.sharedEntries, [catalog.sharedEntries, computer, sendable]);
    const select = (ref: string) => {
        const resolved = catalog.resolveReference(ref);
        if (resolved.status !== 'ready' || !resolved.fingerprint) return;
        props.onSelect({ kind: 'saved', ref, fingerprint: resolved.fingerprint,
            revision: resolved.kind === 'personal' ? null : resolved.revision }, resolved.entry?.name ?? null);
    };
    React.useEffect(() => {
        const reference = props.initialReference;
        if (!reference || props.selected || props.disabled || catalog.status !== 'ready' || catalog.stale) return;
        const entry = sharedEntries.find(candidate => candidate.ref === reference.ref);
        const personal = catalog.personalSecrets.some(candidate => candidate.id === reference.ref);
        if ((personal && reference.revision === undefined)
            || (entry && (reference.revision === undefined || entry.revision === reference.revision))) select(reference.ref);
    });
    if (props.referenceOnly && catalog.status === 'ready' && !catalog.stale && (!computer || sendable)
        && catalog.personalSecrets.length === 0 && sharedEntries.length === 0) {
        return <Item title={t('approvals.confidential.noSavedChoices')} titleLines={0} mode="info" showChevron={false} />;
    }
    return <SecretsList secrets={catalog.personalSecrets} sharedEntries={sharedEntries}
        resolveSharedReference={catalog.resolveReference} sharedCatalogError={catalog.errorCause}
                sharedCatalogStale={catalog.stale}
        onRetrySharedCatalog={() => { void catalog.reload().catch(() => undefined); }}
        selectedId={props.selected?.ref} allowAdd={false} wrapInItemList={false} footer={null}
        onSelectId={props.disabled ? undefined : select} />;
}


type ReviewedApproval = ReviewedFill | ConfidentialActionInputsApproval;
type Draft = Readonly<{ mode: 'once' | 'saved'; value: string; saved: Readonly<{ choice: SavedChoice; name: string | null }> | null;
    remember: boolean; name: string }>;
type Settlement = Readonly<{ kind: 'fill'; result: ConfidentialSecretContinuationResult }>
    | Readonly<{ kind: 'inputs'; result: ConfidentialActionInputsContinuationResult }>;
type RememberStatus = ConfidentialSecretContinuationResult['remember'];

const EMPTY_DRAFT: Draft = { mode: 'once', value: '', saved: null, remember: false, name: '' };
const DEFAULT_SAVED_DRAFT: Draft = { ...EMPTY_DRAFT, mode: 'saved' };
/** The one credential a native fill asks for. */
const FILL_INPUT_PATH = 'value';
const NO_HOMES: readonly string[] = [];
/** The tray wakes only when the Machine's presence answer flips. */
const samePresence = (left: MachinePresenceSummary, right: MachinePresenceSummary) => left.presenceOnline === right.presenceOnline;

function isActionInputs(approval: ReviewedApproval): approval is ConfidentialActionInputsApproval {
    return 'kind' in approval && approval.kind === 'action_inputs';
}

/** The send was stopped on this device: the request is untouched and the same value can go again. */
function commandSendNeverLeft(result: ConfidentialActionInputsContinuationResult): boolean {
    return result.notSent === true && !result.execution.ok && result.execution.errorCode === 'target_unavailable';
}

function rememberMessage(status: RememberStatus | null, ran: boolean): string | null {
    switch (status) {
        case 'saved': return t('approvals.confidential.rememberSaved');
        case 'failed': return t(ran ? 'approvals.confidential.inputsRememberFailed' : 'approvals.confidential.rememberFailed');
        case 'unknown': return t(ran ? 'approvals.confidential.inputsRememberUnknown' : 'approvals.confidential.rememberUnknown');
        case 'canceled': return t('approvals.confidential.rememberCanceled');
        default: return null;
    }
}

/** The field to type in is the fact the request stands on: a bounded prompt keeps it in view with its decision. */
function AskedField(props: Readonly<{ children: React.ReactNode }>) {
    const reportFirstFact = React.useContext(HappierApprovalFirstFactContext);
    React.useEffect(() => () => reportFirstFact?.(0), [reportFirstFact]);
    if (!reportFirstFact) return props.children;
    return <View onLayout={({ nativeEvent: { layout } }) => reportFirstFact(Math.ceil(layout.y + layout.height))}>{props.children}</View>;
}

/** A field that a press just added below the others: a card that scrolls brings it into view. */
function OpenedField(props: Readonly<{ children: React.ReactNode }>) {
    const ref = React.useRef<View>(null);
    const reveal = useHappierApprovalFactsReveal(ref);
    return reveal ? <View ref={ref} collapsable={false} onLayout={reveal}>{props.children}</View> : props.children;
}

/**
 * One credential the request needs: `Type once | Saved secret` (the same choice in the composer tray and on the
 * Inbox page), each replacing the other, with "Save for next time" offered only for a typed value. A Session
 * command secret (`typeOnly`) keeps its value out of autofill and the clipboard and lists saved references only.
 */
function CredentialEntry(props: Readonly<{ input: ConfidentialActionInput; draft: Draft; testIDSuffix: string;
    prepared: Readonly<{ account: Account }> | null; disabled: boolean; defaultName: string;
    typeOnly?: boolean; initialReference?: FillReference; custodianAccountId?: string; onSubmit?: () => void;
    onEditingChange?: (editing: boolean) => void;
    onChange: (next: Draft) => void }>) {
    const { draft, onChange, testIDSuffix: x } = props;
    const [revealed, setRevealed] = React.useState(false);
    return <>
        {draft.mode === 'saved' ? props.prepared ? <SavedChoicePicker account={props.prepared.account} selected={draft.saved?.choice ?? null}
            disabled={props.disabled} referenceOnly={props.typeOnly || !!props.initialReference} initialReference={props.initialReference} custodianAccountId={props.custodianAccountId}
            onSelect={(choice, savedName) => onChange({ ...EMPTY_DRAFT, mode: 'saved', saved: { choice, name: savedName } })} />
            : <Item title={t('approvals.confidential.loading')} mode="info" showChevron={false} /> : <>
        <AskedField><Item title={t('secrets.fields.value')} mode="info" showChevron={false} accessoryLayout="stacked"
            rightElement={<FieldTextInput testID={`approvals.secret-value${x}`} value={draft.value} accessibilityLabel={props.input.label}
                onChangeText={next => onChange({ ...draft, value: next, saved: next.length > 0 ? null : draft.saved })}
                secureTextEntry={!revealed} autoCapitalize="none" autoComplete={props.typeOnly ? 'off' : undefined}
                contextMenuHidden={props.typeOnly} onSubmitEditing={props.onSubmit}
                onFocus={props.onEditingChange ? () => props.onEditingChange?.(true) : undefined}
                onBlur={props.onEditingChange ? () => props.onEditingChange?.(false) : undefined}
                onKeyPress={props.typeOnly && Platform.OS === 'web' ? event => {
                    const { key } = event.nativeEvent;
                    if (key === 'Enter') event.stopPropagation();
                    if ((key.toLowerCase() === 'c' || key.toLowerCase() === 'x')
                        && (('ctrlKey' in event.nativeEvent && event.nativeEvent.ctrlKey === true)
                            || ('metaKey' in event.nativeEvent && event.nativeEvent.metaKey === true))) {
                        event.preventDefault();
                        event.stopPropagation();
                    }
                } : undefined}
                textContentType={props.typeOnly ? 'none' : Platform.OS === 'ios' ? 'password' : undefined}
                trailing={<FieldInlineIconActions actions={[{
                    testID: `approvals.secret-value${x}.reveal`, iconName: revealed ? 'eye-slash' : 'eye', disabled: props.disabled,
                    accessibilityLabel: t(revealed ? 'connectedServicesSettings.keyHide' : 'connectedServicesSettings.keyReveal'),
                    onPress: () => setRevealed(current => !current),
                }]} />}
                editable={!props.disabled && props.prepared !== null} />} /></AskedField>
        <Item title={t('approvals.confidential.remember')} showChevron={false}
            rightElement={<Switch testID={`approvals.secret-remember${x}`} value={draft.remember} disabled={props.disabled}
                accessibilityLabel={t('approvals.confidential.remember')}
                onValueChange={next => onChange({ ...draft, remember: next, name: next && !draft.name.trim() ? props.defaultName : draft.name })} />} />
        {draft.remember ? <OpenedField><Item title={t('secrets.fields.name')} mode="info" showChevron={false} accessoryLayout="stacked"
            rightElement={<FieldTextInput testID={`approvals.secret-name${x}`} value={draft.name} onChangeText={name => onChange({ ...draft, name })}
                onFocus={props.onEditingChange ? () => props.onEditingChange?.(true) : undefined}
                onBlur={props.onEditingChange ? () => props.onEditingChange?.(false) : undefined}
                accessibilityLabel={t('secrets.fields.name')} editable={!props.disabled} autoCapitalize="none" />} /></OpenedField> : null}
        </>}
    </>;
}

/** `Type once | Saved secret` for one credential; switching starts that kind afresh. */
function CredentialModeChoice(props: Readonly<{ draft: Draft; disabled: boolean; testIDSuffix: string; onChange: (next: Draft) => void }>) {
    const { draft, onChange } = props;
    return <SegmentedTabBar<'once' | 'saved'> tabs={[
        { id: 'once', label: t('approvals.confidential.typeOnce'), disabled: props.disabled },
        { id: 'saved', label: t('approvals.confidential.savedSecret'), disabled: props.disabled },
    ]} activeTabId={draft.mode} onSelectTab={next => { if (next !== draft.mode) onChange({ ...EMPTY_DRAFT, mode: next }); }}
        // Each segment hugs its words, so "Saved secret" never ellipsizes in a header's end slot (lab `request-type`).
        compact segmentSizing="content" testIDPrefix={`approvals.secret-mode${props.testIDSuffix}`} />;
}

function readChoice(draft: Draft): PrivateSecretChoiceV1 | null {
    return draft.saved?.choice ?? (draft.value.length > 0 ? { kind: 'once', value: draft.value } : null);
}

/**
 * Live human input in the incumbent approval detail, never an Artifact/Action operand. It answers a native
 * fill (one credential for one field) or a consuming Action waiting for its declared secret inputs (one entry
 * per input); both go privately to the request's own continuation.
 */
type ConfidentialSecretApprovalProps = Readonly<{ artifactId: string; approval: ReviewedApproval;
    serverId: string | null; isOpen: boolean; isDeciding: boolean;
    /** Why this viewer can't enter it here, as the request's own Home, access and Session already say. */
    blocked: ConfidentialEntryBlock | null;
    /** What the request's durable record says became of the entry; one that did not happen is the page's Request section's to say. */
    recordedFill?: SecretFillSettlementV1 | null;
    /** Who allowed it, when the record names a person this viewer may see and the page does not say it elsewhere. */
    allowedBy?: string | null;
    onDecision: (decision: 'cancel' | 'reject') => Promise<void>;
    tray?: ConfidentialSecretTrayPresentation }>;

export function ConfidentialSecretApproval(props: ConfidentialSecretApprovalProps) {
    usePrivateEntry(props.isOpen);
    return <PrivateEntryFormContext.Provider value={true}>
        <ConfidentialSecretApprovalContent {...props} />
    </PrivateEntryFormContext.Provider>;
}

function ConfidentialSecretApprovalContent(props: ConfidentialSecretApprovalProps) {
    // The parent keys this leaf by immutable reviewed semantics, not lifecycle
    // status/bodyVersion. Normal executing/executed receipts cannot cancel Remember.
    const [reviewed] = React.useState(() => props.approval);
    const command = isActionInputs(reviewed) ? reviewed.commandDelivery : undefined;
    const inputs: readonly ConfidentialActionInput[] = isActionInputs(reviewed) ? reviewed.inputs
        : [{ path: FILL_INPUT_PATH, label: t('secrets.fields.value') }];
    const [prepared, setPrepared] = React.useState<Readonly<{ account: Account; mode: 'plain' | 'e2ee' }> | null>(null);
    const [preparationBlock, setPreparationBlock] = React.useState<ConfidentialEntryBlock | null>(null);
    // Retry runs the same preparation again. What stopped the last one stays on screen until this one answers.
    const [attempt, setAttempt] = React.useState(0);
    const [retrying, setRetrying] = React.useState(false);
    const [drafts, setDrafts] = React.useState<Readonly<Record<string, Draft>>>({});
    const [submit, setSubmit] = React.useState(false);
    const [editing, setEditing] = React.useState(false);
    const [dismissedCause, setDismissedCause] = React.useState<ConfidentialEntryBlock['cause'] | null>(null);
    const { theme } = useUnistyles();
    const trayRowPaddingPx = ITEM_ROW_PADDING_HORIZONTAL[useResolvedItemDensity()];
    const runFill = !isActionInputs(reviewed) && reviewed.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
        && reviewed.request.executionOrigin?.kind === 'run' ? reviewed.request : null;
    const machineId = isActionInputs(reviewed) ? reviewed.machineId : runFill?.machineId ?? null;
    const computerName = useServerScopedMachine(props.serverId, runFill ? machineId : null, readComputerName);
    const otherOwner = useServerScopedMachine(props.serverId, machineId, readOtherMachineOwner);
    const custodianAccountId = useServerScopedMachine(props.serverId, machineId, machine => machine?.access?.custodian.accountId);
    const commandConsequence = command ? joinHappierFacts(otherOwner === null ? null : t('approvals.confidential.commandGoesTo', { owner: otherOwner }),
        t(command.sharedComputerUser ? 'approvals.confidential.commandConsequenceSharedComputer' : 'approvals.confidential.commandConsequence')) : undefined;
    // Only a Machine known to be away blocks entry; an unanswered presence does not.
    const machineOffline = useMachinePresenceSummary(props.serverId, machineId, undefined, samePresence).presenceOnline === false;
    const homeIds = React.useMemo(() => props.serverId ? [props.serverId] : NO_HOMES, [props.serverId]);
    // The Home's own line already says it can't be reached and carries its Retry.
    const homeUnreachable = useFailureExplainedByUnreachableHome(homeIds);
    const signIn = useConfidentialHomeSignIn(props.serverId);
    const [busy, setBusy] = React.useState(false);
    const [settlement, setSettlement] = React.useState<Settlement | null>(null);
    const mounted = React.useRef(false);
    const started = React.useRef(false);
    const controller = React.useRef<AbortController | null>(null);
    const clearDraft = React.useCallback(() => { setDrafts({}); setSubmit(false); setEditing(false); }, []);
    const draftFor = (path: string) => drafts[path] ?? (runFill ? DEFAULT_SAVED_DRAFT : EMPTY_DRAFT);

    React.useEffect(() => {
        mounted.current = true;
        const cancellation = new AbortController();
        controller.current = cancellation;
        let account: Account | null = null;
        let retirement: Readonly<{ dispose(): void }> | undefined;
        void (async () => {
            const stop = (block: ConfidentialEntryBlock) => { setPreparationBlock(block); setRetrying(false); };
            if (!props.serverId) return stop({ cause: 'home_unknown' });
            // The person asked again: read the Machine's presence again too. A failed read keeps what is known.
            if (attempt > 0 && machineId) await getSyncSingleton().refreshMachines({ serverId: props.serverId, machineId }).catch(() => undefined);
            if (cancellation.signal.aborted) return;
            account = await captureLazyActionAccountContext(props.serverId, cancellation.signal);
            if (reviewed.expectedServerIdentityId && account.serverIdentityId !== reviewed.expectedServerIdentityId) {
                if (!cancellation.signal.aborted) stop({ cause: 'home_unknown' });
                return;
            }
            const encryption = await account.resolveAccountEncryption();
            account.assertCurrent();
            if (!mounted.current || cancellation.signal.aborted) return;
            retirement = account.accountLifetime.onRetire(() => {
                cancellation.abort();
                if (mounted.current) { clearDraft(); setPrepared(null); setPreparationBlock({ cause: 'home_unknown' }); }
            });
            setPrepared({ account, mode: encryption.accountMode });
            setPreparationBlock(null);
            setRetrying(false);
            if (attempt > 0) { setSettlement(null); started.current = false; }
        })().catch(error => {
            if (!mounted.current || cancellation.signal.aborted) return;
            setPreparationBlock(readConfidentialPreparationBlock(error));
            setRetrying(false);
        });
        return () => {
            mounted.current = false;
            cancellation.abort();
            retirement?.dispose();
            account?.dispose();
        };
    }, [attempt, clearDraft, machineId, props.serverId, reviewed]);
    React.useEffect(() => { if (!props.isOpen) clearDraft(); }, [clearDraft, props.isOpen, settlement]);
    // The send never left this device, so the same request can be answered again. Once a Machine answered, its answer is the outcome.
    const notSent = Boolean(command) && settlement?.kind === 'inputs' && commandSendNeverLeft(settlement.result);
    const notDelivered = notSent && props.isOpen;
    const sessionStopped = props.blocked?.cause === 'session_stopped';
    const block: ConfidentialEntryBlock | null = busy || (settlement && !notDelivered) ? null
        : props.blocked && !sessionStopped ? props.blocked
        : (isActionInputs(reviewed) && !machineId || runFill && (!computerName || otherOwner === ''))
            ? { cause: 'machine_missing' }
        : preparationBlock ?? (machineOffline ? { cause: 'machine_offline' }
        : notDelivered ? { cause: 'not_delivered' } : props.blocked);
    const blocked = block !== null;
    // A Home or Machine that is away can come back to the same request, so what was typed waits with it.
    const mayPass = block !== null && confidentialEntryBlockTakesAnswer(block) && !sessionStopped;
    React.useEffect(() => { if (command && blocked && !mayPass) clearDraft(); }, [blocked, clearDraft, command, mayPass]);
    // A send that never left keeps its form in view, held until the Machine can take it.
    const keepsEntry = notDelivered && mayPass;
    React.useEffect(() => { if (!blocked) setDismissedCause(null); }, [blocked]);
    // Refusing needs only the Home: an absent Machine or Session never leaves the agent's request unanswerable.
    const canRefuse = props.isOpen && (block ? confidentialEntryBlockTakesAnswer(block) && !homeUnreachable : !(command && settlement));
    // Retry is offered where preparing again can change the answer.
    const canRetry = props.isOpen && block !== null && block !== props.blocked && block.cause !== 'machine_missing'
        && block.cause !== 'home_signed_out' && !homeUnreachable;
    const retry = () => {
        setRetrying(true);
        setPrepared(null);
        setAttempt(previous => previous + 1);
    };
    const disabled = busy || settlement !== null || props.isDeciding || !props.isOpen || blocked;
    // Every requested input has a choice, and every value to remember has a name.
    const ready = inputs.every(input => {
        const draft = draftFor(input.path);
        return readChoice(draft) !== null && (draft.saved !== null || !draft.remember || draft.name.trim().length > 0);
    });
    const continueFill = async () => {
        if (disabled || started.current || !prepared || !prepared.account.accountLifetime.isCurrent() || !ready) return;
        const choices = inputs.map(input => ({ path: input.path, choice: readChoice(draftFor(input.path))! }));
        const remember = inputs.flatMap(input => {
            const draft = draftFor(input.path);
            return draft.saved === null && draft.remember ? [{ path: input.path, name: draft.name.trim() }] : [];
        });
        let neverLeft = false;
        let answered = false;
        started.current = true;
        setBusy(true);
        clearDraft();
        if (command) props.tray?.onSendStarted?.();
        const context = { scope: prepared.account.accountLifetime.scope,
            expectedServerIdentityId: reviewed.expectedServerIdentityId, signal: controller.current?.signal,
            isCurrent: () => mounted.current && prepared.account.accountLifetime.isCurrent() };
        try {
            if (isActionInputs(reviewed)) {
                const continuation = PrivateActionInputContinuationV1Schema.parse({ v: 1, kind: 'action_inputs', artifactId: props.artifactId,
                    actionId: reviewed.actionId, requestId: reviewed.requestId, request: reviewed.request,
                    serverId: props.serverId, machineId: reviewed.machineId, accountEncryptionMode: prepared.mode, choices });
                try {
                    const result = await continueConfidentialActionInputs({ ...context, continuation, remember });
                    neverLeft = Boolean(command) && commandSendNeverLeft(result);
                    answered = result.execution.ok && result.remember.every(({ status }) => status === 'not_requested' || status === 'saved');
                    if (mounted.current) setSettlement({ kind: 'inputs', result });
                } finally {
                    for (const entry of continuation.choices) if (entry.choice.kind === 'once') entry.choice.value = '';
                }
            } else {
                const choice = choices[0]!.choice;
                const continuation = PrivateSecretContinuationV1Schema.parse({ v: 1, artifactId: props.artifactId,
                    actionId: reviewed.actionId, requestId: reviewed.requestId, request: reviewed.request,
                    accountEncryptionMode: prepared.mode, choice, submit: Boolean(reviewed.request.submit && submit) });
                try {
                    const result = await continueConfidentialSecretFill({ ...context, continuation,
                        remember: remember[0] ? { name: remember[0].name } : undefined });
                    if (mounted.current) setSettlement({ kind: 'fill', result });
                } finally {
                    if (continuation.choice.kind === 'once') continuation.choice.value = '';
                }
            }
        } finally {
            for (const entry of choices) if (entry.choice.kind === 'once') entry.choice.value = '';
            if (mounted.current) {
                clearDraft();
                // Nothing went out: the person gets back what they typed, while their sign-in still holds.
                if (neverLeft && prepared.account.accountLifetime.isCurrent()) setDrafts(drafts);
                setBusy(false);
                // Sent, and nothing left to say: the card leaves as an answered permission does. Otherwise it stays with its outcome.
                if (command) (answered && props.tray?.onDismiss ? props.tray.onDismiss : props.tray?.onSendSettled)?.();
            }
        }
    };
    const fill = isActionInputs(reviewed) ? null : reviewed;
    const fillResult = settlement?.kind === 'fill' ? settlement.result : null;
    const inputsResult = settlement?.kind === 'inputs' ? settlement.result : null;
    const defaultName = (input: ConfidentialActionInput) => fill ? resolveConfidentialSecretSaveName(fill) : input.label;
    const approveTitle = fill
        ? submit && fill.request.submit
            ? t('approvals.confidential.approveAndSubmit', { submitControl: fill.request.submit.label })
            : t('approvals.confidential.approve')
        // Not the Action's own verb: beside "Save for next time", a "Save" button would read as saving the secret.
        : t(command ? 'approvals.confidential.sendPrivately' : 'approvals.approve');
    // Said once: when the durable record already names a refused entry, the live answer does not repeat it.
    const shownFill = props.recordedFill?.status === 'filled' ? props.recordedFill : fillResult?.fill ?? null;
    const outcome = notDelivered ? null : shownFill ? (props.recordedFill && shownFill.status !== 'filled' ? null : resolveConfidentialFillOutcome(shownFill))
        : inputsResult ? resolveConfidentialInputsOutcome(inputsResult.execution, Boolean(command)) : null;
    const submitOutcome = shownFill && fill ? resolveConfidentialSubmitOutcome(shownFill, fill.request.submit?.label ?? null) : null;
    const rememberFor = (path: string): string | null => fillResult ? rememberMessage(fillResult.remember, false)
        : inputsResult ? rememberMessage(inputsResult.remember.find(entry => entry.path === path)?.status ?? null, true) : null;
    const submitOutcomeRow = submitOutcome ? <Item mode="info" showChevron={false} title={submitOutcome} /> : null;
    const targetRow = fill?.actionId === 'browser.automation.secret.fill' ? <Item title={t('approvals.confidential.target')}
        // The site and what the entry is for; the field's own id is routing evidence, not a fact for the person.
        subtitle={joinHappierFacts(fill.request.origin, fill.request.purpose, computerName, otherOwner)}
        subtitleLines={0} mode="info" showChevron={false} /> : null;
    const notice = block ? <ConfidentialEntryNotice block={block} presentation={props.tray ? 'tray' : 'row'}
        serverId={props.serverId} machineId={machineId} /> : null;
    const unavailableRow = notice && props.serverId
        ? <HomeReachabilityGate variant="line" relevantServerIds={homeIds}>{notice}</HomeReachabilityGate> : notice;
    const allowedBy = shownFill?.status === 'filled' && props.allowedBy
        ? t('sessionInstructions.approvedBy', { name: props.allowedBy }) : undefined;
    const outcomeRow = outcome ? <Item title={outcome.title} subtitle={outcome.detail ?? allowedBy} titleLines={0} subtitleLines={0}
        icon={outcome.warning ? <Icon name="warning" size={ICON_SIZE.md} color={theme.colors.state.warning.foreground} /> : undefined}
        mode="info" showChevron={false} testID="approvals.secret-outcome" /> : null;
    // A request settled before this view had a part in it keeps what it was for and that it was entered; any
    // other outcome is the Request section's.
    if (!props.isOpen && !busy && ((notSent && !props.tray) || (settlement === null && !started.current))) {
        return targetRow || outcomeRow ? <ItemGroup title={t('approvals.confidential.title')}>
            {targetRow}{outcomeRow}{submitOutcomeRow}</ItemGroup> : null;
    }
    // Once answered, a credential form that can no longer be used is not drawn: its outcome stands alone.
    const takesEntry = settlement === null && props.isOpen;
    const suffix = (index: number) => index === 0 ? '' : `.${index}`;
    const updateDraft = (input: ConfidentialActionInput, next: Draft) => {
        if (command && next.mode !== draftFor(input.path).mode) setEditing(false);
        setDrafts(current => ({ ...current, [input.path]: next }));
    };
    const entry = (input: ConfidentialActionInput, index: number) => <CredentialEntry input={input} draft={draftFor(input.path)}
        testIDSuffix={suffix(index)} prepared={prepared} disabled={disabled} defaultName={defaultName(input)}
        typeOnly={Boolean(command)} initialReference={runFill?.savedSecretReference} custodianAccountId={command || runFill ? custodianAccountId : undefined} onSubmit={command ? () => { setEditing(false); void continueFill(); } : undefined}
        onEditingChange={command && props.tray ? setEditing : undefined}
        onChange={next => updateDraft(input, next)} />;
    const modeChoice = (input: ConfidentialActionInput, index: number) => <CredentialModeChoice draft={draftFor(input.path)}
        disabled={disabled} testIDSuffix={suffix(index)} onChange={next => updateDraft(input, next)} />;
    const rememberedRow = (input: ConfidentialActionInput, index: number) => {
        const message = rememberFor(input.path);
        return message ? <Item title={message} mode="info" showChevron={false} testID={`approvals.secret-remembered${suffix(index)}`} /> : null;
    };
    const entryAction = { testID: 'approvals.secret-continue', label: approveTitle, busy,
        accessibilityHint: commandConsequence,
        disabled: disabled || !prepared || !ready, onPress: continueFill };
    const decisions = <ApprovalDecisionBar layout={props.tray ? 'inline' : 'stacked'} size={props.tray ? 'small' : undefined}
            busy={busy || props.isDeciding || retrying} quiet={blocked || (props.tray ? 'reject' : false)}
            approve={canRetry ? { testID: 'approvals.secret-retry', label: t('common.retry'), busy: retrying, onPress: retry }
                : block?.cause === 'home_signed_out' ? signIn
                : command && (settlement || blocked) ? undefined : entryAction}
            // One way out: Deny answers the agent, so it stops waiting for a credential that will not come.
            reject={canRefuse ? { testID: 'approvals.reject', disabled: settlement !== null && !blocked,
                onPress: async () => { clearDraft(); await props.onDecision('reject'); } } : undefined}
            dismiss={command && (blocked ? !canRefuse : settlement) && props.tray?.onDismiss
                ? { testID: 'approvals.secret-dismiss', onPress: () => {
                    if (block) setDismissedCause(block.cause);
                    props.tray?.onDismiss?.();
                } } : undefined} />;
    const decisionBar = <ItemGroup surface="none"><SectionContentRow>{decisions}</SectionContentRow></ItemGroup>;
    if (command) {
        if (block && block.cause === dismissedCause) return null;
        const input = inputs[0]!;
        const showEntry = busy || keepsEntry || (props.isOpen && !started.current && !blocked);
        // What sending allows stands beside Send: typing and Send privately are the decision.
        const consequence = showEntry ? <Text variant="meta" testID="approvals.secret-command-consequence"
            style={styles.commandConsequence}>{commandConsequence}</Text> : null;
        // One left edge: the page's rows hold the choice and the consequence, the tray's body holds the rows.
        const onRowEdge = (content: React.ReactNode) => props.tray || !content ? content
            : <SectionContentRow showDivider={false} continuesRow>{content}</SectionContentRow>;
        const body = <View style={styles.commandBody}>
            {/* In the tray the purpose is the request's subtitle; the variable its commands read is one quiet fact. */}
            {props.tray ? <Text variant="meta" style={styles.commandVariable}>
                {joinHappierFacts(t('approvals.confidential.commandVariable'), command.variable)}</Text>
                : <Item title={command.purpose} subtitle={t('approvals.confidential.commandVariable')} detail={command.variable}
                    titleLines={0} mode="info" showChevron={false} />}
            {showEntry ? <>{onRowEdge(modeChoice(input, 0))}{entry(input, 0)}</> : null}
            {props.tray ? null : onRowEdge(consequence)}
            {unavailableRow}
            {outcomeRow}
            {rememberedRow(input, 0)}
        </View>;
        if (!props.tray) return <><ItemGroup>{body}</ItemGroup>{decisionBar}</>;
        return props.tray.render(<SectionRowBleedContext.Provider value={trayRowPaddingPx}>{body}</SectionRowBleedContext.Provider>, decisions, command.purpose, consequence ? {
            content: consequence, reveal: ready && !editing && !disabled && prepared !== null,
        } : undefined);
    }
    if (!fill) {
        // One section per requested input, titled by what the Action calls it; the privacy promise is said once.
        return <>
            {inputs.map((input, index) => <ItemGroup key={input.path} title={input.label}
                action={takesEntry ? modeChoice(input, index) : undefined}
                description={takesEntry && index === 0 ? t('approvals.confidential.inputsDescription') : undefined}>
                {takesEntry ? entry(input, index) : null}
                {index === inputs.length - 1 ? <>{unavailableRow}{outcomeRow}</> : null}
                {rememberedRow(input, index)}
            </ItemGroup>)}
            {takesEntry ? decisionBar : null}
        </>;
    }
    return <>
        <ItemGroup title={t('approvals.confidential.title')} description={takesEntry ? t('approvals.confidential.description') : undefined}
            action={takesEntry && !runFill ? modeChoice(inputs[0]!, 0) : undefined}>
            {targetRow}
            {takesEntry ? entry(inputs[0]!, 0) : null}
            {takesEntry && fill.request.submit ? <Item title={fill.request.submit.label} subtitle={fill.request.submit.consequence}
                subtitleLines={0} showChevron={false} rightElement={<Switch testID="approvals.secret-submit" value={submit}
                    onValueChange={setSubmit} disabled={disabled} accessibilityLabel={fill.request.submit.label}
                    accessibilityHint={fill.request.submit.consequence} />} /> : null}
            {unavailableRow}
            {outcomeRow}
            {submitOutcomeRow}
            {rememberedRow(inputs[0]!, 0)}
        </ItemGroup>
        {takesEntry ? decisionBar : null}
    </>;
}

export type ConfidentialSecretTrayPresentation = Readonly<{
    /** `subtitle`: what the request is for, under its name. */
    render: (body: React.ReactNode, footer: React.ReactNode, subtitle?: string,
        decisionContext?: HappierApprovalPromptChromeProps['decisionContext']) => React.ReactNode;
    /** Why this viewer or Session can't take the entry right now. */
    blocked?: ConfidentialEntryBlock | null;
    onSendStarted?: () => void;
    onSendSettled?: () => void;
    onDismiss?: () => void;
}>;

const styles = StyleSheet.create((theme) => ({
    commandBody: { gap: theme.space.s8 },
    commandConsequence: { color: theme.colors.text.secondary },
    commandVariable: { color: theme.colors.text.secondary },
}));
