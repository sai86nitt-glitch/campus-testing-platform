import type { ReactNode } from 'react';
import { isMobileDevice } from '../../../../shared/device';
import type { ProctoringSettings } from '../../../../shared/types';
import { Alert } from '../../components/ui';
// The file itself, not engine/index: the landing page should not download the exam engine.
import { collectClientInfo, runSystemCheck } from '../exam/engine/device';

/** Students open the link on their phone first. Say early that the test itself needs a computer. */
export function PhoneNotice({
  proctoring,
  registering = false,
  children,
}: {
  proctoring: ProctoringSettings;
  registering?: boolean;
  /** How to get to a computer, e.g. a button that copies the link. */
  children?: ReactNode;
}) {
  if (!isMobileDevice(collectClientInfo())) return null;
  if (!runSystemCheck(proctoring).ok) {
    return (
      <Alert tone="warning" title="You need a laptop or desktop computer to take this test">
        {registering
          ? 'You can register here on your phone or tablet. Then open your personal page on a computer to start the test.'
          : 'You can read everything here, but the test does not start on a phone or tablet. Open your personal link on a computer.'}
        {children}
      </Alert>
    );
  }
  return (
    <Alert title="A laptop or desktop computer is easier">
      This test allows phones and tablets, but it is made for a large screen and a keyboard.
      {children}
    </Alert>
  );
}
