// What another app of the phone shared with Ava (“Share” → Ava): the service worker keeps it on the device
// (web/public/sw.js), the Chat takes it once and puts it in the message box. Nothing is sent until you press Send.

/** The same names as in sw.js. */
const CACHE = 'ava-share';
const NOTE = '/share/note';

export interface Shared {
  text: string;
  files: File[];
}
interface Note {
  title: string;
  text: string;
  url: string;
  files: Array<{ key: string; name: string; type: string }>;
}

/** Android puts the link sometimes in the text, sometimes apart, and often repeats the title. */
export function sharedText({ title, text, url }: Pick<Note, 'title' | 'text' | 'url'>): string {
  const parts: string[] = [];
  for (const part of [text, url, title].map((p) => p.trim())) {
    if (part && !parts.some((kept) => kept.includes(part))) parts.push(part);
  }
  // The title first, for the reader.
  const last = title.trim();
  return (parts.at(-1) === last && parts.length > 1 ? [last, ...parts.slice(0, -1)] : parts).join('\n');
}

/** Takes what was shared, and erases it from the device. Null: nothing arrived. */
export async function takeShared(): Promise<Shared | null> {
  try {
    const cache = await caches.open(CACHE);
    const note = (await (await cache.match(NOTE))?.json()) as Note | undefined;
    if (!note) return null;
    const files = await Promise.all(
      note.files.map(async ({ key, name, type }) => {
        const kept = await cache.match(key);
        return kept && new File([await kept.blob()], name, { type });
      }),
    );
    await caches.delete(CACHE);
    const shared = { text: sharedText(note), files: files.filter((file) => file !== undefined) };
    return shared.text || shared.files.length > 0 ? shared : null;
  } catch {
    // Storage unavailable (a private window).
    return null;
  }
}
