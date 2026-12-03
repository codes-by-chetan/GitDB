import { getNotesModel } from '../lib/gitdb.js';

/**
 * Example async Server Component pattern listing bounded note references server-side.
 */
export async function loadInitialNotes(): Promise<Array<{ _id: string; path: string }>> {
  const Notes = getNotesModel();
  const page = await Notes.list({ limit: 10 });
  return page.items.map((item) => ({ _id: item._id, path: item.path }));
}
