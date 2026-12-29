import * as React from 'react';
import { View } from 'react-native';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { useComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import { NewSessionComposerCard } from '@/components/sessions/new/components/NewSessionComposerCard';
import { BotTemplateCopyView, type BotTemplateCopyContentProps } from '@/components/sessions/bots/templates/BotTemplateCopyForm';
import { BotTemplateSetup, EMPTY_BOT_TEMPLATE_SETUP } from '@/components/sessions/bots/templates/BotTemplateSetup';
import { useSpecimenBotTemplateExecution } from './useSpecimenBotTemplateExecution';

export function renderSpecimenBotTemplateCopy(props: BotTemplateCopyContentProps) {
    return <SpecimenBotTemplateCopy {...props} />;
}

function SpecimenBotTemplateCopy(props: BotTemplateCopyContentProps) {
    const { identity } = props.preview.release.content;
    const nameStore = useComposerTextStore(() => identity.name);
    const promptStore = useComposerTextStore(() => '');
    const [face, setFace] = React.useState<SessionBotFaceV1 | null>(identity.face ?? null);
    const [setup, setSetup] = React.useState(EMPTY_BOT_TEMPLATE_SETUP);
    const popoverBoundaryRef = React.useRef<View>(null);
    const execution = useSpecimenBotTemplateExecution();
    return <BotTemplateCopyView {...props} canCreate={false}
        identity={{ botCreation: { nameStore, onSessionNameChange: nameStore.setPrompt, face, onFaceChange: setFace },
            setupSaved: false, petsAvailable: false, petSelected: false, onPetSelectedChange: () => {} }}
        composer={<NewSessionComposerCard layout="embedded" inputPresentation="controlsOnly" attachments={false} voiceAffordance="none"
            panelProps={{ popoverBoundaryRef, headerHeight: 0, safeAreaTop: 0, safeAreaBottom: 0,
                newSessionTopPadding: 0, newSessionSidePadding: 0, newSessionBottomPadding: 0, containerStyle: {},
                promptStore, setSessionPrompt: promptStore.setPrompt, handleCreateSession: () => {},
                canCreate: false, isCreating: false, emptyAutocompleteKinds: [], emptyAutocompleteSuggestions: async () => [],
                agentType: undefined, handleAgentClick: undefined, permissionMode: 'default', handlePermissionModeChange: undefined,
                modelMode: 'default', setModelMode: undefined, modelOptions: [], connectionStatus: undefined, machineName: null,
                selectedPath: '', selectedProfileId: null, showResumePicker: false, resumeSessionId: null, isResumeSupportChecking: false }} />}
        setup={<BotTemplateSetup needs={props.preview.release.content.needs} value={setup} onChange={setSetup}
            execution={execution} serverId="bot-template-specimen" machineId={null} machineOnline={null} />} />;
}
