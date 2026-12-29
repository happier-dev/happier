import chalk from 'chalk';
import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { BROWSER_VIEWPORT_PRESETS, BrowserViewportPresetIdV1Schema } from '@happier-dev/protocol/browser/input/v1';
import { reviewReviewersForEngineIdsV1, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';

import type { StoredCredentials } from '@/persistence';

import { parseWorkflowActionCliInput } from '@/cli/actions/workflowActionInput';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { invalidCommandArguments } from '@/cli/commands/shared/argvFlags';
import { SESSION_HELP_LINES } from '../shared/sessionCommandUsage';
import { createSessionCommandExecutor } from '../shared/createSessionCommandExecutor';
import { normalizeSessionStartActionResults } from '../shared/sessionStartActionResults';
import { throwCliActionFailure, projectCliActionFailure } from '../shared/normalizeActionExecuteResult';
import { cmd, fail } from '@happier-dev/cli-common/output';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const QA_VALUE_FLAGS = ['--app', '--testers', '--target-size'] as const;

function splitCsv(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

/**
 * Retained workflow (plan §10.2): the Session selector, the `--engines` list and
 * the `--base-branch`/`--base-commit` shorthand are workflow options; every
 * `review.start` field goes through the shared compiled field parser and the
 * Action's own schema.
 */
export async function cmdSessionReviewStart(
  argv: string[],
  deps: Readonly<{ readCredentialsFn: () => Promise<StoredCredentials | null> }>,
): Promise<void> {
  const usage = `Usage: ${SESSION_HELP_LINES.reviewStart}`;
  const args = parseWorkflowActionCliInput(argv, {
    actionId: 'review.start',
    usage,
    startIndex: 2,
    maxPositionals: 1,
    workflowValueFlags: ['--engines', '--engine', '--base-branch', '--base-commit', ...QA_VALUE_FLAGS],
    workflowBooleanFlags: ['--qa'],
    workflowOwnedFields: ['sessionId', 'reviewers', 'base'],
  });
  const json = wantsJson(argv);
  const [idOrPrefix = ''] = args.positionals;
  if (!idOrPrefix.trim()) throw invalidCommandArguments(usage, 'Missing Session.');

  const qa = args.hasWorkflowFlag('--qa');
  if (!qa && QA_VALUE_FLAGS.some(flag => args.hasWorkflowFlag(flag))) {
    throw invalidCommandArguments(usage, 'Use --qa with --app, --testers, or --target-size.');
  }
  const engineIds = splitCsv(args.readWorkflowValue('--engines') ?? args.readWorkflowValue('--engine'));
  if (!qa && engineIds.length === 0 && !args.supplies('reviewers')) {
    throw invalidCommandArguments(usage, 'Provide --engines or reviewers in --input-json.');
  }
  if (!args.supplies('instructions')) throw invalidCommandArguments(usage, 'Missing --instructions.');
  const baseCommit = args.readWorkflowValue('--base-commit');
  const baseBranch = args.readWorkflowValue('--base-branch');
  const base = baseCommit
    ? { kind: 'commit', baseCommit }
    : baseBranch
      ? { kind: 'branch', baseBranch }
      : undefined;
  let reviewFields: Readonly<Record<string, unknown>> = engineIds.length > 0
    ? { reviewers: reviewReviewersForEngineIdsV1(engineIds) }
    : {};
  if (qa) {
    if (engineIds.length > 0) throw invalidCommandArguments(usage, 'Use --testers with --qa.');
    const testersJson = args.readWorkflowValue('--testers');
    let reviewers = args.readSuppliedField('reviewers');
    if (testersJson !== null) {
      try {
        reviewers = JSON.parse(testersJson);
      } catch {
        throw invalidCommandArguments(usage, '--testers expects JSON.');
      }
    }
    const size = BrowserViewportPresetIdV1Schema.safeParse(args.readWorkflowValue('--target-size'));
    if (!size.success) throw invalidCommandArguments(usage, `Provide --target-size (${BrowserViewportPresetIdV1Schema.options.join(', ')}).`);
    const { width, height } = BROWSER_VIEWPORT_PRESETS[size.data];
    const url = args.readWorkflowValue('--app');
    reviewFields = {
      ...(testersJson !== null ? { reviewers } : {}),
      steps: [{ kind: 'try', reviewers, instructions: args.readSuppliedField('instructions'), tryIt: {
        ...(url === null ? {} : { app: { url } }),
        targets: [{ targetId: size.data, kind: 'browser', viewport: { width, height } }],
      } }],
    };
  }
  const composed = args.compose({
    ...reviewFields,
    ...(base ? { base } : {}),
  });
  if (!composed.ok) throw invalidCommandArguments(usage, composed.message);

  const credentials = await deps.readCredentialsFn();
  if (!credentials) {
    if (json) {
      await printJsonEnvelope({ ok: false, kind: 'session_review_start', error: { code: 'not_authenticated' } });
      return;
    }
    console.error(fail(`Not signed in. Run ${cmd(`${readCliToolName()} auth login`)} first.`));
    process.exit(1);
  }

  const executor = createSessionCommandExecutor({ credentials });
  const sessionTarget = await executor.resolveSessionTarget(idOrPrefix);
  if (!sessionTarget.ok) {
    const failure = projectCliActionFailure({ errorCode: sessionTarget.code,
      ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}) });
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: 'session_review_start',
        error: failure,
      });
      return;
    }
    throw new Error(failure.message ?? failure.code);
  }
  const { sessionId } = sessionTarget;

  // compose already validated this input with review.start's canonical schema.
  const reviewed = composed.input as ReviewStartInput;
  // The request itself names the Session: an Agent's shell sends only the input. A `target` already names its own place.
  const input: ReviewStartInput = reviewed.target ? reviewed : { ...reviewed, sessionId };
  const started = await executor.execute('review.start', input, {
    defaultSessionId: sessionId,
  });
  const receipt = readReviewStartActionResultV1(started, input);
  const normalized = normalizeSessionStartActionResults(
    receipt.kind === 'native' && receipt.startRefusal ? receipt.startRefusal : started,
  );

  if (!normalized.ok) {
    const failure = projectCliActionFailure(normalized, undefined, { reviewStart: true });
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: 'session_review_start',
        error: failure,
      });
      return;
    }
    const diagnosticLine = [
      ...(failure.failureCause ? [`Phase: ${failure.failureCause.phase}; cause: ${failure.failureCause.errorCode}`] : []),
      ...(failure.requestId ? [`requestId: ${failure.requestId}`] : []),
    ].join('; ');
    const message = `${failure.message ?? failure.code}${diagnosticLine ? `\n${diagnosticLine}` : ''}`;
    console.error(fail(message));
    process.exit(1);
  }

  if (receipt.kind === 'outcome_unknown') {
    throwCliActionFailure({ ok: false, errorCode: 'action_outcome_unknown',
      error: 'Review start outcome is unknown. Inspect the existing Review before starting again.' });
  }
  const data = { sessionId,
    ...(receipt.kind === 'workflow' ? { workflow: receipt.workflow } : { results: normalized.results }),
    ...(receipt.reviewRound ? { reviewRound: receipt.reviewRound } : {}),
  };

  const printSetupNotice = async () => {
    // An API token calls only the Actions it was given.
    if (credentials.credentialProvenance === 'api_token') return;
    await (await import('@/cli/actions/projectSetupApprovalNotice')).printRunProjectSetupApprovalNotice(
      (actionId, request) => executor.execute(actionId, request, { defaultSessionId: sessionId }), sessionId);
  };
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'session_review_start',
      data,
    });
    await printSetupNotice();
    return;
  }

  console.log(chalk.green('✓'), 'review started');
  await writeJsonStdout(data, { pretty: true });
  await printSetupNotice();
}
