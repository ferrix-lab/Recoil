import clsx from "clsx";
import { Globe2, Laptop } from "lucide-react";

interface PortBadgeProps {
  port: number;
  /** Reachable from other devices, not just this Mac. */
  exposed: boolean;
  size?: "sm" | "md";
  /** Inverted colours for a row drawn in the selection colour. */
  inverted?: boolean;
}

/**
 * A listening port, with where it can be reached from: a laptop for "this Mac only",
 * a globe (in orange) for "open to the network". The scope is the thing worth noticing,
 * so it is carried by the icon and colour rather than by another column of text.
 */
export function PortBadge({ port, exposed, size = "md", inverted }: PortBadgeProps) {
  const Icon = exposed ? Globe2 : Laptop;
  return (
    <span
      title={exposed ? `Port ${port} — open to other devices on your network` : `Port ${port} — reachable only from this Mac`}
      className={clsx(
        "inline-flex flex-shrink-0 items-center rounded-[7px] font-mono font-semibold tabular",
        size === "md" ? "h-[24px] min-w-[74px] gap-1.5 pl-1.5 pr-2 text-[12.5px]" : "h-[18px] gap-1 pl-1 pr-1.5 text-[11px]",
        inverted
          ? "bg-white/20 text-white"
          : exposed
            ? "bg-sys-orange/14 text-port-exposed shadow-[inset_0_0_0_0.5px_color-mix(in_oklab,var(--orange)_35%,transparent)]"
            : "bg-port text-label shadow-[inset_0_0_0_0.5px_var(--separator)]",
      )}
    >
      <Icon
        className={clsx(size === "md" ? "h-3.5 w-3.5" : "h-3 w-3", !inverted && !exposed && "text-label-2")}
        strokeWidth={2}
      />
      {port}
    </span>
  );
}
