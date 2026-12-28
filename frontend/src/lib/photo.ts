/** Photos above this are made smaller before they are sent. */
export const PHOTO_LIMIT = 2 * 1024 * 1024;

/** What the picture really is: phones sometimes give it no type, no ending or the wrong one. */
async function pictureKind(file: File): Promise<'jpeg' | 'png' | 'webp' | null> {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'png';
  return text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP' ? 'webp' : null;
}

/**
 * A photo of at most 2 MB. Smaller photos and PDFs are sent as they are; a bigger photo loses
 * size step by step, so the writing on a card stays as clear as the limit allows.
 */
export async function photoUnderLimit(file: File): Promise<File> {
  const kind = await pictureKind(file).catch(() => null);
  if (!kind && !file.type.startsWith('image/')) return file;
  if (kind && file.size <= PHOTO_LIMIT) {
    const named = file.type === `image/${kind}` && (kind === 'jpeg' ? /\.jpe?g$/i : new RegExp(`\\.${kind}$`, 'i')).test(file.name);
    return named ? file : new File([file], kind === 'jpeg' ? 'photo.jpg' : `photo.${kind}`, { type: `image/${kind}` });
  }
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    let best: Blob | null = null;
    for (const [side, quality] of [[2600, 0.88], [2200, 0.85], [2000, 0.75], [1600, 0.7]] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const draw = canvas.getContext('2d')!;
      // A see-through picture would turn black as a JPEG.
      draw.fillStyle = '#fff';
      draw.fillRect(0, 0, canvas.width, canvas.height);
      draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      best = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (best && best.size <= PHOTO_LIMIT) break;
    }
    bitmap.close();
    return best ? new File([best], 'photo.jpg', { type: 'image/jpeg' }) : file;
  } catch {
    return file;
  }
}
