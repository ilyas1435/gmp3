import type { ReactNode } from "react";
import type { ConversionGroup } from "@workspace/api-client-react";
import { ChevronRight, Pencil, Loader2, Ungroup } from "lucide-react";

interface HistoryGroupProps {
  group: ConversionGroup;
  memberCount: number;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onUngroup: () => void;
  isUngrouping: boolean;
  children: ReactNode;
}

export function HistoryGroup({ group, memberCount, expanded, onToggle, onEdit, onUngroup, isUngrouping, children }: HistoryGroupProps) {
  const regionId = `group-members-${group.id}`;
  return (
    <div
      className="bg-card rounded-2xl border border-border/60 border-l-4"
      style={{ borderLeftColor: group.color }}
      data-testid={`group-${group.id}`}
    >
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={regionId}
          data-testid={`button-toggle-group-${group.id}`}
          className="flex-1 min-w-0 flex items-center gap-2 rounded-lg py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ChevronRight className={`w-4 h-4 text-muted-foreground transition-transform flex-shrink-0 ${expanded ? "rotate-90" : ""}`} aria-hidden="true" />
          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: group.color }} aria-hidden="true" />
          <span className="font-semibold text-sm truncate" style={{ color: group.color }}>{group.name}</span>
          <span className="px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-semibold flex-shrink-0">{memberCount}</span>
        </button>
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Edit group ${group.name}`}
          title="Edit group"
          data-testid={`button-edit-group-${group.id}`}
          className="p-1.5 rounded-lg text-muted-foreground hover:text-primary hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onUngroup}
          disabled={isUngrouping}
          aria-label={`Ungroup ${group.name}. Keep files and history`}
          title="Ungroup. Keep files and history"
          data-testid={`button-ungroup-${group.id}`}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {isUngrouping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ungroup className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">Ungroup</span>
        </button>
      </div>
      <div id={regionId} hidden={!expanded} className="px-3 pb-3">
        {expanded && (
          <>
            <p className="text-xs text-muted-foreground mb-2 pl-1">Ungroup keeps files and history.</p>
            <div className="space-y-3">{children}</div>
          </>
        )}
      </div>
    </div>
  );
}
