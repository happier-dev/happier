import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useAttachableRemoteWorkspaces } from '@/components/settings/machines/managed/useAttachableRemoteWorkspaces';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { remoteHostsUnavailableTitle, useRemoteHostsAvailability } from '@/components/settings/remoteHosts/collection/remoteHostsAvailability';
import { useRemoteHostOutcomeActions } from '@/components/settings/remoteHosts/useRemoteHostOutcomeActions';
import { getDefaultSystemTaskRunner, useSystemTaskSnapshot, type SystemTaskRunner } from '@/components/systemTasks';
import { SystemTaskProgressCard } from '@/components/systemTasks/SystemTaskProgressCard';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { getRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';

import type { ProjectsListModel } from './useProjectsListModel';

/** What the "+" needs to offer folders in attached workspaces (remote workspaces F1). */
export type ProjectsAddMenuRemote = Readonly<{
  serverId: string;
  onAdd: ProjectsListModel['addProjectFromRemoteWorkspace'];
}>;

/** The one service whose account lists workspaces to attach. */
const CODER_ACCOUNT_SERVICE = { pluginId: 'happier.machine.coder', localId: 'coder-account' } as const;
const ITEM_PREFIX = 'remote:';
const WORKSPACE_ITEM_SEPARATOR = '\u0000';
const REMOTE_SUBMENU_MAX_WIDTH_PX = 360;

const STATUS_KEY = {
  running: 'projects.identity.serverFolderStatusRunning',
  stopped: 'projects.identity.serverFolderStatusStopped',
  starting: 'projects.identity.serverFolderStatusStarting',
} as const;

function RemoteWorkspaceSetupProgress(props: CustomModalInjectedProps & Readonly<{
  runner: SystemTaskRunner;
  taskId: string;
  title: string;
  cancel: () => void;
}>) {
  const { runner, taskId, title, cancel, onClose } = props;
  const snapshot = useSystemTaskSnapshot(runner, taskId);
  const result = snapshot?.result;
  React.useEffect(() => {
    if (result) onClose();
  }, [result, onClose]);
  if (!snapshot || result) return null;
  return <SystemTaskProgressCard snapshot={snapshot} title={title} onCancel={cancel} />;
}

/**
 * "A folder on a server…" lists workspaces from connected Accounts and saved Remote Hosts.
 * Reads follow the open submenu and continue through preparation of the chosen workspace.
 */
export function useRemoteWorkspaceAddItem(
  input: Readonly<{
    remote: ProjectsAddMenuRemote | null | undefined;
    menuOpen: boolean;
    testID: string;
  }>,
): Readonly<{
  item: DropdownMenuItem | null;
  select(itemId: string): boolean;
}> {
  const { theme } = useUnistyles();
  const router = useRouter();
  const { remote, menuOpen, testID } = input;
  const remoteHosts = useRemoteHostsAvailability();
  const scope = useActiveServerAccountScope(remote?.serverId ?? null, Boolean(remote));
  const runner = getDefaultSystemTaskRunner();
  const { setupAsMachine } = useRemoteHostOutcomeActions({ runner, scope });
  const [submenuOpened, setSubmenuOpened] = React.useState(false);
  const [preparing, setPreparing] = React.useState(false);
  const [chosenAccount, setChosenAccount] = React.useState<string>();
  const reading = Boolean(remote) && (preparing || (menuOpen && submenuOpened));
  if (!menuOpen && !preparing && (submenuOpened || chosenAccount)) {
    // A closed menu reads nothing; the next open lists again.
    setSubmenuOpened(false);
    setChosenAccount(undefined);
  }
  const state = useAttachableRemoteWorkspaces({
    serverId: remote?.serverId ?? '',
    open: reading,
    bindingId: chosenAccount,
    listAll: true,
  });
  if (
    state.kind === 'choose_account' &&
    state.accounts.length === 1 &&
    !state.accounts[0]!.workspaceId &&
    chosenAccount !== state.accounts[0]!.bindingId
  ) {
    // One connected account: its workspaces are the list, with no account step.
    setChosenAccount(state.accounts[0]!.bindingId);
  }

  const item = React.useMemo((): DropdownMenuItem | null => {
    if (!remote) return null;
    const row = (
      id: string,
      fields: Omit<DropdownMenuItem, 'id' | 'testID'>,
    ): DropdownMenuItem => ({
      id: `${ITEM_PREFIX}${id}`,
      testID: `${testID}:remote:${id}`,
      ...fields,
    });
    const connect = row('connect', {
      title: t('projects.identity.serverFolderConnect'),
      icon: <Icon name="terminal" size={16} />,
      category: '',
    });
    const addRemoteHost = row('addHost', {
      title: t('projects.identity.serverFolderAddRemoteHost'),
      icon: <Icon name="plus" size={16} />,
      category: '',
      // Where the page could only say why it can't add one, the row says it.
      ...(remoteHosts === 'available'
        ? {}
        : { disabled: true, subtitle: remoteHostsUnavailableTitle(remoteHosts) }),
    });
    const footerRows = [connect, addRemoteHost];
    const failureRow = (id: string, code: string, message: string | null, category?: string) => {
      const reason =
        message ||
        resolveActionExecutionErrorMessage(
          { code },
          t('errors.tryAgain'),
        );
      return row(id, {
        // Short single-line title + wrapping subtitle avoids mid-word clamping on 390px phone & 360px desktop.
        title: t('projects.identity.serverFolderListFailedTitle'),
        subtitle: reason,
        rightElement: (
          <Text
            variant="body"
            numberOfLines={1}
            style={{ color: theme.colors.text.link }}
          >
            {t('common.retry')}
          </Text>
        ),
        icon: (
          <Icon
            name="warning-circle"
            size={16}
            color={theme.colors.state.danger.foreground}
          />
        ),
        ...(category ? { category } : {}),
        keepMenuOpen: true,
      });
    };
    const renderWorkspaceRow = (
      id: string,
      workspace: Readonly<{
        id: string;
        name: string;
        template: string | null;
        status: 'running' | 'stopped' | 'starting' | 'unknown';
      }>,
      category: string,
    ) =>
      row(id, {
        title: workspace.name,
        // Start preparation before the parent closes, preserving the listing's demand.
        keepMenuOpen: true,
        ...(workspace.template ? { subtitle: workspace.template } : {}),
        icon: <Icon name="terminal" size={16} />,
        category,
        ...(workspace.status !== 'unknown'
          ? {
              rightElement: (
                <Text
                  variant="body"
                  numberOfLines={1}
                  style={{ color: theme.colors.text.secondary }}
                >
                  {t(STATUS_KEY[workspace.status])}
                </Text>
              ),
            }
          : {}),
      });
    let items: DropdownMenuItem[];
    let searchable = false;
    if (!reading || state.kind === 'loading') {
      items = [
        row('loading', {
          title: t('projects.identity.serverFolderLoading'),
          disabled: true,
          loading: true,
        }),
      ];
    } else if (state.kind === 'failed') {
      items = [failureRow('retry', state.code, state.message), ...footerRows];
    } else if (state.kind === 'groups') {
      const grouped: DropdownMenuItem[] = [];
      let totalChoices = 0;
      for (const account of state.accounts) {
        const category = `${account.title} · ${t('projects.checkouts.via', { machine: account.controller.name })}`;
        if (account.kind === 'loading') {
          grouped.push(
            row(`loading:${account.bindingId}`, {
              title: t('projects.identity.serverFolderLoading'),
              disabled: true,
              loading: true,
              category,
            }),
          );
        } else if (account.kind === 'failed') {
          grouped.push(failureRow(`retry:${account.bindingId}`, account.code, account.message, category));
        } else if (account.workspaces.length === 0) {
          grouped.push(
            row(`empty:${account.bindingId}`, {
              title: t('projects.identity.serverFolderNoWorkspaces', {
                account: account.title,
              }),
              disabled: true,
              category,
            }),
          );
        } else {
          totalChoices += account.workspaces.length;
          for (const workspace of account.workspaces) {
            grouped.push(
              renderWorkspaceRow(
                `workspace:${account.bindingId}${WORKSPACE_ITEM_SEPARATOR}${workspace.id}`,
                workspace,
                category,
              ),
            );
          }
        }
      }
      if (state.remoteHosts.length > 0) {
        totalChoices += state.remoteHosts.length;
        const hostsCategory = `${t('projects.identity.serverFolderRemoteHostsCategory')} · ${t('projects.checkouts.via', { machine: state.remoteHosts[0]!.controller.name })}`;
        for (const host of state.remoteHosts) {
          grouped.push(
            row(`host:${host.bindingId}`, {
              title: host.title,
              ...(host.needsSavedCredential
                ? { disabled: true, subtitle: t('settingsRemoteHostsPage.foldersNeedSavedCredential') }
                : host.target ? { subtitle: host.target } : {}),
              icon: <Icon name="hard-drives" size={16} />,
              category: hostsCategory,
              keepMenuOpen: true,
            }),
          );
        }
      }
      searchable = totalChoices > 0;
      items = [...grouped, ...footerRows];
    } else if (state.kind === 'choose_account') {
      items =
        state.accounts.length === 0
          ? [
              row('none', {
                title: t('projects.identity.serverFolderNoAccountTitle'),
                subtitle: t('projects.identity.serverFolderNoAccountBody'),
                disabled: true,
              }),
              ...footerRows,
            ]
          : [
              ...state.accounts.map((account) =>
                row(`${account.workspaceId ? 'workspace' : 'account'}:${account.bindingId}`, {
                  title: account.title,
                  subtitle: t('projects.checkouts.via', {
                    machine: account.controller.name,
                  }),
                  keepMenuOpen: true,
                  icon: <Icon name={account.workspaceId ? 'hard-drives' : 'user-circle'} size={16} />,
                }),
              ),
              ...footerRows,
            ];
    } else {
      const account = state.accounts[0]!;
      const category = `${account.title} · ${t('projects.checkouts.via', { machine: account.controller.name })}`;
      searchable = account.workspaces.length > 0;
      items =
        account.workspaces.length === 0
          ? [
              row('empty', {
                title: t('projects.identity.serverFolderNoWorkspaces', {
                  account: account.title,
                }),
                disabled: true,
                category,
              }),
            ]
          : account.workspaces.map((workspace) =>
              renderWorkspaceRow(`workspace:${workspace.id}`, workspace, category),
            );
      // Connect / Add remote host stay one press away under the list (lab add-menu foot).
      items = [...items, ...footerRows];
    }
    return {
      id: 'remoteFolder',
      testID: `${testID}:remote`,
      title: t('projects.identity.addServerFolder'),
      subtitle: t('projects.identity.addServerFolderSubtitle'),
      icon: <Icon name="hard-drives" size={16} />,
      submenu: {
        items,
        search: searchable,
        searchPlaceholder: t('projects.identity.serverFolderSearch'),
        maxWidthCap: REMOTE_SUBMENU_MAX_WIDTH_PX,
        showCategoryTitles: true,
        separateCategories: true,
        onOpen: () => setSubmenuOpened(true),
      },
    };
  }, [
    reading,
    remote,
    remoteHosts,
    state,
    testID,
    theme.colors.state.danger.foreground,
    theme.colors.text.link,
    theme.colors.text.secondary,
  ]);

  const latest = React.useRef(state);
  latest.current = state;
  const [readyWaiters] = React.useState(() => ({ current: new Set<() => void>() }));
  React.useEffect(() => {
    if (state.kind !== 'ready' && state.kind !== 'groups' && state.kind !== 'failed') return;
    for (const wake of [...readyWaiters.current]) wake();
  }, [state]);
  const readyListing = React.useCallback(
    (signal: AbortSignal) =>
      new Promise<Extract<typeof state, { kind: 'ready' | 'groups' }> | null>((resolve) => {
        const settle = () => {
          const current = latest.current;
          if (signal.aborted || current.kind === 'failed') return finish(null);
          if (current.kind === 'ready' || current.kind === 'groups') finish(current);
        };
        const finish = (value: Extract<typeof state, { kind: 'ready' | 'groups' }> | null) => {
          readyWaiters.current.delete(settle);
          signal.removeEventListener('abort', settle);
          resolve(value);
        };
        readyWaiters.current.add(settle);
        signal.addEventListener('abort', settle);
        settle();
      }),
    [],
  );

  const select = React.useCallback(
    (itemId: string): boolean => {
      if (!itemId.startsWith(ITEM_PREFIX) || !remote) return false;
      const id = itemId.slice(ITEM_PREFIX.length);
      if (id === 'connect') {
        // The account appears in the list the next time the menu opens.
        void presentConnectSheet({ service: CODER_ACCOUNT_SERVICE, intent: 'add' });
        return true;
      }
      if (id === 'addHost') {
        router.push(SETTINGS_ROUTES.remoteHosts as never);
        return true;
      }
      if (id === 'retry' && state.kind === 'failed') {
        state.retry();
        return true;
      }
      if (id.startsWith('retry:') && state.kind === 'groups') {
        const targetBindingId = id.slice('retry:'.length);
        const failedGroup = state.accounts.find(
          (account) => account.kind === 'failed' && account.bindingId === targetBindingId,
        );
        if (failedGroup?.kind === 'failed') failedGroup.retry();
        return true;
      }
      if (id.startsWith('account:')) {
        setChosenAccount(id.slice('account:'.length));
        return true;
      }
      if (id.startsWith('host:') && state.kind === 'groups') {
        const hostBindingId = id.slice('host:'.length);
        const host = state.remoteHosts.find((entry) => entry.bindingId === hostBindingId);
        if (!host) return true;
        const catalogRevision = getRemoteHostCatalogSnapshot(scope)?.revision ?? null;
        setPreparing(true);
        void remote
          .onAdd({
            name: host.title,
            controllerMachineId: host.controller.machineId,
            onSetUpAsMachine: () => {
              void setupAsMachine(host.workspaceId, catalogRevision, (task) => {
                Modal.show({
                  component: RemoteWorkspaceSetupProgress,
                  props: { runner, ...task },
                  chrome: {
                    kind: 'card', title: host.title, phonePresentation: 'sheet',
                    scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' },
                  },
                  closeOnBackdrop: true,
                  webPlacement: 'top',
                });
              });
            },
            attach: async ({ signal, onApprovalPending, forceAcquire }) => {
              const ready = await readyListing(signal);
              if (!ready) return { kind: 'failed', code: signal.aborted ? 'aborted' : 'target_unavailable', message: null };
              return ready.attach({
                bindingId: host.bindingId,
                workspaceId: host.workspaceId,
                signal,
                onApprovalPending,
                ...(forceAcquire ? { skipReuse: true } : {}),
              });
            },
          })
          .finally(() => setPreparing(false));
        return true;
      }
      if (!id.startsWith('workspace:')) return true;
      const selected = id.slice('workspace:'.length);
      if (state.kind === 'groups') {
        const sep = selected.indexOf(WORKSPACE_ITEM_SEPARATOR);
        if (sep === -1) return true;
        const bindingId = selected.slice(0, sep);
        const workspaceId = selected.slice(sep + 1);
        const account = state.accounts.find((entry) => entry.kind === 'ready' && entry.bindingId === bindingId);
        const workspace = account?.kind === 'ready'
          ? account.workspaces.find((row) => row.id === workspaceId)
          : undefined;
        if (!account || !workspace) return true;
        setPreparing(true);
        void remote
          .onAdd({
            name: workspace.name,
            controllerMachineId: account.controller.machineId,
            onSetUpAsMachine: () => router.push(buildMachineAddHref({})),
            attach: async ({ signal, onApprovalPending, forceAcquire }) => {
              const ready = await readyListing(signal);
              if (!ready) return { kind: 'failed', code: signal.aborted ? 'aborted' : 'target_unavailable', message: null };
              return ready.attach({
                bindingId: account.bindingId,
                workspaceId: workspace.id,
                signal,
                onApprovalPending,
                ...(forceAcquire ? { skipReuse: true } : {}),
              });
            },
          })
          .finally(() => setPreparing(false));
        return true;
      }
      const account = state.kind === 'ready' ? state.accounts[0]
        : state.kind === 'choose_account' ? state.accounts.find(choice => choice.bindingId === selected) : undefined;
      if (!account) return true;
      const workspace = state.kind === 'ready' ? state.accounts[0]!.workspaces.find(row => row.id === selected)
        : account.workspaceId ? { id: account.workspaceId, name: account.title } : undefined;
      if (!workspace) return true;
      setPreparing(true);
      setChosenAccount(account.bindingId);
      void remote
        .onAdd({
          name: workspace.name,
          controllerMachineId: account.controller.machineId,
          onSetUpAsMachine: () => router.push(buildMachineAddHref({})),
          attach: async ({ signal, onApprovalPending, forceAcquire }) => {
            // Preparation uses the current listing if its controller or account changed.
            const ready = await readyListing(signal);
            if (!ready) return { kind: 'failed', code: signal.aborted ? 'aborted' : 'target_unavailable', message: null };
            return ready.attach({
              bindingId: account.bindingId,
              workspaceId: workspace.id,
              signal,
              onApprovalPending,
              ...(forceAcquire ? { skipReuse: true } : {}),
            });
          },
        })
        .finally(() => setPreparing(false));
      return true;
    },
    [readyListing, remote, router, runner, scope, setupAsMachine, state],
  );

  return { item, select };
}
