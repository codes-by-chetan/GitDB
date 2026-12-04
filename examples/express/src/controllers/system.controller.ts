import type { Request, RequestHandler, Response } from 'express';
import type { AppServices } from '../services/index.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export interface SystemController {
  getHealth: RequestHandler;
}

export function createSystemController(services: AppServices): SystemController {
  return {
    getHealth: asyncHandler(async (_req: Request, res: Response) => {
      const status = await services.systemService.getHealthStatus();
      res.status(200).json(new ApiResponse(200, status, 'Express backend status check complete.'));
    }),
  };
}
