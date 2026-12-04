import type { Request } from 'express';
import {
  EMAIL_PATTERN,
  requireObjectBody,
  validateStringField,
  type ValidationIssueItem,
  type ValidationRule,
} from './common.validation.js';

export const registerValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const body = requireObjectBody(req, issues);
  if (issues.length > 0) return issues;

  validateStringField(body, 'name', { required: true, minLength: 2, maxLength: 80 }, issues);
  const email = validateStringField(
    body,
    'email',
    {
      required: true,
      minLength: 5,
      maxLength: 160,
      pattern: EMAIL_PATTERN,
      patternMessage: 'Please enter a valid email address.',
    },
    issues
  );
  if (email) {
    body['email'] = email.toLowerCase();
  }
  validateStringField(
    body,
    'password',
    { required: true, minLength: 8, maxLength: 128, trim: false },
    issues
  );
  validateStringField(body, 'bio', { required: false, maxLength: 280 }, issues);

  return issues;
};

export const loginValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const body = requireObjectBody(req, issues);
  if (issues.length > 0) return issues;

  const email = validateStringField(
    body,
    'email',
    {
      required: true,
      minLength: 5,
      maxLength: 160,
      pattern: EMAIL_PATTERN,
      patternMessage: 'Please enter a valid email address.',
    },
    issues
  );
  if (email) {
    body['email'] = email.toLowerCase();
  }
  validateStringField(
    body,
    'password',
    { required: true, minLength: 1, maxLength: 128, trim: false },
    issues
  );

  return issues;
};

export const changePasswordValidation: ValidationRule = (req: Request): ValidationIssueItem[] => {
  const issues: ValidationIssueItem[] = [];
  const body = requireObjectBody(req, issues);
  if (issues.length > 0) return issues;

  const currentPassword = validateStringField(
    body,
    'currentPassword',
    { required: true, minLength: 1, maxLength: 128, trim: false },
    issues
  );
  const newPassword = validateStringField(
    body,
    'newPassword',
    { required: true, minLength: 8, maxLength: 128, trim: false },
    issues
  );

  if (currentPassword && newPassword && currentPassword === newPassword) {
    issues.push({
      path: 'newPassword',
      message: '"newPassword" must differ from "currentPassword".',
    });
  }

  return issues;
};
