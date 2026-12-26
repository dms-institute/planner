import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { setUserId } from "../api/client";
import { enterCloudSession } from "../api/session";

/**
 * OAuth redirect landing page. The API has already set the HttpOnly session
 * cookie; ask who we are, remember cloud mode, then reload into the app.
 */
export default function AuthCallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const err = params.get("error");
    if (err) {
      setError(err === "state_mismatch" ? "Sign-in expired or was started in another tab. Please try again." : err);
      return;
    }
    let cancelled = false;
    fetch("/auth/me", { credentials: "include", cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json() as Promise<{ id: string }>;
      })
      .then((me) => {
        if (cancelled) return;
        enterCloudSession(me.id);
        setUserId(me.id);
        window.location.replace("/");
      })
      .catch(() => !cancelled && setError("Could not finish sign-in. Please try again."));
    return () => {
      cancelled = true;
    };
  }, [params]);

  if (error) {
    return (
      <div className="login-page">
        <div className="login-card">
          <h1>Sign-in failed</h1>
          <p className="hint">{error}</p>
          <button
            className="btn"
            type="button"
            onClick={() => navigate("/", { replace: true })}
          >
            Back to login
          </button>
        </div>
      </div>
    );
  }

  return <div className="login-page">Finishing Google sign-in…</div>;
}
