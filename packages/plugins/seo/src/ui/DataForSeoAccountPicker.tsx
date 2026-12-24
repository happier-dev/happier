import { Button, Row, Text, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import { dataForSeoAccountRef } from '@happier-dev/seo-protocol/v1';
import { errorCode, errorMessage } from './useSeoRead.js';

export function DataForSeoAccountPicker({ accountId, disabled, onSelect, onFailure }: Readonly<{
  accountId: string | null;
  disabled: boolean;
  onSelect: (accountId: string) => void;
  onFailure: (failure: { code?: string; message: string } | null) => void;
}>) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();

  async function chooseAccount() {
    onFailure(null);
    try {
      const selection = await host.openConnectedAccounts({
        service: dataForSeoAccountRef, ...(accountId ? { accountId } : {}),
      });
      if (selection?.kind === 'selected' || selection?.kind === 'connected') {
        onSelect(selection.account.accountId);
      }
    } catch (error) {
      onFailure({ code: errorCode(error), message: errorMessage(error, text) });
    }
  }

  return (
    <Row gap="small" align="center">
      <Button title={accountId ? text('plugins.seo.ui.changeDataforseoAccount', 'Change DataForSEO account') : text('plugins.seo.ui.chooseDataforseoAccount', 'Choose DataForSEO account')}
        variant="secondary" disabled={disabled} onPress={chooseAccount} />
      {accountId ? <Text value={text('plugins.seo.ui.accountSelected', 'Account selected')} tone="secondary" /> : null}
    </Row>
  );
}
