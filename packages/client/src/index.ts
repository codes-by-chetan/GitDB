export const CLIENT_PACKAGE_NAME = '@gitdb/client';

export {
  Schema,
  SchemaValidationError,
  type SchemaHookName,
  type SchemaOptions,
  type SchemaPostHookContext,
  type SchemaPreHookContext,
  type StrictMode,
} from '@gitdb/schema';
export * from './errors.js';
export * from './http.js';
export * from './query-builder.js';
export * from './document-instance.js';
export * from './model.js';
export * from './gitdb.js';
