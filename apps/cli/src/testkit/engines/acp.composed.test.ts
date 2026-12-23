import { withGeminiEngine, withKiloEngine } from './acp';
import { describeEngine } from './engineContract';

describeEngine('Gemini', withGeminiEngine);
describeEngine('Kilo', withKiloEngine);
