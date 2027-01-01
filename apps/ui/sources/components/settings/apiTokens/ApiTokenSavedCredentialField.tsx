import * as React from 'react';

import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { t } from '@/text';

import type { PrivateSavedCredential } from './usePrivateSavedCredentials';

const NONE = 'none';

/** The one saved credential a new token may use, or none: a flow's field. */
export const ApiTokenSavedCredentialField = React.memo(function ApiTokenSavedCredentialField(props: Readonly<{
    credentials: readonly PrivateSavedCredential[];
    value: PrivateSavedCredential | null;
    onChange: (next: PrivateSavedCredential | null) => void;
    disabled?: boolean;
}>) {
    return (
        <FieldItem label={t('apiTokenActions.savedCredential')} supportingText={t('apiTokenActions.savedCredentialNote')}>
            <ValueFieldSelect
                testID="settings-api-tokens-saved-credential"
                label={t('apiTokenActions.savedCredential')}
                fill
                selectedId={props.value?.key ?? NONE}
                items={[
                    { id: NONE, title: t('apiTokenActions.savedCredentialNone') },
                    ...props.credentials.map(({ key, name, ref }) => ({
                        id: key, title: name, icon: <ConnectedServiceMark legacyServiceId={null} service={ref.service} size="inline" />,
                    })),
                ]}
                disabled={props.disabled}
                onSelect={id => props.onChange(props.credentials.find(row => row.key === id) ?? null)}
            />
        </FieldItem>
    );
});
