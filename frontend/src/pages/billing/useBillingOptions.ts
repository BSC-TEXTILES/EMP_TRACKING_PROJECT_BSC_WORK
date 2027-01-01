import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

export interface BillingSection { id: number; name: string; locationId: number }
export interface BillingOptions {
  locations: { id: number; code: string; name: string }[];
  sections: BillingSection[];
  employees: { id: number; employeeCode: string; fullName: string }[];
  /** Sections this person may upload bills for: a head only their own. */
  uploadSectionIds: number[];
  defaultSectionId: number | null;
  canView: boolean;
}

const EMPTY: BillingOptions = { locations: [], sections: [], employees: [], uploadSectionIds: [], defaultSectionId: null, canView: false };

/** The stores, sections and people to choose from on the billing pages. */
export function useBillingOptions(): BillingOptions {
  const [options, setOptions] = useState(EMPTY);
  useEffect(() => {
    let live = true;
    api.get<BillingOptions>('/billing/options').then((res) => { if (live) setOptions(res); }, () => undefined);
    return () => { live = false; };
  }, []);
  return options;
}

/** A section with its store in front, when there is more than one store to choose from. */
export const sectionLabel = (section: BillingSection, locations: BillingOptions['locations']): string => {
  const store = locations.length > 1 ? locations.find((l) => l.id === section.locationId) : undefined;
  return store ? `${store.code} – ${section.name}` : section.name;
};
