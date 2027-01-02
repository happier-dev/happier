import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import type { SavedSecretReferenceV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { awaitActionApprovalResult } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createSavedSecretResource, type SavedSecretCreationResult } from '@/sync/ops/settings/savedSecretResourceOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { useDeviceType } from '@/utils/platform/responsive';

const ignoreExecuted = () => {};

/** Keeps the draft in the App, then delivers only the saved reference to the caller. */
export function useKeepNamedSecret({ scope, serverId, scopeKey, name, canInteract, testIDPrefix }: Readonly<{
    scope: ServerAccountScope | null;
    serverId: string;
    scopeKey: string;
    name: string;
    canInteract: boolean;
    testIDPrefix: string;
}>) {
    const [value, setValue] = React.useState('');
    const [savedReference, setSavedReference] = React.useState<SavedSecretReferenceV1 | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [lifetime, setLifetime] = React.useState<AbortController | null>(null);
    React.useEffect(() => {
        const next = new AbortController();
        setLifetime(next);
        return () => next.abort();
    }, []);
    const signal = lifetime?.signal ?? null;
    const approval = useActionApprovalContinuation({ scopeKey, serverId, onExecuted: ignoreExecuted });
    const { approvalPending, requestApproval } = approval;
    const save = async (scope: ServerAccountScope, until: AbortSignal): Promise<SavedSecretCreationResult> =>
        awaitActionApprovalResult<Extract<SavedSecretCreationResult, { ok: true }>, SavedSecretCreationResult>({
            signal: until,
            execute: async callbacks => {
                try {
                    return await createSavedSecretResource({ scope, name, kind: 'apiKey', value: value.trim(),
                        accountGrants: [], teamGrants: [], groupGrants: [], ...callbacks });
                } catch (error) {
                    if (!isTeamActionApprovalPendingError(error)) throw error;
                    requestApproval(error.registration);
                    return { approvalPending: true };
                }
            },
            succeeded: result => result,
            failed: (code, actionFailure) => ({ ok: false, reason: 'failed', failure: { code, ...(actionFailure ? { actionFailure } : {}) } }),
            aborted: () => ({ ok: false, reason: 'changed' }),
        });

    const ready = canInteract && !busy && (savedReference !== null || value.trim() !== '');
    type Deliver = (reference: SavedSecretReferenceV1, signal: AbortSignal) => Promise<string | null>;
    /** `chosen` is a secret the person already has; without it the typed value is kept first. */
    const deliver = async (onSaved: Deliver, chosen?: SavedSecretReferenceV1) => {
        if (!signal || signal.aborted || !scope || !canInteract || busy || (!chosen && !ready)) return;
        setBusy(true);
        setFailure(null);
        try {
            let reference = chosen ?? savedReference;
            if (chosen) {
                setValue('');
                setSavedReference(chosen);
            }
            if (!reference) {
                const saved = await save(scope, signal);
                if (signal.aborted) return;
                if (!saved.ok) {
                    setFailure(saved.reason === 'outcome_unknown' ? t('secrets.catalog.outcomeUnknown')
                        : resolveActionExecutionErrorMessage(saved.failure?.actionFailure ?? saved.failure, t('secrets.catalog.operationFailed')));
                    return;
                }
                setValue('');
                reference = { ref: saved.resourceRef, revision: saved.revision };
                setSavedReference(reference);
            }
            const result = await onSaved(reference, signal);
            if (!signal.aborted) setFailure(result);
        } catch (error) {
            if (!signal.aborted) setFailure(resolveActionExecutionErrorMessage(error, t('secrets.catalog.operationFailed')));
        } finally {
            if (!signal.aborted) setBusy(false);
        }
    };
    const waiting = approvalPending ? (
        <ActionApprovalPendingNotice testID={`${testIDPrefix}.approval`} presentation="line" message={t('approvals.waitingForYou')}
            summary={approval.approvalSummary} onOpenApproval={approval.openApproval} />
    ) : null;
    const keep = (onSaved: Deliver) => deliver(onSaved);
    const use = (chosen: SavedSecretReferenceV1, onSaved: Deliver) => deliver(onSaved, chosen);
    return { signal, requestApproval, keep, use, waiting, failure, controls: {
        testIDPrefix, value, onChangeText: setValue, again: savedReference !== null,
        busy: busy && !approvalPending, editable: canInteract && !busy, ready,
    } };
}

/** The only place the value stands in, and the press that keeps it; `again` once it is saved and only the rest is left. */
export function KeepNamedSecretControls(props: Readonly<{
    testIDPrefix: string;
    label: string;
    value: string;
    onChangeText(value: string): void;
    again: boolean;
    busy: boolean;
    editable: boolean;
    ready: boolean;
    onKeep(): void;
    /** Opens the secrets the person already has; the button stands only where the caller can take one. */
    onUseSaved?(): void;
}>) {
    const phone = useDeviceType() === 'phone';
    return <>
        {props.again ? null : (
            <HappierFieldBoxHeightScope heightPx={phone ? 38 : 32}>
                <View style={[fieldStyle.field, props.onUseSaved ? fieldStyle.ownLine : null]} onTouchStart={event => event.stopPropagation()}>
                    <FieldTextInput testID={`${props.testIDPrefix}.value`} value={props.value} onChangeText={props.onChangeText} secureTextEntry
                        placeholder={t('tools.askUserQuestion.projectKey.placeholder')} accessibilityLabel={props.label}
                        autoCapitalize="none" autoComplete="off" editable={props.editable} onSubmitEditing={props.onKeep} />
                </View>
            </HappierFieldBoxHeightScope>
        )}
        <RoundButton testID={`${props.testIDPrefix}.keep`} size="normal" display="secondary"
            title={t(props.again ? 'common.retry' : 'tools.askUserQuestion.projectKey.keep')}
            loading={props.busy} disabled={!props.ready} onPress={props.onKeep} />
        {props.onUseSaved && !props.again ? (
            <RoundButton testID={`${props.testIDPrefix}.use-saved`} size="normal" display="secondary"
                title={t('tools.askUserQuestion.projectKey.useSaved')} disabled={!props.editable} onPress={props.onUseSaved} />
        ) : null}
    </>;
}

const fieldStyle = StyleSheet.create({
    // On a phone it takes the room beside the button, and the button wraps below it only when its word needs the room.
    field: { flexGrow: { xs: 1, md: 0 }, flexBasis: { xs: 150, md: 170 } },
    // With two buttons the phone keeps them together on the line below.
    ownLine: { flexBasis: { xs: '100%', md: 170 } },
});
