import type { Request, RequestHandler, Response } from 'express';
import type { EnvConfig } from '../config/env.config.js';
import { requireAuthContext } from '../middlewares/auth.middleware.js';
import type { AppServices } from '../services/index.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { formatCookieHeader } from '../utils/crypto.util.js';

export interface AuthController {
  register: RequestHandler;
  login: RequestHandler;
  logout: RequestHandler;
  logoutAll: RequestHandler;
  getMe: RequestHandler;
  changePassword: RequestHandler;
}

export function createAuthController(services: AppServices, config: EnvConfig): AuthController {
  function setAuthCookie(res: Response, token: string): void {
    res.setHeader(
      'Set-Cookie',
      formatCookieHeader(config.cookieName, token, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.isProduction,
        maxAgeSeconds: config.tokenTtlSeconds,
        path: '/',
      })
    );
  }

  function clearAuthCookie(res: Response): void {
    res.setHeader(
      'Set-Cookie',
      formatCookieHeader(config.cookieName, '', {
        httpOnly: true,
        sameSite: 'Lax',
        secure: config.isProduction,
        maxAgeSeconds: 0,
        path: '/',
      })
    );
  }

  return {
    register: asyncHandler(async (req: Request, res: Response) => {
      const body = req.body as {
        name: string;
        email: string;
        password: string;
        bio?: string;
      };
      const result = await services.authService.register(body);
      setAuthCookie(res, result.accessToken);
      res.setHeader('ETag', `"${result.user.revision}"`);
      res.status(201).json(
        new ApiResponse(
          201,
          {
            user: result.user,
            accessToken: result.accessToken,
            isFirstAdmin: result.isFirstAdmin ?? false,
          },
          result.isFirstAdmin
            ? 'Registered first workspace administrator account.'
            : 'User registered successfully.'
        )
      );
    }),

    login: asyncHandler(async (req: Request, res: Response) => {
      const body = req.body as { email: string; password: string };
      const result = await services.authService.login(body);
      setAuthCookie(res, result.accessToken);
      res.setHeader('ETag', `"${result.user.revision}"`);
      res.status(200).json(
        new ApiResponse(
          200,
          {
            user: result.user,
            accessToken: result.accessToken,
          },
          'Signed in successfully.'
        )
      );
    }),

    logout: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const outcome = await services.authService.logout(ctx);
      clearAuthCookie(res);
      res.status(200).json(new ApiResponse(200, outcome, 'Signed out of current session.'));
    }),

    logoutAll: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const outcome = await services.authService.logoutAll(ctx);
      clearAuthCookie(res);
      res
        .status(200)
        .json(new ApiResponse(200, outcome, 'Revoked all active sessions for this account.'));
    }),

    getMe: asyncHandler((req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      res.setHeader('ETag', `"${ctx.user.revision}"`);
      res.status(200).json(
        new ApiResponse(
          200,
          {
            user: ctx.user,
            sessionId: ctx.tokenId,
          },
          'Authenticated session verified.'
        )
      );
    }),

    changePassword: asyncHandler(async (req: Request, res: Response) => {
      const ctx = requireAuthContext(req);
      const body = req.body as { currentPassword: string; newPassword: string };
      const result = await services.authService.changePassword(ctx, body);
      setAuthCookie(res, result.accessToken);
      res.setHeader('ETag', `"${result.user.revision}"`);
      res.status(200).json(
        new ApiResponse(
          200,
          {
            user: result.user,
            accessToken: result.accessToken,
          },
          'Password updated and active sessions rotated.'
        )
      );
    }),
  };
}
