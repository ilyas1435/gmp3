import { useState, type ReactNode } from "react";
import type { Conversion, ConversionGroup } from "@workspace/api-client-react";
import { ChevronRight, Pencil, Check, X, Loader2, Unlink } from "lucide-react";
import { GROUP_COLORS } from "@/hooks/use-conversion-groups";

interface Props {
  group: ConversionGroup;
  members: Conversion[];
  expanded: boolean;
  onToggle: () => void;
  onSave: (name: string, color: string) => void;
  isSaving: boolean;
  onDissolve: () => void;
  isDissolving: boolean;
  renderCard: (c: Conversion) => ReactNode;
}

export function ColorPicker({ value, onChange, idPrefix }: { value: string; onChange: (c: string) => void; idPrefix: string }) {
  return (
    <div role="radiogroup" aria-label="Group color" className="flex flex-wrap gap-1.5">
      {GROUP_COLORS.map(c => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={`Color ${c}`}
          data-testid={`${idPrefix}-color-${c.slice(1)}`}
          onClick={() => onChange(c)}
          className={`w-6 h-6 rounded-full border-2 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${value === c ? "border-foreground scale-110" : "border-transparent"}`}
          style={{ backgroundColor: c }}
        />
      ))}
    </div>
  );
}

export function ConversionGroupSection({ group, members, expanded, onToggle, onSave, isSaving, onDissolve, isDissolving, renderCard }: Props) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(group.name);
  const [color, setColor] = useState(group.color);
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const panelId = `group-panel-${group.id}`;

  const startEdit = () => { setName(group.name); setColor(group.color); setEditing(true); };
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(trimmed, color);
    setEditing(false);
  };

  return (
    <div className="bg-card rounded-2xl border border-border/60 overflow-hidden" style={{ borderLeft: `4px solid ${group.color}` }} data-testid={`group-${group.id}`}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:px-4">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          data-testid={`button-toggle-group-${group.id}`}
          className="flex items-center gap-2 min-w-0 flex-1 rounded-lg py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ChevronRight className={`w-4 h-4 flex-shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`} aria-hidden="true" />
          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: group.color }} aria-hidden="true" />
          <span className="font-semibold truncate" style={{ color: group.color }}>{group.name}</span>
        </button>
        {expanded && !editing && (
          <div className="flex items-center gap-1">
            <button type="button" onClick={startEdit} aria-label={`Edit group ${group.name}`} title="Edit name and color" data-testid={`button-edit-group-${group.id}`}
              className="p-2 rounded-lg text-muted-foreground hover:text-primary hover:bg-muted/60">
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (!confirmDissolve) { setConfirmDissolve(true); setTimeout(() => setConfirmDissolve(false), 4000); return; }
                setConfirmDissolve(false);
                onDissolve();
              }}
              disabled={isDissolving}
              title="Ungroup. Files are kept."
              data-testid={`button-dissolve-group-${group.id}`}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50 ${confirmDissolve ? "bg-amber-500 text-white" : "text-muted-foreground hover:text-foreground hover:bg-muted/60"}`}
            >
              {isDissolving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlink className="w-3.5 h-3.5" />}
              {confirmDissolve ? "Ungroup? Files kept" : "Ungroup"}
            </button>
          </div>
        )}
      </div>

      {expanded && editing && (
        <div className="px-3 pb-3 sm:px-4 flex flex-col sm:flex-row sm:items-center gap-2">
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            maxLength={80}
            aria-label="Group name"
            autoFocus
            onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
            data-testid={`input-group-name-${group.id}`}
            className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-background border border-border/80 text-sm focus:outline-none focus:border-primary"
          />
          <ColorPicker value={color} onChange={setColor} idPrefix={`edit-${group.id}`} />
          <div className="flex gap-1">
            <button type="button" onClick={save} disabled={!name.trim() || isSaving} aria-label="Save group" data-testid={`button-save-group-${group.id}`}
              className="p-2 rounded-lg text-primary hover:bg-primary/10 disabled:opacity-50">
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            </button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel editing" data-testid={`button-cancel-group-${group.id}`}
              className="p-2 rounded-lg text-muted-foreground hover:bg-muted/60">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {expanded && (
        <div id={panelId} className="space-y-3 px-2 pb-3 sm:px-3 border-t border-border/50 pt-3">
          {members.length === 0
            ? <p className="text-xs text-muted-foreground px-2 py-2">Empty group.</p>
            : members.map(m => <div key={m.id}>{renderCard(m)}</div>)}
        </div>
      )}
    </div>
  );
}
