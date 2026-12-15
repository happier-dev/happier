// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DesignSystemV1Schema } from '../../artifacts/designSystemV1.js';
import { createPricingWork } from '../../testkit/pricingWork.js';
import { DesignSystemLibrary } from './DesignSystemLibrary.js';

it('mounts component previews only as their tiles become visible and shows updated block data', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const intersections = new Map<Element, () => void>();
    // Visibility is the browser boundary; the System, grouping and frame preview remain real.
    vi.stubGlobal('IntersectionObserver', class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) { intersections.set(target, () => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
        disconnect() {}
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    onTestFinished(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
    const work = createPricingWork();
    const layerTree = work.frames['pricing-page']!.layerTree;
    const system = DesignSystemV1Schema.parse({ v: 1, kind: 'design_system.v1', designMarkdown: '# Components',
        tokenModes: [], provenance: [], specimens: [], assets: [],
        blocks: ['first', 'second'].map(id => ({ id, title: id, revision: 1, layerTree })) });
    const systemDocument = { title: 'Components', access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 },
        storeCopy: undefined, updatedAt: 1, system };
    await act(async () => root.render(<DesignSystemLibrary document={systemDocument} mode="light" />));
    expect(host.querySelectorAll('.dpc-preview')).toHaveLength(0);
    expect(intersections.size).toBe(2);
    await act(async () => [...intersections.values()][0]!());
    expect(host.querySelectorAll('.dpc-preview')).toHaveLength(1);
    await act(async () => root.render(<DesignSystemLibrary document={systemDocument} mode="light" />));
    expect(host.querySelectorAll('.dpc-preview')).toHaveLength(1);
    const updated = { ...systemDocument, system: { ...system, blocks: system.blocks!.map(block => block.id === 'first' ? { ...block, title: 'Updated component', revision: 2 } : block) } };
    await act(async () => root.render(<DesignSystemLibrary document={updated} mode="dark" />));
    expect(host.textContent).toContain('Updated component');
    expect(host.querySelectorAll('.dpc-preview')).toHaveLength(1);
});
