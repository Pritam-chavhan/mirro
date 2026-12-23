-- Idempotent: runs on every boot.

create table if not exists users (
  id            text primary key,
  email         text unique,
  name          text not null,
  password_hash text,
  is_guest      boolean not null default false,
  created_at    timestamptz not null default now()
);

create table if not exists workspaces (
  id         text primary key,
  name       text not null,
  created_by text not null references users(id),
  created_at timestamptz not null default now()
);

create table if not exists workspace_members (
  workspace_id text not null references workspaces(id) on delete cascade,
  user_id      text not null references users(id) on delete cascade,
  role         text not null check (role in ('owner', 'member')),
  primary key (workspace_id, user_id)
);

create table if not exists workspace_invites (
  token        text primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  created_by   text not null references users(id),
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz
);

create table if not exists boards (
  id           text primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  title        text not null,
  created_by   text not null references users(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists boards_workspace_idx on boards(workspace_id);

create table if not exists board_members (
  board_id text not null references boards(id) on delete cascade,
  user_id  text not null references users(id) on delete cascade,
  role     text not null check (role in ('owner', 'editor', 'commenter', 'viewer')),
  primary key (board_id, user_id)
);
create index if not exists board_members_user_idx on board_members(user_id);

create table if not exists share_links (
  token      text primary key,
  board_id   text not null references boards(id) on delete cascade,
  role       text not null check (role in ('editor', 'commenter', 'viewer')),
  created_by text not null references users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- Yjs storage: one compacted snapshot per board plus the updates that came after it.
create table if not exists board_snapshots (
  board_id   text primary key references boards(id) on delete cascade,
  data       bytea not null,
  upto_id    bigint not null,
  updated_at timestamptz not null default now()
);

create table if not exists board_updates (
  id         bigserial primary key,
  board_id   text not null references boards(id) on delete cascade,
  data       bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists board_updates_board_idx on board_updates(board_id, id);

create table if not exists board_versions (
  id           text primary key,
  board_id     text not null references boards(id) on delete cascade,
  label        text not null,
  data         bytea not null,
  object_count int not null,
  created_by   text references users(id),
  created_at   timestamptz not null default now()
);
create index if not exists board_versions_board_idx on board_versions(board_id, created_at desc);

create table if not exists comments (
  id         text primary key,
  board_id   text not null references boards(id) on delete cascade,
  object_id  text,
  parent_id  text references comments(id) on delete cascade,
  author_id  text not null references users(id),
  body       text not null,
  mentions   text[] not null default '{}',
  resolved   boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists comments_board_idx on comments(board_id, created_at);

create table if not exists notifications (
  id         text primary key,
  user_id    text not null references users(id) on delete cascade,
  board_id   text not null references boards(id) on delete cascade,
  comment_id text references comments(id) on delete cascade,
  kind       text not null,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on notifications(user_id, created_at desc);

-- AI jobs double as the queue between the API and the worker.
create table if not exists ai_jobs (
  id           text primary key,
  board_id     text not null references boards(id) on delete cascade,
  requested_by text not null references users(id),
  kind         text not null,
  input        jsonb not null,
  status       text not null default 'queued',
  progress     int not null default 0,
  message      text,
  plan         jsonb,
  inverse      jsonb,
  attempts     int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists ai_jobs_queue_idx on ai_jobs(status, created_at);

-- Author of AI review comments.
insert into users (id, name, is_guest) values ('mirro-ai', 'Mirro AI', true) on conflict (id) do nothing;
