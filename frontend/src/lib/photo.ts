/** Photos above this are made smaller before they are sent. */
export const PHOTO_LIMIT = 2 * 1024 * 1024;

/**
 * A photo of at most 2 MB. Smaller photos and PDFs are sent as they are; a bigger photo loses
 * size step by step, so the writing on a card stays as clear as the limit allows.
 */
export async function photoUnderLimit(file: File): Promise<File> {
  const known = /^image\/(jpeg|png|webp)$/.test(file.type);
  if (!file.type.startsWith('image/') || (known && file.size <= PHOTO_LIMIT)) return file;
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
