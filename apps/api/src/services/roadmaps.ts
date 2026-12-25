import { and, desc, eq, inArray } from "drizzle-orm";
import {
  ROADMAP_MAX_SIZE,
  emptyRoadmap,
  sameRoadmap,
  type RoadmapDetail,
  type RoadmapDoc,
  type RoadmapSummary,
  type RoadmapTask,
  type RoadmapTaskDates,
  type RoadmapVersion,
} from "@dms/shared";
import { db } from "../db/client.js";
import { roadmapVersions, roadmaps, tasks } from "../db/schema.js";
import { accessibleProjectIds } from "../lib/project-access.js";
import { findForeignReference } from "../middleware/ownership.js";
import { id, nowIso } from "../util.js";

/** Older versions kept per roadmap. */
const KEEP_VERSIONS = 60;
/** Saves by the same source closer together than this share one older version. */
const VERSION_GAP_MS = 10 * 60_000;

export type RoadmapSource = "app" | "agent";
type RoadmapRow = typeof roadmaps.$inferSelect;

export class RoadmapError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 413,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function newBlockId(): string {
  return id();
}

function chunks<T>(list: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function summary(row: RoadmapRow): RoadmapSummary {
  const { id: rowId, name, version, createdAt, updatedAt, deletedAt } = row;
  return { id: rowId, name, version, createdAt, updatedAt, deletedAt };
}

function links(doc: RoadmapDoc): { taskIds: Set<string>; projectIds: Set<string> } {
  return {
    taskIds: new Set(doc.blocks.flatMap((b) => (b.taskId ? [b.taskId] : []))),
    projectIds: new Set(doc.columns.flatMap((c) => (c.projectId ? [c.projectId] : []))),
  };
}

function encode(doc: RoadmapDoc): string {
  const data = JSON.stringify(doc);
  if (data.length > ROADMAP_MAX_SIZE) throw new RoadmapError("This roadmap is too large to save", 413);
  return data;
}

/** New links must point at the user's own (or shared) tasks and projects. */
function checkNewLinks(userId: string, before: RoadmapDoc | null, after: RoadmapDoc): void {
  const old = before ? links(before) : null;
  const now = links(after);
  const added = (next: Set<string>, was?: Set<string>) => [...next].filter((x) => !was?.has(x));
  const bad =
    chunks(added(now.taskIds, old?.taskIds)).some((ids) => findForeignReference(userId, { taskId: ids })) ||
    chunks(added(now.projectIds, old?.projectIds)).some((ids) => findForeignReference(userId, { projectId: ids }));
  if (bad) {
    throw new RoadmapError("A linked task or project was not found", 404, "foreign_reference");
  }
}

/** Linked tasks the user can still see. */
export function roadmapTasks(userId: string, doc: RoadmapDoc): RoadmapTask[] {
  const ids = [...links(doc).taskIds];
  if (!ids.length) return [];
  const shared = accessibleProjectIds(userId);
  return chunks(ids)
    .flatMap((part) => db.select().from(tasks).where(inArray(tasks.id, part)).all())
    .filter((t) => !t.deletedAt && (t.userId === userId || (t.projectId && shared.has(t.projectId))))
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status as RoadmapTask["status"],
      earliestStart: t.earliestStart,
      dueAt: t.dueAt,
      projectId: t.projectId,
    }));
}

export function listRoadmaps(userId: string, deleted = false): RoadmapSummary[] {
  return db
    .select()
    .from(roadmaps)
    .where(eq(roadmaps.userId, userId))
    .orderBy(desc(roadmaps.updatedAt))
    .all()
    .filter((r) => Boolean(r.deletedAt) === deleted)
    .map(summary);
}

function ownRow(userId: string, roadmapId: string): RoadmapRow {
  const row = db
    .select()
    .from(roadmaps)
    .where(and(eq(roadmaps.id, roadmapId), eq(roadmaps.userId, userId)))
    .get();
  if (!row) throw new RoadmapError("Roadmap not found", 404);
  return row;
}

function liveRow(userId: string, roadmapId: string): RoadmapRow {
  const row = ownRow(userId, roadmapId);
  if (row.deletedAt) throw new RoadmapError("This roadmap was deleted", 404);
  return row;
}

function detail(userId: string, row: RoadmapRow): RoadmapDetail {
  const doc = JSON.parse(row.data) as RoadmapDoc;
  return { ...summary(row), doc, tasks: roadmapTasks(userId, doc) };
}

export function getRoadmap(userId: string, roadmapId: string): RoadmapDetail {
  return detail(userId, liveRow(userId, roadmapId));
}

export function createRoadmap(
  userId: string,
  name: string,
  doc: RoadmapDoc = emptyRoadmap(newBlockId),
  source: RoadmapSource = "app",
): RoadmapDetail {
  checkNewLinks(userId, null, doc);
  const now = nowIso();
  const row: RoadmapRow = {
    id: id("roadmap"),
    userId,
    name,
    version: 1,
    data: encode(doc),
    source,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  db.insert(roadmaps).values(row).run();
  return detail(userId, row);
}

export function updateRoadmap(
  userId: string,
  roadmapId: string,
  change: { name?: string; deleted?: boolean },
): RoadmapSummary {
  const row = ownRow(userId, roadmapId);
  const next = {
    name: change.name ?? row.name,
    deletedAt: change.deleted === undefined ? row.deletedAt : change.deleted ? nowIso() : null,
  };
  db.update(roadmaps).set(next).where(eq(roadmaps.id, row.id)).run();
  return summary({ ...row, ...next });
}

/** Keeps the version being replaced, unless one was kept moments ago. */
function keepVersion(row: RoadmapRow, source: RoadmapSource): void {
  const last = db
    .select({ createdAt: roadmapVersions.createdAt })
    .from(roadmapVersions)
    .where(eq(roadmapVersions.roadmapId, row.id))
    .orderBy(desc(roadmapVersions.version))
    .get();
  const recent = last && Date.parse(row.updatedAt) - Date.parse(last.createdAt) < VERSION_GAP_MS;
  if (recent && row.source === source) return;
  db.insert(roadmapVersions)
    .values({
      id: id("rver"),
      roadmapId: row.id,
      version: row.version,
      data: row.data,
      source: row.source,
      createdAt: row.updatedAt,
    })
    .run();
  const old = db
    .select({ id: roadmapVersions.id })
    .from(roadmapVersions)
    .where(eq(roadmapVersions.roadmapId, row.id))
    .orderBy(desc(roadmapVersions.version))
    .all()
    .slice(KEEP_VERSIONS)
    .map((v) => v.id);
  if (old.length) db.delete(roadmapVersions).where(inArray(roadmapVersions.id, old)).run();
}

export type SaveResult =
  | { ok: true; version: number; updatedAt: string; tasks: RoadmapTask[] }
  | { ok: false; version: number; doc: RoadmapDoc };

/** Saves only when `base` is still the live version, so no edit is overwritten unseen. */
export function saveRoadmap(
  userId: string,
  roadmapId: string,
  base: number,
  doc: RoadmapDoc,
  taskDates: RoadmapTaskDates[] = [],
  source: RoadmapSource = "app",
): SaveResult {
  return db.transaction(() => {
    const row = liveRow(userId, roadmapId);
    const live = JSON.parse(row.data) as RoadmapDoc;
    if (row.version !== base) return { ok: false, version: row.version, doc: live };
    checkNewLinks(userId, live, doc);

    let { version, updatedAt } = row;
    if (!sameRoadmap(live, doc)) {
      const data = encode(doc);
      keepVersion(row, source);
      version += 1;
      updatedAt = nowIso();
      db.update(roadmaps)
        .set({ data, version, source, updatedAt })
        .where(eq(roadmaps.id, row.id))
        .run();
    }
    const linked = links(doc).taskIds;
    for (const t of taskDates) {
      if (!linked.has(t.taskId)) continue;
      db.update(tasks)
        .set({ earliestStart: t.earliestStart, dueAt: t.dueAt, updatedAt: nowIso() })
        .where(and(eq(tasks.id, t.taskId), eq(tasks.userId, userId)))
        .run();
    }
    return { ok: true, version, updatedAt, tasks: roadmapTasks(userId, doc) };
  });
}

export function listRoadmapVersions(userId: string, roadmapId: string): RoadmapVersion[] {
  liveRow(userId, roadmapId);
  return db
    .select({
      id: roadmapVersions.id,
      version: roadmapVersions.version,
      source: roadmapVersions.source,
      createdAt: roadmapVersions.createdAt,
    })
    .from(roadmapVersions)
    .where(eq(roadmapVersions.roadmapId, roadmapId))
    .orderBy(desc(roadmapVersions.version))
    .all();
}

export function getRoadmapVersion(userId: string, roadmapId: string, versionId: string): RoadmapDoc {
  liveRow(userId, roadmapId);
  const row = db
    .select()
    .from(roadmapVersions)
    .where(and(eq(roadmapVersions.id, versionId), eq(roadmapVersions.roadmapId, roadmapId)))
    .get();
  if (!row) throw new RoadmapError("Version not found", 404);
  return JSON.parse(row.data) as RoadmapDoc;
}
