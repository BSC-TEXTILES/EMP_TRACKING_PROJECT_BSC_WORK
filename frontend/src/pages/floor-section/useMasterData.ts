import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useSocketEvent } from '../../contexts/RealtimeContext';
import type { DepartmentRow, DesignationRow, FloorRow, LocationRow, MasterData, SectionRow, Summary } from './types';

/** Notifies other screens in this tab (e.g. Employee Master) that master data changed. */
export function announceStructureChange(): void {
  window.dispatchEvent(new CustomEvent('org:synced'));
}

/**
 * Loads every master list the module needs, including inactive records, and
 * reloads when anyone changes the structure or employee assignments.
 */
export function useMasterData() {
  const [data, setData] = useState<MasterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [summary, locations, floors, sections, departments, designations] = await Promise.all([
        api.get<Summary>('/store-org/summary'),
        api.get<{ locations: LocationRow[] }>('/store-org/locations?includeInactive=true'),
        api.get<{ floors: FloorRow[] }>('/store-org/floors?includeInactive=true'),
        api.get<{ sections: SectionRow[] }>('/store-org/sections?includeInactive=true'),
        api.get<{ departments: DepartmentRow[] }>('/store-org/departments?includeInactive=true'),
        api.get<{ designations: DesignationRow[] }>('/store-org/designations?includeInactive=true'),
      ]);
      setData({
        summary,
        locations: locations.locations,
        floors: floors.floors,
        sections: sections.sections,
        departments: departments.departments,
        designations: designations.designations,
      });
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // Bursts of socket events (a bulk assignment emits several) collapse into one reload.
  const scheduleReload = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void load(), 300);
  }, [load]);

  useEffect(() => {
    void load();
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [load]);

  useSocketEvent('org:structure-updated', scheduleReload);
  useSocketEvent('employees:updated', scheduleReload);
  useSocketEvent('hierarchy:updated', scheduleReload);

  const retry = useCallback(() => {
    setLoading(true);
    void load();
  }, [load]);

  return { data, loading, error, reload: load, retry };
}
