/** One place on an OpenStreetMap map. */
export function MapEmbed({ latitude, longitude, accuracyM, title }: { latitude: number; longitude: number; accuracyM: number | null; title: string }) {
  // Zoom the box to the reported accuracy so a coarse fix is not shown as a precise pin.
  const span = Math.min(0.5, Math.max(0.004, ((accuracyM ?? 200) / 111_000) * 3));
  const bbox = [longitude - span, latitude - span, longitude + span, latitude + span].map((v) => v.toFixed(5)).join(',');
  return (
    <iframe
      title={title}
      src={`https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${latitude.toFixed(6)},${longitude.toFixed(6)}`}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="h-72 w-full rounded-lg border border-ink-200"
    />
  );
}
