"use client";

import { ChevronLeft, ChevronRight, Copy, X } from "lucide-react";
import AddressField from "@/components/AddressField";
export { normalizeAddress, siteLabel } from "@/components/AddressField";

interface SafariTabBarProps {
  url: string;
  onBack?: () => void;
  onForward?: () => void;
  onReload?: () => void;
  onNavigate?: (url: string) => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  /** Double-clicking the header background (never its controls) toggles this. */
  onMaximize?: () => void;
  maximized?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  canReload?: boolean;
  editable?: boolean;
  placeholder?: string;
  /** Circular live control, right of the URL field. Off = grey. */
  live?: "off" | "on" | "unavailable";
  /** Device-local Home tabs never stream, so they hide the live control. */
  showLive?: boolean;
  onToggleLive?: () => void;
}

export default function SafariTabBar({
  url, onBack, onForward, onReload, onNavigate, onDelete, onDuplicate, onMaximize,
  canGoBack = true, canGoForward = true, canReload = true,
  editable = true, placeholder = "Search or enter URL",
  live = "unavailable", onToggleLive, showLive = true,
}: SafariTabBarProps) {
  const liveDisabled = live === "unavailable" || !onToggleLive;
  return (
    <div
      className="widget-card-header widget-drag-handle !grid !grid-cols-[32px_minmax(0,1fr)_auto] !gap-1.5 !px-2"
      aria-label="Browser controls"
      onDoubleClick={(e) => {
        // Double-clicking a control (URL field, buttons) keeps its own meaning.
        if ((e.target as HTMLElement).closest(".tab-control")) return;
        onMaximize?.();
      }}
    >
      <div className="flex items-center justify-start">
        <button type="button" className="btn-icon-danger tab-control"
          title="Close tab" aria-label="Close tab" onClick={onDelete}>
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex items-center justify-center gap-1.5 min-w-0">
        <div className="flex items-center justify-start gap-0.5 shrink-0">
          <button type="button" className="btn-icon-sm tab-control" aria-label="Back" title="Back"
            disabled={!onBack || !canGoBack} onClick={onBack}>
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button type="button" className="btn-icon-sm tab-control" aria-label="Forward" title="Forward"
            disabled={!onForward || !canGoForward} onClick={onForward}>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
        <AddressField url={url} onNavigate={onNavigate} onReload={onReload}
          canReload={canReload} editable={editable} placeholder={placeholder} />
        {showLive && (
          <button
            type="button"
            className={`live-toggle tab-control ${live === "on" ? "is-live" : ""}`}
            disabled={liveDisabled}
            aria-pressed={live === "on"}
            aria-label={live === "on" ? "Stop live" : "Go live"}
            title={liveDisabled ? "Streaming is available on streaming tabs" : live === "on" ? "Stop live" : "Go live"}
            onClick={onToggleLive}
          >
            <span className="live-dot" aria-hidden />
          </button>
        )}
      </div>
      <div className="flex items-center justify-end">
        {onDuplicate && (
          <button
            type="button"
            className="btn-icon-sm tab-control"
            title="Duplicate tab" aria-label="Duplicate tab"
            onClick={onDuplicate}
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
