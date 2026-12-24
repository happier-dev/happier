import { Button, EmptyState, Item, ItemGroup, Stack } from '@happier-dev/plugin-ui';

import type { DesignBlockV1, DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import { designLibraryBlockDetail, designLibraryCategories } from '../designLibraryCategories.js';
import { designComponentCover } from './designCatalog.js';
import { DesignWorkCoverView } from './DesignSpecimenCards.js';
import { say } from '../designText.js';

export function ProjectDesignComponents({ blocks, modes, onOpen }: Readonly<{
  blocks: readonly DesignBlockV1[];
  modes: readonly DesignTokenModeV1[];
  onOpen(): void;
}>) {
  const categories = designLibraryCategories(blocks);
  return (
    <ItemGroup
      title={say('plugins.design.ui.componentLibrary', 'Component library')}
      testID="design.project.components"
      action={<Button title={say('plugins.design.ui.openComponentLibraryInStudio', 'Open component library in Studio')} size="small" variant="secondary" onPress={onOpen} />}
    >
      {blocks.length === 0 ? <EmptyState layout="line" title={say('plugins.design.ui.noComponentsYet', 'No components yet')} /> : (
        <Stack gap="small">
          {[...categories].map(([category, entries]) => (
            <ItemGroup key={category} title={category} surface="none">
              {entries.map((block) => (
                <Item
                  key={block.id}
                  title={block.title}
                  subtitle={designLibraryBlockDetail(block.revision, block.parameters?.length ?? 0)}
                  icon={(
                    <DesignWorkCoverView
                      cover={designComponentCover(block.id, block.layerTree, modes, 2)}
                      aspect={2}
                      size="mini"
                      testID={`design.project.components.${block.id}.cover`}
                    />
                  )}
                />
              ))}
            </ItemGroup>
          ))}
        </Stack>
      )}
    </ItemGroup>
  );
}
