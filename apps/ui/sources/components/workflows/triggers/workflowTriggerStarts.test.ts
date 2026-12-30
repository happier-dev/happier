import { describe, expect, it } from 'vitest';
import {
  getPreferredLanguage, getTranslationValue, preloadTranslationsForSettings, setPreferredLanguageFromSettings,
  SUPPORTED_LANGUAGE_CODES, t,
} from '@/text';
import { AutomationActionOutcomeV1Schema } from '@happier-dev/protocol/automations/automationActionIdentityV1';
import { automationSubjectMatchesV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { readBundledTriggerEvent } from '@/dev/testkit/fixtures/bundledTriggerEvent';
import { WorkflowTriggerSetV1Schema, WorkflowTriggerUpdateRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';

import {
  EMPTY_WORKFLOW_TRIGGER_DRAFT,
  editWorkflowTriggerDraft,
  saveWorkflowTriggerDraft,
} from './workflowTriggerDraft';
import {
  buildResourceWorkflowTriggerStartOptions,
  buildWorkflowTriggerStartOptions,
  commitWorkflowTriggerWhen,
  createWorkflowTriggerStartWhen,
  readWorkflowTriggerStartId,
  removeWorkflowTriggerRow,
  REPOSITORY_PULL_REQUEST_EVENT_REF,
} from './workflowTriggerStarts';
import { buildTriggerDefinition, readTriggerWhen, type TriggerWhenValue } from './sessionTriggerForm';
import { formatTriggerSetSentence, formatTriggerSummary } from './formatTriggerSummary';

const start = (id: string, previous?: TriggerWhenValue): TriggerWhenValue => {
  const when = createWorkflowTriggerStartWhen(id, previous);
  if (when === null) throw new Error(`no start ${id}`);
  return when;
};

const savedId = AutomationTriggerIdSchema.parse('trigger-saved');
// Lab round 1116c "Add a trigger, grouped once": Time, Sessions ("A session starts" first), …, Actions last.
const lifecycleKinds = ['sessionStarts', 'turnStarts', 'turnEnds', 'needsYou', 'sessionArchived', 'contextNearLimit',
  'usageLimitOrAuthFailed', 'sessionIdle', 'costThresholdReached', 'sessionPrUpdated', 'turnCommitted', 'turnTestsFailed', 'planProposed'];

it('prebinds Environment backup and specific Health check Event sources', async () => {
  const { HEALTH_CHECK_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/healthCheckV1');
  const { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const source = { sourceContractVersion: 1, setupActionRef: HEALTH_CHECK_EVENT_REFS_V1.failed,
    supportedObservationTransports: ['checkpointedPull' as const], sourceConfigSchema: { type: 'object' as const } };
  const serverId = 'home';
  const environment = { kind: 'environment', serverId, environmentId: 'production' } as const;
  const backup = { ...environment, kind: 'backup' } as const;
  const health = { kind: 'healthCheck', serverId, sourceInstanceId: 'native-source', checkId: 'readiness' } as const;
  const backupStart = buildResourceWorkflowTriggerStartOptions({ subject: environment, contextSubjects: [backup],
    actions: [], machineId: 'observer', events: [{
      eventRef: { pluginId: HEALTH_CHECK_EVENT_REFS_V1.failed.pluginId, localId: 'backup-failed' },
      title: 'Backup failed', pluginName: null,
      automation: { v: 1, eligible: true, source, subjectKinds: ['environment', 'backup'],
        completesActionIds: [DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1] },
    }] })[0];
  const healthStart = buildResourceWorkflowTriggerStartOptions({ subject: health, actions: [], machineId: 'observer', events: [{
    eventRef: HEALTH_CHECK_EVENT_REFS_V1.failed, title: 'Health check failed', pluginName: null,
    automation: { v: 1, eligible: true, source, subjectKinds: ['healthCheck'] },
  }] })[0];
  expect(backupStart).toMatchObject({ subject: backup, eventSeed: { monitoringMachineId: 'observer', setupInput: { v: 1, serverId } } });
  expect(healthStart).toMatchObject({ subject: health,
    eventSeed: { monitoringMachineId: 'observer', setupInput: { v: 1, serverId, nativeSourceInstanceId: health.sourceInstanceId } } });
});

describe('workflow trigger starts (the "When it runs" card)', () => {
  it('offers a repository file its schedule and the pull requests of its own repository, whatever the plugins declare', () => {
    const declared = [{ eventRef: REPOSITORY_PULL_REQUEST_EVENT_REF, title: 'Pull request lifecycle', pluginName: 'GitHub' },
      { eventRef: { pluginId: 'happier.sentry', localId: 'issue' }, title: 'A new issue appears', pluginName: 'Sentry' }];
    for (const githubRepository of ['acme/widgets', null]) {
      const options = buildWorkflowTriggerStartOptions(declared, undefined, { repositoryFile: { githubRepository } });
      expect(options.map(option => option.id)).toEqual(['schedule', 'event:happier.scm.forge.github/automation/pull-request-lifecycle-v1']);
      expect(options[1]!.description?.includes('acme/widgets')).toBe(githubRepository !== null);
      expect(createWorkflowTriggerStartWhen(options[1]!.id, null, { repositoryFile: { githubRepository } }))
        .toMatchObject({ kind: 'pluginEvent', eventRef: REPOSITORY_PULL_REQUEST_EVENT_REF });
    }
  });
  it('authors contextual Session and PR starts without replacing a deliberate Any scope', () => {
    const context = { session: { subject: { kind: 'session', serverId: 'home', sessionId: 'session-a' },
      pullRequestLinks: [{ repository: 'acme/widgets', number: 7 }] } } as const;
    expect(buildWorkflowTriggerStartOptions([], undefined, context).map(option => option.id))
      .toEqual(expect.arrayContaining(['session:prComment', 'session:ciFailed']));
    expect(createWorkflowTriggerStartWhen('session:turnEnds', null, context))
      .toMatchObject({ subject: context.session.subject });
    expect(createWorkflowTriggerStartWhen('session:needsYou', { kind: 'turnEnds' }, context))
      .not.toHaveProperty('subject');
    expect(createWorkflowTriggerStartWhen('session:ciFailed', null, context))
      .toEqual({ kind: 'ciFailed', pullRequest: context.session.pullRequestLinks[0] });
  });
  it('lists Time, Actions and Sessions before other declared Events and reads every start back', () => {
    const options = buildWorkflowTriggerStartOptions([
      { eventRef: { pluginId: 'happier.github', localId: 'pr-opened' }, title: 'A pull request opens', pluginName: 'GitHub' },
      { eventRef: { pluginId: 'happier.sentry', localId: 'issue' }, title: 'A new issue appears', pluginName: 'Sentry' },
      { eventRef: { pluginId: 'happier.github', localId: 'issue-opened' }, title: 'An issue opens', pluginName: 'GitHub' },
    ]);
    expect(options.map((option) => [option.id, option.group])).toEqual([
      ['schedule', t('workflows.triggers.card.groupTime')],
      ['action:before', t('workflows.triggers.card.groupActions')],
      ['action:after', t('workflows.triggers.card.groupActions')],
      ...lifecycleKinds.map(kind => [`session:${kind}`, t('workflows.triggers.card.groupSessions')]),
      ['event:happier.github/pr-opened', 'GitHub'],
      ['event:happier.github/issue-opened', 'GitHub'],
      ['event:happier.sentry/issue', 'Sentry'],
    ]);
    for (const option of options) expect(readWorkflowTriggerStartId(start(option.id))).toBe(option.id);
    expect(start('event:happier.sentry/issue')).toEqual({ kind: 'pluginEvent', value: null,
      eventRef: { pluginId: 'happier.sentry', localId: 'issue' } });
  });

  it('offers the commit event for a Session and authors it as a commit-only trigger', () => {
    const subject = { kind: 'session', serverId: 'home', sessionId: 'session-a' } as const;
    const context = { session: { subject } };
    expect(buildWorkflowTriggerStartOptions([], undefined, context).find(option => option.id === 'session:turnCommitted'))
      .toMatchObject({ title: 'A turn ends with a commit', glyph: 'git-commit' });
    const when = createWorkflowTriggerStartWhen('session:turnCommitted', null, context);
    expect(when && buildTriggerDefinition({ when, enabled: true, sessionId: null }))
      .toMatchObject({ kind: 'sessionLifecycle', events: ['turnCommitted'], subject });
  });

  it('renders the commit trigger from every supported locale bundle', async () => {
    const originalLanguage = getPreferredLanguage();
    const menuKey = 'workflows.triggers.card.sessionStart.turnCommitted';
    const displayKeys = [menuKey, 'automations.pluralEditor.lifecycleEvent.turnCommitted', 'workflows.triggers.kind.turnCommitted',
      'workflows.triggers.kindDescription.turnCommitted', 'reviewWalkthrough.detail.reviewHabitEachCommit',
      'reviewWalkthrough.detail.reviewHabitEachCommitDescription'];
    try {
      for (const language of SUPPORTED_LANGUAGE_CODES) {
        await preloadTranslationsForSettings(language);
        setPreferredLanguageFromSettings(language);
        for (const key of displayKeys) {
          expect(getTranslationValue(key, language), `${language}: ${key}`).toEqual(expect.stringMatching(/\S/));
        }
        expect(buildWorkflowTriggerStartOptions([]).find(option => option.id === 'session:turnCommitted')?.title)
          .toBe(getTranslationValue(menuKey, language));
      }
    } finally {
      setPreferredLanguageFromSettings(originalLanguage);
    }
  });

  it('groups the built-in triggers first, then each plugin by plugin name, keeping declaration order within a plugin', () => {
    const options = buildWorkflowTriggerStartOptions([
      { eventRef: { pluginId: 'happier.sentry', localId: 'issue' }, title: 'A new issue appears', pluginName: 'Sentry' },
      { eventRef: { pluginId: 'happier.github', localId: 'pr-opened' }, title: 'A pull request opens', pluginName: 'GitHub' },
      { eventRef: { pluginId: 'happier.gitlab', localId: 'push' }, title: 'Someone pushes', pluginName: 'GitLab' },
      { eventRef: { pluginId: 'happier.github', localId: 'pr-merged' }, title: 'A pull request merges', pluginName: 'GitHub' },
    ]);
    expect(options.map((option) => [option.section, option.group, option.id])).toEqual([
      ['builtin', t('workflows.triggers.card.groupTime'), 'schedule'],
      ['builtin', t('workflows.triggers.card.groupActions'), 'action:before'],
      ['builtin', t('workflows.triggers.card.groupActions'), 'action:after'],
      ...lifecycleKinds.map(kind => ['builtin', t('workflows.triggers.card.groupSessions'), `session:${kind}`]),
      ['plugins', 'GitHub', 'event:happier.github/pr-opened'],
      ['plugins', 'GitHub', 'event:happier.github/pr-merged'],
      ['plugins', 'GitLab', 'event:happier.gitlab/push'],
      ['plugins', 'Sentry', 'event:happier.sentry/issue'],
    ]);
  });

  it('keeps recognizable Event glyphs and leaves other named plugin rows free of a repeated puzzle mark', () => {
    const custom = { pluginId: 'example.triage', localId: 'task-created' };
    const folder = FOLDER_FILE_ARRIVED_EVENT_REF_V1;
    const options = buildWorkflowTriggerStartOptions([
      { eventRef: custom, title: 'Task created', pluginName: 'Example Tasks' },
      { eventRef: folder, title: 'File arrives', pluginName: 'Folder Watch' },
    ]);
    const task = options.find(option => option.title === 'Task created');
    expect(task).toMatchObject({ section: 'plugins', group: 'Example Tasks' });
    expect(task?.glyph).toBeUndefined();
    expect(options.find(option => option.title === 'File arrives')?.glyph).toBe('folder-open');
  });

  it('orders declared native starts by resource category even when one plugin declares several categories', () => {
    const events = (['backup', 'machine', 'healthCheck', 'environment'] as const).map(kind => ({
      eventRef: { pluginId: 'acme.operations', localId: kind }, title: kind, pluginName: 'Acme',
      automation: { v: 1 as const, eligible: true as const, subjectKinds: [kind],
        source: { sourceContractVersion: 1, supportedObservationTransports: [],
          setupActionRef: { pluginId: 'acme.operations', localId: 'setup' },
          sourceConfigSchema: { type: 'object' as const } } },
    }));
    expect(buildWorkflowTriggerStartOptions(events)
      .filter(option => option.id.startsWith('event:')).map(option => [option.title, option.group])).toEqual([
      ['environment', 'Deployments'], ['healthCheck', 'Health checks'], ['machine', 'Machines'], ['backup', 'Databases and backups'],
    ]);
  });

  it('authors one completed deploy start from the terminal declarations', () => {
    const events = AutomationActionOutcomeV1Schema.options.map(completionOutcome => ({
      eventRef: { pluginId: DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.pluginId, localId: completionOutcome },
      title: `Deployment ${completionOutcome}`, pluginName: 'Deployments',
      automation: { v: 1 as const, eligible: true as const, completesActionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], completionOutcome,
        source: { sourceContractVersion: 1, supportedObservationTransports: [],
          setupActionRef: { pluginId: DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.pluginId, localId: 'setup' },
          sourceConfigSchema: { type: 'object' as const } } },
    }));
    const options = buildWorkflowTriggerStartOptions([...events, {
      eventRef: DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1, title: 'Deployment receipt changed', pluginName: 'Deployments',
    }]);
    const deployStarts = options.filter(option => option.group === 'Deployments');
    expect(deployStarts).toHaveLength(1);
    const when = start(deployStarts[0]!.id);
    expect(readWorkflowTriggerStartId(when)).toBe(deployStarts[0]!.id);
    expect(buildTriggerDefinition({ when, enabled: true, sessionId: null })).toEqual({
      kind: 'action', phase: 'after', actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], enabled: true,
    });
  });

  it('keeps the selected Environment when a Before Deploy trigger becomes Deploy finishes', () => {
    const subject = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
    const before: Extract<TriggerWhenValue, { kind: 'action' }> = {
      kind: 'action', phase: 'before', actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject, mode: 'wait', onFailure: 'ask',
    };
    const finishedId = readWorkflowTriggerStartId({ kind: 'action', phase: 'after', actionIds: before.actionIds })!;
    const draft = commitWorkflowTriggerWhen({ draft: EMPTY_WORKFLOW_TRIGGER_DRAFT, row: { kind: 'new', clientId: 'deploy-finished' },
      when: start(finishedId, before), enabled: true });
    const trigger = draft?.adds[0]?.trigger;
    expect(trigger).toEqual({ kind: 'action', phase: 'after', actionIds: before.actionIds, enabled: true, subject });
    if (trigger?.kind !== 'action') throw new Error('Expected the saved Deploy trigger');
    const savedSet = WorkflowTriggerSetV1Schema.parse({
      automationId: 'deploy-finished', revision: 1, enabled: true, health: 'available',
      triggers: [{ ...trigger, id: savedId, revision: 1, createdAt: 1, updatedAt: 1 }],
    });
    const reopened = readTriggerWhen(savedSet.triggers[0]!);
    expect(reopened).toEqual({ kind: 'action', phase: 'after', actionIds: before.actionIds, subject });
    if (reopened?.kind !== 'action') throw new Error('Expected to reopen the Deploy trigger');
    expect(automationSubjectMatchesV1(reopened.subject, [{ role: 'operand', subject }])).toBe(true);
    expect(automationSubjectMatchesV1(reopened.subject, [
      { role: 'operand', subject: { ...subject, environmentId: 'staging' } },
    ])).toBe(false);

    const unrelated = { ...before, subject: { kind: 'machine', serverId: 'home', machineId: 'other' } } as const;
    expect(start(finishedId, unrelated)).toEqual({ kind: 'action', phase: 'after', actionIds: before.actionIds });
  });

  it('keeps an Event selectable when its plugin display name is unavailable', () => {
    const unresolved = { pluginId: 'qa.plugin', localId: 'published' };
    const options = buildWorkflowTriggerStartOptions([
      { eventRef: { pluginId: 'happier.sentry', localId: 'issue' }, title: 'A new issue appears', pluginName: 'Sentry' },
      { eventRef: unresolved, title: 'An item publishes', pluginName: null },
    ]).filter(option => option.section === 'plugins');

    expect(options.map(({ group, title }) => ({ group, title }))).toEqual([
      { group: 'Sentry', title: 'A new issue appears' },
      { group: '', title: 'An item publishes' },
    ]);
    expect(start(options[1]!.id)).toEqual({ kind: 'pluginEvent', value: null, eventRef: unresolved });
  });

  it('keeps a retained Event with no catalog entry selectable without naming its plugin by id', () => {
    const eventRef = { pluginId: 'fixture.qa-ui-r-sweep-tickets', localId: 'published' };
    const current = { when: { kind: 'pluginEvent', value: null, eventRef }, title: 'Ticket published' } as const;
    expect(buildWorkflowTriggerStartOptions([], current).at(-1)).toMatchObject({ group: '', title: current.title });
  });

  it('leads with the resource\'s own group in a resource host, then everything else in the usual groups', () => {
    const options = buildWorkflowTriggerStartOptions([
      { eventRef: { pluginId: 'happier.github', localId: 'pr-opened' }, title: 'A pull request opens', pluginName: 'GitHub' },
      { eventRef: { pluginId: 'happier.deploy', localId: 'failed' }, title: 'A deploy fails', pluginName: 'Deployments' },
    ], undefined, { resource: { title: 'Production · happier-web', startIds: ['event:happier.deploy/failed', 'session:needsYou'] } });
    expect(options.map((option) => [option.section, option.group, option.id])).toEqual([
      ['resource', 'Production · happier-web', 'event:happier.deploy/failed'],
      ['resource', 'Production · happier-web', 'session:needsYou'],
      ['builtin', t('workflows.triggers.card.groupTime'), 'schedule'],
      ['builtin', t('workflows.triggers.card.groupActions'), 'action:before'],
      ['builtin', t('workflows.triggers.card.groupActions'), 'action:after'],
      ...lifecycleKinds.filter(kind => kind !== 'needsYou').map(kind => ['builtin', t('workflows.triggers.card.groupSessions'), `session:${kind}`]),
      ['plugins', 'GitHub', 'event:happier.github/pr-opened'],
    ]);
  });

  it('starts before an Action waiting for its result, keeps the chosen Action across phases, and is set up only once an Action is chosen', () => {
    const before = start('action:before');
    expect(before).toEqual({ kind: 'action', phase: 'before', actionIds: [], mode: 'wait' });
    expect(buildTriggerDefinition({ when: before, enabled: true, sessionId: null })).toBeNull();
    expect(commitWorkflowTriggerWhen({ draft: EMPTY_WORKFLOW_TRIGGER_DRAFT, row: { kind: 'new', clientId: 'c1' }, when: before, enabled: true })).toBeNull();

    const chosen: TriggerWhenValue = { kind: 'action', phase: 'before', actionIds: ['deployments.deploy'], mode: 'wait', onFailure: 'ask' };
    const draft = commitWorkflowTriggerWhen({ draft: EMPTY_WORKFLOW_TRIGGER_DRAFT, row: { kind: 'new', clientId: 'c1' }, when: chosen, enabled: true });
    expect(draft?.adds).toEqual([expect.objectContaining({ clientId: 'c1', trigger: { ...chosen, enabled: true } })]);

    // After keeps the Action but never a wait policy (P02: after Actions do not wait for a check).
    expect(start('action:after', chosen)).toEqual({ kind: 'action', phase: 'after', actionIds: ['deployments.deploy'] });
    expect(readWorkflowTriggerStartId(chosen)).toBe('action:before');
  });

  it('joins the triggers into one sentence: every summary after the first starts lowercase, a name keeps its capitals', () => {
    const turnEnds = { kind: 'sessionLifecycle' as const, subject: { kind: 'session' as const, serverId: 'home', sessionId: 's' }, events: ['parentTurnCompleted' as const, 'parentTurnFailed' as const,
      'parentTurnCancelled' as const], policy: { kind: 'everyMatch' as const } };
    const daily = { kind: 'schedule' as const, schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } };
    const sentence = formatTriggerSetSentence([turnEnds, daily]);
    expect(sentence.startsWith('When a turn ends')).toBe(true);
    expect(sentence).toMatch(/ and every day at /);
    const named = formatTriggerSetSentence([turnEnds, { kind: 'pluginEvent' as const, eventRef: { pluginId: 'p.github', localId: 'x' },
      displayLabel: 'GitHub releases' }]);
    expect(named).toMatch(/ and GitHub releases$/);
    expect(formatTriggerSetSentence([turnEnds, { kind: 'pluginEvent' as const, eventRef: { pluginId: 'p.slack', localId: '1' },
      displayLabel: 'Slack messages' }])).toMatch(/ and Slack messages$/);
    expect(formatTriggerSetSentence([])).toBe('When you press Run now');
  });

  // The titles are the shipped declarations': a connected service's name keeps its capital, Happier's own Events read as sentences.
  it.each([
    ['triage', 'task-created', 'When task created'],
    ['machine-services', 'worktree-created', 'When worktree created'],
    ['machine-services', 'backup-succeeded', 'When a backup succeeds'],
    ['channel-slack', 'automation/channel-message-observed-v1', 'When Slack conversation message'],
    ['linear', 'automation/issue-assigned-v1', 'When Linear issue assigned'],
  ])('reads the declared %s Event %s after When', (manifestName, localId, sentence) => {
    const declared = readBundledTriggerEvent(manifestName, localId);
    expect(formatTriggerSummary({ kind: 'pluginEvent', eventRef: declared.event.identity },
      { projection: { automationEligibleEvents: [declared], pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION } })).toBe(sentence);
  });

  it('lowers the name Happier makes from the id of an Event whose declaration is not loaded', () => {
    expect(formatTriggerSummary({ kind: 'pluginEvent', eventRef: { pluginId: 'acme.slack', localId: 'conversation-message-v1' } },
      { projection: null })).toBe('When conversation message');
  });

  it('keeps a saved start the catalog no longer offers choosable as it is', () => {
    const options = buildWorkflowTriggerStartOptions([], { when: { kind: 'pluginEvent', value: null,
      eventRef: { pluginId: 'gone.plugin', localId: 'evt' } }, title: 'Old event' });
    expect(options.at(-1)).toMatchObject({ id: 'event:gone.plugin/evt', title: 'Old event' });
    expect(buildWorkflowTriggerStartOptions([], { when: { kind: 'sessionStarts' }, title: 'x' })
      .some((option) => option.id === 'session:sessionStarts')).toBe(true);
  });

  it('reads every trigger kind as the start it is edited with', () => {
    expect(readWorkflowTriggerStartId(start('schedule'))).toBe('schedule');
    // An Event with none chosen yet, and a Run event (created from the run it follows), are not a menu start.
    expect(readWorkflowTriggerStartId({ kind: 'pluginEvent', value: null })).toBeNull();
    for (const kind of Object.keys(AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1) as Array<keyof typeof AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1>) {
      expect(readWorkflowTriggerStartId({ kind })).toBe(`session:${kind}`);
    }
    expect(readWorkflowTriggerStartId({ kind: 'ciFailed', pullRequest: null })).toBe('session:ciFailed');
    expect(readWorkflowTriggerStartId({
      kind: 'runLifecycle',
      condition: 'terminal',
      source: { kind: 'workflow_run', runId: 'run-1' },
    })).toBeNull();
  });

  it('a new schedule is complete at once and joins the draft as an addition', () => {
    const when = start('schedule');
    const draft = commitWorkflowTriggerWhen({
      draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
      row: { kind: 'new', clientId: 'c1' },
      when,
      enabled: true,
    });
    expect(draft?.adds).toMatchObject([
      {
        clientId: 'c1',
        trigger: {
          kind: 'schedule',
          enabled: true,
          schedule: { kind: 'cron', scheduleExpr: '0 9 * * *' },
        },
      },
    ]);
  });

  it('a Session event can watch any Session or an explicit Session without gaining a lifetime', () => {
    const pending = start('session:turnEnds');
    expect(
      commitWorkflowTriggerWhen({
        draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
        row: { kind: 'new', clientId: 'c1' },
        when: pending,
        enabled: true,
      }),
    ).toMatchObject({ adds: [{ trigger: { kind: 'sessionLifecycle', events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'] } }] });
    const draft = commitWorkflowTriggerWhen({
      draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
      row: { kind: 'new', clientId: 'c1' },
      when: { kind: 'needsYou', subject: { kind: 'session', serverId: 'home', sessionId: 'session-a' } },
      enabled: true,
    });
    expect(draft?.adds).toEqual([
      {
        clientId: 'c1',
        trigger: {
          kind: 'sessionLifecycle',
          enabled: true,
          subject: { kind: 'session', serverId: 'home', sessionId: 'session-a' },
          events: ['userActionRequired'],
          policy: { kind: 'everyMatch' },
        },
      },
    ]);
  });

  it('starts a cost or context trigger at an amount instead of at the first reading', () => {
    expect(createWorkflowTriggerStartWhen('session:costThresholdReached')).toEqual({ kind: 'costThresholdReached',
      filter: { v: 1, all: [{ field: '/costUsd', op: 'gte', value: 5 }] } });
    expect(createWorkflowTriggerStartWhen('session:contextNearLimit', { kind: 'turnEnds', nextTimeOnly: true })).toEqual({
      kind: 'contextNearLimit', nextTimeOnly: true, filter: { v: 1, all: [{ field: '/contextUsagePercent', op: 'gte', value: 80 }] } });
  });

  it('switching a session event keeps the chosen Session and How often', () => {
    expect(
      start('session:needsYou', {
        kind: 'turnEnds',
        subject: { kind: 'session', serverId: 'home', sessionId: 'session-a' },
        nextTimeOnly: true,
      }),
    ).toEqual({ kind: 'needsYou', subject: { kind: 'session', serverId: 'home', sessionId: 'session-a' }, nextTimeOnly: true });
  });

  it.each([
    { kind: 'session', serverId: 'home', sessionId: 'session-a' },
    { kind: 'project', serverId: 'home', projectKey: 'project-a' },
  ] as const)('changes the Event group without losing its $kind subject or retained match budget', subject => {
    const when = start('session:needsYou', { kind: 'turnEnds',
      subject,
      events: ['parentTurnFailed'], policy: { kind: 'nextMatches', count: 2 } });
    const draft = commitWorkflowTriggerWhen({ draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
      row: { kind: 'new', clientId: 'retained-project' }, when, enabled: true });
    expect(draft?.adds[0]?.trigger).toEqual({ kind: 'sessionLifecycle', enabled: true,
      subject,
      events: ['userActionRequired'], policy: { kind: 'nextMatches', count: 2 } });
  });

  it('keeps an unchanged Event group bound to its exact turn and saved event membership', () => {
    const previous = { kind: 'turnEnds', sourceTurnId: 'turn-a', events: ['parentTurnCancelled'],
      subject: { kind: 'session', serverId: 'home', sessionId: 'session-a' } } as const;
    expect(start('session:turnEnds', previous)).toEqual(previous);
  });

  it.each([
    { target: 'needsYou', event: 'userActionRequired', policy: { kind: 'currentTurn', sourceTurnId: 'turn-7' } },
    { target: 'sessionArchived', event: 'sessionArchived', policy: { kind: 'firstMatch' } },
  ] as const)('saves and reopens the frequency shown when changing When to $target', async ({ target, event, policy }) => {
    const subject = { kind: 'session', serverId: 'home', sessionId: 'session-a' } as const;
    const set = WorkflowTriggerSetV1Schema.parse({
      automationId: 'set-1', revision: 1, enabled: true, health: 'available',
      triggers: [{ id: savedId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
        kind: 'sessionLifecycle', subject, events: ['parentTurnCompleted'],
        remainingOccurrences: 1, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: 'stored-definition',
        policy: { kind: 'currentTurn', sourceTurnId: 'turn-7' } }],
    });
    const first = set.triggers[0]!;
    const when = start(`session:${target}`, readTriggerWhen(first) ?? undefined);
    const draft = commitWorkflowTriggerWhen({
      draft: EMPTY_WORKFLOW_TRIGGER_DRAFT, row: { kind: 'saved', triggerId: savedId }, when, enabled: true,
    });
    if (draft === null) throw new Error('Expected a complete trigger');
    const saved = await saveWorkflowTriggerDraft({
      workflow: 'review', project: null, set, draft,
      writer: {
        add: async () => { throw new Error('Unexpected trigger add'); },
        remove: async () => { throw new Error('Unexpected trigger remove'); },
        update: async request => {
          const { patch } = WorkflowTriggerUpdateRequestV1Schema.parse(request);
          return { set: WorkflowTriggerSetV1Schema.parse({ ...set, revision: 2,
            triggers: [{ ...first, ...patch.trigger, revision: 2 }] }) };
        },
      },
    });
    expect(saved.kind).toBe('saved');
    const trigger = saved.set?.triggers[0];
    expect(trigger).toMatchObject({ kind: 'sessionLifecycle', subject, events: [event], policy });
    expect(readTriggerWhen(trigger!)).toEqual(when);
  });

  it('How often "Next time" writes the first-match policy and reads back as it was written', () => {
    const subject = { kind: 'session' as const, serverId: 'home', sessionId: 'session-a' };
    const trigger = buildTriggerDefinition({ when: { kind: 'turnEnds', subject, nextTimeOnly: true },
      enabled: true, sessionId: null });
    expect(trigger).toMatchObject({ kind: 'sessionLifecycle', policy: { kind: 'firstMatch' } });
    expect(readTriggerWhen({ id: 'saved', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, ...trigger } as never))
      .toEqual({ kind: 'turnEnds', subject, nextTimeOnly: true });
    expect(buildTriggerDefinition({ when: { kind: 'turnEnds', subject }, enabled: true, sessionId: null }))
      .toMatchObject({ policy: { kind: 'everyMatch' } });
  });

  it('an edited saved trigger updates its definition without writing an enabled bit', () => {
    const draft = commitWorkflowTriggerWhen({
      draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
      row: { kind: 'saved', triggerId: savedId },
      when: start('schedule'),
      enabled: false,
    });
    expect(draft?.updates[savedId]).toEqual({
      trigger: {
        kind: 'schedule',
        schedule: {
          kind: 'cron',
          scheduleExpr: '0 9 * * *',
          everyMs: null,
          timezone: expect.anything(),
        },
      },
    });
  });

  it.each(['prComment', 'ciFailed'] as const)('authors %s through the shared draft when its Session context is supplied', kind => {
    const pullRequest = { repository: 'acme/widgets', number: 7 };
    const draft = commitWorkflowTriggerWhen({
      draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
      row: { kind: 'new', clientId: 'session-pr' },
      when: { kind, pullRequest }, enabled: true, sessionId: 'lifetime-session',
    });
    expect(draft?.adds).toEqual([{ clientId: 'session-pr', trigger: { kind, pullRequest, enabled: true } }]);
  });

  it('keeps a deliberate provider CI rule separate from the selected Session CI continuation', async () => {
    const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
    const session = commitWorkflowTriggerWhen({ draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
      row: { kind: 'new', clientId: 'continue-session' },
      when: { kind: 'ciFailed', pullRequest: { repository: 'acme/widgets', number: 7 } },
      enabled: true, sessionId: 'lifetime-session' });
    expect(session?.adds).toHaveLength(1);
    if (!session) throw new Error('Expected configured Session CI continuation');
    const provider = AutomationTriggerDefinitionInputSchema.parse({ kind: 'pluginEvent', enabled: true,
      eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-failed-v1' },
      sourceInstanceId: `github:repository:42:pull-request:7:head:${'a'.repeat(40)}:checks:all`, sourceContractVersion: 1,
      sourceConfig: { pullRequestNumber: 7, headSha: 'a'.repeat(40), selection: 'all' }, displayLabel: 'acme/widgets #7',
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
        machineId: 'machine-1', pluginId: 'happier.scm.forge.github', materializationId: 'github-1',
      } }, filter: null, maximumObservationAgeMs: null });
    if (provider.kind !== 'pluginEvent' || !('sourceInstanceId' in provider)) throw new Error('Expected configured provider Event');
    const both = commitWorkflowTriggerWhen({ draft: session, row: { kind: 'new', clientId: 'provider-workflow' },
      when: { kind: 'pluginEvent', value: provider }, enabled: true, sessionId: 'lifetime-session' });
    expect(both?.adds).toEqual([...session.adds, { clientId: 'provider-workflow', trigger: provider }]);
    expect(session.adds).toHaveLength(1);
  });

  it('an incomplete When leaves the draft untouched (a PR without Session context, an unset Event)', () => {
    for (const when of [
      { kind: 'ciFailed' as const, pullRequest: { repository: 'acme/widgets', number: 7 } },
      start('event:acme.github/issue-opened'),
    ]) {
      expect(
        commitWorkflowTriggerWhen({
          draft: EMPTY_WORKFLOW_TRIGGER_DRAFT,
          row: { kind: 'saved', triggerId: savedId },
          when,
          enabled: true,
        }),
      ).toBeNull();
    }
  });

  it('removing a saved trigger marks it removed; removing an unsaved one discards it', () => {
    const added = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, {
      kind: 'add',
      clientId: 'c1',
      trigger: {
        kind: 'schedule',
        enabled: true,
        schedule: { kind: 'once', scheduledAt: 1 },
      },
    });
    expect(
      removeWorkflowTriggerRow(added, { kind: 'new', clientId: 'c1' }).adds,
    ).toEqual([]);
    expect(
      removeWorkflowTriggerRow(EMPTY_WORKFLOW_TRIGGER_DRAFT, {
        kind: 'saved',
        triggerId: savedId,
      }).removes,
    ).toEqual([savedId]);
  });
});
