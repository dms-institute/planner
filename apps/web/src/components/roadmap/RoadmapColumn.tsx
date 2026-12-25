import { STEPS_COLUMN, type RoadmapDoc } from "@dms/shared";
import { useProjectsQuery } from "../../hooks/useProjects";
import { Popover } from "./RoadmapMenu";
import type { RoadmapEdit } from "./RoadmapPanel";

/** What opens from a column heading. */
export default function RoadmapColumnEditor({
  id,
  at,
  doc,
  edit,
  newId,
  hide,
  onClose,
}: {
  id: string;
  at: DOMRect;
  doc: RoadmapDoc;
  edit: RoadmapEdit;
  newId: () => string;
  hide: () => void;
  onClose: () => void;
}) {
  const projects = useProjectsQuery();
  const index = doc.columns.findIndex((c) => c.id === id);
  const column = doc.columns[index];
  if (!column) return null;
  const isSteps = id === STEPS_COLUMN;
  const first = doc.columns[0]?.id === STEPS_COLUMN ? 1 : 0;

  const set = (change: Partial<typeof column>, typing = "") =>
    edit(
      { columns: doc.columns.map((c) => (c.id === id ? { ...c, ...change } : c)) },
      typing && `${typing}:${id}`,
    );
  function move(by: number) {
    const columns = doc.columns.filter((c) => c.id !== id);
    columns.splice(index + by, 0, column!);
    edit({ columns });
    onClose();
  }
  function remove() {
    const inside = doc.blocks.filter((b) => b.column === id).length;
    const what = `“${column!.title || "Untitled"}”`;
    if (inside && !window.confirm(`Delete ${what} and the ${inside} blocks in it?`)) return;
    edit({
      columns: doc.columns.filter((c) => c.id !== id),
      blocks: doc.blocks.filter((b) => b.column !== id),
    });
    onClose();
  }

  return (
    <Popover at={at} label="Column" onClose={onClose}>
      <div className="roadmap-column">
        <div className="field">
          <label htmlFor="roadmap-column-name">Column name</label>
          <input
            id="roadmap-column-name"
            className="input"
            maxLength={200}
            value={column.title}
            onChange={(e) => set({ title: e.target.value }, "column")}
            onKeyDown={(e) => {
              if (e.key === "Enter") onClose();
            }}
          />
        </div>
        {!isSteps && (projects.data?.length || column.projectId) ? (
          <div className="field">
            <label htmlFor="roadmap-column-project">New tasks go to project</label>
            <select
              id="roadmap-column-project"
              className="select"
              value={column.projectId ?? ""}
              onChange={(e) => set({ projectId: e.target.value || undefined })}
            >
              <option value="">None</option>
              {column.projectId && !projects.data?.some((p) => p.id === column.projectId) && (
                <option value={column.projectId}>A project that is not listed</option>
              )}
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <label className="roadmap-check">
          <input
            type="checkbox"
            checked={Boolean(column.private)}
            onChange={(e) => set({ private: e.target.checked || undefined })}
          />
          <span>
            Private
            <small>
              {isSteps
                ? "Left out of the public view, with every block that moves with a step"
                : "Left out of the public view, with everything in it"}
            </small>
          </span>
        </label>
      </div>
      <div className="roadmap-menu">
        <hr />
        {!isSteps && (
          <>
            <button type="button" disabled={index <= first} onClick={() => move(-1)}>
              Move left
            </button>
            <button
              type="button"
              disabled={index === doc.columns.length - 1}
              onClick={() => move(1)}
            >
              Move right
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => {
            const columns = [...doc.columns];
            columns.splice(index + 1, 0, { id: newId(), title: "New column", width: 320 });
            edit({ columns });
            onClose();
          }}
        >
          Add a column after this
        </button>
        <button
          type="button"
          onClick={() => {
            hide();
            onClose();
          }}
        >
          Hide
        </button>
        {!isSteps && (
          <button type="button" className="danger" onClick={remove}>
            Delete
          </button>
        )}
      </div>
    </Popover>
  );
}
