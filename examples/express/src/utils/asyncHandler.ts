import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AsyncRouteHandler<TReq extends Request = Request, TRes extends Response = Response> = (
  req: TReq,
  res: TRes,
  next: NextFunction
) => Promise<void> | void;

export function asyncHandler<TReq extends Request = Request>(
  fn: AsyncRouteHandler<TReq>
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req as TReq, res, next)).catch(next);
  };
}
