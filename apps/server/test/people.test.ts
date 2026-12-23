import { describe, expect, it } from 'vitest';
import { putObject } from '@mirro/shared';
import { api, evalSession, sleep, TestClient, waitFor } from './helpers.js';

const guest = async (name: string) =>
  (await api<{ token: string; user: { id: string; workspaceId: string } }>('POST', '/api/auth/guest', undefined, { name })).data;

describe('workspaces', () => {
  it('an invite link gives access to every board in the workspace, and removing the person takes it back', async () => {
    const owner = await guest('Asha');
    const friend = await guest('Ravi');
    const ws = (await api('POST', '/api/workspaces', owner.token, { name: 'Design team' })).data;
    const board = (await api('POST', '/api/boards', owner.token, { workspaceId: ws.id, title: 'Plan' })).data;

    expect((await api('GET', `/api/boards/${board.id}`, friend.token)).status).toBe(404);
    // a non-member can't create invites or list people
    expect((await api('POST', `/api/workspaces/${ws.id}/invites`, friend.token)).status).toBe(404);
    expect((await api('GET', `/api/workspaces/${ws.id}/members`, friend.token)).status).toBe(404);

    const { token } = (await api('POST', `/api/workspaces/${ws.id}/invites`, owner.token)).data;
    expect((await api('POST', `/api/workspace-invites/${token}/join`, friend.token)).data.workspaceId).toBe(ws.id);
    expect((await api('GET', `/api/boards/${board.id}`, friend.token)).data.board.role).toBe('editor');
    // a member is not an owner
    expect((await api('POST', `/api/workspaces/${ws.id}/invites`, friend.token)).status).toBe(403);
    // people who come in through the workspace show up on the board too, so they can be mentioned
    const people = (await api('GET', `/api/boards/${board.id}/members`, owner.token)).data.members;
    expect(people.map((m: any) => [m.name, m.role, m.direct])).toEqual([['Asha', 'owner', true], ['Ravi', 'editor', false]]);

    const live = new TestClient(board.id, friend.token);
    await live.connect();
    expect((await api('DELETE', `/api/workspaces/${ws.id}/members/${friend.user.id}`, owner.token)).status).toBe(204);
    await waitFor(() => live.events.some((e) => e.kind === 'removed'));
    live.disconnect();
    expect((await api('GET', `/api/boards/${board.id}`, friend.token)).status).toBe(404);
    expect((await api('POST', `/api/workspace-invites/${token}/join`, friend.token)).status).toBe(403);
  });
});

describe('board members', () => {
  const ids = async (s: Awaited<ReturnType<typeof evalSession>>) =>
    Object.fromEntries((await api('GET', `/api/boards/${s.board_id}/members`, s.owner_token)).data.members.map((m: any) => [m.role, m.id]));

  it('a removed editor is disconnected at once and nothing they send afterwards counts', async () => {
    const s = await evalSession();
    const who = await ids(s);
    const c = new TestClient(s.board_id, s.editor_token);
    await c.connect();
    expect((await api('DELETE', `/api/boards/${s.board_id}/members/${who.editor}`, s.viewer_token)).status).toBe(403);
    expect((await api('DELETE', `/api/boards/${s.board_id}/members/${who.editor}`, s.owner_token)).status).toBe(204);
    await waitFor(() => c.events.some((e) => e.kind === 'removed'));
    // a client that ignores the message and keeps writing gets nowhere
    c.doc.transact(() => putObject(c.doc, { id: 'late', type: 'sticky', x: 0, y: 0, w: 1, h: 1, text: 'too late', z: 'i' }));
    await sleep(300);
    expect((await api('GET', `/api/boards/${s.board_id}/objects`, s.owner_token)).data.objects).toEqual([]);
    c.disconnect();
    expect((await api('GET', `/api/boards/${s.board_id}/objects`, s.editor_token)).status).toBe(404);
  });

  it('the last owner cannot leave, and unknown people are a 404', async () => {
    const s = await evalSession();
    const who = await ids(s);
    expect((await api('DELETE', `/api/boards/${s.board_id}/members/${who.owner}`, s.owner_token)).status).toBe(400);
    expect((await api('PUT', `/api/boards/${s.board_id}/members/${who.owner}`, s.owner_token, { role: 'viewer' })).status).toBe(400);
    expect((await api('PUT', `/api/boards/${s.board_id}/members/nobody`, s.owner_token, { role: 'viewer' })).status).toBe(404);
  });

  it('closing the tab while the board loads leaves nothing behind', async () => {
    const s = await evalSession();
    for (let i = 0; i < 5; i++) {
      const c = new TestClient(s.board_id, s.editor_token);
      c.connect().catch(() => {});
      c.ws.on('open', () => c.ws.terminate());
    }
    await sleep(500);
    expect((await api('GET', '/health')).status).toBe(200);
    const c = new TestClient(s.board_id, s.editor_token);
    await c.connect();
    c.disconnect();
  });
});

describe('comments', () => {
  it('a typed @name counts as a mention, and a reply notifies the person who started the thread', async () => {
    const s = await evalSession();
    const root = await api('POST', `/api/boards/${s.board_id}/comments`, s.commenter_token, { body: '@eval owner is this the right flow?' });
    expect(root.status).toBe(201);
    const forOwner = (await api('GET', '/api/notifications', s.owner_token)).data;
    expect(forOwner.unread).toBe(1);
    expect(forOwner.notifications[0].kind).toBe('mention');

    await api('POST', `/api/boards/${s.board_id}/comments`, s.owner_token, { body: 'Yes', parentId: root.data.id });
    const forCommenter = (await api('GET', '/api/notifications', s.commenter_token)).data;
    expect(forCommenter.notifications[0].kind).toBe('reply');
    // viewers can read comments but not write them
    expect((await api('POST', `/api/boards/${s.board_id}/comments`, s.viewer_token, { body: 'hi' })).status).toBe(403);
  });
});

describe('clustering twice', () => {
  it('replaces the first run\'s frames instead of stacking new ones on top, and revert brings them back', async () => {
    const s = await evalSession();
    const url = `/api/boards/${s.board_id}`;
    for (const [i, text] of ['Deploys are slow', 'Slow deploy pipeline', 'Lunch was great', 'Team lunch was fun'].entries()) {
      await api('POST', `${url}/objects`, s.editor_token, { type: 'sticky', x: i * 200, y: 0, w: 180, h: 140, text });
    }
    const frames = async () => (await api('GET', `${url}/objects`, s.editor_token)).data.objects.filter((o: any) => o.type === 'frame');
    const run = async () => {
      const { data } = await api('POST', `${url}/ai`, s.editor_token, { kind: 'cluster' });
      for (let i = 0; i < 200; i++) {
        const job = (await api('GET', `${url}/ai/jobs`, s.editor_token)).data.jobs.find((j: any) => j.id === data.id);
        if (job.status === 'done') return data.id as string;
        await sleep(200);
      }
      throw new Error('job did not finish');
    };
    await run();
    const first = (await frames()).map((f: any) => f.id).sort();
    const second = await run();
    const now = (await frames()).map((f: any) => f.id).sort();
    expect(now).not.toEqual(first);
    expect(now.some((id: string) => first.includes(id))).toBe(false);
    expect((await api('POST', `${url}/ai/jobs/${second}/revert`, s.owner_token)).status).toBe(200);
    expect((await frames()).map((f: any) => f.id).sort()).toEqual(first);
    // a second revert of the same job is refused
    expect((await api('POST', `${url}/ai/jobs/${second}/revert`, s.owner_token)).status).toBe(400);
  }, 90_000);
});
