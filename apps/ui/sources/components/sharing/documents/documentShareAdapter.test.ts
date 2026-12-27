import { describe, expect, it, vi } from 'vitest';

import { createDocumentShareAdapter } from './documentShareAdapter';
import { t } from '@/text';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ASSET_PACK_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';

const base = { artifactId: 'document', grants: [], loading: false, readOnly: false, retryContent: () => {} };

describe('createDocumentShareAdapter', () => {
    it('shares a dashboard as read/edit/admin without offering a refused link', () => {
        const dashboard = createDocumentShareAdapter({ ...base, kind: 'widget-area-layout.v1', linkPath: '/artifacts/dashboard' });
        expect(dashboard.levels.view.label).toBe(t('shareSheet.levels.canView'));
        expect(dashboard.levels.edit.label).toBe(t('shareSheet.documents.levels.canEdit'));
        expect(dashboard.levels.admin.label).toBe(t('shareSheet.documents.levels.admin'));
        expect(dashboard.levels.view.help).not.toBe(createDocumentShareAdapter({ ...base, kind: null }).levels.view.help);
        expect(dashboard.notes).toHaveLength(1);
        expect(dashboard.linkPath).toBeUndefined();
    });

    it('puts private choices before the roster and only offers producer-admitted repairs', () => {
        const removeChoice = vi.fn();
        const letViewersPick = vi.fn();
        const onExpand = vi.fn();
        const dashboard = createDocumentShareAdapter({ ...base, kind: 'widget-area-layout.v1', privateChoices: [
            { id: 'metric:account', widget: 'Metric', service: 'GitHub', removeChoice, letViewersPick },
            { id: 'readme:account', widget: 'README', service: 'GitHub', removeChoice },
            { id: 'authored:input', widget: 'Authored' },
        ] });
        const leading = dashboard.sections?.({ idPrefix: '', editable: true, onExpand }).leading;
        expect(leading).toHaveLength(1);
        const section = leading![0]!;
        if (section.kind !== 'static') throw new Error('Expected a private-choice section');
        const options = section.options;
        expect(options).toHaveLength(3);
        options[0]!.onSelect?.();
        expect(onExpand).toHaveBeenCalledWith('metric:account');
        expect(options[0]!.expandedContent).toEqual(expect.any(Function));
        expect(options[1]!.expandedContent).toEqual(expect.any(Function));
        expect(options[2]!.disabled).toBe(true);
        expect(options[2]!.expandedContent).toBeUndefined();
        const readonly = dashboard.sections?.({ idPrefix: '', editable: false, onExpand: () => {} }).leading?.[0];
        expect(readonly?.kind === 'static' && readonly.options.every(option => option.disabled)).toBe(true);
    });
    it('gives every ordinary Artifact kind its own recipient meaning, not only workflows, roles and profiles', () => {
        const levels = (kind: string | null) => createDocumentShareAdapter({ ...base, kind }).levels;
        const workflow = levels('workflow-definition.v1');
        for (const kind of [null, 'prompt_doc.v2', 'work-board.v1', 'published.v1']) {
            const view = levels(kind).view;
            expect(view.help, String(kind)).toEqual(expect.any(String));
            expect(view.help).not.toBe(workflow.view.help);
        }
        // A document is read, not "used": its level reads as such, while a workflow keeps "Can use".
        expect(levels(null).view.label).not.toBe(workflow.view.label);
        expect(levels('prompt_doc.v2').view.label).toBe(workflow.view.label);
        // Every kind keeps the same edit and admin meaning.
        expect(levels('work-board.v1').edit).toEqual(workflow.edit);
    });
    it('says that Can view allows comments only where a reader can comment', () => {
        const view = (kind: string | null, readersComment?: boolean) =>
            createDocumentShareAdapter({ ...base, kind, ...(readersComment ? { readersComment } : {}) }).levels.view;
        const comments = t('shareSheet.documents.help.viewAndComment');
        expect(view(DESIGN_WORK_ARTIFACT_KIND_V1)).toEqual({ label: t('shareSheet.levels.canView'), help: comments });
        expect(view(null, true).help).toBe(comments);
        expect(view('markdown', true).help).toBe(comments);
        // A code file or a page has no passage comments, and a design system has no canvas to comment on.
        expect(view(null).help).not.toBe(comments);
        expect(view(DESIGN_SYSTEM_ARTIFACT_KIND_V1).help).toBeUndefined();
        // A kind with its own sentence keeps it.
        expect(view('workflow-definition.v1', true).help).toBe(view('workflow-definition.v1').help);
    });
    it('gives no meaning to a level that does not do what it would say', () => {
        const levels = (kind: string | null) => createDocumentShareAdapter({ ...base, kind }).levels;
        // A saved widget opens only for its owner, whatever level someone holds on it.
        expect(Object.values(levels(WIDGET_DEFINITION_ARTIFACT_KIND_V1)).map(level => level.help)).toEqual([undefined, undefined, undefined]);
        // Only its owner drafts and releases a Bot template; anyone it is shared with can open and copy it.
        const template = levels('bot_template.v1');
        expect(template.view.help).toBe(levels(null).view.help);
        expect([template.edit.help, template.admin.help]).toEqual([undefined, undefined]);
    });
    it('never lends a kind with its own owner the document’s meaning, while a document keeps its own', () => {
        const helps = (kind: string | null) => Object.values(createDocumentShareAdapter({ ...base, kind }).levels).map(level => level.help);
        const [, edit, admin] = helps(null);
        expect(helps('published.v1')).toEqual(helps(null));
        // A deployment guest can't change anything, and an asset pack has no sentence of its own.
        expect(helps(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1)).toEqual([undefined, undefined, undefined]);
        expect(helps(ASSET_PACK_ARTIFACT_KIND_V1)).toEqual([undefined, undefined, undefined]);
        // An approval profile is used in Sessions, and a dashboard's authored widgets show their own content: neither is "open and copy".
        expect(helps(APPROVAL_PROFILE_ARTIFACT_KIND_V1)).toEqual([undefined, edit, admin]);
        expect(helps('widget-area-layout.v1')).toEqual([undefined, edit, admin]);
    });
});
