import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';

export interface ConfirmOptions {
  /** A question naming the object: "Delete “Java basics”?" */
  title: ReactNode;
  /** What will happen, and whether it can be undone. */
  message?: ReactNode;
  /** The action as a verb: "Delete test", never "OK" or "Yes". */
  confirmLabel: string;
  cancelLabel?: string;
  /** `danger` for anything that destroys data: red button, focus starts on Cancel. */
  tone?: 'default' | 'danger';
}

export interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Keeps the dialog open with a busy button while the action runs. */
  loading?: boolean;
  /** Extra content under the message, such as an error from the action. */
  children?: ReactNode;
}

/** For a confirmation that stays open while its action runs. Most code is simpler with useConfirm(). */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'default',
  onConfirm,
  onCancel,
  loading = false,
  children,
}: ConfirmDialogProps) {
  const danger = tone === 'danger';
  return (
    <Dialog
      open={open}
      onClose={loading ? () => undefined : onCancel}
      role="alertdialog"
      size="sm"
      title={title}
      description={message}
      footer={
        <>
          <Button onClick={onCancel} disabled={loading} data-autofocus={danger ? '' : undefined}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={loading}
            data-autofocus={danger ? undefined : ''}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/** Hosts the dialog behind useConfirm(). Mounted once in main.tsx (and in the test render helper). */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOptions(null);
  }, []);

  const confirm = useCallback<Confirm>(
    (next) =>
      new Promise((resolve) => {
        // A second question replaces the first, which counts as cancelled.
        resolver.current?.(false);
        resolver.current = resolve;
        setOptions(next);
      }),
    [],
  );

  useEffect(() => () => resolver.current?.(false), []);

  return (
    <ConfirmContext value={confirm}>
      {children}
      {options && (
        <ConfirmDialog {...options} open onConfirm={() => settle(true)} onCancel={() => settle(false)} />
      )}
    </ConfirmContext>
  );
}

/**
 *   const confirm = useConfirm();
 *   if (await confirm({ title: 'Delete “Java basics”?', confirmLabel: 'Delete test', tone: 'danger' })) …
 */
export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error('useConfirm() needs a ConfirmProvider');
  return confirm;
}
