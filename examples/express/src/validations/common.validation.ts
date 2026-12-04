import type { Request } from 'express';
import { ApiError } from '../utils/ApiError.js';

export interface ValidationIssueItem {
  path: string;
  message: string;
}

export type ValidationRule = (req: Request) => ValidationIssueItem[];

export const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function readPlainObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function requireObjectBody(
  req: Request,
  issues: ValidationIssueItem[]
): Record<string, unknown> {
  const obj = readPlainObject(req.body);
  if (!obj) {
    issues.push({ path: 'body', message: 'Request body must be a JSON object.' });
    return {};
  }
  return obj;
}

export function validateStringField(
  obj: Record<string, unknown>,
  key: string,
  options: {
    required?: boolean;
    minLength?: number;
    maxLength?: number;
    pattern?: RegExp;
    patternMessage?: string;
    trim?: boolean;
  },
  issues: ValidationIssueItem[]
): string | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    if (options.required) {
      issues.push({ path: key, message: `"${key}" is required.` });
    }
    return undefined;
  }
  if (typeof raw !== 'string') {
    issues.push({ path: key, message: `"${key}" must be a string.` });
    return undefined;
  }
  const value = options.trim === false ? raw : raw.trim();
  if (options.minLength !== undefined && value.length < options.minLength) {
    issues.push({
      path: key,
      message: `"${key}" must be at least ${options.minLength} characters.`,
    });
  }
  if (options.maxLength !== undefined && value.length > options.maxLength) {
    issues.push({
      path: key,
      message: `"${key}" must be at most ${options.maxLength} characters.`,
    });
  }
  if (options.pattern && !options.pattern.test(value)) {
    issues.push({
      path: key,
      message: options.patternMessage ?? `"${key}" format is invalid.`,
    });
  }
  obj[key] = value;
  return value;
}

export function validateEnumField<const TValues extends readonly string[]>(
  obj: Record<string, unknown>,
  key: string,
  allowed: TValues,
  options: { required?: boolean },
  issues: ValidationIssueItem[]
): TValues[number] | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null || raw === '') {
    if (options.required) {
      issues.push({ path: key, message: `"${key}" is required.` });
    }
    return undefined;
  }
  if (typeof raw !== 'string' || !allowed.includes(raw)) {
    issues.push({
      path: key,
      message: `"${key}" must be one of: ${allowed.join(', ')}.`,
    });
    return undefined;
  }
  return raw;
}

export function validateObjectIdParam(req: Request, paramName = 'id'): ValidationIssueItem[] {
  const issues: ValidationIssueItem[] = [];
  const raw = req.params[paramName];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!OBJECT_ID_PATTERN.test(value)) {
    issues.push({
      path: `params.${paramName}`,
      message: `Parameter "${paramName}" must be a valid 24-character lowercase hex ObjectId.`,
    });
  }
  return issues;
}

export function throwIfIssues(issues: ValidationIssueItem[]): void {
  if (issues.length === 0) {
    return;
  }
  const summary = issues.map((i) => i.message).join(' ');
  throw new ApiError(400, summary, 'VALIDATION_ERROR', { issues });
}
