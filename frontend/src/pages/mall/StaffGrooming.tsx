import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { Card, PageHeader, Skeleton } from '../../components/ui';
import StaffGroomingChecklist, { type GroomingTeam } from './StaffGroomingChecklist';

interface Structure {
  floors: { id: number; name: string; locationId: number | null }[];
  locations: { id: number; name: string; code: string }[];
}

/** Staff grooming for supervisors who do not conduct store audits, where it is one of the tabs. */
export default function StaffGrooming() {
  const { user } = useAuth();
  const [structure, setStructure] = useState<Structure | null>(null);
  const [teams, setTeams] = useState<GroomingTeam[] | null>(null);
  const [error, setError] = useState('');
  const isHead = Boolean(user?.headView);
  const [again, setAgain] = useState(0);
  useEffect(() => { const retry = () => { setError(''); setAgain((n) => n + 1); }; window.addEventListener('online', retry); return () => window.removeEventListener('online', retry); }, []);
  useEffect(() => { api.get<Structure>('/mall/structure').then(setStructure).catch((e) => setError(errorMessage(e))); }, [again]);
  // A head works team by team, as on their Attendance page.
  useEffect(() => { if (isHead) api.get<{ units: GroomingTeam[] }>('/store-org/my-section').then((r) => setTeams(r.units)).catch((e) => setError(errorMessage(e))); }, [isHead, again]);
  const setup = useMemo(() => {
    if (!structure) return null;
    const locations = structure.locations.filter((l) => l.code !== 'ALL');
    const own = locations.find((l) => l.id === user?.locationId);
    return { floors: structure.floors, locations, defaultLocationId: own?.id ?? locations[0]?.id ?? null };
  }, [structure, user?.locationId]);
  return (
    <div className="touch space-y-4">
      <PageHeader title="Staff Grooming" description="Daily grooming checks, shared with the attendance register." />
      {error && <Card className="card-pad text-sm text-red-700">{error}</Card>}
      {(!setup || (isHead && !teams)) && !error && <Card className="card-pad"><Skeleton lines={6} /></Card>}
      {setup && (!isHead || teams) && <StaffGroomingChecklist setup={setup} teams={teams?.length ? teams : undefined} />}
    </div>
  );
}
