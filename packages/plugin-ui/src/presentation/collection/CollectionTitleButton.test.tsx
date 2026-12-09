import * as React from 'react';
import renderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { HappierCollectionTitleButton, resolveHappierCollectionTitleStyles } from './CollectionTitleButton.js';

const label = { fontSize: 15 };
const phoneLabel = { fontSize: 28 };
const styles = resolveHappierCollectionTitleStyles({ text: '#000', pressed: '#eee', label, phoneLabel });

function TitleText(props: Readonly<{ children: React.ReactNode; numberOfLines?: number; style: unknown }>) {
  return React.createElement('title-text', props);
}

function layout(width: number) { return { nativeEvent: { layout: { width, height: 40, x: 0, y: 0 } } }; }

/** The View that reports a text's layout: the label's box, or the one-line measuring copy. */
function layoutOwner(text: ReactTestInstance): (event: ReturnType<typeof layout>) => void {
  let node: ReactTestInstance | null = text;
  while (node && typeof node.props.onLayout !== 'function') node = node.parent;
  if (!node) throw new Error('Expected a layout owner');
  return node.props.onLayout;
}

describe('phone collection title size', () => {
  async function mount() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<HappierCollectionTitleButton testID="title" label="Reviews" accessibilityLabel="Reviews"
        expanded={false} hasPopup="menu" onPress={() => {}} phone styles={styles} Text={TitleText} chevron={null} />);
    });
    return tree;
  }
  const labelTexts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.type === 'title-text');
  const isHero = (tree: renderer.ReactTestRenderer) => {
    const shown = labelTexts(tree).find(node => node.props.numberOfLines === undefined);
    return ([] as unknown[]).concat(shown?.props.style).includes(phoneLabel);
  };

  it('returns to the hero size once the web font lands and the title fits again', async () => {
    const tree = await mount();
    const trigger = tree.root.findAll(node => node.props.testID === 'title' && typeof node.props.onLayout === 'function')[0]!;
    const heroCopy = () => labelTexts(tree).find(node => node.props.numberOfLines === 1
      && ([] as unknown[]).concat(node.props.style).includes(phoneLabel));
    await act(async () => {
      trigger.props.onLayout(layout(300));
      layoutOwner(labelTexts(tree).find(node => node.props.numberOfLines === undefined)!)(layout(250));
      layoutOwner(heroCopy()!)(layout(310));
    });
    // Measured in the fallback font, the title does not fit one line, so it takes the heading step.
    expect(isHero(tree)).toBe(false);
    // The web font lands: the same title is narrower, and nothing about the trigger changed.
    await act(async () => { layoutOwner(heroCopy()!)(layout(220)); });
    expect(isHero(tree)).toBe(true);
  });

  it('keeps the heading step while the title still does not fit', async () => {
    const tree = await mount();
    const trigger = tree.root.findAll(node => node.props.testID === 'title' && typeof node.props.onLayout === 'function')[0]!;
    const heroCopy = () => labelTexts(tree).find(node => node.props.numberOfLines === 1
      && ([] as unknown[]).concat(node.props.style).includes(phoneLabel));
    await act(async () => {
      trigger.props.onLayout(layout(300));
      layoutOwner(labelTexts(tree).find(node => node.props.numberOfLines === undefined)!)(layout(250));
      layoutOwner(heroCopy()!)(layout(310));
    });
    expect(isHero(tree)).toBe(false);
    await act(async () => { layoutOwner(heroCopy()!)(layout(311)); });
    expect(isHero(tree)).toBe(false);
  });
});
