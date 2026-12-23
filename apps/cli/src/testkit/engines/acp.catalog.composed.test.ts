import { withKimiEngine, withQwenEngine, withKiroEngine, withAuggieEngine } from './acp';
import { describeEngine } from './engineContract';

describeEngine('Kimi', withKimiEngine);
describeEngine('Qwen', withQwenEngine);
describeEngine('Kiro', withKiroEngine);
describeEngine('Auggie', withAuggieEngine);
