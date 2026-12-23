import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { setText } from '@mirro/shared';

const text = (value: string) => {
  const t = new Y.Doc().getText('t');
  t.insert(0, value);
  return t;
};

describe('text edits', () => {
  it('puts a typed space where the caret is, not after the identical one next to it', () => {
    const mine = text('Launch party');
    let at = -1;
    mine.observe((e) => (at = (e.delta[0] as { retain: number }).retain));
    setText(mine, 'Launch  party', 7); // caret right after the new space
    expect(at).toBe(6);
  });

  it('two people starting a word at the same spot both keep it whole', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.getText('t').insert(0, 'Launch');
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    // b's " p" reaches a before a types, and a's caret is still right after "Launch"
    b.getText('t').insert(6, ' p');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    let caret = 6;
    for (const ch of ' plan') {
      const now = a.getText('t').toString();
      setText(a.getText('t'), now.slice(0, caret) + ch + now.slice(caret), ++caret);
    }
    expect(a.getText('t').toString()).toBe('Launch plan p');
  });

  it('never edits half an emoji', () => {
    const t = text('hi 😀 there');
    setText(t, 'hi 😁 there');
    expect(t.toString()).toBe('hi 😁 there');
    setText(t, 'hi 🚀 there', 5);
    expect(t.toString()).toBe('hi 🚀 there');
    setText(t, 'hi  there');
    expect(t.toString()).toBe('hi  there');
  });

  it('gives the right text for thousands of random edits, with and without a caret', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const t = text('');
    for (let i = 0; i < 5000; i++) {
      const now = [...t.toString()];
      const at = rnd(now.length + 1);
      const add = Array.from({ length: rnd(3) }, () => ['a', ' ', '😀', '😁'][rnd(4)]).join('');
      now.splice(at, rnd(3), add);
      const next = now.join('').slice(0, 60).replace(/[\ud800-\udbff]$/, '');
      const caret = [...now.slice(0, at)].join('').length + add.length;
      setText(t, next, i % 2 ? Math.min(caret, next.length) : undefined);
      expect(t.toString()).toBe(next);
    }
  });
});
