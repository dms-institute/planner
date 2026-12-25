import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  dropMissingLinks,
  publicRoadmap,
  roadmapCsv,
  type RoadmapSummary,
} from "@dms/shared";
import { api } from "../../api/client";
import { queryKeys } from "../../lib/query";
import RoadmapColumnEditor from "./RoadmapColumn";
import { RoadmapMenu, type MenuItem } from "./RoadmapMenu";
import RoadmapPanel, { PublicBlock, type RoadmapEdit } from "./RoadmapPanel";
import { RoadmapStore, createRoadmap, type SaveState } from "./store";
import { createRoadmapTimeline, type RoadmapTimeline, type TimelineView } from "./timeline";

const SCALES: [string, number][] = [
  ["Years", 0.8],
  ["Months", 5],
  ["Weeks", 16],
  ["Days", 60],
  ["Hours", 480],
];

const HOW_TO: [string, string][] = [
  ["Read", "Time runs down. Each column is a project, and a block covers the days it takes."],
  ["Add", "Double-click an empty place, or press Add."],
  ["Move", "Drag a block. Drag its top or bottom to change when it starts or ends. On a phone, tap it first."],
  ["Steps", "Blocks can move with a step. Drag the step, or a whole stage, and they come along."],
  ["Columns", "Click a heading to rename, move or hide it. Drag its right side to change the width."],
  ["Zoom", "Hold Ctrl and scroll, pinch, or press + and −. 0 shows all of time."],
  ["Select", "Shift-click selects more. Arrow keys move the selection by a day, or by a week with Shift."],
  ["Tasks", "A block can be a Planner task. They share one status, and moving the block moves the task."],
  ["Public view", "Shows what is left without private columns, private blocks and notes."],
];

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Saved",
  unsaved: "Saving…",
  saving: "Saving…",
  offline: "Not saved yet, trying again",
  failed: "Not saved",
  conflict: "Not saved",
};

const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

function download(name: string, text: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

type Props = {
  id: string;
  /** All roadmaps, for switching. */
  list: RoadmapSummary[];
  onNew: () => void;
  onImport: () => void;
  onDeleted: () => void;
  message: (text: string) => void;
};

export default function RoadmapEditor(props: Props) {
  const [store, setStore] = useState<RoadmapStore | null>(null);
  const queryClient = useQueryClient();
  const { id } = props;
  const say = useRef(props.message);
  say.current = props.message;

  useEffect(() => {
    const made = new RoadmapStore(id, {
      message: (text) => say.current(text),
      tasksChanged: () => void queryClient.invalidateQueries({ queryKey: ["tasks"] }),
    });
    setStore(made);
    return () => made.close();
  }, [id, queryClient]);

  return store?.id === id ? <OpenRoadmap {...props} store={store} /> : null;
}

type Open = { menu: "roadmap" | "view" | "more" | "column"; at: DOMRect; column?: string };

function OpenRoadmap({
  store,
  id,
  list,
  onNew,
  onImport,
  onDeleted,
  message,
}: Props & { store: RoadmapStore }) {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const { doc, tasks, phase, name } = state;
  const ready = phase === "ready";
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const holder = useRef<HTMLDivElement>(null);
  const finder = useRef<HTMLInputElement>(null);
  const [timeline, setTimeline] = useState<RoadmapTimeline | null>(null);
  const [view, setView] = useState<TimelineView | null>(null);
  const [isPublic, setPublic] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [onLeft, setOnLeft] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const [history, setHistory] = useState<{ at: DOMRect; items: MenuItem[] } | null>(null);
  const [help, setHelp] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState(0);
  const [, redraw] = useState(0);
  const wantText = useRef(false);
  const typingKey = useRef("");
  const say = useRef(message);
  say.current = message;

  const shown = useMemo(
    () => (isPublic ? publicRoadmap(doc, tasks) : doc),
    [isPublic, doc, tasks],
  );

  useEffect(() => {
    if (!ready) return;
    let made: RoadmapTimeline | null = null;
    made = createRoadmapTimeline(
      holder.current!,
      {
        change: (next) => store.change(next, typingKey.current),
        select: (ids) => {
          setSelected(ids);
          if (ids.length && made) setOnLeft(made.selectionOnRight());
        },
        view: (next) =>
          setView((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next)),
        writeText: () => {
          wantText.current = true;
          redraw((n) => n + 1);
        },
        openColumn: (column, at) => setOpen({ menu: "column", column, at }),
        undo: store.undo,
        redo: store.redo,
        save: () => void store.save(),
        message: (text) => say.current(text),
        newId,
      },
      { viewKey: `dms-roadmap-view:${id}${isPublic ? ":public" : ""}`, readOnly: isPublic },
    );
    // Browser tests read block positions from here; the page itself is a drawing.
    if (import.meta.env.DEV) Object.assign(holder.current!, { timeline: made });
    setTimeline(made);
    setSelected([]);
    return () => {
      made?.destroy();
      setTimeline(null);
    };
  }, [ready, isPublic, id, store]);

  useEffect(() => {
    timeline?.setDoc(shown, isPublic ? [] : tasks);
  }, [timeline, shown, tasks, isPublic]);
  useEffect(() => {
    if (timeline) setMatches(timeline.find(query));
  }, [timeline, query, shown]);

  const edit = useCallback<RoadmapEdit>(
    (change, key = "") => {
      typingKey.current = key;
      timeline?.commit(typeof change === "function" ? change(store.get().doc) : change);
      typingKey.current = "";
    },
    [timeline, store],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if ((e.target as Element).closest?.(".modal, .search-overlay")) return;
      const key = e.key.toLowerCase();
      const typing = (e.target as Element).closest?.("input, textarea, select");
      const action =
        key === "f" ? () => finder.current?.select()
        : key === "s" ? () => void store.save()
        : typing || isPublic ? undefined
        : key === "z" ? (e.shiftKey ? store.redo : store.undo)
        : key === "y" ? store.redo
        : undefined;
      if (!action) return;
      e.preventDefault();
      action();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, isPublic]);

  if (phase === "missing" || phase === "failed") {
    return (
      <div className="roadmap-empty">
        <p>
          {phase === "missing"
            ? "This roadmap was deleted or does not exist."
            : `Could not open this roadmap: ${state.error}`}
        </p>
        <div className="roadmap-empty-actions">
          {phase === "failed" && (
            <button type="button" className="btn" onClick={() => void store.load()}>
              Try again
            </button>
          )}
          <button type="button" className="btn secondary" onClick={onDeleted}>
            Open another roadmap
          </button>
        </div>
      </div>
    );
  }

  const attempt = (what: string, run: () => Promise<unknown>) => () =>
    void run().catch((err: Error) => message(`${what}: ${err.message}`));
  const refreshList = () => queryClient.invalidateQueries({ queryKey: queryKeys.roadmaps });
  const openMenu = (menu: Open["menu"]) => (e: MouseEvent<HTMLElement>) => {
    const at = e.currentTarget.getBoundingClientRect();
    setOpen((was) => (was?.menu === menu ? null : { menu, at }));
  };

  async function rename() {
    const next = window.prompt("Roadmap name", name)?.trim();
    if (!next || next === name) return;
    await store.rename(next.slice(0, 200));
    await refreshList();
  }
  async function duplicate() {
    const copy = await createRoadmap(`${name.slice(0, 190)} (copy)`, doc);
    await refreshList();
    navigate(`/roadmap/${copy.id}`);
  }
  async function remove() {
    if (!window.confirm(`Delete “${name}”? You can restore it later.`)) return;
    if (state.save !== "conflict") await store.save();
    await api.roadmaps.update(id, { deleted: true });
    await refreshList();
    onDeleted();
  }
  async function showVersions(at: DOMRect) {
    await store.save();
    const versions = await api.roadmaps.versions(id);
    const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    setHistory({
      at,
      items: [
        { heading: versions.length ? "Go back to" : "No older versions yet" },
        ...versions.map((v) => ({
          label: when.format(new Date(v.createdAt)),
          detail: v.source === "agent" ? "by an agent" : undefined,
          run: attempt("Could not open that version", async () => {
            const old = await api.roadmaps.version(id, v.id);
            timeline?.commit(dropMissingLinks(old.doc));
            message("Older version restored. Undo brings the newer one back.");
          }),
        })),
      ],
    });
  }
  const file = (name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "roadmap").slice(0, 80);
  const saveJson = (suffix: string, value: typeof doc) =>
    download(`${file}${suffix}.json`, JSON.stringify({ name, doc: value }, null, 2), "application/json");

  const roadmapItems: MenuItem[] = [
    ...list.map((r) => ({
      label: r.id === id ? name : r.name,
      current: r.id === id,
      run: () => navigate(`/roadmap/${r.id}`),
    })),
    "line",
    { label: "New roadmap", run: onNew },
    { label: "Open a file", run: onImport },
    { label: "Deleted roadmaps", run: () => navigate("/roadmap/deleted") },
  ];
  const viewItems: MenuItem[] = [
    { label: "Everything", run: () => timeline?.fitAll() },
    ...SCALES.map(([label, px]) => ({ label, run: () => timeline?.zoom(px) })),
    "line",
    { label: "All columns on screen", checked: view?.fitWidth ?? false, run: () => timeline?.toggleFitWidth() },
    { label: "Wider columns", run: () => timeline?.widenBy(1.25) },
    { label: "Narrower columns", run: () => timeline?.widenBy(0.8) },
    { heading: "Columns" },
    ...shown.columns.map((c) => ({
      label: c.title || "Untitled",
      checked: !view?.hiddenColumns.includes(c.id),
      run: () => timeline?.toggleColumn(c.id),
    })),
    ...(isPublic
      ? []
      : [{
          label: "Add a column",
          run: () => edit((d) => ({ columns: [...d.columns, { id: newId(), title: "New column", width: 320 }] })),
        }]),
    ...(shown.stages.length
      ? [
          { heading: "Stages" },
          ...shown.stages.map((s) => ({
            label: s.title || "Untitled",
            checked: !view?.hiddenStages.includes(s.id),
            run: () => timeline?.toggleStage(s.id),
          })),
        ]
      : []),
  ];
  const moreItems: MenuItem[] = [
    { label: "Rename", run: attempt("Could not rename it", rename) },
    { label: "Duplicate", run: attempt("Could not duplicate it", duplicate) },
    { label: "Older versions", run: attempt("Could not list versions", () => showVersions(open!.at)) },
    "line",
    { label: "Download", detail: "JSON", run: () => saveJson("", doc) },
    { label: "Download public version", detail: "JSON", run: () => saveJson("-public", publicRoadmap(doc, tasks)) },
    {
      label: "Download as table",
      detail: "CSV",
      run: () =>
        download(`${file}.csv`, `\ufeff${roadmapCsv(doc, new Map(tasks.map((t) => [t.id, t])))}`, "text/csv"),
    },
    "line",
    { label: "How to use this", run: () => setHelp(true) },
    { label: "Delete roadmap", danger: true, run: attempt("Could not delete it", remove) },
  ];

  const block = selected.length === 1 ? shown.blocks.find((b) => b.id === selected[0]) : undefined;
  const hidden = view ? view.hiddenColumns.length + view.hiddenStages.length : 0;

  return (
    <>
      <div className="roadmap-bar" role="toolbar" aria-label="Roadmap">
        <button
          type="button"
          className="roadmap-name"
          aria-haspopup="dialog"
          title="Switch roadmap"
          onClick={openMenu("roadmap")}
        >
          <span>{name || "Roadmap"}</span>
          <i aria-hidden>▾</i>
        </button>
        <span className={`roadmap-saved is-${state.save}`} role="status" title={state.error || SAVE_LABEL[state.save]}>
          <span>{ready ? SAVE_LABEL[state.save] : ""}</span>
        </span>
        <span className="roadmap-space" />
        {isPublic ? (
          <button type="button" className="btn" onClick={() => setPublic(false)}>
            Back to editing
          </button>
        ) : (
          <>
            <button type="button" className="btn ghost" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!state.canUndo} onClick={store.undo}>
              ↶
            </button>
            <button type="button" className="btn ghost" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!state.canRedo} onClick={store.redo}>
              ↷
            </button>
            <button type="button" className="btn" disabled={!timeline} onClick={() => timeline?.add()}>
              Add
            </button>
          </>
        )}
        <button type="button" className="btn ghost" title="Zoom out (−)" aria-label="Zoom out" onClick={() => timeline?.zoomBy(1 / 1.4)}>
          −
        </button>
        <button type="button" className="btn ghost" title="Zoom in (+)" aria-label="Zoom in" onClick={() => timeline?.zoomBy(1.4)}>
          +
        </button>
        <button type="button" className="btn secondary" aria-haspopup="dialog" onClick={openMenu("view")}>
          View{hidden > 0 && <small> {hidden} hidden</small>}
        </button>
        <span className="roadmap-find">
          <input
            ref={finder}
            className="input"
            type="search"
            placeholder="Find"
            aria-label="Find in this roadmap"
            title="Find (Ctrl+F)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                timeline?.findNext(e.shiftKey);
              } else if (e.key === "Escape") {
                e.stopPropagation();
                setQuery("");
                timeline?.focus();
              }
            }}
          />
          {query.trim() && <small aria-live="polite">{matches}</small>}
        </span>
        {!isPublic && (
          <button type="button" className="btn secondary roadmap-public" onClick={() => setPublic(true)}>
            Public view
          </button>
        )}
        <button type="button" className="btn ghost" aria-label="More" title="More" aria-haspopup="dialog" onClick={openMenu("more")}>
          ⋯
        </button>
      </div>

      {isPublic && (
        <p className="roadmap-note">
          This is what is left without private columns, private blocks and notes. Nothing is published.
        </p>
      )}
      {state.save === "failed" && (
        <p className="roadmap-note is-bad" role="alert">
          Not saved: {state.error}
        </p>
      )}
      {state.save === "conflict" && (
        <div className="roadmap-note is-bad" role="alert">
          <span>The same thing was also changed somewhere else, so your last edits are not saved.</span>
          <button
            type="button"
            className="btn secondary"
            onClick={attempt("Could not save a copy", async () => {
              const copy = await store.keepMine();
              await refreshList();
              navigate(`/roadmap/${copy}`);
            })}
          >
            Save mine as a new roadmap
          </button>
          <button type="button" className="btn secondary" onClick={store.useTheirs}>
            Use the other version
          </button>
        </div>
      )}

      <div className="roadmap-body">
        <div ref={holder} className="roadmap-timeline" />
        {!ready && <div className="roadmap-empty">Loading…</div>}
        {ready && timeline && !shown.blocks.length && (
          <p className="roadmap-start">
            {isPublic ? "Everything here is private." : "Double-click a column to add the first block."}
          </p>
        )}
        {timeline && !isPublic && selected.length > 0 && (
          <RoadmapPanel
            doc={doc}
            tasks={tasks}
            selected={selected}
            timeline={timeline}
            edit={edit}
            setTask={(t) => store.setTask(t)}
            message={message}
            wantText={wantText}
            newId={newId}
            onLeft={onLeft}
          />
        )}
        {isPublic && block && <PublicBlock block={block} onLeft={onLeft} />}
      </div>

      {open?.menu === "column" && (
        <RoadmapColumnEditor
          key={open.column}
          id={open.column!}
          at={open.at}
          doc={doc}
          edit={edit}
          newId={newId}
          hide={() => timeline?.toggleColumn(open.column!)}
          onClose={() => setOpen(null)}
        />
      )}
      {open && open.menu !== "column" && (
        <RoadmapMenu
          at={open.at}
          label={open.menu === "roadmap" ? "Roadmaps" : open.menu === "view" ? "View" : "More"}
          items={
            open.menu === "roadmap" ? roadmapItems
            : open.menu === "view" ? viewItems
            : [
                ...(isPublic ? [] : [{ label: "Public view", run: () => setPublic(true) }]),
                ...moreItems,
              ]
          }
          onClose={() => setOpen(null)}
        />
      )}
      {history && (
        <RoadmapMenu at={history.at} label="Older versions" items={history.items} onClose={() => setHistory(null)} />
      )}
      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <div
            className="modal roadmap-help"
            role="dialog"
            aria-modal="true"
            aria-label="How to use this"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === "Escape" && setHelp(false)}
          >
            <h3>How to use this</h3>
            <dl>
              {HOW_TO.map(([term, text]) => (
                <div key={term}>
                  <dt>{term}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
            <div className="modal-actions">
              <button type="button" className="btn" autoFocus onClick={() => setHelp(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
