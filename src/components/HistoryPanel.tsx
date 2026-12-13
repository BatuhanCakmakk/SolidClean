import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HistoryEntry } from "../api";
import { formatBytes, formatCount, formatDate } from "../format";
import { locale, t } from "../i18n";

/** Grafik en az bu kadar temizlikten sonra çizilir; daha azında toplamlar yeter. */
const MIN_POINTS = 3;

const reclaimed = (e: HistoryEntry) => e.freed + e.recycled;

export function HistoryPanel({ entries }: { entries: HistoryEntry[] }) {
  if (entries.length === 0) return <p className="side-empty muted">{t.noHistory}</p>;
  const freed = entries.reduce((s, e) => s + e.freed, 0);
  const moved = entries.reduce((s, e) => s + e.recycled, 0);
  // Hiçbir şey açmayan temizlikler grafikte nokta olmaz.
  const gains = entries.filter((e) => reclaimed(e) > 0);
  return (
    <div className="history-panel">
      <div className="history-summary">
        <span className="history-summary-label">{t.reclaimedTotal}</span>
        <strong>{formatBytes(freed + moved)}</strong>
        <span className="history-summary-sub">
          {[t.cleanupCount(formatCount(entries.length)), freed > 0 ? t.freedNow(formatBytes(freed)) : null, moved > 0 ? t.movedToBin(formatBytes(moved)) : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {gains.length >= MIN_POINTS && <HistoryChart entries={gains} />}
      <ul className="history">
        {entries.map((e) => (
          <li key={e.time}>
            <div className="history-head">
              <span>{new Date(e.time).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}</span>
              <span className="history-total">
                {e.freed > 0 && <span className="gain">{t.freedNow(formatBytes(e.freed))}</span>}
                {e.recycled > 0 && <span>{t.movedToBin(formatBytes(e.recycled))}</span>}
              </span>
            </div>
            <div className="history-items">
              {e.items
                .filter((o) => o.status !== "skipped")
                .map((o) => o.name)
                .join(", ")}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

const HEIGHT = 120;
const PAD = { top: 18, right: 10, bottom: 20, left: 10 };

/**
 * Zaman içinde geri kazanılan toplam alan (kalıcı silinen + Geri Dönüşüm Kutusu'na taşınan).
 * Tek seri, basamak çizgisi: toplam yalnızca bir temizlik olduğunda artar. Altındaki liste
 * aynı verinin tablo görünümü.
 */
function HistoryChart({ entries }: { entries: HistoryEntry[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    // İlk ölçüm hemen; gözlemci yalnızca sonraki boyut değişikliklerini yakalar.
    setWidth(Math.floor(el.getBoundingClientRect().width));
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const points = useMemo(() => {
    let total = 0;
    return [...entries]
      .sort((a, b) => a.time - b.time)
      .map((e) => ({ time: e.time, amount: reclaimed(e), total: (total += reclaimed(e)) }));
  }, [entries]);

  const first = points[0].time;
  const last = points[points.length - 1].time;
  const max = points[points.length - 1].total || 1;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (time: number) => PAD.left + (last > first ? ((time - first) / (last - first)) * plotW : plotW / 2);
  const y = (value: number) => PAD.top + plotH - (value / max) * plotH;
  const base = y(0);

  let line = `M ${x(first)} ${base}`;
  for (const p of points) line += ` H ${x(p.time)} V ${y(p.total)}`;
  const area = `${line} H ${x(last)} V ${base} Z`;

  const nearest = (clientX: number) => {
    const left = wrap.current?.getBoundingClientRect().left ?? 0;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.time) - (clientX - left)) < Math.abs(x(points[best].time) - (clientX - left))) best = i;
    });
    return best;
  };

  const active = hover === null ? null : points[hover];
  return (
    <div className="history-chart" ref={wrap} onMouseMove={(e) => setHover(nearest(e.clientX))} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={t.historyChart}>
          <line className="chart-base" x1={PAD.left} x2={width - PAD.right} y1={base} y2={base} />
          <path className="chart-area" d={area} />
          <path className="chart-line" d={line} />
          {active && <line className="chart-cross" x1={x(active.time)} x2={x(active.time)} y1={PAD.top} y2={base} />}
          {points.map((p, i) => (
            <circle key={p.time} className={`chart-dot ${i === hover ? "active" : ""}`} cx={x(p.time)} cy={y(p.total)} r={4} />
          ))}
          <text className="chart-label" x={PAD.left} y={11}>
            {formatBytes(max)}
          </text>
          <text className="chart-label" x={PAD.left} y={HEIGHT - 5}>
            {formatDate(first)}
          </text>
          <text className="chart-label" x={width - PAD.right} y={HEIGHT - 5} textAnchor="end">
            {formatDate(last)}
          </text>
        </svg>
      )}
      {active && (
        <div className="chart-tip" style={{ left: Math.min(Math.max(x(active.time), 70), width - 70) }}>
          <span>{formatDate(active.time)}</span>
          <strong>{formatBytes(active.total)}</strong>
          <span>+{formatBytes(active.amount)}</span>
        </div>
      )}
    </div>
  );
}
