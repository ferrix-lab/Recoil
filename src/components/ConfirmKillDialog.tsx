import { AlertTriangle } from "lucide-react";
import { ProcessKind } from "../lib/types";
import { AppIcon } from "./AppIcon";
import { Button, Sheet } from "./ui";

export interface KillTarget {
    pid: number;
    name: string;
    /** Icon key and kind, so the sheet can show what is about to be stopped. */
    icon?: string | null;
    kind?: ProcessKind;
}

interface ConfirmKillDialogProps {
    targets: KillTarget[];
    busy?: boolean;
    /** Open with Force Stop as the intended action (from a force-kill control). */
    forceIntent?: boolean;
    onConfirm: (force: boolean) => void;
    onCancel: () => void;
}

/** How many names to spell out before collapsing the rest into a count. */
const NAMES_SHOWN = 8;

/**
 * Confirmation for any destructive action, laid out as a macOS alert sheet. It always
 * names the processes about to be signalled — a count alone tells the user nothing about
 * whether they are about to lose a build, a database, or their session.
 */
export function ConfirmKillDialog({ targets, busy, forceIntent, onConfirm, onCancel }: ConfirmKillDialogProps) {
    const shown = targets.slice(0, NAMES_SHOWN);
    const remaining = targets.length - shown.length;
    const single = targets.length === 1 ? targets[0] : null;

    const title = forceIntent
        ? single ? `Force stop “${single.name}”?` : `Force stop ${targets.length} processes?`
        : single ? `Stop “${single.name}”?` : `Stop ${targets.length} processes?`;

    return (
        <Sheet onClose={onCancel} labelledBy="confirm-kill-title" role="alertdialog" width={400} locked={busy}>
            <div className="flex flex-col items-center px-6 pb-4 pt-5 text-center">
                {/* As in a macOS alert: the subject's own icon, with a caution badge. */}
                <div className="relative mb-3">
                    {single?.kind ? (
                        <AppIcon iconKey={single.icon} name={single.name} kind={single.kind} size={60} />
                    ) : (
                        <div className="flex h-[60px] w-[60px] items-center justify-center rounded-[14px] bg-sys-orange/15">
                            <AlertTriangle className="h-7 w-7 text-sys-orange" strokeWidth={1.75} />
                        </div>
                    )}
                    {single?.kind && (
                        <span className="absolute -bottom-1 -right-1.5 flex h-[26px] w-[26px] items-center justify-center rounded-full bg-elevated shadow-mac-sm">
                            <AlertTriangle className="h-[15px] w-[15px] text-sys-orange" strokeWidth={2.2} />
                        </span>
                    )}
                </div>
                <h2 id="confirm-kill-title" className="text-[13px] font-bold leading-[18px] text-label">
                    {title}
                </h2>
                <p className="mt-1.5 text-[12px] leading-[16px] text-label-2">
                    {forceIntent
                        ? "Force Stop ends the process immediately (SIGKILL). It gets no chance to save work, close files or release locks."
                        : "Each process is asked to quit (SIGTERM) and gets three seconds to shut down cleanly before it is forced."}
                </p>

                {!single && (
                    <ul className="mac-scroll mt-3 max-h-[156px] w-full overflow-y-auto rounded-[8px] bg-fill/60 py-1 text-left">
                        {shown.map((target) => (
                            <li key={target.pid} className="flex items-center justify-between gap-3 px-3 py-[3px] text-[12px]">
                                <span className="flex min-w-0 items-center gap-2">
                                    {target.kind && <AppIcon iconKey={target.icon} name={target.name} kind={target.kind} size={18} />}
                                    <span className="truncate text-label">{target.name}</span>
                                </span>
                                <span className="tabular flex-shrink-0 font-mono text-[11px] text-label-2">{target.pid}</span>
                            </li>
                        ))}
                        {remaining > 0 && (
                            <li className="px-3 py-[3px] text-[12px] text-label-2">and {remaining} more…</li>
                        )}
                    </ul>
                )}
                {single && (
                    <p className="tabular mt-2 font-mono text-[11px] text-label-3">PID {single.pid}</p>
                )}
            </div>

            <div className="flex flex-col gap-2 px-5 pb-5">
                {forceIntent ? (
                    <>
                        <Button variant="destructive" onClick={() => onConfirm(true)} disabled={busy} data-autofocus className="w-full">
                            {busy ? "Stopping…" : "Force Stop"}
                        </Button>
                        <Button onClick={() => onConfirm(false)} disabled={busy} className="w-full">
                            Stop Gracefully
                        </Button>
                    </>
                ) : (
                    <>
                        <Button variant="primary" onClick={() => onConfirm(false)} disabled={busy} data-autofocus className="w-full">
                            {busy ? "Stopping…" : "Stop"}
                        </Button>
                        <Button onClick={() => onConfirm(true)} disabled={busy} className="w-full text-sys-red">
                            Force Stop
                        </Button>
                    </>
                )}
                <Button variant="plain" onClick={onCancel} disabled={busy} className="w-full">
                    Cancel
                </Button>
            </div>
        </Sheet>
    );
}
