import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { buildTriageTaskHandoverFactsV1 } from './handover.js';

/**
 * The editable request a handed-over Task opens with: what was asked, what came back, what the review left open and
 * where to read more. It says only what the Task and its review hold; a part nobody recorded is left out, never guessed.
 */
export function writeTriageTaskHandoverTextV1(
  text: PluginTranslate,
  facts: ReturnType<typeof buildTriageTaskHandoverFactsV1>,
): string {
  const { request } = facts;
  const earlier = 'earlierResult' in facts ? facts.earlierResult : undefined;
  const asked = [request.title, request.body].filter(Boolean).join('\n');
  const back = earlier === undefined
    ? text('plugins.triage.tasks.handover.nothingYet', 'Nothing yet.')
    : [earlier.report?.trim() || text('plugins.triage.tasks.handover.returned', 'A result, without a report.'),
      ...(earlier.branch === undefined ? [] : [text('plugins.triage.tasks.handover.branch', 'Branch: {branch}', { branch: earlier.branch })]),
      text('plugins.triage.tasks.handover.version', 'Returned version: {version}', { version: String(earlier.version) }),
      ...(earlier.sessionTitle === undefined ? [] : [
        text('plugins.triage.tasks.handover.session', 'Its Session: {session}', { session: earlier.sessionTitle }),
      ]),
      ...earlier.links.map(link => link.title === undefined ? link.url : `${link.title}: ${link.url}`),
    ].join('\n');
  const parts = [
    `${text('plugins.triage.tasks.handover.asked', 'What was asked')}:\n${asked}`,
    `${text('plugins.triage.tasks.handover.cameBack', 'What came back')}:\n${back}`,
  ];
  const findings = earlier !== undefined && 'openFindings' in earlier ? earlier.openFindings?.flatMap(({ finding, body }) =>
    finding?.title ?? (typeof body === 'string' && body.trim() !== '' ? body.trim() : [])) : undefined;
  if (findings !== undefined) {
    parts.push(`${text('plugins.triage.tasks.handover.open', 'Still open from the review')}:\n${findings.length === 0
      ? text('plugins.triage.tasks.handover.nothingOpen', 'Nothing.')
      : findings.map(finding => `- ${finding}`).join('\n')}`);
  }
  return parts.join('\n\n');
}
