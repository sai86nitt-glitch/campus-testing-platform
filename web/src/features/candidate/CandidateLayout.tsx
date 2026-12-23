import { Outlet } from 'react-router';
import { useAppName } from '../../lib/appInfo';

/** Frame for the landing page and the personal link: the app name and nothing to get lost in. */
export default function CandidateLayout() {
  const appName = useAppName();
  return (
    <div className="flex min-h-dvh flex-col text-[15px] leading-normal">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-4xl items-center px-4 font-semibold sm:px-6">
          <span className="truncate">{appName}</span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <Outlet />
      </main>
    </div>
  );
}
