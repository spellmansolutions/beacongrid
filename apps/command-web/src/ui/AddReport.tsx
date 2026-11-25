import { useEffect, useRef, useState } from "react";
import type { PreSendResult } from "../ai/fieldChecks.ts";
import type { CommandNode, ReportDraft } from "../state/commandNode.ts";

type Stage =
  | { kind: "form" }
  | { kind: "checking"; draft: ReportDraft }
  | {
      kind: "review";
      draft: ReportDraft;
      check: PreSendResult & { latencyMs: number };
    }
  | { kind: "saving" };

const PHOTO_PROBLEM: Record<string, string> = {
  too_dark: "The photo looks too dark to read.",
  blurry: "The photo looks blurred.",
  person_identifiable: "A face may be recognisable in the photo.",
};

export function AddReport({
  open,
  onClose,
  node,
}: {
  open: boolean;
  onClose: () => void;
  node: CommandNode;
}) {
  const dlg = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [personRelated, setPersonRelated] = useState(false);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [error, setError] = useState("");
  // A skipped check finishes in the background; its answer is ignored.
  const run = useRef(0);

  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const reset = () => {
    run.current++;
    setFile(null);
    setNote("");
    setPersonRelated(false);
    setStage({ kind: "form" });
    setError("");
  };
  const close = () => {
    reset();
    onClose();
  };
  const save = async (
    draft: ReportDraft,
    text: string,
    withPhoto: boolean,
    aboutPerson: boolean,
  ) => {
    setStage({ kind: "saving" });
    try {
      await node.saveDraft(draft, {
        note: text,
        withPhoto,
        personRelated: aboutPerson,
      });
      close();
    } catch (err) {
      setError(String((err as Error).message ?? err));
      setStage({ kind: "form" });
    }
  };

  return (
    <dialog ref={dlg} onClose={close} aria-labelledby="add-h">
      {stage.kind === "form" || stage.kind === "saving" ? (
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file) return;
            setError("");
            const id = ++run.current;
            const draft = await node.draftReport(file, note);
            setStage({ kind: "checking", draft });
            try {
              const check = await node.checkDraft(draft);
              if (run.current !== id) return;
              if (
                !check.personal &&
                check.photoProblem === "none" &&
                !check.sameAs
              )
                await save(draft, draft.note, true, personRelated);
              else setStage({ kind: "review", draft, check });
            } catch (err) {
              if (run.current !== id) return;
              setError(
                `The check could not run (${String((err as Error).message ?? err)}). You can send without it.`,
              );
              setStage({
                kind: "review",
                draft,
                check: {
                  personal: null,
                  photoProblem: "none",
                  sameAs: null,
                  checkedBy: "rules",
                  latencyMs: 0,
                },
              });
            }
          }}
        >
          <h2 id="add-h">Add photo report</h2>
          <p className="muted">
            Checked on this station before it is sealed, then saved to the
            journal and shared over the mesh. The location is simulated near the
            demo incident.
          </p>
          <label>
            Photo
            <input
              type="file"
              accept="image/jpeg,image/png"
              required
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <label>
            What did you see?
            <input
              type="text"
              maxLength={280}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Road blocked by a fallen tree"
            />
          </label>
          <label
            style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}
          >
            <input
              type="checkbox"
              checked={personRelated}
              onChange={(e) => setPersonRelated(e.target.checked)}
            />
            About a person (stays on the mesh, never the cloud)
          </label>
          {error && <p className="flag">{error}</p>}
          <div className="actions">
            <button
              className="primary"
              type="submit"
              disabled={!file || stage.kind === "saving"}
            >
              {stage.kind === "saving" ? "Saving…" : "Check and save"}
            </button>
            <button type="button" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      ) : stage.kind === "checking" ? (
        <div className="form-grid" role="status">
          <h2 id="add-h">Checking on this station…</h2>
          <p className="muted">
            Personal details, the photo, and whether a nearby report already
            says this. The check runs on this computer only: nothing is sent to
            be checked.
          </p>
          <div className="actions">
            <button
              onClick={() => {
                run.current++;
                void save(stage.draft, stage.draft.note, true, personRelated);
              }}
            >
              Skip the check and save
            </button>
          </div>
        </div>
      ) : (
        <Review
          stage={stage}
          error={error}
          personRelated={personRelated || !!stage.check.personal}
          onSave={save}
          onEdit={() => setStage({ kind: "form" })}
          onNewPhoto={() => {
            setFile(null);
            setStage({ kind: "form" });
          }}
          onCancel={close}
        />
      )}
    </dialog>
  );
}

function Review({
  stage,
  error,
  personRelated: initialPerson,
  onSave,
  onEdit,
  onNewPhoto,
  onCancel,
}: {
  stage: Extract<Stage, { kind: "review" }>;
  error: string;
  personRelated: boolean;
  onSave: (
    draft: ReportDraft,
    note: string,
    withPhoto: boolean,
    personRelated: boolean,
  ) => Promise<void>;
  onEdit: () => void;
  onNewPhoto: () => void;
  onCancel: () => void;
}) {
  const { draft, check } = stage;
  const [text, setText] = useState(draft.note);
  const [withPhoto, setWithPhoto] = useState(true);
  const [personRelated, setPersonRelated] = useState(initialPerson);
  return (
    <div className="form-grid">
      <h2 id="add-h">Before you send</h2>
      <p className="muted">
        {check.checkedBy === "model"
          ? `Checked on this station (Gemini Nano in Chrome, ${(check.latencyMs / 1000).toFixed(1)} s). AI suggests; you decide.`
          : "Checked by rules only: there is no on-device model here, and this check never uses the cloud."}
      </p>
      {error && <p className="flag">{error}</p>}
      {check.personal && (
        <section className="suggestion" aria-label="Personal details">
          <strong>
            The note may contain personal details (
            {check.personal.kinds.join(", ").replace(/_/g, " ")})
          </strong>
          <p style={{ margin: "0.4rem 0" }}>
            Suggested: <q>{check.personal.redacted}</q>
          </p>
          <div className="actions" style={{ marginTop: 0 }}>
            <button
              aria-pressed={text === check.personal.redacted}
              onClick={() => setText(check.personal!.redacted)}
            >
              Use the redacted note
            </button>
            <button
              aria-pressed={text === draft.note}
              onClick={() => {
                setText(draft.note);
                setPersonRelated(true);
              }}
            >
              Keep my wording
            </button>
          </div>
        </section>
      )}
      {check.photoProblem !== "none" && (
        <section className="suggestion" aria-label="Photo">
          <strong>{PHOTO_PROBLEM[check.photoProblem]}</strong>
          <div className="actions" style={{ marginTop: "0.4rem" }}>
            <button onClick={onNewPhoto}>Choose another photo</button>
          </div>
        </section>
      )}
      {check.sameAs && (
        <section className="suggestion" aria-label="Possible repeat">
          <strong>
            A report {check.sameAs.metres} m away, {check.sameAs.minutesAgo} min
            ago, may already say this
          </strong>
          <p style={{ margin: "0.4rem 0" }}>
            <q>{check.sameAs.note || check.sameAs.category}</q>
          </p>
          <label
            style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}
          >
            <input
              type="checkbox"
              checked={!withPhoto}
              onChange={(e) => setWithPhoto(!e.target.checked)}
            />
            Send the note only, without the photo (spares the mesh a repeat)
          </label>
        </section>
      )}
      <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
        <input
          type="checkbox"
          checked={personRelated}
          onChange={(e) => setPersonRelated(e.target.checked)}
        />
        About a person (stays on the mesh, never the cloud)
      </label>
      <div className="actions">
        <button
          className="primary"
          onClick={() => void onSave(draft, text, withPhoto, personRelated)}
        >
          {withPhoto ? "Send" : "Send the note only"}
        </button>
        <button onClick={onEdit}>Edit</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
