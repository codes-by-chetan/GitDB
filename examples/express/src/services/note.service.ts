import type { DocumentRecord } from '@gitdb/client';
import type { GitDBContext } from '../config/gitdb.config.js';
import type { AuthContext } from '../middlewares/auth.middleware.js';
import type { NoteDocument, NoteStatus, NoteTag } from '../models/note.model.js';
import { ApiError } from '../utils/ApiError.js';

export interface NoteRecordView {
  id: string;
  title: string;
  content: string;
  tag: NoteTag;
  status: NoteStatus;
  ownerId: string;
  ownerEmail: string;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  revision: string;
  path: string;
  commitSha?: string | undefined;
}

export interface CreateNoteInput {
  title: string;
  content: string;
  tag?: NoteTag | undefined;
  status?: NoteStatus | undefined;
}

export interface UpdateNoteInput {
  title?: string | undefined;
  content?: string | undefined;
  tag?: NoteTag | undefined;
  status?: NoteStatus | undefined;
}

export interface ListNotesQuery {
  scope?: 'mine' | 'all' | undefined;
  status?: NoteStatus | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

function toNoteView(record: DocumentRecord<NoteDocument>): NoteRecordView {
  const doc = record.document;
  return {
    id: doc._id,
    title: doc.title,
    content: doc.content,
    tag: doc.tag,
    status: doc.status,
    ownerId: doc.ownerId,
    ownerEmail: doc.ownerEmail,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    revision: record.revision,
    path: record.path,
    commitSha: record.commitSha,
  };
}

export class NoteService {
  constructor(private readonly gitdb: GitDBContext) {}

  private assertNoteAccess(authCtx: AuthContext, record: DocumentRecord<NoteDocument>): void {
    if (authCtx.user.role === 'admin') {
      return;
    }
    if (record.document.ownerId !== authCtx.user.id) {
      throw new ApiError(
        403,
        'You do not have permission to access another user’s note.',
        'FORBIDDEN'
      );
    }
  }

  public async createNote(authCtx: AuthContext, input: CreateNoteInput): Promise<NoteRecordView> {
    const created = await this.gitdb.NoteModel.create({
      title: input.title.trim(),
      content: input.content.trim(),
      tag: input.tag ?? 'general',
      status: input.status ?? 'active',
      ownerId: authCtx.user.id,
      ownerEmail: authCtx.user.email,
    });
    return toNoteView(created);
  }

  public async listNotes(
    authCtx: AuthContext,
    query: ListNotesQuery = {}
  ): Promise<{
    items: NoteRecordView[];
    nextCursor?: string | undefined;
    limit: number;
    scope: 'mine' | 'all';
  }> {
    const scope = query.scope ?? 'mine';
    if (scope === 'all' && authCtx.user.role !== 'admin') {
      throw new ApiError(
        403,
        'Only administrators can list notes across all users (scope=all).',
        'FORBIDDEN'
      );
    }

    const page = await this.gitdb.NoteModel.list({
      limit: query.limit ?? 20,
      cursor: query.cursor,
      includeValues: true,
    });

    const items: NoteRecordView[] = [];
    for (const ref of page.items) {
      if (!ref.document || !ref.revision) {
        continue;
      }
      if (scope === 'mine' && ref.document.ownerId !== authCtx.user.id) {
        continue;
      }
      if (query.status && ref.document.status !== query.status) {
        continue;
      }
      items.push(
        toNoteView({
          document: ref.document,
          revision: ref.revision,
          path: ref.path,
        })
      );
    }

    return {
      items,
      nextCursor: page.nextCursor,
      limit: page.limit,
      scope,
    };
  }

  public async getNoteById(authCtx: AuthContext, noteId: string): Promise<NoteRecordView> {
    const record = await this.gitdb.NoteModel.findById(noteId);
    if (!record) {
      throw new ApiError(404, `Note "${noteId}" was not found.`, 'NOTE_NOT_FOUND');
    }
    this.assertNoteAccess(authCtx, record);
    return toNoteView(record);
  }

  public async updateNote(
    authCtx: AuthContext,
    noteId: string,
    patch: UpdateNoteInput,
    ifMatchRevision: string
  ): Promise<NoteRecordView> {
    const existing = await this.gitdb.NoteModel.findById(noteId);
    if (!existing) {
      throw new ApiError(404, `Note "${noteId}" was not found.`, 'NOTE_NOT_FOUND');
    }
    this.assertNoteAccess(authCtx, existing);

    const cleanPatch: {
      title?: string;
      content?: string;
      tag?: NoteTag;
      status?: NoteStatus;
    } = {};
    if (patch.title !== undefined) cleanPatch.title = patch.title.trim();
    if (patch.content !== undefined) cleanPatch.content = patch.content.trim();
    if (patch.tag !== undefined) cleanPatch.tag = patch.tag;
    if (patch.status !== undefined) cleanPatch.status = patch.status;

    const updated = await this.gitdb.NoteModel.updateById(noteId, cleanPatch, {
      revision: ifMatchRevision,
    });
    return toNoteView(updated);
  }

  public async deleteNote(
    authCtx: AuthContext,
    noteId: string,
    ifMatchRevision: string
  ): Promise<{ deleted: true; id: string; commitSha?: string | undefined }> {
    const existing = await this.gitdb.NoteModel.findById(noteId);
    if (!existing) {
      throw new ApiError(404, `Note "${noteId}" was not found.`, 'NOTE_NOT_FOUND');
    }
    this.assertNoteAccess(authCtx, existing);

    const deleted = await this.gitdb.NoteModel.deleteById(noteId, {
      revision: ifMatchRevision,
    });
    return {
      deleted: true,
      id: deleted._id,
      commitSha: deleted.commitSha,
    };
  }
}
