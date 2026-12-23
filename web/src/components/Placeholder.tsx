import { EmptyState } from './ui/EmptyState';

/** Stands in for a page that has not been built yet. Delete this file once nothing imports it. */
export function Placeholder({ name }: { name: string }) {
  return <EmptyState title={name} description="This page has not been built yet." />;
}
