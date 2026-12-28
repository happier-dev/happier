import * as React from 'react';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

import type { DirectoryRow } from './StoreKindPage';

/**
 * Store › Bots cards (lab session-orchestration G1): the face beside the name, the job on two lines from the card's
 * edge, then what it needs and its one verb, Make my own, at the foot. Every Bot section's directory draws these.
 */
export function useStoreBotCardAnatomy(): CollectionAnatomy<DirectoryRow> {
  return React.useMemo(() => {
    const base = buildCapabilityCollectionAnatomy<DirectoryRow>({
      title: (row) => row.title,
      description: (row) => row.description,
      mark: (row) => row.mark,
      facts: (row) => row.facts ?? {},
      accessibilityLabel: (row) => row.title,
      testID: (row) => `store.kind.bot.row.${row.key}`,
    });
    return {
      ...base,
      card: {
        ...base.card,
        markBesideTitle: true,
        footer: {
          render: (row: DirectoryRow) => {
            const label = row.addLabel ?? t('botTemplateRecipient.makeOwn');
            return (
              <RoundButton
                testID={`store.kind.bot.row.${row.key}.make`}
                size="small"
                display="secondary"
                title={label}
                accessibilityLabel={`${label}: ${row.title}`}
                onPress={row.add ?? row.open}
              />
            );
          },
          heightAtNormalText: HAPPIER_PAGE_METRICS.smallControlHeightPx,
        },
      },
    };
  }, []);
}
