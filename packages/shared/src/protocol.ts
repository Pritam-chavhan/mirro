// Websocket message tags. The first varint of every binary frame is one of these.
// SYNC and AWARENESS follow y-protocols, the rest are ours.
export const MSG = {
  SYNC: 0,
  AWARENESS: 1,
  /** server -> client, JSON payload: board events (comments, ai jobs, permissions) */
  EVENT: 2,
  /**
   * server -> client: a Yjs update produced by an AI job, plus who asked for it.
   * The requesting client applies it with its local AI origin so it lands on
   * that person's undo stack; everyone else applies it like any remote update.
   */
  AI_UPDATE: 3,
} as const;

export type BoardEvent =
  | { kind: 'comment'; objectId: string | null; commentId: string }
  | { kind: 'notification'; userId: string; reason: 'mention' | 'reply' }
  | { kind: 'ai_job'; jobId: string; status: AiJobStatus; progress: number; message?: string; requestedBy: string }
  | { kind: 'restored'; versionId: string; by: string }
  | { kind: 'role'; role: string }
  /** sent just before the server closes the socket of someone whose access was removed */
  | { kind: 'removed' };

export type AiJobKind = 'cluster' | 'diagram' | 'summary' | 'critique';
export type AiJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'reverted';
