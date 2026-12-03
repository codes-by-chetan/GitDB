/**
 * Represents a single field-level or structural schema validation failure.
 */
export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

/**
 * Validation error thrown by `@gitdb/schema` helpers without introducing a circular core dependency.
 */
export class SchemaValidationError extends Error {
  public readonly issues: readonly ValidationIssue[];

  constructor(message: string, issues: readonly ValidationIssue[] = []) {
    super(message);
    this.name = 'SchemaValidationError';
    this.issues = issues;
  }
}
