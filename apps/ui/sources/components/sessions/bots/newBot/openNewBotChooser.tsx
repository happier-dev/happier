import * as React from 'react';

import { Modal } from '@/modal';
import { t, usePreferredLanguage } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Opens New bot (lab session-orchestration N1): a large card, edge to edge, no title band (its title stays the
 * accessible name); a phone gets it as a full-screen page. The body loads only when opened.
 */
export function openNewBotChooser(
  Bridge: React.ComponentType<Readonly<{ children: React.ReactNode }>>,
): void {
  fireAndForget(
    Promise.all([
      import('./NewBotChooser'), import('./ownWordsBot'), import('@/components/store/BundledBotTemplateSection'),
    ]).then(([{ NewBotChooser }, { createOwnWordsMatcher }, { useBundledBotTemplates }]) => {
      Modal.show({
        component: function NewBotChooserModal(props) {
          const templates = useBundledBotTemplates('');
          const language = usePreferredLanguage();
          const matchOwnWords = React.useMemo(() => createOwnWordsMatcher(templates, language), [templates, language]);
          return (
            <Bridge><NewBotChooser {...props} matchOwnWords={matchOwnWords} /></Bridge>
          );
        },
        chrome: {
          kind: 'card',
          header: 'none',
          title: t('bots.new'),
          material: 'solid',
          phonePresentation: 'fullscreen',
          scrollHost: 'body',
          bodyScroll: 'none',
          testID: 'new-bot-chooser',
          dimensions: { size: 'lg', maxHeightRatio: 0.82 },
        },
        closeOnBackdrop: true,
      });
    }),
    { tag: 'NewBot.chooser' },
  );
}
