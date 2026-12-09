import chalk from 'chalk';

import { listActionSpecsForCatalogSurface, serializeActionSpec } from '@happier-dev/protocol/actions/actionCatalog';

import { wantsJson, printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { isActionEnabled } from '@/settings/actionsSettings';
import type { StoredCredentials } from '@/persistence';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';

export async function cmdSessionActionsList(
  argv: string[],
  deps?: Readonly<{ readCredentialsFn?: () => Promise<StoredCredentials | null> }>,
): Promise<void> {
  const json = wantsJson(argv);
  const credentials = deps?.readCredentialsFn ? await deps.readCredentialsFn() : null;
  await ensureCliActionPolicySettings(credentials);
  const availableSpecs = listActionSpecsForCatalogSurface({
    surface: 'cli',
    isActionEnabled: (id) => isActionEnabled(id, { surface: 'cli', placement: null }),
  });
  if (json) {
    const actionSpecs = availableSpecs.map((spec) => serializeActionSpec(spec));
    await printJsonEnvelope({ ok: true, kind: 'session_actions_list', data: { actionSpecs } });
    return;
  }

  console.log(chalk.green('✓'), 'actions listed');
  for (const spec of availableSpecs) {
    console.log(`- ${spec.id}: ${spec.title}`);
  }
}
