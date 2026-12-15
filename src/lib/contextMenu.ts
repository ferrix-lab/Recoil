import { Menu } from "@tauri-apps/api/menu";

export type MenuEntry =
  | { label: string; run: () => void; enabled?: boolean; accelerator?: string }
  | "separator";

/**
 * Pop up a real AppKit context menu at the pointer. Ids carry a `ctx:` prefix so the
 * app-menu handler in `main.rs` leaves them alone; the actions run here.
 */
export async function showContextMenu(entries: MenuEntry[]): Promise<boolean> {
  try {
    const menu = await Menu.new({
      items: entries.map((entry, index) =>
        entry === "separator"
          ? { item: "Separator" as const }
          : {
              id: `ctx:${index}`,
              text: entry.label,
              enabled: entry.enabled ?? true,
              accelerator: entry.accelerator,
              action: () => entry.run(),
            },
      ),
    });
    await menu.popup();
    // The menu is modal while open; release its native resources once it has closed.
    setTimeout(() => void menu.close().catch(() => undefined), 2000);
    return true;
  } catch {
    return false;
  }
}
