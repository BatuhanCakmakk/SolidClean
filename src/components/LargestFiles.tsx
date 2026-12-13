import { useEffect, useState } from "react";
import { api, type Category, type FileEntry, type FileFilter, type ScanSummary } from "../api";
import { categoryColor } from "../categories";
import { formatBytes, formatDate } from "../format";
import { t } from "../i18n";
import { OpenIcon } from "./icons";

const LIMIT = 40;
const DAY = 86_400_000;

/** Listede gösterilen türler; Windows'un kendi dosyaları listeye hiç girmez. */
const TYPES: Category[] = ["media", "archive", "apps", "games", "dev", "ai", "cache", "other"];

type Age = "any" | "6m" | "1y";
const AGE_DAYS: Record<Age, number> = { any: 0, "6m": 182, "1y": 365 };

interface Props {
  /** Her yeni taramada liste yeniden istenir. */
  scan: ScanSummary | null;
  onError: (message: string) => void;
  onSelect: (file: FileEntry) => void;
  onReveal: (path: string) => void;
  onMenu: (file: FileEntry, x: number, y: number) => void;
}

export function LargestFiles({ scan, onError, onSelect, onReveal, onMenu }: Props) {
  const [type, setType] = useState<Category | "">("");
  const [age, setAge] = useState<Age>("any");
  const [files, setFiles] = useState<FileEntry[] | null>(null);

  useEffect(() => {
    let alive = true;
    const filter: FileFilter = {
      category: type || undefined,
      modifiedBefore: age === "any" ? undefined : Date.now() - AGE_DAYS[age] * DAY,
    };
    api
      .largestFiles(LIMIT, filter)
      .then((f) => alive && setFiles(f))
      .catch((e) => onError(String(e)));
    return () => {
      alive = false;
    };
  }, [scan, type, age, onError]);

  return (
    <div className="largest-panel">
      <div className="filters">
        <select aria-label={t.filterType} value={type} onChange={(e) => setType(e.target.value as Category | "")}>
          <option value="">{t.allTypes}</option>
          {TYPES.map((c) => (
            <option key={c} value={c}>
              {t.categories[c]}
            </option>
          ))}
        </select>
        <select aria-label={t.filterAge} value={age} onChange={(e) => setAge(e.target.value as Age)}>
          <option value="any">{t.anyAge}</option>
          <option value="6m">{t.unchanged6m}</option>
          <option value="1y">{t.unchanged1y}</option>
        </select>
      </div>
      {files && files.length === 0 ? (
        <p className="side-empty muted">{t.noLargest}</p>
      ) : (
        <ul className="largest">
          {(files ?? []).map((f) => (
            <li key={f.path} onContextMenu={(e) => (e.preventDefault(), onMenu(f, e.clientX, e.clientY))}>
              <button className="file-row" onClick={() => onSelect(f)} onDoubleClick={() => onReveal(f.path)} title={f.path}>
                <i style={{ background: categoryColor(f.category) }} />
                <span className="file-text">
                  <span className="file-name">{f.name}</span>
                  <span className="file-path">{f.path.slice(0, f.path.length - f.name.length - 1)}</span>
                </span>
                <span className="file-meta">
                  <span className="file-size">{formatBytes(f.alloc)}</span>
                  {age !== "any" && <span className="file-date">{formatDate(f.modified)}</span>}
                </span>
              </button>
              <button
                className="file-open"
                onClick={() => onReveal(f.path)}
                title={t.showInExplorer}
                aria-label={`${t.showInExplorer}: ${f.name}`}
              >
                <OpenIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
