import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { t } from '@/text';

type ResultAction = Readonly<{ testID: string; onPress: () => void }>;

export function NewAppDeployResultFooter(props: Readonly<{
    lead?: React.ReactNode;
    openEnvironment: ResultAction;
    done: ResultAction;
}>) {
    return (
        <ModalCardFooterActions lead={props.lead} preservePhoneActionOrder>
            <RoundButton {...props.openEnvironment} display="secondary" title={t('projects.deployments.openEnvironment')} />
            <RoundButton {...props.done} title={t('common.done')} />
        </ModalCardFooterActions>
    );
}
