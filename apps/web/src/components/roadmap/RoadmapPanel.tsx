import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DAY_HOURS,
  ROADMAP_COLORS,
  STEPS_COLUMN,
  blockTaskDates,
  hourToIsoDay,
  isoDayToHour,
  localIsoToHour,
  privateRoadmapBlocks,
  roadmapBlockTitle,
  roadmapStatusLabel,
  type RoadmapBlock,
  type RoadmapColor,
  type RoadmapDoc,
  type RoadmapStatus,
  type RoadmapTask,
  type Task,
} from "@dms/shared";
import { api } from "../../api/client";
import { lastDayLabel, lengthLabel, timeLabel } from "./dates";
import type { RoadmapTimeline } from "./timeline";

const COLOR_NAMES: Record<RoadmapColor, string> = {
  blue: "Blue",
  gray: "Gray",
  heading: "Dark gray",
  green: "Green",
  yellow: "Yellow",
  red: "Red",
};
const STATUSES: [RoadmapStatus, string][] = [
  ["doing", "In progress"],
  ["done", "Done"],
  ["stuck", "Stuck"],
];
const TASK_STATUSES: [RoadmapTask["status"], string][] = [
  ["todo", "To do"],
  ["in_progress", "In progress"],
  ["waiting", "Waiting"],
  ["completed", "Done"],
  ["cancelled", "Cancelled"],
];
const TASK_STATUS_OF: Record<RoadmapStatus, RoadmapTask["status"]> = {
  doing: "in_progress",
  done: "completed",
  stuck: "waiting",
};

const taskOf = (t: Task): RoadmapTask => ({
  id: t.id,
  title: t.title,
  status: t.status,
  earliestStart: t.earliestStart,
  dueAt: t.dueAt,
  projectId: t.projectId,
});

/** `typingKey` joins keystrokes in one field into one undo step. */
export type RoadmapEdit = (
  change: Partial<RoadmapDoc> | ((doc: RoadmapDoc) => Partial<RoadmapDoc>),
  typingKey?: string,
) => void;

type Props = {
  doc: RoadmapDoc;
  tasks: RoadmapTask[];
  selected: string[];
  timeline: RoadmapTimeline;
  edit: RoadmapEdit;
  setTask: (task: RoadmapTask) => void;
  message: (text: string) => void;
  /** Set when the text should get the cursor. */
  wantText: RefObject<boolean>;
  newId: () => string;
  onLeft: boolean;
};

export default function RoadmapPanel(props: Props) {
  const { doc, selected, onLeft, timeline } = props;
  const ids = new Set(selected);
  const blocks = doc.blocks.filter((b) => ids.has(b.id));
  if (!blocks.length) return null;
  return (
    <aside
      className={`roadmap-panel${onLeft ? " on-left" : ""}`}
      aria-label="Selected block"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        timeline.focus();
      }}
    >
      <button
        type="button"
        className="btn ghost roadmap-panel-close"
        aria-label="Close"
        onClick={() => {
          timeline.select([]);
          timeline.focus();
        }}
      >
        ✕
      </button>
      {blocks.length === 1 ? (
        <OneBlock key={blocks[0]!.id} {...props} block={blocks[0]!} />
      ) : (
        <ManyBlocks {...props} blocks={blocks} />
      )}
    </aside>
  );
}

/** The same place in the public view, which can only be read. */
export function PublicBlock({ block, onLeft }: { block: RoadmapBlock; onLeft: boolean }) {
  const [title, ...rest] = block.text.split("\n");
  const status = roadmapStatusLabel(block);
  return (
    <aside className={`roadmap-panel${onLeft ? " on-left" : ""}`} aria-label="Selected block">
      <h3>{title || "Untitled"}</h3>
      <p className="roadmap-hint">
        {timeLabel(block.start)} to {lastDayLabel(block.end)}, {lengthLabel(block.start, block.end)}
        {status && ` · ${status}`}
      </p>
      {rest.length > 0 && <p className="roadmap-public-text">{rest.join("\n")}</p>}
    </aside>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

function ColorPicker({
  value,
  onChange,
}: {
  value: RoadmapColor | "" | undefined;
  onChange: (color: RoadmapColor | undefined) => void;
}) {
  return (
    <div className="field" role="group" aria-label="Color">
      <label>Color</label>
      <div className="roadmap-colors">
        {([undefined, ...ROADMAP_COLORS] as const).map((c) => (
          <button
            key={c ?? "none"}
            type="button"
            className={`roadmap-color is-${c ?? "none"}`}
            title={c ? COLOR_NAMES[c] : "No color"}
            aria-label={c ? COLOR_NAMES[c] : "No color"}
            aria-pressed={value === c}
            onClick={() => onChange(c)}
          />
        ))}
      </div>
    </div>
  );
}

function Actions({ timeline, count }: { timeline: RoadmapTimeline; count: number }) {
  return (
    <div className="roadmap-panel-actions">
      <button type="button" className="btn secondary" onClick={timeline.duplicateSelected}>
        Duplicate
      </button>
      <button
        type="button"
        className="btn secondary roadmap-delete"
        onClick={() => {
          timeline.removeSelected();
          timeline.focus();
        }}
      >
        {count > 1 ? `Delete ${count}` : "Delete"}
      </button>
    </div>
  );
}

/** A start or end. Takes hours only when the block already has them. */
function DateField({
  label,
  hour,
  isEnd,
  withTime,
  onChange,
}: {
  label: string;
  hour: number;
  isEnd: boolean;
  withTime: boolean;
  onChange: (hour: number) => void;
}) {
  const saved = withTime
    ? new Date(hour * 3_600_000).toISOString().slice(0, 16)
    : hourToIsoDay(isEnd ? hour - 1 : hour);
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          className="input"
          type={withTime ? "datetime-local" : "date"}
          step={withTime ? 3600 : undefined}
          min={withTime ? "1900-01-01T00:00" : "1900-01-01"}
          max={withTime ? "2299-12-31T00:00" : "2299-12-31"}
          value={typed ?? saved}
          onChange={(e) => {
            const v = e.target.value;
            setTyped(v);
            // A year being typed passes through 0002 and 0202 on its way to 2026.
            if (!v || !e.target.validity.valid || Number(v.slice(0, 4)) < 1900) return;
            const next = withTime
              ? Math.round(Date.parse(`${v}:00Z`) / 3_600_000)
              : isoDayToHour(v)! + (isEnd ? DAY_HOURS : 0);
            if (next !== hour) onChange(next);
          }}
          onBlur={() => setTyped(null)}
        />
      )}
    </Field>
  );
}

function OneBlock({
  block,
  doc,
  tasks,
  timeline,
  edit,
  setTask,
  message,
  wantText,
  newId,
}: Props & { block: RoadmapBlock }) {
  const text = useRef<HTMLTextAreaElement>(null);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!wantText.current || !text.current) return;
    wantText.current = false;
    text.current.focus();
    text.current.setSelectionRange(text.current.value.length, text.current.value.length);
  });

  const set = (change: Partial<RoadmapBlock>, typing = "") =>
    edit(
      // The newest document: linking a task finishes some time after the click.
      (now) => ({ blocks: now.blocks.map((b) => (b.id === block.id ? { ...b, ...change } : b)) }),
      typing && `${typing}:${block.id}`,
    );
  const isStep = block.column === STEPS_COLUMN;
  const column = doc.columns.find((c) => c.id === block.column);
  const steps = doc.blocks
    .filter((b) => b.column === STEPS_COLUMN)
    .sort((a, b) => a.start - b.start);
  const step = steps.find((s) => s.id === block.step);
  const followers = isStep ? doc.blocks.filter((b) => b.step === block.id).length : 0;
  const withTime = block.start % DAY_HOURS !== 0 || block.end % DAY_HOURS !== 0;
  const task = tasks.find((t) => t.id === block.taskId);

  const inherited = column?.private
    ? "Private because its column is"
    : step && privateRoadmapBlocks(doc).has(step.id)
      ? "Private because its step is"
      : "";

  const setEdge = (edge: "start" | "end") => (hour: number) => {
    if (!timeline.setEdge(block.id, edge, hour)) {
      message(edge === "start" ? "It has to start before it ends" : "It has to end after it starts");
    }
  };

  async function updateTask(change: { status: RoadmapTask["status"] }) {
    if (!task) return;
    setTask({ ...task, ...change });
    try {
      setTask(taskOf(await api.tasks.update(task.id, change)));
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    } catch (err) {
      setTask(task);
      message(`The task was not changed: ${(err as Error).message}`);
    }
  }

  function addStage() {
    const title = window.prompt("Name of the new stage")?.trim();
    if (!title) return;
    const id = newId();
    edit({
      stages: [...doc.stages, { id, title: title.slice(0, 200) }],
      blocks: doc.blocks.map((b) => (b.id === block.id ? { ...b, stage: id } : b)),
    });
  }
  const stage = doc.stages.find((s) => s.id === block.stage);

  return (
    <>
      <Field label={isStep ? "Step" : "Text"}>
        {(id) => (
          <textarea
            id={id}
            ref={text}
            className="input roadmap-text"
            rows={4}
            maxLength={20_000}
            placeholder="The first line is the title"
            value={block.text}
            onChange={(e) => set({ text: e.target.value }, "text")}
          />
        )}
      </Field>
      <div className="roadmap-pair">
        <DateField
          label="Start"
          hour={block.start}
          isEnd={false}
          withTime={withTime}
          onChange={setEdge("start")}
        />
        <DateField
          label={withTime ? "End" : "Last day"}
          hour={block.end}
          isEnd
          withTime={withTime}
          onChange={setEdge("end")}
        />
      </div>
      <p className="roadmap-hint">
        {lengthLabel(block.start, block.end)}
        {followers > 0 &&
          `. Moving this step also moves its ${followers} ${followers === 1 ? "block" : "blocks"}.`}
      </p>
      {isStep ? (
        <Field label="Stage">
          {(id) => (
            <>
              <select
                id={id}
                className="select"
                value={block.stage ?? ""}
                onChange={(e) =>
                  e.target.value === "+" ? addStage() : set({ stage: e.target.value || undefined })
                }
              >
                <option value="">None</option>
                {doc.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title || "Untitled"}
                  </option>
                ))}
                <option value="+">New stage…</option>
              </select>
              {stage && (
                <div className="roadmap-links">
                  <button
                    type="button"
                    onClick={() => {
                      const title = window.prompt("Stage name", stage.title)?.trim();
                      if (!title) return;
                      edit({
                        stages: doc.stages.map((s) =>
                          s.id === stage.id ? { ...s, title: title.slice(0, 200) } : s,
                        ),
                      });
                    }}
                  >
                    Rename stage
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      edit({
                        stages: doc.stages.filter((s) => s.id !== stage.id),
                        blocks: doc.blocks.map((b) =>
                          b.stage === stage.id ? { ...b, stage: undefined } : b,
                        ),
                      })
                    }
                  >
                    Remove stage
                  </button>
                </div>
              )}
            </>
          )}
        </Field>
      ) : (
        <>
          <Field label="Column">
            {(id) => (
              <select
                id={id}
                className="select"
                value={block.column}
                onChange={(e) => set({ column: e.target.value })}
              >
                {doc.columns
                  .filter((c) => c.id !== STEPS_COLUMN)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title || "Untitled"}
                    </option>
                  ))}
              </select>
            )}
          </Field>
          {steps.length > 0 && (
            <Field label="Moves with step">
              {(id) => (
                <select
                  id={id}
                  className="select"
                  value={step ? step.id : ""}
                  onChange={(e) => set({ step: e.target.value || undefined })}
                >
                  <option value="">None</option>
                  {steps.map((s) => (
                    <option key={s.id} value={s.id}>
                      {roadmapBlockTitle(s) || "Untitled"}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
        </>
      )}
      <Field label="Status">
        {(id) =>
          task ? (
            <select
              id={id}
              className="select"
              value={task.status}
              onChange={(e) => void updateTask({ status: e.target.value as RoadmapTask["status"] })}
            >
              {TASK_STATUSES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          ) : (
            <StatusSelect id={id} value={block.status} onChange={(status) => set({ status })} />
          )
        }
      </Field>
      <TaskLink
        block={block}
        task={task}
        projectId={column?.projectId}
        set={set}
        setTask={setTask}
        message={message}
      />
      <ColorPicker value={block.color} onChange={(color) => set({ color })} />
      <Field label="Note">
        {(id) => (
          <textarea
            id={id}
            className="input"
            rows={2}
            maxLength={20_000}
            placeholder="Only you see this"
            value={block.note ?? ""}
            onChange={(e) => set({ note: e.target.value || undefined }, "note")}
          />
        )}
      </Field>
      <label className="roadmap-check">
        <input
          type="checkbox"
          checked={Boolean(block.private || inherited)}
          disabled={Boolean(inherited)}
          onChange={(e) => set({ private: e.target.checked || undefined })}
        />
        <span>
          Private
          <small>{inherited || "Left out of the public view"}</small>
        </span>
      </label>
      <Actions timeline={timeline} count={1} />
    </>
  );
}

function StatusSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: RoadmapStatus | undefined;
  onChange: (status: RoadmapStatus | undefined) => void;
}) {
  return (
    <select
      id={id}
      className="select"
      value={value ?? ""}
      onChange={(e) => onChange((e.target.value || undefined) as RoadmapStatus | undefined)}
    >
      <option value="">None</option>
      {STATUSES.map(([status, label]) => (
        <option key={status} value={status}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** Makes a block stand for a Planner task: same status, and its dates move together. */
function TaskLink({
  block,
  task,
  projectId,
  set,
  setTask,
  message,
}: {
  block: RoadmapBlock;
  task: RoadmapTask | undefined;
  projectId: string | undefined;
  set: (change: Partial<RoadmapBlock>) => void;
  setTask: (task: RoadmapTask) => void;
  message: (text: string) => void;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const queryClient = useQueryClient();
  const q = query.trim();
  const found = useQuery({
    queryKey: ["tasks", "roadmap-link", q],
    queryFn: () => api.tasks.list({ q, includeSubtasks: true }),
    enabled: searching && q.length > 1,
  });

  async function makeTask() {
    const title = roadmapBlockTitle(block);
    if (!title) return message("Give the block a title first");
    setBusy(true);
    try {
      const [, ...rest] = block.text.split("\n");
      const made = await api.tasks.create({
        title,
        description: rest.join("\n").trim() || null,
        projectId: projectId ?? null,
        status: block.status ? TASK_STATUS_OF[block.status] : "todo",
        ...blockTaskDates(block),
      });
      link(made);
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    } catch (err) {
      message(`The task was not made: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }
  function link(t: Task) {
    setTask(taskOf(t));
    set({ taskId: t.id, status: undefined });
    setSearching(false);
  }

  if (block.taskId) {
    const start = task?.earliestStart ? localIsoToHour(task.earliestStart) : null;
    // Due at 23:59 means that whole day is included.
    const end = task?.dueAt
      ? localIsoToHour(new Date(Date.parse(task.dueAt) + 60_000).toISOString())
      : null;
    const day = (h: number) => Math.floor(h / DAY_HOURS) * DAY_HOURS;
    const from = start ?? (end === null ? null : Math.min(block.start, day(end - 1)));
    const to = end ?? (start === null ? null : Math.max(block.end, day(start) + DAY_HOURS));
    const differs =
      from !== null && to !== null && to > from && (from !== block.start || to !== block.end);
    return (
      <div className="field">
        <label>Planner task</label>
        <div className="roadmap-task">
          <strong>{task ? task.title : "This task was deleted"}</strong>
          <div className="roadmap-links">
            {differs && (
              <button type="button" onClick={() => set({ start: from, end: to })}>
                Use its dates ({timeLabel(from)} to {lastDayLabel(to)})
              </button>
            )}
            <button type="button" onClick={() => set({ taskId: undefined })}>
              Unlink
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="field">
      <label>Planner task</label>
      <div className="roadmap-links">
        <button type="button" disabled={busy} onClick={() => void makeTask()}>
          Make a task from this
        </button>
        <button type="button" onClick={() => setSearching(!searching)}>
          Link a task
        </button>
      </div>
      {searching && (
        <>
          <input
            className="input"
            aria-label="Find a task"
            placeholder="Find a task"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="roadmap-found">
            {found.data?.slice(0, 8).map((t) => (
              <button key={t.id} type="button" onClick={() => link(t)}>
                {t.title}
              </button>
            ))}
            {found.isError && <small>Could not search: {found.error.message}</small>}
            {found.data?.length === 0 && <small>No tasks found</small>}
          </div>
        </>
      )}
    </div>
  );
}

function ManyBlocks({ blocks, doc, timeline, edit }: Props & { blocks: RoadmapBlock[] }) {
  const ids = new Set(blocks.map((b) => b.id));
  const set = (change: Partial<RoadmapBlock>, only: (b: RoadmapBlock) => boolean = () => true) =>
    edit({
      blocks: doc.blocks.map((b) => (ids.has(b.id) && only(b) ? { ...b, ...change } : b)),
    });
  const same = <V,>(get: (b: RoadmapBlock) => V) =>
    blocks.every((b) => get(b) === get(blocks[0]!)) ? get(blocks[0]!) : null;
  const status = same((b) => b.status);
  const free = blocks.filter((b) => !b.taskId);
  return (
    <>
      <h3>{blocks.length} blocks</h3>
      <p className="roadmap-hint">Drag one of them to move them all.</p>
      <ColorPicker
        value={same((b) => b.color) ?? (same((b) => b.color) === null ? "" : undefined)}
        onChange={(color) => set({ color })}
      />
      {free.length > 0 && (
        <Field label="Status">
          {(id) => (
            <select
              id={id}
              className="select"
              value={status === null ? "mixed" : (status ?? "")}
              onChange={(e) =>
                set(
                  { status: (e.target.value || undefined) as RoadmapStatus | undefined },
                  (b) => !b.taskId,
                )
              }
            >
              {status === null && (
                <option value="mixed" disabled>
                  Different
                </option>
              )}
              <option value="">None</option>
              {STATUSES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <label className="roadmap-check">
        <input
          type="checkbox"
          checked={blocks.every((b) => b.private)}
          onChange={(e) => set({ private: e.target.checked || undefined })}
        />
        <span>
          Private
          <small>Left out of the public view</small>
        </span>
      </label>
      <Actions timeline={timeline} count={blocks.length} />
    </>
  );
}
