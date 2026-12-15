import { ALT, MOD, SHIFT } from "../lib/native";
import { Button, Kbd, Sheet } from "./ui";

const GROUPS: { title: string; items: [string, string[]][] }[] = [
    {
        title: "Navigation",
        items: [
            ["Listening ports", [MOD, "1"]],
            ["Apps", [MOD, "2"]],
            ["Find", [MOD, "F"]],
            ["Move selection", ["↑", "↓"]],
            ["Extend selection", [SHIFT, "↑"]],
            ["Select all", [MOD, "A"]],
            ["Refresh", [MOD, "R"]],
        ],
    },
    {
        title: "Process",
        items: [
            ["Get info", [MOD, "I"]],
            ["Toggle inspector", ["Space"]],
            ["Stop process…", [ALT, MOD, "Q"]],
            ["Stop selected…", [MOD, "⌫"]],
            ["Force Stop (hold while clicking Stop)", [ALT]],
            ["Reveal in Finder", [ALT, MOD, "R"]],
            ["Copy PID", [SHIFT, MOD, "C"]],
        ],
    },
    {
        title: "App",
        items: [
            ["Settings", [MOD, ","]],
            ["Keyboard shortcuts", [MOD, "/"]],
            ["Close panel or clear search", ["Esc"]],
        ],
    },
];

export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
    return (
        <Sheet onClose={onClose} labelledBy="shortcuts-title" width={440}>
            <div className="hairline-b px-5 py-3.5">
                <h2 id="shortcuts-title" className="text-[13px] font-semibold text-label">Keyboard Shortcuts</h2>
            </div>
            <div className="mac-scroll grid gap-4 overflow-y-auto px-5 py-4">
                {GROUPS.map((group) => (
                    <section key={group.title}>
                        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-label-3">{group.title}</h3>
                        <ul className="divide-y divide-separator rounded-[8px] bg-fill/50">
                            {group.items.map(([label, keys]) => (
                                <li key={label} className="flex items-center justify-between px-3 py-[7px]">
                                    <span className="text-[13px] text-label">{label}</span>
                                    <span className="flex gap-1">
                                        {keys.map((key) => <Kbd key={key}>{key.replace("+", "")}</Kbd>)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </div>
            <div className="hairline-t flex justify-end px-5 py-3">
                <Button variant="primary" onClick={onClose} data-autofocus>Done</Button>
            </div>
        </Sheet>
    );
}
