import type { EnvConfig } from '../config/env.config.js';
import type { AppServices } from '../services/index.js';
import { createAuthController, type AuthController } from './auth.controller.js';
import { createNoteController, type NoteController } from './note.controller.js';
import { createSystemController, type SystemController } from './system.controller.js';
import { createUserController, type UserController } from './user.controller.js';

export interface AppControllers {
  authController: AuthController;
  userController: UserController;
  noteController: NoteController;
  systemController: SystemController;
}

export function createControllers(services: AppServices, config: EnvConfig): AppControllers {
  return {
    authController: createAuthController(services, config),
    userController: createUserController(services),
    noteController: createNoteController(services),
    systemController: createSystemController(services),
  };
}
