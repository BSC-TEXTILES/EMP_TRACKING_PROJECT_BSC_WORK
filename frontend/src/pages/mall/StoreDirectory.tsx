import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Card, Field, Modal, PageHeader, ProgressBar, Skeleton } from '../../components/ui';

interface DirectoryItem {
  id: number;
  canEdit: boolean;
  name: string;
  imageUrl: string | null;
  videoUrl: string | null;
  notes: string | null;
}

interface DirectorySection {
  id: number;
  department: string | null;
  canEdit: boolean;
  slug: string;
  name: string;
  items: DirectoryItem[];
}

interface DirectoryFloor {
  id: number;
  slug: string;
  level: string;
  title: string;
  description: string;
  icon: string;
  imageUrl: string | null;
  sections: DirectorySection[];
}

interface DirectoryResponse {
  canManage: boolean;
  /** Heads add sections and products and change their own; managers change and remove everything. */
  canAdd: boolean;
  departments: string[];
  completionPercent: number;
  progress: Record<number, boolean>;
  floors: DirectoryFloor[];
}

export default function StoreDirectory() {
  const toast = useToast();
  const [data, setData] = useState<DirectoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [adminMode, setAdminMode] = useState(false);

  const [selectedFloorId, setSelectedFloorId] = useState<number | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'floor_wise' | 'department_wise'>('cards');
  const [sortBy, setSortBy] = useState<'default' | 'az' | 'za' | 'count_desc'>('az');

  // Modals
  const [activeItem, setActiveItem] = useState<DirectoryItem | null>(null);
  const [addFloorOpen, setAddFloorOpen] = useState(false);
  const [floorForm, setFloorForm] = useState({ level: '', title: '', description: '', imageUrl: '' });

  const [addSectionOpen, setAddSectionOpen] = useState(false);
  const [sectionName, setSectionName] = useState('');
  const [sectionDepartment, setSectionDepartment] = useState('');
  const [renaming, setRenaming] = useState<DirectorySection | null>(null);

  const [itemModal, setItemModal] = useState<{ mode: 'add' | 'edit'; item?: DirectoryItem } | null>(null);
  const [itemForm, setItemForm] = useState({ name: '', imageUrl: '', videoUrl: '', notes: '' });
  const [busy, setBusy] = useState(false);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<DirectoryResponse>('/mall/directory');
      setData(res);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const currentFloor = useMemo(
    () => data?.floors.find((f) => f.id === selectedFloorId) ?? null,
    [data, selectedFloorId],
  );

  const currentSection = useMemo(
    () => currentFloor?.sections.find((s) => s.id === selectedSectionId) ?? null,
    [currentFloor, selectedSectionId],
  );

  const sortedFloors = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? data.floors.filter(
          (f) =>
            f.level.toLowerCase().includes(q) ||
            f.title.toLowerCase().includes(q) ||
            f.sections.some(
              (s) =>
                s.name.toLowerCase().includes(q) ||
                s.items.some((i) => i.name.toLowerCase().includes(q)),
            ),
        )
      : [...data.floors];
    if (sortBy === 'az') return list.sort((a, b) => a.level.localeCompare(b.level));
    if (sortBy === 'za') return list.sort((a, b) => b.level.localeCompare(a.level));
    if (sortBy === 'count_desc') return list.sort((a, b) => b.sections.length - a.sections.length);
    return list;
  }, [data, search, sortBy]);

  const sortedSections = useMemo(() => {
    if (!currentFloor) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? currentFloor.sections.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.items.some((i) => i.name.toLowerCase().includes(q)),
        )
      : [...currentFloor.sections];
    if (sortBy === 'az') return list.sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'za') return list.sort((a, b) => b.name.localeCompare(a.name));
    if (sortBy === 'count_desc') return list.sort((a, b) => b.items.length - a.items.length);
    return list;
  }, [currentFloor, search, sortBy]);

  const byDepartment = useMemo(() => {
    const q = search.trim().toLowerCase();
    const none = 'Other sections';
    const groups = new Map<string, { floor: DirectoryFloor; section: DirectorySection }[]>();
    for (const floor of data?.floors ?? []) {
      for (const section of floor.sections) {
        const name = section.department ?? none;
        if (q && ![name, section.name, ...section.items.map((i) => i.name)].some((t) => t.toLowerCase().includes(q))) continue;
        groups.set(name, [...(groups.get(name) ?? []), { floor, section }]);
      }
    }
    return [...groups.entries()].sort((a, b) => Number(a[0] === none) - Number(b[0] === none) || a[0].localeCompare(b[0]));
  }, [data, search]);

  const filteredItems = useMemo(() => {
    if (!currentSection) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? currentSection.items.filter((i) => i.name.toLowerCase().includes(q))
      : [...currentSection.items];
    if (sortBy === 'za') return list.sort((a, b) => b.name.localeCompare(a.name));
    if (sortBy === 'default') return list;
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }, [currentSection, search, sortBy]);

  const handleToggleProgress = async (floorId: number) => {
    if (!data) return;
    const next = !data.progress[floorId];
    try {
      await api.post(`/mall/directory/floors/${floorId}/progress`, { completed: next });
      toast.success(next ? 'Floor marked as reviewed.' : 'Floor review status cleared.');
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleCreateFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/mall/directory/floors', floorForm);
      toast.success('Floor added to Store Directory.');
      setAddFloorOpen(false);
      setFloorForm({ level: '', title: '', description: '', imageUrl: '' });
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteFloor = async (floorId: number) => {
    if (!window.confirm('Delete this floor and all its departments/items?')) return;
    try {
      await api.del(`/mall/directory/floors/${floorId}`);
      toast.success('Floor deleted.');
      if (selectedFloorId === floorId) {
        setSelectedFloorId(null);
        setSelectedSectionId(null);
      }
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleCreateSection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentFloor) return;
    setBusy(true);
    try {
      if (renaming) await api.patch(`/mall/directory/sections/${renaming.id}`, { name: sectionName, department: sectionDepartment || null });
      else await api.post('/mall/directory/sections', { floorId: currentFloor.id, name: sectionName, department: sectionDepartment || null });
      toast.success(renaming ? 'Name changed.' : 'Section added.');
      setAddSectionOpen(false);
      setSectionName('');
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSection = async (sectionId: number) => {
    if (!window.confirm('Delete this department and its product list?')) return;
    try {
      await api.del(`/mall/directory/sections/${sectionId}`);
      toast.success('Department deleted.');
      if (selectedSectionId === sectionId) setSelectedSectionId(null);
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const openItemModal = (mode: 'add' | 'edit', item?: DirectoryItem) => {
    setItemForm({
      name: item?.name ?? '',
      imageUrl: item?.imageUrl ?? '',
      videoUrl: item?.videoUrl ?? '',
      notes: item?.notes ?? '',
    });
    setItemModal({ mode, item });
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSection || !itemModal) return;
    setBusy(true);
    try {
      if (itemModal.mode === 'add') {
        await api.post('/mall/directory/items', { sectionId: currentSection.id, ...itemForm });
        toast.success('Product added.');
      } else if (itemModal.item) {
        await api.patch(`/mall/directory/items/${itemModal.item.id}`, itemForm);
        toast.success('Product updated.');
      }
      setItemModal(null);
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteItem = async (itemId: number) => {
    if (!window.confirm('Remove this product from the department?')) return;
    try {
      await api.del(`/mall/directory/items/${itemId}`);
      toast.success('Product removed.');
      await loadDirectory();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (loading && !data) {
    return (
      <div className="w-full space-y-4">
        <PageHeader title="Store Directory & Catalog" description="Floor layouts, department sections, and product training knowledge" />
        <Skeleton lines={8} />
      </div>
    );
  }

  return (
    <div className="touch w-full space-y-4">
      <PageHeader
        title="Store Directory & Product Knowledge"
        description="Browse showroom floors, department counters, product categories, and staff onboarding training."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {currentFloor && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => {
                  if (currentSection) {
                    setSelectedSectionId(null);
                    setSearch('');
                  } else {
                    setSelectedFloorId(null);
                  }
                }}
              >
                {currentSection ? `Back to ${currentFloor.level}` : 'All Floors'}
              </button>
            )}
            {data?.canAdd && (
              <button
                type="button"
                className={adminMode ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                onClick={() => setAdminMode((v) => !v)}
              >
                {adminMode ? 'Finish editing' : 'Add or edit'}
              </button>
            )}
          </div>
        }
      />

      {/* Breadcrumb + Completion bar */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
            <button
              type="button"
              className="hover:text-brand-700"
              onClick={() => {
                setSelectedFloorId(null);
                setSelectedSectionId(null);
                setSearch('');
              }}
            >
              Floor Directory
            </button>
            {currentFloor && (
              <>
                <span>/</span>
                <button
                  type="button"
                  className="hover:text-brand-700"
                  onClick={() => {
                    setSelectedSectionId(null);
                    setSearch('');
                  }}
                >
                  {currentFloor.level}
                </button>
              </>
            )}
            {currentSection && (
              <>
                <span>/</span>
                <span className="font-semibold text-brand-900">{currentSection.name}</span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {!currentFloor && (
              <div className="flex max-w-full flex-wrap rounded-md border border-ink-300 bg-ink-50 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                    viewMode === 'cards' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                  }`}
                >
                  Floor Cards
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('floor_wise')}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                    viewMode === 'floor_wise' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                  }`}
                >
                  Floor-wise View
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('department_wise')}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                    viewMode === 'department_wise' ? 'bg-brand-700 text-white' : 'text-ink-600 hover:text-ink-900'
                  }`}
                >
                  Department-wise
                </button>
              </div>
            )}
            <select
              aria-label="Sort store directory"
              className="input h-8 w-auto py-0 text-xs"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'default' | 'az' | 'za' | 'count_desc')}
            >
              <option value="default">Sort: Default Order</option>
              <option value="az">Sort: A – Z</option>
              <option value="za">Sort: Z – A</option>
              <option value="count_desc">Sort: Most Items</option>
            </select>
            <input
              type="search"
              className="input h-8 w-48 py-0 text-xs max-sm:w-full"
              placeholder="Search floors, depts, products…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="w-44">
              <ProgressBar
                value={data?.completionPercent ?? 0}
                tone={(data?.completionPercent ?? 0) >= 100 ? 'success' : 'brand'}
                label="Onboarding"
              />
            </div>
          </div>
        </div>
      </Card>

      {/* Level 1: All Floors Grid or Floor-wise View */}
      {!currentFloor && data && viewMode === 'floor_wise' && (
        <div className="space-y-4">
          {sortedFloors.map((floor) => {
            const mastered = Boolean(data.progress[floor.id]);
            return (
              <Card key={floor.id} className="p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-semibold text-ink-900">{floor.level} · {floor.title}</h2>
                      <Badge tone={mastered ? 'success' : 'neutral'}>{mastered ? 'Mastered' : 'In Progress'}</Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-500">{floor.description}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void handleToggleProgress(floor.id)}
                    >
                      {mastered ? '✓ Mastered' : 'Mark Reviewed'}
                    </button>
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      onClick={() => setSelectedFloorId(floor.id)}
                    >
                      Open Floor →
                    </button>
                  </div>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {floor.sections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => {
                        setSelectedFloorId(floor.id);
                        setSelectedSectionId(sec.id);
                      }}
                      className="flex items-center justify-between rounded-md border border-ink-200 bg-ink-50/60 px-3 py-2.5 text-left transition hover:border-brand-500 hover:bg-white"
                    >
                      <span className="truncate text-sm font-medium text-ink-800">{sec.name}</span>
                      <Badge tone="neutral">{sec.items.length}</Badge>
                    </button>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {!currentFloor && data && viewMode === 'department_wise' && (
        <div className="space-y-4">
          {byDepartment.map(([department, list]) => (
            <Card key={department} className="p-4 sm:p-5">
              <h2 className="text-base font-semibold text-ink-900">{department}</h2>
              <p className="mb-3 text-sm text-ink-600">{list.length} {list.length === 1 ? 'section' : 'sections'}, {list.reduce((n, x) => n + x.section.items.length, 0)} items</p>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {list.map(({ floor, section }) => (
                  <button key={section.id} type="button" onClick={() => { setSelectedFloorId(floor.id); setSelectedSectionId(section.id); }}
                    className="flex min-h-14 items-center justify-between gap-2 rounded-md border border-ink-200 bg-ink-50/60 px-3 py-2 text-left hover:border-brand-500">
                    <span className="min-w-0"><span className="block break-words text-sm font-medium text-ink-900">{section.name}</span><span className="block text-xs text-ink-600">{floor.level}</span></span>
                    <Badge tone="neutral">{section.items.length}</Badge>
                  </button>
                ))}
              </div>
            </Card>
          ))}
          {byDepartment.length === 0 && <Card className="p-6 text-center text-sm text-ink-600">Nothing matches your search.</Card>}
        </div>
      )}

      {!currentFloor && data && viewMode === 'cards' && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {sortedFloors.map((floor) => {
            const mastered = Boolean(data.progress[floor.id]);
            return (
              <Card key={floor.id} className="flex flex-col justify-between p-4 transition hover:border-brand-400">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedFloorId(floor.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setSelectedFloorId(floor.id)}
                  className="cursor-pointer space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-brand-700">{floor.sections.length} Departments</span>
                    <Badge tone={mastered ? 'success' : 'neutral'}>{mastered ? 'Mastered' : 'In Progress'}</Badge>
                  </div>
                  <h2 className="text-lg font-semibold text-ink-900">{floor.level}</h2>
                  <p className="text-sm font-medium text-brand-800">{floor.title}</p>
                  <p className="line-clamp-2 text-xs text-ink-500">{floor.description}</p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-ink-100 pt-3">
                  <button
                    type="button"
                    className="text-xs font-semibold text-brand-700 hover:underline"
                    onClick={() => setSelectedFloorId(floor.id)}
                  >
                    Explore Departments →
                  </button>
                  {adminMode && data.canManage && (
                    <button
                      type="button"
                      className="text-xs font-medium text-red-600 hover:underline"
                      onClick={() => void handleDeleteFloor(floor.id)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </Card>
            );
          })}

          {adminMode && data.canManage && (
            <button
              type="button"
              onClick={() => setAddFloorOpen(true)}
              className="flex min-h-[180px] flex-col items-center justify-center rounded-lg border-2 border-dashed border-ink-300 bg-ink-50/50 p-4 text-sm font-medium text-ink-600 hover:border-brand-600 hover:text-brand-800"
            >
              + Add Floor Layout
            </button>
          )}
        </div>
      )}

      {/* Level 2: Floor Departments */}
      {currentFloor && !currentSection && (
        <div className="space-y-4">
          <Card className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
            <div>
              <h2 className="text-lg font-semibold text-ink-900">{currentFloor.level} · {currentFloor.title}</h2>
              <p className="mt-0.5 text-xs text-ink-500">{currentFloor.description}</p>
            </div>
            <button
              type="button"
              className={data?.progress[currentFloor.id] ? 'btn-secondary btn-sm' : 'btn-primary btn-sm'}
              onClick={() => void handleToggleProgress(currentFloor.id)}
            >
              {data?.progress[currentFloor.id] ? '✓ Floor Mastered' : 'Mark Floor as Reviewed'}
            </button>
          </Card>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {sortedSections.map((sec) => (
              <Card key={sec.id} className="flex flex-col justify-between p-4 transition hover:border-brand-400">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedSectionId(sec.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setSelectedSectionId(sec.id)}
                  className="cursor-pointer space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-ink-900">{sec.name}</h3>
                    <Badge tone="neutral">{sec.items.length} Items</Badge>
                  </div>
                  <p className="text-xs text-ink-500">View product catalog &amp; floor knowledge</p>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-ink-100 pt-2.5">
                  <button
                    type="button"
                    className="text-xs font-medium text-brand-700 hover:underline"
                    onClick={() => setSelectedSectionId(sec.id)}
                  >
                    Open Department →
                  </button>
                  {adminMode && sec.canEdit && (
                    <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => { setRenaming(sec); setSectionName(sec.name); setSectionDepartment(sec.department ?? ''); setAddSectionOpen(true); }}>Edit name</button>
                  )}
                  {adminMode && data?.canManage && (
                    <button
                      type="button"
                      className="text-xs font-medium text-red-600 hover:underline"
                      onClick={() => void handleDeleteSection(sec.id)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </Card>
            ))}

            {adminMode && (
              <button
                type="button"
                onClick={() => { setRenaming(null); setSectionName(''); setSectionDepartment(''); setAddSectionOpen(true); }}
                className="flex min-h-[120px] flex-col items-center justify-center rounded-lg border-2 border-dashed border-ink-300 bg-ink-50/50 p-4 text-sm font-medium text-ink-600 hover:border-brand-600 hover:text-brand-800"
              >
                + Add Section
              </button>
            )}
          </div>
        </div>
      )}

      {/* Level 3: Department Product Knowledge List */}
      {currentFloor && currentSection && (
        <Card className="p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-ink-900">{currentSection.name}</h2>
              <p className="text-xs text-ink-500">{filteredItems.length} product(s) · Click an item for training details</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                className="input w-56"
                placeholder="Search products…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {adminMode && (
                <button type="button" className="btn-primary btn-sm" onClick={() => openItemModal('add')}>
                  + Add Product
                </button>
              )}
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <div className="py-8 text-center text-xs text-ink-500">No products matched your filter.</div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-ink-200 bg-ink-50/50 px-3.5 py-2.5 transition hover:border-brand-400 hover:bg-white"
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => setActiveItem(item)}
                  >
                    <p className="truncate text-sm font-medium text-ink-800">{item.name}</p>
                    {(item.imageUrl || item.videoUrl || item.notes) && (
                      <p className="text-[11px] text-brand-700">Includes training notes / media</p>
                    )}
                  </button>
                  {adminMode && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.canEdit && <button
                        type="button"
                        className="px-2 text-xs font-medium text-brand-700 hover:underline"
                        onClick={() => openItemModal('edit', item)}
                      >
                        Edit
                      </button>}
                      {data?.canManage && <button
                        type="button"
                        className="px-2 text-xs font-medium text-red-600 hover:underline"
                        onClick={() => void handleDeleteItem(item.id)}
                      >
                        Delete
                      </button>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Product Detail Modal */}
      <Modal
        open={Boolean(activeItem)}
        onClose={() => setActiveItem(null)}
        title={activeItem?.name ?? ''}
        description={currentSection ? `${currentFloor?.level} · ${currentSection.name}` : undefined}
        footer={
          <button type="button" className="btn-secondary btn-sm" onClick={() => setActiveItem(null)}>
            Close
          </button>
        }
      >
        {activeItem && (
          <div className="space-y-3 text-sm">
            {activeItem.imageUrl && (
              <img
                src={activeItem.imageUrl}
                alt={activeItem.name}
                className="max-h-64 w-full rounded-lg border border-ink-200 object-cover"
              />
            )}
            {activeItem.videoUrl && (
              <a
                href={activeItem.videoUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-secondary btn-sm inline-flex"
              >
                Open Training Video
              </a>
            )}
            <div className="rounded-lg border border-ink-200 bg-ink-50 p-3 text-xs leading-relaxed text-ink-700">
              {activeItem.notes || 'Standard BSC Textiles floor inventory item. Check fabric quality, price tag, and size/color folding standards before display.'}
            </div>
          </div>
        )}
      </Modal>

      {/* Add Floor Modal */}
      <Modal open={addFloorOpen} onClose={() => setAddFloorOpen(false)} title="Add Floor Layout">
        <form onSubmit={handleCreateFloor} className="space-y-3">
          <Field label="Floor Level" required>
            <input className="input" value={floorForm.level} onChange={(e) => setFloorForm((p) => ({ ...p, level: e.target.value }))} placeholder="e.g. Fourth Floor" required />
          </Field>
          <Field label="Floor Title" required>
            <input className="input" value={floorForm.title} onChange={(e) => setFloorForm((p) => ({ ...p, title: e.target.value }))} placeholder="e.g. Bridal & Designer Lounge" required />
          </Field>
          <Field label="Description">
            <textarea className="input" rows={2} value={floorForm.description} onChange={(e) => setFloorForm((p) => ({ ...p, description: e.target.value }))} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAddFloorOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Floor'}</button>
          </div>
        </form>
      </Modal>

      {/* Add Department Modal */}
      <Modal open={addSectionOpen} onClose={() => setAddSectionOpen(false)} title={renaming ? 'Change the name' : `Add a section to ${currentFloor?.level ?? ''}`}>
        <form onSubmit={handleCreateSection} className="space-y-3">
          <Field label="Section name" required>
            <input className="input" value={sectionName} onChange={(e) => setSectionName(e.target.value)} placeholder="e.g. Bridal Silk Counter" required />
          </Field>
          <Field label="Department">
            <select className="input" value={sectionDepartment} onChange={(e) => setSectionDepartment(e.target.value)}><option value="">Not set</option>{data?.departments.map((d) => <option key={d}>{d}</option>)}</select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setAddSectionOpen(false)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>

      {/* Add / Edit Product Modal */}
      <Modal open={Boolean(itemModal)} onClose={() => setItemModal(null)} title={itemModal?.mode === 'edit' ? 'Edit Product' : 'Add Product'}>
        <form onSubmit={handleSaveItem} className="space-y-3">
          <Field label="Product Name" required>
            <input className="input" value={itemForm.name} onChange={(e) => setItemForm((p) => ({ ...p, name: e.target.value }))} required />
          </Field>
          <Field label="Reference Image URL (optional)">
            <input className="input" value={itemForm.imageUrl} onChange={(e) => setItemForm((p) => ({ ...p, imageUrl: e.target.value }))} placeholder="https://…" />
          </Field>
          <Field label="Training Video URL (optional)">
            <input className="input" value={itemForm.videoUrl} onChange={(e) => setItemForm((p) => ({ ...p, videoUrl: e.target.value }))} placeholder="https://…" />
          </Field>
          <Field label="Product Knowledge / Care Notes">
            <textarea className="input" rows={3} value={itemForm.notes} onChange={(e) => setItemForm((p) => ({ ...p, notes: e.target.value }))} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={() => setItemModal(null)}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Product'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
