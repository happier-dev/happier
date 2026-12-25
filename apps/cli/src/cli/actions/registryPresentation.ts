import { createOutputBuilder, type OutputBuilder } from '@happier-dev/cli-common/output';
import type { RegistryItemSummaryV1, RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries/registryActionsV1';

import { marketplaceSourceFailureMessage } from '@/plugins/store/marketplace/sourceFailureMessage';

import type { ActionCliPresentation } from './commandPresentation';
import { terminalText } from './createCliActionApprovalPresenter';

const itemHeading = (item: RegistryItemSummaryV1) =>
  terminalText(`${item.title}${item.version ? ` ${item.version}` : ''} (${item.itemId})${item.flags?.deprecated ? ' · deprecated' : ''}`);

function writeSource(output: OutputBuilder, source: RegistrySourceDescriptorV1): void {
  output.line(terminalText(`${source.title} (${source.id}) · ${source.enabled ? 'on' : 'off'}`));
  output.line(terminalText(`  ${'url' in source ? source.url : `Part of ${source.packageContent.pluginId}`}`));
}

/** Store listings and their sources, for every command that browses them. */
export const REGISTRY_CLI_PRESENTATION: ActionCliPresentation = {
  presentSuccess(payload, { json, command, input }) {
    if (json) return false;
    const output = createOutputBuilder();
    switch (command.actionId) {
      case 'registries.items.list': {
        const { data } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].safeParse(payload);
        if (!data) return false;
        if (!data.pages.some(page => page.items.length > 0)) output.line('No matching items.');
        for (const page of data.pages) {
          for (const item of page.items) {
            output.line(itemHeading(item));
            output.line(terminalText(`  From ${item.sourceId}${item.publisher ? ` · by ${item.publisher.name}` : ''}`));
            if (item.description) output.line(terminalText(`  ${item.description}`));
          }
          if (page.status.state !== 'ok') output.line(terminalText(marketplaceSourceFailureMessage(page.status, page.sourceId)));
          if (page.nextCursor) output.line(terminalText(`More from ${page.sourceId}: add --source ${page.sourceId} --cursor ${page.nextCursor}`));
        }
        break;
      }
      case 'registries.items.read': {
        const { data } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].safeParse(payload);
        if (!data) return false;
        const { summary } = data.item;
        output.line(itemHeading(summary));
        if (summary.description) output.line(terminalText(summary.description));
        output.definitionList([
          { label: 'Source', value: summary.sourceId },
          { label: 'Publisher', value: summary.publisher?.name },
          { label: 'License', value: summary.license },
          { label: 'Package', value: summary.pluginListing?.packageName },
          { label: 'Adds', value: summary.pluginListing?.contributions.map(({ family, count }) => `${family} (${count})`).join(', ') },
          { label: 'Website', value: summary.links?.website },
          { label: 'Repository', value: summary.links?.repository },
        ].flatMap(({ label, value }) => value ? [{ label, value: terminalText(value) }] : []));
        break;
      }
      case 'registries.sources.list': {
        const { data } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].safeParse(payload);
        if (!data) return false;
        if (data.sources.length === 0) output.line('No sources.');
        for (const source of data.sources) writeSource(output, source);
        break;
      }
      case 'registries.sources.create': {
        const { data } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.create'].safeParse(payload);
        if (!data) return false;
        output.line(data.existing ? 'This source was already added:' : 'Added:');
        writeSource(output, data.source);
        break;
      }
      case 'registries.sources.update':
      case 'registries.sources.token.set': {
        const { data } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[command.actionId].safeParse(payload);
        if (!data) return false;
        writeSource(output, data.source);
        break;
      }
      case 'registries.sources.delete':
        output.line(terminalText(`Removed ${String(input.sourceId)}`));
        break;
      default: return false;
    }
    console.log(output.render());
    return true;
  },
};
