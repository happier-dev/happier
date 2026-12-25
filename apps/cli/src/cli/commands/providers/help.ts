import { printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { CustomProviderCredentialStyleV1Schema } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';

export const PROVIDERS_HELP = `happier providers

Manage model-provider connections.

  happier providers list [--available] [--json]
  happier providers show <connection-id> [--machine <machine-id>] [--json]
  happier providers add <qualified-contribution-key> [--name <name>] [--candidate-id <id>] [--saved-secret-id <id>] [--json]
  happier providers add --custom --name <name> --protocol <protocol> --base-url <url> --catalog manual|probe
    Add --credential-style <style> if the endpoint takes a key.
    Styles are ${CustomProviderCredentialStyleV1Schema.options.join(', ')}.
    Custom header styles require --credential-header <name>.
    Use --saved-secret-id <id>, or enter the key at the hidden prompt. Press Enter to bind it later.
  happier providers edit <connection-id> (--name <name>|--automatic-name)
  happier providers edit <connection-id> --advanced-json <custom-template-file>
    Add a credential transport to a keyless custom connection, then use bind-secret or replace-secret.
  happier providers edit <connection-id> --scope account|machine --endpoint-template <id> (--base-url <url>|--clear-endpoint)
  happier providers enable|disable <connection-id> [--machine <machine-id>]
    disable turns the connection off everywhere; with --machine only on that computer.
    A connection with a public address is on or off for all computers together, so --machine is refused there.
  happier providers bind-secret <connection-id> --scope account|machine --saved-secret-id <id>
  happier providers unbind-secret|replace-secret <connection-id> --scope account|machine
    replace-secret reads the key at a hidden prompt.
  happier providers add-model <connection-id> --models <newline-separated-ids> [--reasoning-effort-levels <comma-separated-tiers>]
  happier providers remove-model <connection-id> --model <model-id>
  happier providers probe|test|models <connection-id> [--machine <machine-id>]
  happier providers load-model <connection-id> --model <model-id> [--machine <machine-id>]
  happier providers remove <connection-id>

Agent CLI setup moved to 'happier agents'.`;

export async function printProvidersHelp(json: boolean): Promise<void> {
  if (json) {
    await printJsonEnvelope({ ok: true, kind: 'providers_help', data: { help: PROVIDERS_HELP } });
    return;
  }
  console.log(PROVIDERS_HELP);
}

