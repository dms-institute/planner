import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { importRoadmap, type RoadmapDoc, type RoadmapSummary } from "@dms/shared";
import { api } from "../api/client";
import RoadmapEditor from "../components/roadmap/RoadmapEditor";
import { createRoadmap } from "../components/roadmap/store";
import { queryKeys } from "../lib/query";
import "../styles/roadmap.css";

const LAST_KEY = "dms-roadmap-last";

function lastOpened(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

function Deleted({
  list,
  restore,
}: {
  list: RoadmapSummary[];
  restore: (id: string) => Promise<void>;
}) {
  if (!list.length) return null;
  return (
    <section className="roadmap-deleted">
      <h2>Deleted roadmaps</h2>
      <ul>
        {list.map((r) => (
          <li key={r.id}>
            <span>{r.name}</span>
            <button type="button" className="btn secondary" onClick={() => void restore(r.id)}>
              Restore
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** `/roadmap` opens the last roadmap, `/roadmap/deleted` lists the deleted ones. */
export default function RoadmapPage() {
  const params = useParams();
  const onDeletedList = params.id === "deleted";
  const id = onDeletedList ? undefined : params.id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<{ text: string } | null>(null);
  const message = (text: string) => setNotice({ text });

  const roadmaps = useQuery({
    queryKey: queryKeys.roadmaps,
    queryFn: () => api.roadmaps.list(),
  });
  const deleted = useQuery({
    queryKey: [...queryKeys.roadmaps, "deleted"],
    queryFn: () => api.roadmaps.list({ deleted: true }),
    enabled: !id,
  });
  const list = roadmaps.data;

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (id) {
      try {
        localStorage.setItem(LAST_KEY, id);
      } catch {
        /* the newest roadmap opens instead */
      }
    } else if (!onDeletedList && list?.length) {
      const last = lastOpened();
      const target = list.find((r) => r.id === last) ?? list[0]!;
      navigate(`/roadmap/${target.id}`, { replace: true });
    }
  }, [id, onDeletedList, list, navigate]);

  async function make(name: string, doc?: RoadmapDoc) {
    try {
      const made = await createRoadmap(name, doc);
      await queryClient.invalidateQueries({ queryKey: queryKeys.roadmaps });
      navigate(`/roadmap/${made.id}`);
    } catch (err) {
      message(`Could not make the roadmap: ${(err as Error).message}`);
    }
  }
  function startNew() {
    const name = window.prompt("Name of the new roadmap", "Roadmap")?.trim();
    if (name) void make(name.slice(0, 200));
  }
  async function openFile(chosen: File) {
    let name: string;
    let doc: RoadmapDoc;
    try {
      const raw = JSON.parse(await chosen.text()) as { name?: unknown } | null;
      doc = importRoadmap(raw);
      const title = typeof raw?.name === "string" ? raw.name.trim() : "";
      name = (title || chosen.name.replace(/\.json$/i, "") || "Roadmap").slice(0, 200);
    } catch (err) {
      return message(`Could not open ${chosen.name}: ${(err as Error).message}`);
    }
    await make(name, doc);
  }
  async function restore(roadmapId: string) {
    try {
      await api.roadmaps.update(roadmapId, { deleted: false });
      await queryClient.invalidateQueries({ queryKey: queryKeys.roadmaps });
      navigate(`/roadmap/${roadmapId}`);
    } catch (err) {
      message(`Could not restore it: ${(err as Error).message}`);
    }
  }

  const nothing = list?.length === 0;
  return (
    <div className="roadmap">
      {id ? (
        <RoadmapEditor
          key={id}
          id={id}
          list={list ?? []}
          onNew={startNew}
          onImport={() => file.current?.click()}
          onDeleted={() => navigate("/roadmap", { replace: true })}
          message={message}
        />
      ) : onDeletedList ? (
        <div className="roadmap-empty">
          {deleted.data?.length === 0 && <p>No deleted roadmaps.</p>}
          {deleted.isError && <p>Could not load them: {deleted.error.message}</p>}
          <Deleted list={deleted.data ?? []} restore={restore} />
          <button type="button" className="btn secondary" onClick={() => navigate("/roadmap")}>
            Back
          </button>
        </div>
      ) : roadmaps.isError ? (
        <div className="roadmap-empty">
          <p>Could not load your roadmaps: {roadmaps.error.message}</p>
          <button type="button" className="btn" onClick={() => void roadmaps.refetch()}>
            Try again
          </button>
        </div>
      ) : nothing ? (
        <div className="roadmap-empty">
          <h1>Roadmap</h1>
          <p>
            Plan months or years at a glance. Time runs down, and projects that happen at the same
            time sit side by side.
          </p>
          <div className="roadmap-empty-actions">
            <button type="button" className="btn" onClick={startNew}>
              New roadmap
            </button>
            <button type="button" className="btn secondary" onClick={() => file.current?.click()}>
              Open a file
            </button>
          </div>
          <Deleted list={deleted.data ?? []} restore={restore} />
        </div>
      ) : (
        <div className="roadmap-empty">Loading…</div>
      )}
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          e.target.value = "";
          if (chosen) void openFile(chosen);
        }}
      />
      {notice && (
        <div className="roadmap-toast" role="status">
          {notice.text}
        </div>
      )}
    </div>
  );
}
