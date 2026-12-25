import { Hono, type Context } from "hono";
import type { z } from "zod";
import {
  CreateRoadmapInputSchema,
  SaveRoadmapInputSchema,
  UpdateRoadmapInputSchema,
} from "@dms/shared";
import {
  RoadmapError,
  createRoadmap,
  getRoadmap,
  getRoadmapVersion,
  listRoadmapVersions,
  listRoadmaps,
  saveRoadmap,
  updateRoadmap,
} from "../services/roadmaps.js";

export const roadmapsRoute = new Hono();

roadmapsRoute.onError((err, c) => {
  if (err instanceof RoadmapError) return c.json({ error: err.message, code: err.code }, err.status);
  throw err;
});

async function read<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.output<S>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new RoadmapError(issue ? `${issue.path.join(".")} ${issue.message}`.trim() : "Invalid request", 400);
}

roadmapsRoute.get("/", (c) =>
  c.json(listRoadmaps(c.get("user").id, c.req.query("deleted") === "1")),
);

roadmapsRoute.post("/", async (c) => {
  const { name, doc } = await read(c, CreateRoadmapInputSchema);
  return c.json(createRoadmap(c.get("user").id, name, doc), 201);
});

roadmapsRoute.get("/:id", (c) => c.json(getRoadmap(c.get("user").id, c.req.param("id"))));

roadmapsRoute.put("/:id", async (c) => {
  const { base, doc, taskDates } = await read(c, SaveRoadmapInputSchema);
  const saved = saveRoadmap(c.get("user").id, c.req.param("id"), base, doc, taskDates);
  if (saved.ok) return c.json(saved);
  return c.json(
    { error: "This roadmap was changed somewhere else", version: saved.version, doc: saved.doc },
    409,
  );
});

roadmapsRoute.patch("/:id", async (c) =>
  c.json(updateRoadmap(c.get("user").id, c.req.param("id"), await read(c, UpdateRoadmapInputSchema))),
);

/** Keeps the roadmap so it can be restored with PATCH { deleted: false }. */
roadmapsRoute.delete("/:id", (c) =>
  c.json(updateRoadmap(c.get("user").id, c.req.param("id"), { deleted: true })),
);

roadmapsRoute.get("/:id/versions", (c) =>
  c.json(listRoadmapVersions(c.get("user").id, c.req.param("id"))),
);

roadmapsRoute.get("/:id/versions/:versionId", (c) =>
  c.json({ doc: getRoadmapVersion(c.get("user").id, c.req.param("id"), c.req.param("versionId")) }),
);
