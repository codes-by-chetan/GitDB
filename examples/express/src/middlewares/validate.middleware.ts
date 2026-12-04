import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { throwIfIssues, type ValidationRule } from '../validations/common.validation.js';

export function validate(rule: ValidationRule): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const issues = rule(req);
      throwIfIssues(issues);
      next();
    } catch (err) {
      next(err);
    }
  };
}
