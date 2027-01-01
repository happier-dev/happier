import { SCM_PULL_REQUEST_OPEN_OR_REUSE_ACTION_ID_V1, SCM_REMOTE_PUSH_ACTION_ID_V1 } from '../../actions/actionIds.js';
import {
  DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
  DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
} from '../../deployments/deploymentActionIdsV1.js';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '../workflowEffectActionIdsV1.js';
import type { WorkflowActionLeafV1, WorkflowBlock } from '../workflowV1.js';
import type { WorkflowCondition, WorkflowValueReference } from '../workflowReferenceV1.js';
import { document, input, literal, result } from './definitionParts.js';

const address = input('answer');
const scope = { serverId: input('answer', ['serverId']), environmentId: input('answer', ['environmentId']) };
const versionScope = { ...scope, key: input('answer', ['key']) };
const actionId = WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1;

const equalsResult = (left: ReturnType<typeof result>, value: string | boolean | number): WorkflowCondition =>
  all(exists(left), { kind: 'compare', operator: 'eq', left, right: literal(value) });
const eq = (blockId: string, field: string, value: string | boolean | number): WorkflowCondition =>
  equalsResult(result(blockId, [field]), value);
const exists = (value: WorkflowValueReference): WorkflowCondition => ({ kind: 'exists', value });
const not = (condition: WorkflowCondition): WorkflowCondition => ({ kind: 'not', condition });
const optional = (reference: ReturnType<typeof result>) => ({ ...reference, optional: true as const });
const timing = { kind: 'object', fields: {
  roundDays: input('roundDays'), readingAfterDays: input('readingAfterDays'), endsAtMs: input('endsAtMs'), durationMs: input('visitorDurationMs'),
} } as const;
const any = (...conditions: WorkflowCondition[]): WorkflowCondition => ({ kind: 'any', conditions });
const all = (...conditions: WorkflowCondition[]): WorkflowCondition => ({ kind: 'all', conditions });
const ok = (blockId: string) => eq(blockId, 'ok', true);
const pick = (blockId: string, path: string, fields: string[]) =>
  Object.fromEntries(fields.map(field => [field, result(blockId, [path, field])]));

const build = result('visitor-build').producer;
const builderWorkspace = { kind: 'from_step', producer: build } as const;
const builderDirectory = { kind: 'workspace', producer: build, field: 'directory' } as const;
const builderSession = { kind: 'session', producer: build, field: 'sessionId' } as const;
const roundLoop = 'visitor-rounds';
export const WORKFLOW_VISITOR_ROUND_GROUP_V1 = 'visitor-round';
/** The step that saves a round's versions: the Machine adds their names to the private draft there. */
export const WORKFLOW_VISITOR_REGISTER_BLOCK_V1 = 'visitor-register';
const readLoop = 'visitor-reading';
const previous = { kind: 'previous_iteration', loopBlockId: roundLoop } as const;
const previousRead = { kind: 'previous_iteration', loopBlockId: readLoop } as const;
const environment = (field: string, levels = 2) =>
  result('visitor-environment', ['environment', field], levels === 0 ? undefined : { kind: 'outer', levels });
const iteration = { kind: 'iteration', field: 'index' } as const;
const first = { kind: 'compare', operator: 'eq', left: iteration, right: literal(0) } as const;
const prior = (id: string, path: (string | number)[] = []) => result(WORKFLOW_VISITOR_ROUND_GROUP_V1, [id, ...path], previous);
const reading = (path: (string | number)[] = []) => result(readLoop, ['last', 'visitor-read', ...path]);

const action = (id: string, name: string, action: string, fields: WorkflowActionLeafV1['input'],
  onlyWhen?: WorkflowCondition): WorkflowActionLeafV1 => ({
  kind: 'action', id, name, actionId: action, input: fields, ...(onlyWhen ? { onlyWhen } : {}),
});
const phase = (id: string, name: string, fields: WorkflowActionLeafV1['input'], onlyWhen?: WorkflowCondition) =>
  action(id, name, actionId, { phase: literal(id.replaceAll('-', '_')), address, ...fields }, onlyWhen);
const list = (id: string, onlyWhen: WorkflowCondition, includeCountedDetails = false, levels = 2) =>
  action(id, 'Read the site’s versions', DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
    serverId: scope.serverId, projectSourceId: environment('projectSourceId', levels),
    ...(includeCountedDetails ? { includeCountedDetails: literal(true) } : {}),
  }, onlyWhen);

const checks: NonNullable<Extract<WorkflowBlock, { kind: 'step' }>['result']> = {
  kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['commit', 'fallback', 'previews'], properties: {
    fallback: { type: 'boolean' },
    commit: { type: 'string', pattern: '^[a-f0-9]{40,64}$' },
    previews: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['versionId', 'available'], properties: {
        versionId: { type: 'string' }, available: { type: 'boolean' },
        picture: { type: 'object', additionalProperties: false, required: ['uri'], properties: { uri: { type: 'string' } } },
      } } },
  } },
};

export const workflowVisitorRequestedV1 = exists(input('answer', ['kind']));

export function visitorExperimentRoundsV1(): WorkflowBlock[] {
  return [
    action('visitor-environment', 'Read the visitor Environment', DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, scope, workflowVisitorRequestedV1),
    {
      kind: 'loop', id: roundLoop, name: 'Show versions to visitors', onlyWhen: ok('visitor-environment'),
      repetition: { kind: 'until', maxIterations: Number.MAX_SAFE_INTEGER,
        stopWhen: not(exists(result(WORKFLOW_VISITOR_ROUND_GROUP_V1, ['visitor-switch']))) },
      body: [visitorRound()],
    },
  ];
}

export const finishVisitorExperimentV1 = () => phase('visitor-finish', 'Record the visitor experiment', {
  endsAtMs: input('endsAtMs'), rounds: optional(result(roundLoop)),
}, workflowVisitorRequestedV1);

function visitorRound(): Extract<WorkflowBlock, { kind: 'group' }> {
  const planned = ok('visitor-plan');
  const prepared = ok('visitor-previews');
  const online = ok('visitor-release');
  const ready = ok('visitor-site-previews');
  return {
    kind: 'group', id: WORKFLOW_VISITOR_ROUND_GROUP_V1, name: 'Run the visitor round',
    body: [
      {
        kind: 'wait', id: 'visitor-reading-date', name: 'Wait until the visitors’ reading', dateOnly: true,
        waitEndsAtFrom: prior('visitor-switch', ['readingAt']),
        onlyWhen: exists(prior('visitor-switch')),
        document: document('Wait for the round’s scheduled reading. Visitors who already received a version keep it.'),
      },
      {
        kind: 'loop', id: readLoop, name: 'Wait for the counted reading', onlyWhen: exists(prior('visitor-switch')),
        repetition: { kind: 'until', maxIterations: Number.MAX_SAFE_INTEGER,
          stopWhen: not(exists(result('visitor-read', ['retryAt']))) },
        body: [
          {
            kind: 'wait', id: 'visitor-reading-retry', name: 'Wait for counting to finish', dateOnly: true,
            waitEndsAtFrom: result('visitor-read', ['retryAt'], previousRead),
            onlyWhen: exists(result('visitor-read', ['retryAt'], previousRead)),
            document: document('Wait before asking the Home again for this exact reading.'),
          },
          list('visitor-reading-list', exists(prior('visitor-switch')), true, 3),
          phase('visitor-read', 'Read this exact allocation', {
            list: result('visitor-reading-list'), started: prior('visitor-switch'),
            baselineVersionId: prior('visitor-save', ['baselineVersionId']), endsAtMs: prior('visitor-switch', ['endsAtMs']), comparison: input('comparison'),
            goodEnough: input('goodEnough'),
          }, exists(result('visitor-reading-list'))),
        ],
      },
      list('visitor-admission-list', any(first, exists(reading(['revision'])))),
      phase('visitor-plan', 'Check the round dates and version record', {
        timing, round: { kind: 'iteration', field: 'position' }, shares: input('shares'), list: result('visitor-admission-list'),
        maxRounds: input('maxRounds'), previous: optional(prior('visitor-switch')), reading: optional(reading()),
      }, exists(result('visitor-admission-list'))),
      {
        kind: 'step', id: 'visitor-build', name: 'Make the versions for this round', onlyWhen: planned,
        document: document('Build all supplied version names in one worktree and commit them together as one commit. Use the site’s existing version function for the supplied key. It returns one of those names. Keep the approved baseline as the fallback. Give each new version a private preview address. Keep earlier versions in the code because visitors may still have them, and merge in changes made on the default branch since the previous round. Return the branch, default branch, pull request title and body, and for each version ID the preview address and a name. The name says in at most six words what visitors see there, in the language of the objective, without the ID. If a version produced a finished file, save it as an Artifact and include a reports entry with its versionId and report. Give the report summary and deliverables, with each finished Artifact as kind: artifact, artifactId, and the exact bodyVersion. Do not publish or change live traffic.'),
        execution: { roleId: 'builder', workspace: {
          kind: 'new_worktree', source: { kind: 'original' }, baseRevision: optional(prior('visitor-check', ['commit'])),
        }, conversation: { kind: 'fresh' } },
        input: [input('objective'), input('conditions'), address, result('visitor-plan', ['versions']),
          result('visitor-plan', ['baselineVersionId']), result('visitor-plan', ['existingVersionIds']),
          input('note'), input('crossing'), optional(reading(['tries']))],
        result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
          required: ['branch', 'base', 'title', 'body', 'previewAddresses'], properties: {
            branch: { type: 'string', minLength: 1 }, base: { type: 'string', minLength: 1 },
            title: { type: 'string', minLength: 1 }, body: { type: 'string' },
            previewAddresses: { type: 'array', items: { type: 'object', additionalProperties: false,
              required: ['versionId', 'address', 'name'], properties: { versionId: { type: 'string' }, address: { type: 'string' }, name: { type: 'string', minLength: 1 } } } },
            reports: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['versionId', 'report'],
              properties: { versionId: { type: 'string' }, report: { type: 'object' } } } },
          } } },
      },
      {
        kind: 'step', id: 'visitor-check', name: 'Check each private preview', onlyWhen: exists(result('visitor-build', ['previewAddresses'])),
        document: document('In the assigned workspace, check the exact committed revision. Open each supplied preview and verify that it serves the named version and satisfies the supplied conditions. Verify that the default still serves the approved baseline and that the checked commit still serves every supplied existing version, including any previously kept version. Report fallback as false if the approved baseline or any supplied existing version is missing or unverified. Mark a missing or unverified version unavailable. Report a picture only when you captured it. Return the git object ID you actually checked. Do not modify the workspace.'),
        execution: { roleId: 'second_opinion', workspace: builderWorkspace, executionTarget: { kind: 'detached_run' },
          conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
        input: [address, result('visitor-plan', ['baselineVersionId']), result('visitor-plan', ['existingVersionIds']),
          result('visitor-plan', ['versions']), result('visitor-build', ['previewAddresses']), input('conditions')],
        result: checks,
      },
      action('visitor-previews', 'Keep the versions that passed their checks', actionId, {
        phase: literal('visitor_previews'), planned: result('visitor-plan', ['versions']), baselineShare: input('shares', [0]),
        previews: result('visitor-check', ['previews']), fallback: result('visitor-check', ['fallback']),
        made: result('visitor-build', ['previewAddresses']),
      }, exists(result('visitor-check', ['previews']))),
      ...visitorQuestionBlocks(),
      {
        ...action('visitor-push', 'Push the round’s commit', SCM_REMOTE_PUSH_ACTION_ID_V1,
          { cwd: builderDirectory, branch: result('visitor-build', ['branch']) }, all(prepared, any(first, eq('visitor-permission', 'show', true)), {
            kind: 'compare', operator: 'neq', left: result('visitor-build', ['branch']), right: result('visitor-build', ['base']),
          })),
        execution: { workspace: builderWorkspace },
      },
      {
        ...action('visitor-pr', 'Open the round’s pull request', SCM_PULL_REQUEST_OPEN_OR_REUSE_ACTION_ID_V1, {
          cwd: builderDirectory, base: result('visitor-build', ['base']), head: result('visitor-build', ['branch']),
          title: result('visitor-build', ['title']), body: result('visitor-build', ['body']),
        }, eq('visitor-push', 'success', true)),
        execution: { workspace: builderWorkspace, conversation: { kind: 'from_step', producer: build } },
      },
      action('visitor-deploy', 'Release the checked commit with the original still served', DEPLOYMENT_DEPLOY_ACTION_ID_V1, {
        ...scope, targetLinkId: environment('runtimeTargetLinkId'), sha: result('visitor-check', ['commit']),
        requestKey: result('visitor-plan', ['versions', 0, 'id']),
      }, all(exists(result('visitor-pr', ['pullRequest', 'url'])), {
        kind: 'compare', operator: 'eq', left: result('visitor-pr', ['pullRequest', 'headSha']), right: result('visitor-check', ['commit']),
      })),
      phase('visitor-release', 'Read the pull request’s deployment evidence', {
        sessionId: builderSession, pullRequestUrl: result('visitor-pr', ['pullRequest', 'url']),
        checkedCommit: result('visitor-check', ['commit']), projectSourceId: environment('projectSourceId'),
      }, exists(result('visitor-deploy'))),
      action('visitor-domains', 'Read the live site’s addresses', DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, scope, online),
      {
        kind: 'step', id: 'visitor-site-check', name: 'Check the private previews on the real site', onlyWhen: ok('visitor-domains'),
        document: document('Use the Environment addresses and deployed pull request receipt to find its live site. Open each surviving version at its private preview address on that site. At the deployed revision, verify that the selected audience still receives its serving baseline. If the person just kept a version, use the acknowledged Keep as that baseline. Otherwise use the supplied planned baseline. Mark a missing or unverified version unavailable. Report a picture only when you captured it. Do not publish or alter anything.'),
        execution: { roleId: 'second_opinion', workspace: builderWorkspace, executionTarget: { kind: 'detached_run' },
          conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
        input: [result('visitor-release', ['evidence']), result('visitor-domains', ['domains']), result('visitor-build', ['previewAddresses']),
          result('visitor-previews', ['versions']), result('visitor-plan', ['baselineVersionId']),
          optional(result('visitor-permission', ['keptVersionId'])), address, input('conditions')],
        result: checks,
      },
      action('visitor-site-previews', 'Keep the versions confirmed on the real site', actionId, {
        phase: literal('visitor_previews'), planned: result('visitor-previews', ['versions']),
        baselineShare: result('visitor-previews', ['shares', 0]), previews: result('visitor-site-check', ['previews']), fallback: result('visitor-site-check', ['fallback']),
        priorIdeas: result('visitor-previews', ['ideas']),
      }, exists(result('visitor-site-check', ['previews']))),
      list('visitor-list', ready),
      phase('visitor-save', 'Prepare one publication for the checked versions', {
        list: result('visitor-list'), versions: result('visitor-site-previews', ['versions']),
        previous: optional(prior('visitor-switch')), expectedRevision: optional(result('visitor-permission', ['revision'])),
      }, exists(result('visitor-list'))),
      action(WORKFLOW_VISITOR_REGISTER_BLOCK_V1, 'Register the versions without changing traffic', DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
        { ...versionScope, ...pick('visitor-save', 'input', ['expectedRevision', 'serving']) }, ok('visitor-save')),
      phase('visitor-start', 'Prepare the visitor split', {
        timing, winner: input('winner'), comparison: input('comparison'), saved: result(WORKFLOW_VISITOR_REGISTER_BLOCK_V1),
        ruleId: result('visitor-save', ['ruleId']), baselineVersionId: result('visitor-save', ['baselineVersionId']),
        versions: result('visitor-site-previews', ['versions']), shares: result('visitor-site-previews', ['shares']),
        maxRounds: input('maxRounds'), previous: optional(prior('visitor-switch')),
      }, exists(result(WORKFLOW_VISITOR_REGISTER_BLOCK_V1))),
      action('visitor-switch', 'Start the visitor round', DEPLOYMENT_VERSION_START_ACTION_ID_V1,
        { ...versionScope, ...pick('visitor-start', 'start', ['expectedRevision', 'ruleId',
          'shares', 'newVisitorsUntilMs', 'resultOnMs', 'counted']),
          endsAtMs: optional(result('visitor-start', ['start', 'endsAtMs'])),
          firstRoundDuration: optional(result('visitor-start', ['start', 'firstRoundDuration'])),
          participation: optional(result('visitor-start', ['start', 'participation'])),
          groupIds: optional(result('visitor-start', ['start', 'groupIds'])),
        }, ok('visitor-start')),
      list('visitor-running-list', exists(result('visitor-switch'))),
      phase('visitor-view', 'Record the visitor round', {
        list: result('visitor-running-list'), started: result('visitor-switch'), ideas: result('visitor-site-previews', ['ideas']),
        baselinePreviews: optional(result('visitor-check', ['previews'])),
      }, exists(result('visitor-running-list'))),
    ],
    always: [
      action('visitor-record', 'Record the round and its reading', actionId, {
        phase: literal('visitor_record'), address,
        endsAtMs: optional(result('visitor-switch', ['endsAtMs'])), startRefusal: optional(result('visitor-plan', ['reason'])),
        keepRequested: optional(result('visitor-decision', ['keep', 'versionId'])),
        stopRequested: optional(result('visitor-decision', ['stop', 'allocationRevision'])),
        restored: optional(result('visitor-restore')),
        reading: optional(reading()), keep: optional(result('visitor-keep')),
        planned: optional(result('visitor-plan', ['versions'])), reports: optional(result('visitor-build', ['reports'])),
        autoKeptVersionId: optional(reading(['autoKeptVersionId'])),
        release: optional(result('visitor-release')), view: optional(result('visitor-view')),
        round: { kind: 'iteration', field: 'position' }, previews: optional(result('visitor-previews')),
        question: optional(result('visitor-question', ['question'])),
      }),
    ],
  };
}

function visitorQuestionBlocks(): WorkflowBlock[] {
  const asking = (winner: boolean, next: boolean) => all(
    eq('visitor-question', 'askWinner', winner), eq('visitor-question', 'askNext', next));
  const withAnswer = (id: string, onlyWhen: WorkflowCondition, entries: [string, string][]):
    Extract<WorkflowBlock, { kind: 'wait' }> => ({
    kind: 'wait', id, name: 'Decide what to show', onlyWhen,
    waitEndsAtFrom: result('visitor-question', ['answerUntil']),
    input: [result('visitor-question', ['question'])],
    document: document('Decide what to keep or show. The reading itself does not change traffic.'),
    choices: entries.map(([id, label]) => ({ id, label })),
  });
  return [
    phase('visitor-question', 'Prepare one choice for the round', {
      winner: input('winner'), nextRound: input('nextRound'), endsAtMs: prior('visitor-switch', ['endsAtMs']),
      versions: prior('visitor-site-previews', ['versions']),
      baselineVersionId: prior('visitor-save', ['baselineVersionId']),
      favouredVersionId: optional(reading(['favouredVersionId'])),
      autoKeptVersionId: optional(reading(['autoKeptVersionId'])),
      revision: optional(reading(['revision'])),
      nextVersions: optional(result('visitor-previews', ['checkedVersions'])),
      nextResultOnMs: optional(result('visitor-plan', ['resultOnMs'])),
    }, equalsResult(reading(['state']), 'settled')),
    withAnswer('visitor-answer-next', asking(false, true), [['not_now', 'Not now'], ['show', 'Show them']]),
    {
      kind: 'wait', id: 'visitor-answer', name: 'Choose a version or go back',
      onlyWhen: eq('visitor-question', 'askWinner', true),
      waitEndsAtFrom: result('visitor-question', ['answerUntil']),
      input: [result('visitor-question', ['question']), result('visitor-question', ['eligibleVersions'])],
      document: document('Choose from the listed options. To keep a version, also select its shown version ID.'),
      result: { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['choice'],
        properties: { choice: { type: 'string', enum: ['go_back', 'keep', 'keep_and_show'] }, versionId: { type: 'string' } } } },
    },
    phase('visitor-decision', 'Read the issued choice', {
      question: { kind: 'object', fields: {
        askWinner: result('visitor-question', ['askWinner']), askNext: result('visitor-question', ['askNext']),
        eligibleVersions: result('visitor-question', ['eligibleVersions']),
      } },
      revision: optional(reading(['revision'])),
      split: optional(reading(['split'])),
      answer: optional(result('visitor-answer-next')),
      explicitAnswer: optional(result('visitor-answer')),
    }, any(exists(result('visitor-answer-next')), exists(result('visitor-answer')))),
    {
      ...action('visitor-keep', 'Keep the chosen version', DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
        { ...versionScope, ...pick('visitor-decision', 'keep', ['expectedRevision', 'versionId']) },
        exists(result('visitor-decision', ['keep']))),
      onFailure: { then: 'continue' },
    },
    {
      ...action('visitor-restore', 'Restore the previous visitor version', DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
        pick('visitor-decision', 'stop', ['serverId', 'environmentId', 'key', 'expectedRevision', 'allocationRevision']),
        exists(result('visitor-decision', ['stop']))),
      onFailure: { then: 'continue' },
    },
    phase('visitor-permission', 'Check whether the experiment can show the next versions', {
      nextRound: input('nextRound'), endsAtMs: prior('visitor-switch', ['endsAtMs']),
      planned: result('visitor-plan', ['ok']), checked: optional(result('visitor-previews', ['ok'])),
      askWinner: result('visitor-question', ['askWinner']), askNext: result('visitor-question', ['askNext']),
      revision: reading(['revision']), keep: optional(result('visitor-keep')),
      decision: optional(result('visitor-decision')),
    }, all(exists(reading(['revision'])), exists(result('visitor-question')), exists(result('visitor-plan', ['ok'])))),
  ];
}
