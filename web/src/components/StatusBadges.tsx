import type { TestStatus } from '../../../shared/constants';
import type { IntegrityRating } from '../../../shared/types';
import { Badge, type Tone } from './ui';

const TEST_STATUS: Record<TestStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  published: { label: 'Published', tone: 'success' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export function TestStatusBadge({ status }: { status: TestStatus }) {
  const { label, tone } = TEST_STATUS[status];
  return (
    <Badge tone={tone} dot>
      {label}
    </Badge>
  );
}

const INTEGRITY: Record<IntegrityRating, { label: string; tone: Tone }> = {
  clean: { label: 'Clean', tone: 'success' },
  review: { label: 'Review', tone: 'warning' },
  suspicious: { label: 'Suspicious', tone: 'danger' },
};

export function IntegrityBadge({ rating }: { rating: IntegrityRating }) {
  const { label, tone } = INTEGRITY[rating];
  return <Badge tone={tone}>{label}</Badge>;
}
