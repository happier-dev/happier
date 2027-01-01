import * as React from 'react';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type {
  OwnerRowV1,
  ProcessOwnerRefV1,
  ProcessRowV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { useUnistyles } from 'react-native-unistyles';

import { MachineAgentMark } from '@/components/machines/agents/MachineAgentMark';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSession, useSessionSelector } from '@/sync/store/hooks';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { useSessionStatus } from '@/utils/sessions/sessionUtils';

/**
 * Who a process row belongs to, in the app's own words (plan 30 §10.1 "Owner identity"): sessions are named
 * by the session title owner and marked by their agent from the Agent catalog; their status word is the
 * canonical session status presenter's. Nothing here re-derives a status rule.
 */

/**
 * A process in plain words first: its browser engine, else the name the daemon knows it by ("Vite", the Agent's
 * or MCP server's catalog name), else what it does ("Type checker"), else its native name. The command follows
 * in mono where it is shown.
 */
export function describeProcessTitle(
  row: Pick<ProcessRowV1, 'role' | 'name' | 'browserEngine' | 'displayName'>,
): string {
  if (row.browserEngine) return { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' }[row.browserEngine];
  if (row.displayName) return row.displayName;
  return row.role ? t(`machineProcesses.roles.${row.role}`) : row.name;
}

/**
 * What a row also is beyond its title, so two "node" or "Test runner" rows stay tellable apart: the part that tells it
 * from its siblings first (its command as delivered, redacted on the machine, else its native name), then its role in
 * words when the title doesn't say it ("playwright-mcp · MCP server", "vitest run payments", "scripts/seed.js"). A row
 * that prints its command beside this (`printed`) already names the program with it.
 */
export function describeProcessIdentity(
  row: Pick<ProcessRowV1, 'role' | 'name' | 'browserEngine' | 'displayName' | 'command'>,
  printed?: string,
): string | null {
  if (row.browserEngine) return null;
  const title = describeProcessTitle(row);
  const command = row.command?.trim();
  // A row titled by its native name says what it runs after it ("node" → "scripts/seed.js").
  const own = command && command !== row.name ? (title === row.name && command.startsWith(`${row.name} `)
    ? command.slice(row.name.length + 1) : command) : row.name;
  const role = row.role ? t(`machineProcesses.roles.${row.role}`) : null;
  const printedProgram = printed?.trim().split(/\s/u)[0]?.replace(/^.*[\\/]/u, '');
  const parts = [printedProgram === own ? null : own, role].filter((part): part is string => !!part && part !== title);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Roles a person recognises by the command they ran, not by the role's name ("vitest run payments", not "Test runner"). */
const COMMAND_TITLED_ROLES: ReadonlySet<NonNullable<ProcessRowV1['role']>> = new Set(['test_runner', 'type_checker']);

/**
 * What a runtime starts from an installed package is that program to the person ("vitest run payments", not "node" and
 * a folder): a runner by its own name, anything else from its package's name on. A script of the person's own stays whole.
 */
function installedProgram({ command, role }: Pick<ProcessRowV1, 'role' | 'command'>): string | null {
  const installed = /^\S+\s+[^\s"]*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?([^\s"]+)(.*)$/s.exec(command?.trim() ?? '');
  if (!installed) return null;
  const [, program, args] = installed;
  return (role && COMMAND_TITLED_ROLES.has(role) ? program.replace(/^.*[\\/]/, '').replace(/\.[cm]?js$/, '') : program) + args;
}

/**
 * A row where its command has no line of its own (Session Resources' list, lab r3 `tab-live`): the title is what the
 * person recognises, and the line under it says what it is, with no word said twice. A catalog name or browser engine
 * titles the row; a runner the person started, or a process with no known role, is titled by its command as delivered
 * (redacted on the machine), else its native name. The role, in words, goes underneath.
 */
export function describeProcessListIdentity(
  row: Pick<ProcessRowV1, 'role' | 'name' | 'browserEngine' | 'displayName' | 'command'>,
): Readonly<{ title: string; identity: string | null }> {
  const role = row.role ? t(`machineProcesses.roles.${row.role}`) : null;
  if (row.browserEngine) return { title: describeProcessTitle(row), identity: null };
  // Where the program is installed says nothing here and pushes out what it runs; the process's own page keeps the whole command.
  const command = installedProgram(row) ?? (row.command?.trim().replace(/^("?)[^\s"]*[\\/](?=[^\s"\\/])/, '$1') || null);
  const title = row.displayName
    ?? ((!row.role || COMMAND_TITLED_ROLES.has(row.role)) && command ? command : row.name);
  const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
  return { title, identity: role && !same(role, title) ? role : null };
}

function rootOf(owner: OwnerRowV1): ProcessRowV1 | null {
  return (
    owner.members.find((row) => row.parentRowId === owner.rowId) ??
    owner.members[0] ??
    null
  );
}

/** Whose work a row is when it isn't the viewer's; the Home names nobody whose access was removed. */
export function describeProcessRequester(requester: NonNullable<OwnerRowV1['requester']>): string {
  return requester.displayName || resolveUnknownAccountActorName('sentence');
}

/** The name an owner gets when the app has nothing better: its kind and the process at its root, and whose it is. */
export function describeOwnerFallbackTitle(owner: OwnerRowV1): string {
  const title = describeOwnerWork(owner);
  return owner.requester && owner.owner.kind !== 'session' ? `${title} · ${describeProcessRequester(owner.requester)}` : title;
}

function describeOwnerWork(owner: OwnerRowV1): string {
  const root = rootOf(owner);
  const name = root ? describeProcessTitle(root) : '';
  switch (owner.owner.kind) {
    case 'session':
      // A guest's session names whose it is; one of the viewer's own not loaded here yet is just a session.
      if (!owner.requester) return t('machineProcesses.owners.session');
      return owner.requester.displayName
        ? t('machineProcesses.owners.someonesSession', { name: owner.requester.displayName })
        : t('machineProcesses.owners.anotherAccount');
    case 'terminal':
      // A census without the shell's name says just "Terminal", never "Terminal · ".
      return root?.name
        ? t('machineProcesses.owners.terminal', { name: root.name })
        : t('machineDetailPage.subPages.terminal');
    case 'service':
      return name
        ? t('machineProcesses.owners.service', { name })
        : owner.owner.serviceId;
    case 'container':
      return t('machineProcesses.owners.service', { name: owner.owner.composeService });
    case 'run':
      return t('machineProcesses.owners.run', { name });
    case 'browser_sidecar':
      return t('machineProcesses.owners.browserSidecar');
    case 'workspace_sync':
      return t('machineProcesses.owners.workspaceSync');
    case 'happier':
      return owner.owner.component
        ? t(`machineProcesses.owners.components.${owner.owner.component}`)
        : t('machineProcesses.owners.happier');
  }
}

/**
 * What a left-behind row's owner was once it is gone and has no name to show (a Session whose title is not
 * loaded, a closed terminal, a stopped service): the one wording every Left behind surface and review uses.
 */
export function describeEndedOwner(owner: ProcessOwnerRefV1): string {
  switch (owner.kind) {
    case 'session':
      return t('machineProcesses.endedOwner.session');
    case 'terminal':
      return t('machineProcesses.endedOwner.terminal');
    case 'service':
    case 'container':
      return t('machineProcesses.endedOwner.service');
    case 'run':
      return t('machineProcesses.endedOwner.run');
    case 'browser_sidecar':
      return t('machineProcesses.endedOwner.browserSidecar');
    case 'workspace_sync':
      return t('machineProcesses.endedOwner.workspaceSync');
    case 'happier':
      return t('machineProcesses.endedOwner.happier');
  }
}

/** Sessions' titles by row, through one subscription; a Session hidden while the screen is shared is just a session. */
export function useProcessSessionTitles(
  sessions: readonly Readonly<{ rowId: string; sessionId: string; serverId: string }>[],
): ReadonlyMap<string, string> {
  const language = usePreferredLanguage();
  const isSessionVisible = useSessionRecordingVisibility();
  const titles = useSessionDisplayTitles(sessions);
  return React.useMemo(() => {
    const byRow = new Map<string, string>();
    sessions.forEach((session, index) => {
      const title = isSessionVisible(session) ? titles[index] : t('machineProcesses.owners.session');
      if (title) byRow.set(session.rowId, title);
    });
    return byRow;
  }, [language, sessions, titles, isSessionVisible]);
}

/** Every owner's title: a Session's own, else its kind and root process. */
export function useProcessOwnerTitles(
  owners: readonly OwnerRowV1[] | undefined,
  serverId: string,
): ReadonlyMap<string, string> {
  const language = usePreferredLanguage();
  const sessions = React.useMemo(
    () =>
      (owners ?? []).flatMap((owner) =>
        owner.owner.kind === 'session'
          ? [{ rowId: owner.rowId, sessionId: owner.owner.sessionId, serverId }]
          : [],
      ),
    [owners, serverId],
  );
  const sessionTitles = useProcessSessionTitles(sessions);
  return React.useMemo(() => {
    const byRow = new Map(sessionTitles);
    for (const owner of owners ?? [])
      if (!byRow.has(owner.rowId))
        byRow.set(owner.rowId, describeOwnerFallbackTitle(owner));
    return byRow;
  }, [language, owners, sessionTitles]);
}

const OWNER_ICONS: Readonly<
  Record<Exclude<OwnerRowV1['owner']['kind'], 'session'>, IconName>
> = {
  terminal: 'terminal',
  service: 'cube',
  container: 'cube',
  run: 'play',
  browser_sidecar: 'globe',
  workspace_sync: 'arrows-clockwise',
  happier: 'crosshair',
};

/** The owner's mark: a session's agent brand (no tile behind it), else the kind's glyph in secondary ink. */
export const ProcessOwnerMark = React.memo(function ProcessOwnerMark(
  props: Readonly<{
    owner: OwnerRowV1['owner'];
    serverId: string;
    machineId: string;
    size?: number;
  }>,
) {
  const { theme } = useUnistyles();
  const size = props.size ?? 16;
  if (props.owner.kind === 'session') {
    return (
      <SessionOwnerMark
        sessionId={props.owner.sessionId}
        serverId={props.serverId}
        machineId={props.machineId}
        size={size}
      />
    );
  }
  return (
    <Icon
      name={OWNER_ICONS[props.owner.kind]}
      size={size}
      color={theme.colors.text.secondary}
    />
  );
});

function selectSessionPresentationAgentId(session: Session | null): string | null {
  return session ? readSessionPresentationAgentId(session) : null;
}

function SessionOwnerMark(
  props: Readonly<{
    sessionId: string;
    serverId: string;
    machineId: string;
    size: number;
  }>,
) {
  const { theme } = useUnistyles();
  const agentId = useSessionSelector(
    props.sessionId,
    props.serverId ?? undefined,
    selectSessionPresentationAgentId,
  );
  if (!agentId)
    return (
      <Icon
        name="chat-circle"
        size={props.size}
        color={theme.colors.text.secondary}
      />
    );
  return (
    <MachineAgentMark
      agentId={agentId}
      machineId={props.machineId}
      serverId={props.serverId}
      size={props.size}
    />
  );
}

const ROLE_ICONS: Partial<Record<NonNullable<ProcessRowV1['role']>, IconName>> =
  {
    tool_shell: 'terminal',
    dev_server: 'cube',
    browser: 'globe',
    database: 'hard-drives',
    test_runner: 'flask',
    type_checker: 'list-checks',
    language_server: 'code',
    mcp_server: 'puzzle-piece',
  };

/**
 * A process's glyph by what it does (lab r2 row glyphs); a process with no known role is a program file. An Agent
 * process takes its Session's Agent mark at the row (see the anatomy), so it has no role glyph here.
 */
export function processGlyphName(role: ProcessRowV1['role']): IconName | null {
  return role ? (ROLE_ICONS[role] ?? null) : 'file-code';
}

export type ProcessOwnerStatus = Readonly<{
  text: string;
  color: string | null;
  /** The session waits for the person: the row says only that (lab machine-surfaces-1204 b1, b2). */
  needsYou: boolean;
}>;

/**
 * A session owner's status word from the canonical presenter ("Working", "Needs you" in its tone); quiet
 * states say nothing. Other owners have no live status here and return `null`.
 */
export function useProcessOwnerStatus(
  owner: OwnerRowV1['owner'],
  serverId: string,
): ProcessOwnerStatus | null {
  const sessionId = owner.kind === 'session' ? owner.sessionId : '';
  const session = useSession(sessionId, serverId);
  const status = useSessionStatus(session, {
    subscribeToTranscript: false,
  });
  if (!status || !status.shouldShowStatus) return null;
  // As the session list's short word: which kind of request it is reads in the session.
  const needsYou = status.statusLabelKey === 'status.actionRequired' || status.statusLabelKey === 'status.permissionRequired';
  return {
    text: needsYou ? t('inbox.needsYou') : status.statusText,
    needsYou,
    color: status.tone === 'neutral' ? null : status.statusColor,
  };
}
