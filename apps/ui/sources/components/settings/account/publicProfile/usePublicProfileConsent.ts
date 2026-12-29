import * as React from 'react';
import type { PublicProfileField } from '@happier-dev/protocol/account/publicProfile';
import type { PublicProfileOwnerRecordV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { PublicProfileUpdateResultV1Schema, type PublicProfileMetadataSelectionV1 } from '@happier-dev/protocol/account/publicProfileIntents';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { publicProfileActionRefusalNotice, publicProfileMutationNotice } from './publicProfileMutation';
import { publicProfileConsentHasContent, publicProfileConsentRestoration, setPublicProfileDraftField, type PublicProfileDraft } from './publicProfileDraft';

type AcknowledgedConsent = Readonly<{
  kind: 'acknowledged';
  field: PublicProfileField;
  previousShown: boolean;
  restore?: PublicProfileMetadataSelectionV1;
}>;

type UnacknowledgedConsent =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'pending'; field: PublicProfileField; shown: boolean }>
  | Readonly<{ kind: 'failed'; field: PublicProfileField; shown: boolean; errorCode: string; notice?: string | null; restore?: PublicProfileMetadataSelectionV1 }>;

export type PublicProfileConsentState =
  | UnacknowledgedConsent
  | (AcknowledgedConsent & Readonly<{ hasContent: boolean }>);

/** Published consent is acknowledged independently; placement and Look remain private until Apply. */
export function usePublicProfileConsent(input: Readonly<{
  record: PublicProfileOwnerRecordV1 | null;
  draft: PublicProfileDraft | null;
  setDraft: React.Dispatch<React.SetStateAction<PublicProfileDraft | null>>;
  execution: Pick<ReturnType<typeof useMountedActionExecution>, 'execute'>;
  onAcknowledged: (record: PublicProfileOwnerRecordV1 | null) => void;
  reload: () => Promise<unknown>;
}>) {
  const [state, setState] = React.useState<UnacknowledgedConsent | AcknowledgedConsent>({ kind: 'idle' });
  const pending = React.useRef(false);
  const acknowledgedPolicy = input.record?.state !== 'draft' ? input.record?.policy : null;
  if (state.kind === 'acknowledged'
    && (!acknowledgedPolicy || acknowledgedPolicy.fields[state.field] === state.previousShown)) {
    setState({ kind: 'idle' });
  }
  React.useEffect(() => {
    if (acknowledgedPolicy) input.setDraft(current => current && current.policy !== acknowledgedPolicy
      ? { ...current, policy: acknowledgedPolicy } : current);
  }, [acknowledgedPolicy, input.setDraft]);
  const updateField = async (field: PublicProfileField, shown: boolean, restore?: PublicProfileMetadataSelectionV1) => {
    if (!input.draft || pending.current) return;
    if (!input.record || input.record.state === 'draft') {
      input.setDraft(current => current ? setPublicProfileDraftField(current, field, shown) : current);
      return;
    }
    const policy = input.record.policy;
    const withdrawn = shown ? undefined : publicProfileConsentRestoration(input.record, field);
    if (!policy || policy.fields[field] === shown) return;
    pending.current = true;
    setState({ kind: 'pending', field, shown });
    try {
      const outcome = await input.execution.execute('account.public_profile.update', {
        policy: { fields: { [field]: shown } },
        ...(restore ? { restoreMetadataSelection: restore } : {}),
      });
      if (!outcome.ok) {
        setState({ kind: 'failed', field, shown, restore,
          errorCode: outcome.errorCode === 'outcome_unknown' ? 'action_uncertain' : outcome.errorCode,
          notice: publicProfileActionRefusalNotice(outcome) });
        if (outcome.errorCode === 'outcome_unknown') await input.reload();
        return;
      }
      const result = PublicProfileUpdateResultV1Schema.parse(outcome.result);
      if (result.kind !== 'updated' || !result.record?.policy) {
        setState({ kind: 'failed', field, shown, restore,
          errorCode: result.kind === 'unavailable' ? result.reason : 'invalid_action_output',
          notice: result.kind === 'unavailable' ? publicProfileMutationNotice(result) : null });
        return;
      }
      const acknowledgedPolicy = result.record.policy;
      input.onAcknowledged(result.record);
      input.setDraft(current => current ? { ...current, policy: acknowledgedPolicy } : current);
      setState({ kind: 'acknowledged', field, previousShown: policy.fields[field], restore: withdrawn });
    } catch {
      // An uncertain dispatch is never represented as a confirmed hide or automatically replayed.
      setState({ kind: 'failed', field, shown, restore, errorCode: 'action_uncertain' });
      await input.reload();
    } finally {
      pending.current = false;
    }
  };
  const undo = async () => {
    if (state.kind === 'acknowledged') await updateField(state.field, state.previousShown, state.restore);
  };
  const retry = async () => {
    if (state.kind === 'failed' && state.errorCode !== 'action_uncertain') await updateField(state.field, state.shown, state.restore);
  };
  const status: PublicProfileConsentState = state.kind === 'acknowledged'
    ? { ...state, hasContent: input.record !== null && publicProfileConsentHasContent(input.record, state.field) }
    : state;
  return { state: status, updateField, undo, retry };
}
