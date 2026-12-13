import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TreeNode } from "../api";
import { swatch, useDarkMode } from "../categories";
import { formatBytes, formatCount } from "../format";
import { t } from "../i18n";
import { squarify, type Rect } from "../squarify";

export interface Tile {
  node: TreeNode;
  rect: Rect;
  /** Gösterilen klasöre göre çocuk sıra numaraları; gezinilemeyen öğelerde boş. */
  path: number[];
  names: string[];
  level: 0 | 1;
  /** İçinde alt kutular çizilen çerçeve mi? */
  nested: boolean;
}

const GAP = 3;
const HEADER = 24;
const PAD = 5;
// Tuval CSS değişkenini okuyamaz; dile göre seçilen yazı tipi (styles.css --font) çizim anında alınır.
let font = "";
const uiFont = () => (font ||= getComputedStyle(document.documentElement).getPropertyValue("--font").trim());

export function tileLabel(node: TreeNode): string {
  if (node.kind === "small") return t.smallFiles(formatCount(node.files));
  if (node.kind === "rest") return t.more(formatCount(node.childCount));
  return node.name;
}

const inset = (r: Rect, d: number): Rect => ({ x: r.x + d, y: r.y + d, w: r.w - 2 * d, h: r.h - 2 * d });
const visible = (nodes: TreeNode[]) => nodes.filter((n) => n.alloc > 0);

function layoutTiles(root: TreeNode, width: number, height: number): Tile[] {
  const tiles: Tile[] = [];
  for (const { item, rect } of squarify(visible(root.children), (n) => n.alloc, { x: 0, y: 0, w: width, h: height })) {
    const r = inset(rect, GAP / 2);
    if (r.w < 1 || r.h < 1) continue;
    const kids = visible(item.children);
    const nested = kids.length > 0 && r.w >= 90 && r.h >= HEADER + 40;
    tiles.push({ node: item, rect: r, path: item.index >= 0 ? [item.index] : [], names: [item.name], level: 0, nested });
    if (!nested) continue;
    const inner = { x: r.x + PAD, y: r.y + HEADER, w: r.w - 2 * PAD, h: r.h - HEADER - PAD };
    for (const { item: kid, rect: kr } of squarify(kids, (n) => n.alloc, inner)) {
      const ir = inset(kr, 1.5);
      if (ir.w < 1 || ir.h < 1) continue;
      const path = item.index >= 0 && kid.index >= 0 ? [item.index, kid.index] : [];
      tiles.push({ node: kid, rect: ir, path, names: [item.name, kid.name], level: 1, nested: false });
    }
  }
  return tiles;
}

function roundRect(ctx: CanvasRenderingContext2D, r: Rect, radius: number) {
  const rad = Math.max(0, Math.min(radius, r.w / 2, r.h / 2));
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, rad);
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + "…").width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + "…" : "";
}

export const HATCH = {
  safe: { line: "rgba(47, 174, 128, 0.55)", border: "#2FAE80" },
  review: { line: "rgba(214, 160, 20, 0.6)", border: "#D6A014" },
};

/**
 * Temizlik önerisi kapsamındaki kutuların çapraz taraması. Çizgiler tuvalin
 * koordinatlarına hizalı, böylece iç içe kutularda üst üste binince tek desen gibi görünür.
 */
function hatch(ctx: CanvasRenderingContext2D, r: Rect, radius: number, color: string) {
  const step = 7;
  ctx.save();
  roundRect(ctx, r, radius);
  ctx.clip();
  ctx.beginPath();
  for (let c = Math.floor((r.x + r.y) / step) * step; c < r.x + r.w + r.y + r.h; c += step) {
    ctx.moveTo(c - r.y, r.y);
    ctx.lineTo(c - r.y - r.h, r.y + r.h);
  }
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

function draw(
  ctx: CanvasRenderingContext2D,
  tiles: Tile[],
  width: number,
  height: number,
  dark: boolean,
  hovered: Tile | null,
  active: Tile | null,
) {
  const strong = dark ? "#EEECE8" : "#1D1D1F";
  const muted = dark ? "#A19D96" : "#6E6A64";
  ctx.clearRect(0, 0, width, height);
  ctx.textBaseline = "alphabetic";

  for (const tile of tiles) {
    const { rect: r, node } = tile;
    const neutral = node.kind === "small" || node.kind === "rest";
    const sw = swatch(neutral ? "other" : node.category, dark);
    const radius = tile.level === 0 ? 7 : 4;
    const marked = node.cleanup ? HATCH[node.cleanup] : null;
    roundRect(ctx, r, radius);
    ctx.fillStyle = tile.nested ? sw.frame : sw.fill;
    ctx.fill();
    if (marked) hatch(ctx, r, radius, marked.line);
    roundRect(ctx, r, radius);
    ctx.lineWidth = marked ? 1.5 : 1;
    ctx.strokeStyle = marked ? marked.border : sw.stroke;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    const label = tileLabel(node);
    const size = formatBytes(node.alloc);
    if (tile.nested) {
      ctx.font = `600 12px ${uiFont()}`;
      const sizeWidth = ctx.measureText(size).width;
      ctx.fillStyle = muted;
      ctx.fillText(size, r.x + r.w - 8 - sizeWidth, r.y + 16);
      ctx.fillStyle = strong;
      ctx.fillText(fitText(ctx, label, r.w - sizeWidth - 22), r.x + 8, r.y + 16);
    } else if (r.w > 34 && r.h > 18) {
      ctx.font = `${tile.level === 0 ? 600 : 400} ${tile.level === 0 ? 12 : 11}px ${uiFont()}`;
      ctx.fillStyle = tile.level === 0 ? strong : sw.text;
      ctx.fillText(fitText(ctx, label, r.w - 12), r.x + 6, r.y + 15);
      if (r.h > 44 && r.w > 52) {
        const fontSize = Math.round(Math.max(11, Math.min(22, r.w / 7, r.h / 3.2)));
        ctx.font = `600 ${fontSize}px ${uiFont()}`;
        ctx.fillStyle = strong;
        ctx.fillText(fitText(ctx, size, r.w - 12), r.x + 6, r.y + r.h - 8);
      }
    }
    ctx.restore();
  }

  if (hovered) {
    roundRect(ctx, hovered.rect, hovered.level === 0 ? 7 : 4);
    ctx.lineWidth = 2;
    ctx.strokeStyle = dark ? "#FFFFFF" : "#1D1D1F";
    ctx.stroke();
  }
  // Klavye odağı: fareyle seçilenden ayırt edilsin diye marka renginde, kutunun biraz dışında.
  if (active) {
    roundRect(ctx, inset(active.rect, -1.5), 8);
    ctx.lineWidth = 3;
    ctx.strokeStyle = dark ? "#5FD3BC" : "#0E7C6B";
    ctx.stroke();
  }
}

const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Ok tuşu yönündeki en yakın kutu; yön ekseninden sapma iki kat cezalandırılır. */
function neighbor(tiles: Tile[], from: Tile, key: string): Tile | null {
  const a = center(from.rect);
  let best: Tile | null = null;
  let bestScore = Infinity;
  for (const tile of tiles) {
    if (tile === from) continue;
    const b = center(tile.rect);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const [along, across] = key === "ArrowRight" ? [dx, dy] : key === "ArrowLeft" ? [-dx, dy] : key === "ArrowDown" ? [dy, dx] : [-dy, dx];
    if (along <= 0) continue;
    const score = along + 2 * Math.abs(across);
    if (score < bestScore) {
      bestScore = score;
      best = tile;
    }
  }
  return best;
}

interface Props {
  root: TreeNode;
  onOpen: (tile: Tile) => void;
  onHover: (tile: Tile | null) => void;
  /** Sağ tık ya da menü tuşu; konum pencereye göredir. */
  onMenu: (tile: Tile, x: number, y: number) => void;
}

export function Treemap({ root, onOpen, onHover, onMenu }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoveredRef = useRef<Tile | null>(null);
  /** Klavyeyle seçilen kutu; yalnızca tuval odaktayken çizilir. */
  const activeRef = useRef<Tile | null>(null);
  const focusedRef = useRef(false);
  const pointerDown = useRef(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const dark = useDarkMode();

  const tiles = useMemo(() => (size.w > 0 && size.h > 0 ? layoutTiles(root, size.w, size.h) : []), [root, size]);
  // Klavye yalnızca üst seviyedeki kutular arasında gezer; Enter klasörü açar, içi orada görünür.
  const topTiles = useMemo(() => tiles.filter((tile) => tile.level === 0), [tiles]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(size.w * dpr);
    const ph = Math.round(size.h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, tiles, size.w, size.h, dark, hoveredRef.current, focusedRef.current ? activeRef.current : null);
  }, [tiles, size, dark]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // İlk ölçüm hemen: pencere arka plandayken gözlemcinin ilk bildirimi gecikebiliyor.
    const { width, height } = wrap.getBoundingClientRect();
    setSize({ w: Math.floor(width), h: Math.floor(height) });
    const observer = new ResizeObserver(([entry]) => {
      setSize({ w: Math.floor(entry.contentRect.width), h: Math.floor(entry.contentRect.height) });
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    hoveredRef.current = null;
    // Gösterilen klasör ya da boyut değişti: eski kutu artık yok, ilk kutudan devam edilir.
    const previous = activeRef.current;
    activeRef.current = previous ? (topTiles.find((tile) => tile.node === previous.node) ?? topTiles[0] ?? null) : null;
    redraw();
  }, [redraw, topTiles]);

  // Sonra eklenen (daha derindeki) kutu önceliklidir.
  const hit = (x: number, y: number): Tile | null => {
    for (let i = tiles.length - 1; i >= 0; i--) {
      const r = tiles[i].rect;
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return tiles[i];
    }
    return null;
  };

  const pointer = (e: React.MouseEvent) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    return hit(e.clientX - bounds.left, e.clientY - bounds.top);
  };

  const setHovered = (tile: Tile | null) => {
    if (tile === hoveredRef.current) return;
    hoveredRef.current = tile;
    onHover(tile);
    redraw();
  };

  const setActive = (tile: Tile | null) => {
    activeRef.current = tile;
    onHover(tile);
    redraw();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const active = activeRef.current;
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      if (!active) setActive(topTiles[0] ?? null);
      else {
        const next = neighbor(topTiles, active, e.key);
        if (next) setActive(next);
      }
    } else if ((e.key === "Enter" || e.key === " ") && active) {
      e.preventDefault();
      onOpen(active);
    } else if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && active) {
      e.preventDefault();
      const bounds = e.currentTarget.getBoundingClientRect();
      const c = center(active.rect);
      onMenu(active, bounds.left + c.x, bounds.top + c.y);
    }
  };

  return (
    <div className="treemap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="img"
        aria-label={t.treemapLabel}
        style={{ width: size.w, height: size.h, cursor: hoveredRef.current?.node.kind === "dir" ? "pointer" : "default" }}
        onMouseMove={(e) => setHovered(pointer(e))}
        onMouseLeave={() => setHovered(null)}
        onClick={(e) => {
          const tile = pointer(e);
          if (tile) onOpen(tile);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          const tile = pointer(e);
          if (tile) onMenu(tile, e.clientX, e.clientY);
        }}
        // Fareyle tıklayınca da odak gelir; çerçeve yalnızca klavyeyle gelindiğinde görünür.
        onMouseDown={() => (pointerDown.current = true)}
        onFocus={() => {
          if (pointerDown.current) return;
          focusedRef.current = true;
          activeRef.current ??= topTiles[0] ?? null;
          if (activeRef.current) onHover(activeRef.current);
          redraw();
        }}
        onBlur={() => {
          pointerDown.current = false;
          focusedRef.current = false;
          redraw();
        }}
        onKeyDown={(e) => {
          focusedRef.current = true;
          onKeyDown(e);
        }}
      />
    </div>
  );
}
