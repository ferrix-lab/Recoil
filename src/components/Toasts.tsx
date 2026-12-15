import { useEffect } from "react";
import { CheckCircle2, XCircle, Info, X } from "lucide-react";
import clsx from "clsx";

export interface Toast {
    id: number;
    tone: "success" | "error" | "info";
    title: string;
    /** Optional second line: why it failed and what the user can do next. */
    detail?: string;
    /** A follow-up the user can take straight from the toast. */
    action?: { label: string; run: () => void };
}

interface ToastsProps {
    toasts: Toast[];
    onDismiss: (id: number) => void;
    /** Lift clear of the floating selection bar, which shares the bottom edge. */
    raised?: boolean;
}

/** Successes and notes are transient; failures stay until the user has read them. */
const TIMEOUT_MS = 3500;

export function Toasts({ toasts, onDismiss, raised }: ToastsProps) {
    useEffect(() => {
        const timers = toasts
            .filter((toast) => toast.tone !== "error" && !toast.action)
            .map((toast) => setTimeout(() => onDismiss(toast.id), TIMEOUT_MS));
        return () => timers.forEach(clearTimeout);
    }, [toasts, onDismiss]);

    if (toasts.length === 0) return null;

    return (
        <div
            aria-live="polite"
            className={clsx(
                "pointer-events-none absolute left-1/2 z-40 flex w-[min(380px,calc(100%-32px))] -translate-x-1/2 flex-col items-center gap-2 transition-[bottom] duration-200",
                raised ? "bottom-[96px]" : "bottom-[44px]",
            )}
        >
            {toasts.map((toast) => {
                const Icon = toast.tone === "success" ? CheckCircle2 : toast.tone === "error" ? XCircle : Info;
                return (
                    <div
                        key={toast.id}
                        role={toast.tone === "error" ? "alert" : "status"}
                        className="material pointer-events-auto flex w-full animate-toast-in items-start gap-2.5 rounded-[12px] px-3.5 py-2.5 shadow-mac-lg"
                    >
                        <Icon
                            className={clsx(
                                "mt-px h-4 w-4 flex-shrink-0",
                                toast.tone === "success" && "text-sys-green",
                                toast.tone === "error" && "text-sys-red",
                                toast.tone === "info" && "text-accent",
                            )}
                            strokeWidth={2}
                        />
                        <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-semibold leading-[18px] text-label">{toast.title}</p>
                            {toast.detail && (
                                <p className="mt-0.5 text-[12px] leading-[16px] text-label-2">{toast.detail}</p>
                            )}
                            {toast.action && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        toast.action?.run();
                                        onDismiss(toast.id);
                                    }}
                                    className="mt-1.5 text-[12px] font-medium text-accent hover:underline"
                                >
                                    {toast.action.label}
                                </button>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => onDismiss(toast.id)}
                            aria-label="Dismiss"
                            className="-mr-1 rounded-full p-0.5 text-label-3 transition-colors hover:bg-hover hover:text-label"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                );
            })}
        </div>
    );
}
