import * as React from 'react';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import {
  isHostedWorkerConsentAllowedOnE2eeAccount,
  type HostedWorkerSecretConsentV1,
  type HostedWorkerSecretPinV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import type { AlwaysOnOffer } from '@happier-dev/plugin-ui/components';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { readHomeSentenceName, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { useDestinationFocus } from '@/components/appShell/workspace/destinationInstanceContext';
import { useMountedShouldContinue } from '@/hooks/ui/useMountedShouldContinue';
import { ModalRoutePresentationContext } from '@/modal/context/ModalRoutePresentationContext';
import {
  readHostedWorkerAccountSecretChoices,
  readHostedWorkerSecretChoices,
  type HostedWorkerSecretChoice,
} from '@/sync/api/account/apiSavedSecretCatalog';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { tLoose } from '@/text';

export type HostedWorkerSecretChoicesRead =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; choices: readonly (HostedWorkerSecretChoice & Readonly<{ linked?: boolean }>)[] }>
  | Readonly<{ status: 'failed'; code: string }>;

function pinOf({ resourceId, revision, teamCredentialResourceId }: HostedWorkerSecretChoice) {
  return { resourceId, resourceRevision: revision, ...(teamCredentialResourceId ? { teamCredentialResourceId } : {}) };
}

function readErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : 'unknown_error';
}

type ConsentedMaterial = Pick<Parameters<typeof createSavedSecretResource>[0], 'value' | 'source'>;

/** The key the Home may now use, or why there is none; `failure: null` is the person declining the terms. */
export type HostedWorkerSecretGrant = Readonly<{ pin: HostedWorkerSecretPinV1 }> | Readonly<{ pin: null; failure: string | null }>;

type ConsentedSecretInput = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  consent: HostedWorkerSecretConsentV1;
  /** What the person knows it by. */
  name: string;
  /** False once whoever asked is gone: no further request is sent. */
  shouldContinue: () => boolean;
}>;

async function createConsentedSecret(input: ConsentedSecretInput & Readonly<{ material: ConsentedMaterial }>): Promise<HostedWorkerSecretGrant> {
  const { lifetime } = input;
  try {
    const create = (termsAcceptance?: {
      version: typeof HAPPIER_CLOUD_TERMS_VERSION;
    }) =>
      createSavedSecretResource({
        scope: lifetime.scope,
        name: input.name,
        kind: 'token',
        ...input.material,
        accountGrants: [],
        teamGrants: [],
        groupGrants: [],
        hostedWorkerConsents: [input.consent],
        ...(termsAcceptance ? { termsAcceptance } : {}),
      });
    let result = await create();
    if (
      !result.ok &&
      ('failure' in result ? result.failure?.code : result.reason) ===
        'terms_acceptance_required'
    ) {
      const accepted = await requestHostedTermsAcceptance(
        undefined,
        tLoose(
          'settingsAccount.nativePassword.cloudHostedSecretTermsConsent',
        ),
      );
      if (accepted && input.shouldContinue() && lifetime.isCurrent())
        result = await create({ version: HAPPIER_CLOUD_TERMS_VERSION });
    }
    const ref = result.ok ? parseSavedSecretRefV1(result.resourceRef) : null;
    if (result.ok && ref?.kind === 'shared_resource')
      return { pin: { resourceId: ref.resourceId, resourceRevision: result.revision } };
    const failure = result.ok
      ? 'invalid_action_output'
      : (('failure' in result ? result.failure?.code : undefined) ?? result.reason);
    // Declining the terms is the person's answer, not a failure.
    return { pin: null, failure: failure === 'terms_acceptance_required' ? null : failure };
  } catch (error) {
    return { pin: null, failure: readErrorCode(error) };
  }
}

/**
 * Lets the Home use a connected account, for a form whose own Save decides it. It reads the Home's list first, so a Save
 * tried again uses the key the last try made: `keep` while the Home still has it, else the account's link, else a new one.
 */
export async function allowHostedWorkerAccount(input: ConsentedSecretInput & Readonly<{
  account: QualifiedConnectedAccountRef;
  keep: HostedWorkerSecretPinV1 | null;
}>): Promise<HostedWorkerSecretGrant> {
  const { account, keep, lifetime } = input;
  try {
    const read = await readHostedWorkerAccountSecretChoices(lifetime.scope, input.consent.purpose, account);
    if (!read.ok) return { pin: null, failure: homeDomainFailureCode(read.failure) };
    if (keep && read.choices.some(choice => choice.resourceId === keep.resourceId)) return { pin: keep };
    const linked = read.choices.find(choice => choice.linked);
    if (linked) return { pin: { resourceId: linked.resourceId, resourceRevision: linked.revision } };
  } catch (error) {
    return { pin: null, failure: readErrorCode(error) };
  }
  if (!input.shouldContinue() || !lifetime.isCurrent()) return { pin: null, failure: null };
  return createConsentedSecret({ ...input, material: { source: { kind: 'qualified-connected-account', ref: account } } });
}

/**
 * The one owner of choosing a saved secret the Home may read for one consented purpose: it lists only the person's
 * own tokens carrying exactly that consent, picks the only one, and saves a new token with that consent after the
 * person pressed Save beside the Home token disclosure. The consent is the one the Saved Secret owner enforces;
 * nothing here adds another. An end-to-end encrypted secret is never offered or converted.
 *
 * With `account`, the choice is about one account the person already connected: `allow` links it with that consent
 * instead of asking for its key again, and nothing is chosen until the person says so.
 */
export function useHostedWorkerSecretChoice(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    consent: HostedWorkerSecretConsentV1;
    value: (HostedWorkerSecretPinV1 & Pick<HostedWorkerSecretChoice, 'teamCredentialResourceId'>) | null;
    onChange: (next: HostedWorkerSecretPinV1 & Pick<HostedWorkerSecretChoice, 'teamCredentialResourceId'>) => void;
    discloseSessionEncryption?: true;
    account?: QualifiedConnectedAccountRef;
    /** The Team this choice is for: a key already shared with it is chosen together with that share. */
    teamId?: string;
  }>,
) {
  const { lifetime, onChange, teamId, value } = props;
  const { service, purpose } = props.consent;
  const accountKey = props.account ? JSON.stringify([props.account.service.pluginId, props.account.service.localId, props.account.accountId]) : null;
  const account = React.useMemo(() => props.account ?? null, [accountKey]);
  const shouldContinue = useMountedShouldContinue();
  const [read, setRead] = React.useState<HostedWorkerSecretChoicesRead>({
    status: 'loading',
  });
  const [readCount, setReadCount] = React.useState(0);
  const [saving, setSaving] = React.useState(false);
  const [saveFailed, setSaveFailed] = React.useState<string | null>(null);
  // Somebody who shares the key with the Team on its own page comes back here: read the shares again, once per return,
  // and keep the list they left on screen meanwhile.
  const suspended = React.useContext(ModalRoutePresentationContext)?.suspended === true;
  const focused = useDestinationFocus();
  const away = teamId !== undefined && (suspended || !focused);
  const left = React.useRef(false);
  const returning = React.useRef(false);
  React.useEffect(() => {
    if (away) { left.current = true; return; }
    if (!left.current) return;
    left.current = false;
    returning.current = true;
    setReadCount((count) => count + 1);
  }, [away]);
  React.useEffect(() => {
    const controller = new AbortController();
    const quiet = returning.current;
    returning.current = false;
    const shown = (next: HostedWorkerSecretChoicesRead) => setRead((current) =>
      quiet && next.status !== 'ready' && current.status === 'ready' ? current : next);
    shown({ status: 'loading' });
    (account
      ? readHostedWorkerAccountSecretChoices(lifetime.scope, purpose, account, controller.signal)
      : readHostedWorkerSecretChoices(lifetime.scope, { service, purpose }, controller.signal, teamId)
    ).then(
      (result) => {
        if (controller.signal.aborted || !lifetime.isCurrent()) return;
        shown(
          result.ok
            ? { status: 'ready', choices: result.choices }
            : { status: 'failed', code: homeDomainFailureCode(result.failure) },
        );
      },
      (error: unknown) => {
        if (controller.signal.aborted || !lifetime.isCurrent()) return;
        shown({ status: 'failed', code: readErrorCode(error) });
      },
    );
    return () => controller.abort();
  }, [account, lifetime, purpose, readCount, service, teamId]);
  const choices = read.status === 'ready' ? read.choices : null;
  // The only consented token is chosen for the person, as the connection chooser does for its only account.
  const sole = !account && choices?.length === 1 ? choices[0]! : null;
  React.useEffect(() => {
    if (value === null && sole) onChange(pinOf(sole));
  }, [value, sole, onChange]);
  // The chosen key was shared with the Team since: the same key is then linked together with that share.
  const sharedSince = value && !value.teamCredentialResourceId ? choices?.find(choice => choice.teamCredentialResourceId
    && choice.resourceId === value.resourceId && choice.revision === value.resourceRevision) : undefined;
  React.useEffect(() => {
    if (sharedSince) onChange(pinOf(sharedSince));
  }, [sharedSince, onChange]);

  // The disclosure names the Home that reads the token; a Home without a hosted offer is the person's own server.
  const serverId = lifetime.scope.serverId;
  // Every reader names it inside a sentence.
  const homeName = readHomeSentenceName(serverId);
  const activeOffer = useActiveHomeAlwaysOnOffer(serverId, { homeName });
  const offer = React.useMemo<AlwaysOnOffer>(() => activeOffer.kind === 'unavailable'
    ? { kind: 'selfHosted', homeName } : activeOffer, [activeOffer, homeName]);

  // The Saved Secret owner refuses this consent on an end-to-end encrypted Account: say so instead of offering Save.
  // The mode is the one of the Account the token is saved to, whichever Home is focused. The field waits for its first
  // answer; a failed read ends that wait and the owner still decides at Save. A reconnect reads the mode again, so the
  // last answer stands meanwhile and never takes the field away from someone typing.
  const refusedOnE2ee = !isHostedWorkerConsentAllowedOnE2eeAccount(props.consent, account !== null);
  const readsAccountMode = refusedOnE2ee || props.discloseSessionEncryption === true;
  const accountMode = usePluginSurfaceAccountEncryptionMode({ accountLifetime: readsAccountMode ? lifetime : null });
  const [answered, setAnswered] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime;
    mode: 'plain' | 'e2ee' | null;
  }> | null>(null);
  const answer = readsAccountMode && answered?.lifetime === lifetime ? answered : null;
  if (readsAccountMode && (accountMode.status === 'ready' ? answer?.mode !== accountMode.mode : accountMode.status === 'unavailable' && !answer))
    setAnswered({ lifetime, mode: accountMode.status === 'ready' ? accountMode.mode : null });
  const newTokenRefused = refusedOnE2ee && answer?.mode === 'e2ee';
  const shownRead: HostedWorkerSecretChoicesRead =
    refusedOnE2ee && !answer && read.status === 'ready' ? { status: 'loading' } : read;

  const retry = React.useCallback(() => setReadCount((count) => count + 1), []);
  const choose = React.useCallback(
    (choice: HostedWorkerSecretChoice) => onChange(pinOf(choice)),
    [onChange],
  );

  /** Saves the token, or the link to a connected account, with this one consent and chooses it; true once chosen. */
  const saveConsented = async (material: ConsentedMaterial, name: string): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    setSaveFailed(null);
    const saved = await createConsentedSecret({ lifetime, consent: { service, purpose }, material, name, shouldContinue });
    if (!shouldContinue() || !lifetime.isCurrent()) return false;
    setSaving(false);
    if (!saved.pin) {
      setSaveFailed(saved.failure);
      return false;
    }
    onChange(saved.pin);
    retry();
    return true;
  };

  /** Saves `token` readable by the Home with this one consent and chooses it; resolves true once chosen. */
  const save = async (token: string, name: string): Promise<boolean> => {
    const secret = token.trim();
    return secret ? await saveConsented({ value: secret }, name) : false;
  };

  /** Lets the Home use the connected account: its existing link when it has one, else a new one called `name`. */
  const allow = async (name: string): Promise<boolean> => {
    const linked = choices?.find((choice) => choice.linked);
    if (linked) {
      choose(linked);
      return true;
    }
    return account ? await saveConsented({ source: { kind: 'qualified-connected-account', ref: account } }, name) : false;
  };

  return { read: shownRead, retry, choose, save, allow, saving, saveFailed, offer, newTokenRefused, sessionsEndToEndEncrypted: answer?.mode === 'e2ee' };
}
