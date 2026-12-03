import { GitDB, GitDBPreconditionError, Schema } from '@gitdb/client';

const endpoint = process.env['GITDB_URL'] ?? 'http://127.0.0.1:3000';
const apiKey = process.env['GITDB_API_KEY'];

if (!apiKey) {
  console.error('Set GITDB_API_KEY and GITDB_URL environment variables before running.');
  process.exit(1);
}

const db = new GitDB({ endpoint, apiKey });

const User = db.model(
  'users',
  new Schema({
    name: { type: String, required: true, minLength: 2 },
    role: { type: String, enum: ['member', 'admin'], default: 'member' },
  })
);

async function run(): Promise<void> {
  const created = await User.create({ name: 'Ada Lovelace', role: 'admin' });
  const id = created.document._id;
  console.log('Created:', id, 'rev:', created.revision);

  const fetched = await User.findById(id);
  console.log('Fetched:', fetched?.document);

  // Demonstrate safe optimistic concurrency retry on stale revision.
  try {
    await User.updateById(id, { role: 'member' }, { revision: '0'.repeat(40) });
  } catch (err) {
    if (err instanceof GitDBPreconditionError) {
      const latest = await User.findById(id, { bypassCache: true });
      if (latest) {
        const retried = await User.updateById(
          id,
          { role: 'member' },
          { revision: latest.revision }
        );
        console.log('Updated after reload, rev:', retried.revision);

        const page = await User.list({ limit: 10 });
        console.log('Bounded list count:', page.items.length);

        await User.deleteById(id, { revision: retried.revision });
        console.log('Deleted:', id);
      }
    } else {
      throw err;
    }
  }
}

void run().catch((err) => {
  console.error('Example script failed:', err);
  process.exit(1);
});
