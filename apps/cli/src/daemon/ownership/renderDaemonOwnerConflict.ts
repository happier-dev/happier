import type { CurrentDaemonOwner } from '@/daemon/ownership/evaluateCurrentDaemonOwner';
import { buildDaemonTakeoverHint } from '@/daemon/ownership/resolveDaemonTakeoverDecision';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type DaemonOwnerConflictIntent =
  | 'session-autostart'
  | 'daemon-start'
  | 'daemon-start-sync'
  | 'daemon-stop'
  | 'daemon-restart';

function describeOwner(owner: CurrentDaemonOwner): string {
  if (owner.serviceManaged === true) {
    return 'background service';
  }
  if (owner.serviceManaged === false) {
    return 'manual relay runtime';
  }
  return 'relay owner';
}

function buildOwnerDetails(owner: CurrentDaemonOwner): string[] {
  const details = [
    `Current owner: ${describeOwner(owner)}`,
    `Current release channel: ${owner.state.startedWithPublicReleaseChannel ?? 'unknown'}`,
    `Current CLI version: ${owner.state.startedWithCliVersion}`,
  ];
  if (owner.state.serviceLabel) {
    details.push(`Background service label: ${owner.state.serviceLabel}`);
  }
  return details;
}

export function renderDaemonOwnerConflict(params: Readonly<{
  intent: DaemonOwnerConflictIntent;
  owner: CurrentDaemonOwner;
  reason?: 'protected-release-owner';
}>): Readonly<{ title: string; lines: readonly string[] }> {
  const owner = params.owner;
  if (params.reason === 'protected-release-owner') {
    return {
      title: `Happier ${owner.state.startedWithCliVersion} is running here and stays as it is. To use this version beside it, open a normal terminal, or choose another folder with HAPPIER_HOME_DIR.`,
      lines: [],
    };
  }
  const details = buildOwnerDetails(owner);

  if (params.intent === 'session-autostart') {
    return {
      title: owner.serviceManaged === true
        ? 'A different background service already owns this relay.'
        : owner.serviceManaged === false
          ? 'A different relay runtime already owns this relay.'
          : 'A different relay owner already owns this relay.',
      lines: [
        ...details,
        'This command uses the one that is already running.',
        owner.serviceManaged
          ? `Use \`${readCliToolName()} doctor repair\` if you want to switch the background service to this installation.`
          : owner.serviceManaged === false
            ? `Use \`${readCliToolName()} daemon restart --takeover\` if you want to replace it with this installation.`
            : 'Restart the current relay owner before trying to switch this invocation.',
      ],
    };
  }

  if (params.intent === 'daemon-start') {
    return {
      title: owner.serviceManaged === true
        ? 'A background service already owns this relay.'
        : owner.serviceManaged === false
          ? 'Another relay runtime already owns this relay.'
          : 'Another relay owner already owns this relay.',
      lines: [
        ...details,
        owner.serviceManaged
          ? `Use \`${readCliToolName()} service restart\` if you want to switch the background service to this installation.`
          : owner.serviceManaged === false
            ? buildDaemonTakeoverHint({ commandPath: `${readCliToolName()} daemon`, action: 'start' })
            : 'Stop the current relay owner before starting another one.',
      ],
    };
  }

  if (params.intent === 'daemon-start-sync') {
    return {
      title: owner.serviceManaged === true
        ? 'A background service already owns this relay.'
        : owner.serviceManaged === false
          ? 'Another relay runtime already owns this relay.'
          : 'Another relay owner already owns this relay.',
      lines: [
        ...details,
        owner.serviceManaged
          ? `Use \`${readCliToolName()} service restart\` if you want to switch the background service to this installation.`
          : owner.serviceManaged === false
            ? buildDaemonTakeoverHint({ commandPath: `${readCliToolName()} daemon`, action: 'start-sync' })
            : 'Stop the current relay owner before starting another one.',
      ],
    };
  }

  if (params.intent === 'daemon-stop') {
    return {
      title: owner.serviceManaged === true
        ? 'The current relay owner is managed by a background service.'
        : 'The current relay owner source could not be determined safely.',
      lines: [
        ...details,
        owner.serviceManaged === true
          ? `Use \`${readCliToolName()} service stop\` instead of \`${readCliToolName()} daemon stop\`.`
          : `Use \`${readCliToolName()} service stop\` only if you know the current owner came from the background service.`,
      ],
    };
  }

  if (owner.serviceManaged === true) {
    return {
      title: 'The current relay owner is managed by a background service.',
      lines: [
        ...details,
        `Use \`${readCliToolName()} service restart\` instead of \`${readCliToolName()} daemon restart\`.`,
      ],
    };
  }

  if (owner.serviceManaged === false) {
    return {
      title: 'Another relay runtime already owns this relay.',
      lines: [
        ...details,
        buildDaemonTakeoverHint({ commandPath: `${readCliToolName()} daemon`, action: 'restart' }),
      ],
    };
  }

  return {
    title: 'The current relay owner source could not be determined safely.',
    lines: [
      ...details,
      `Use \`${readCliToolName()} service restart\` only if you know the current owner came from the background service.`,
    ],
  };
}
