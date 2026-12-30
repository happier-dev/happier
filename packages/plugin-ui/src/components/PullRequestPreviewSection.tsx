import * as React from 'react';
import type { OpenDeploymentRequest } from '@happier-dev/plugin-sdk/ui';
import type {
  DeploymentReceiptHeaderV1,
  ProtocolDeploymentControllerAvailabilityV1Schema,
  projectDeploymentPreviewStateV1,
} from '@happier-dev/plugin-sdk/protocol';

import { usePluginHostApi } from '../hostApi/context.js';
import { Action } from './Action.js';
import { Button } from './Button.js';
import { Badge } from './Foundation.js';
import { Icon } from './Icon.js';
import { Item, ItemGroup } from './List.js';
import { Row } from './Layout.js';
import type { PluginTranslate } from './PluginUiProvider.js';
import { Status } from './Status.js';
import { Step } from './Step.js';
import { Text } from './Text.js';

type PreviewState = ReturnType<typeof projectDeploymentPreviewStateV1> | 'needsApproval' | 'outdated';
type PreviewHealth = 'healthy' | 'unhealthy';
type Controller = ReturnType<typeof ProtocolDeploymentControllerAvailabilityV1Schema.parse>;
type Environment = Readonly<{ environmentId: string; controller?: Controller }>;

export type PullRequestPreviewChild<Failure = unknown> = Environment & (
  | Readonly<{ kind: 'unavailable'; failure: Failure }>
  | Readonly<{
      kind: 'preview';
      deploymentId: string;
      operation: DeploymentReceiptHeaderV1['operation'];
      servingSha: string;
      state: PreviewState;
      targetUrl: string | null;
      /** The commit that is live while the newest one isn't, and its address. */
      serving?: Readonly<{ sha: string; targetUrl: string }>;
      machineId?: string;
      machineName?: string;
      health?: PreviewHealth;
      services?: readonly string[];
    }>
);

export type PullRequestPreviewSectionProps<Failure, Child extends PullRequestPreviewChild<Failure>> = Readonly<{
  result: Readonly<{
    kind: 'preview';
    headSha: string;
    previews: readonly Child[];
    providerPreviews?: readonly Readonly<{ providerDeploymentId: string; url: string }>[];
    providerFailures?: readonly Readonly<{ targetLinkId?: string; failure: Failure }>[];
    providerGitAccess?: readonly Readonly<{ environmentId: string; targetLinkId: string; result: { kind: 'needs_git_access' } }>[];
  }>
    | Readonly<{ kind: 'unavailable'; failure: Failure }>
    | null;
  closed: boolean;
  serverId: string | null;
  retry: () => void;
  presentation?: 'detail' | 'badge';
  /** Receives shared keys such as preview.title with their English fallbacks. */
  text: PluginTranslate;
  describeFailure?: (failure: Failure) => string;
  renderFailureDetails?: (failure: Failure) => React.ReactNode;
  renderPublication?: (child: Child) => React.ReactNode;
  /** The pull request's number and head branch: the ready preview's redeploy note and the removed preview's sentence. */
  pullRequest?: Readonly<{ number: string; branch: string | null }>;
}>;

type PreviewPhase = PreviewState | 'removing' | 'cleanupStopped' | 'unavailable';
type MarkerState = 'passed' | 'failed' | 'running' | 'open';
type OpenDeployment = (request: Omit<OpenDeploymentRequest, 'serverId'>) => void;
type ChildPresentation<Failure, Child extends PullRequestPreviewChild<Failure>> = Pick<
  PullRequestPreviewSectionProps<Failure, Child>, 'closed' | 'text' | 'describeFailure' | 'renderFailureDetails' | 'renderPublication'
  | 'pullRequest' | 'serverId'> & Readonly<{ child: Child; headSha: string; open: OpenDeployment | null; grouped: boolean }>;

const shortSha = (sha: string): string => sha.slice(0, 7);

/** A teardown receipt is the preview being removed: its running and failed states read as cleanup. */
function childPhase(child: PullRequestPreviewChild): PreviewPhase {
  if (child.kind === 'unavailable') return 'unavailable';
  if (child.operation === 'teardown' && child.state === 'deploying')
    return 'removing';
  if (child.operation === 'teardown' && child.state === 'failed')
    return 'cleanupStopped';
  return child.state;
}

const MARKER_STATE = {
  needsApproval: 'open',
  deploying: 'running',
  outcome_unknown: 'open',
  removing: 'running',
  ready: 'passed',
  failed: 'failed',
  cleanupStopped: 'failed',
  removed: 'open',
  outdated: 'open',
  unavailable: 'open',
} as const satisfies Record<PreviewPhase, MarkerState>;

const SENTENCE_TONE = {
  needsApproval: 'attention',
  deploying: 'secondary',
  outcome_unknown: 'secondary',
  removing: 'secondary',
  ready: 'secondary',
  failed: 'danger',
  cleanupStopped: 'danger',
  removed: 'secondary',
  outdated: 'secondary',
  unavailable: 'secondary',
} as const satisfies Record<PreviewPhase, 'secondary' | 'attention' | 'danger'>;

/** When several previews answer, the step's own marker and sentence follow the one that needs someone first. */
const LEAD_ORDER: readonly PreviewPhase[] = [
  'cleanupStopped',
  'failed',
  'needsApproval',
  'unavailable',
  'outcome_unknown',
  'removing',
  'deploying',
  'outdated',
  'ready',
  'removed',
];

/** One sentence per state; the step's marker reads the same sentence aloud. */
function previewSentence(text: PluginTranslate, child: PullRequestPreviewChild): string {
  if (child.kind === 'unavailable')
    return text('preview.unavailable', 'Unavailable');
  const sha = shortSha(child.servingSha);
  switch (childPhase(child)) {
    case 'ready':
      return text('preview.ready', 'Deployed {sha}', { sha });
    case 'deploying':
      return text('preview.deploying', 'Deploying {sha}', {
        sha,
      });
    case 'outcome_unknown':
      return text('preview.outcomeUnknown', 'Preview outcome not confirmed');
    case 'removing':
      return text('preview.removing', 'Removing the preview');
    case 'needsApproval':
      return text(
        'preview.needsApproval',
        'Waiting for a deployer',
      );
    case 'failed':
      return text('preview.failed', 'Last run failed');
    case 'cleanupStopped':
      return text(
        'preview.cleanupStopped',
        'Cleanup stopped',
      );
    case 'removed':
      return text('preview.removed', 'Removed');
    default:
      return text(
        'preview.outdated',
        'Serving an older commit',
      );
  }
}

/** A closed pull request whose preview still runs, or whose cleanup stopped, is cleaned up from its Environment. */
function needsCleanup(child: PullRequestPreviewChild, closed: boolean): boolean {
  const phase = childPhase(child);
  return (
    phase === 'cleanupStopped' ||
    (closed &&
      (phase === 'ready' ||
        phase === 'deploying' ||
        phase === 'outdated' ||
        phase === 'failed'))
  );
}

/** What the sentence leaves out, said once under it: why it waits, which commit is behind, or why it can't be read. */
function previewReason<Failure>(
  text: PluginTranslate,
  child: PullRequestPreviewChild<Failure>,
  headSha: string,
  closed: boolean,
  describeFailure?: (failure: Failure) => string,
): string | null {
  if (child.kind === 'unavailable') return describeFailure?.(child.failure) ?? null;
  const phase = childPhase(child);
  if (phase === 'cleanupStopped')
    return text(
      'preview.cleanupStopped.reason',
      'Some of the preview is still up. Its Environment says which step stopped.',
    );
  if (closed && needsCleanup(child, closed))
    return text(
      'preview.closedRunning.reason',
      'This pull request is closed, and its preview is still up.',
    );
  if (phase === 'failed')
    return text('preview.failed.reason', '{sha} didn’t deploy. Its log says which step stopped.',
      { sha: shortSha(child.servingSha) });
  if (phase === 'needsApproval')
    return text(
      'preview.needsApproval.reason',
      'A deployer approves {sha} before it deploys.',
      { sha: shortSha(child.servingSha) },
    );
  if (phase === 'ready' && child.targetUrl === null)
    return text('preview.ready.noDomain', 'This preview has no domain, so there is no address to open.');
  if (phase === 'outdated')
    return text(
      'preview.outdated.reason',
      '{serving} is live. The newest push, {head}, hasn’t deployed yet.',
      { serving: shortSha(child.serving?.sha ?? child.servingSha), head: shortSha(headSha) },
    );
  return null;
}

/** Opens the Environment in Happier; null on a host that does not offer `openDeployment`. */
function useOpenDeployment(serverId: string | null): OpenDeployment | null {
  const host = usePluginHostApi();
  const offered = host.version().methods.includes('openDeployment');
  return React.useMemo(
    () =>
      !offered || serverId === null
        ? null
        : (request) => {
            void host
              .openDeployment({ ...request, serverId })
              .catch(() => undefined);
          },
    [host, offered, serverId],
  );
}

/** A list row's pill says it is about the preview, in the same words for every source. */
const BADGE = {
  ready: ['preview.badge.ready', 'Preview ready', 'neutral'],
  needsApproval: ['preview.badge.needsApproval', 'Preview needs you', 'warning'],
  deploying: ['preview.badge.deploying', 'Preview deploying', 'neutral'],
  outcome_unknown: ['preview.outcomeUnknown', 'Preview outcome not confirmed', 'neutral'],
  removing: ['preview.badge.removing', 'Removing preview', 'neutral'],
  failed: ['preview.badge.failed', 'Preview failed', 'danger'],
  cleanupStopped: ['preview.badge.cleanupStopped', 'Preview cleanup stopped', 'danger'],
  removed: ['preview.badge.removed', 'Preview removed', 'neutral'],
  outdated: ['preview.badge.outdated', 'Preview behind', 'neutral'],
  unavailable: ['preview.badge.unavailable', 'Preview unavailable', 'neutral'],
} as const satisfies Record<PreviewPhase, readonly [string, string, 'neutral' | 'warning' | 'danger']>;

/**
 * Present an admitted PR preview read. Use the badge with the same projection in
 * a list row and the detail section in the selected pull request.
 */
export function PullRequestPreviewSection<Failure, Child extends PullRequestPreviewChild<Failure>>(
  props: PullRequestPreviewSectionProps<Failure, Child>,
): React.ReactElement | null {
  const { result, presentation = 'detail', text } = props;
  if (result === null) return null;
  if (result.kind === 'preview' && result.previews.length === 0 && !result.providerPreviews?.length && !result.providerFailures?.length && !result.providerGitAccess?.length) return null;
  const lead = result.kind === 'preview'
    ? result.previews.reduce<Child | null>((first, child) =>
      first === null || LEAD_ORDER.indexOf(childPhase(child)) < LEAD_ORDER.indexOf(childPhase(first)) ? child : first, null)
    : null;
  const label = lead ? previewSentence(text, lead)
    : result.kind === 'unavailable' ? text('preview.unavailable', 'Unavailable') : null;
  const phase = lead ? childPhase(lead) : result.kind === 'unavailable' ? 'unavailable' : null;
  if (presentation === 'badge') {
    if (phase === null) return result.kind === 'preview' && result.providerPreviews?.length
      ? <Badge variant="tinted" tone="neutral" value={text('preview.badge.hosted', 'Hosted preview')} />
      : null;
    const [key, fallback, tone] = BADGE[phase];
    return <Badge variant="tinted" tone={tone} value={text(key, fallback)} />;
  }
  return <PreviewDetail {...props} result={result} phase={phase} label={label} />;
}

function PreviewDetail<Failure, Child extends PullRequestPreviewChild<Failure>>({
  result, serverId, retry, text, phase, label, ...childProps
}: PullRequestPreviewSectionProps<Failure, Child> & Readonly<{
  result: NonNullable<PullRequestPreviewSectionProps<Failure, Child>['result']>;
  phase: PreviewPhase | null;
  label: string | null;
}>): React.ReactElement {
  const open = useOpenDeployment(serverId);
  const title = text('preview.title', 'Preview');
  const readFailure = (failure: Failure) => <>
    <Status tone="muted" label={text('preview.readFailed', 'Couldn’t read this pull request’s preview')}
      value={childProps.describeFailure?.(failure)}
      action={<Button variant="secondary" size="small" title={text('preview.retry', 'Retry')} onPress={retry} />} />
    {childProps.renderFailureDetails?.(failure)}
  </>;
  if (result.kind === 'unavailable') {
    const unavailableLabel = label ?? text('preview.unavailable', 'Unavailable');
    return (
      <Step title={title} marker={{ kind: 'state', state: 'open', label: unavailableLabel }}
        trailing={<Text variant="meta" tone="secondary" value={unavailableLabel} />}>
        {readFailure(result.failure)}
      </Step>
    );
  }
  const count = result.previews.length + (result.providerPreviews?.length ?? 0);
  const grouped = count > 1;
  const trailing = grouped ? text('preview.count', '{count} previews', { count }) : label;
  const rows = result.previews.map(child => previewRows({ ...childProps,
    child, grouped, headSha: result.headSha, serverId, text, open }));
  const details = result.previews.map(child => child.kind === 'unavailable' && childProps.renderFailureDetails
    ? <React.Fragment key={child.environmentId}>{childProps.renderFailureDetails(child.failure)}</React.Fragment> : null);
  const redeploys = result.previews.some(child => childPhase(child) === 'ready' && !needsCleanup(child, childProps.closed));
  const note = redeploys ? redeployNote(text, childProps.pullRequest) : null;
  // One bordered card per pull request (lab d5d/pr): each preview's rows, then what happens next, inside one edge.
  const providerRows = result.providerPreviews?.map(({ providerDeploymentId, url }) =>
    <PreviewAddress key={providerDeploymentId} url={url} facts={null} logs={null} text={text} />);
  const card = rows.some(row => row !== null) || note !== null || Boolean(providerRows?.length);
  return (
    <Step title={title} {...(phase && label ? { marker: { kind: 'state' as const, state: MARKER_STATE[phase], label } } : {})}
      trailing={trailing === null ? undefined
        : <Text variant="meta" tone={grouped || phase === null ? 'secondary' : SENTENCE_TONE[phase]} value={trailing} />}>
      {card ? (
        <ItemGroup surface="sheet">
          {rows}
          {providerRows}
          {note === null ? null : <Item title={note} icon={<Icon name="check" size="small" tone="secondary" />} />}
        </ItemGroup>
      ) : null}
      {details}
      {result.providerGitAccess?.map(({ environmentId, targetLinkId }) =>
        <Status key={targetLinkId} tone="muted" label={text('preview.needsGitAccess', 'Hosted preview needs repository access')}
          action={open === null ? undefined : <Button variant="secondary" size="small"
            title={text('preview.openLinkSettings', 'Open link settings')}
            onPress={() => open({ environmentId, tab: 'settings', section: 'servers-build' })} />} />)}
      {result.providerFailures?.map(({ targetLinkId, failure }) => <React.Fragment key={targetLinkId ?? 'native-preview'}>
        {readFailure(failure)}
      </React.Fragment>)}
    </Step>
  );
}

/** What a push and the close do to a running preview, said once under its address. */
function redeployNote(text: PluginTranslate, pullRequest: PullRequestPreviewSectionProps<unknown, PullRequestPreviewChild>['pullRequest']): string | null {
  if (!pullRequest || pullRequest.branch === null) return null;
  return text('preview.redeployNote', 'Every push to {branch} redeploys it · removed when #{number} closes',
    { branch: pullRequest.branch, number: pullRequest.number });
}

/** A preview's rows inside its pull request's card: the address when it is live, else the one sentence that leads; null when it has nothing past the step's sentence. */
function previewRows<Failure, Child extends PullRequestPreviewChild<Failure>>({
  child, grouped, headSha, serverId, closed, open, text, describeFailure, renderPublication, pullRequest,
}: ChildPresentation<Failure, Child>): React.ReactElement | null {
  const previewChild: PullRequestPreviewChild<Failure> = child;
  const readyChild = previewChild.kind === 'preview' && previewChild.state === 'ready' ? previewChild : null;
  const url = readyChild ? readyChild.targetUrl : null;
  const cleanup = needsCleanup(child, closed);
  const phase = childPhase(child);
  const serving = previewChild.kind === 'preview' && phase !== 'ready' ? previewChild.serving : undefined;
  const removedReason = phase === 'removed' && pullRequest
    ? text('preview.removed.reason', 'Removed when #{number} closed', { number: pullRequest.number }) : null;
  const reason = removedReason ?? previewReason(text, child, headSha, closed, describeFailure);
  const next = previewNextStep(child, cleanup, open, text);
  const publication = renderPublication?.(child) ?? null;
  const controller = <PreviewController child={child} open={open} text={text} />;
  const controllerUnavailable = child.controller !== undefined && child.controller.state !== 'available';
  // A single preview with nothing past the step's own sentence draws no card row.
  const sentence = grouped || reason !== null || next !== null;
  if (url === null && !serving && !sentence && !controllerUnavailable && publication === null) return null;
  return (
    <React.Fragment key={child.environmentId}>
      {url !== null && readyChild !== null
        ? <PreviewAddressRow url={url} child={readyChild} serverId={serverId} logs={cleanup ? null : next} text={text} />
        : sentence
          ? <Item title={grouped ? previewSentence(text, child) : reason ?? previewSentence(text, child)}
              {...(grouped && reason !== null ? { subtitle: reason } : {})} accessoryWraps
              {...(next === null ? {} : { accessory: next })} />
          : null}
      {serving
        ? <PreviewAddress url={serving.targetUrl} logs={null} text={text}
            facts={text('preview.stillServing', '{sha} is still live', { sha: shortSha(serving.sha) })} />
        : null}
      {url !== null && cleanup
        ? <Item title={reason ?? previewSentence(text, child)} accessoryWraps {...(next === null ? {} : { accessory: next })} />
        : null}
      {publication}
      {controller}
    </React.Fragment>
  );
}

/** The Environment owner supplies reachability independently of the app's serving receipt. */
function PreviewController({ child, open, text }: Readonly<{ child: PullRequestPreviewChild; open: OpenDeployment | null; text: PluginTranslate }>): React.ReactElement | null {
  if (!child.controller || child.controller.state === 'available') return null;
  return <Item title={child.controller.state === 'paused'
    ? text('preview.controllerPaused', 'Controller paused')
    : text('preview.controllerUnknown', 'Controller availability unknown')}
    subtitle={text('preview.controllerRecovery', 'Bring the controller online or choose another Machine.')}
    accessoryWraps accessory={open === null ? undefined : <Button size="small" variant="plain"
      title={text('preview.chooseController', 'Choose another controller')}
      onPress={() => open({ environmentId: child.environmentId, tab: 'settings' })} />} />;
}

/** A closed running preview goes to its cleanup controls. An exact receipt opens the native receipt viewer, its log first. */
function previewNextStep(
  child: PullRequestPreviewChild, cleanup: boolean, open: OpenDeployment | null, text: PluginTranslate,
): React.ReactElement | null {
  if (!open || child.kind === 'unavailable') return null;
  const { environmentId, deploymentId: receiptId } = child;
  const phase = childPhase(child);
  const receipt = { environmentId, receiptId };
  const button = (title: string, request: Omit<OpenDeploymentRequest, 'serverId'>, variant: 'primary' | 'secondary' | 'plain', icon?: React.ReactNode) => (
    <Button variant={variant} size="small" title={title} {...(icon ? { icon } : {})} onPress={() => open(request)} />
  );
  if (phase === 'cleanupStopped') return button(text('preview.retryCleanup', 'Retry cleanup'), { environmentId }, 'primary');
  if (cleanup) return button(text('preview.cleanUp', 'Clean up'), { environmentId }, 'secondary');
  switch (phase) {
    case 'needsApproval':
      return button(text('preview.review', 'Review'), receipt, 'secondary');
    case 'ready':
    case 'failed':
      return button(text('preview.logs', 'Logs'), receipt, phase === 'ready' ? 'plain' : 'secondary',
        <Icon name="file" size="small" tone="secondary" />);
    case 'removed':
      return button(text('preview.viewLastDeployment', 'View last deployment'), receipt, 'plain');
    default:
      return null;
  }
}

/** Strip the scheme and a bare trailing slash: the card names the place, the Open action carries the full URL. */
function previewHost(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '').replace(/\/$/u, '');
}

/** Resolve a Machine's display name from the host's already-observed Machine store (zero network requests). */
function useMachineDisplayName(serverId: string | null, machineId: string | null): string | null {
  const host = usePluginHostApi();
  const offered = host.version().methods.includes('readMachineDisplayName');
  const [displayName, setDisplayName] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!offered || serverId === null || machineId === null) {
      setDisplayName(null);
      return undefined;
    }
    const controller = new AbortController();
    void host.readMachineDisplayName({ serverId, machineId }, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setDisplayName(result.status === 'ready' ? result.displayName : null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDisplayName(null);
      });
    return () => { controller.abort(); };
  }, [host, offered, serverId, machineId]);
  return displayName;
}

/** Format "Machine · health · services" under the preview host (lab d5d/pr), omitting unknown parts rather than emitting "—". */
function formatPreviewFacts(
  machine: string | null,
  health: PreviewHealth | undefined,
  services: readonly string[] | undefined,
  text: PluginTranslate,
): string | null {
  const parts: string[] = [];
  if (machine !== null && machine.trim().length > 0) parts.push(machine.trim());
  if (health === 'healthy') parts.push(text('preview.health.healthy', 'health check passing'));
  else if (health === 'unhealthy') parts.push(text('preview.health.unhealthy', 'health check failing'));
  const serviceNames = (services ?? []).map(name => name.trim()).filter(name => name.length > 0);
  if (serviceNames.length > 0) parts.push(serviceNames.join(', '));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** A ready preview's address: the URL comes only from the read owner's ready fact. */
function PreviewAddressRow({
  url, child, serverId, logs, text,
}: Readonly<{
  url: string;
  child: Extract<PullRequestPreviewChild, { kind: 'preview' }>;
  serverId: string | null;
  logs: React.ReactNode;
  text: PluginTranslate;
}>): React.ReactElement {
  const resolvedMachineName = useMachineDisplayName(
    serverId,
    child.machineName ? null : (child.machineId ?? null),
  );
  const facts = formatPreviewFacts(
    child.machineName ?? resolvedMachineName,
    child.health,
    child.services,
    text,
  );
  return <PreviewAddress url={url} facts={facts} logs={logs} text={text} />;
}

function PreviewAddress({ url, facts, logs, text }: Readonly<{
  url: string; facts: string | null; logs: React.ReactNode; text: PluginTranslate;
}>): React.ReactElement {
  return (
    <Item
      title={previewHost(url)}
      {...(facts !== null ? { subtitle: facts } : {})}
      icon={<Icon name="globe" size="small" tone="secondary" />}
      accessoryWraps
      accessory={
        // One bordered action, the address itself (lab d5d/pr): the log stays quiet beside it.
        <Row gap="small">
          {logs}
          <Action.OpenExternal
            url={url}
            variant="secondary"
            icon={<Icon name="external" size="small" />}
            title={text('preview.open', 'Open')}
          />
        </Row>
      }
    />
  );
}
