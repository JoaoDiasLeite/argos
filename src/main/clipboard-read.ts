import { clipboard, nativeImage } from 'electron'
import { IMAGE_TYPES, pickType } from './clipboard-read-pure'

/**
 * Reading the clipboard from the main process. Every read is asynchronous and goes
 * through `clipboard.read()`, which hands back items that each list the types they
 * carry. A clipboard that cannot be read (locked by another program, an empty one) is
 * the same as one with nothing on it: these never throw.
 */

/** The bytes of the first clipboard entry of one of `types`, with the type found. */
async function readFirst(types: readonly string[]): Promise<{ type: string; bytes: Buffer } | null> {
  try {
    for (const item of await clipboard.read()) {
      const type = pickType(item.types, types)
      if (!type) continue
      const payload: unknown = await item.getType(type)
      if (payload instanceof Blob) return { type, bytes: Buffer.from(await payload.arrayBuffer()) }
    }
  } catch {
    // Nothing readable.
  }
  return null
}

/** The clipboard's text, or an empty string. */
export async function readClipboardText(): Promise<string> {
  try {
    return (await clipboard.readText()) ?? ''
  } catch {
    return ''
  }
}

/** The clipboard's image as PNG bytes, or null when it holds none. */
export async function readClipboardPng(): Promise<Buffer | null> {
  const found = await readFirst(IMAGE_TYPES)
  if (!found || found.bytes.length === 0) return null
  if (found.type === 'image/png') return found.bytes
  const image = nativeImage.createFromBuffer(found.bytes)
  return image.isEmpty() ? null : image.toPNG()
}

/** The bytes of one clipboard type, or null when the clipboard does not carry it. */
export async function readClipboardBytes(type: string): Promise<Buffer | null> {
  return (await readFirst([type]))?.bytes ?? null
}

/** Put text on the clipboard. A failure is reported, not thrown. */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
