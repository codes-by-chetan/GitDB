import type { DocumentRecord } from '@gitdb/client';
import type { GitDBContext } from '../config/gitdb.config.js';
import type { AuthContext } from '../middlewares/auth.middleware.js';
import type {
  NoteDocument,
  NoteStatus,
  NoteTag,
  PopulatedNoteOwner,
} from '../models/note.model.js';
import { ApiError } from '../utils/ApiError.js';

export interface NoteRecordView {
  id: string;
  title: string;
  content: string;
  tag: NoteTag;
  status: NoteStatus;
  ownerId: string;
  ownerEmail: string;
  owner?: PopulatedNoteOwner | undefined;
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

function extractOwnerInfo(rawOwner: unknown): {
  ownerId: string;
  owner?: PopulatedNoteOwner | undefined;
} {
  if (typeof rawOwner === 'string') {
    return { ownerId: rawOwner };
  }
  if (typeof rawOwner === 'object' && rawOwner !== null && !Array.isArray(rawOwner)) {
    const obj = rawOwner as Record<string, unknown>;
    const id = typeof obj['_id'] === 'string' ? obj['_id'] : '';
    const owner: PopulatedNoteOwner = {
      _id: id,
      ...(typeof obj['name'] === 'string' ? { name: obj['name'] } : {}),
      ...(typeof obj['email'] === 'string' ? { email: obj['email'] } : {}),
      ...(typeof obj['role'] === 'string' ? { role: obj['role'] } : {}),
    };
    return { ownerId: id, owner };
  }
  return { ownerId: '' };
}

function toNoteView(record: DocumentRecord<NoteDocument>): NoteRecordView {
  const doc = record.document;
  const { ownerId, owner } = extractOwnerInfo(doc['ownerId']);
  return {
    id: doc._id,
    title: doc.title,
    content: doc.content,
    tag: doc.tag,
    status: doc.status,
    ownerId,
    ownerEmail: doc.ownerEmail,
    ...(owner ? { owner } : {}),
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
    const { ownerId } = extractOwnerInfo(record.document['ownerId']);
    if (ownerId !== authCtx.user.id) {
      throw new ApiError(
        403,
        'You do not have permission to access another user’s note.',
        'FORBIDDEN'
      );
    }
  }

  public async createNote(authCtx: AuthContext, input: CreateNoteInput): Promise<NoteRecordView> {
    await this.gitdb.ensureSchemasSynced();
    const noteDoc = new this.gitdb.NoteModel({
      title: input.title,
      content: input.content,
      tag: input.tag ?? 'general',
      status: input.status ?? 'active',
      ownerId: authCtx.user.id,
      ownerEmail: authCtx.user.email,
    });
    await noteDoc.save();
    return toNoteView(noteDoc.toRecord());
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
    await this.gitdb.ensureSchemasSynced();
    const scope = query.scope ?? 'mine';
    if (scope === 'all' && authCtx.user.role !== 'admin') {
      throw new ApiError(
        403,
        'Only administrators can list notes across all users (scope=all).',
        'FORBIDDEN'
      );
    }

    const limit = query.limit ?? 20;
    const filter: Record<string, unknown> = {
      ...(scope === 'mine' ? { ownerId: authCtx.user.id } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const builder = this.gitdb.NoteModel.findPage(filter, { limit })
      .sort({ createdAt: -1 })
      .populate('ownerId', ['name', 'email', 'role']);
    if (query.cursor) {
      builder.cursor(query.cursor);
    }
    const page = await builder;

    const items = page.items.map((ref) =>
      toNoteView({
        document: ref.document,
        revision: ref.revision,
        path: ref.path,
      })
    );

    return {
      items,
      nextCursor: page.nextCursor,
      limit,
      scope,
    };
  }

  public async getNoteById(authCtx: AuthContext, noteId: string): Promise<NoteRecordView> {
    const record = await this.gitdb.NoteModel.findById(noteId).populate('ownerId', [
      'name',
      'email',
      'role',
    ]);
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
