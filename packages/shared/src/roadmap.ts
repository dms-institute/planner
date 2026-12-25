import { z } from "zod";

/**
 * Roadmaps: time runs down the page, parallel projects are columns, and each
 * block covers the dates it takes.
 *
 * `start` and `end` are whole hours since 1970-01-01 00:00 on the reader's own
 * calendar (no time zone), and `end` is not included. A block for 1 to 3 March
 * runs from 1 March 00:00 to 4 March 00:00.
 */

/** The first column. Its blocks are the steps that other blocks can move with. */
export const STEPS_COLUMN = "steps";
export const DAY_HOURS = 24;
/** Largest saved roadmap, in characters of JSON. */
export const ROADMAP_MAX_SIZE = 4_000_000;

export const ROADMAP_COLORS = [
  "blue",
  "gray",
  "heading",
  "green",
  "yellow",
  "red",
] as const;
export const RoadmapColorSchema = z.enum(ROADMAP_COLORS);
export type RoadmapColor = z.infer<typeof RoadmapColorSchema>;

export const RoadmapStatusSchema = z.enum(["doing", "done", "stuck"]);
export type RoadmapStatus = z.infer<typeof RoadmapStatusSchema>;

const IdSchema = z.string().regex(/^[\w-]{1,60}$/);
/** 1 January 1900 to 1 January 2300. */
const HourSchema = z.number().int().min(-613_608).max(2_892_720);
const FlagSchema = z.literal(true).optional();

export const RoadmapColumnSchema = z.object({
  id: IdSchema,
  title: z.string().max(200),
  width: z.number().min(40).max(2000),
  /** Left out of the public version, with everything in it. */
  private: FlagSchema,
  /** Planner project that tasks made in this column belong to. */
  projectId: IdSchema.optional(),
});
export type RoadmapColumn = z.infer<typeof RoadmapColumnSchema>;

export const RoadmapStageSchema = z.object({
  id: IdSchema,
  title: z.string().max(200),
});
export type RoadmapStage = z.infer<typeof RoadmapStageSchema>;

export const RoadmapBlockSchema = z.object({
  id: IdSchema,
  column: IdSchema,
  start: HourSchema,
  end: HourSchema,
  /** The first line is the title. */
  text: z.string().max(20_000),
  /** Stage a step belongs to (steps only). */
  stage: IdSchema.optional(),
  /** Step this block moves with. */
  step: IdSchema.optional(),
  color: RoadmapColorSchema.optional(),
  status: RoadmapStatusSchema.optional(),
  note: z.string().max(20_000).optional(),
  private: FlagSchema,
  /** Planner task this block stands for. Its status comes from the task. */
  taskId: IdSchema.optional(),
});
export type RoadmapBlock = z.infer<typeof RoadmapBlockSchema>;

export const RoadmapDocSchema = z
  .object({
    columns: z.array(RoadmapColumnSchema).max(100),
    stages: z.array(RoadmapStageSchema).max(100),
    blocks: z.array(RoadmapBlockSchema).max(5000),
  })
  .superRefine((doc, ctx) => {
    const issue = (message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    for (const list of [doc.columns, doc.stages, doc.blocks]) {
      if (new Set(list.map((x) => x.id)).size !== list.length) {
        issue("Two parts of the roadmap have the same id");
      }
    }
    const columns = new Set(doc.columns.map((c) => c.id));
    for (const b of doc.blocks) {
      if (b.end <= b.start) issue(`Block ${b.id} must end after it starts`);
      if (!columns.has(b.column)) issue(`Block ${b.id} is in a missing column`);
    }
  });
export type RoadmapDoc = z.infer<typeof RoadmapDocSchema>;

/** What a roadmap needs to know about a linked task. */
export type RoadmapTask = {
  id: string;
  title: string;
  status: "todo" | "in_progress" | "waiting" | "completed" | "cancelled";
  earliestStart: string | null;
  dueAt: string | null;
  projectId: string | null;
};

export type RoadmapSummary = {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type RoadmapDetail = RoadmapSummary & {
  doc: RoadmapDoc;
  tasks: RoadmapTask[];
};

export type RoadmapVersion = {
  id: string;
  version: number;
  source: string;
  createdAt: string;
};

export const CreateRoadmapInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  doc: RoadmapDocSchema.optional(),
});
export type CreateRoadmapInput = z.infer<typeof CreateRoadmapInputSchema>;

export const UpdateRoadmapInputSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  deleted: z.boolean().optional(),
});
export type UpdateRoadmapInput = z.infer<typeof UpdateRoadmapInputSchema>;

export const RoadmapTaskDatesSchema = z.object({
  taskId: IdSchema,
  earliestStart: z.string().datetime(),
  dueAt: z.string().datetime(),
});
export type RoadmapTaskDates = z.infer<typeof RoadmapTaskDatesSchema>;

export const SaveRoadmapInputSchema = z.object({
  /** Version these edits started from. A different live version is a conflict (409). */
  base: z.number().int().min(1),
  doc: RoadmapDocSchema,
  /** New dates for linked tasks whose blocks moved, in the user's time zone. */
  taskDates: z.array(RoadmapTaskDatesSchema).max(5000).optional(),
});
export type SaveRoadmapInput = z.infer<typeof SaveRoadmapInputSchema>;

/* ---------- dates ---------- */

export function hourToIsoDay(hour: number): string {
  return new Date(hour * 3_600_000).toISOString().slice(0, 10);
}

/** Hour at which a YYYY-MM-DD day begins, or null if it is not a real day. */
export function isoDayToHour(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const hour = Date.parse(`${day}T00:00:00Z`) / 3_600_000;
  return Number.isFinite(hour) && hourToIsoDay(hour) === day ? hour : null;
}

/** The same calendar time as an instant in this device's time zone. */
export function hourToLocalIso(hour: number, minutes = 0): string {
  const d = new Date(hour * 3_600_000 + minutes * 60_000);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
  ).toISOString();
}

/** Calendar hour of an instant in this device's time zone. */
export function localIsoToHour(iso: string): number {
  const d = new Date(iso);
  return Math.floor(
    Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()) /
      3_600_000,
  );
}

/** A task starts when its block does and is due in the block's last minute. */
export function blockTaskDates(b: Pick<RoadmapBlock, "start" | "end">): {
  earliestStart: string;
  dueAt: string;
} {
  return {
    earliestStart: hourToLocalIso(b.start),
    dueAt: hourToLocalIso(b.end, -1),
  };
}

/** Task date changes to save along with the roadmap: only blocks that moved. */
export function movedTaskDates(
  before: RoadmapDoc,
  after: RoadmapDoc,
): RoadmapTaskDates[] {
  const old = new Map(before.blocks.map((b) => [b.id, b]));
  const out = new Map<string, RoadmapTaskDates>();
  for (const b of after.blocks) {
    const was = old.get(b.id);
    if (!b.taskId || !was || was.taskId !== b.taskId) continue;
    if (was.start === b.start && was.end === b.end) continue;
    out.set(b.taskId, { taskId: b.taskId, ...blockTaskDates(b) });
  }
  return [...out.values()];
}

/* ---------- reading ---------- */

export function roadmapBlockTitle(b: Pick<RoadmapBlock, "text">): string {
  return b.text.split("\n")[0]!.trim();
}

/** Ids of blocks left out of the public version. */
export function privateRoadmapBlocks(doc: RoadmapDoc): Set<string> {
  const columns = new Set(doc.columns.filter((c) => c.private).map((c) => c.id));
  const own = new Set(
    doc.blocks.filter((b) => b.private || columns.has(b.column)).map((b) => b.id),
  );
  return new Set(
    doc.blocks
      .filter((b) => own.has(b.id) || (b.step && own.has(b.step)))
      .map((b) => b.id),
  );
}

/**
 * Only what may be shown to others: no private columns or blocks, no blocks of
 * private steps, no stages used only by those, no notes, and no Planner ids.
 * Linked blocks keep the status their task has now.
 */
export function publicRoadmap(doc: RoadmapDoc, tasks: RoadmapTask[] = []): RoadmapDoc {
  const hidden = privateRoadmapBlocks(doc);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const blocks = doc.blocks
    .filter((b) => !hidden.has(b.id))
    .map((b) => {
      const status = roadmapBlockStatus(b, b.taskId ? byId.get(b.taskId) : undefined);
      const { note: _note, taskId: _taskId, status: _status, ...rest } = b;
      return status ? { ...rest, status } : rest;
    });
  const used = new Set(blocks.map((b) => b.stage));
  return {
    columns: doc.columns
      .filter((c) => !c.private)
      .map(({ projectId: _projectId, ...c }) => c),
    stages: doc.stages.filter((s) => used.has(s.id)),
    blocks,
  };
}

export function emptyRoadmap(newId: () => string): RoadmapDoc {
  return {
    columns: [
      { id: STEPS_COLUMN, title: "Steps", width: 260 },
      { id: newId(), title: "Project 1", width: 320 },
    ],
    stages: [],
    blocks: [],
  };
}

const TASK_STATUS: Record<RoadmapTask["status"], RoadmapStatus | undefined> = {
  todo: undefined,
  in_progress: "doing",
  waiting: "stuck",
  completed: "done",
  cancelled: undefined,
};

/** A linked block takes its status from the task. */
export function roadmapBlockStatus(
  b: RoadmapBlock,
  task?: Pick<RoadmapTask, "status">,
): RoadmapStatus | undefined {
  return task ? TASK_STATUS[task.status] : b.status;
}

const STATUS_NAME: Record<RoadmapStatus, string> = {
  doing: "In progress",
  done: "Done",
  stuck: "Stuck",
};

/** Status wording for people. Linked blocks always have one, so the link shows. */
export function roadmapStatusLabel(
  b: RoadmapBlock,
  task?: Pick<RoadmapTask, "status">,
): string {
  if (task?.status === "cancelled") return "Cancelled";
  if (task?.status === "waiting") return "Waiting";
  const status = roadmapBlockStatus(b, task);
  return status ? STATUS_NAME[status] : task ? "To do" : "";
}

export function roadmapCsv(
  doc: RoadmapDoc,
  tasks: Map<string, RoadmapTask> = new Map(),
): string {
  const columns = new Map(doc.columns.map((c) => [c.id, c.title]));
  const stages = new Map(doc.stages.map((s) => [s.id, s.title]));
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  const hidden = privateRoadmapBlocks(doc);
  const rows = [
    ["Project", "Stage", "Step", "Text", "Start", "Last day", "Status", "Note", "Private"],
    ...[...doc.blocks]
      .sort((a, b) => a.start - b.start)
      .map((b) => {
        const step = b.column === STEPS_COLUMN ? b : b.step ? blocks.get(b.step) : undefined;
        return [
          columns.get(b.column) ?? "",
          (step?.stage && stages.get(step.stage)) || "",
          step ? roadmapBlockTitle(step) : "",
          b.text,
          hourToIsoDay(b.start),
          hourToIsoDay(b.end - 1),
          roadmapStatusLabel(b, b.taskId ? tasks.get(b.taskId) : undefined),
          b.note ?? "",
          hidden.has(b.id) ? "yes" : "",
        ];
      }),
  ];
  // A leading = + - @ would run as a formula when the file is opened.
  const cell = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

/* ---------- merging ---------- */

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([, x]) => x !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

export function sameRoadmap(a: unknown, b: unknown): boolean {
  return a === b || canonical(a) === canonical(b);
}

/**
 * Combines edits made here (`mine`) with edits made elsewhere (`theirs`), field
 * by field, given the version both started from. Null when both changed the same
 * thing, so nothing is ever overwritten silently.
 */
export function mergeRoadmaps(
  base: RoadmapDoc,
  mine: RoadmapDoc,
  theirs: RoadmapDoc,
): RoadmapDoc | null {
  let clash = false;

  function mergeOne<T extends { id: string }>(was: T | undefined, a: T, b: T): T {
    const out: Record<string, unknown> = {};
    const [w, m, t] = [was ?? {}, a, b] as Record<string, unknown>[];
    for (const key of new Set([...Object.keys(m!), ...Object.keys(t!)])) {
      let value = m![key];
      if (sameRoadmap(m![key], w![key])) value = t![key];
      else if (!sameRoadmap(t![key], w![key]) && !sameRoadmap(m![key], t![key])) clash = true;
      if (value !== undefined) out[key] = value;
    }
    return out as T;
  }

  function mergeList<T extends { id: string }>(was: T[], a: T[], b: T[]): T[] {
    const byId = (list: T[]) => new Map(list.map((x) => [x.id, x]));
    const [w, m, t] = [byId(was), byId(a), byId(b)];
    const reordered = !sameRoadmap(a.map((x) => x.id), was.map((x) => x.id));
    const order = reordered ? [...a, ...b] : [...b, ...a];
    const out: T[] = [];
    for (const id of new Set(order.map((x) => x.id))) {
      const [old, here, there] = [w.get(id), m.get(id), t.get(id)];
      if (here && there) out.push(mergeOne(old, here, there));
      else if (!old) out.push((here ?? there)!);
      // Deleted on one side: fine unless the other side changed it.
      else if (!sameRoadmap(here ?? there, old)) clash = true;
    }
    return out;
  }

  const merged: RoadmapDoc = {
    columns: mergeList(base.columns, mine.columns, theirs.columns),
    stages: mergeList(base.stages, mine.stages, theirs.stages),
    blocks: mergeList(base.blocks, mine.blocks, theirs.blocks),
  };
  if (clash || !RoadmapDocSchema.safeParse(merged).success) return null;
  return dropMissingLinks(merged);
}

/** Clears links to steps and stages that no longer exist. */
export function dropMissingLinks(doc: RoadmapDoc): RoadmapDoc {
  const steps = new Set(
    doc.blocks.filter((b) => b.column === STEPS_COLUMN).map((b) => b.id),
  );
  const stages = new Set(doc.stages.map((s) => s.id));
  return {
    ...doc,
    blocks: doc.blocks.map((b) => {
      const step = b.step && !steps.has(b.step);
      const stage = b.stage && !stages.has(b.stage);
      if (!step && !stage) return b;
      const next = { ...b };
      if (step) delete next.step;
      if (stage) delete next.stage;
      return next;
    }),
  };
}

/* ---------- import ---------- */

const OLD_COLORS: Record<string, RoadmapColor> = {
  b: "blue",
  g: "gray",
  h: "heading",
  n: "green",
  y: "yellow",
  r: "red",
};

type OldTimeline = {
  lanes: { i: string; t?: string; w?: number; h?: unknown }[];
  groups?: { i: string; t?: string }[];
  items: {
    i: string;
    l: string;
    s: number;
    e: number;
    t?: string;
    g?: string;
    k?: string;
    f?: string;
    p?: string;
    n?: string;
    h?: unknown;
  }[];
};

/**
 * Reads an exported roadmap. Also accepts the short-key format
 * ({ lanes, groups, items }) of the timeline editor this module replaced.
 * Throws when the file is not a valid roadmap.
 */
export function importRoadmap(input: unknown): RoadmapDoc {
  let raw = input as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") throw new Error("This file is not a roadmap");
  for (const key of ["data", "line", "doc"]) {
    if (raw[key] && typeof raw[key] === "object") raw = raw[key] as Record<string, unknown>;
  }
  if (Array.isArray(raw.lanes) && Array.isArray(raw.items)) {
    const old = raw as unknown as OldTimeline;
    raw = {
      columns: old.lanes.map((l) => ({
        id: l.i,
        title: l.t ?? "",
        width: l.w ?? 320,
        private: l.h ? true : undefined,
      })),
      stages: (old.groups ?? []).map((g) => ({ id: g.i, title: g.t ?? "" })),
      blocks: old.items.map((x) => ({
        id: x.i,
        column: x.l,
        start: x.s,
        end: x.e,
        text: x.t ?? "",
        stage: x.g || undefined,
        step: x.k || undefined,
        color: x.f ? OLD_COLORS[x.f] : undefined,
        status: x.p || undefined,
        note: x.n || undefined,
        private: x.h ? true : undefined,
      })),
    };
  }
  const parsed = RoadmapDocSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "This file is not a roadmap");
  }
  return dropMissingLinks(parsed.data);
}

/* ---------- edits by agents ---------- */

const DayInputSchema = z
  .string()
  .refine((v) => isoDayToHour(v) !== null, "Dates must be YYYY-MM-DD");

/**
 * Edits by id. An entry without a known id is added; null clears a field;
 * `remove` deletes. `lastDay` is included in the block.
 */
export const EditRoadmapInputSchema = z.object({
  columns: z
    .array(
      z.object({
        id: IdSchema.optional(),
        title: z.string().max(200).optional(),
        private: z.boolean().optional(),
        projectId: IdSchema.nullable().optional(),
        remove: z.boolean().optional(),
      }),
    )
    .max(100)
    .optional(),
  stages: z
    .array(
      z.object({
        id: IdSchema.optional(),
        title: z.string().max(200).optional(),
        remove: z.boolean().optional(),
      }),
    )
    .max(100)
    .optional(),
  blocks: z
    .array(
      z.object({
        id: IdSchema.optional(),
        column: IdSchema.optional(),
        text: z.string().max(20_000).optional(),
        start: DayInputSchema.optional(),
        lastDay: DayInputSchema.optional(),
        stage: IdSchema.nullable().optional(),
        step: IdSchema.nullable().optional(),
        color: RoadmapColorSchema.nullable().optional(),
        status: RoadmapStatusSchema.nullable().optional(),
        note: z.string().max(20_000).nullable().optional(),
        private: z.boolean().optional(),
        taskId: IdSchema.nullable().optional(),
        remove: z.boolean().optional(),
      }),
    )
    .max(5000)
    .optional(),
});
export type EditRoadmapInput = z.infer<typeof EditRoadmapInputSchema>;

/** Applies agent edits. Throws a readable error when an edit does not make sense. */
export function editRoadmap(
  doc: RoadmapDoc,
  edit: EditRoadmapInput,
  newId: () => string,
): RoadmapDoc {
  function applyList<T extends { id: string }, E extends { id?: string; remove?: boolean }>(
    what: string,
    list: T[],
    edits: E[] | undefined,
    change: (old: T | undefined, id: string, e: E) => T,
  ): T[] {
    const out = new Map(list.map((x) => [x.id, x]));
    for (const e of edits ?? []) {
      if (e.remove) {
        if (!e.id || !out.delete(e.id)) throw new Error(`No ${what} with id ${e.id ?? "(missing)"}`);
        continue;
      }
      const id = e.id ?? newId();
      out.set(id, change(out.get(id), id, e));
    }
    return [...out.values()];
  }
  /** undefined keeps the old value, null clears it. */
  const pick = <V>(next: V | null | undefined, old: V | undefined): V | undefined =>
    next === undefined ? old : (next ?? undefined);
  const flag = (next: boolean | undefined, old: true | undefined): true | undefined =>
    next === undefined ? old : next || undefined;

  const columns = applyList("column", doc.columns, edit.columns, (old, id, e) => ({
    id,
    title: e.title ?? old?.title ?? "",
    width: old?.width ?? 320,
    private: flag(e.private, old?.private),
    projectId: pick(e.projectId, old?.projectId),
  }));
  const stages = applyList("stage", doc.stages, edit.stages, (old, id, e) => ({
    id,
    title: e.title ?? old?.title ?? "",
  }));
  const blocks = applyList("block", doc.blocks, edit.blocks, (old, id, e): RoadmapBlock => {
    const column = e.column ?? old?.column;
    const start = e.start ? isoDayToHour(e.start)! : old?.start;
    const end = e.lastDay ? isoDayToHour(e.lastDay)! + DAY_HOURS : old?.end;
    if (!column || start === undefined || end === undefined) {
      throw new Error("A new block needs column, start and lastDay");
    }
    if (end <= start) throw new Error(`Block ${id} must end after it starts`);
    return {
      id,
      column,
      start,
      end,
      text: e.text ?? old?.text ?? "",
      stage: pick(e.stage, old?.stage),
      step: pick(e.step, old?.step),
      color: pick(e.color, old?.color),
      status: pick(e.status, old?.status),
      note: pick(e.note, old?.note),
      private: flag(e.private, old?.private),
      taskId: pick(e.taskId, old?.taskId),
    };
  });

  const known = new Set(columns.map((c) => c.id));
  const next = RoadmapDocSchema.safeParse({
    columns,
    stages,
    // Removing a column removes what is in it.
    blocks: blocks.filter(
      (b) => known.has(b.column) || !doc.columns.some((c) => c.id === b.column),
    ),
  });
  if (!next.success) throw new Error(next.error.issues[0]?.message ?? "Invalid roadmap");
  return dropMissingLinks(next.data);
}

/** The roadmap with dates as days, for agents to read. */
export function describeRoadmap(doc: RoadmapDoc, tasks: RoadmapTask[] = []) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return {
    columns: doc.columns.map(({ width: _width, ...c }) => c),
    stages: doc.stages,
    blocks: [...doc.blocks]
      .sort((a, b) => a.start - b.start)
      .map(({ start, end, ...b }) => {
        const task = b.taskId ? byId.get(b.taskId) : undefined;
        return {
          ...b,
          start: hourToIsoDay(start),
          lastDay: hourToIsoDay(end - 1),
          ...(task && { status: roadmapBlockStatus({ ...b, start, end }, task), taskStatus: task.status }),
        };
      }),
  };
}
