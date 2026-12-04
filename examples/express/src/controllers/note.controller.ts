import type { Request, RequestHandler, Response } from 'express';
import { requireAuthContext } from '../middlewares/auth.middleware.js';
import type { NoteStatus, NoteTag } from '../models/note.model.js';
import type { AppServices } from '../services/index.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { normalizeIfMatchHeader } from '../utils/sanitize.util.js';

export interface NoteController {
  createNote: RequestHandler;
  listNotes: RequestHandler;
  getNoteById: RequestHandler;
  updateNote: RequestHandler;
  deleteNote: RequestHandler;
}

export function createNoteController(services: AppServices): NoteController {
  return {
    createNote: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const body = req.body as {
        title: string;
        content: string;
        tag?: NoteTag;
        status?: NoteStatus;
      };
      const note = await services.noteService.createNote(ctx, body);
      res.setHeader('ETag', `"${note.revision}"`);
      res.status(201).json(new ApiResponse(201, { note }, 'Note committed to GitDB.'));
    }),

    listNotes: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const scope =
        req.query['scope'] === 'all' || req.query['scope'] === 'mine'
          ? req.query['scope']
          : undefined;
      const status =
        req.query['status'] === 'active' || req.query['status'] === 'archived'
          ? req.query['status']
          : undefined;
      const limit = typeof req.query['limit'] === 'string' ? Number(req.query['limit']) : undefined;
      const cursor = typeof req.query['cursor'] === 'string' ? req.query['cursor'] : undefined;

      const page = await services.noteService.listNotes(ctx, { scope, status, limit, cursor });
      res.status(200).json(new ApiResponse(200, page, 'Fetched notes from GitDB.'));
    }),

    getNoteById: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const noteId = String(req.params['id']);
      const note = await services.noteService.getNoteById(ctx, noteId);
      res.setHeader('ETag', `"${note.revision}"`);
      res.status(200).json(new ApiResponse(200, { note }, 'Fetched note.'));
    }),

    updateNote: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const noteId = String(req.params['id']);
      const body = req.body as {
        title?: string;
        content?: string;
        tag?: NoteTag;
        status?: NoteStatus;
      };
      const ifMatch = normalizeIfMatchHeader(req.header('if-match'));
      const updated = await services.noteService.updateNote(ctx, noteId, body, ifMatch);
      res.setHeader('ETag', `"${updated.revision}"`);
      res
        .status(200)
        .json(new ApiResponse(200, { note: updated }, 'Note updated with optimistic concurrency.'));
    }),

    deleteNote: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const noteId = String(req.params['id']);
      const ifMatch = normalizeIfMatchHeader(req.header('if-match'));
      const deleted = await services.noteService.deleteNote(ctx, noteId, ifMatch);
      res.status(200).json(new ApiResponse(200, deleted, 'Note deleted from GitDB.'));
    }),
  };
}
