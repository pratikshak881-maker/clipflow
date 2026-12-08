import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";
import { formatTime } from "./formatTime";

interface Comment {
  id: string;
  content: string;
  timelineSeconds: number | null;
  authorName: string;
  createdAt: string;
}

interface ProjectCommentsProps {
  projectId: string;
  onSessionExpired: () => void;
  pollMs?: number;
}

export default function ProjectComments({
  projectId,
  onSessionExpired,
  pollMs = 8000,
}: ProjectCommentsProps) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [draft, setDraft] = useState("");
  const [seconds, setSeconds] = useState("");
  const [error, setError] = useState("");
  const base = `${API}/api/v1/projects/${encodeURIComponent(projectId)}/comments`;

  const call = useCallback(
    async (path: string, init?: RequestInit) => {
      const response = await fetch(`${base}${path}`, { credentials: "include", ...init });
      if (response.status === 401) {
        onSessionExpired();
        throw new Error("Your session has expired. Please sign in again.");
      }
      const data = (await response.json()) as {
        success: boolean;
        comments?: Comment[];
        error?: { message?: string };
      };
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Comment request failed.");
      }
      return data;
    },
    [base, onSessionExpired]
  );

  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.visibilityState === "hidden") return;
      try {
        const data = await call("");
        if (active) {
          setComments(data.comments ?? []);
          setError("");
        }
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load comments.");
        }
      }
    }
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = typeof EventSource === "undefined"
      ? window.setInterval(() => void refresh(), pollMs)
      : undefined;
    return () => {
      active = false;
      window.clearTimeout(first);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [call, pollMs]);

  useEffect(() => {
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail;
      if (detail?.projectId !== projectId) return;
      void call("").then((data) => setComments(data.comments ?? []));
    };
    window.addEventListener("clipflow:comments-changed", refresh);
    return () => window.removeEventListener("clipflow:comments-changed", refresh);
  }, [call, projectId]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!draft.trim()) return;
    const timelineSeconds = seconds.trim() === "" ? undefined : Number(seconds);
    if (timelineSeconds !== undefined && (!Number.isFinite(timelineSeconds) || timelineSeconds < 0)) {
      setError("Timestamp must be a non-negative number of seconds.");
      return;
    }
    try {
      await call("", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: draft, timelineSeconds }),
      });
      setDraft("");
      setSeconds("");
      setComments((await call("")).comments ?? []);
      setError("");
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to post comment.");
    }
  }

  async function remove(id: string): Promise<void> {
    try {
      await call(`/${encodeURIComponent(id)}`, { method: "DELETE" });
      setComments((current) => current.filter((comment) => comment.id !== id));
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Unable to delete comment.");
    }
  }

  return (
    <section className="project-comments" aria-labelledby="comments-heading">
      <div className="section-heading">
        <h3 id="comments-heading">Comments</h3>
        <span>Updates automatically</span>
      </div>
      <form className="comment-form" noValidate onSubmit={(event) => void submit(event)}>
        <label>
          Comment
          <textarea
            rows={2}
            maxLength={2000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <label>
          At second (optional)
          <input
            type="number"
            min="0"
            step="0.1"
            value={seconds}
            onChange={(event) => setSeconds(event.target.value)}
          />
        </label>
        <button type="submit" className="editor-button">
          Post comment
        </button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      <ul aria-label="Project comments">
        {comments.map((comment) => (
          <li key={comment.id}>
            <strong>{comment.authorName}</strong>
            {comment.timelineSeconds !== null && <> @ {formatTime(comment.timelineSeconds)}</>}
            <span className="editor-muted"> · {new Date(comment.createdAt).toLocaleString()}</span>
            <p>{comment.content}</p>
            <button
              type="button"
              className="editor-button editor-button-danger"
              onClick={() => void remove(comment.id)}
              aria-label={`Delete comment by ${comment.authorName}`}
            >
              Delete
            </button>
          </li>
        ))}
        {comments.length === 0 && <li className="editor-muted">No comments yet.</li>}
      </ul>
    </section>
  );
}
