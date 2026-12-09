# @gitdb/client

TypeScript/JavaScript HTTP SDK for applications that use a running GitDB server.
The client communicates with the server; it does not connect directly to GitHub
or run the server itself.

## Install

```sh
npm install @gitdb/client
```

## Connect to GitDB

```ts
import { GitDB, Schema } from '@gitdb/client';

const db = new GitDB({
  endpoint: process.env.GITDB_URL!,
  apiKey: process.env.GITDB_API_KEY!,
});

const userSchema = new Schema({
  name: { type: String, required: true },
  email: { type: String, required: true },
});

const User = db.model('users', userSchema);
const created = await User.create({
  name: 'Ada Lovelace',
  email: 'ada@example.com',
});
```

`GITDB_URL` must point to a reachable GitDB server, and `GITDB_API_KEY` must be a
valid key for that server. Keep API keys in server-side environment variables;
do not expose them in browser code.

See the [GitDB repository](https://github.com/codes-by-chetan/GitDB) for setup
instructions, API details, and examples.
