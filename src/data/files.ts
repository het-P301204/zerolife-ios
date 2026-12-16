/* Private attachments (receipts, progress photos, covers): images re-encoded on-device (metadata removed), stored in IndexedDB, uploaded to the private bucket on sync. PDFs are kept as-is. */
import { store } from './store';
import { uid } from '../lib/util';
import type { Attachment } from './tables';

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];
const MAX_INPUT_BYTES = 30 * 1024 * 1024;

/**
 * Every image is decoded and re-encoded on the device before it is stored or uploaded. Re-encoding
 * through a canvas drops all metadata (EXIF, GPS location, camera serials), so the output is used even
 * when it is larger than the original. An image the browser cannot decode is refused rather than kept
 * with its metadata.
 */
async function reencodeImage(file: File, maxDim = 1600, quality = 0.82): Promise<Blob> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error('This photo could not be processed on this device. Try a JPEG or PNG.');
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
  if (!blob) throw new Error('This photo could not be processed on this device.');
  return blob;
}

export async function saveAttachment(file: File, kind: Attachment['kind'], localDate: string | null): Promise<string> {
  if (!ALLOWED.includes(file.type)) throw new Error('Unsupported file type');
  if (file.size > MAX_INPUT_BYTES) throw new Error('File is too large');
  const blob = file.type.startsWith('image/') ? await reencodeImage(file) : file;
  if (blob.size > MAX_BYTES) throw new Error('File is larger than 5 MB');
  const id = uid('att_');
  await store.db?.put('blobs', { id, blob });
  store.put('attachments', { id, kind, mime: blob.type || file.type, size: blob.size, storage_path: null, local_date: localDate });
  return id;
}
