import { SettingsPage } from '../settings/SettingsPage';
import { TestGate } from '../useTest';

export default function SettingsTab() {
  return <TestGate>{(test) => <SettingsPage key={test.id} test={test} />}</TestGate>;
}
