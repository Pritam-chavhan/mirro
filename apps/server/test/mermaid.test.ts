import { describe, expect, it } from 'vitest';
import { layoutGraph, parseMermaid } from '@mirro/shared';

describe('mermaid import', () => {
  it('reads shapes, labels, chains and edge labels', () => {
    const r = parseMermaid(`
      flowchart LR
        user([User]) --> lb[Load balancer]
        lb -->|HTTPS| api(API service) --> db[(Postgres)]
        api -- cache miss --> redis[(Redis cache)]
        api --> ok{Valid?}
        %% a comment
        classDef hot fill:#f00
    `)!;
    expect(r.direction).toBe('LR');
    const byId = Object.fromEntries(r.graph.nodes.map((n) => [n.id, n]));
    expect(byId.lb.label).toBe('Load balancer');
    expect(byId.db.kind).toBe('database');
    expect(byId.ok.kind).toBe('decision');
    expect(byId.user.kind).toBe('client');
    expect(r.graph.edges).toContainEqual({ from: 'lb', to: 'api', label: 'HTTPS' });
    expect(r.graph.edges).toContainEqual({ from: 'api', to: 'db', label: '' });
    expect(r.graph.edges).toContainEqual({ from: 'api', to: 'redis', label: 'cache miss' });
  });

  it('handles fan-out with &, semicolons and top-down direction', () => {
    const r = parseMermaid('graph TD; A --> B & C; B --> D; C --> D')!;
    expect(r.direction).toBe('TD');
    expect(r.graph.edges).toHaveLength(4);
    const objs = layoutGraph(r.graph, { x: 0, y: 0 }, () => Math.random().toString(36).slice(2), r.direction).create;
    const y = Object.fromEntries(objs.filter((o) => o.type === 'rect').map((o) => [o.text, o.y]));
    expect(y.A).toBeLessThan(y.B);
    expect(y.B).toBeLessThan(y.D);
  });

  it('rejects text that is not a flowchart', () => {
    expect(parseMermaid('just some notes\nnot a diagram')).toBeNull();
    expect(parseMermaid('sequenceDiagram\nA->>B: hi')).toBeNull();
  });
});
