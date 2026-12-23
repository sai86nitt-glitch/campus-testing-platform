import type { ReactNode } from 'react';
import { isRouteErrorResponse, useRouteError, type To } from 'react-router';
import { errorMessage } from '../lib/forms';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { Button } from './ui/Button';

function MessagePage({ title, children, action }: { title: string; children: string; action?: ReactNode }) {
  useDocumentTitle(title);
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center px-6 text-center">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-ink-secondary">{children}</p>
      {action && <div className="mt-6">{action}</div>}
    </main>
  );
}

/** `home` is offered only inside the console: a candidate has no other page to go to. */
export function NotFoundPage({ home }: { home?: { to: To; label: string } }) {
  return (
    <MessagePage title="Page not found" action={home && <Button to={home.to}>{home.label}</Button>}>
      {home
        ? 'There is nothing at this address. The link may be old or mistyped.'
        : 'There is nothing at this address. Check that you opened the complete link you were given.'}
    </MessagePage>
  );
}

/** Browsers word a failed `import()` differently; all of them mention the module or script. */
function isChunkLoadError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    /dynamically imported module|importing a module script|module script failed/i.test(error.message)
  );
}

export function RouteErrorPage() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  const reload = (
    <Button variant="primary" onClick={() => window.location.reload()}>
      Reload the page
    </Button>
  );
  if (isChunkLoadError(error)) {
    // Either the network dropped or a new version was deployed and the old files are gone.
    return (
      <MessagePage title="This page could not be loaded" action={reload}>
        Check your internet connection, then reload the page.
      </MessagePage>
    );
  }
  return (
    <MessagePage title="Something went wrong" action={reload}>
      {errorMessage(error)}
    </MessagePage>
  );
}
