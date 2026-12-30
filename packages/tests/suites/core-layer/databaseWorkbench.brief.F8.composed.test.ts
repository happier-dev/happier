import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { selectDatabaseStatement } from '../../../plugins/database-workbench/src/insights/presentation';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { isRecord } from '@happier-dev/protocol/common/records';
import { ProjectDefinitionInspectInputSchema, ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { ProjectRepositoryObservationV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { SessionTranscriptGetResultSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { SessionInputHandoffInputV1Schema, SessionInputHandoffResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';
import { readSessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { SessionInputResultGetResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputResultV1';
import { SessionArchiveActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionPendingWithdrawResultV1Schema } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '../../../database-protocol/src/actionIdsDatabaseV1';
import {
    DatabaseFindingBaselineV1Schema,
    DatabaseFindingBriefBuildInputV1Schema,
    DatabaseFindingBriefBuildResultV1Schema,
    DatabaseFindingReadInputV1Schema,
    DatabaseFindingReadResultV1Schema,
    DatabaseFindingsListInputV1Schema,
    DatabaseFindingsListResultV1Schema,
} from '@happier-dev/plugin-sdk/database';
import {
    DatabaseOperationResultV1Schema,
    DatabaseStatsOperationInputV1Schema,
    DatabaseTargetsListInputV1Schema,
    DatabaseTargetsListResultV1Schema,
} from '@happier-dev/plugin-sdk/database';
import { DatabaseStatsReasonV1Schema } from '@happier-dev/plugin-sdk/database';
import { listPendingQueueV2DeliveryStatusesFromServer } from '../../../../apps/cli/src/api/session/pendingQueueV2Transport';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import type { ComposerPresentationAttachmentComposition } from '../../../../apps/ui/sources/components/sessions/presentation/sessionComposerPresentationTargets';
import type { ServerAccountScope } from '../../../../apps/ui/sources/sync/domains/scope/serverAccountScope';
import { startDatabaseWorkbenchInsightsFixture } from '../../src/testkit/databaseWorkbench';
import { FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { releaseFakeClaudeRuntimeContinuityTurn, waitForFakeClaudeRuntimeContinuityEffect } from '../../src/testkit/providers/fakeClaudeContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

type F8Fixture = Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>;

async function createF8Session(fixture: F8Fixture) {
  const launch = await fixture.createSessionFromArgv(fixture.machine, [
    '--machine-id', fixture.machine.target.machineId, '--agent', 'claude',
    '--permission-mode', 'read-only', '--approval-profile', 'null',
  ], 'f8-known-good-session');
  const created = isRecord(launch.data) && launch.data.created === true ? launch.data.session : null;
  if (!launch.ok || launch.kind !== 'session_create' || !isRecord(created) || typeof created.id !== 'string' || !created.id) {
    const code = isRecord(launch.error) && typeof launch.error.code === 'string' ? launch.error.code : launch.kind;
    throw new Error(`F8 enrolled CLI did not create its brief recipient (${code})`);
  }
  expect(await fixture.owner.readSessionMetadata(created.id)).toMatchObject({
    machineId: fixture.machine.target.machineId, permissionMode: 'read-only',
  });
  return { sessionId: created.id };
}

async function readF8UserMessages(fixture: F8Fixture, sessionId: string) {
  const arrival = await fixture.owner.execute('session.transcript.get', {
    sessionId, roles: ['user'], includeStructuredPayload: true });
  if (!arrival.ok) throw new Error(`Session transcript refused (${arrival.errorCode})`);
  const transcript = SessionTranscriptGetResultSchema.parse(arrival.result);
  if (!transcript.ok || 'projection' in transcript) throw new Error('Session semantic transcript unavailable');
  return transcript.items;
}

async function mountF8Composer(scope: ServerAccountScope, sessionId: string,
  catalog: ComposerPresentationAttachmentComposition['composerAttachmentsById']) {
  const [{ createExistingSessionComposerDocumentOwner }, { projectComposerDocumentSnapshot },
    { registerSessionComposerPresentationTarget }] = await Promise.all([
    import('../../../../apps/ui/sources/components/sessions/composer/existingSessionComposerDocumentOwner'),
    import('../../../../apps/ui/sources/components/sessions/composer/composerSnapshotProjection'),
    import('../../../../apps/ui/sources/components/sessions/presentation/sessionComposerPresentationTargets'),
  ]);
  const ref = { kind: 'session', sessionId } as const;
  const existingComposer = createExistingSessionComposerDocumentOwner({ scope, ref });
  const unmount = registerSessionComposerPresentationTarget({ serverId: scope.serverId, sessionId }, {
    readScope: () => scope,
    readAttachmentComposition: () => ({ composerAttachmentsById: catalog }),
    readRevision: () => existingComposer.read().revision,
    replace: text => existingComposer.replaceDocument({ ...existingComposer.read().document, text }),
    readSnapshot: () => projectComposerDocumentSnapshot({ owner: existingComposer,
      attachmentCatalog: { entriesById: catalog }, presentation: { layout: 'wrap', focused: false,
        editable: true, submittable: true, submitting: false, running: false } }),
    commitDocument: ({ expectedRevision, mutation }) => existingComposer.apply(expectedRevision, mutation),
    commitDocumentEmitsChange: true,
    createAttachmentInstanceId: randomUUID,
  });
  return { ref, existingComposer, unmount };
}

// The positive delivery is the G1 control. Setup/registration failures before
// that marker are prerequisites, never evidence for a negative behavior RED.
it('P4-F8-known-good-brief-delivery', async () => {
  const testDir = run.testDir('dbw-insights-f8');
  const releaseFile = join(testDir, 'release-active-turn');
  const claude = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [],
    logFullStdin: false, scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: releaseFile });
  const fixture = await startDatabaseWorkbenchInsightsFixture({ testDir, daemonEnv: {
    NODE_ENV: process.env.NODE_ENV, HAPPIER_CLAUDE_PATH: claude.executablePath,
  } });
  try {
    const session = await createF8Session(fixture);
    const sessionUserMessages = () => readF8UserMessages(fixture, session.sessionId);
    const target = (await fixture.connectDatabase(fixture.postgres.selectedDatabaseUrl, 'F8 selected')).target;
    const targetScope = fixture.scope;
    const targetsArrival = await fixture.executeDatabase(DATABASE_TARGETS_LIST_ACTION_ID_V1,
      DatabaseTargetsListInputV1Schema.parse({ scope: targetScope }));
    expect(targetsArrival.ok, JSON.stringify(targetsArrival)).toBe(true);
    if (!targetsArrival.ok) throw new Error(`F8 plugin target-list prerequisite refused (${targetsArrival.errorCode})`);
    expect(DatabaseTargetsListResultV1Schema.parse(targetsArrival.result).completeness.complete).toBe(true);
    console.info('P4-F8-Session-and-plugin-entry prerequisites passed', fixture.runtime);
    // Reuse the real Account-bound UI authoring recipe. Navigation is the
    // platform boundary; draft admission, persistence and editing stay real.
    const [{ connectUiActionClient }, { getActiveServerAccountScope }, { createFrontDoorActionExecute },
      { readNewSessionDraftProjectionFromRepository }, { createNewSessionComposerDocumentOwner },
      { composerAttachmentDraftToView }, { loadDaemonMergedProjectionCacheEntry }, { COMPOSER_HOST_PROJECTION_SECTIONS }] = await Promise.all([
      import('@happier-tests/ui-action-client'),
      import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope'),
      import('../../../../apps/ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor'),
      import('../../../../apps/ui/sources/components/sessions/composer/newSessionDraftRepositoryAdapter'),
      import('../../../../apps/ui/sources/components/sessions/composer/newSessionComposerDocumentOwner'),
      import('../../../../apps/ui/sources/components/sessions/composer/composerScopeAdapters'),
      import('../../../../apps/ui/sources/agents/backendCatalog/loadDaemonMergedProjectionInputs'),
      import('../../../../apps/ui/sources/sync/domains/plugins/ui/projectionSections'),
    ]);
    const ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: fixture.owner.uiCredentials });
    try {
      await waitFor(() => ui.isAccountReady(), { context: 'F8 UI Account is ready' });
      const scope = getActiveServerAccountScope();
      if (!scope) throw new Error('F8 UI Account scope unavailable');
      let navigatedDraftId: string | undefined;
      const execute = createFrontDoorActionExecute(undefined, { sessionAuthoringPresentation: {
        navigateToNewSession: destination => { navigatedDraftId = destination.draftId; },
      } });
      const context = { surface: 'ui', authority: 'present_user', serverId: ui.serverId,
        expectedAccountId: scope.accountId, actionCaller: { kind: 'host' } } as const;
      const placement = { kind: 'exactTarget', serverId: ui.serverId,
        machineId: fixture.machine.target.machineId, directory: fixture.machine.workspaceDir } as const;
      const control = await execute('session.authoring.open', { seed: { prompt: 'F8 ordinary editable authoring control', placement } }, context);
      expect(control).toMatchObject({ ok: true, result: { kind: 'opened', destination: 'newSession' } });
      if (!navigatedDraftId) throw new Error('F8 ordinary authoring control did not navigate');
      expect(readNewSessionDraftProjectionFromRepository({ scope, draftId: navigatedDraftId })?.draft.input)
        .toBe('F8 ordinary editable authoring control');
      expect(createNewSessionComposerDocumentOwner({ scope,
        ref: { kind: 'newSession', instanceId: navigatedDraftId } }).read().document.text)
        .toBe('F8 ordinary editable authoring control');
      const projection = await loadDaemonMergedProjectionCacheEntry({
        machineId: fixture.machine.target.machineId, serverId: ui.serverId, sections: COMPOSER_HOST_PROJECTION_SECTIONS });
      if (projection?.kind !== 'ready') throw new Error(`F8 fixture daemon attachment projection unavailable (${projection?.kind ?? 'absent'})`);
      const catalog = projection.inputs.pluginUiProjection.composerAttachmentsById;
      let sessionsBefore = await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"');
      let deliveredBefore = await sessionUserMessages();
      async function authorTask(taskInput: unknown, idempotencyKey: string) {
        const arrival = await fixture.executeDatabase(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
          { task: taskInput });
        expect(arrival.ok, JSON.stringify(arrival)).toBe(true);
        if (!arrival.ok) throw new Error(`Task brief build refused (${arrival.errorCode})`);
        const task = DatabaseFindingBriefBuildResultV1Schema.parse(arrival.result);
        if (!task.ok) throw new Error(`Task brief unavailable (${task.code})`);
        const authored = await execute(ActionIdSchema.parse('session.input.handoff'), SessionInputHandoffInputV1Schema.parse({
          v: 1, sessionChoice: { kind: 'new' }, delivery: 'compose', newSession: { kind: 'new', seed: { placement } },
          input: { text: task.brief.text, forgeEvidence: task.brief.evidence }, idempotencyKey,
        }), context);
        if (!authored.ok) throw new Error(`Task authoring refused (${authored.errorCode})`);
        const opened = SessionInputHandoffResultV1Schema.parse(authored.result);
        expect(opened, JSON.stringify(opened)).toMatchObject({ kind: 'authoringResult', result: { kind: 'opened', destination: 'newSession' } });
        if (opened.kind !== 'authoringResult' || opened.result.kind !== 'opened') throw new Error('Task did not open an editable New draft');
        const taskComposer = createNewSessionComposerDocumentOwner({ scope,
          ref: { kind: 'newSession', instanceId: opened.result.draftId } });
        const beforeEdit = taskComposer.read();
        expect(beforeEdit.document.text).toBe(task.brief.text);
        const taskDraft = readNewSessionDraftProjectionFromRepository({ scope, draftId: opened.result.draftId })?.draft;
        for (const evidence of task.brief.evidence.items) {
          expect(JSON.stringify(taskDraft?.composerAttachmentSeeds ?? [])).toContain(JSON.stringify(evidence.text).slice(1, -1));
        }
        taskComposer.apply(beforeEdit.revision, { text: `${beforeEdit.document.text}\nF8_TASK_PERSON_REVIEW`, references: [],
          attachments: beforeEdit.document.composerAttachments.map(attachment =>
            composerAttachmentDraftToView(attachment, { entriesById: catalog })) });
        expect(createNewSessionComposerDocumentOwner({ scope,
          ref: { kind: 'newSession', instanceId: opened.result.draftId } }).read().document.text).toContain('F8_TASK_PERSON_REVIEW');
        expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"')).toBe(sessionsBefore);
        expect(await sessionUserMessages()).toEqual(deliveredBefore);
        return task;
      }

      // Detect the fixture's real declarations through the public Project owner;
      // telemetry setup is scoped to the worktree and requires no database target.
      await writeFile(join(fixture.machine.workspaceDir, 'package.json'), JSON.stringify({
        name: 'dbw-f8-telemetry-app', engines: { node: '>=22' },
        dependencies: { next: '*' }, scripts: { start: 'next start --port 3000' },
      }));
      const inspectedArrival = await fixture.owner.execute('projects.inspect', ProjectDefinitionInspectInputSchema.parse({
        workspace: targetScope.workspace, read: { kind: 'applications' },
      }), { presentUserConfirmation: { actionId: 'projects.inspect' } });
      if (!inspectedArrival.ok) throw new Error(`Telemetry stack inspection refused (${inspectedArrival.errorCode})`);
      const detection = ProjectDefinitionInspectOutputSchema.parse(inspectedArrival.result).detection;
      expect(detection.applications).toEqual(expect.arrayContaining([expect.objectContaining({
        framework: 'next', runtime: { name: 'node', version: '>=22' },
      })]));
      const repositoryObservation = ProjectRepositoryObservationV1Schema.parse({ observedAtMs: detection.observedAtMs,
        coverage: detection.coverage, rootFiles: detection.rootFiles,
        applications: detection.applications?.map(({ file, framework, runtime }) => ({ file, framework, runtime })),
      });
      const telemetry = await authorTask({ kind: 'add_telemetry', scope: targetScope,
        sourceScope: fixture.machine.target, repositoryObservation }, 'dbw-f8-add-telemetry-review');
      const telemetryTasks = telemetry.brief.evidence.items
        .filter(item => item.source.kind === 'databaseFinding')
        .map(item => JSON.parse(item.text).task);
      expect(telemetryTasks).toContainEqual({ kind: 'add_telemetry', scope: targetScope,
        sourceScope: fixture.machine.target, repositoryObservation });
      expect(JSON.stringify(telemetry.brief).includes(fixture.postgres.selectedDatabaseUrl)).toBe(false);
      const secret = 'F8_PRIVATE_LITERAL_MUST_NOT_REACH_SESSION';
      // Findings list repeatedly slow statements. Record the same native query twice.
      const workload = `SELECT sum(id), pg_sleep(0.15) FROM dbw_f8_workload WHERE private_value = '${secret}';`;
      await fixture.postgres.sql('dbw_selected', `CREATE TABLE dbw_f8_workload (id integer, private_value text);
        INSERT INTO dbw_f8_workload VALUES (1, '${secret}');
        ${workload}
        ${workload}`);
      const request = { kind: 'stats.read', group: 'statements',
        selection: { page: { rows: 80 }, order: 'totalTime' } } as const;
      const statsArrival = await fixture.executeDatabase(DATABASE_STATS_READ_ACTION_ID_V1,
        DatabaseStatsOperationInputV1Schema.parse({ operation: 'stats.read', target, request }));
      expect(statsArrival.ok, JSON.stringify(statsArrival)).toBe(true);
      if (!statsArrival.ok) throw new Error(`F8 native stats prerequisite refused (${statsArrival.errorCode})`);
      const stats = DatabaseOperationResultV1Schema.parse(statsArrival.result);
      expect(stats).toMatchObject({ ok: true, operation: 'stats.read',
        observation: { status: 'available', group: 'statements', scope: { database: 'dbw_selected' } } });
      if (!stats.ok || stats.operation !== 'stats.read' || stats.observation.status !== 'available'
        || stats.observation.group !== 'statements') throw new Error('F8 native stats prerequisite unavailable');
      expect(stats.observation.data.some(row => row.shape?.includes('dbw_f8_workload') && /sum/iu.test(row.shape))).toBe(true);
      // This diagnoses native setup before the positive finding/delivery path;
      // the full F8 G1 still requires actual brief delivery and verification.
      console.info('P4-F8-native-stats prerequisite passed', fixture.runtime);
      const listedArrival = await fixture.executeDatabase(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
        DatabaseFindingsListInputV1Schema.parse({ target, request }));
      expect(listedArrival.ok, JSON.stringify(listedArrival)).toBe(true);
      if (!listedArrival.ok) throw new Error(`Finding list refused (${listedArrival.errorCode})`);
      const listed = DatabaseFindingsListResultV1Schema.parse(listedArrival.result);
      if (!listed.ok) throw new Error(`Finding list unavailable (${listed.code})`);
      expect(listed.findings.length).toBeGreaterThan(0);
      expect(JSON.stringify(listed)).not.toContain(secret);

      // Select the real workload through source-owned detail, not a synthetic
      // finding or a direct call to the brief builder.
      let selected: { input: ReturnType<typeof DatabaseFindingReadInputV1Schema.parse>; statement: string;
        baseline: ReturnType<typeof DatabaseFindingBaselineV1Schema.parse> } | undefined;
      for (const entry of listed.findings) {
        const input = DatabaseFindingReadInputV1Schema.parse({ target, request, recordKey: entry.recordKey });
        const arrival = await fixture.executeDatabase(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, input);
        if (!arrival.ok) throw new Error(`Finding detail refused (${arrival.errorCode})`);
        const detail = DatabaseFindingReadResultV1Schema.parse(arrival.result);
        if (!detail.ok) throw new Error(`Finding detail unavailable (${detail.code})`);
        expect(JSON.stringify(detail)).not.toContain(secret);
        if (!detail.finding.normalizedShape?.includes('dbw_f8_workload') || !/sum/iu.test(detail.finding.normalizedShape)) continue;
        expect(entry.reason).toBe('slow');
        selected = { input, statement: detail.finding.normalizedShape, baseline: DatabaseFindingBaselineV1Schema.parse({ ...listed.observation,
          summary: entry.summary, basis: detail.finding.verification.basis }) };
        break;
      }
      expect(selected, 'The live workload must produce a selectable finding').toBeDefined();
      if (!selected) throw new Error('Live workload finding missing');
      const builtArrival = await fixture.executeDatabase(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
        DatabaseFindingBriefBuildInputV1Schema.parse({ ...selected.input, baseline: selected.baseline }));
      if (!builtArrival.ok) throw new Error(`Brief build refused (${builtArrival.errorCode})`);
      const built = DatabaseFindingBriefBuildResultV1Schema.parse(builtArrival.result);
      if (!built.ok) throw new Error(`Brief build unavailable (${built.code})`);
      expect(built.brief.text.length).toBeGreaterThan(0);
      expect(JSON.stringify(built.brief)).not.toContain(secret);
      expect(JSON.stringify(built.brief).includes(fixture.postgres.selectedDatabaseUrl), 'The brief must omit the target URL').toBe(false);
      expect(JSON.stringify(built.brief.evidence)).toContain(selected.baseline.evidenceIdentity);
      expect(built.brief.evidence.items.map(item => item.text).join('\n')).toContain(JSON.stringify(selected.baseline.summary));

      const editedText = `${built.brief.text}\n\nF8_EDITED_REQUEST: explain the measured cause before changing anything.`;
      const input = SessionInputHandoffInputV1Schema.parse({ v: 1,
        sessionChoice: { kind: 'existing', session: session.sessionId }, delivery: 'send',
        input: { text: editedText, forgeEvidence: built.brief.evidence }, idempotencyKey: 'dbw-f8-one-brief' });
      async function send(request = input) {
        const arrival = await fixture.owner.execute(ActionIdSchema.parse('session.input.handoff'), request);
        if (!arrival.ok) throw new Error(`Shared handoff refused (${arrival.errorCode})`);
        return SessionInputHandoffResultV1Schema.parse(arrival.result);
      }
      const delivered = await send();
      expect(delivered, JSON.stringify(delivered)).toMatchObject({
        kind: 'sendResult', session: { serverId: fixture.serverId, sessionId: session.sessionId },
        result: { status: 'accepted' } });
      if (delivered.kind !== 'sendResult' || !('status' in delivered.result) || delivered.result.status !== 'accepted') {
        throw new Error('F8 edited Send did not return an accepted Pending identity');
      }
      const { localId } = delivered.result;

      async function deliveredMessages() {
        return (await sessionUserMessages()).filter(item => item.text?.includes('F8_EDITED_REQUEST'));
      }
      try {
        await waitFor(async () => {
          const messages = await deliveredMessages();
          expect(messages.length, 'Duplicate edited Sends').toBeLessThanOrEqual(1);
          return messages.length === 1;
        }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
          context: 'The shared host delivers the edited live brief to the selected Session', failFast: true });
      } catch (error) {
        const inputOutcome = fixture.owner.execute('session.input.result.get', { sessionId: session.sessionId, localId })
          .then(arrival => {
            if (!arrival.ok) return arrival.errorCode;
            const exact = SessionInputResultGetResultV1Schema.safeParse(arrival.result);
            if (!exact.success) return 'invalid_result';
            if (!exact.data.ok) return exact.data.code;
            return 'result' in exact.data ? exact.data.result.kind : 'unexpected_projection';
          }, () => 'result_lookup_failed');
        const pendingStatus = runWithServerHttpBaseUrl(fixture.server.baseUrl, () =>
          listPendingQueueV2DeliveryStatusesFromServer({
            token: fixture.owner.credentials.token, sessionId: session.sessionId, includeDiscarded: true,
          })).then(entries => {
            const entry = entries?.find(item => item.localId === localId);
            return entry ? { delivery: entry.deliveryStatus, requestedAction: entry.requestedAction?.kind }
              : 'no_pending_entry';
          }, () => 'pending_lookup_failed');
        const [outcome, pending] = await Promise.all([inputOutcome, pendingStatus]);
        console.info('P4-F8-edited-input-at-transcript-failure', { localId, outcome, pending });
        throw error;
      }
      async function verifyTarget() {
        const verified = await fixture.executeDatabase(DATABASE_STATS_READ_ACTION_ID_V1,
          DatabaseStatsOperationInputV1Schema.parse({ operation: 'stats.read', target, request }));
        if (!verified.ok) throw new Error(`Verification refused (${verified.errorCode})`);
        expect(DatabaseOperationResultV1Schema.parse(verified.result)).toMatchObject({ ok: true, operation: 'stats.read',
          observation: { status: 'available', scope: { database: 'dbw_selected' } } });
      }
      await verifyTarget();
      console.info('P4-F8-known-good-brief-delivery passed', fixture.runtime);

      // A configured Start has one content owner. Reject a second authored
      // initial input before native creation can start either copy.
      const updatedAtMs = Date.now();
      const spawn = SessionSpawnNewActionInputV2Schema.parse({ executionTarget: fixture.machine.target,
        directory: { kind: 'path', path: fixture.machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'read-only', approvalProfileId: null,
        configuration: { mode: { value: null, updatedAtMs }, model: { value: null, updatedAtMs, selectionSource: 'explicit' },
          permissionIntent: { value: 'read-only', updatedAtMs }, options: {} },
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      });
      const configured = { v: 1, sessionChoice: { kind: 'configured' }, delivery: 'configured',
        defaults: { destination: { kind: 'new', seed: {}, spawn }, delivery: 'send' },
        input: { text: 'F8_CONFIGURED_SINGLE_INPUT', forgeEvidence: built.brief.evidence },
        idempotencyKey: 'dbw-f8-configured-once' } as const;
      const sessionsBeforeInvalid = await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"');
      // Deliberately cross the real Action input boundary without local parse:
      // the executor must reject this second content field, not strip it here.
      const duplicateInput = await fixture.owner.execute(ActionIdSchema.parse('session.input.handoff'), {
        ...configured, defaults: { ...configured.defaults, destination: { ...configured.defaults.destination,
          spawn: { ...spawn, initialInput: { text: 'F8_DUPLICATE_MUST_NOT_START' } } } },
      });
      expect(duplicateInput).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"')).toBe(sessionsBeforeInvalid);
      const configuredArrival = await fixture.owner.execute(ActionIdSchema.parse('session.input.handoff'),
        SessionInputHandoffInputV1Schema.parse(configured));
      if (!configuredArrival.ok) throw new Error(`Configured New refused (${configuredArrival.errorCode})`);
      const configuredResult = SessionInputHandoffResultV1Schema.parse(configuredArrival.result);
      expect(configuredResult).toMatchObject({ kind: 'sendResult', result: { status: 'accepted' } });
      if (configuredResult.kind !== 'sendResult') throw new Error('Configured Start did not return native send settlement');
      expect(await fixture.owner.readSessionMetadata(configuredResult.session.sessionId))
        .toMatchObject({ machineId: fixture.machine.target.machineId, path: fixture.machine.workspaceDir });
      await waitFor(async () => {
        const arrival = await fixture.owner.execute('session.transcript.get', {
          sessionId: configuredResult.session.sessionId, roles: ['user'] });
        if (!arrival.ok) throw new Error(`Configured Session transcript refused (${arrival.errorCode})`);
        const transcript = SessionTranscriptGetResultSchema.parse(arrival.result);
        if (!transcript.ok || 'projection' in transcript) throw new Error('Configured Session semantic transcript unavailable');
        const inputs = transcript.items.filter(item => item.text?.includes('F8_CONFIGURED_SINGLE_INPUT'));
        expect(transcript.items.some(item => item.text?.includes('F8_DUPLICATE_MUST_NOT_START'))).toBe(false);
        return inputs.length === 1;
      }, { context: 'Configured Start delivers exactly the one handoff input' });

      // Configured Start above creates a Session deliberately. Subsequent
      // preview assertions compare with that current baseline.
      sessionsBefore = await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"');
      deliveredBefore = await sessionUserMessages();
      navigatedDraftId = undefined;
      const previewText = `${built.brief.text}\n\nF8_NEW_PREVIEW_ONLY`;
      const preview = await execute(ActionIdSchema.parse('session.input.handoff'), SessionInputHandoffInputV1Schema.parse({
        v: 1, sessionChoice: { kind: 'new' }, delivery: 'send',
        newSession: { kind: 'new', seed: { placement } },
        input: { text: previewText, forgeEvidence: built.brief.evidence }, idempotencyKey: 'dbw-f8-preview-only',
      }), context);
      expect(preview.ok, JSON.stringify(preview)).toBe(true);
      if (!preview.ok) throw new Error(`New brief authoring refused (${preview.errorCode})`);
      const openedPreview = SessionInputHandoffResultV1Schema.parse(preview.result);
      expect(openedPreview).toMatchObject({ kind: 'authoringResult', result: { kind: 'opened', destination: 'newSession' } });
      if (openedPreview.kind !== 'authoringResult' || openedPreview.result.kind !== 'opened') {
        throw new Error('Explicit New did not open the ordinary editable draft');
      }
      expect(navigatedDraftId).toBe(openedPreview.result.draftId);
      const composer = createNewSessionComposerDocumentOwner({ scope,
        ref: { kind: 'newSession', instanceId: openedPreview.result.draftId } });
      const snapshot = composer.read();
      expect(snapshot.document.text).toBe(previewText);
      const draft = readNewSessionDraftProjectionFromRepository({ scope, draftId: openedPreview.result.draftId })?.draft;
      expect(JSON.stringify(draft?.composerAttachmentSeeds ?? []), 'The ordinary draft must retain the descriptive brief seed')
        .toContain(selected.baseline.evidenceIdentity);
      expect(JSON.stringify(snapshot.document)).not.toContain(secret);
      composer.apply(snapshot.revision, { text: `${previewText}\nF8_PERSON_EDIT`, references: [],
        attachments: snapshot.document.composerAttachments.map(attachment =>
          composerAttachmentDraftToView(attachment, { entriesById: catalog })) });
      const persisted = createNewSessionComposerDocumentOwner({ scope,
        ref: { kind: 'newSession', instanceId: openedPreview.result.draftId } }).read().document;
      expect(persisted.text).toContain('F8_PERSON_EDIT');
      expect(JSON.stringify(readNewSessionDraftProjectionFromRepository({ scope,
        draftId: openedPreview.result.draftId })?.draft.composerAttachmentSeeds ?? [])).toContain(selected.baseline.evidenceIdentity);
      expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"')).toBe(sessionsBefore);
      expect(await sessionUserMessages()).toEqual(deliveredBefore);

      const { ref, existingComposer, unmount } = await mountF8Composer(scope, session.sessionId, catalog);
      try {
        const composerControl = await execute('composer.transaction.apply', { scope, ref,
          transaction: { expectedRevision: existingComposer.read().revision,
            operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'F8_COMPOSE_CONTROL\n' }] } }, context);
        expect(composerControl).toMatchObject({ ok: true, result: { status: 'applied' } });
        expect(existingComposer.read().document.text).toContain('F8_COMPOSE_CONTROL');
        const composed = await execute(ActionIdSchema.parse('session.input.handoff'), SessionInputHandoffInputV1Schema.parse({
          v: 1, sessionChoice: { kind: 'existing', session: session.sessionId }, delivery: 'compose',
          input: { text: 'F8_EXISTING_PREVIEW_ONLY', forgeEvidence: built.brief.evidence },
          idempotencyKey: 'dbw-f8-existing-compose',
        }), context);
        expect(composed.ok, JSON.stringify(composed)).toBe(true);
        if (!composed.ok) throw new Error(`Mounted brief compose refused (${composed.errorCode})`);
        expect(SessionInputHandoffResultV1Schema.parse(composed.result)).toMatchObject({
          kind: 'composed', destination: { kind: 'existing', session: { sessionId: session.sessionId } } });
        expect(existingComposer.read().document.text).toContain('F8_COMPOSE_CONTROL');
        expect(existingComposer.read().document.text).toContain('F8_EXISTING_PREVIEW_ONLY');
        expect(JSON.stringify(existingComposer.read().document.composerAttachments)).toContain(selected.baseline.evidenceIdentity);
        expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"')).toBe(sessionsBefore);
        expect(await sessionUserMessages()).toEqual(deliveredBefore);

        // A local target without setup support uses the same editable task
        // path. Preparing it must leave native configuration and the running
        // server untouched; the typed diagnosis comes from the real read.
        const setupTarget = (await fixture.connectDatabase(fixture.postgres.noExtensionDatabaseUrl, 'F8 setup')).target;
        const setupDiagnostics = `SELECT
          pg_postmaster_start_time()::text, current_setting('shared_preload_libraries'),
          (SELECT coalesce(json_agg(setting ORDER BY seqno)::text, '[]') FROM pg_file_settings
            WHERE name = 'shared_preload_libraries'),
          (SELECT count(*) FROM pg_extension WHERE extname = 'pg_stat_statements')`;
        const setupBefore = await fixture.postgres.sql('dbw_no_extension', setupDiagnostics);
        const missingArrival = await fixture.executeDatabase(DATABASE_STATS_READ_ACTION_ID_V1,
          DatabaseStatsOperationInputV1Schema.parse({ operation: 'stats.read', target: setupTarget, request }));
        if (!missingArrival.ok) throw new Error(`Setup diagnosis refused (${missingArrival.errorCode})`);
        const missing = DatabaseOperationResultV1Schema.parse(missingArrival.result);
        if (!missing.ok || missing.operation !== 'stats.read' || missing.observation.status !== 'unavailable') {
          throw new Error('The prerequisite-negative target must supply its typed setup diagnosis');
        }
        expect(missing.observation).toMatchObject({ group: 'statements',
          reason: DatabaseStatsReasonV1Schema.parse('extension_missing') });
        const task = await authorTask({ kind: 'enable_pg_stat_statements', target: setupTarget,
          sourceScope: fixture.machine.target, engineId: missing.observation.engineId,
          stats: { request, reason: missing.observation.reason } }, 'dbw-f8-pgss-new-review');
        expect(JSON.stringify(task.brief.evidence)).toContain(missing.observation.reason);
        expect(task.brief.evidence.items.map(item => item.text).join('\n')).toContain(JSON.stringify(setupTarget));
        expect(task.brief.text).toMatch(/review/iu);
        expect(task.brief.text).toMatch(/restart/iu);
        expect(JSON.stringify(task.brief).includes(fixture.postgres.noExtensionDatabaseUrl),
          'Setup guidance must preserve a structural target without its credential URL').toBe(false);
        const taskText = `${task.brief.text}\n\nF8_SETUP_REVIEW_ONLY`;
        const setupPreview = await execute(ActionIdSchema.parse('session.input.handoff'), SessionInputHandoffInputV1Schema.parse({
          v: 1, sessionChoice: { kind: 'existing', session: session.sessionId }, delivery: 'compose',
          input: { text: taskText, forgeEvidence: task.brief.evidence }, idempotencyKey: 'dbw-f8-setup-review',
        }), context);
        expect(setupPreview.ok, JSON.stringify(setupPreview)).toBe(true);
        if (!setupPreview.ok) throw new Error(`Setup task preview refused (${setupPreview.errorCode})`);
        expect(SessionInputHandoffResultV1Schema.parse(setupPreview.result)).toMatchObject({ kind: 'composed' });
        const taskSnapshot = existingComposer.read();
        expect(taskSnapshot.document.text).toContain(taskText);
        expect(JSON.stringify(taskSnapshot.document.composerAttachments)).toContain(missing.observation.reason);
        existingComposer.apply(taskSnapshot.revision, {
          text: `${taskSnapshot.document.text}\nF8_SETUP_PERSON_EDIT`, references: [],
          attachments: taskSnapshot.document.composerAttachments.map(attachment =>
            composerAttachmentDraftToView(attachment, { entriesById: catalog })),
        });
        expect(existingComposer.read().document.text).toContain('F8_SETUP_PERSON_EDIT');
        expect(await fixture.postgres.sql('dbw_no_extension', setupDiagnostics)).toBe(setupBefore);
        expect(await fixture.postgres.sql('happier', 'SELECT count(*) FROM "Session"')).toBe(sessionsBefore);
        expect(await sessionUserMessages()).toEqual(deliveredBefore);
      } finally {
        unmount();
      }
      // Current verification is allowed to advance. The selected before numbers
      // must remain the inline baseline supplied by this person intent.
      await fixture.postgres.sql('dbw_selected', workload);
      const rebuiltArrival = await fixture.executeDatabase(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
        DatabaseFindingBriefBuildInputV1Schema.parse({ ...selected.input, baseline: selected.baseline }));
      if (!rebuiltArrival.ok) throw new Error(`Brief rebuild refused (${rebuiltArrival.errorCode})`);
      const rebuilt = DatabaseFindingBriefBuildResultV1Schema.parse(rebuiltArrival.result);
      if (!rebuilt.ok) throw new Error(`Brief rebuild unavailable (${rebuilt.code})`);
      expect(rebuilt.brief.evidence.items.map(item => item.text).join('\n')).toContain(JSON.stringify(selected.baseline.summary));

      // Only after the positive control: repeat the same person intent through
      // Pending and confirm one actual user input, not merely an accepted flag.
      const replay = await send();
      if (replay.kind === 'sendResult' && replay.result.status === 'rejected') {
        throw new Error(`F8 Pending retry refused (${replay.result.code})`);
      }
      expect(replay).toMatchObject({ kind: 'sendResult', result: { status: 'alreadyAccepted', localId } });
      const messages = await deliveredMessages();
      expect(messages).toHaveLength(1);
      const { raw } = messages[0]!;
      const evidence = readSessionInputForgeEvidenceV1(isRecord(raw) ? raw.meta : undefined);
      expect(evidence?.items.map(item => JSON.parse(item.text))).toContainEqual(expect.objectContaining({
        currentDetail: expect.objectContaining({ normalizedShape: selected.statement }),
      }));
      expect(JSON.stringify(messages)).not.toContain(secret);
      expect(JSON.stringify(messages).includes(fixture.postgres.selectedDatabaseUrl), 'The Session must omit the target URL').toBe(false);

      // Verification reaches the same engine after delivery, with the safe inline
      // baseline still held by the caller rather than a daemon sample registry.
      await verifyTarget();

      const pendingStatuses = () => runWithServerHttpBaseUrl(fixture.server.baseUrl, () =>
        listPendingQueueV2DeliveryStatusesFromServer({
          token: fixture.owner.credentials.token, sessionId: session.sessionId,
        }));
      async function queueBrief(marker: string) {
        const request = { ...input, idempotencyKey: `dbw-f8-${marker}`,
          input: { ...input.input, text: `${input.input.text}\n${marker}` } };
        const sent = await send(request);
        if (sent.kind !== 'sendResult' || sent.result.status !== 'accepted') {
          throw new Error(`F8 ${marker} did not accept the exact brief into Pending`);
        }
        const { localId } = sent.result;
        return { localId, request };
      }

      const hold = 'DAEMON_RUNTIME_CONTINUITY_HOLD_F8';
      const activeTurn = await fixture.owner.execute('session.message.send', {
        sessionId: session.sessionId, message: hold, reply: 'none',
      });
      expect(activeTurn).toMatchObject({ ok: true, result: { status: 'accepted' } });
      try {
        await waitForFakeClaudeRuntimeContinuityEffect({ logPath: claude.logPath, promptMarker: hold });
        const busy = await queueBrief('F8_BUSY_BRIEF');
        expect((await pendingStatuses()).find(row => row.localId === busy.localId))
          .toMatchObject({ requestedAction: { kind: 'enqueue' }, deliveryStatus: { status: 'queued' } });
        expect((await sessionUserMessages()).some(item => item.text?.includes('F8_BUSY_BRIEF'))).toBe(false);
      } finally {
        await releaseFakeClaudeRuntimeContinuityTurn(releaseFile);
      }
      await waitFor(async () => (await sessionUserMessages()).filter(item => item.text?.includes('F8_BUSY_BRIEF')).length === 1,
        { context: 'The busy brief reaches the same Session once after the turn ends', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
      console.info('P4-F8-busy-brief passed');

      await fixture.machine.daemon.stop();
      await waitFor(() => ui.isMachineActive(fixture.machine.target.machineId) === false,
        { context: 'Home projects the selected Machine offline' });
      const offline = await queueBrief('F8_OFFLINE_BRIEF');
      const offlineStatus = (await pendingStatuses()).find(row => row.localId === offline.localId)?.deliveryStatus;
      // It waits for the computer to come back; the person can still take it back.
      expect(offlineStatus, JSON.stringify(offlineStatus)).toMatchObject({ status: 'queued' });
      expect((await sessionUserMessages()).some(item => item.text?.includes('F8_OFFLINE_BRIEF'))).toBe(false);
      console.info('P4-F8-offline-custody passed');
      expect(await send(offline.request)).toMatchObject({
        kind: 'sendResult', result: { status: 'alreadyAccepted', localId: offline.localId },
      });
      async function withdraw(localId: string) {
        const arrival = await fixture.owner.executeAsPerson('session.pending.withdraw', { sessionId: session.sessionId, localId });
        if (!arrival.ok) throw new Error(`Pending withdrawal refused (${arrival.errorCode})`);
        return SessionPendingWithdrawResultV1Schema.parse(arrival.result);
      }
      expect(await withdraw(offline.localId)).toEqual({ outcome: 'removed' });
      expect(await withdraw(randomUUID())).toEqual({ outcome: 'delivery_unknown' });
      expect((await pendingStatuses()).some(row => row.localId === offline.localId)).toBe(false);
      await fixture.machine.restart();
      expect((await sessionUserMessages()).some(item => item.text?.includes('F8_OFFLINE_BRIEF'))).toBe(false);
      console.info('P4-F8-offline-withdraw passed');

      const archive = await fixture.owner.execute('session.archive', { sessionId: session.sessionId });
      if (!archive.ok) throw new Error(`F8 archive setup refused (${archive.errorCode})`);
      expect(SessionArchiveActionResultV1Schema.parse(archive.result))
        .toMatchObject({ success: true, sessionId: session.sessionId });
      const readRecipient = () => fetchSessionV2(fixture.server.baseUrl, fixture.owner.credentials.token, session.sessionId);
      expect((await readRecipient()).archivedAt).toEqual(expect.any(Number));
      await queueBrief('F8_REOPENED_BRIEF');
      await waitFor(async () => (await sessionUserMessages()).filter(item => item.text?.includes('F8_REOPENED_BRIEF')).length === 1,
        { context: 'A personal Send reopens its archived Session and delivers the brief once', timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS });
      expect((await readRecipient()).archivedAt).toBeNull();
    } finally {
      await ui.close();
    }
  } finally {
    await fixture.stop();
  }
}, 2_400_000);

it('P4-F8 composes a selected statement finding when Side Chat cannot claim the route', async () => {
  const testDir = run.testDir('dbw-f8-ready-session');
  const claude = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false,
    scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: join(testDir, 'release-active-turn') });
  const fixture = await startDatabaseWorkbenchInsightsFixture({ testDir, daemonEnv: {
    NODE_ENV: process.env.NODE_ENV, HAPPIER_CLAUDE_PATH: claude.executablePath,
  } });
  try {
    const { sessionId } = await createF8Session(fixture);
    const target = (await fixture.connectDatabase(fixture.postgres.selectedDatabaseUrl, 'F8 ready Session')).target;
    await fixture.postgres.sql('dbw_selected', `CREATE TABLE dbw_f8_recipient (id integer);
      INSERT INTO dbw_f8_recipient VALUES (1);
      SELECT sum(id) FROM dbw_f8_recipient;`);
    const request = { kind: 'stats.read', group: 'statements', selection: { page: { rows: 80 }, order: 'totalTime' } } as const;
    const arrival = await fixture.executeDatabase(DATABASE_STATS_READ_ACTION_ID_V1, { operation: 'stats.read', target, request });
    if (!arrival.ok) throw new Error(`F8 statement list refused (${arrival.errorCode})`);
    const stats = DatabaseOperationResultV1Schema.parse(arrival.result);
    if (!stats.ok || stats.operation !== 'stats.read' || stats.observation.status !== 'available'
      || stats.observation.group !== 'statements') throw new Error('F8 statements unavailable');
    const selected = stats.observation.data.find(row => row.shape?.includes('dbw_f8_recipient') && /^select\b/iu.test(row.shape));
    if (!selected) throw new Error('F8 did not observe the selected statement');
    const build = await fixture.executeDatabase(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
      { target, request: selectDatabaseStatement(request, selected.key), recordKey: selected.key });
    if (!build.ok) throw new Error(`F8 finding brief refused (${build.errorCode})`);
    const built = DatabaseFindingBriefBuildResultV1Schema.parse(build.result);
    if (!built.ok) throw new Error(`F8 finding brief unavailable (${built.code})`);
    const { connectUiActionClient } = await import('@happier-tests/ui-action-client');
    const ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: fixture.owner.uiCredentials });
    try {
      await waitFor(() => ui.isAccountReady(), { context: 'F8 picker UI Account is ready' });
      const [{ captureActiveServerAccountScopeLifetime }, { createSessionSelectionPageReader },
        { createSideChatPresentation }, { registerSideChatActionOwner }, { claimSideChatCurrentUiRoute },
        { loadDaemonMergedProjectionCacheEntry }, { COMPOSER_HOST_PROJECTION_SECTIONS },
        { composerAttachmentDraftToView }, { createDatabaseBriefHandoffControl }] = await Promise.all([
        import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope'),
        import('../../../../apps/ui/sources/components/sessions/selection/readSessionSelectionPage'),
        import('../../../../apps/ui/sources/components/sessions/sideChat/sideChatPresentation'),
        import('../../../../apps/ui/sources/components/sessions/sideChat/sideChatActionOwner'),
        import('../../../../apps/ui/sources/components/appShell/currentUiContext/sideChatCurrentUiRoute'),
        import('../../../../apps/ui/sources/agents/backendCatalog/loadDaemonMergedProjectionInputs'),
        import('../../../../apps/ui/sources/sync/domains/plugins/ui/projectionSections'),
        import('../../../../apps/ui/sources/components/sessions/composer/composerScopeAdapters'),
        import('../../../plugins/database-workbench/src/insights/findingBrief'),
      ]);
      const { sync } = await import('../../../../apps/ui/sources/sync/sync');
      const lifetime = captureActiveServerAccountScopeLifetime();
      if (!lifetime) throw new Error('F8 recipient Account scope unavailable');
      const { scope } = lifetime;
      const signal = new AbortController().signal;
      const page = await createSessionSelectionPageReader(scope, { workspace: 'any' }).read(null, signal);
      const recipient = page.rows.find(row => row.address.sessionId === sessionId);
      if (!recipient) throw new Error('F8 enrolled Session is missing from the writable picker');
      const catalog = await loadDaemonMergedProjectionCacheEntry({
        machineId: fixture.machine.target.machineId, serverId: scope.serverId, sections: COMPOSER_HOST_PROJECTION_SECTIONS,
      });
      if (catalog?.kind !== 'ready') throw new Error(`F8 Composer projection unavailable (${catalog?.kind ?? 'absent'})`);
      const entriesById = catalog.inputs.pluginUiProjection.composerAttachmentsById;
      const before = await readF8UserMessages(fixture, sessionId);
      await sync.patchSessionMetadataWithRetry(sessionId, metadata => ({ ...metadata,
        sideChatUiRouteV1: { rendererId: 'original-f8-renderer' },
      }), { accountLifetime: lifetime });
      const presentation = createSideChatPresentation(scope.serverId, true);
      let composer: Awaited<ReturnType<typeof mountF8Composer>> | undefined;
      const unregister = registerSideChatActionOwner({ lifetime, presentation, isWindowPresented: () => true,
        open: async (address, recordRef, isCurrent) => {
          const result = await presentation.openExisting(address, recordRef, {
            isCurrent: isCurrent ?? lifetime.isCurrent,
            resolve: async ({ serverId, sessionId }) => (await sync.ensureSessionVisibleForMessageRoute(sessionId,
              { serverId, forceRefresh: true })).kind === 'available' ? null : 'session_unavailable',
            claim: (target, recordPin) => claimSideChatCurrentUiRoute({ ...target, accountId: scope.accountId,
              ...(recordPin ? { recordPin } : {}) }),
          });
          // Substitute the renderer mount. The selected Session, route claim, draft and transport are real.
          if (presentation.read().some(chat => chat.address.sessionId === address.sessionId)) {
            composer = await mountF8Composer(scope, address.sessionId, entriesById);
          }
          return result;
        }, close: presentation.close,
      });
      try {
        const { brief } = built;
        const control = createDatabaseBriefHandoffControl(() => brief, { idempotencyKey: randomUUID,
          handoff: { v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [recipient.address] } },
            delivery: 'compose' },
        });
        const prepared = await control.controller.prepare({ signal });
        if (!prepared) throw new Error('F8 Workbench could not prepare the selected statement');
        const result = await ui.execute(ActionIdSchema.parse('session.input.handoff'), prepared.input, {
          surface: 'ui', authority: 'present_user', serverId: ui.serverId, expectedAccountId: scope.accountId,
          actionCaller: { kind: 'host' },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'composed',
          destination: { kind: 'existing', session: recipient.address } } });
        if (!composer) throw new Error('F8 did not mount the selected Session Composer');
        const { document, revision } = composer.existingComposer.read();
        expect(document.text).toBe(brief.text);
        expect(document.composerAttachments.map(item => readSessionInputForgeEvidenceAttachmentV1(item.value))).toContainEqual(brief.evidence);
        expect(await fixture.owner.readSessionMetadata(sessionId)).toMatchObject({
          sideChatUiRouteV1: { rendererId: 'original-f8-renderer' },
        });
        const text = `${document.text}\n\nF8_READY_SESSION_EDITOR_REVIEW`;
        composer.existingComposer.apply(revision, { text, references: [],
          attachments: document.composerAttachments.map(item => composerAttachmentDraftToView(item, { entriesById })),
        });
        const edited = composer.existingComposer.read().document;
        expect(edited.text).toBe(text);
        expect(edited.composerAttachments.map(item => readSessionInputForgeEvidenceAttachmentV1(item.value))).toContainEqual(brief.evidence);
        expect(await readF8UserMessages(fixture, sessionId)).toEqual(before);
      } finally {
        composer?.unmount();
        unregister();
      }
    } finally {
      await ui.close();
    }
  } finally {
    await fixture.stop();
  }
}, 1_200_000);

it('P4-F8-composes-selected-index-advice-from-the-displayed-estimates', async () => {
  const testDir = run.testDir('dbw-index-advice-f8');
  const claude = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false,
    scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: join(testDir, 'release-active-turn') });
  const fixture = await startDatabaseWorkbenchInsightsFixture({ testDir, daemonEnv: {
    NODE_ENV: process.env.NODE_ENV, HAPPIER_CLAUDE_PATH: claude.executablePath,
  } });
  try {
    const { sessionId } = await createF8Session(fixture);
    const target = (await fixture.connectDatabase(fixture.postgres.selectedDatabaseUrl, 'F8 index advice')).target;
    await fixture.postgres.sql('dbw_selected', `CREATE TABLE dbw_f8_advice (id integer);
      INSERT INTO dbw_f8_advice VALUES (1);
      SELECT * FROM public.dbw_f8_advice WHERE id = 1;`);
    const stats = await fixture.executeDatabase(DATABASE_STATS_READ_ACTION_ID_V1, {
      operation: 'stats.read', target, request: { kind: 'stats.read', group: 'statements',
        selection: { page: { rows: 80 }, order: 'totalTime' } },
    });
    if (!stats.ok) throw new Error(`F8 index advice stats refused (${stats.errorCode})`);
    const result = DatabaseOperationResultV1Schema.parse(stats.result);
    if (!result.ok || result.operation !== 'stats.read' || result.observation.status !== 'available'
      || result.observation.group !== 'statements') throw new Error('F8 index advice stats unavailable');
    const { observation } = result;
    const statement = observation.data.find(row => /^select\b/iu.test(row.shape ?? '') && row.shape?.includes('dbw_f8_advice'));
    if (!statement) throw new Error('F8 did not observe the selected query');

    // The disposable stock server provides the selected statement and scope.
    // Supply the rendered HypoPG estimates at the evidence boundary.
    const request = { kind: 'stats.read', group: 'indexAdvice', selection: { statementKey: statement.key } } as const;
    const indexAdvice = { v: 1, engineId: 'postgresql', group: 'indexAdvice', status: 'available',
      scope: observation.scope, observedAtMs: observation.observedAtMs, intervalBasis: observation.intervalBasis,
      coverage: { status: 'complete' }, completeness: { complete: true },
      data: [{ relation: { schema: 'public', name: 'dbw_f8_advice' }, column: 'id', baselineCost: 1440, candidateCost: 390 }],
    } as const;
    const [{ connectUiActionClient }, { getActiveServerAccountScope }, { createFrontDoorActionExecute },
      { loadDaemonMergedProjectionCacheEntry }, { COMPOSER_HOST_PROJECTION_SECTIONS }] = await Promise.all([
      import('@happier-tests/ui-action-client'),
      import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope'),
      import('../../../../apps/ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor'),
      import('../../../../apps/ui/sources/agents/backendCatalog/loadDaemonMergedProjectionInputs'),
      import('../../../../apps/ui/sources/sync/domains/plugins/ui/projectionSections'),
    ]);
    const ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: fixture.owner.uiCredentials });
    try {
      await waitFor(() => ui.isAccountReady(), { context: 'F8 advice UI Account is ready' });
      const scope = getActiveServerAccountScope();
      if (!scope) throw new Error('F8 advice UI Account scope unavailable');
      const projection = await loadDaemonMergedProjectionCacheEntry({
        machineId: fixture.machine.target.machineId, serverId: ui.serverId, sections: COMPOSER_HOST_PROJECTION_SECTIONS });
      if (projection?.kind !== 'ready') throw new Error(`F8 advice attachment projection unavailable (${projection?.kind ?? 'absent'})`);
      const { existingComposer, unmount } = await mountF8Composer(scope, sessionId,
        projection.inputs.pluginUiProjection.composerAttachmentsById);
      try {
        const before = await readF8UserMessages(fixture, sessionId);
        // A preview still works when the selected database refuses new connections.
        await fixture.postgres.sql('happier', 'ALTER DATABASE dbw_selected ALLOW_CONNECTIONS false');
        try {
          const arrival = await fixture.executeDatabase(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, { target, request, indexAdvice });
          if (!arrival.ok) throw new Error(`Selected index advice brief refused (${arrival.errorCode})`);
          const advice = DatabaseFindingBriefBuildResultV1Schema.parse(arrival.result);
          if (!advice.ok) throw new Error(`Selected index advice brief unavailable (${advice.code})`);
          expect(advice.brief.evidence.items.map(item => JSON.parse(item.text))).toContainEqual(
            expect.objectContaining({ currentDetail: indexAdvice,
              verification: { action: DATABASE_STATS_READ_ACTION_ID_V1, input: { operation: 'stats.read', target, request } } }));
          const execute = createFrontDoorActionExecute();
          const authored = await execute(ActionIdSchema.parse('session.input.handoff'), SessionInputHandoffInputV1Schema.parse({
            v: 1, sessionChoice: { kind: 'existing', session: sessionId }, delivery: 'compose',
            input: { text: advice.brief.text, forgeEvidence: advice.brief.evidence }, idempotencyKey: 'dbw-f8-index-advice',
          }), { surface: 'ui', authority: 'present_user', serverId: ui.serverId,
            expectedAccountId: scope.accountId, actionCaller: { kind: 'host' } });
          expect(authored, JSON.stringify(authored)).toMatchObject({ ok: true, result: { kind: 'composed',
            destination: { kind: 'existing', session: { sessionId } } } });
          const { document } = existingComposer.read();
          expect(document.text).toContain(advice.brief.text);
          expect(document.composerAttachments.map(attachment => readSessionInputForgeEvidenceAttachmentV1(attachment.value)))
            .toContainEqual(advice.brief.evidence);
          expect(await readF8UserMessages(fixture, sessionId)).toEqual(before);
        } finally {
          await fixture.postgres.sql('happier', 'ALTER DATABASE dbw_selected ALLOW_CONNECTIONS true');
        }
      } finally {
        unmount();
      }
    } finally {
      await ui.close();
    }
  } finally {
    await fixture.stop();
  }
}, 1_200_000);
