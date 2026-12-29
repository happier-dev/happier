import * as React from 'react';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { describeBotTemplateOpenRefusal, type BotTemplateOpenRefusal } from './botTemplateOpenRefusal';

/** A refusal (deleted, no longer shared, needs an encrypted Account) says why and offers no retry that can't succeed. */
export function BotTemplateOpenFailure(props: Readonly<{
    refusal: BotTemplateOpenRefusal | null; retry: () => void; diagnosticCode?: string; testID?: string;
}>) {
    const { refusal } = props;
    return <SurfaceStateCard testID={props.testID} kind={refusal ? 'unavailable' : 'error'} iconName={refusal ? 'lock' : undefined}
        title={t('botTemplates.unavailable')} reason={refusal ? describeBotTemplateOpenRefusal(refusal) : undefined}
        diagnosticCode={refusal ? undefined : props.diagnosticCode}
        action={refusal ? undefined : { label: t('common.retry'), onPress: props.retry }} />;
}
