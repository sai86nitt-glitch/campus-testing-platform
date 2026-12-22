import type { ReactElement } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider, type RouteObject } from 'react-router';
import { RootLayout } from '../components/RootLayout';
import { createQueryClient, queryKeys } from '../lib/queryClient';
import { AdminSessionContext, watchSession, type AdminSession } from '../lib/session';
import { routes as appRoutes } from '../router';
import { TEST_SESSION } from './mockApi';

export interface RenderOptions {
  /** Address to start at. Default "/". */
  at?: string;
  /** Route pattern of the element under test, so useParams() works: "/admin/tests/:testId". Default: any path. */
  path?: string;
  /** The admin returned by useCurrentAdmin(). Default: the owner in TEST_SESSION; null for signed out. */
  session?: AdminSession | null;
}

function renderRoutes(routes: RouteObject[], at: string, session: AdminSession | null) {
  const queryClient = createQueryClient();
  // Retries wait for seconds; a test wants the error now.
  queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });
  if (session) queryClient.setQueryData(queryKeys.session, session);
  // Never unsubscribed: the query client goes away with the test file.
  watchSession(queryClient);
  const router = createMemoryRouter(routes, { initialEntries: [at] });
  const user = userEvent.setup();
  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...result, user, router, queryClient };
}

export type TestRender = RenderResult & {
  user: UserEvent;
  router: ReturnType<typeof createMemoryRouter>;
  queryClient: ReturnType<typeof createQueryClient>;
};

/** Renders one component with everything pages rely on: router, queries, toasts, confirm dialogs, session. */
export function renderWithProviders(ui: ReactElement, options: RenderOptions = {}): TestRender {
  const { at = '/', path = '*', session = TEST_SESSION } = options;
  return renderRoutes(
    [
      {
        element: <RootLayout />,
        children: [
          {
            element: (
              <AdminSessionContext value={session}>
                <Outlet />
              </AdminSessionContext>
            ),
            children: [
              { path, element: ui },
              // So a page that navigates away can be followed: assert on router.state.location.
              ...(path === '*' ? [] : [{ path: '*', element: null }]),
            ],
          },
        ],
      },
    ],
    at,
    session,
  );
}

/** Renders the real app (route table, layouts, session check) at an address. Answer its requests with mockApi. */
export function renderApp(at: string): TestRender {
  return renderRoutes(appRoutes, at, null);
}
