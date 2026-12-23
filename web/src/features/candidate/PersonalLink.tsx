import { useNavigate } from 'react-router';
import { Alert, Button, CopyButton } from '../../components/ui';
import { candidateHomePath, forgetPersonalLink, landingPath } from './personalLink';

export const personalUrl = (inviteToken: string) => window.location.origin + candidateHomePath(inviteToken);

/** Right after registering: this page is the only way back to the test. */
export function RegisteredNotice({ inviteToken }: { inviteToken: string }) {
  return (
    <Alert tone="success" role="status" title="You are registered. Keep the link to this page.">
      <p className="max-w-prose">
        It is your personal link, and you need it to start the test or to come back to it. Save it as a
        bookmark or send it to yourself. Do not share it: anyone who has it can take the test in your name.
      </p>
      <CopyButton value={personalUrl(inviteToken)} label="Copy personal link" size="sm" className="mt-3" />
    </Alert>
  );
}

export function PersonalLinkReminder({ inviteToken }: { inviteToken: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-ink-secondary">
      <p className="min-w-0 flex-1 basis-72">
        This page is your personal page. Keep its link to come back, and do not share it.
      </p>
      <CopyButton value={personalUrl(inviteToken)} label="Copy personal link" size="sm" />
    </div>
  );
}

/**
 * Lab computers are shared: the share link leads to the last person who registered here, so the next student
 * needs a way out. Only offered when this browser registered through a share link.
 */
export function AnotherPerson({ shareToken, question }: { shareToken: string; question: string }) {
  const navigate = useNavigate();
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-ink-secondary">
      {question}
      <Button
        size="sm"
        onClick={() => {
          forgetPersonalLink(shareToken);
          void navigate(landingPath(shareToken));
        }}
      >
        Register another person
      </Button>
    </p>
  );
}
