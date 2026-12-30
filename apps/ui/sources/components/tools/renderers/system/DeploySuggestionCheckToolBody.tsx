import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DeploySuggestionRecommendationV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';

import {
  DeploySuggestionCardTiles,
  deploySuggestionCardId,
  deploySuggestionCardIndex,
  useDeploySuggestionCards,
} from '@/components/projects/starters/auto/DeploySuggestionCards';
import type { TranscriptDeploySuggestionCheck } from '@/components/sessions/transcript/references/transcriptDeploySuggestionReference';
import { useOpenNewApp } from '@/components/projects/starters/newAppPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ToolSectionView } from '../../shell/presentation/ToolSectionView';

/** The card the person chose, with the catalog it was checked against: what Use this setup hands to the dialog. */
export type DeploySuggestionChoice = Readonly<{
  recommendation: DeploySuggestionRecommendationV1;
  catalog: TranscriptDeploySuggestionCheck['catalog'];
}>;

/**
 * A Session agent's checked suggestion in the transcript (deploy auto-mode U10, F7): the same cards the Describe your
 * app step shows (lab autoRecs), the recommended one chosen, and Use this setup, which opens Deploy an app with the
 * chosen card applied. The cards stay readable without the action (a host that can't open the dialog passes none).
 */
export const DeploySuggestionCheckToolBody = React.memo(
  function DeploySuggestionCheckToolBody(
    props: Readonly<{
      check: TranscriptDeploySuggestionCheck;
      serverId?: string;
      onUse: ((choice: DeploySuggestionChoice) => void) | null;
    }>,
  ) {
    const phone = useDeviceType() === 'phone';
    const { recommendations, catalog } = props.check;
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const cards = useDeploySuggestionCards(recommendations, catalog, binding, props.serverId);
    const [chosen, setChosen] = React.useState(() => deploySuggestionCardId(0));
    const recommendation =
      recommendations[deploySuggestionCardIndex(chosen) ?? -1] ?? null;
    const { onUse } = props;
    return (
      <ToolSectionView>
        <View testID="deploy-suggestion-check" style={styles.body}>
          <DeploySuggestionCardTiles
            testIdPrefix="deploy-suggestion-check.card"
            cards={cards}
            value={chosen}
            onChange={setChosen}
            phone={phone}
          />
          {onUse ? (
            <View style={styles.actions}>
              <RoundButton
                testID="deploy-suggestion-check.use"
                size="small"
                title={t('newApp.auto.useSetup')}
                disabled={recommendation === null}
                onPress={() => {
                  if (recommendation) onUse({ recommendation, catalog });
                }}
              />
            </View>
          ) : null}
        </View>
      </ToolSectionView>
    );
  },
);

/**
 * The transcript's check result with its Use this setup wired to Deploy an app: the dialog opens on Describe your app
 * with the chosen card applied and the person's own words from the check call (deploy auto-mode U10, F4; decision 5).
 * A call that carried none hands over none: the dialog asks the person, never the model's `whatToBuild`. The opener
 * lives in this leaf, so ordinary tool rows mount no dialog wiring.
 */
export function DeploySuggestionCheckResult(props: Readonly<{ check: TranscriptDeploySuggestionCheck; serverId?: string }>) {
  const openNewApp = useOpenNewApp();
  const { check, serverId } = props;
  const onUse = React.useCallback((choice: DeploySuggestionChoice) => {
    openNewApp(null, null, { serverId, startOn: 'describe', suggestion: {
      description: check.description ?? '',
      recommendation: choice.recommendation,
      catalog: choice.catalog,
    } });
  }, [check.description, openNewApp, serverId]);
  return <DeploySuggestionCheckToolBody check={check} serverId={serverId} onUse={onUse} />;
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s12 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
}));
