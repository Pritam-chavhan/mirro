import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { castVote, voteTotals, votesUsedBy } from '@mirro/shared';
import { api, evalSession, TestClient, waitFor } from './helpers.js';

describe('dot voting', () => {
  it('caps each person at their dots and lets them take one back', () => {
    const doc = new Y.Doc();
    expect(castVote(doc, 'a', 'u1', 1, 2)).toBe(true);
    expect(castVote(doc, 'b', 'u1', 1, 2)).toBe(true);
    expect(castVote(doc, 'c', 'u1', 1, 2)).toBe(false); // out of dots
    expect(castVote(doc, 'a', 'u1', -1, 2)).toBe(true);
    expect(castVote(doc, 'c', 'u1', 1, 2)).toBe(true);
    expect(votesUsedBy(doc, 'u1')).toBe(2);
    expect(castVote(doc, 'a', 'u1', -1, 2)).toBe(false); // nothing left to remove there
  });

  it('two people voting on the same note at the same moment both count', async () => {
    const s = await evalSession();
    const { data } = await api('POST', `/api/boards/${s.board_id}/objects`, s.owner_token, { type: 'sticky', x: 0, y: 0, text: 'Faster deploys' });
    const a = new TestClient(s.board_id, s.owner_token);
    const b = new TestClient(s.board_id, s.editor_token);
    await Promise.all([a.connect(), b.connect()]);

    a.doc.transact(() => castVote(a.doc, data.id, 'owner', 1, 3));
    b.doc.transact(() => castVote(b.doc, data.id, 'editor', 1, 3));

    await waitFor(() => voteTotals(a.doc).get(data.id) === 2 && voteTotals(b.doc).get(data.id) === 2);
    a.disconnect();
    b.disconnect();
  });
});
