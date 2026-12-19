import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, getActiveLocationId, setActiveLocationId } from '../lib/api';
import { useAuth } from './AuthContext';

export interface ScopedLocationOption {
  id: number;
  code: string;
  name: string;
  city?: string | null;
}

interface LocationContextValue {
  selectedLocationId: string;
  selectedLocation: ScopedLocationOption | null;
  availableLocations: ScopedLocationOption[];
  canSwitchLocation: boolean;
  locationVersion: number;
  setSelectedLocationId: (id: string) => void;
}

const LocationContext = createContext<LocationContextValue | null>(null);

export function LocationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [selectedLocationId, setSelectedState] = useState<string>(() => getActiveLocationId() ?? '');
  const [availableLocations, setAvailableLocations] = useState<ScopedLocationOption[]>([]);
  const [locationVersion, setLocationVersion] = useState(0);

  const loadLocations = useCallback(async () => {
    if (!user) {
      setAvailableLocations([]);
      return;
    }
    try {
      const res = await api.get<{ locations: ScopedLocationOption[] }>('/employees/allowed-locations');
      const filtered = (res.locations ?? []).filter((loc) => loc.code !== 'ALL');
      setAvailableLocations(filtered);
    } catch {
      const fallback = (user.allowedLocations ?? []).filter((loc) => loc.code !== 'ALL');
      if (fallback.length > 0) {
        setAvailableLocations(fallback);
      } else if (user.locationId && user.locationCode && user.locationCode !== 'ALL') {
        setAvailableLocations([{ id: user.locationId, code: user.locationCode, name: user.locationName ?? user.locationCode }]);
      } else {
        setAvailableLocations([]);
      }
    }
  }, [user]);

  useEffect(() => {
    void loadLocations();
  }, [loadLocations]);

  // Keep localStorage/API header validated against the user's permitted locations.
  useEffect(() => {
    if (!user) {
      setActiveLocationId(null);
      setSelectedState('');
      return;
    }
    if (availableLocations.length === 0) return;

    if (availableLocations.length === 1) {
      const onlyId = String(availableLocations[0].id);
      if (selectedLocationId !== onlyId) {
        setActiveLocationId(onlyId);
        setSelectedState(onlyId);
        setLocationVersion((v) => v + 1);
      }
      return;
    }

    if (selectedLocationId && !availableLocations.some((l) => String(l.id) === selectedLocationId)) {
      setActiveLocationId(null);
      setSelectedState('');
      setLocationVersion((v) => v + 1);
    }
  }, [user, availableLocations, selectedLocationId]);

  const setSelectedLocationId = useCallback((rawId: string) => {
    const normalized = rawId && rawId !== 'all' ? String(rawId) : '';
    setActiveLocationId(normalized || null);
    setSelectedState(normalized);
    setLocationVersion((v) => v + 1);
    window.dispatchEvent(new CustomEvent('app:refresh'));
  }, []);

  const selectedLocation = useMemo(
    () => availableLocations.find((l) => String(l.id) === selectedLocationId) ?? null,
    [availableLocations, selectedLocationId],
  );

  const value = useMemo<LocationContextValue>(
    () => ({
      selectedLocationId,
      selectedLocation,
      availableLocations,
      canSwitchLocation: availableLocations.length > 1,
      locationVersion,
      setSelectedLocationId,
    }),
    [selectedLocationId, selectedLocation, availableLocations, locationVersion, setSelectedLocationId],
  );

  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>;
}

export function useLocationScope(): LocationContextValue {
  const ctx = useContext(LocationContext);
  if (!ctx) throw new Error('useLocationScope must be used inside LocationProvider');
  return ctx;
}
