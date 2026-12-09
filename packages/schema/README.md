# @gitdb/schema

Shared schema, validation, ObjectId, and document-path utilities for GitDB.

## Install

```sh
npm install @gitdb/schema
```

## Define and validate a schema

```ts
import { Schema, validateCreate } from '@gitdb/schema';

const userSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, format: 'email' },
});

const result = validateCreate(userSchema, {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
});

if (!result.valid) {
  throw new Error(JSON.stringify(result.issues));
}
```

Schemas can also be serialized with `toSerializableSchema()` and restored with
`Schema.fromJSON()`. This package provides local schema utilities; it does not
connect to or run a GitDB server.

See the [GitDB repository](https://github.com/codes-by-chetan/GitDB) for the full
specification and examples.
