import type { Request } from 'express';
import {
  requireObjectBody,
  validateEnumField,
  validateObjectIdParam,
  validateStringField,
  type ValidationIssueItem,
  type ValidationRule,
} from './common.validation.js';

export const createNoteValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const body = requireObjectBody(req, issues);
  if (issues.length > 0) return issues;

  validateStringField(body, 'title', { required: true, minLength: 2, maxLength: 140 }, issues);
  validateStringField(body, 'content', { required: true, minLength: 1, maxLength: 5000 }, issues);
  validateEnumField(
    body,
    'tag',
    ['general', 'work', 'idea', 'urgent'] as const,
    { required: false },
    issues
  );
  validateEnumField(body, 'status', ['active', 'archived'] as const, { required: false }, issues);

  return issues;
};

export const listNotesValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const rawLimit = req.query['limit'];
  if (rawLimit !== undefined) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
      issues.push({ path: 'query.limit', message: '"limit" must be an integer between 1 and 50.' });
    }
  }
  const scope = req.query['scope'];
  if (scope !== undefined && scope !== 'mine' && scope !== 'all') {
    issues.push({ path: 'query.scope', message: '"scope" must be either "mine" or "all".' });
  }
  const status = req.query['status'];
  if (status !== undefined && status !== 'active' && status !== 'archived') {
    issues.push({
      path: 'query.status',
      message: '"status" must be either "active" or "archived".',
    });
  }
  return issues;
};

export const noteIdValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  return validateObjectIdParam(req, 'id');
};

export const updateNoteValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues = validateObjectIdParam(req, 'id');
  const body = requireObjectBody(req, issues);
  if (issues.length > 0) return issues;

  validateStringField(body, 'title', { required: false, minLength: 2, maxLength: 140 }, issues);
  validateStringField(body, 'content', { required: false, minLength: 1, maxLength: 5000 }, issues);
  validateEnumField(
    body,
    'tag',
    ['general', 'work', 'idea', 'urgent'] as const,
    { required: false },
    issues
  );
  validateEnumField(body, 'status', ['active', 'archived'] as const, { required: false }, issues);

  if (
    body['title'] === undefined &&
    body['content'] === undefined &&
    body['tag'] === undefined &&
    body['status'] === undefined
  ) {
    issues.push({
      path: 'body',
      message: 'Provide at least one field ("title", "content", "tag", or "status") to update.',
    });
  }

  return issues;
};
