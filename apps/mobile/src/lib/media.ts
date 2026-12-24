import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as Crypto from 'expo-crypto';

import type { Photo } from '@/lib/sync-logic';

/** F-WRK-03: at most 300 KB. Re-encoding drops the EXIF block (including GPS). Tries smaller sizes until it fits. */
export const MAX_PHOTO_BYTES = 300 * 1024;
const byteLength = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

export async function shrinkPhoto(uri: string): Promise<Photo | null> {
  for (const [width, compress] of [[1024, 0.6], [900, 0.45], [720, 0.35], [600, 0.25]] as const) {
    const ctx = ImageManipulator.manipulate(uri);
    ctx.resize({ width });
    const img = await ctx.renderAsync();
    const out = await img.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
    if (out.base64 && byteLength(out.base64) <= MAX_PHOTO_BYTES) return { id: Crypto.randomUUID(), mime: 'image/jpeg', base64: out.base64 };
  }
  return null;
}
