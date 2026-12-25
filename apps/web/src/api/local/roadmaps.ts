import {
  CreateRoadmapInputSchema,
  ROADMAP_MAX_SIZE,
  SaveRoadmapInputSchema,
  UpdateRoadmapInputSchema,
  emptyRoadmap,
  sameRoadmap,
  type RoadmapDetail,
  type RoadmapDoc,
  type RoadmapSummary,
  type RoadmapTask,
} from "@dms/shared";
import { LocalHttpError, badRequest, notFound } from "./error";
import { deleteRow, getAll, getById, putRow } from "./idb";
import type { TaskRow } from "./helpers";
import { newId, nowIso } from "./ids";

/** Roadmaps for guests, kept in this browser. Mirrors apps/api/src/services/roadmaps.ts. */

type RoadmapRow = RoadmapSummary & { doc: RoadmapDoc };
type VersionRow = {
  id: string;
  roadmapId: string;
  version: number;
  doc: RoadmapDoc;
  source: string;
  createdAt: string;
};

const KEEP_VERSIONS = 60;
const VERSION_GAP_MS = 10 * 60_000;

function summary({ doc: _doc, ...rest }: RoadmapRow): RoadmapSummary {
  return rest;
}

async function linkedTasks(doc: RoadmapDoc): Promise<RoadmapTask[]> {
  const ids = new Set(doc.blocks.map((b) => b.taskId));
  return (await getAll<TaskRow>("tasks"))
    .filter((t) => ids.has(t.id) && !t.deletedAt)
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status as RoadmapTask["status"],
      earliestStart: (t.earliestStart as string | null | undefined) ?? null,
      dueAt: (t.dueAt as string | null | undefined) ?? null,
      projectId: (t.projectId as string | null | undefined) ?? null,
    }));
}

async function row(id: string, allowDeleted = false): Promise<RoadmapRow> {
  const found = await getById<RoadmapRow>("roadmaps", id);
  if (!found || (found.deletedAt && !allowDeleted)) return notFound("Roadmap not found");
  return found;
}

async function versions(roadmapId: string): Promise<VersionRow[]> {
  return (await getAll<VersionRow>("roadmapVersions"))
    .filter((v) => v.roadmapId === roadmapId)
    .sort((a, b) => b.version - a.version);
}

async function keepVersion(live: RoadmapRow): Promise<void> {
  const kept = await versions(live.id);
  const last = kept[0];
  if (last && Date.parse(live.updatedAt) - Date.parse(last.createdAt) < VERSION_GAP_MS) return;
  await putRow("roadmapVersions", {
    id: newId("rver"),
    roadmapId: live.id,
    version: live.version,
    doc: live.doc,
    source: "app",
    createdAt: live.updatedAt,
  });
  for (const old of kept.slice(KEEP_VERSIONS - 1)) await deleteRow("roadmapVersions", old.id);
}

async function save(id: string, body: unknown) {
  const parsed = SaveRoadmapInputSchema.safeParse(body);
  if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? "Invalid roadmap");
  const { base, doc, taskDates } = parsed.data;
  const live = await row(id);
  if (live.version !== base) {
    throw new LocalHttpError("This roadmap was changed somewhere else", 409, {
      version: live.version,
      doc: live.doc,
    });
  }
  let next = live;
  if (!sameRoadmap(live.doc, doc)) {
    if (JSON.stringify(doc).length > ROADMAP_MAX_SIZE) {
      throw new LocalHttpError("This roadmap is too large to save", 413);
    }
    await keepVersion(live);
    next = { ...live, doc, version: live.version + 1, updatedAt: nowIso() };
    await putRow("roadmaps", next);
  }
  const linked = new Set(doc.blocks.map((b) => b.taskId));
  for (const { taskId, earliestStart, dueAt } of taskDates ?? []) {
    const task = linked.has(taskId) ? await getById<TaskRow>("tasks", taskId) : undefined;
    if (task) await putRow("tasks", { ...task, earliestStart, dueAt, updatedAt: nowIso() });
  }
  return {
    ok: true,
    version: next.version,
    updatedAt: next.updatedAt,
    tasks: await linkedTasks(doc),
  };
}

/** Handles /api/roadmaps requests; `parts` is the path after it. */
export async function handleRoadmaps(
  method: string,
  parts: string[],
  search: URLSearchParams,
  body: unknown,
): Promise<unknown> {
  const [id, sub, versionId] = parts;
  if (!id) {
    if (method === "GET") {
      const deleted = search.get("deleted") === "1";
      return (await getAll<RoadmapRow>("roadmaps"))
        .filter((r) => Boolean(r.deletedAt) === deleted)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(summary);
    }
    if (method === "POST") {
      const parsed = CreateRoadmapInputSchema.safeParse(body);
      if (!parsed.success) return badRequest(parsed.error.issues[0]?.message ?? "Invalid roadmap");
      const now = nowIso();
      const created: RoadmapRow = {
        id: newId("roadmap"),
        name: parsed.data.name,
        version: 1,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        doc: parsed.data.doc ?? emptyRoadmap(() => newId("c")),
      };
      await putRow("roadmaps", created);
      return { ...created, tasks: await linkedTasks(created.doc) } satisfies RoadmapDetail;
    }
  }
  if (id && !sub) {
    if (method === "GET") {
      const live = await row(id);
      return { ...live, tasks: await linkedTasks(live.doc) } satisfies RoadmapDetail;
    }
    // One save at a time, also between tabs, so none can slip in after the version check.
    if (method === "PUT") {
      const run = () => save(id, body);
      return navigator.locks ? navigator.locks.request("dms-roadmap-save", run) : run();
    }
    if (method === "PATCH" || method === "DELETE") {
      const parsed = UpdateRoadmapInputSchema.safeParse(
        method === "DELETE" ? { deleted: true } : body,
      );
      if (!parsed.success) return badRequest("Invalid change");
      const { name, deleted } = parsed.data;
      const live = await row(id, true);
      const next = {
        ...live,
        name: name ?? live.name,
        deletedAt: deleted === undefined ? live.deletedAt : deleted ? nowIso() : null,
      };
      await putRow("roadmaps", next);
      return summary(next);
    }
  }
  if (id && sub === "versions" && method === "GET") {
    await row(id);
    const list = await versions(id);
    if (!versionId) return list.map(({ doc: _doc, roadmapId: _id, ...v }) => v);
    const found = list.find((v) => v.id === versionId);
    return found ? { doc: found.doc } : notFound("Version not found");
  }
  return notFound();
}
