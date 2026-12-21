export const ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;
export type Role = (typeof ROLES)[number];

// Roles are ordered, so "can X" is just "rank >= rank of the lowest role that can X".
const rank = (role: Role) => ROLES.indexOf(role);

export const canView = (role: Role) => rank(role) >= rank('viewer');
export const canComment = (role: Role) => rank(role) >= rank('commenter');
export const canEdit = (role: Role) => rank(role) >= rank('editor');
export const canManage = (role: Role) => role === 'owner';

export const isRole = (value: unknown): value is Role =>
  typeof value === 'string' && (ROLES as readonly string[]).includes(value);
