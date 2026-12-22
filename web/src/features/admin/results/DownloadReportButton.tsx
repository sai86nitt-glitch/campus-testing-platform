import { useMutation } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { ApiErrorBody } from '../../../../../shared/types';
import { Button, useToast } from '../../../components/ui';
import { downloadUrls } from '../../../lib/api';

/**
 * Fetches the workbook instead of linking to it: building it takes seconds for a big drive, and a plain link
 * shows neither that something is happening nor why it failed.
 */
async function downloadReport(testId: number): Promise<void> {
  let response: Response;
  let file: Blob;
  try {
    response = await fetch(downloadUrls.report(testId), { credentials: 'same-origin' });
    file = await response.blob();
  } catch {
    throw new Error('Could not reach the server. Check your internet connection and try again.');
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error('Your session has ended. Reload the page to sign in again.');
    throw new Error(await failureMessage(response.status, file));
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName(response.headers.get('Content-Disposition'));
  link.click();
  // The browser reads the file after the click handler returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function failureMessage(status: number, body: Blob): Promise<string> {
  try {
    const { error } = JSON.parse(await body.text()) as ApiErrorBody;
    if (error.message) return error.message;
  } catch {
    // Not the API's own error, for example a page from a proxy.
  }
  return `The server could not create the file (HTTP ${status}). Try again in a minute.`;
}

export function fileName(disposition: string | null): string {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '')?.[1];
  const plain = /filename="?([^";]+)"?/i.exec(disposition ?? '')?.[1];
  try {
    return (encoded && decodeURIComponent(encoded)) || plain || 'results.xlsx';
  } catch {
    return plain || 'results.xlsx';
  }
}

export function DownloadReportButton({ testId }: { testId: number }) {
  const toast = useToast();
  const download = useMutation({
    mutationFn: () => downloadReport(testId),
    onError: (error) => toast.error('Could not download the report', { description: error.message }),
  });
  return (
    <Button icon={Download} loading={download.isPending} onClick={() => download.mutate()}>
      {download.isPending ? 'Creating Excel report…' : 'Download Excel report'}
    </Button>
  );
}
