import { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { track } from "../lib/telemetry";

interface Props {
    children: ReactNode;
}

interface State {
    crashed: boolean;
}

/**
 * A render crash used to blank the window with no explanation. It now shows what happened
 * and offers a reload.
 *
 * Only the error's *name* is reported — never its message or stack. React error messages
 * routinely interpolate the props that caused them, which here would mean process names.
 */
export class ErrorBoundary extends Component<Props, State> {
    state: State = { crashed: false };

    static getDerivedStateFromError(): State {
        return { crashed: true };
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        track("ui_crashed", { error_name: error.name });
        console.error("Recoil UI crashed:", error, info.componentStack);
    }

    render() {
        if (!this.state.crashed) return this.props.children;

        return (
            <div data-tauri-drag-region className="flex h-screen flex-col items-center justify-center gap-3 bg-window p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-[12px] bg-sys-orange/15">
                    <AlertTriangle className="h-6 w-6 text-sys-orange" />
                </div>
                <h1 className="text-[15px] font-semibold text-label">Recoil's window ran into a problem</h1>
                <p className="max-w-[320px] text-[12px] leading-[17px] text-label-2">
                    No processes were affected. Reloading starts a fresh scan.
                </p>
                <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="mt-1 h-7 rounded-[6px] bg-accent px-4 text-[13px] font-medium text-white shadow-mac-sm hover:brightness-110"
                >
                    Reload
                </button>
            </div>
        );
    }
}
