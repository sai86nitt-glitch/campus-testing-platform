import type { ComponentType } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { LoadingArea } from './components/ui/Spinner';
import { NotFoundPage, RouteErrorPage } from './components/RouteErrorPage';
import { RootLayout } from './components/RootLayout';

/**
 * Every page is its own chunk, so the exam does not download the admin console and the other way round.
 * A page file default-exports its component; nothing else about it is known here.
 */
const page = (load: () => Promise<{ default: ComponentType }>) => async () => ({
  Component: (await load()).default,
});

const errorElement = <RouteErrorPage />;

/** The full route table. Pages are filled in under features/; this file rarely changes. */
export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    errorElement,
    hydrateFallbackElement: <LoadingArea className="min-h-dvh" />,
    children: [
      {
        // Second boundary: an error in a page keeps RootLayout (toasts, dialogs) mounted.
        errorElement,
        children: [
          { path: '/', element: <Navigate to="/admin" replace /> },

          { path: '/admin/login', lazy: page(() => import('./features/admin/LoginPage')) },
          {
            path: '/admin',
            lazy: page(() => import('./features/admin/AdminLayout')),
            children: [
              {
                // Third boundary: an error in an admin page keeps the navigation bar.
                errorElement,
                children: [
                  { index: true, lazy: page(() => import('./features/admin/tests/TestsPage')) },
                  {
                    path: 'tests/:testId',
                    lazy: page(() => import('./features/admin/tests/TestWorkspace')),
                    children: [
                      { index: true, lazy: page(() => import('./features/admin/tests/tabs/OverviewTab')) },
                      {
                        path: 'questions',
                        lazy: page(() => import('./features/admin/tests/tabs/QuestionsTab')),
                      },
                      {
                        path: 'candidates',
                        lazy: page(() => import('./features/admin/tests/tabs/CandidatesTab')),
                      },
                      { path: 'results', lazy: page(() => import('./features/admin/results/ResultsTab')) },
                      {
                        path: 'settings',
                        lazy: page(() => import('./features/admin/tests/tabs/SettingsTab')),
                      },
                    ],
                  },
                  {
                    // A sibling of the workspace, not a child: the report has its own header and no tabs.
                    path: 'tests/:testId/attempts/:attemptId',
                    lazy: page(() => import('./features/admin/results/AttemptReportPage')),
                  },
                  { path: 'account', lazy: page(() => import('./features/admin/AccountPage')) },
                  { path: 'team', lazy: page(() => import('./features/admin/TeamPage')) },
                  { path: 'python', lazy: page(() => import('./features/admin/tools/PythonCheckPage')) },
                  { path: '*', element: <NotFoundPage home={{ to: '/admin', label: 'Go to tests' }} /> },
                ],
              },
            ],
          },

          {
            lazy: page(() => import('./features/candidate/CandidateLayout')),
            children: [
              { path: '/t/:shareToken', lazy: page(() => import('./features/candidate/LandingPage')) },
              { path: '/c/:inviteToken', lazy: page(() => import('./features/candidate/CandidateHomePage')) },
            ],
          },
          // No layout: the exam owns the whole screen.
          { path: '/c/:inviteToken/exam', lazy: page(() => import('./features/exam/ExamPage')) },

          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
