import { z } from "zod";
import type { NoteStore } from "./tenant";

// The shapes below are the single source of truth: each Zod schema gives the
// TypeScript type, the runtime check and the JSON Schema the model sees.

export const NoteId = z
  .string()
  .regex(/^note_[a-z0-9]{12}$/, "A note id looks like note_ followed by 12 lowercase letters or digits")
  .describe("The note's id, for example 'note_3f9a1c7e02ab'. Get ids from list_notes or create_note.");

export const Category = z.enum(["call", "follow_up", "pricing", "other"]);
export type Category = z.infer<typeof Category>;

export const NoteSummary = z.object({
  id: NoteId,
  title: z.string(),
  category: Category,
  createdAt: z.string().describe("ISO 8601 time the note was created, in UTC."),
});
export type NoteSummary = z.infer<typeof NoteSummary>;

export const Note = NoteSummary.extend({ body: z.string() });
export type Note = z.infer<typeof Note>;

// Notes live in Workers KV, never in the Worker's memory: Cloudflare may run many
// copies of the Worker, and any of them must see the same notes. The summary goes
// in the key's metadata so listing needs one KV call, not one call per note.
// Each function takes a NoteStore, whose prefix limits it to one user's notes.

export async function putNote({ kv, prefix }: NoteStore, input: { title: string; body: string; category: Category }): Promise<Note> {
  const id = `note_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const note: Note = { id, ...input, createdAt: new Date().toISOString() };
  const { body: _body, ...summary } = note;
  await kv.put(prefix + id, JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote({ kv, prefix }: NoteStore, id: string): Promise<Note | null> {
  const raw = await kv.get(prefix + id, "json");
  return raw === null ? null : Note.parse(raw);
}

export async function deleteNote({ kv, prefix }: NoteStore, id: string): Promise<boolean> {
  const existing = await kv.get(prefix + id);
  if (existing === null) return false;
  await kv.delete(prefix + id);
  return true;
}

export async function listNotes(
  { kv, prefix }: NoteStore,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteSummary>({ prefix, limit, cursor });
  const notes: NoteSummary[] = [];
  for (const key of page.keys) {
    const parsed = NoteSummary.safeParse(key.metadata);
    if (parsed.success) notes.push(parsed.data);
  }
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}
