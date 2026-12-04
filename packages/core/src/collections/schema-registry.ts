import {
  DEFAULT_DATABASE_NAME,
  Schema,
  validateCollectionName,
  validateDatabaseName,
} from '@gitdb/schema';

/**
 * In-memory registry of server-enforced collection schemas organized by `(database, collection)`.
 */
export class SchemaRegistry {
  private readonly schemasByDb = new Map<string, Map<string, Schema>>();

  private getOrCreateDbMap(database: string): Map<string, Schema> {
    const validDb = validateDatabaseName(database);
    let colMap = this.schemasByDb.get(validDb);
    if (!colMap) {
      colMap = new Map<string, Schema>();
      this.schemasByDb.set(validDb, colMap);
    }
    return colMap;
  }

  public set(collection: string, schema: Schema, database = DEFAULT_DATABASE_NAME): void {
    const validDb = validateDatabaseName(database);
    const validName = validateCollectionName(collection);
    this.getOrCreateDbMap(validDb).set(validName, schema);
  }

  public get(collection: string, database = DEFAULT_DATABASE_NAME): Schema | undefined {
    const validDb = validateDatabaseName(database);
    const validName = validateCollectionName(collection);
    return this.schemasByDb.get(validDb)?.get(validName);
  }

  public has(collection: string, database = DEFAULT_DATABASE_NAME): boolean {
    const validDb = validateDatabaseName(database);
    const validName = validateCollectionName(collection);
    return Boolean(this.schemasByDb.get(validDb)?.has(validName));
  }

  public delete(collection: string, database = DEFAULT_DATABASE_NAME): boolean {
    const validDb = validateDatabaseName(database);
    const validName = validateCollectionName(collection);
    return Boolean(this.schemasByDb.get(validDb)?.delete(validName));
  }

  public listCollections(database = DEFAULT_DATABASE_NAME): string[] {
    const validDb = validateDatabaseName(database);
    return Array.from(this.schemasByDb.get(validDb)?.keys() ?? []).sort();
  }

  public listDatabases(): string[] {
    return Array.from(this.schemasByDb.keys()).sort();
  }

  public clear(database?: string): void {
    if (database !== undefined) {
      const validDb = validateDatabaseName(database);
      this.schemasByDb.delete(validDb);
      return;
    }
    this.schemasByDb.clear();
  }
}
