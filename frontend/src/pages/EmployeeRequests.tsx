import { useState } from 'react';
import { useDocumentTitle } from '../lib/hooks';
import { PageHeader, Tabs } from '../components/ui';
import { EmployeeRequestList, useEmployeeRequests } from '../components/EmployeeRequestList';

/** Where the Data Analyst and the Super Admin decide which employees move to another head. */
export default function EmployeeRequests() {
  useDocumentTitle('Employee Requests');
  const { rows, error, load } = useEmployeeRequests();
  const [tab, setTab] = useState('waiting');
  const waiting = rows?.filter((r) => r.status === 'pending') ?? null;
  return (
    <div className="space-y-4">
      <PageHeader title="Employee Requests" description="Heads ask here for an employee from another department, or report that somebody resigned. Nothing changes until you approve." />
      <div className="touch">
        <Tabs ariaLabel="Requests" value={tab} onChange={setTab} tabs={[{ value: 'waiting', label: 'Waiting', count: waiting?.length || undefined }, { value: 'done', label: 'Decided' }]} />
      </div>
      <EmployeeRequestList showStore error={error} reload={load} rows={tab === 'waiting' ? waiting : rows?.filter((r) => r.status !== 'pending') ?? null}
        empty={tab === 'waiting' ? { title: 'Nothing is waiting', description: 'New requests from section and department heads appear here.' } : { title: 'No decided requests yet', description: 'Approved and refused requests are kept here.' }} />
    </div>
  );
}
