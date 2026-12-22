import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../../lib/clipboard';
import { Button, IconButton, type ButtonSize, type ButtonVariant } from './Button';
import { useToast } from './Toast';

export interface CopyButtonProps {
  /** The text to copy. */
  value: string;
  /** What it copies, as the button text (or the accessible name with `iconOnly`): "Copy link". */
  label?: string;
  iconOnly?: boolean;
  size?: Exclude<ButtonSize, 'lg'>;
  variant?: ButtonVariant;
  className?: string;
}

/** Copies text and confirms in place for two seconds. */
export function CopyButton({
  value,
  label = 'Copy',
  iconOnly,
  size = 'md',
  variant,
  className,
}: CopyButtonProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    if (!(await copyText(value))) {
      toast.error('The browser did not allow copying', {
        description: 'Select the text and copy it by hand.',
      });
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };

  const icon = copied ? Check : Copy;
  return (
    <>
      {iconOnly ? (
        <IconButton
          label={label}
          icon={icon}
          size={size}
          variant={variant}
          className={className}
          onClick={copy}
        />
      ) : (
        <Button icon={icon} size={size} variant={variant} className={className} onClick={copy}>
          {copied ? 'Copied' : label}
        </Button>
      )}
      <span role="status" className="sr-only">
        {copied ? 'Copied' : ''}
      </span>
    </>
  );
}
