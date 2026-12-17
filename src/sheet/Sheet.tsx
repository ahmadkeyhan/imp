import { useEffect, useMemo, useRef, useState } from 'react';
import { hiveFeatures } from '../features.ts';
import type { Features } from '../features.ts';
import { ART_H, ART_W, generateHive, measureHive } from '../hive.ts';
import type { Hive } from '../hive.ts';
import { randomHash, seeded } from '../seed.ts';
import { STROKE_PREVIEW_BACKGROUND } from '../solidScene.ts';
import { pickStyle } from '../style.ts';
import { captureThumbnail } from './capture.ts';

type SheetMetrics = Features & { Topology: string; Cells: number; Loops: number; Paradoxes: number };

type Entry = {
  hash: string;
  hive: Hive;
  metrics: SheetMetrics;
  ms: number;
  /** Set when another seed in this batch drew the same beams. */
  match: number | null;
};

const SIZES = [48, 96, 192];
const THUMB = 220;
const METRICS: Array<keyof SheetMetrics> = [
  'Rarity',
  'Topology',
  'Footprint',
  'Symmetry',
  'Density',
  'Ink',
  'Sites',
  'Pattern',
  'Hatching',
  'Stroke breakup',
  'Corners',
  'Void',
  'Weaves',
  'Pieces',
  'Paradoxes',
  'Loops',
  'Cells',
];

function structureKey(hive: Hive): string {
  return hive.tiles
    .filter((tile) => tile.name !== '000000')
    .map((tile) => `${tile.q},${tile.r}:${tile.name}`)
    .join(' ');
}

function makeBatch(count: number): Entry[] {
  const entries: Entry[] = Array.from({ length: count }, () => {
    const hash = randomHash();
    const rnd = seeded(hash);
    const start = performance.now();
    const hive = generateHive(rnd);
    const ms = performance.now() - start;
    const art = pickStyle(rnd);
    const measure = measureHive(hive.tiles);
    const metrics = {
      ...hiveFeatures(hive, art, measure),
      Topology: measure.topology,
      Cells: measure.cells,
      Loops: measure.loops,
      Paradoxes: measure.paradoxes,
    };
    return { hash, hive, metrics, ms, match: null };
  });
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = structureKey(entry.hive);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  let match = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    match += 1;
    for (const entry of group) entry.match = match;
  }
  return entries;
}

function tally(entries: Entry[], key: (entry: Entry) => string | number): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const value = String(key(entry));
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => {
    const na = Number(a[0]);
    const nb = Number(b[0]);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return b[1] - a[1];
  });
}

function Thumb({ entry }: { entry: Entry }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const width = THUMB;
  const height = Math.round((THUMB * ART_H) / ART_W);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const controller = new AbortController();
    const capture = () => captureThumbnail({
      hash: entry.hash,
      canvas,
      signal: controller.signal,
      onError: () => setFailed(true),
    });
    const observer = new IntersectionObserver(([card]) => {
      if (!card.isIntersecting) return;
      observer.disconnect();
      capture();
    }, { rootMargin: '220px' });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [entry.hash]);
  if (failed) return <span className="thumb-error" style={{ width, height }}>Capture unavailable</span>;
  return (
    <canvas
      ref={ref}
      width={width}
      height={height}
      style={{
        width,
        height,
        background: STROKE_PREVIEW_BACKGROUND,
        borderRadius: 4,
      }}
    />
  );
}

function Histogram({ title, rows, total, active, onPick }: {
  title: string;
  rows: Array<[string, number]>;
  total: number;
  active: string | null;
  onPick: (value: string | null) => void;
}) {
  const peak = Math.max(1, ...rows.map(([, count]) => count));
  return (
    <section className="stat">
      <h2>{title}</h2>
      {rows.map(([value, count]) => (
        <button
          key={value}
          className={`bar${active === value ? ' active' : ''}`}
          onClick={() => onPick(active === value ? null : value)}
        >
          <span className="label">{value}</span>
          <span className="track">
            <span className="fill" style={{ width: `${(count / peak) * 100}%` }} />
          </span>
          <span className="count">
            {count} <em>{Math.round((count / total) * 100)}%</em>
          </span>
        </button>
      ))}
    </section>
  );
}

export default function Sheet() {
  const [size, setSize] = useState(96);
  const [batch, setBatch] = useState(() => makeBatch(96));
  const [filters, setFilters] = useState<Partial<Record<keyof SheetMetrics, string>>>({});

  const shown = useMemo(
    () =>
      batch
        .filter((entry) =>
          METRICS.every((metric) => filters[metric] === undefined || String(entry.metrics[metric]) === filters[metric]),
        )
        .sort((a, b) => (a.match ?? Infinity) - (b.match ?? Infinity)),
    [batch, filters],
  );

  const pick = (metric: keyof SheetMetrics, value: string | null) =>
    setFilters((current) => {
      const next = { ...current };
      if (value === null) delete next[metric];
      else next[metric] = value;
      return next;
    });

  const regenerate = (count: number) => {
    setSize(count);
    setBatch(makeBatch(count));
  };

  const slowest = Math.max(...batch.map((entry) => entry.ms));
  const average = batch.reduce((sum, entry) => sum + entry.ms, 0) / batch.length;
  const matched = batch.filter((entry) => entry.match !== null).length;
  const matchGroups = new Set(batch.map((entry) => entry.match).filter((match) => match !== null)).size;

  return (
    <main>
      <header>
        <h1>Imp — contact sheet</h1>
        <div className="controls">
          {SIZES.map((count) => (
            <button key={count} className={count === size ? 'active' : ''} onClick={() => regenerate(count)}>
              {count}
            </button>
          ))}
          <button className="primary" onClick={() => regenerate(size)}>
            New batch
          </button>
        </div>
        <p className="meta">
          {batch.length} seeds · {matched} matching {matched === 1 ? 'seed' : 'seeds'} in{' '}
          {matchGroups} {matchGroups === 1 ? 'shape' : 'shapes'} · generation avg {average.toFixed(1)} ms, slowest{' '}
          {slowest.toFixed(1)} ms · showing {shown.length}
        </p>
      </header>

      <div className="stats">
        {METRICS.map((metric) => (
          <Histogram
            key={metric}
            title={metric}
            rows={tally(batch, (entry) => entry.metrics[metric])}
            total={batch.length}
            active={filters[metric] ?? null}
            onPick={(value) => pick(metric, value)}
          />
        ))}
      </div>

      <div className="grid">
        {shown.map((entry) => (
          <a
            key={entry.hash}
            className={entry.match === null ? 'card' : 'card match'}
            href={`./?s=${entry.hash}`}
            target="_blank"
            rel="noreferrer"
          >
            <Thumb entry={entry} />
            <span className="caption">
              <strong>{entry.metrics.Topology}</strong>
              <span>{entry.metrics.Rarity}</span>
              {entry.metrics.Symmetry !== 'None' && <strong>{entry.metrics.Symmetry}</strong>}
              {entry.match !== null && <em>match {entry.match}</em>}
              <span>
                {entry.metrics.Footprint} · {entry.metrics.Density} · {entry.metrics.Paradoxes} of{' '}
                {entry.metrics.Loops} loops break
              </span>
              <span>{entry.metrics.Ink}</span>
              <code>{entry.hash.slice(0, 8)}</code>
            </span>
          </a>
        ))}
      </div>
    </main>
  );
}
