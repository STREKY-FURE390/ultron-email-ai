import { useMemo, useState } from 'react';
import { Search, ShieldCheck } from 'lucide-react';
import type { ActivityLogEntry } from '../shared/types';

export function ActivityLogView({ entries }: { entries: ActivityLogEntry[] }) {
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        entry.action.toLowerCase().includes(q) ||
        entry.target.toLowerCase().includes(q) ||
        entry.detail.toLowerCase().includes(q)
      );
    });
  }, [entries, categoryFilter, searchQuery]);

  const statusTone = (status: ActivityLogEntry['status']) => {
    if (status === 'success') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    if (status === 'blocked') return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    if (status === 'pending') return 'border-sky-500/30 bg-sky-500/10 text-sky-300';
    return 'border-red-500/35 bg-red-500/10 text-red-300';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-800 pb-5">
        <div>
          <p className="font-mono text-xs uppercase tracking-widest text-red-400">
            Security / Activity Audit Log
          </p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-50">
            Integration & Action Audit Trail
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            Redacted server-side log of provider tests, OAuth token exchanges & refreshes, approval gates, and workspace API operations.
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          <span>Secrets Automatically Redacted</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {['all', 'ai_provider', 'oauth', 'email', 'calendar', 'assistant', 'security'].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-lg border px-2.5 py-1.5 font-mono text-xs capitalize transition-colors whitespace-nowrap ${
                categoryFilter === cat
                  ? 'border-red-500/50 bg-red-500/15 text-red-200'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {cat.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter activity..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-red-500/60 focus:outline-none"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-[#111115]">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-zinc-500">
            No matching audit events recorded yet. Connect an AI provider or OAuth account to begin logging.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 bg-zinc-950/60 font-mono text-[11px] uppercase text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Telemetry</th>
                  <th className="px-4 py-3">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filtered.map((entry) => (
                  <tr key={entry.id} className="hover:bg-zinc-900/40">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-400 tabular-nums whitespace-nowrap">
                      {new Date(entry.timestamp).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                      {entry.category}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-100 whitespace-nowrap">
                      {entry.action}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-200 whitespace-nowrap">{entry.target}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-block rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${statusTone(entry.status)}`}
                      >
                        {entry.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[10px] text-zinc-400 whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1">
                        {entry.errorType && (
                          <span className="rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-red-300">
                            {entry.errorType}
                          </span>
                        )}
                        {typeof entry.retryAttempt === 'number' && (
                          <span className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-zinc-300">
                            retry #{entry.retryAttempt}
                          </span>
                        )}
                        {typeof entry.responseTimeMs === 'number' && (
                          <span className="text-zinc-400 tabular-nums">{entry.responseTimeMs}ms</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-zinc-400 max-w-md truncate" title={entry.detail}>
                      {entry.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
