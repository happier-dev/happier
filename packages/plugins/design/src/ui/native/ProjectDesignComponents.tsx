import { Button, EmptyState, Icon, ItemGroup, Row, Stack, Text, usePluginTheme } from '@happier-dev/plugin-ui';

import type { DesignBlockV1, DesignTokenModeV1 } from '../../artifacts/designSystemV1.js';
import { designLibraryBlockDetail, designLibraryCategories } from '../designLibraryCategories.js';
import { designComponentCover } from './designCatalog.js';
import { DesignWorkCoverView } from './DesignSpecimenCards.js';
import { say } from '../designText.js';
import { ProjectDesignGroup } from './ProjectDesignGroup.js';

/** Two cards share a phone's row. */
const CARD_WIDTH = 166;
const CARD_GAP = 8;
const COVER_ASPECT = 1.6;

export function ProjectDesignComponents({ blocks, modes, onOpen }: Readonly<{
  blocks: readonly DesignBlockV1[];
  modes: readonly DesignTokenModeV1[];
  onOpen(): void;
}>) {
  const theme = usePluginTheme();
  const categories = designLibraryCategories(blocks);
  return (
    <ItemGroup
      surface="none"
      title={say('plugins.design.ui.componentLibrary', 'Component library')}
      description={say('plugins.design.ui.reusableCardsAndElements', 'Reusable cards and elements shared across every design and agent session in this Project.')}
      testID="design.project.components"
      action={<Button title={say('plugins.design.ui.openInStudio', 'Open in Studio')} size="small" variant="plain" icon={<Icon name="external" size="small" />} onPress={onOpen} />}
    >
      {blocks.length === 0 ? <EmptyState layout="line" title={say('plugins.design.ui.noComponentsYet', 'No components yet')} /> : (
        <Stack gap="medium">
          <Row gap="medium" align="flex-start" wrap>
            {[...categories].map(([category, entries]) => (
              <Stack key={category} style={{ width: entries.length * (CARD_WIDTH + CARD_GAP) - CARD_GAP, maxWidth: '100%' }}>
                <ProjectDesignGroup title={category} count={entries.length} open>
                  <Row wrap style={{ gap: CARD_GAP, rowGap: 16 }}>
                    {entries.map((block) => (
                      <Stack key={block.id} gap="xsmall" style={{ width: CARD_WIDTH }}>
                        <Stack style={{ aspectRatio: COVER_ASPECT, overflow: 'hidden', borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border }}>
                          <DesignWorkCoverView
                            cover={designComponentCover(block.id, block.layerTree, modes, COVER_ASPECT)}
                            aspect={COVER_ASPECT}
                            size="cover"
                            testID={`design.project.components.${block.id}.cover`}
                          />
                        </Stack>
                        <Stack gap="none">
                          <Text variant="body" emphasis="semiBold" numberOfLines={1} value={block.title} />
                          <Text variant="meta" tone="secondary" value={designLibraryBlockDetail(block.revision, block.parameters?.length ?? 0)} />
                        </Stack>
                      </Stack>
                    ))}
                  </Row>
                </ProjectDesignGroup>
              </Stack>
            ))}
          </Row>
          <Text variant="meta" tone="muted" value={say('plugins.design.ui.eachDesignShowsLibraryUpdates', 'Each design shows its own library updates in Studio and updates them there, one Undo each.')} />
        </Stack>
      )}
    </ItemGroup>
  );
}
