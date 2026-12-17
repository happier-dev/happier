import { Button, Row, Text, usePluginHostApi } from '@happier-dev/plugin-ui';
import { dataForSeoAccountRef } from '@happier-dev/seo-protocol/v1';
import { errorCode, errorMessage } from './useSeoRead.js';

export function DataForSeoAccountPicker({ accountId, disabled, onSelect, onFailure }: Readonly<{
  accountId: string | null;
  disabled: boolean;
  onSelect: (accountId: string) => void;
  onFailure: (failure: { code?: string; message: string } | null) => void;
}>) {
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
      onFailure({ code: errorCode(error), message: errorMessage(error) });
    }
  }

  return (
    <Row gap="small" align="center">
      <Button title={accountId ? 'Change DataForSEO account' : 'Choose DataForSEO account'}
        variant="secondary" disabled={disabled} onPress={chooseAccount} />
      {accountId ? <Text value="Account selected" tone="secondary" /> : null}
    </Row>
  );
}
