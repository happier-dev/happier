import * as React from 'react';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useBotNewWorkEnabled } from '@/hooks/server/useFeatureDecision';
import { t } from '@/text';

import type { DirectoryRow } from './StoreKindPage';

/**
 * A narrower card cuts a template's job mid-thought: two across on a page, one on a phone (lab session-orchestration G1).
 */
export const STORE_TEMPLATE_CARD_MIN_WIDTH = 300;

/**
 * Template cards (lab session-orchestration G1): the mark beside the name, what it does on two lines from the card's
 * edge, then its facts and its one verb at the foot. Every Bot section and every From Happier shelf of templates
 * draws these.
 */
export function useStoreTemplateCardAnatomy(kind: DirectoryRowKind): CollectionAnatomy<DirectoryRow> {
  const botNewWorkEnabled = useBotNewWorkEnabled(kind === 'bot');
  const showMakeOwn = kind !== 'bot' || botNewWorkEnabled;
  return React.useMemo(() => {
    const base = buildCapabilityCollectionAnatomy<DirectoryRow>({
      title: (row) => row.title,
      description: (row) => row.description,
      mark: (row) => row.mark,
      facts: (row) => row.facts ?? {},
      accessibilityLabel: (row) => row.title,
      testID: (row) => `store.kind.${kind}.row.${row.key}`,
    });
    return {
      ...base,
      card: {
        ...base.card,
        markBesideTitle: true,
        ...(showMakeOwn ? { footer: {
          render: (row: DirectoryRow) => {
            const label = row.addLabel ?? t('botTemplateRecipient.makeOwn');
            return (
              <RoundButton
                testID={`store.kind.${kind}.row.${row.key}.make`}
                size="small"
                display="secondary"
                title={label}
                accessibilityLabel={`${label}: ${row.title}`}
                onPress={row.add ?? row.open}
              />
            );
          },
          heightAtNormalText: HAPPIER_PAGE_METRICS.smallControlHeightPx,
        } } : {}),
      },
    };
  }, [kind, showMakeOwn]);
}

type DirectoryRowKind = 'bot' | 'workflow' | 'crew';
