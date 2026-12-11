import { expect, it } from 'vitest';
import type { core } from '../zodRuntimePolicy.js';

import { listActionSpecs } from './actionSpecs.js';

// These pre-existing errorCode arms use the legacy completion path or carry
// domain outcomes (such as Memory duplicate choices). Require explicit
// settlement for new arms so a direct success wrapper cannot hide a refusal.
const legacyErrorCodeActions = new Set([
  'connectedServices.quota.reset',
  'mcp.servers.test',
  'mcp.found.list',
  'tools.call',
  'pet.delete',
  'execution.run.cancel_turn',
  ...'decision.save remember update search'.split(' ').map(suffix => `memory.${suffix}`),
  ...'list get set reset secret.status secret.bind secret.unbind'.split(' ').map(suffix => `plugins.settings.${suffix}`),
  ...'secret.delete'.split(' ').map(suffix => `plugins.settings.${suffix}`),
  ...'capturePage captureScreenshot captureSelectedElement captureNetworkSummary captureConsoleSummary clear'.split(' ').map(suffix => `browser.context.${suffix}`),
  ...'accessibility.snapshot accessibility.press device.boot device.powerOff app.launch app.terminate url.open'.split(' ').map(suffix => `devices.simulator.${suffix}`),
  ...'screenshot.capture appearance.set textSize.set location.set location.clear permission.set push.send'.split(' ').map(suffix => `devices.simulator.${suffix}`),
  ...'hardware.button rotation.set stream.snapshot'.split(' ').map(suffix => `devices.simulator.${suffix}`),
  ...'open list close restart'.split(' ').map(suffix => `machines.terminal.${suffix}`),
  ...'signIn.start signIn.cancel signIn.restart install uninstall install.list install.status'.split(' ').map(suffix => `machines.agents.${suffix}`),
  ...'install.cancel'.split(' ').map(suffix => `machines.agents.${suffix}`),
  ...'add remove verify get list page'.split(' ').map(suffix => `deployments.domains.${suffix}`),
  ...'create update telemetry.set controller.set delete get list'.split(' ').map(suffix => `deployments.environments.${suffix}`),
  ...'data.page data.size health.read health.current drift.read logs.read targets.link'.split(' ').map(suffix => `deployments.${suffix}`),
  ...'targets.unlink deploy rollback cancel promote teardown receipts.get'.split(' ').map(suffix => `deployments.${suffix}`),
  ...'receipts.observe receipts.list observation.get bindings.set'.split(' ').map(suffix => `deployments.${suffix}`),
  ...'worker.copy.inspect setup.set context.update organization.update visibility.set workspace.update services.pin'.split(' ').map(suffix => `projects.${suffix}`),
  ...'workspace.forget'.split(' ').map(suffix => `projects.${suffix}`),
  ...'rollback checkpoint restore handoff.prepare_target_result.get transcript.get terminalComposer.clear pendingInput.interruptAndRun'.split(' ').map(suffix => `session.${suffix}`),
  ...'listFiles listRoots browseDirectory'.split(' ').map(suffix => `daemon.filesystem.${suffix}`),
  ...'candidates.list candidate.delete link.ensure follow unfollow backgroundFollow.set status.get'.split(' ').map(suffix => `sessions.external.${suffix}`),
  ...'transcript.page transcript.readAfter takeover'.split(' ').map(suffix => `sessions.external.${suffix}`),
]);

type CodeField = 'code' | 'errorCode';

function hasCodedFailureArm(schema: core.$ZodType, codeField: CodeField): boolean {
  const definition = (schema as core.$ZodTypes)._zod.def;
  switch (definition.type) {
    case 'union':
      return definition.options.some(option => hasCodedFailureArm(option, codeField));
    case 'intersection':
      return hasCodedFailureArm(definition.left, codeField) || hasCodedFailureArm(definition.right, codeField);
    case 'pipe':
      return hasCodedFailureArm(definition.out, codeField);
    case 'lazy':
      return hasCodedFailureArm(definition.getter(), codeField);
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'optional':
    case 'nullable':
      return hasCodedFailureArm(definition.innerType, codeField);
    case 'object': {
      const ok = (definition.shape.ok as core.$ZodTypes | undefined)?._zod.def;
      return ok?.type === 'literal' && ok.values.includes(false) && codeField in definition.shape;
    }
    default:
      return false;
  }
}

it('declares terminal settlement for coded Action refusals', () => {
  const codeFields = ['code', 'errorCode'] as const;
  const undeclared = listActionSpecs().flatMap(spec => {
    const schema = spec.outputSchema;
    if (!schema) return [];
    return codeFields.filter(codeField =>
      hasCodedFailureArm(schema, codeField)
      && !(codeField === 'errorCode' && legacyErrorCodeActions.has(spec.id))
      && !spec.outputFailures?.some(branch => branch.discriminant === 'ok' && branch.value === false && branch.codeField === codeField),
    ).map(codeField => `${spec.id} (${codeField})`);
  });
  expect(undeclared).toEqual([]);
});
