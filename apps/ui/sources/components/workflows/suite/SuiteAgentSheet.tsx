import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { t } from '@/text';

import { SuiteNoPlace } from './SuitePickSheet';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetProps, type SuiteSheetTarget } from './SuiteSheet';

/** One sentence for an agent that writes the test data; it becomes the request of an ordinary new Session. */
function AgentSheet(props: SuiteSheetProps): React.ReactElement {
    const { onClose, sources, testID } = props;
    const [request, setRequest] = React.useState('');
    const [opening, setOpening] = React.useState(false);
    const [failed, setFailed] = React.useState(false);
    const ready = sources !== null && request.trim() !== '';
    const start = async () => {
        if (!sources || !ready || opening) return;
        setOpening(true);
        setFailed(false);
        const opened = await sources.writeTestData(request.trim()).catch(() => false);
        if (opened) { onClose(); return; }
        setOpening(false);
        setFailed(true);
    };
    const footer = (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} note={t('workflowSuites.start.agentFoot')}
            status={failed ? t('workflowSuites.start.agentFailed') : null}>
            <RoundButton testID={`${testID}-start`} title={t('workflowSuites.start.agentStart')} disabled={!ready} loading={opening} onPress={() => { void start(); }} />
        </ModalCardFooterActions>
    );
    return (
        <SuiteSheetBody width="question" setChrome={props.setChrome} title={t('workflowSuites.start.agentTitle')} subtitle={t('workflowSuites.start.agentLead')} testID={testID} footer={footer}>
            {sources === null ? <SuiteNoPlace testID={testID} /> : (
                <FieldTextInput testID={`${testID}-request`} accessibilityLabel={t('workflowSuites.start.agentTitle')} placeholder={t('workflowSuites.start.agentExample')}
                    value={request} onChangeText={setRequest} multiline minLines={3} growWithText autoFocus editable={!opening} />
            )}
        </SuiteSheetBody>
    );
}

export const showSuiteAgentSheet = (target: SuiteSheetTarget): void =>
    showSuiteSheet(AgentSheet, { title: t('workflowSuites.start.agentTitle'), subtitle: t('workflowSuites.start.agentLead'), width: 'question' }, target);
