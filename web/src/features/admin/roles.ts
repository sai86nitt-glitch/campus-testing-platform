import type { AdminRole } from '../../../../shared/constants';

export const ROLE_LABELS: Record<AdminRole, string> = { owner: 'Owner', admin: 'Admin' };

export const ROLE_HINTS: Record<AdminRole, string> = {
  admin: 'Creates tests, manages candidates and sees all results.',
  owner: 'Everything an admin can do, and manages this team.',
};
