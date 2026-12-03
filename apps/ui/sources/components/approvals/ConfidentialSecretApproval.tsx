import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { PrivateActionInputContinuationV1Schema, PrivateSecretContinuationV1Schema, type PrivateSecretChoiceV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { Text } from '@/components/ui/text/Text';
import { ApprovalDecisionBar } from './ApprovalDecisionBar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SecretsList } from '@/components/secrets/SecretsList';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { continueConfidentialActionInputs, continueConfidentialSecretFill, type ConfidentialActionInputsContinuationResult,
    type ConfidentialSecretContinuationResult } from '@/sync/ops/actions/confidentialSecretContinuation';
import { t } from '@/text';
import { resolveConfidentialFillOutcome, resolveConfidentialInputsOutcome, resolveConfidentialSecretSaveName, resolveConfidentialSubmitOutcome,
    type ConfidentialActionInput, type ConfidentialActionInputsApproval, type ConfidentialSecretApproval as ReviewedFill } from './confidentialSecretApprovalModel';

type Account = Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
type SavedChoice = Extract<PrivateSecretChoiceV1, { kind: 'saved' }>;
type SelectSaved = (choice: SavedChoice, name: string | null) => void;

/** The picker consumes the captured Account's resource catalog directly. */
function SavedChoicePicker(props: Readonly<{ account: Account;
    selected: SavedChoice | null; disabled: boolean; onSelect: SelectSaved; referenceOnly?: boolean }>) {
    const catalog = useSavedSecretCatalog({ scope: props.account.accountLifetime.scope, includeMaterial: props.referenceOnly ? false : undefined });
    if (props.referenceOnly && catalog.status === 'ready' && !catalog.stale
        && catalog.personalSecrets.length === 0 && catalog.sharedEntries.length === 0) {
        return <Item title={t('approvals.confidential.noSavedChoices')} titleLines={0} mode="info" showChevron={false} />;
    }
    return <SecretsList secrets={catalog.personalSecrets} sharedEntries={catalog.sharedEntries}
        resolveSharedReference={catalog.resolveReference} sharedCatalogError={catalog.errorCause}
                sharedCatalogStale={catalog.stale}
        onRetrySharedCatalog={() => { void catalog.reload().catch(() => undefined); }}
        selectedId={props.selected?.ref} allowAdd={false} allowEdit={false} wrapInItemList={false} footer={null}
        onSelectId={props.disabled ? undefined : ref => {
            const resolved = catalog.resolveReference(ref);
            if (resolved.status !== 'ready' || !resolved.fingerprint) return;
            // Catalog material stays in its owner. Only the reviewed metadata
            // crosses into the live private continuation; the executor rechecks it.
            props.onSelect({ kind: 'saved', ref, fingerprint: resolved.fingerprint,
                revision: resolved.kind === 'personal' ? null : resolved.revision },
            resolved.entry?.name ?? resolved.secret?.name ?? null);
        }} />;
}


type ReviewedApproval = ReviewedFill | ConfidentialActionInputsApproval;
type Draft = Readonly<{ mode: 'once' | 'saved'; value: string; saved: Readonly<{ choice: SavedChoice; name: string | null }> | null;
    remember: boolean; name: string }>;
type Settlement = Readonly<{ kind: 'fill'; result: ConfidentialSecretContinuationResult }>
    | Readonly<{ kind: 'inputs'; result: ConfidentialActionInputsContinuationResult }>;
type RememberStatus = ConfidentialSecretContinuationResult['remember'];

const EMPTY_DRAFT: Draft = { mode: 'once', value: '', saved: null, remember: false, name: '' };
/** The one credential a native fill asks for. */
const FILL_INPUT_PATH = 'value';

function isActionInputs(approval: ReviewedApproval): approval is ConfidentialActionInputsApproval {
    return 'kind' in approval && approval.kind === 'action_inputs';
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

/**
 * One credential the request needs: `Type once | Saved secret` (the same choice in the composer tray and on the
 * Inbox page), each replacing the other, with "Save for next time" offered only for a typed value. A Session
 * command secret (`typeOnly`) keeps its value out of autofill and the clipboard and lists saved references only.
 */
function CredentialEntry(props: Readonly<{ input: ConfidentialActionInput; draft: Draft; testIDSuffix: string;
    prepared: Readonly<{ account: Account }> | null; disabled: boolean; defaultName: string;
    typeOnly?: boolean; onSubmit?: () => void;
    /** The tray draws the choice in its body; a page section draws it at its header's end (lab `request-type`). */
    choiceInBody: boolean;
    onChange: (next: Draft) => void }>) {
    const { draft, onChange, testIDSuffix: x } = props;
    return <>
        {props.choiceInBody ? <CredentialModeChoice draft={draft} disabled={props.disabled} testIDSuffix={x} onChange={onChange} /> : null}
        {draft.mode === 'saved' ? props.prepared ? <SavedChoicePicker account={props.prepared.account} selected={draft.saved?.choice ?? null}
            disabled={props.disabled} referenceOnly={props.typeOnly}
            onSelect={(choice, savedName) => onChange({ ...EMPTY_DRAFT, mode: 'saved', saved: { choice, name: savedName } })} />
            : <Item title={t('approvals.confidential.loading')} mode="info" showChevron={false} /> : <>
        <Item title={t('secrets.fields.value')} mode="info" showChevron={false} accessoryLayout="stacked"
            rightElement={<FieldTextInput testID={`approvals.secret-value${x}`} value={draft.value} accessibilityLabel={props.input.label}
                onChangeText={next => onChange({ ...draft, value: next, saved: next.length > 0 ? null : draft.saved })}
                secureTextEntry autoCapitalize="none" autoComplete={props.typeOnly ? 'off' : undefined}
                contextMenuHidden={props.typeOnly} onSubmitEditing={props.onSubmit}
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
                editable={!props.disabled && props.prepared !== null} />} />
        <Item title={t('approvals.confidential.remember')} showChevron={false}
            rightElement={<Switch testID={`approvals.secret-remember${x}`} value={draft.remember} disabled={props.disabled}
                accessibilityLabel={t('approvals.confidential.remember')}
                onValueChange={next => onChange({ ...draft, remember: next, name: next && !draft.name.trim() ? props.defaultName : draft.name })} />} />
        {draft.remember ? <Item title={t('secrets.fields.name')} mode="info" showChevron={false} accessoryLayout="stacked"
            rightElement={<FieldTextInput testID={`approvals.secret-name${x}`} value={draft.name} onChangeText={name => onChange({ ...draft, name })}
                accessibilityLabel={t('secrets.fields.name')} editable={!props.disabled} autoCapitalize="none" />} /> : null}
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
export function ConfidentialSecretApproval(props: Readonly<{ artifactId: string; approval: ReviewedApproval;
    serverId: string | null; isOpen: boolean; unavailable: boolean; isDeciding: boolean;
    /** The request's durable record already says the entry did not happen (the page's Request section shows it). */
    outcomeRecorded?: boolean;
    onDecision: (decision: 'cancel' | 'reject') => Promise<void>;
    tray?: ConfidentialSecretTrayPresentation }>) {
    // The parent keys this leaf by immutable reviewed semantics, not lifecycle
    // status/bodyVersion. Normal executing/executed receipts cannot cancel Remember.
    const [reviewed] = React.useState(() => props.approval);
    const command = isActionInputs(reviewed) ? reviewed.commandDelivery : undefined;
    const inputs: readonly ConfidentialActionInput[] = isActionInputs(reviewed) ? reviewed.inputs
        : [{ path: FILL_INPUT_PATH, label: t('secrets.fields.value') }];
    const [prepared, setPrepared] = React.useState<Readonly<{ account: Account; mode: 'plain' | 'e2ee' }> | null>(null);
    const [unavailable, setUnavailable] = React.useState(false);
    const [drafts, setDrafts] = React.useState<Readonly<Record<string, Draft>>>({});
    const [submit, setSubmit] = React.useState(false);
    const [consent, setConsent] = React.useState(false);
    const [dismissedUnavailable, setDismissedUnavailable] = React.useState(false);
    const { theme } = useUnistyles();
    const [busy, setBusy] = React.useState(false);
    const [settlement, setSettlement] = React.useState<Settlement | null>(null);
    const mounted = React.useRef(false);
    const started = React.useRef(false);
    const controller = React.useRef<AbortController | null>(null);
    const clearDraft = React.useCallback(() => { setDrafts({}); setSubmit(false); setConsent(false); }, []);
    const draftFor = (path: string) => drafts[path] ?? EMPTY_DRAFT;

    React.useEffect(() => {
        mounted.current = true;
        const cancellation = new AbortController();
        controller.current = cancellation;
        let account: Account | null = null;
        let retirement: Readonly<{ dispose(): void }> | undefined;
        void (async () => {
            if (!props.serverId) throw new Error('home_unavailable');
            if (isActionInputs(reviewed) && !reviewed.machineId) throw new Error('machine_unavailable');
            account = await captureLazyActionAccountContext(props.serverId, cancellation.signal);
            if (reviewed.expectedServerIdentityId && account.serverIdentityId !== reviewed.expectedServerIdentityId) throw new Error('home_changed');
            const encryption = await account.resolveAccountEncryption();
            account.assertCurrent();
            if (!mounted.current || cancellation.signal.aborted) return;
            retirement = account.accountLifetime.onRetire(() => {
                cancellation.abort();
                if (mounted.current) { clearDraft(); setPrepared(null); setUnavailable(true); }
            });
            setPrepared({ account, mode: encryption.accountMode });
        })().catch(() => { if (mounted.current && !cancellation.signal.aborted) setUnavailable(true); });
        return () => {
            mounted.current = false;
            cancellation.abort();
            retirement?.dispose();
            account?.dispose();
        };
    }, [clearDraft, props.serverId, reviewed]);
    React.useEffect(() => { if (!props.isOpen && !started.current) clearDraft(); }, [clearDraft, props.isOpen]);
    React.useEffect(() => { if (command && props.unavailable) clearDraft(); }, [clearDraft, command, props.unavailable]);

    const cannotReach = props.unavailable || unavailable;
    React.useEffect(() => {
        if (!cannotReach) setDismissedUnavailable(false);
    }, [cannotReach]);
    const disabled = busy || settlement !== null || props.isDeciding || !props.isOpen || cannotReach;
    // Every requested input has a choice, and every value to remember has a name.
    const ready = (!command || consent) && inputs.every(input => {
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
                setBusy(false);
                if (command) props.tray?.onSendSettled?.();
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
    const outcome = fillResult ? (props.outcomeRecorded && fillResult.fill.status !== 'filled' ? null : resolveConfidentialFillOutcome(fillResult.fill))
        : inputsResult ? resolveConfidentialInputsOutcome(inputsResult.execution, Boolean(command)) : null;
    const submitOutcome = fillResult && fill ? resolveConfidentialSubmitOutcome(fillResult.fill, fill.request.submit?.label ?? null) : null;
    const rememberFor = (path: string): string | null => fillResult ? rememberMessage(fillResult.remember, false)
        : inputsResult ? rememberMessage(inputsResult.remember.find(entry => entry.path === path)?.status ?? null, true) : null;
    const targetRow = fill?.actionId === 'browser.automation.secret.fill' ? <Item title={t('approvals.confidential.target')}
        // The site and what the entry is for; the field's own id is routing evidence, not a fact for the person.
        subtitle={joinHappierFacts(fill.request.origin, fill.request.purpose)}
        subtitleLines={0} mode="info" showChevron={false} /> : null;
    // A request settled before this view had a part in it keeps only what it was for; its outcome is the
    // Request section's, and a credential form that can no longer be used is not drawn.
    if (!props.isOpen && settlement === null && !busy && !started.current) {
        return targetRow ? <ItemGroup title={t('approvals.confidential.title')}>{targetRow}</ItemGroup> : null;
    }
    // In the tray the request's facts sit on its title's column, so its lines are words, not inset rows.
    const unavailableRow = !cannotReach ? null : props.tray
        ? <View style={styles.trayUnavailable} testID="approvals.secret-unavailable">
            <Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.foreground} />
            <Text variant="meta" style={styles.trayUnavailableText}>{t('approvals.confidential.unavailable')}</Text>
        </View>
        : <Item title={t('approvals.confidential.unavailable')} mode="info" showChevron={false} />;
    const outcomeRow = outcome ? <Item title={outcome.title} subtitle={outcome.detail ?? undefined} titleLines={0} subtitleLines={0}
        icon={outcome.warning ? <Icon name="warning" size={ICON_SIZE.md} color={theme.colors.state.warning.foreground} /> : undefined}
        mode="info" showChevron={false} testID="approvals.secret-outcome" /> : null;
    const suffix = (index: number) => index === 0 ? '' : `.${index}`;
    const updateDraft = (input: ConfidentialActionInput, next: Draft) => {
        // A command secret's consent covers the choice it was given beside; changing the kind asks again.
        if (command && next.mode !== draftFor(input.path).mode) setConsent(false);
        setDrafts(current => ({ ...current, [input.path]: next }));
    };
    const entry = (input: ConfidentialActionInput, index: number) => <CredentialEntry input={input} draft={draftFor(input.path)}
        testIDSuffix={suffix(index)} prepared={prepared} disabled={disabled} defaultName={defaultName(input)}
        typeOnly={Boolean(command)} onSubmit={command ? () => { void continueFill(); } : undefined}
        choiceInBody={Boolean(command)} onChange={next => updateDraft(input, next)} />;
    const modeChoice = (input: ConfidentialActionInput, index: number) => <CredentialModeChoice draft={draftFor(input.path)}
        disabled={disabled} testIDSuffix={suffix(index)} onChange={next => updateDraft(input, next)} />;
    const rememberedRow = (input: ConfidentialActionInput, index: number) => {
        const message = rememberFor(input.path);
        return message ? <Item title={message} mode="info" showChevron={false} testID={`approvals.secret-remembered${suffix(index)}`} /> : null;
    };
    const decisions = <ApprovalDecisionBar layout={props.tray ? 'inline' : 'stacked'} size={props.tray ? 'small' : undefined} busy={busy || props.isDeciding}
            approve={command && (settlement || (cannotReach && !busy)) ? undefined : { testID: 'approvals.secret-continue', label: approveTitle, busy,
                disabled: disabled || !prepared || !ready, onPress: continueFill }}
            // One way out: Deny answers the agent, so it stops waiting for a credential that will not come.
            reject={props.isOpen && !(command && cannotReach) ? { testID: 'approvals.reject', disabled: props.unavailable || settlement !== null,
                onPress: async () => { clearDraft(); await props.onDecision('reject'); } } : undefined}
            dismiss={command && (settlement || (cannotReach && !busy)) && props.tray?.onDismiss
                ? { testID: 'approvals.secret-dismiss', onPress: () => {
                    if (cannotReach && !settlement) setDismissedUnavailable(true);
                    props.tray?.onDismiss?.();
                } } : undefined} />;
    const decisionBar = <ItemGroup surface="none"><SectionContentRow>{decisions}</SectionContentRow></ItemGroup>;
    if (command) {
        if (dismissedUnavailable && cannotReach && !settlement) return null;
        const input = inputs[0]!;
        const body = <View style={styles.commandBody}>
            {/* In the tray the purpose is the request's subtitle; the variable its commands read is one quiet fact. */}
            {props.tray ? <Text variant="meta" style={styles.commandVariable}>
                {joinHappierFacts(t('approvals.confidential.commandVariable'), command.variable)}</Text>
                : <Item title={command.purpose} subtitle={t('approvals.confidential.commandVariable')} detail={command.variable}
                    titleLines={0} mode="info" showChevron={false} />}
            {busy || (props.isOpen && !started.current && !cannotReach) ? <>
                {entry(input, 0)}
                <View style={styles.commandConsent}>
                    <Text variant="meta" style={styles.commandConsequence}>{t('approvals.confidential.commandConsequence')}</Text>
                    <HappierPressable accessibilityRole="checkbox" checked={consent} onPress={() => setConsent(previous => !previous)}
                        disabled={disabled} testID="approvals.secret-command-consent" style={styles.commandCheckbox}
                        accessibilityLabel={joinHappierFacts(t('approvals.confidential.commandConsent'), t('approvals.confidential.commandConsequence'))}>
                        <SelectionCheckGlyph state={consent ? 'checked' : 'unchecked'} />
                        <Text variant="meta" emphasis="medium" style={styles.commandConsentLabel}>{t('approvals.confidential.commandConsent')}</Text>
                    </HappierPressable>
                </View>
            </> : null}
            {unavailableRow && props.serverId
                ? <HomeReachabilityGate variant="line" relevantServerIds={[props.serverId]}>{unavailableRow}</HomeReachabilityGate>
                : unavailableRow}
            {outcomeRow}
            {rememberedRow(input, 0)}
        </View>;
        return props.tray ? props.tray.render(body, decisions, command.purpose) : <><ItemGroup>{body}</ItemGroup>{decisionBar}</>;
    }
    if (!fill) {
        // One section per requested input, titled by what the Action calls it; the privacy promise is said once.
        return <>
            {inputs.map((input, index) => <ItemGroup key={input.path} title={input.label} action={modeChoice(input, index)}
                description={index === 0 ? t('approvals.confidential.inputsDescription') : undefined}>
                {entry(input, index)}
                {index === inputs.length - 1 ? <>{unavailableRow}{outcomeRow}</> : null}
                {rememberedRow(input, index)}
            </ItemGroup>)}
            {decisionBar}
        </>;
    }
    return <>
        <ItemGroup title={t('approvals.confidential.title')} description={t('approvals.confidential.description')}
            action={modeChoice(inputs[0]!, 0)}>
            {targetRow}
            {entry(inputs[0]!, 0)}
            {fill.request.submit ? <Item title={fill.request.submit.label} subtitle={fill.request.submit.consequence}
                subtitleLines={0} showChevron={false} rightElement={<Switch testID="approvals.secret-submit" value={submit}
                    onValueChange={setSubmit} disabled={disabled} accessibilityLabel={fill.request.submit.label}
                    accessibilityHint={fill.request.submit.consequence} />} /> : null}
            {unavailableRow}
            {outcomeRow}
            {submitOutcome ? <Item mode="info" showChevron={false} title={submitOutcome} /> : null}
            {rememberedRow(inputs[0]!, 0)}
        </ItemGroup>
        {decisionBar}
    </>;
}

export type ConfidentialSecretTrayPresentation = Readonly<{
    /** `subtitle`: what the request is for, under its name. */
    render: (body: React.ReactNode, footer: React.ReactNode, subtitle?: string) => React.ReactNode;
    unavailable?: boolean;
    onSendStarted?: () => void;
    onSendSettled?: () => void;
    onDismiss?: () => void;
}>;

const styles = StyleSheet.create((theme) => ({
    commandBody: { gap: theme.space.s8 },
    // The consequence and its consent sit in the tray's own neutral flow (same chrome as every composer request):
    // the consequence reads as a quiet fact, and only the consent the person must give carries the amber.
    commandConsent: {
        alignItems: 'flex-start',
        gap: theme.space.s6,
    },
    commandConsequence: { color: theme.colors.text.secondary },
    commandVariable: { color: theme.colors.text.secondary },
    // Nothing was sent: the one line in the trouble hue's glyph, its words whole at every width.
    trayUnavailable: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
    trayUnavailableText: { flexShrink: 1, color: theme.colors.text.primary },
    commandConsentLabel: { color: theme.colors.state.warning.foreground, flexShrink: 1 },
    commandCheckbox: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
