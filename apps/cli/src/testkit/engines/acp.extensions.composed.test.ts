import { withCodeBuddyEngine, withFxEngine, withAntigravityEngine, withOhMyPiEngine } from './acp';
import { describeEngine } from './engineContract';

describeEngine('CodeBuddy', withCodeBuddyEngine);
describeEngine('FX', withFxEngine);
describeEngine('Antigravity', withAntigravityEngine);
describeEngine('Oh My Pi', withOhMyPiEngine);
