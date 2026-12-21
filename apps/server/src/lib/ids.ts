import { customAlphabet } from 'nanoid';

// No lookalike characters, so ids are safe to read out loud or paste into URLs.
const alphabet = '23456789abcdefghijkmnpqrstuvwxyz';
export const newId = customAlphabet(alphabet, 14);
export const newToken = customAlphabet(alphabet + 'ABCDEFGHJKLMNPQRSTUVWXYZ', 24);
