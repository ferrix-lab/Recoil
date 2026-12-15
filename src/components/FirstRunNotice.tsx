import { Lock, ShieldCheck, Timer } from "lucide-react";
import { MOD } from "../lib/native";
import { Button, Kbd, Sheet } from "./ui";

interface FirstRunNoticeProps {
    onDismiss: () => void;
    onOpenSettings: () => void;
}

const POINTS = [
    {
        icon: Timer,
        tint: "text-accent bg-accent/12",
        title: "Graceful by default",
        body: "Stopping a process asks it to quit and gives it three seconds before anything is forced.",
    },
    {
        icon: Lock,
        tint: "text-sys-indigo bg-sys-indigo/12",
        title: "Critical processes are protected",
        body: "Recoil refuses to touch anything your session depends on — including itself.",
    },
    {
        icon: ShieldCheck,
        tint: "text-sys-green bg-sys-green/12",
        title: "Anonymous usage counts are on",
        body: "Feature counts and your platform only — never process names, command lines, paths or ports. Switch it off in Settings.",
    },
] as const;

/**
 * Shown once, on first launch. A tool that stops processes and sends anything at all to a
 * server owes the user this before it does either.
 */
export function FirstRunNotice({ onDismiss, onOpenSettings }: FirstRunNoticeProps) {
    return (
        <Sheet onClose={onDismiss} labelledBy="first-run-title" width={420}>
            <div className="flex flex-col items-center px-7 pb-2 pt-6 text-center">
                <img src="/app-icon.png" alt="" className="h-16 w-16 drop-shadow-md" draggable={false} />
                <h2 id="first-run-title" className="mt-3 text-[22px] font-bold leading-[28px] tracking-[-0.01em] text-label">
                    Welcome to Recoil
                </h2>
                <p className="mt-1 text-[13px] text-label-2">See what is listening on your Mac, and stop it cleanly.</p>
            </div>

            <ul className="grid gap-3.5 px-7 py-4">
                {POINTS.map(({ icon: Icon, tint, title, body }) => (
                    <li key={title} className="flex items-start gap-3">
                        <span className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[8px] ${tint}`}>
                            <Icon className="h-4 w-4" strokeWidth={2} />
                        </span>
                        <div>
                            <p className="text-[13px] font-semibold text-label">{title}</p>
                            <p className="mt-0.5 text-[12px] leading-[16px] text-label-2">{body}</p>
                        </div>
                    </li>
                ))}
            </ul>

            <p className="px-7 pb-1 text-center text-[12px] text-label-2">
                Tip: press <Kbd>{MOD.replace("+", "")}</Kbd> <Kbd>F</Kbd> to find a port, and <Kbd>{MOD.replace("+", "")}</Kbd> <Kbd>/</Kbd> for every shortcut.
            </p>

            <div className="flex flex-col gap-2 px-7 pb-6 pt-4">
                <Button variant="primary" onClick={onDismiss} data-autofocus className="w-full">Continue</Button>
                <Button variant="plain" onClick={onOpenSettings} className="w-full">Open Settings</Button>
            </div>
        </Sheet>
    );
}
