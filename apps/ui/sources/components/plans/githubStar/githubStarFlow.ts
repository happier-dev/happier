import { MMKV } from 'react-native-mmkv';

import {
  GITHUB_STAR_ACTION_ID_V1,
  GITHUB_STAR_STATUS_ACTION_ID_V1,
  GithubStarResultV1Schema,
  GithubStarStatusResultV1Schema,
  type GithubStarResultV1,
  type GithubStarStatusResultV1,
} from '@happier-dev/protocol/plans/githubStarV1';

import { log } from '@/log';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveMachinePresence } from '@/sync/domains/machines/reachability/machinePresence';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { isMachineCustodyRefusal } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

/**
 * The one GitHub star flow (plan 05): the ask card above the composer and the permanent row in
 * Plans & Supporters both read the Machine's status, star as the account they were shown, and
 * record the close here.
 */
export type SupporterAsk = 'star' | 'supporter_prompt';
export type GithubStarAnswer =
  | Readonly<{ status: 'starred' }>
  | Extract<GithubStarStatusResultV1, { status: 'unstarred' }>;

const execute = createFrontDoorActionExecute();
let markers: MMKV | undefined;

// A close is the person's answer on this device, whichever Home or Account they open next.
function markerKey(ask: SupporterAsk) {
  return `supporter.ask.${ask}`;
}

/** This device's record of closed asks; throws where device storage is unavailable. */
export function isSupporterAskClosedOnDevice(ask: SupporterAsk): boolean {
  markers ??= new MMKV();
  return markers.getBoolean(markerKey(ask)) === true;
}

function actionContext({ scope }: ActiveServerAccountScopeLifetime) {
  return {
    surface: 'ui' as const,
    serverId: scope.serverId,
    expectedAccountId: scope.accountId,
  };
}

export async function closeSupporterAsk(
  lifetime: ActiveServerAccountScopeLifetime,
  ask: SupporterAsk,
) {
  try {
    markers ??= new MMKV();
    markers.set(markerKey(ask), true);
  } catch {
    log.log('Unable to save supporter ask close on this device');
  }
  if (!lifetime.isCurrent()) return;
  try {
    const result = await execute(
      'supporter.ask.close',
      { ask },
      actionContext(lifetime),
    );
    if (!result.ok) throw new Error('Supporter ask close refused');
  } catch {
    log.log('Unable to save supporter ask close on the Home');
  }
}

/** No Machine, or one that only its custodian may star from, reads as `web`; any other failure as `unknown`. */
export async function readGithubStarStatus(
  lifetime: ActiveServerAccountScopeLifetime,
  machineId: string | null,
  signal?: AbortSignal,
): Promise<GithubStarStatusResultV1> {
  const outcome = machineId
    ? await execute(
        GITHUB_STAR_STATUS_ACTION_ID_V1,
        { machineId },
        { ...actionContext(lifetime), ...(signal ? { signal } : {}) },
      )
    : null;
  if (outcome?.ok) return GithubStarStatusResultV1Schema.parse(outcome.result);
  return {
    status:
      !outcome ||
      isMachineCustodyRefusal(outcome.errorCode, outcome.failureCause)
        ? 'web'
        : 'unknown',
  };
}

/**
 * Plans & Supporters has no Session to name a Machine: ask the Home's owned Machines, most recently
 * active first and those with no known activity last, until one answers. Null when none does, so the caller opens GitHub instead.
 */
export async function readOwnedMachineGithubStarStatus(
  lifetime: ActiveServerAccountScopeLifetime,
): Promise<Readonly<{ machineId: string; answer: GithubStarAnswer }> | null> {
  const candidates = resolveVisibleMachinesForActiveServerFromState(
    getStorage().getState(),
  )
    .filter((machine) => machine.isShared === false)
    .map((machine) => ({
      id: machine.id,
      presence: resolveMachinePresence(machine),
      activeAt: readMachineActivity(machine).activeAt ?? 0,
    }))
    .filter((machine) => machine.presence !== 'offline')
    .sort(
      (a, b) =>
        Number(b.presence === 'online') - Number(a.presence === 'online') ||
        b.activeAt - a.activeAt,
    );
  for (const candidate of candidates) {
    if (!lifetime.isCurrent()) return null;
    try {
      const answer = await readGithubStarStatus(lifetime, candidate.id);
      if (answer.status === 'starred')
        return { machineId: candidate.id, answer: { status: 'starred' } };
      if (answer.status === 'unstarred')
        return { machineId: candidate.id, answer };
    } catch {
      log.log('GitHub star status unavailable on a Machine');
    }
  }
  return null;
}

/**
 * Stars as the account the person was shown; the Machine answers `account_changed` instead when its
 * GitHub account is no longer that one. GitHub forbids automated starring, so only a person's press
 * in the app reaches this. Null when the Machine refused.
 */
export async function starHappierOnGitHub(
  lifetime: ActiveServerAccountScopeLifetime,
  machineId: string,
  expectedLogin: string,
): Promise<GithubStarResultV1 | null> {
  const result = await execute(
    GITHUB_STAR_ACTION_ID_V1,
    { machineId, expectedLogin },
    {
      ...actionContext(lifetime),
      authority: 'present_user',
      actionCaller: { kind: 'host' },
    },
  );
  return result.ok ? GithubStarResultV1Schema.parse(result.result) : null;
}
