import { Router } from 'express';
import type { SystemController } from '../controllers/system.controller.js';

export function createSystemRouter(controller: SystemController): Router {
  const router = Router();
  router.get('/', controller.getHealth);
  return router;
}
