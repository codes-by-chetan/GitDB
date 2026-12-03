import { Schema, validateCollectionName } from '@gitdb/schema';

/**
 * In-memory registry of server-enforced collection schemas loaded from `.gitdb/schemas/*.json`.
 */
export class SchemaRegistry {
  private readonly schemas = new Map<string, Schema>();

  public set(collection: string, schema: Schema): void {
    const validName = validateCollectionName(collection);
    this.schemas.set(validName, schema);
  }

  public get(collection: string): Schema | undefined {
    const validName = validateCollectionName(collection);
    return this.schemas.get(validName);
  }

  public has(collection: string): boolean {
    const validName = validateCollectionName(collection);
    return this.schemas.has(validName);
  }

  public delete(collection: string): boolean {
    const validName = validateCollectionName(collection);
    return this.schemas.delete(validName);
  }

  public listCollections(): string[] {
    return Array.from(this.schemas.keys()).sort();
  }

  public clear(): void {
    this.schemas.clear();
  }
}
