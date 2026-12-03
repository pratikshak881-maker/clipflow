import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";

interface Memory {
  id: string;
  content: string;
  createdAt: string;
}

interface CreatorMemoryProps {
  onSessionExpired: () => void;
}

export default function CreatorMemory({ onSessionExpired }: CreatorMemoryProps) {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  const call = useCallback(
    async (path: string, init?: RequestInit) => {
      const response = await fetch(`${API}/api/v1/memory${path}`, {
        credentials: "include",
        ...init,
      });
      if (response.status === 401) {
        onSessionExpired();
        throw new Error("Your session has expired. Please sign in again.");
      }
      const data = (await response.json()) as {
        success: boolean;
        memories?: Memory[];
        error?: { message?: string };
      };
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Creator memory request failed.");
      }
      return data;
    },
    [onSessionExpired]
  );

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      call(query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "")
        .then((data) => {
          if (active) {
            setMemories(data.memories ?? []);
            setError("");
          }
        })
        .catch((loadError: unknown) => {
          if (active) {
            setError(loadError instanceof Error ? loadError.message : "Unable to load memory.");
          }
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [call, query]);

  async function add(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!draft.trim()) return;
    try {
      await call("", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: draft }),
      });
      setDraft("");
      setQuery("");
      setMemories((await call("")).memories ?? []);
    } catch (addError) {
      setError(addError instanceof Error ? addError.message : "Unable to save note.");
    }
  }

  async function remove(id: string): Promise<void> {
    try {
      await call(`/${encodeURIComponent(id)}`, { method: "DELETE" });
      setMemories((current) => current.filter((memory) => memory.id !== id));
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Unable to delete note.");
    }
  }

  return (
    <section className="preferences-card" aria-labelledby="memory-heading">
      <div className="section-heading">
        <h2 id="memory-heading">Creator memory</h2>
        <span>Searchable notes</span>
      </div>
      <p className="editor-muted">
        Keep notes about your style, recurring topics and brand rules, and search them later.
      </p>
      <form className="preferences-form" onSubmit={(event) => void add(event)}>
        <label className="guidance-field">
          New note
          <textarea
            maxLength={1000}
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <button type="submit" className="editor-button editor-button-primary">
          Save note
        </button>
      </form>
      <label>
        Search notes
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <ul aria-label="Memory notes">
        {memories.map((memory) => (
          <li key={memory.id}>
            {memory.content}{" "}
            <button
              type="button"
              className="editor-button editor-button-danger"
              onClick={() => void remove(memory.id)}
              aria-label={`Delete note: ${memory.content.slice(0, 30)}`}
            >
              Delete
            </button>
          </li>
        ))}
        {memories.length === 0 && <li className="editor-muted">No notes found.</li>}
      </ul>
    </section>
  );
}
