import {
  mergeRoadmaps,
  movedTaskDates,
  sameRoadmap,
  type RoadmapDetail,
  type RoadmapDoc,
  type RoadmapTask,
} from "@dms/shared";
import { ApiError, api } from "../../api/client";

const UNDO_STEPS = 200;
/** Undo steps carried over when someone else's edits arrive. */
const UNDO_KEPT = 20;
const TYPING_GAP_MS = 1500;
const SAVE_DELAY_MS = 700;
const CHECK_EVERY_MS = 20_000;

export type SaveState = "saved" | "unsaved" | "saving" | "offline" | "failed" | "conflict";

export type RoadmapState = {
  phase: "loading" | "ready" | "missing" | "failed";
  name: string;
  doc: RoadmapDoc;
  tasks: RoadmapTask[];
  save: SaveState;
  /** Why loading or saving failed. */
  error: string;
  canUndo: boolean;
  canRedo: boolean;
};

type Draft = { version: number; base: RoadmapDoc; doc: RoadmapDoc };
type Saved = { version: number; doc: RoadmapDoc };

const EMPTY: RoadmapDoc = { columns: [], stages: [], blocks: [] };

/** Without links to tasks and projects that `known` does not have as well. */
export function dropNewLinks(doc: RoadmapDoc, known: RoadmapDoc = EMPTY): RoadmapDoc {
  const tasks = new Set(known.blocks.map((b) => b.taskId));
  const projects = new Set(known.columns.map((c) => c.projectId));
  return {
    ...doc,
    blocks: doc.blocks.map((b) =>
      b.taskId && !tasks.has(b.taskId) ? { ...b, taskId: undefined } : b,
    ),
    columns: doc.columns.map((c) =>
      c.projectId && !projects.has(c.projectId) ? { ...c, projectId: undefined } : c,
    ),
  };
}

const isMissingLink = (err: unknown) =>
  err instanceof ApiError && err.body.code === "foreign_reference";

/** Makes a roadmap; links to tasks or projects that are gone are left out. */
export async function createRoadmap(name: string, doc?: RoadmapDoc): Promise<RoadmapDetail> {
  try {
    return await api.roadmaps.create({ name, doc });
  } catch (err) {
    if (!doc || !isMissingLink(err)) throw err;
    return api.roadmaps.create({ name, doc: dropNewLinks(doc) });
  }
}

/**
 * One open roadmap: undo, automatic saving, and edits made elsewhere at the same
 * time. Unsaved edits also go to localStorage, so closing the tab or losing the
 * connection does not lose them.
 */
export class RoadmapStore {
  private listeners = new Set<() => void>();
  private state: RoadmapState = {
    phase: "loading",
    name: "",
    doc: EMPTY,
    tasks: [],
    save: "saved",
    error: "",
    canUndo: false,
    canRedo: false,
  };
  /** Last version known to be on the server. */
  private base: Saved = { version: 0, doc: EMPTY };
  private sent: RoadmapDoc | null = null;
  private conflict: Saved | null = null;
  private undone: RoadmapDoc[] = [];
  private done: RoadmapDoc[] = [];
  private typing = { key: "", at: 0 };
  private saving: Promise<void> | null = null;
  private timer = 0;
  private wait = 1000;
  private closed = false;
  private readonly stop = new AbortController();
  private readonly draftKey: string;

  constructor(
    readonly id: string,
    private readonly hooks: { message(text: string): void; tasksChanged(): void },
  ) {
    this.draftKey = `dms-roadmap-draft:${id}`;
    const { signal } = this.stop;
    const check = () => void this.check(true);
    window.addEventListener("focus", check, { signal });
    window.addEventListener("online", check, { signal });
    window.addEventListener("pagehide", () => this.keepDraft(), { signal });
    document.addEventListener(
      "visibilitychange",
      () => (document.hidden ? void this.save() : check()),
      { signal },
    );
    const every = window.setInterval(() => {
      if (!document.hidden) void this.check(false);
    }, CHECK_EVERY_MS);
    signal.addEventListener("abort", () => clearInterval(every));
    void this.load();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.state;

  private set(change: Partial<RoadmapState>) {
    this.state = {
      ...this.state,
      ...change,
      canUndo: this.done.length > 0,
      canRedo: this.undone.length > 0,
    };
    for (const fn of this.listeners) fn();
  }

  private get dirty() {
    return this.state.doc !== this.base.doc;
  }

  /* ---------- opening ---------- */
  load = async () => {
    this.set({ phase: "loading", error: "" });
    try {
      const got = await api.roadmaps.get(this.id);
      if (this.closed) return;
      this.base = { version: got.version, doc: got.doc };
      this.set({ phase: "ready", name: got.name, doc: got.doc, tasks: got.tasks });
      this.useDraft();
    } catch (err) {
      if (this.closed) return;
      const missing = err instanceof ApiError && err.status === 404;
      this.set({ phase: missing ? "missing" : "failed", error: (err as Error).message });
    }
  };

  /** Picks up edits that were not saved when this roadmap was last open here. */
  private useDraft() {
    let draft: Draft | null = null;
    try {
      draft = JSON.parse(localStorage.getItem(this.draftKey) ?? "null") as Draft | null;
    } catch {
      /* unreadable: ignore it */
    }
    if (!draft) return;
    const live = this.base;
    if (sameRoadmap(draft.doc, live.doc)) return this.dropDraft();
    if (draft.version === live.version) {
      this.set({ doc: draft.doc, save: "unsaved" });
      return this.schedule(0);
    }
    this.base = { version: draft.version, doc: draft.base };
    this.set({ doc: draft.doc, save: "unsaved" });
    this.take(live);
  }

  private keepDraft() {
    if (!this.dirty || this.state.phase !== "ready") return;
    const draft: Draft = { version: this.base.version, base: this.base.doc, doc: this.state.doc };
    try {
      localStorage.setItem(this.draftKey, JSON.stringify(draft));
    } catch {
      /* storage full or blocked: only the crash copy is lost */
    }
  }
  private dropDraft() {
    try {
      localStorage.removeItem(this.draftKey);
    } catch {
      /* nothing to remove */
    }
  }

  /* ---------- editing ---------- */
  /** `typingKey` joins keystrokes in the same field into one undo step. */
  change(doc: RoadmapDoc, typingKey = "") {
    const now = Date.now();
    const same =
      typingKey !== "" && typingKey === this.typing.key && now - this.typing.at < TYPING_GAP_MS;
    if (!same) this.done = [...this.done.slice(1 - UNDO_STEPS), this.state.doc];
    this.typing = { key: typingKey, at: now };
    this.undone = [];
    this.edited(doc);
  }
  undo = () => this.step(this.done, this.undone);
  redo = () => this.step(this.undone, this.done);
  private step(from: RoadmapDoc[], to: RoadmapDoc[]) {
    const doc = from.pop();
    if (!doc) return;
    to.push(this.state.doc);
    this.typing.key = "";
    this.edited(doc);
  }
  private edited(doc: RoadmapDoc) {
    this.set({ doc, ...(this.conflict ? {} : { save: "unsaved", error: "" }) });
    this.schedule();
  }

  async rename(name: string) {
    const { name: saved } = await api.roadmaps.update(this.id, { name });
    this.set({ name: saved });
  }

  /* ---------- saving ---------- */
  private schedule(delay = SAVE_DELAY_MS) {
    clearTimeout(this.timer);
    if (!this.conflict) this.timer = window.setTimeout(() => void this.save(), delay);
  }

  /** Saves now. True when nothing is left unsaved. */
  save = async (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.state.phase !== "ready" || this.conflict) return false;
    // More than one round when edits were made, or merged, while saving.
    for (let round = 0; round < 5 && this.dirty && !this.conflict; round++) {
      const before = this.base;
      this.saving ??= this.send().finally(() => (this.saving = null));
      await this.saving;
      if (this.base === before) return !this.dirty;
    }
    return !this.dirty;
  };

  private async send(): Promise<void> {
    const doc = this.state.doc;
    const { base } = this;
    if (sameRoadmap(doc, base.doc)) {
      this.base = { ...base, doc };
      this.dropDraft();
      return this.set({ save: "saved" });
    }
    this.sent = doc;
    this.keepDraft();
    this.set({ save: "saving" });
    const taskDates = movedTaskDates(base.doc, doc);
    try {
      const saved = await api.roadmaps.save(this.id, { base: base.version, doc, taskDates });
      this.base = { version: saved.version, doc };
      this.wait = 1000;
      if (taskDates.length) this.hooks.tasksChanged();
      if (this.dirty) this.keepDraft();
      else this.dropDraft();
      this.set({ tasks: saved.tasks, save: this.dirty ? "unsaved" : "saved", error: "" });
    } catch (err) {
      this.saveFailed(err);
    }
  }

  private saveFailed(err: unknown) {
    const error = (err as Error).message;
    const status = err instanceof ApiError ? err.status : 0;
    if (err instanceof ApiError && status === 409 && err.body.doc) {
      return this.take({ version: Number(err.body.version), doc: err.body.doc as RoadmapDoc });
    }
    const doc = dropNewLinks(this.state.doc, this.base.doc);
    if (isMissingLink(err) && !sameRoadmap(doc, this.state.doc)) {
      this.hooks.message("A linked task or project no longer exists, so that link was removed");
      this.set({ doc, save: "unsaved" });
      return this.schedule(0);
    }
    // Sending the same thing again would not help; the next edit tries again.
    if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
      return this.set({ save: "failed", error });
    }
    this.set({ save: "offline", error });
    if (!this.closed) this.schedule(this.wait);
    this.wait = Math.min(30_000, this.wait * 2);
  }

  /* ---------- edits made elsewhere ---------- */
  /** Looks for a newer version. A full check also refreshes the linked tasks. */
  private async check(full: boolean) {
    if (this.state.phase === "failed") return this.load();
    if (this.state.phase !== "ready" || this.saving || this.conflict) return;
    if (this.dirty) return void this.save();
    try {
      if (!full) {
        const found = (await api.roadmaps.list()).find((r) => r.id === this.id);
        if (found && found.version <= this.base.version && found.name === this.state.name) return;
      }
      const got = await api.roadmaps.get(this.id);
      if (this.closed || this.saving) return;
      if (got.version < this.base.version) return;
      if (got.name !== this.state.name) this.set({ name: got.name });
      if (got.version > this.base.version) this.take(got);
      if (!sameRoadmap(got.tasks, this.state.tasks)) this.set({ tasks: got.tasks });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && !this.closed) {
        this.set({ phase: "missing" });
      }
    }
  }

  /** Brings in a newer version, together with any edits not saved here yet. */
  private take(theirs: Saved) {
    const mine = this.state.doc;
    // The save did arrive earlier; only its answer was lost.
    if (this.sent && sameRoadmap(theirs.doc, this.sent)) {
      this.base = { version: theirs.version, doc: this.sent };
      this.set({ save: this.dirty ? "unsaved" : "saved" });
      if (this.dirty) this.schedule(0);
      else this.dropDraft();
      return;
    }
    const was = this.base.doc;
    const doc = this.dirty ? mergeRoadmaps(was, mine, theirs.doc) : theirs.doc;
    if (!doc) {
      this.conflict = theirs;
      this.keepDraft();
      return this.set({ save: "conflict" });
    }
    // Undo takes back edits made here only, so carry the others into its steps.
    const rebase = (steps: RoadmapDoc[]) => {
      const out: RoadmapDoc[] = [];
      for (const step of steps.slice(-UNDO_KEPT).reverse()) {
        const merged = mergeRoadmaps(was, step, theirs.doc);
        if (!merged) break;
        out.unshift(merged);
      }
      return out;
    };
    this.done = rebase(this.done);
    this.undone = rebase(this.undone);
    this.base = { version: theirs.version, doc: theirs.doc };
    this.set({ doc, save: this.dirty ? "unsaved" : "saved" });
    if (this.dirty) this.schedule(0);
    else this.dropDraft();
  }

  /** Ends a conflict with the version saved elsewhere. */
  useTheirs = () => {
    if (!this.conflict) return;
    const theirs = this.conflict;
    this.conflict = null;
    this.done = [];
    this.undone = [];
    this.base = theirs;
    this.dropDraft();
    this.set({ doc: theirs.doc, save: "saved", error: "" });
    void this.check(true);
  };

  /** Ends a conflict by saving the edits made here as a roadmap of their own. */
  keepMine = async (): Promise<string> => {
    const copy = await createRoadmap(`${this.state.name.slice(0, 180)} (my edits)`, this.state.doc);
    this.useTheirs();
    return copy.id;
  };

  /** Shows a task change made in the panel before the server is asked again. */
  setTask(task: RoadmapTask) {
    this.set({ tasks: [...this.state.tasks.filter((t) => t.id !== task.id), task] });
  }

  close() {
    this.closed = true;
    this.stop.abort();
    this.keepDraft();
    void this.save();
  }
}
