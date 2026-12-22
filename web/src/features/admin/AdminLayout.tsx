import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, LogOut, UserRound } from 'lucide-react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import {
  Button,
  DropdownMenu,
  ErrorState,
  LoadingArea,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  useToast,
} from '../../components/ui';
import { api, isApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { errorMessage } from '../../lib/forms';
import { queryKeys } from '../../lib/queryClient';
import { AdminSessionContext, loginPath, useAdminSession, type AdminSession } from '../../lib/session';

/** The console frame, for signed-in admins only. Pages inside may call useCurrentAdmin(). */
export default function AdminLayout() {
  const location = useLocation();
  const session = useAdminSession();

  if (session.data === null) {
    return <Navigate to={loginPath(location.pathname + location.search + location.hash)} replace />;
  }
  if (!session.data) {
    return session.isError ? (
      <main className="pt-[16vh]">
        <ErrorState
          title="Could not open the console"
          error={session.error}
          onRetry={() => session.refetch()}
        />
      </main>
    ) : (
      <LoadingArea className="min-h-dvh" />
    );
  }

  return (
    <AdminSessionContext value={session.data}>
      <a
        href="#content"
        className="sr-only z-50 rounded-lg bg-accent px-4 py-2 font-medium text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <TopBar session={session.data} />
      <main id="content" tabIndex={-1} className="mx-auto max-w-[1440px] px-6 py-8 outline-none">
        <Outlet />
      </main>
    </AdminSessionContext>
  );
}

function TopBar({ session }: { session: AdminSession }) {
  const { admin, appName } = session;
  const { pathname } = useLocation();
  // The dashboard is at /admin, a prefix of every other page, so NavLink cannot tell on its own.
  const inTests = pathname === '/admin' || pathname.startsWith('/admin/tests');

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-8 px-6">
        <Link to="/admin" className="min-w-0 truncate rounded-md font-semibold tracking-tight">
          {appName}
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1">
          <Link to="/admin" aria-current={inTests ? 'page' : undefined} className={navItem(inTests)}>
            Tests
          </Link>
          {admin.role === 'owner' && (
            <NavLink to="/admin/team" className={({ isActive }) => navItem(isActive)}>
              Team
            </NavLink>
          )}
          <NavLink to="/admin/python" className={({ isActive }) => navItem(isActive)}>
            Python sandbox
          </NavLink>
        </nav>
        <div className="ml-auto">
          <AccountMenu session={session} />
        </div>
      </div>
    </header>
  );
}

const navItem = (isActive: boolean) =>
  cn(
    'flex h-8 items-center rounded-md px-3 font-medium transition-colors',
    isActive ? 'bg-accent-soft text-accent-strong' : 'text-ink-secondary hover:bg-subtle hover:text-ink',
  );

function AccountMenu({ session: { admin } }: { session: AdminSession }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();

  const signOut = async () => {
    try {
      await api('POST /api/admin/auth/logout');
    } catch (error) {
      // Already signed out is as good as signed out.
      if (!isApiError(error, 'unauthenticated')) {
        toast.error('Could not sign out', { description: errorMessage(error) });
        return;
      }
    }
    // Leave first: emptying the cache under a mounted page would make it fetch again.
    await navigate('/admin/login');
    queryClient.removeQueries({ queryKey: queryKeys.admin });
  };

  return (
    <DropdownMenu
      align="end"
      className="w-60"
      trigger={
        <Button variant="ghost" className="-mr-3 max-w-60">
          <span className="sr-only">Account menu, </span>
          <span className="truncate">{admin.name}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0" />
        </Button>
      }
    >
      <MenuLabel>
        <span className="block truncate font-medium text-ink">{admin.name}</span>
        <span className="block truncate">{admin.email}</span>
      </MenuLabel>
      <MenuSeparator />
      <MenuItem icon={UserRound} to="/admin/account">
        Account
      </MenuItem>
      <MenuItem icon={LogOut} onSelect={signOut}>
        Sign out
      </MenuItem>
    </DropdownMenu>
  );
}
