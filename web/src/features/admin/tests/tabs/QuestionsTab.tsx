import { useParams } from 'react-router';
import { ErrorState, LoadingArea } from '../../../../components/ui';
import { useQuestions, useTestDetail } from '../questions/data';
import { QuestionsPanel } from '../questions/QuestionsPanel';

export default function QuestionsTab() {
  const testId = Number(useParams().testId);
  const test = useTestDetail(testId);
  const questions = useQuestions(testId);

  // Data first: after a failed background refresh the last known questions stay on screen.
  if (test.data && questions.data) {
    return <QuestionsPanel key={testId} test={test.data} questions={questions.data} />;
  }
  const error = test.error ?? questions.error;
  if (error) {
    return (
      <ErrorState
        title="Could not load the questions"
        error={error}
        onRetry={() => {
          void test.refetch();
          void questions.refetch();
        }}
      />
    );
  }
  return <LoadingArea label="Loading questions" />;
}
