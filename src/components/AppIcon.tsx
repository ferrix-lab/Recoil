import clsx from "clsx";
import { useIcon } from "../lib/icons";
import { fallbackGlyph, prefersGlyph } from "../lib/identity";
import { AppRef, ProcessKind } from "../lib/types";

interface AppIconProps {
  /** Key from the backend (`icon`); a bundle or executable path. */
  iconKey?: string | null;
  name: string;
  kind: ProcessKind;
  /** Edge in CSS pixels. */
  size: number;
  /** The app that launched it, drawn as a small badge in the corner. */
  badge?: AppRef | null;
  className?: string;
}

/**
 * A process's icon as macOS would draw it: the real app icon when it has one, a designed
 * glyph for runtimes and daemons that do not, and — in the corner — the icon of the app
 * that started it.
 */
export function AppIcon({ iconKey, name, kind, size, badge, className }: AppIconProps) {
  const url = useIcon(prefersGlyph(name, kind, iconKey) ? null : iconKey);
  const badgeSize = Math.round(size * 0.52);

  return (
    <span
      className={clsx("relative inline-flex flex-shrink-0", className)}
      style={{ width: size, height: size }}
      title={badge ? `Started from ${badge.name}` : undefined}
    >
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          width={size}
          height={size}
          className="h-full w-full object-contain drop-shadow-[0_0.5px_1px_rgba(0,0,0,0.18)]"
        />
      ) : url === undefined ? (
        // Loading: hold the space without flashing a placeholder glyph first.
        <span className="m-[9%] flex-1 rounded-[24%] bg-fill" />
      ) : (
        <GlyphTile name={name} kind={kind} size={size} iconKey={iconKey} />
      )}
      {badge && (
        <span
          className="absolute -bottom-[3px] -right-[4px] rounded-[28%] drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.28)]"
          style={{ width: badgeSize, height: badgeSize }}
        >
          <BadgeIcon appRef={badge} size={badgeSize} />
        </span>
      )}
    </span>
  );
}

function BadgeIcon({ appRef, size }: { appRef: AppRef; size: number }) {
  const url = useIcon(appRef.icon);
  if (url) return <img src={url} alt="" draggable={false} width={size} height={size} className="h-full w-full" />;
  return <GlyphTile name={appRef.name} kind="app" size={size} iconKey={appRef.icon} />;
}

/** A gradient squircle in the proportions of a macOS app icon (Big Sur grid: ~80% of the canvas). */
export function GlyphTile({ name, kind, size, iconKey }: { name: string; kind: ProcessKind; size: number; iconKey?: string | null }) {
  const glyph = fallbackGlyph(name, kind, iconKey);
  const Icon = glyph.icon;
  const inner = Math.round(size * 0.82);
  return (
    <span className="flex h-full w-full items-center justify-center" aria-label={glyph.label}>
      <span
        className="glyph-tile flex items-center justify-center"
        style={{
          width: inner,
          height: inner,
          borderRadius: inner * 0.235,
          backgroundImage: `linear-gradient(180deg, ${glyph.from}, ${glyph.to})`,
        }}
      >
        <Icon
          className="text-white drop-shadow-[0_0.5px_0.5px_rgba(0,0,0,0.25)]"
          style={{ width: inner * 0.54, height: inner * 0.54 }}
          strokeWidth={size >= 40 ? 1.6 : 1.9}
        />
      </span>
    </span>
  );
}
