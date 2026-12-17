import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { isFuturePlan, type Project } from "@dms/shared";
import AreaSwitcher from "../components/AreaSwitcher";
import { api } from "../api/client";
import { useActiveContext } from "../hooks/useContexts";

/**
 * Future Plans — long-term goals with no date. Stored as `planned` projects
 * without start/target dates (see `isFuturePlan`), so tasks, notes and MCP
 * work on them unchanged. Starting one makes it an active project.
 */
export default function FuturePlansPage() {
  const { contextIdParam } = useActiveContext();
  const [plans, setPlans] = useState<Project[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await api.projects.list(
        contextIdParam ? { contextId: contextIdParam } : undefined,
      );
      setPlans(rows.filter(isFuturePlan));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, [contextIdParam]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await api.projects.create({
        name: name.trim(),
        status: "planned",
        contextId: contextIdParam ?? null,
      });
      setName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    }
  }

  async function startPlan(id: string) {
    try {
      await api.projects.update(id, { status: "active" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Future Plans</h1>
          <p>
            Long-term goals with no date yet. Start one or give it a date to
            move it into Projects.
          </p>
        </div>
        <AreaSwitcher />
      </div>

      <form className="quick-add" onSubmit={(e) => void onCreate(e)}>
        <input
          className="input"
          placeholder="Someday I want to…"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn" type="submit" disabled={!name.trim()}>
          Add
        </button>
      </form>
      {error && <p className="settings-field-error">{error}</p>}

      <div className="entity-list">
        {plans.length === 0 ? (
          <div className="empty">No future plans yet.</div>
        ) : (
          plans.map((p) => (
            <div key={p.id} className="entity-row">
              <div>
                <Link to={`/projects/${p.id}`}>
                  <strong>{p.name}</strong>
                </Link>
                {p.description && (
                  <div className="entity-meta">{p.description}</div>
                )}
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => void startPlan(p.id)}
              >
                Start
              </button>
            </div>
          ))
        )}
      </div>
    </>
  );
}
