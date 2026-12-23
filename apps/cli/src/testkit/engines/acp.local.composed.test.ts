import { withCursorEngine, withCopilotEngine, withGrokEngine, withDroidEngine } from './acp';
import { describeEngine } from './engineContract';

describeEngine('Cursor', withCursorEngine);
describeEngine('Copilot', withCopilotEngine);
describeEngine('Grok', withGrokEngine);
describeEngine('Droid', withDroidEngine);
