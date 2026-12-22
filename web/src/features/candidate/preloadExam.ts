/**
 * Fetches the exam page's code ahead of time. The timer starts with the click on Start, so on a slow connection
 * nobody should spend the first minute of the test waiting for a download.
 */
export function preloadExamPage(): void {
  import('../exam/ExamPage').catch(() => {
    // Offline or not found: the router loads it again on navigation and reports the failure there.
  });
}
