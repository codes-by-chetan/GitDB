import express, { type NextFunction, type Request, type Response } from 'express';
import {
  GitDB,
  GitDBClientError,
  GitDBConflictError,
  GitDBNotFoundError,
  GitDBPreconditionError,
  GitDBRateLimitError,
  GitDBValidationError,
  Schema,
} from '@gitdb/client';

const endpoint = process.env['GITDB_URL'] ?? 'http://127.0.0.1:3000';
const apiKey = process.env['GITDB_API_KEY'] ?? 'replace_with_env_api_key';

const db = new GitDB({ endpoint, apiKey });
const User = db.model(
  'users',
  new Schema({
    name: { type: String, required: true, minLength: 2 },
    email: { type: String, required: true },
  })
);

export const expressApp = express();
expressApp.use(express.json());

expressApp.post('/users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body as { name: string; email: string };
    const created = await User.create(body);
    res.setHeader('ETag', `"${created.revision}"`);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

expressApp.get('/users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = typeof req.query['limit'] === 'string' ? Number(req.query['limit']) : 20;
    const cursor = typeof req.query['cursor'] === 'string' ? req.query['cursor'] : undefined;
    const page = await User.list({ limit, cursor });
    res.json(page);
  } catch (err) {
    next(err);
  }
});

expressApp.get('/users/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const record = await User.findById(String(req.params['id']));
    if (!record) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.setHeader('ETag', `"${record.revision}"`);
    res.json(record);
  } catch (err) {
    next(err);
  }
});

expressApp.patch('/users/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ifMatch =
      req
        .header('if-match')
        ?.replace(/^W\/|"/g, '')
        .trim() ?? '';
    const updated = await User.updateById(
      String(req.params['id']),
      req.body as { name?: string; email?: string },
      { revision: ifMatch }
    );
    res.setHeader('ETag', `"${updated.revision}"`);
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

expressApp.delete('/users/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ifMatch =
      req
        .header('if-match')
        ?.replace(/^W\/|"/g, '')
        .trim() ?? '';
    const deleted = await User.deleteById(String(req.params['id']), { revision: ifMatch });
    res.json(deleted);
  } catch (err) {
    next(err);
  }
});

expressApp.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof GitDBValidationError) {
    res.status(422).json({ error: err.message, issues: err.issues });
    return;
  }
  if (err instanceof GitDBNotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }
  if (err instanceof GitDBPreconditionError) {
    res.status(412).json({ error: err.message });
    return;
  }
  if (err instanceof GitDBConflictError) {
    res.status(409).json({ error: err.message });
    return;
  }
  if (err instanceof GitDBRateLimitError) {
    if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds));
    res.status(429).json({ error: err.message });
    return;
  }
  if (err instanceof GitDBClientError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: 'Internal backend error' });
});

if (process.argv[1]?.endsWith('server.js')) {
  const port = Number(process.env['PORT'] ?? 4000);
  expressApp.listen(port, () => {
    console.log(`Express + GitDB example listening on http://127.0.0.1:${port}`);
  });
}
