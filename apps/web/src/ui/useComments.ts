import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';

export interface Comment {
  id: string;
  object_id: string | null;
  parent_id: string | null;
  body: string;
  mentions: string[];
  resolved: boolean;
  created_at: string;
  author_id: string;
  author_name: string;
}

export function useComments(boardId: string) {
  const [list, setList] = useState<Comment[]>([]);
  const pending = useRef<number | undefined>(undefined);

  const load = useCallback(() => {
    api<{ comments: Comment[] }>('GET', `/boards/${boardId}/comments`).then((r) => setList(r.comments)).catch(() => {});
  }, [boardId]);

  // several comment events can arrive at once (an AI review leaves 6); fetch once
  const refresh = useCallback(() => {
    window.clearTimeout(pending.current);
    pending.current = window.setTimeout(load, 150);
  }, [load]);

  useEffect(load, [load]);
  return useMemo(() => ({ list, refresh, reload: load }), [list, refresh, load]);
}

export type CommentsApi = ReturnType<typeof useComments>;
