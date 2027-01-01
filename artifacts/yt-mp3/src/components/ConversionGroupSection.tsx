import { useState, type ReactNode } from "react";
import type { Conversion, ConversionGroup } from "@workspace/api-client-react";
import { ChevronRight, Pencil, Check, X, Loader2, Unlink, CheckSquare, CheckCheck, Trash2, Folder, FolderOpen, Archive } from "lucide-react";
import { GROUP_COLORS } from "@/hooks/use-conversion-groups";
import { getGroupTotalSizeLabel } from "@/lib/group-size";

interface Props {
  group: ConversionGroup;
  members: Conversion[];
  expanded: boolean;
  onToggle: () => void;
  onSave: (name: string, color: string) => void;
  isSaving: boolean;
  onDissolve: () => void;
  isDissolving: boolean;
  selectedMemberCount: number;
  onToggleSelectAll: () => void;
  onDeleteContents: () => void;
  isDeletingContents: boolean;
  onArchive: () => void;
  isArchiving: boolean;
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

export function ConversionGroupSection({
  group, members, expanded, onToggle, onSave, isSaving, onDissolve, isDissolving,
  selectedMemberCount, onToggleSelectAll, onDeleteContents, isDeletingContents,
  onArchive, isArchiving, renderCard,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(group.name);
  const [color, setColor] = useState(group.color);
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [confirmDeleteContents, setConfirmDeleteContents] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const panelId = `group-panel-${group.id}`;
  const allMembersSelected = members.length > 0 && selectedMemberCount === members.length;
  const alreadyArchived = members.length === 1 && members[0].youtubeUrl === `group-archive://${group.id}`;
  const totalSizeLabel = getGroupTotalSizeLabel(members);

  const startEdit = () => { setName(group.name); setColor(group.color); setEditing(true); };
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(trimmed, color);
    setEditing(false);
  };

  return (
    <div className="bg-card rounded-2xl border border-border/60 overflow-hidden" style={{ borderLeft: `4px solid ${group.color}` }} data-testid={`group-${group.id}`}>
      <div className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-start sm:px-4">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          data-testid={`button-toggle-group-${group.id}`}
          className="flex w-full min-w-0 items-start gap-2 rounded-lg py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:w-auto sm:flex-1"
        >
          <ChevronRight className={`mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`} aria-hidden="true" />
          {expanded
            ? <FolderOpen className="mt-0.5 h-4 w-4 shrink-0" style={{ color: group.color }} aria-hidden="true" />
            : <Folder className="mt-0.5 h-4 w-4 shrink-0" style={{ color: group.color }} aria-hidden="true" />}
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 whitespace-normal break-words font-semibold leading-snug [overflow-wrap:anywhere]" style={{ color: group.color }}>{group.name}</span>
            {totalSizeLabel && (
              <span
                className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground"
                title="Total size of completed files in this group"
                data-testid={`group-total-size-${group.id}`}
              >
                {totalSizeLabel}
              </span>
            )}
          </span>
        </button>
        {!editing && (
          <div className="flex w-full flex-wrap items-center justify-start gap-1 sm:w-auto sm:shrink-0 sm:justify-end">
            <button
              type="button"
              onClick={onToggleSelectAll}
              disabled={members.length === 0 || isDeletingContents || isDissolving || isArchiving}
              aria-pressed={allMembersSelected}
              aria-label={`${allMembersSelected ? "Deselect" : "Select"} all files in ${group.name}`}
              title={`${allMembersSelected ? "Deselect" : "Select"} all ${members.length} group file(s)`}
              data-testid={`button-select-all-group-${group.id}`}
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40"
            >
              {allMembersSelected ? <CheckCheck className="h-3.5 w-3.5" /> : <CheckSquare className="h-3.5 w-3.5" />}
              {allMembersSelected ? "Deselect all" : "Select all"}
              <span className="opacity-70">({selectedMemberCount}/{members.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!confirmArchive) {
                  setConfirmArchive(true);
                  setTimeout(() => setConfirmArchive(false), 7000);
                  return;
                }
                setConfirmArchive(false);
                onArchive();
              }}
              disabled={members.length === 0 || isDeletingContents || isDissolving || isArchiving || alreadyArchived}
              aria-label={`${confirmArchive ? "Confirm ZIP and replace files in" : "Create ZIP and replace files in"} ${group.name}`}
              title={alreadyArchived
                ? "This group already contains its ZIP archive"
                : "Create and verify one ZIP, then remove the source files and history records"}
              data-testid={`button-archive-group-${group.id}`}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                confirmArchive ? "bg-amber-500 text-white" : "bg-primary/10 text-primary hover:bg-primary/20"
              }`}
            >
              {isArchiving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
              {isArchiving ? "Creating ZIP…" : alreadyArchived ? "ZIP created" : confirmArchive ? "Confirm ZIP" : "ZIP & replace"}
            </button>
            {expanded && (
              <button type="button" onClick={startEdit} aria-label={`Edit group ${group.name}`} title="Edit name and color" data-testid={`button-edit-group-${group.id}`}
                disabled={isArchiving}
                className="shrink-0 rounded-lg p-2 text-muted-foreground hover:bg-muted/60 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40">
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (!confirmDeleteContents) {
                  setConfirmDeleteContents(true);
                  setTimeout(() => setConfirmDeleteContents(false), 6000);
                  return;
                }
                setConfirmDeleteContents(false);
                onDeleteContents();
              }}
              disabled={isDeletingContents || isDissolving || isArchiving}
              aria-label={`${confirmDeleteContents ? "Confirm permanent deletion of" : "Permanently delete"} ${members.length} files in ${group.name}`}
              title={`Permanently delete ${members.length} file(s) and their history records`}
              data-testid={`button-delete-group-contents-${group.id}`}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                confirmDeleteContents ? "bg-destructive text-destructive-foreground" : "text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              }`}
            >
              {isDeletingContents ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              {confirmDeleteContents ? "Confirm delete" : "Delete"}
              {!confirmDeleteContents && <span className="opacity-70">({members.length})</span>}
            </button>
            {expanded && (
              <button
                type="button"
                onClick={() => {
                  if (!confirmDissolve) { setConfirmDissolve(true); setTimeout(() => setConfirmDissolve(false), 4000); return; }
                  setConfirmDissolve(false);
                  onDissolve();
                }}
                disabled={isDissolving || isDeletingContents || isArchiving}
                title="Ungroup. Files are kept."
                data-testid={`button-dissolve-group-${group.id}`}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${confirmDissolve ? "bg-amber-500 text-white" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"}`}
              >
                {isDissolving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlink className="w-3.5 h-3.5" />}
                {confirmDissolve ? "Ungroup? Files kept" : "Ungroup"}
              </button>
            )}
          </div>
        )}
      </div>

      {confirmArchive && !editing && (
        <div role="alert" className="mx-3 mb-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 sm:mx-4">
          A verified ZIP named after this group will replace its source MP3/ZIP files and history records. If there is not enough space or the ZIP fails validation, the originals stay untouched. Press “Confirm ZIP” to continue.
        </div>
      )}

      {confirmDeleteContents && !editing && (
        <div role="alert" className="mx-3 mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive sm:mx-4">
          Permanently delete {members.length} file(s) and their conversion history. This cannot be undone. Press “Confirm delete” to continue.
        </div>
      )}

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
              className="rounded-lg p-2 text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50">
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            </button>
            <button type="button" onClick={() => setEditing(false)} aria-label="Cancel editing" data-testid={`button-cancel-group-${group.id}`}
              className="rounded-lg p-2 text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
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
