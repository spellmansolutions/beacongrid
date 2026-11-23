import { useEffect, useRef, useState } from 'react';
import type { CommandNode } from '../state/commandNode.ts';

export function AddReport({ open, onClose, node }: { open: boolean; onClose: () => void; node: CommandNode }) {
  const dlg = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={dlg} onClose={onClose} aria-labelledby="add-h">
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          setBusy(true);
          try {
            await node.addPhotoReport(file, note);
            setFile(null);
            setNote('');
            onClose();
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id="add-h">Add photo report</h2>
        <p className="muted">
          Saved to this station's journal first, then shared over the mesh. The location is simulated near the demo
          incident.
        </p>
        <label>
          Photo
          <input type="file" accept="image/jpeg,image/png" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label>
          What did you see?
          <input type="text" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Road blocked by a fallen tree" />
        </label>
        <div className="actions">
          <button className="primary" type="submit" disabled={!file || busy}>
            {busy ? 'Saving…' : 'Save report'}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
