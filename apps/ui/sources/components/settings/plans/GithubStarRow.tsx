import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { GithubStarStatusResultV1 } from '@happier-dev/protocol/plans/githubStarV1';

import {
  closeSupporterAsk,
  readOwnedMachineGithubStarStatus,
  starHappierOnGitHub,
} from '@/components/plans/githubStar/githubStarFlow';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import {
  captureActiveServerAccountScopeLifetime,
  type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import { HAPPIER_GITHUB_URL } from '@/utils/url/happierGithubUrl';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

type Account = Omit<
  Extract<GithubStarStatusResultV1, { status: 'unstarred' }>,
  'status'
>;
type RowState =
  | Readonly<{ kind: 'ready' }>
  /** `starring` once the star itself is on its way, rather than the account lookup. */
  | Readonly<{ kind: 'pending'; starring: boolean }>
  /** The row names the GitHub account the Machine reported (first, or after it changed) and stars as it on the next press. */
  | Readonly<{
      kind: 'confirm';
      lifetime: ActiveServerAccountScopeLifetime;
      machineId: string;
      account: Account;
    }>
  | Readonly<{ kind: 'starred' }>
  /** The Machine refused the star: the next press opens GitHub. */
  | Readonly<{ kind: 'web' }>;

const READY: RowState = { kind: 'ready' };

function accountLine(account: Account) {
  return t(
    account.source === 'gh'
      ? 'supporterAsk.starringAs'
      : 'supporterAsk.starringAsConnected',
    { login: account.login },
  );
}

/**
 * The permanent "Star Happier on GitHub" row (plan 05). The first press asks the Home's most recently
 * active owned Machine that answers which GitHub account it would star as and names it; the next press
 * stars as that account. GitHub opens when no Machine answers. A star also closes the ask card for good.
 */
export function GithubStarRow() {
  const { theme } = useUnistyles();
  const [state, setState] = React.useState<RowState>(READY);
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const settle = React.useCallback((next: RowState) => {
    if (mounted.current) setState(next);
  }, []);

  const star = React.useCallback(
    async (
      lifetime: ActiveServerAccountScopeLifetime,
      machineId: string,
      account: Account,
    ) => {
      const outcome = await starHappierOnGitHub(
        lifetime,
        machineId,
        account.login,
      );
      if (outcome?.status === 'starred') {
        settle({ kind: 'starred' });
        void closeSupporterAsk(lifetime, 'star');
      } else if (outcome?.status === 'account_changed') {
        settle({
          kind: 'confirm',
          lifetime,
          machineId,
          account: { login: outcome.login, source: outcome.source },
        });
      } else {
        settle({ kind: 'web' });
      }
    },
    [settle],
  );

  const press = React.useCallback(async () => {
    if (state.kind === 'pending' || state.kind === 'starred') return;
    const lifetime =
      state.kind === 'confirm'
        ? state.lifetime
        : captureActiveServerAccountScopeLifetime();
    if (state.kind === 'web' || !lifetime?.isCurrent()) {
      await openExternalUrl(HAPPIER_GITHUB_URL);
      return;
    }
    setState({ kind: 'pending', starring: state.kind === 'confirm' });
    try {
      if (state.kind === 'confirm') {
        await star(lifetime, state.machineId, state.account);
        return;
      }
      const found = await readOwnedMachineGithubStarStatus(lifetime);
      if (!found) {
        // A browser may block an open once the press is no longer recent; the row then offers it as its own press.
        settle({ kind: 'web' });
        // Only while the person is still on this row, in the Account they pressed it from.
        if (mounted.current && lifetime.isCurrent()) await openExternalUrl(HAPPIER_GITHUB_URL);
      } else if (found.answer.status === 'starred') {
        settle({ kind: 'starred' });
        void closeSupporterAsk(lifetime, 'star');
      } else {
        // A star is public under this GitHub account: name it, and star only on the next press.
        settle({ kind: 'confirm', lifetime, machineId: found.machineId, account: { login: found.answer.login, source: found.answer.source } });
      }
    } catch {
      settle({ kind: 'web' });
    }
  }, [settle, star, state]);

  const subtitle =
    state.kind === 'starred'
      ? t('supporterAsk.starredOnGitHub')
      : state.kind === 'pending' && state.starring
        ? t('supporterAsk.starring')
        : state.kind === 'confirm'
          ? accountLine(state.account)
          : state.kind === 'web'
            ? t('supporterAsk.openGithub')
            : t('supporterAsk.starBody');

  return (
    <Item
      testID="plan-star-github"
      title={t('supporterAsk.starOnGitHub')}
      subtitle={subtitle}
      subtitleLines={0}
      icon={<Icon name="star" size={22} color={theme.colors.text.secondary} />}
      showChevron={false}
      loading={state.kind === 'pending'}
      onPress={
        state.kind === 'starred' || state.kind === 'pending'
          ? undefined
          : () => void press()
      }
    />
  );
}
