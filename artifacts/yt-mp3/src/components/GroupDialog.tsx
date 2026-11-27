import { useEffect, useState } from "react";
import type { ConversionGroup } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2 } from "lucide-react";

export const GROUP_COLORS = ["#7c5cff", "#22b8cf", "#f59f00", "#e64980", "#40c057", "#fa5252", "#868e96"];

interface GroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, the dialog edits this group (name/color). Otherwise it groups the selection. */
  editGroup?: ConversionGroup | null;
  groups?: ConversionGroup[];
  selectionCount?: number;
  isSaving: boolean;
  error?: string | null;
  onSubmit: (value: { mode: "new" | "existing"; name: string; color: string; groupId?: string }) => void;
}

export function GroupDialog({ open, onOpenChange, editGroup, groups = [], selectionCount = 0, isSaving, error, onSubmit }: GroupDialogProps) {
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [name, setName] = useState("");
  const [color, setColor] = useState(GROUP_COLORS[0]);
  const [groupId, setGroupId] = useState("");

  // Reset to fresh current values each time the dialog opens
  useEffect(() => {
    if (!open) return;
    setMode("new");
    setName(editGroup?.name ?? "");
    setColor(editGroup?.color ?? GROUP_COLORS[0]);
    setGroupId(groups[0]?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editGroup?.id]);

  const isEdit = !!editGroup;
  const useExisting = !isEdit && mode === "existing";
  const canSave = useExisting ? !!groupId : name.trim().length > 0 && name.trim().length <= 80;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave || isSaving) return;
    onSubmit({ mode: useExisting ? "existing" : "new", name: name.trim(), color, groupId });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!isSaving) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-md bg-card border-border/60 rounded-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{isEdit ? "Edit group" : "Group selected files"}</DialogTitle>
            <DialogDescription>
              {isEdit ? "Change the name or color." : `${selectionCount} completed file${selectionCount !== 1 ? "s" : ""}.`}
            </DialogDescription>
          </DialogHeader>

          {!isEdit && groups.length > 0 && (
            <div role="radiogroup" aria-label="Group destination" className="flex gap-1 p-1 rounded-xl bg-muted/60">
              {(["new", "existing"] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => setMode(m)}
                  data-testid={`button-group-mode-${m}`}
                  className={`flex-1 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${mode === m ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {m === "new" ? "New group" : "Existing group"}
                </button>
              ))}
            </div>
          )}

          {useExisting ? (
            <div>
              <label htmlFor="group-existing" className="block text-xs font-semibold mb-1.5">Group</label>
              <select
                id="group-existing"
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                data-testid="select-existing-group"
                className="w-full px-3 py-2.5 rounded-xl bg-background border border-border/80 text-sm focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
              >
                {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({g.conversionIds.length})</option>)}
              </select>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="group-name" className="block text-xs font-semibold mb-1.5">Name</label>
                <input
                  id="group-name"
                  autoFocus
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="input-group-name"
                  className="w-full px-3 py-2.5 rounded-xl bg-background border border-border/80 text-sm focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <fieldset>
                <legend className="block text-xs font-semibold mb-1.5">Color</legend>
                <div className="flex flex-wrap gap-2">
                  {GROUP_COLORS.map(c => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      aria-label={`Color ${c}`}
                      aria-pressed={color === c}
                      data-testid={`button-group-color-${c.slice(1)}`}
                      className={`w-7 h-7 rounded-full border-2 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${color === c ? "border-foreground scale-110" : "border-transparent"}`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </fieldset>
            </>
          )}

          {error && <p role="alert" className="text-sm text-destructive" data-testid="text-group-error">{error}</p>}

          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
              className="px-4 py-2 rounded-lg text-sm font-medium border border-border/60 text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSave || isSaving}
              data-testid="button-save-group"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
