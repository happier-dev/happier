import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { keepHyphenatedNameTogether, readMachineNameBesideOwner } from '@/utils/sessions/machineDisplayNames';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';

/** The published page that explains requester Sessions on another person's Machine (plan 42 §8). */
const SHARED_MACHINES_HELP_URL =
  'https://docs.happier.dev/accounts/session-sharing';
export const openSharedMachinesHelp = () => {
  void openExternalUrl(SHARED_MACHINES_HELP_URL);
};

export type RequesterMachineKey = Readonly<{ serverIdentityId: string; machineId: string }>;

export type RequesterDisclosureModel = Readonly<{
  /** The Machine owner's display name; null when they have none, and the copy says "someone else's". */
  owner: string | null;
  /** The Machine's name beside its owner's (`readMachineNameBesideOwner`). */
  machine: string;
  /** The Machine this is about, where the first-use notice may be about it too. */
  machineKey?: RequesterMachineKey;
  /** From `readRequesterSignIn`. */
  signIn: 'scoped' | 'full' | 'keptSchedule' | 'none';
  retention?: 'run' | 'trigger';
  /** Safe names from the resolved launch purpose projection, never credentials or Account ids. */
  signInPurposes?: readonly string[];
}>;

/**
 * What another person's Machine receives for the selected work, from the access the Home gives them there.
 */
export function readRequesterSignIn(accessClass: unknown, work: 'session' | 'run' | 'trigger' | 'keptSchedule'): RequesterDisclosureModel['signIn'] {
  return accessClass !== 'restricted' ? 'full' : work === 'trigger' ? 'none' : work === 'keptSchedule' ? 'keptSchedule' : 'scoped';
}

/** "Runs on Alice's devbox", or "someone else's devbox" when the owner has no display name: the badge, card and notice. */
export function formatRequesterRunsOn(owner: string | null, machine: string): string {
  return formatRequesterMachineCopy(owner, machine, false);
}

export function formatRequesterMachineName(owner: string | null, machine: string): string {
  return formatRequesterMachineCopy(owner, machine, true);
}

function formatRequesterMachineCopy(owner: string | null, machine: string, nameOnly: boolean): string {
  return owner
    ? t('machineRequester.runsOn', { owner, machine, nameOnly })
    : t('machineRequester.runsOnSomeoneElses', { machine, nameOnly });
}

/** The one wording of "whose Machine, how the sign-in lands, who can see it", for the card and the notice. */
export function formatRequesterDisclosureCopy(
  model: RequesterDisclosureModel,
): Readonly<{ title: string; description: string }> {
  const title = formatRequesterRunsOn(model.owner, model.machine);
  if (model.signIn === 'none') return { title, description: t('errors.restrictedMachineOperationUnsupported') };
  const signIn =
    model.signIn === 'scoped'
      ? t(model.retention === 'run' ? 'machineRequester.scopedRunSignIn' : 'machineRequester.scopedSignIn', {
          machine: model.machine,
        })
      : model.signIn === 'keptSchedule' ? t('machineRequester.keptScheduleSignIn', { machine: model.machine })
      : t('machineRequester.fullSignIn', {
          machine: model.machine,
          ...(model.retention ? { retention: model.retention } : {}),
        });
  const visibility = model.owner
    ? t('machineRequester.osVisibility', { owner: model.owner, machine: model.machine })
    : t('machineRequester.osVisibilityUnnamed', { machine: model.machine });
  const purposes = model.signInPurposes?.length
    ? ` ${t('machineRequester.signInPurposes', { purposes: model.signInPurposes.join(', '),
        ...(model.retention === 'run' ? { retention: 'run' as const } : {}) })}`
    : '';
  return {
    title,
    description: `${signIn} ${visibility}${purposes}`,
  };
}

const requesterMachineNoticeId = (key: RequesterMachineKey) => `machine-requester-use:${key.serverIdentityId}:${key.machineId}`;
/** Machines whose disclosure a page shows right now, counted by the pages that show it. */
const disclosedOnPage = new Map<string, number>();

/**
 * A page shows this Machine's disclosure to the person: the first-use notice says the same, so it stands down while
 * they read it, also one that is already up. Returns the release for when the disclosure leaves the screen.
 */
export function holdRequesterMachineNotice(machine: RequesterMachineKey): () => void {
  const id = requesterMachineNoticeId(machine);
  disclosedOnPage.set(id, (disclosedOnPage.get(id) ?? 0) + 1);
  retirePresentationNotice(id);
  return () => {
    const left = (disclosedOnPage.get(id) ?? 1) - 1;
    if (left > 0) disclosedOnPage.set(id, left);
    else disclosedOnPage.delete(id);
  };
}

/** Present the Account's claimed first-use notice. */
export function presentRequesterMachineNotice(
  params: Readonly<{
    serverId: string;
    serverIdentityId: string;
    machineId: string;
    sendsSignIn?: boolean;
  }>,
): void {
  const key = requesterMachineNoticeId(params);
  if (disclosedOnPage.has(key)) return;
  // A host name like "NLDW3-5-36-33" wraps around the name, never inside it.
  const record = resolveServerScopedMachine(storage.getState(), params.serverId, params.machineId);
  const machine = readMachineNameBesideOwner(record) ?? keepHyphenatedNameTogether(params.machineId);
  const owner = record?.access?.custodian.displayName?.trim() || null;
  const title = formatRequesterRunsOn(owner, machine);
  const visibility = owner
    ? t('machineRequester.osVisibility', { owner, machine })
    : t('machineRequester.osVisibilityUnnamed', { machine });
  publishPresentationNotice({
    key,
    severity: 'info',
    sticky: true,
    emphasis: title,
    // No action beside it: the text keeps the notice's full width; the Runs-on badge links the help page.
    message: `${title}\n${params.sendsSignIn === false
      ? `${visibility} ${t('machines.sharing.accessClass.scopedStartNoSignIn')}`
      : t('machineRequester.toldOnce')}`,
  });
}
