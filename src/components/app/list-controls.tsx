// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

export type ListFilter<T> = { label: string; test: (item: T) => boolean };
export type ListSort<T> = { label: string; compare: (a: T, b: T) => number };

type Options<T> = {
  /** Text a search matches against, lower-cased by the hook. */
  text: (item: T) => string;
  filters?: ListFilter<T>[];
  /** The first sort is the default. */
  sorts: ListSort<T>[];
  pageSize?: number;
  /** Controls show only once the list is longer than this (default 0: on every non-empty list). */
  threshold?: number;
};

/** Search, filter, sort and pagination for a list; inactive (shows everything) while the list is empty. */
export function useListControls<T>(items: T[], { text, filters = [], sorts, pageSize = 10, threshold = 0 }: Options<T>) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(-1);
  const [sort, setSort] = useState(0);
  const [page, setPage] = useState(0);
  const active = items.length > threshold;

  const result = useMemo(() => {
    if (!active) return items;
    const q = query.trim().toLowerCase();
    const f = filters[filter];
    const out = items.filter((item) => (!f || f.test(item)) && (!q || text(item).toLowerCase().includes(q)));
    return out.sort(sorts[sort]?.compare ?? (() => 0));
    // `text`, `filters` and `sorts` are rebuilt each render; the indexes are what change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, active, query, filter, sort]);

  const pages = Math.max(1, Math.ceil(result.length / pageSize));
  const current = Math.min(page, pages - 1);
  useEffect(() => setPage(0), [query, filter, sort]);

  const visible = active ? result.slice(current * pageSize, (current + 1) * pageSize) : items;

  const controls = !active ? null : (
    <div className="app-listbar">
      <input
        className="app-input app-listbar-search"
        type="search"
        placeholder="Search…"
        aria-label="Search the list"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {filters.length > 0 && (
        <div className="app-listbar-chips" role="group" aria-label="Filter">
          {[{ label: "All", count: items.length }, ...filters.map((f) => ({ label: f.label, count: items.filter(f.test).length }))].map((f, i) =>
            // A filter with nothing to show is hidden unless it is the one selected.
            f.count === 0 && filter !== i - 1 ? null : (
              <button key={f.label} type="button" aria-pressed={filter === i - 1} onClick={() => setFilter(i - 1)}>
                {f.label}
                <span>{f.count}</span>
              </button>
            ),
          )}
        </div>
      )}
      <label className="app-listbar-sort">
        <span>Sort</span>
        <select value={sort} onChange={(e) => setSort(Number(e.target.value))}>
          {sorts.map((s, i) => (
            <option key={s.label} value={i}>{s.label}</option>
          ))}
        </select>
      </label>
    </div>
  );

  const pager: ReactNode = !active ? null : (
    <div className="app-pager">
      <p className="app-fine">
        {result.length === 0
          ? "Nothing matches."
          : `${current * pageSize + 1}–${Math.min(result.length, (current + 1) * pageSize)} of ${result.length}${result.length !== items.length ? ` (${items.length} in all)` : ""}`}
      </p>
      {pages > 1 && (
        <div className="app-pager-nav">
          <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0} aria-label="Previous page">←</button>
          {pageList(current, pages).map((p, i) =>
            p < 0 ? (
              <span key={`gap-${i}`}>…</span>
            ) : (
              <button key={p} type="button" aria-current={p === current ? "page" : undefined} onClick={() => setPage(p)}>
                {p + 1}
              </button>
            ),
          )}
          <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages - 1} aria-label="Next page">→</button>
        </div>
      )}
    </div>
  );

  return { visible, controls, pager };
}

/** Page indexes to show, with -1 for a gap: first, last, and two either side of the current one. */
function pageList(current: number, pages: number) {
  const out: number[] = [];
  for (let p = 0; p < pages; p++) {
    if (p === 0 || p === pages - 1 || Math.abs(p - current) <= 1) out.push(p);
    else if (out[out.length - 1] !== -1) out.push(-1);
  }
  return out;
}
