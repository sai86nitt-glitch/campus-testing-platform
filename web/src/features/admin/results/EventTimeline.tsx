import { useMemo, useState } from 'react';
import { eventDef, SEVERITIES, type Severity } from '../../../../../shared/proctor';
import type { AttemptReport, ProctorEvent } from '../../../../../shared/types';
import {
  Badge,
  EmptyState,
  RadioGroup,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '../../../components/ui';
import { formatDateTimeSeconds, formatTime } from '../../../lib/format';
import { Pagination } from './Pagination';
import { eventDetails, eventDuration, eventOffset, questionLabel, SEVERITY_LOOK } from './wording';

const PAGE_SIZE = 200;
type SeverityFilter = 'all' | Severity;

export function EventTimeline({
  report,
  onOpenQuestion,
}: {
  report: AttemptReport;
  onOpenQuestion: (questionId: number) => void;
}) {
  const { events, attempt, answers } = report;
  const [severity, setSeverity] = useState<SeverityFilter>('all');
  const [page, setPage] = useState(1);
  const submitted = attempt.status === 'submitted';

  const questions = useMemo(
    () =>
      new Map(
        answers.map(({ question }, index) => [
          question.id,
          { number: index + 1, label: questionLabel(question) },
        ]),
      ),
    [answers],
  );
  const count = (wanted: Severity) => events.filter((event) => event.severity === wanted).length;
  const visible = severity === 'all' ? events : events.filter((event) => event.severity === severity);
  const current = Math.min(page, Math.max(1, Math.ceil(visible.length / PAGE_SIZE)));
  const shown = visible.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <>
      <RadioGroup<SeverityFilter>
        label="Show"
        hideLabel
        orientation="horizontal"
        value={severity}
        onValueChange={(value) => {
          setSeverity(value);
          setPage(1);
        }}
        options={[
          { value: 'all', label: `All events (${events.length})` },
          ...SEVERITIES.map((value) => ({
            value,
            label: `${SEVERITY_LOOK[value].plural} (${count(value)})`,
          })),
        ]}
        className="mb-4"
      />
      {visible.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface">
          <EmptyState
            title={
              severity === 'all' ? 'No events recorded' : `No ${SEVERITY_LOOK[severity].plural.toLowerCase()}`
            }
            description="Nothing of this kind was recorded during the test."
          />
        </div>
      ) : (
        <Table label="Event timeline">
          <TableHead>
            <TableRow>
              <Th>Time</Th>
              <Th numeric>From start</Th>
              <Th>Event</Th>
              <Th>Severity</Th>
              <Th numeric>Duration</Th>
              <Th>Question on screen</Th>
              <Th>Details</Th>
            </TableRow>
          </TableHead>
          <TableBody>
            {shown.map((event) => (
              <EventRow
                key={event.id}
                event={event}
                startedAt={attempt.startedAt}
                submitted={submitted}
                question={event.questionId === null ? undefined : questions.get(event.questionId)}
                onOpenQuestion={onOpenQuestion}
              />
            ))}
          </TableBody>
        </Table>
      )}
      <Pagination page={current} pageSize={PAGE_SIZE} total={visible.length} noun="events" onPage={setPage} />
    </>
  );
}

function EventRow({
  event,
  startedAt,
  submitted,
  question,
  onOpenQuestion,
}: {
  event: ProctorEvent;
  startedAt: number;
  submitted: boolean;
  question: { number: number; label: string } | undefined;
  onOpenQuestion: (questionId: number) => void;
}) {
  const look = SEVERITY_LOOK[event.severity];
  const duration = eventDuration(event, submitted);
  // A test around midnight, or one reopened the next day.
  const otherDay = new Date(event.occurredAt).toDateString() !== new Date(startedAt).toDateString();
  return (
    <TableRow>
      <Td className="whitespace-nowrap tabular-nums" title={formatDateTimeSeconds(event.occurredAt)}>
        {otherDay ? formatDateTimeSeconds(event.occurredAt) : formatTime(event.occurredAt)}
      </Td>
      <Td numeric className="whitespace-nowrap text-ink-secondary">
        {eventOffset(event, startedAt)}
      </Td>
      <Td className="min-w-52 font-medium">{eventDef(event.type).label}</Td>
      <Td>
        <Badge tone={look.tone}>{look.label}</Badge>
      </Td>
      <Td numeric className="whitespace-nowrap">
        {duration ?? <span className="text-ink-muted">–</span>}
      </Td>
      <Td>
        {question && event.questionId !== null ? (
          <button
            type="button"
            title={question.label}
            onClick={() => onOpenQuestion(event.questionId!)}
            className="block max-w-48 truncate rounded-sm text-left text-accent-strong hover:underline"
          >
            {question.number}. {question.label}
          </button>
        ) : (
          <span className="text-ink-muted">–</span>
        )}
      </Td>
      <Td className="min-w-56 break-words text-ink-secondary">{eventDetails(event)}</Td>
    </TableRow>
  );
}
