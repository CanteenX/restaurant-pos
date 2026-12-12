export type Role = { id: string; key: string; name: string; description: string; grants: string[]; isSystem: boolean; _count: { members: number } };
export type Staff = { id: string; name: string | null; email: string; enabled: boolean; twoFactorEnabled: boolean;
  lastSignInAt: string | null; roleId: string | null; grants: string[] };
export type Draft = { id?: string; key: string; name: string; description: string; roleId: string; grants: string[]; email: string };
export const blank: Draft = { key: '', name: '', description: '', roleId: '', grants: [], email: '' };
export type Confirmation = { label: string; path: string; method?: 'DELETE'; removesOpener?: boolean };
