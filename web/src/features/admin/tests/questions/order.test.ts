import { describe, expect, it } from 'vitest';
import { groupBySection, moveItem, placeInSection } from './order';

const list = (...sections: string[]) => sections.map((section, i) => ({ id: i + 1, section }));

describe('moveItem', () => {
  it('moves up, down and to the ends without touching the source', () => {
    const items = ['a', 'b', 'c', 'd'];
    expect(moveItem(items, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(items, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveItem(items, 1, 99)).toEqual(['a', 'c', 'd', 'b']);
    expect(moveItem(items, 9, 0)).toEqual(items);
    expect(items).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('groupBySection', () => {
  it('groups neighbours only and flags a section that appears again', () => {
    const groups = groupBySection(list('A', 'A', 'B', 'A'));
    expect(groups.map((g) => [g.section, g.continued, g.items.map((i) => i.index)])).toEqual([
      ['A', false, [0, 1]],
      ['B', false, [2]],
      ['A', true, [3]],
    ]);
  });
});

describe('placeInSection', () => {
  it('puts a new question after the last one of its section', () => {
    expect(placeInSection(list('A', 'A', 'B', 'A'), 4)?.map((q) => q.id)).toEqual([1, 2, 4, 3]);
  });
  it('leaves it at the end when it belongs there', () => {
    expect(placeInSection(list('A', 'B', 'B'), 3)).toBeNull();
    expect(placeInSection(list('A', 'B', 'C'), 3)).toBeNull();
    expect(placeInSection(list('A'), 9)).toBeNull();
  });
});
