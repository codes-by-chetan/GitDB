import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '../api/client.js';

interface LogEntryDto {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export function LogsPage() {
  const [logs, setLogs] = useState<LogEntryDto[]>([]);
  const [filter, setFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    const res = await adminFetch<{ logs: LogEntryDto[] }>('/admin/logs');
    setLogs(res.logs.slice().reverse());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = logs.filter((entry) => {
    if (filter !== 'all' && entry.level !== filter) return false;
    if (query.trim() && !entry.message.toLowerCase().includes(query.trim().toLowerCase())) {
      return false;
    }
    return true;
  });

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>Logs &amp; Monitoring (Redacted)</h2>
        <button type="button" className="btn" onClick={() => void load()}>
          Refresh Logs
        </button>
      </div>

      <div className="card">
        <div className="row" style={{ marginBottom: 14 }}>
          <select
            style={{ maxWidth: 160 }}
            value={filter}
            onChange={(e) => setFilter(e.target.value as 'all' | 'info' | 'warn' | 'error')}
          >
            <option value="all">All Levels</option>
            <option value="info">Info</option>
            <option value="warn">Warnings</option>
            <option value="error">Errors</option>
          </select>
          <input
            style={{ maxWidth: 340 }}
            placeholder="Filter log text..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <table>
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Level</th>
              <th>Event</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((item, idx) => (
              <tr key={`${item.ts}_${idx}`}>
                <td className="mono">{item.ts}</td>
                <td>
                  <span
                    className={`badge ${item.level === 'error' ? 'badge-err' : item.level === 'warn' ? 'badge-warn' : 'badge-ok'}`}
                  >
                    {item.level}
                  </span>
                </td>
                <td className="mono">{item.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
