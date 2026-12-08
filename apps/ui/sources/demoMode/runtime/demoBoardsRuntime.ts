import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { WORK_BOARD_ACTION_IDS_V1 } from '@happier-dev/protocol/boards/actionIdsV1';
import { WorkBoardActionInputSchemasV1 } from '@happier-dev/protocol/boards/actionsV1';
import { applyWorkBoardIntentV1, type WorkBoardsV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';

export function registerDemoBoards(backend: DemoBackend, story: DemoStory) {
    const [list, apply] = WORK_BOARD_ACTION_IDS_V1;
    let boards: WorkBoardsV1 = { v: 1, boards: [story.board] };
    backend.registerAction(list, () => ({ ok: true, result: { boards: boards.boards } }));
    backend.registerAction(apply, input => {
        const { intent } = WorkBoardActionInputSchemasV1[apply].parse(input);
        if (intent.kind !== 'set_positions'
            && !(intent.kind === 'update' && intent.patch.mode && Object.keys(intent.patch).length === 1)) {
            return demoUnavailableResult();
        }
        const applied = applyWorkBoardIntentV1(boards, intent);
        if (applied.status === 'not_found') return { ok: false, errorCode: 'board_not_found', error: 'board_not_found' };
        boards = applied.boards;
        return { ok: true, result: { boardId: intent.boardId, board: boards.boards.find(board => board.id === intent.boardId) ?? null } };
    });
}
