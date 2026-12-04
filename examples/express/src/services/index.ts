import type { GitDBContext } from '../config/gitdb.config.js';
import { AuthService } from './auth.service.js';
import { NoteService } from './note.service.js';
import { SystemService } from './system.service.js';
import { UserService } from './user.service.js';

export interface AppServices {
  authService: AuthService;
  userService: UserService;
  noteService: NoteService;
  systemService: SystemService;
}

export function createServices(gitdb: GitDBContext): AppServices {
  return {
    authService: new AuthService(gitdb),
    userService: new UserService(gitdb),
    noteService: new NoteService(gitdb),
    systemService: new SystemService(gitdb),
  };
}

export { AuthService } from './auth.service.js';
export { NoteService, type NoteRecordView } from './note.service.js';
export { SystemService, type SystemHealthStatus } from './system.service.js';
export { UserService } from './user.service.js';
