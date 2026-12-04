import { Router, type RequestHandler } from 'express';
import type { NoteController } from '../controllers/note.controller.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  createNoteValidation,
  listNotesValidation,
  noteIdValidation,
  updateNoteValidation,
} from '../validations/note.validation.js';

export interface NoteRouterDeps {
  controller: NoteController;
  authMiddleware: RequestHandler;
}

export function createNoteRouter(deps: NoteRouterDeps): Router {
  const router = Router();

  router.use(deps.authMiddleware);

  router.post('/', validate(createNoteValidation), deps.controller.createNote);
  router.get('/', validate(listNotesValidation), deps.controller.listNotes);
  router.get('/:id', validate(noteIdValidation), deps.controller.getNoteById);
  router.patch('/:id', validate(updateNoteValidation), deps.controller.updateNote);
  router.delete('/:id', validate(noteIdValidation), deps.controller.deleteNote);

  return router;
}
