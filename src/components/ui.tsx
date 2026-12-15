import { ButtonHTMLAttributes, ReactNode, useEffect, useRef } from "react";
import clsx from "clsx";

/**
 * AppKit-flavoured primitives. Sizes follow the system metrics: 28px push buttons and
 * fields, 6px button radius, 13px labels.
 */

type ButtonVariant = "default" | "primary" | "destructive" | "plain";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md";
}

export function Button({ variant = "default", size = "md", className, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={clsx(
        "inline-flex items-center justify-center gap-1.5 rounded-[6px] font-medium whitespace-nowrap transition-[background-color,box-shadow,opacity,transform] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40",
        size === "md" ? "h-7 px-3 text-[13px]" : "h-[22px] px-2 text-[12px]",
        variant === "default" && "bg-control text-label shadow-mac-sm hover:brightness-[0.98] active:bg-press",
        variant === "primary" && "bg-accent text-white shadow-mac-sm hover:brightness-110",
        variant === "destructive" && "bg-sys-red text-white shadow-mac-sm hover:brightness-110",
        variant === "plain" && "text-label-2 hover:bg-hover hover:text-label active:bg-press",
        className,
      )}
    >
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
}

/** Borderless 28×28 toolbar button, as in Finder's and Mail's toolbars. */
export function IconButton({ label, active, className, children, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={clsx(
        "inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-[6px] text-label-2 transition-colors duration-150 hover:bg-hover hover:text-label active:bg-press disabled:opacity-30",
        active && "bg-press text-label",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={clsx(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] bg-fill px-1 font-sans text-[11px] font-medium text-label-2",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

/** The macOS toggle: 26×15 pill, accent when on. */
export function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        "relative inline-flex h-[18px] w-[32px] flex-shrink-0 items-center rounded-full transition-colors duration-200 disabled:opacity-40",
        checked ? "bg-accent" : "bg-fill-strong",
      )}
    >
      <span
        aria-hidden
        className={clsx(
          "inline-block h-[14px] w-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.3)] transition-transform duration-200 ease-[var(--ease-spring)]",
          checked ? "translate-x-[16px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  ariaLabel: string;
}

/** NSSegmentedControl: a recessed track with a raised, sliding selection. Segments share one
 * width (equal grid columns), as AppKit's do, so the indicator always fits its label. */
export function Segmented<T extends string>({ value, onChange, options, ariaLabel }: SegmentedProps<T>) {
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div role="tablist" aria-label={ariaLabel} className="relative inline-grid h-7 auto-cols-fr grid-flow-col items-stretch rounded-[7px] bg-fill p-[2px]">
      <span
        aria-hidden
        className="absolute bottom-[2px] top-[2px] rounded-[5px] bg-control shadow-mac-sm transition-[left] duration-200 ease-[var(--ease-mac)]"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          left: `calc(2px + (100% - 4px) / ${options.length} * ${index})`,
        }}
      />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className={clsx(
            "relative z-10 flex items-center justify-center gap-1.5 whitespace-nowrap px-3.5 text-[12px] font-medium transition-colors duration-150",
            option.value === value ? "text-label" : "text-label-2 hover:text-label",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

interface SheetProps {
  onClose: () => void;
  labelledBy: string;
  children: ReactNode;
  width?: number;
  role?: "dialog" | "alertdialog";
  /** Disable Escape / outside-click while an action is in flight. */
  locked?: boolean;
}

/**
 * A window-modal sheet: dims the window, drops from beneath the toolbar, closes on Escape
 * or a click outside. Focus moves into the sheet and returns to where it was on close.
 */
export function Sheet({ onClose, labelledBy, children, width = 420, role = "dialog", locked }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>("[data-autofocus]")
      ?? panel.current?.querySelector<HTMLElement>("button, input, [tabindex]");
    first?.focus();
    return () => previous?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !locked) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, locked]);

  return (
    <div
      className="absolute inset-0 z-50 flex animate-fade-in justify-center bg-black/25 pt-[60px] dark:bg-black/45"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !locked) onClose();
      }}
    >
      <div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        className="flex max-h-[calc(100%-80px)] animate-sheet-in flex-col self-start overflow-hidden rounded-[12px] bg-elevated shadow-mac-lg"
        style={{ width: `min(${width}px, calc(100% - 32px))` }}
      >
        {children}
      </div>
    </div>
  );
}
