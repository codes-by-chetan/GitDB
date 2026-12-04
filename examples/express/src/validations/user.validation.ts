import type { Request } from 'express';
import {
  requireObjectBody,
  validateEnumField,
  validateObjectIdParam,
  validateStringField,
  type ValidationIssueItem,
  type ValidationRule,
} from './common.validation.js';

export const listUsersValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const rawLimit = req.query['limit'];
  if (rawLimit !== undefined) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
      issues.push({ path: 'query.limit', message: '"limit" must be an integer between 1 and 50.' });
    }
  }
  return issues;
};

export const userIdValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  return validateObjectIdParam(req, 'id');
};

export const updateProfileValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const body = requireObjectBody(req, issues);
  if (issues.length > 0) return issues;

  validateStringField(body, 'name', { required: false, minLength: 2, maxLength: 80 }, issues);
  validateStringField(body, 'bio', { required: false, maxLength: 280 }, issues);

  if (body['name'] === undefined && body['bio'] === undefined) {
    issues.push({ path: 'body', message: 'Provide at least "name" or "bio" to update.' });
  }
  return issues;
};

export const updateUserRoleValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues = validateObjectIdParam(req, 'id');
  const body = requireObjectBody(req, issues);
  if (issues.length === 0) {
    validateEnumField(body, 'role', ['member', 'admin'] as const, { required: true }, issues);
  }
  return issues;
};

export const updateUserStatusValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues = validateObjectIdParam(req, 'id');
  const body = requireObjectBody(req, issues);
  if (issues.length === 0) {
    validateEnumField(body, 'status', ['active', 'suspended'] as const, { required: true }, issues);
  }
  return issues;
};
