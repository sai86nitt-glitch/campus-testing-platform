import { Outlet, ScrollRestoration, useNavigation } from 'react-router';
import { ConfirmProvider } from './ui/ConfirmDialog';
import { ProgressBar } from './ui/ProgressBar';
import { ToastProvider } from './ui/Toast';

/** Wraps every page. The providers sit inside the router so toasts and dialogs can contain links. */
export function RootLayout() {
  const navigation = useNavigation();
  return (
    <ToastProvider>
      <ConfirmProvider>
        {navigation.state === 'loading' && (
          // The next page's code is downloading. Appears only when that takes a noticeable moment.
          <div className="fixed inset-x-0 top-0 z-50 animate-[fade-in_100ms_200ms_backwards]">
            <ProgressBar label="Loading page" size="thin" />
          </div>
        )}
        <Outlet />
        <ScrollRestoration />
      </ConfirmProvider>
    </ToastProvider>
  );
}
