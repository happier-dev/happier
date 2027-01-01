import { publishPresentationNotice, readPresentationNotices, retirePresentationNotice, subscribePresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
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
  /** Code steps of this Run whose tools Restricted access refuses, by name (`readCodeStepsWithTools`). */
  codeStepsWithTools?: readonly string[];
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
  const { title, signIn, codeSteps, visibility, purposes } = readRequesterDisclosureCopy(model, false);
  return { title, description: `${codeSteps}${[signIn, visibility].filter(Boolean).join(' ')}${purposes}` };
}

/**
 * The same facts in two places, each said once: whose Machine and how the sign-in lands there (`title`, `signIn`) stay
 * beside a fixed primary, and what follows from it (`explanation`) scrolls with the rest.
 */
export function formatSplitRequesterDisclosureCopy(
  model: RequesterDisclosureModel,
): Readonly<{ title: string; signIn: string; explanation: string }> {
  const { title, signIn, codeSteps, visibility, purposes } = readRequesterDisclosureCopy(model, true);
  const use = model.signIn === 'full' ? ` ${t('machineRequester.signInUse', { machine: model.machine })}` : '';
  return { title, signIn, explanation: `${codeSteps}${visibility}${use}${purposes}` };
}

function readRequesterDisclosureCopy(model: RequesterDisclosureModel, storedOnly: boolean) {
  const title = formatRequesterRunsOn(model.owner, model.machine);
  if (model.signIn === 'none') {
    return { title, signIn: t('errors.restrictedMachineOperationUnsupported'), codeSteps: '', visibility: '', purposes: '' };
  }
  const signIn =
    model.signIn === 'scoped'
      ? t(model.retention === 'run' ? 'machineRequester.scopedRunSignIn' : 'machineRequester.scopedSignIn', {
          machine: model.machine,
        })
      : model.signIn === 'keptSchedule' ? t('machineRequester.keptScheduleSignIn', { machine: model.machine })
      : t('machineRequester.fullSignIn', {
          machine: model.machine,
          ...(model.retention ? { retention: model.retention } : {}),
          ...(storedOnly ? { storedOnly } : {}),
        });
  const visibility = model.owner
    ? t('machineRequester.osVisibility', { owner: model.owner, machine: model.machine })
    : t('machineRequester.osVisibilityUnnamed', { machine: model.machine });
  const purposes = model.signInPurposes?.length
    ? ` ${t('machineRequester.signInPurposes', { purposes: model.signInPurposes.join(', '),
        ...(model.retention === 'run' ? { retention: 'run' as const } : {}) })}`
    : '';
  const codeSteps = model.signIn === 'scoped' && model.retention === 'run' && model.codeStepsWithTools?.length
    ? `${t('workflows.start.codeStepTools', { steps: joinList(model.codeStepsWithTools), count: model.codeStepsWithTools.length })}\n`
    : '';
  return { title, signIn, codeSteps, visibility, purposes };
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

type RequesterMachineNotice = RequesterMachineKey & Readonly<{
  serverId: string;
  sendsSignIn?: boolean;
  /** The person's connected accounts that go there, by the names shown to them. */
  accountNames?: readonly string[];
  purpose?: 'schedule';
}>;

/** Whether the notice tells of a stored sign-in: only while the person has Full access there. Restricting it ends the sign-in. */
export function requesterMachineNoticeTellsSignIn(params: Readonly<{ serverId: string; machineId: string; sendsSignIn?: boolean }>): boolean {
  return params.sendsSignIn !== false && readRequesterSignIn(
    resolveServerScopedMachine(storage.getState(), params.serverId, params.machineId)?.accessClass, 'session') === 'full';
}

let following: Readonly<{ key: string; namesAccounts: boolean; stop(): void }> | undefined;

/** Present the Account's claimed first-use notice, and keep it true while it is up: the access they have, the Machine's name. */
export function presentRequesterMachineNotice(params: RequesterMachineNotice): void {
  const key = requesterMachineNoticeId(params);
  const namesAccounts = Boolean(params.accountNames?.length);
  // The same start tells of its accounts and then of the sign-in: the notice with the names says both.
  if (!namesAccounts && (disclosedOnPage.has(key) || (following?.key === key && following.namesAccounts))) return;
  following?.stop();
  let said = readRequesterMachineNoticeText(params);
  const publish = () => publishPresentationNotice({ key, severity: 'info', sticky: true, ...said });
  publish();
  const readMachine = () => resolveServerScopedMachine(storage.getState(), params.serverId, params.machineId);
  let known = readMachine() !== null;
  const stopAccess = subscribeServerScopedMachineTargets(() => storage.getState(), [params], () => {
    const shared = readMachine() !== null;
    // No longer shared with them: there is nothing left to tell.
    if (known && !shared) { retirePresentationNotice(key); return; }
    known = shared;
    const says = readRequesterMachineNoticeText(params);
    if (says.message === said.message) return;
    said = says;
    publish();
  });
  const stopNotices = subscribePresentationNotices(() => {
    if (!readPresentationNotices().some(notice => notice.key === key)) following?.stop();
  });
  following = { key, namesAccounts, stop: () => { following = undefined; stopAccess(); stopNotices(); } };
}

function readRequesterMachineNoticeText(params: RequesterMachineNotice): Readonly<{ emphasis: string; message: string }> {
  // A host name like "NODE3-5-36-33" wraps around the name, never inside it.
  const record = resolveServerScopedMachine(storage.getState(), params.serverId, params.machineId);
  const machine = readMachineNameBesideOwner(record) ?? keepHyphenatedNameTogether(params.machineId);
  const owner = record?.access?.custodian.displayName?.trim() || null;
  const title = formatRequesterRunsOn(owner, machine);
  const visibility = owner
    ? t('machineRequester.osVisibility', { owner, machine })
    : t('machineRequester.osVisibilityUnnamed', { machine });
  const accounts = params.accountNames?.length
    ? params.purpose === 'schedule'
      ? `${t('machinePresets.setup.tab.signInsTitle', { machine })}: ${joinList(params.accountNames)}\n`
      : `${t('machineRequester.accountsGoAlong', { accounts: joinList(params.accountNames), count: params.accountNames.length })} `
    : '';
  return {
    emphasis: title,
    // No action beside it: the text keeps the notice's full width; the Runs-on badge links the help page.
    message: `${title}\n${accounts}${requesterMachineNoticeTellsSignIn(params)
      ? t('machineRequester.toldOnce')
      : `${visibility} ${t('machines.sharing.accessClass.scopedStartNoSignIn')}`}`,
  };
}
