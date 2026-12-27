import { useDocumentTitle } from '../lib/hooks';
import { PageHeader } from '../components/ui';
import { EmployeeDocumentList } from '../components/EmployeeDocuments';

export default function EmployeeDocuments() {
  useDocumentTitle('Employee Documents');
  return (
    <div className="space-y-4">
      <PageHeader title="Employee Documents" description="ID card photo, Aadhaar card and bank passbook copy of every employee. Department heads add them from My Section." />
      <EmployeeDocumentList />
    </div>
  );
}
