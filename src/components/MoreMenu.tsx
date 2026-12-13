import { useRef, useState } from "react";
import { LANGUAGES, lang, setLanguage, t } from "../i18n";
import { useMenuBehavior } from "./Menu";

interface Props {
  onAbout: () => void;
  onSupport: () => void;
  /** Tarama ya da temizlik sürerken dil değiştirilemez: dil değişince pencere yenilenir. */
  languageLocked: boolean;
}

/** Üst çubuğun sağındaki "⋯" menüsü: uygulamanın kendisiyle ilgili, sık kullanılmayan komutlar. */
export function MoreMenu({ onAbout, onSupport, languageLocked }: Props) {
  const [open, setOpen] = useState(false);
  /** Dil listesi menünün yerine açılır; alt menü klavyeyle daha kolay kullanılır. */
  const [languages, setLanguages] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const current = LANGUAGES.find((l) => l.code === lang)?.name ?? "";

  const close = (viaEscape: boolean) => {
    setOpen(false);
    setLanguages(false);
    if (viaEscape) toggle.current?.focus();
  };
  useMenuBehavior(root, open, close, languages ? "languages" : "main");

  const choose = (action: () => void) => () => {
    close(false);
    action();
  };

  return (
    <div className="more" ref={root}>
      <button
        ref={toggle}
        className="more-toggle"
        aria-label={t.moreOptions}
        title={t.moreOptions}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <span aria-hidden="true">&#xE712;</span>
      </button>
      {open && !languages && (
        <div className="more-menu" role="menu" aria-label={t.moreOptions}>
          <button role="menuitem" disabled={languageLocked} onClick={() => setLanguages(true)}>
            <span className="more-icon glyph" aria-hidden="true">
              &#xE774;
            </span>
            {t.language}
            <span className="more-value">{current}</span>
            <span className="more-chev" aria-hidden="true">
              ›
            </span>
          </button>
          <button role="menuitem" onClick={choose(onAbout)}>
            <span className="more-icon glyph" aria-hidden="true">
              &#xE946;
            </span>
            {t.about}
          </button>
          <div className="more-sep" role="separator" />
          <button role="menuitem" title={t.supportHint} onClick={choose(onSupport)}>
            <span className="more-icon" aria-hidden="true">
              ☕
            </span>
            {t.support}
          </button>
        </div>
      )}
      {open && languages && (
        <LanguageList onBack={() => setLanguages(false)} />
      )}
    </div>
  );
}

function LanguageList({ onBack }: { onBack: () => void }) {
  return (
    <div className="more-menu" role="menu" aria-label={t.language}>
      <button role="menuitem" className="more-back" onClick={onBack}>
        <span className="more-icon" aria-hidden="true">
          ‹
        </span>
        {t.language}
      </button>
      <div className="more-sep" role="separator" />
      {LANGUAGES.map((l) => (
        <button
          key={l.code}
          role="menuitemradio"
          aria-checked={l.code === lang}
          lang={l.locale}
          onClick={() => l.code !== lang && setLanguage(l.code)}
        >
          <span className="more-icon" aria-hidden="true">
            {l.code === lang ? "✓" : ""}
          </span>
          {l.name}
        </button>
      ))}
    </div>
  );
}
