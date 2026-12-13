import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import logoUrl from "./assets/logo.svg";
import {
  api,
  FLAG_CLOUD,
  FLAG_DENIED,
  FLAG_LINK,
  type Category,
  type FileEntry,
  type Finding,
  type HistoryEntry,
  type Locations,
  type NodeKind,
  type Outcome,
  type Safety,
  type ScanProgress,
  type ScanSummary,
  type TreeResponse,
  type Volume,
} from "./api";
import { categoryColor } from "./categories";
import { AboutDialog } from "./components/AboutDialog";
import { CleanupDialog } from "./components/CleanupDialog";
import { HistoryPanel } from "./components/HistoryPanel";
import { OpenIcon } from "./components/icons";
import { LargestFiles } from "./components/LargestFiles";
import { ContextMenu, overlayOpen, type MenuItem } from "./components/Menu";
import { MoreMenu } from "./components/MoreMenu";
import { Recommendations, selectedBytes } from "./components/Recommendations";
import { HATCH, tileLabel, Treemap, type Tile } from "./components/Treemap";
import { UninstallDialog } from "./components/UninstallDialog";
import { formatBytes, formatCount, formatDate, formatPercent, formatSeconds, joinPath } from "./format";
import { lang, t } from "./i18n";

type Phase = "idle" | "scanning" | "done";
type Tab = "recommendations" | "largest" | "history";

interface Crumb {
  index: number;
  name: string;
}

/** Gezgin altındaki bilgi şeridinde gösterilen öğe. */
interface Focus {
  label: string;
  kind: NodeKind;
  category: Category;
  flags: number;
  size: number;
  alloc: number;
  files: number;
  dirs: number;
  modified: number;
  cleanup: Safety | null;
  path: string;
}

const LIST_LIMIT = 40;

function volumeFor(locations: Locations | null, path: string): Volume | undefined {
  const lower = path.toLowerCase();
  return locations?.volumes.find((v) => lower.startsWith(v.root.toLowerCase()));
}

const volumeLabel = (v: Volume) => `${v.label || t.localDisk} (${v.root.slice(0, 2)}) · ${t.freeOf(formatBytes(v.free))}`;

/** `path`, `target`'ın kendisi ya da içinde mi? (büyük/küçük harf duyarsız) */
function within(path: string, target: string): boolean {
  const p = path.toLowerCase();
  const tg = target.toLowerCase().replace(/\\$/, "");
  return p === tg || p.startsWith(tg + "\\");
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;

const defaultSelection = (findings: Finding[]) =>
  new Set(findings.filter((f) => f.safety === "safe" && !f.manual).map((f) => f.id));

export default function App() {
  const [locations, setLocations] = useState<Locations | null>(null);
  const [root, setRoot] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [summary, setSummary] = useState<ScanSummary | null>(null);
  const [nav, setNav] = useState<Crumb[]>([]);
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cleaning, setCleaning] = useState(false);
  /** Temizlikten sonra öneriler yeniden hesaplansın diye artırılır. */
  const [analysisRun, setAnalysisRun] = useState(0);
  const [treeStale, setTreeStale] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [tab, setTab] = useState<Tab>("recommendations");
  const [error, setError] = useState<string | null>(null);
  /** Doluysa bir sonraki öneri hesabında varsayılan seçim yerine bu seçim kullanılır. */
  const keepSelection = useRef<Set<string> | null>(null);
  const [uninstall, setUninstall] = useState<Focus | null>(null);
  const [about, setAbout] = useState(false);
  /** "Bunu bir daha önerme" denen önerilerin kimlikleri; bu bilgisayarda saklanır. */
  const [ignored, setIgnored] = useState<string[]>(readIgnored);

  useEffect(() => writeIgnored(ignored), [ignored]);

  useEffect(() => {
    api
      .locations()
      .then((l) => {
        setLocations(l);
        setRoot(volumeFor(l, l.systemDrive)?.root ?? l.home);
      })
      .catch((e) => setError(String(e)));
    api.history().then(setHistory).catch(() => {});
  }, []);

  useEffect(() => {
    const unlisten = [
      api.onProgress(setProgress),
      api.onDone((s) => {
        setSummary(s);
        setNav([]);
        setPhase(s.error ? "idle" : "done");
        if (s.error) setError(s.error);
      }),
    ];
    return () => unlisten.forEach((p) => p.then((off) => off()));
  }, []);

  // Tarama bitince öneriler hesaplanır; taranmış ağaç sayesinde çoğu klasör tekrar okunmaz.
  useEffect(() => {
    if (phase !== "done") return;
    let alive = true;
    setFindings(null);
    api
      .analyze(lang)
      .then((f) => {
        if (!alive) return;
        // Yeni taramada güvenliler seçili gelir; temizlikten sonra kullanıcının seçimi korunur.
        const keep = keepSelection.current;
        keepSelection.current = null;
        setFindings(f);
        setSelected(keep ? new Set(f.filter((x) => keep.has(x.id)).map((x) => x.id)) : defaultSelection(f));
      })
      .catch((e) => setError(String(e)));
    return () => {
      alive = false;
    };
  }, [phase, summary, analysisRun]);

  // Öneriler gelince ağaç yeniden istenir: taralı işaretler onlarla birlikte gelir.
  useEffect(() => {
    if (phase !== "done") return;
    let alive = true;
    api
      .tree(nav.map((c) => c.index), 2, LIST_LIMIT)
      .then((r) => {
        if (!alive) return;
        setTree(r);
        setFocus(null);
      })
      .catch((e) => setError(String(e)));
    return () => {
      alive = false;
    };
  }, [phase, nav, summary, findings]);

  // Backspace, Alt+Sol ve farenin geri tuşu bir üst klasöre çıkar. Açık menü ya da pencere varken,
  // ya da bir alana yazılırken çalışmaz.
  useEffect(() => {
    const goUp = () => setNav((prev) => (prev.length ? prev.slice(0, -1) : prev));
    const onKey = (e: KeyboardEvent) => {
      if (overlayOpen() || typing(e.target)) return;
      if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) {
        e.preventDefault();
        goUp();
      }
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 && !overlayOpen()) {
        e.preventDefault();
        goUp();
      }
    };
    // WebView'in kendi sağ tık menüsü (Yenile, Yazdır…) uygulamada anlamsız; yerine kendi menülerimiz var.
    const onContext = (e: MouseEvent) => {
      if (import.meta.env.PROD && !typing(e.target)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    document.addEventListener("contextmenu", onContext);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
      document.removeEventListener("contextmenu", onContext);
    };
  }, []);

  const startScan = async () => {
    setError(null);
    setTree(null);
    setSummary(null);
    setProgress(null);
    setFocus(null);
    setFindings(null);
    setSelected(new Set());
    setTreeStale(false);
    setPhase("scanning");
    try {
      await api.startScan(root);
    } catch (e) {
      setError(String(e));
      setPhase("idle");
    }
  };

  const reveal = useCallback((path: string) => api.reveal(path).catch((e) => setError(String(e))), []);
  const copyPath = (path: string) => navigator.clipboard.writeText(path).catch((e) => setError(String(e)));
  const ignore = (id: string) => setIgnored((prev) => (prev.includes(id) ? prev : [...prev, id]));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const finishCleanup = (outcomes: Outcome[] | null) => {
    setCleaning(false);
    if (!outcomes || outcomes.every((o) => o.status === "skipped")) return;
    // Kullanıcının seçimi korunur; yalnızca temizlenenlerin işareti kalkar. Atlananlar ve
    // yapılamayanlar seçili kalır, tekrar denenebilir.
    const cleaned = new Set(outcomes.filter((o) => o.status === "done" || o.status === "partial").map((o) => o.id));
    keepSelection.current = new Set([...selected].filter((id) => !cleaned.has(id)));
    // Disk değişti: boş alanı, önerileri ve geçmişi tazele; ağaç eski kalır.
    setTreeStale(true);
    setAnalysisRun((n) => n + 1);
    api.locations().then(setLocations).catch(() => {});
    api.history().then(setHistory).catch(() => {});
  };

  const volume = volumeFor(locations, root);
  const used = volume ? volume.total - volume.free : 0;
  const isVolumeRoot = !!volume && root.toLowerCase() === volume.root.toLowerCase();
  const systemVolume = locations ? volumeFor(locations, locations.systemDrive) : undefined;
  // "Bu taramanın dışında" kartı seçili konuma değil, taranmış konuma göre hesaplanır.
  const scannedVolume = summary ? volumeFor(locations, summary.rootPath) : undefined;
  const scannedUsed = scannedVolume ? scannedVolume.total - scannedVolume.free : 0;
  const scannedDrive = !!summary && /^[a-z]:\\?$/i.test(summary.rootPath);
  const outside = summary && scannedVolume ? Math.max(0, scannedUsed - summary.alloc) : null;

  // "Bunu bir daha önerme" denenler listede, toplamlarda ve temizlikte yer almaz.
  const visible = useMemo(() => findings?.filter((f) => !ignored.includes(f.id)) ?? null, [findings, ignored]);
  const hiddenFindings = useMemo(() => (findings ?? []).filter((f) => ignored.includes(f.id)), [findings, ignored]);
  const chosen = useMemo(() => new Set([...selected].filter((id) => !ignored.includes(id))), [selected, ignored]);

  const totals = useMemo(() => {
    const sum = (safety: Safety) => {
      const items = (visible ?? []).filter((f) => f.safety === safety);
      return { bytes: items.reduce((s, f) => s + f.bytes, 0), count: items.length };
    };
    return { safe: sum("safe"), review: sum("review"), selected: selectedBytes(visible, chosen) };
  }, [visible, chosen]);

  const openTile = (tile: Tile) => {
    if (tile.node.kind === "dir" && tile.path.length > 0 && tile.node.childCount > 0) {
      setNav((prev) => [...prev, ...tile.path.map((index, i) => ({ index, name: tile.names[i] }))]);
    }
  };

  const hoverTile = (tile: Tile | null) => {
    if (!tile || !tree) return;
    const { node } = tile;
    // Toplu öğelerin kendi yolu yok; bulundukları klasörü göster.
    const names = node.kind === "small" || node.kind === "rest" ? tile.names.slice(0, -1) : tile.names;
    setFocus({ ...node, label: tileLabel(node), path: joinPath(tree.fullPath, names) });
  };

  const tileMenu = (tile: Tile, x: number, y: number) => {
    if (!tree) return;
    const { node } = tile;
    const grouped = node.kind === "small" || node.kind === "rest";
    const path = joinPath(tree.fullPath, grouped ? tile.names.slice(0, -1) : tile.names);
    const items: MenuItem[] = [];
    if (node.kind === "dir" && tile.path.length > 0 && node.childCount > 0) items.push({ label: t.open, onSelect: () => openTile(tile) });
    items.push({ label: t.showInExplorer, onSelect: () => reveal(path) });
    items.push({ label: t.copyPath, onSelect: () => copyPath(path) });
    if (node.kind === "dir" && inAppRoot(path, locations?.appRoots ?? [])) {
      items.push({ label: t.uninstall, onSelect: () => setUninstall({ ...node, label: tileLabel(node), path }) });
    }
    // Gizleme öneri kimliğiyle yapılır; kutu yalnızca tek bir önerinin kapsamındaysa sunulur.
    const matches = node.cleanup && !grouped ? (visible ?? []).filter((f) => f.targets.some((p) => within(path, p))) : [];
    if (matches.length === 1) {
      items.push({ label: `${t.ignore}: ${matches[0].name}`, separated: true, onSelect: () => ignore(matches[0].id) });
    }
    setMenu({ x, y, items });
  };

  const fileMenu = (file: FileEntry, x: number, y: number) =>
    setMenu({
      x,
      y,
      items: [
        { label: t.showInExplorer, onSelect: () => reveal(file.path) },
        { label: t.copyPath, onSelect: () => copyPath(file.path) },
      ],
    });

  const current: Focus | null = tree
    ? { ...tree.node, label: nav.length ? tree.node.name : tree.fullPath, path: tree.fullPath }
    : null;

  // Treemap'in gösterdiği iki seviyeye göre kategori payları.
  const breakdown = useMemo(() => {
    const bytes = new Map<Category, number>();
    const add = (category: Category, n: number) => {
      if (n > 0) bytes.set(category, (bytes.get(category) ?? 0) + n);
    };
    for (const child of tree?.node.children ?? []) {
      let inner = 0;
      for (const grand of child.children) {
        add(grand.category, grand.alloc);
        inner += grand.alloc;
      }
      add(child.category, child.alloc - inner);
    }
    return [...bytes].map(([category, n]) => ({ category, bytes: n })).sort((a, b) => b.bytes - a.bytes);
  }, [tree]);

  const analyzed = phase === "done" && findings !== null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Logo />
          <div>
            <div className="brand-name">SolidClean</div>
            <div className="brand-sub">{t.tagline}</div>
          </div>
        </div>
        <div className="topbar-actions">
          <select
            aria-label={t.scanLocation}
            value={root}
            disabled={phase === "scanning" || !locations}
            onChange={(e) => setRoot(e.target.value)}
          >
            {locations?.volumes.map((v) => (
              <option key={v.root} value={v.root}>
                {volumeLabel(v)}
              </option>
            ))}
            {locations && <option value={locations.home}>{`${t.home} (${locations.home})`}</option>}
          </select>
          {phase === "scanning" ? (
            <button className="btn" onClick={() => api.cancelScan()}>
              {t.stop}
            </button>
          ) : (
            <button className="btn primary" onClick={startScan} disabled={!root}>
              {phase === "done" ? t.rescan : t.scan}
            </button>
          )}
          <MoreMenu
            onAbout={() => setAbout(true)}
            onSupport={() => api.openLink("support").catch((e) => setError(String(e)))}
            languageLocked={phase === "scanning" || cleaning}
          />
        </div>
      </header>

      {error && (
        <div className="notice error" onClick={() => setError(null)}>
          {error}
        </div>
      )}
      {summary?.cancelled && !summary.error && <div className="notice">{t.cancelled}</div>}

      <section className="stats">
        <Stat
          label={systemVolume ? t.freeAfter(systemVolume.root.slice(0, 2)) : t.freeSpace}
          value={systemVolume ? formatBytes(systemVolume.free + totals.selected) : "—"}
          sub={
            totals.selected > 0 ? (
              <span className="gain">{t.plusSelected(formatBytes(totals.selected))}</span>
            ) : systemVolume ? (
              t.ofTotal(formatBytes(systemVolume.total))
            ) : (
              ""
            )
          }
        >
          {systemVolume && <Meter value={(systemVolume.total - systemVolume.free - totals.selected) / systemVolume.total} />}
        </Stat>
        <Stat
          dot="safe"
          label={t.safeToRemove}
          value={analyzed ? formatBytes(totals.safe.bytes) : "—"}
          sub={analyzed ? t.itemCount(formatCount(totals.safe.count)) : ""}
        />
        <Stat
          dot="review"
          label={t.needsReview}
          value={analyzed ? formatBytes(totals.review.bytes) : "—"}
          sub={analyzed ? t.itemCount(formatCount(totals.review.count)) : ""}
        />
        <Stat
          label={t.notScanned}
          value={outside !== null ? formatBytes(outside) : "—"}
          sub={summary ? (scannedDrive ? t.notScannedSubDrive : t.notScannedSub) : ""}
          info={
            summary && outside !== null
              ? scannedDrive
                ? t.notScannedInfoDrive(formatBytes(scannedUsed), formatBytes(summary.alloc), formatCount(summary.errors))
                : t.notScannedInfoFolder(formatBytes(summary.alloc), formatBytes(outside))
              : undefined
          }
        />
      </section>

      <main className="main">
        <section className="card explorer">
          <div className="card-head">
            <div>
              <h2>{t.explorer}</h2>
              <p>{t.explorerSub}</p>
            </div>
            {summary && (
              <div className="scan-info" title={summary.errors ? t.unreadable(formatCount(summary.errors)) : t.allRead}>
                {t.scanInfo(formatCount(summary.files), formatSeconds(summary.elapsedMs))}
                {summary.errors > 0 && ` · ${t.unreadable(formatCount(summary.errors))}`}
              </div>
            )}
          </div>
          {phase === "done" && treeStale && (
            <div className="notice stale">
              {t.staleTree}
              <button className="btn small" onClick={startScan}>
                {t.rescan}
              </button>
            </div>
          )}
          {phase === "done" && tree && (
            <nav className="crumbs">
              <button onClick={() => setNav([])} disabled={nav.length === 0}>
                {summary?.rootPath}
              </button>
              {nav.map((c, i) => (
                <span key={i}>
                  <span className="sep">›</span>
                  <button onClick={() => setNav(nav.slice(0, i + 1))} disabled={i === nav.length - 1}>
                    {c.name}
                  </button>
                </span>
              ))}
              {analyzed && (
                <span className="marks">
                  <span>
                    <i className="hatch-swatch safe" />
                    {t.safeToRemove}
                  </span>
                  <span>
                    <i className="hatch-swatch review" />
                    {t.needsReview}
                  </span>
                </span>
              )}
              <span className="crumbs-size">{formatBytes(tree.node.alloc)}</span>
            </nav>
          )}
          <div className="treemap-area">
            {phase === "idle" && (
              <div className="empty">
                <Logo size={44} />
                <h3>{t.emptyTitle}</h3>
                <p>{t.emptyBody}</p>
                <button className="btn primary large" onClick={startScan} disabled={!root}>
                  {t.startScan}
                </button>
                <span className="empty-target">
                  {volume && isVolumeRoot ? volumeLabel(volume) : locations ? `${t.home} (${root})` : " "}
                </span>
                <span className="empty-hint">{t.emptyOther}</span>
              </div>
            )}
            {phase === "scanning" && <ScanningView progress={progress} expected={isVolumeRoot ? used : 0} />}
            {phase === "done" && tree && <Treemap root={tree.node} onOpen={openTile} onHover={hoverTile} onMenu={tileMenu} />}
          </div>
          {phase === "done" && (focus ?? current) && (
            <FocusBar
              item={(focus ?? current)!}
              total={summary?.alloc ?? 0}
              appRoots={locations?.appRoots ?? []}
              onReveal={reveal}
              onUninstall={setUninstall}
            />
          )}
          {phase === "done" && <Composition parts={breakdown} />}
        </section>

        <aside className="card side">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "recommendations"} onClick={() => setTab("recommendations")}>
              {t.tabRecommendations}
              {visible && visible.length > 0 && <span className="count">{visible.length}</span>}
            </button>
            <button role="tab" aria-selected={tab === "largest"} onClick={() => setTab("largest")}>
              {t.tabLargest}
            </button>
            <button role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>
              {t.tabHistory}
            </button>
          </div>
          {tab === "history" ? (
            <HistoryPanel entries={history} />
          ) : phase !== "done" ? (
            <p className="side-empty muted">{t.idleHint}</p>
          ) : tab === "recommendations" ? (
            <Recommendations
              findings={visible}
              hidden={hiddenFindings}
              selected={chosen}
              onToggle={toggle}
              onIgnore={ignore}
              onRestore={(id) => setIgnored((prev) => prev.filter((x) => x !== id))}
              onSelectSafe={() => visible && setSelected(defaultSelection(visible))}
              onClean={() => setCleaning(true)}
              onReveal={reveal}
            />
          ) : (
            <LargestFiles
              scan={summary}
              onError={setError}
              onSelect={(f) => setFocus({ ...f, label: f.name, kind: "file", flags: 0, files: 1, dirs: 0, cleanup: null })}
              onReveal={reveal}
              onMenu={fileMenu}
            />
          )}
        </aside>
      </main>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {cleaning && visible && (
        <CleanupDialog findings={visible.filter((f) => chosen.has(f.id))} onClose={finishCleanup} />
      )}
      {about && <AboutDialog onClose={() => setAbout(false)} />}
      {uninstall && <UninstallDialog path={uninstall.path} label={uninstall.label} onClose={() => setUninstall(null)} />}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  dot,
  info,
  children,
}: {
  label: string;
  value: string;
  sub: React.ReactNode;
  dot?: Safety;
  /** Doluysa başlığın yanında bir "?" çıkar; üzerine gelince ya da odaklanınca bu açıklama görünür. */
  info?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="stat">
      <div className="stat-label">
        {dot && <i className="stat-dot" style={{ background: HATCH[dot].border }} />}
        {label}
        {info && (
          <span className="info">
            <button className="info-toggle" aria-label={t.whatIsThis} aria-describedby="stat-info">
              ?
            </button>
            <span className="info-pop" role="tooltip" id="stat-info">
              {info}
            </span>
          </span>
        )}
      </div>
      <div className="stat-value">{value}</div>
      <div className="stat-sub">{sub || " "}</div>
      {children}
    </div>
  );
}

function Meter({ value }: { value: number }) {
  const pct = Math.min(100, Math.max(0, value * 100));
  return (
    <div className={`meter ${pct > 90 ? "danger" : ""}`}>
      <div style={{ width: `${pct}%` }} />
    </div>
  );
}

function ScanningView({ progress, expected }: { progress: ScanProgress | null; expected: number }) {
  const pct = expected > 0 && progress ? Math.min(99, (progress.alloc / expected) * 100) : null;
  return (
    <div className="scanning">
      <div className="spinner" />
      <div className="scan-title">{t.scanning}…</div>
      <div className="scan-count">
        {formatCount(progress?.files ?? 0)} <span>{t.files}</span>
      </div>
      <div className="scan-size">{formatBytes(progress?.alloc ?? 0)}</div>
      <div className={`bar ${pct === null ? "indeterminate" : ""}`}>
        <div style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
      <div className="scan-path" title={progress?.current}>
        {progress?.current || " "}
      </div>
    </div>
  );
}

/** Uygulama kökünün (ör. `C:\Program Files`) altındaki bir klasör mü? Kökün kendisi değil. */
function inAppRoot(path: string, roots: string[]): boolean {
  const lower = path.toLowerCase();
  return roots.some((r) => lower.startsWith(r.toLowerCase().replace(/\\$/, "") + "\\"));
}

function FocusBar({
  item,
  total,
  appRoots,
  onReveal,
  onUninstall,
}: {
  item: Focus;
  total: number;
  appRoots: string[];
  onReveal: (path: string) => void;
  onUninstall: (item: Focus) => void;
}) {
  const notes = [
    item.flags & FLAG_CLOUD ? t.cloudNote : null,
    item.flags & FLAG_LINK ? t.linkNote : null,
    item.flags & FLAG_DENIED ? t.deniedNote : null,
  ].filter(Boolean);
  const app = item.kind === "dir" && inAppRoot(item.path, appRoots);
  const share = total > 0 ? Math.min(1, item.alloc / total) : 0;
  return (
    <div className="focus" style={{ "--cat": categoryColor(item.category) } as React.CSSProperties}>
      <span className="focus-icon">
        <KindIcon kind={item.kind} />
      </span>
      <div className="focus-text">
        <div className="focus-title">
          <span className="focus-name" title={item.label}>
            {item.label}
          </span>
          {item.cleanup && (
            <span className={`pill ${item.cleanup}`}>{item.cleanup === "safe" ? t.safeToRemove : t.needsReview}</span>
          )}
        </div>
        <div className="focus-meta" title={item.path}>
          {[
            t.categories[item.category],
            ...notes,
            item.kind !== "file" ? `${formatCount(item.files)} ${t.files}` : null,
            `${t.modified}: ${formatDate(item.modified)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
      <div className="focus-share">
        <span>
          {t.shareOfScan} <b>{formatPercent(share)}</b>
        </span>
        <div className="focus-meter">
          <div style={{ width: `${share * 100}%` }} />
        </div>
      </div>
      <div className="focus-size">
        <strong>{formatBytes(item.alloc)}</strong>
        {item.size !== item.alloc && (
          <span title={t.logicalSize}>
            {t.logicalSize}: {formatBytes(item.size)}
          </span>
        )}
      </div>
      <button className="btn small with-icon" onClick={() => onReveal(item.path)}>
        <OpenIcon />
        {t.showInExplorer}
      </button>
      {app && (
        <button className="btn small" onClick={() => onUninstall(item)}>
          {t.uninstall}
        </button>
      )}
    </div>
  );
}

const IGNORED_KEY = "ignoredFindings";

function readIgnored(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(IGNORED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeIgnored(ids: string[]) {
  try {
    localStorage.setItem(IGNORED_KEY, JSON.stringify(ids));
  } catch {
    // Depolama kapalıysa liste yalnızca bu oturumda geçerli.
  }
}

function KindIcon({ kind }: { kind: NodeKind }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      {kind === "file" ? (
        <>
          <path d="M5.5 2h6l4 4v10.5a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 16.5v-13A1.5 1.5 0 0 1 5.5 2Z" fill="currentColor" />
          <path d="M11.5 2v2.5A1.5 1.5 0 0 0 13 6h2.5" fill="none" stroke="var(--card)" strokeWidth="1.2" opacity=".7" />
        </>
      ) : kind === "dir" ? (
        <>
          <path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h3.8l1.7 1.8h7.5A1.5 1.5 0 0 1 18 7.3v8.2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 15.5Z" fill="currentColor" />
          <path d="M2 8.5h16" stroke="var(--card)" strokeWidth="1.2" opacity=".55" />
        </>
      ) : (
        <>
          <rect x="5" y="3" width="11" height="11" rx="2" fill="currentColor" opacity=".45" />
          <rect x="3" y="6" width="11" height="11" rx="2" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

function Composition({ parts }: { parts: { category: Category; bytes: number }[] }) {
  const total = parts.reduce((sum, p) => sum + p.bytes, 0);
  if (total === 0) return null;
  return (
    <div className="composition">
      <div className="composition-bar">
        {parts.map((p) => (
          <i
            key={p.category}
            style={{ flexGrow: p.bytes, background: categoryColor(p.category) }}
            title={`${t.categories[p.category]} · ${formatBytes(p.bytes)}`}
          />
        ))}
      </div>
      <div className="composition-legend">
        {parts.map((p) => (
          <span key={p.category}>
            <i style={{ background: categoryColor(p.category) }} />
            {t.categories[p.category]}
            <b>{formatPercent(p.bytes / total)}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

function Logo({ size = 30 }: { size?: number }) {
  return <img src={logoUrl} width={size} height={size} alt="" />;
}
