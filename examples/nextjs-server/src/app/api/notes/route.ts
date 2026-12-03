import { GitDBClientError, GitDBPreconditionError, GitDBValidationError } from '@gitdb/client';
import { getNotesModel } from '../../../lib/gitdb.js';

/**
 * Example Next.js App Router Route Handler (`src/app/api/notes/route.ts`).
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor') ?? undefined;
    const Notes = getNotesModel();
    const page = await Notes.list({ limit: 20, cursor });
    return Response.json(page, { status: 200 });
  } catch (err) {
    const status = err instanceof GitDBClientError ? err.status : 500;
    return Response.json(
      { error: err instanceof Error ? err.message : 'Failed to list notes' },
      { status }
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as { title: string; content: string };
    const Notes = getNotesModel();
    const created = await Notes.create(body);
    return Response.json(created, {
      status: 201,
      headers: { ETag: `"${created.revision}"` },
    });
  } catch (err) {
    const status =
      err instanceof GitDBValidationError
        ? 422
        : err instanceof GitDBClientError
          ? err.status
          : 500;
    return Response.json(
      { error: err instanceof Error ? err.message : 'Failed to create note' },
      { status }
    );
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    const revision =
      request.headers
        .get('if-match')
        ?.replace(/^W\/|"/g, '')
        .trim() ?? '';
    const body = (await request.json()) as { id: string; title?: string; content?: string };
    const Notes = getNotesModel();
    const patch: { title?: string; content?: string } = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.content !== undefined) patch.content = body.content;
    const updated = await Notes.updateById(body.id, patch, { revision });
    return Response.json(updated, {
      status: 200,
      headers: { ETag: `"${updated.revision}"` },
    });
  } catch (err) {
    const status =
      err instanceof GitDBPreconditionError
        ? 412
        : err instanceof GitDBClientError
          ? err.status
          : 500;
    return Response.json(
      { error: err instanceof Error ? err.message : 'Failed to update note' },
      { status }
    );
  }
}
