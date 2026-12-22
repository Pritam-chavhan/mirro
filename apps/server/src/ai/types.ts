import type { BoardObject } from '@mirro/shared';

export interface NoteInput {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type JobInput =
  | { kind: 'cluster'; notes: NoteInput[] }
  | { kind: 'diagram'; prompt: string; at: { x: number; y: number } }
  | { kind: 'summary'; items: { type: string; text: string; frame: string | null; votes: number }[]; at: { x: number; y: number } }
  | {
      kind: 'critique';
      shapes: { id: string; type: string; text: string }[];
      edges: { from: string; to: string; text: string }[];
    };

/**
 * What a job wants to do to the board. The worker only produces this; the
 * sync server applies it, so the worker never needs to hold a live Y.Doc.
 */
export interface Plan {
  create: BoardObject[];
  patch: { id: string; fields: Partial<BoardObject> }[];
  comments: { objectId: string | null; body: string }[];
  message: string;
}

export type Progress = (percent: number, message: string) => Promise<void>;
