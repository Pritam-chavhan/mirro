import * as Y from 'yjs';

/**
 * Facilitation state that lives in the board doc next to the objects:
 *
 *   doc.getMap('votes')    "objectId|userId" -> number of dots
 *   doc.getMap('session')  'voting' -> { active, perPerson, startedBy }
 *                          'timer'  -> { endsAt, pausedLeft, duration, startedBy }
 *
 * One flat key per (object, voter). Two people voting on the same sticky at the
 * same moment write different keys, so both votes count. (The first version used
 * a nested map per object; when two people cast the *first* vote on a note at once,
 * both created that nested map, one replaced the other, and a vote vanished. The
 * test "two people voting on the same note at the same moment" caught it.)
 * One person voting from two tabs writes the same key: last write wins.
 *
 * The timer stores an absolute end time instead of ticking. Nobody has to send an
 * update every second, a late joiner sees the right time immediately, and a client
 * that was offline is correct the moment it reconnects.
 */
export const votesOf = (doc: Y.Doc) => doc.getMap<number>('votes');
export const sessionOf = (doc: Y.Doc) => doc.getMap<unknown>('session');

export interface VotingState {
  active: boolean;
  perPerson: number;
  startedBy: string;
}

export interface TimerState {
  /** epoch ms when it hits zero, or null while paused / stopped */
  endsAt: number | null;
  /** ms left when paused */
  pausedLeft: number | null;
  duration: number;
  startedBy: string;
}

const voteKey = (objectId: string, userId: string) => `${objectId}|${userId}`;
const splitKey = (key: string) => key.split('|') as [objectId: string, userId: string];

export function voteTotals(doc: Y.Doc) {
  const totals = new Map<string, number>();
  votesOf(doc).forEach((n, key) => {
    const [objectId] = splitKey(key);
    totals.set(objectId, (totals.get(objectId) ?? 0) + n);
  });
  return totals;
}

export function votesFrom(doc: Y.Doc, userId: string) {
  const mine = new Map<string, number>();
  votesOf(doc).forEach((n, key) => {
    const [objectId, voter] = splitKey(key);
    if (voter === userId) mine.set(objectId, n);
  });
  return mine;
}

export function votesUsedBy(doc: Y.Doc, userId: string) {
  let used = 0;
  for (const n of votesFrom(doc, userId).values()) used += n;
  return used;
}

/** +1 or -1 dot from `userId` on `objectId`. Returns false if out of dots or nothing to remove. */
export function castVote(doc: Y.Doc, objectId: string, userId: string, delta: 1 | -1, perPerson: number) {
  const votes = votesOf(doc);
  const key = voteKey(objectId, userId);
  const current = votes.get(key) ?? 0;
  if (delta === 1 && votesUsedBy(doc, userId) >= perPerson) return false;
  if (delta === -1 && current === 0) return false;
  if (current + delta === 0) votes.delete(key);
  else votes.set(key, current + delta);
  return true;
}

export function clearVotes(doc: Y.Doc) {
  const votes = votesOf(doc);
  for (const key of [...votes.keys()]) votes.delete(key);
}
