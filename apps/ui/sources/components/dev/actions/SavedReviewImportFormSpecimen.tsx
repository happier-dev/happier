import * as React from 'react';
import { REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';

import { createActionInputForm } from '@/components/plugins/actions/actionInputForm';
import { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';

/**
 * Import saved review's own fields (the released catalog spec's input hints) drawn by the one shared Action form,
 * so the confidential several-line document box is reachable on an Account with no Machine. The Machine stays
 * optional here because the page's Machine gate is not what this specimen shows. Submitting settles with a typed
 * refusal after a short wait, so the cleared-after-refusal state is visible. Composition only: nothing is sent.
 */
const REFUSAL = {
  ok: false,
  code: 'review_document_invalid',
  message: 'This is not a saved review document.',
} as const;

async function openForm(): Promise<void> {
  const spec = await loadActionSpecAsync(REVIEW_IMPORT_ACTION_ID_V1);
  if (!spec) return;
  const form = createActionInputForm({
    hostAction: true,
    presentation: {
      title: spec.title,
      description: spec.description ?? null,
      inputHints: spec.inputHints ?? { fields: [] },
    },
    submit: async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return REFUSAL;
    },
  });
  presentActionInputForm({ form, actionId: spec.id });
}

export function SavedReviewImportFormSpecimen(): React.ReactElement {
  React.useEffect(() => {
    void openForm();
  }, []);
  return (
    <ItemList>
      <ItemGroup
        title="Import saved review form"
        description="The catalog Action's fields, with the saved document as a confidential several-line box."
      >
        <Item
          title="Import saved review"
          subtitle="Add a saved review result to your review history."
          rightElement={
            <RoundButton
              size="small"
              display="secondary"
              title="Open"
              onPress={() => void openForm()}
            />
          }
        />
      </ItemGroup>
    </ItemList>
  );
}
