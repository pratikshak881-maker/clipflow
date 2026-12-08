import { useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";
import { formatTime } from "./formatTime";

export interface SearchHit {
  assetId: string;
  filename: string;
  start: number;
  end: number;
  text: string;
  score: number;
  source?: "transcript" | "visual";
}

interface CreativeToolsProps {
  projectId: string;
  canEdit: boolean;
  onSessionExpired: () => void;
  onUseSegment: (hit: SearchHit) => void;
  onScriptVideoCreated: (assetId: string) => void;
}

const STYLES = [
  { id: "midnight", name: "Midnight" },
  { id: "ocean", name: "Ocean" },
  { id: "ember", name: "Ember" },
  { id: "paper", name: "Paper" },
];

const VOICES = ["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];

export default function CreativeTools({
  projectId,
  canEdit,
  onSessionExpired,
  onUseSegment,
  onScriptVideoCreated,
}: CreativeToolsProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [script, setScript] = useState("");
  const [style, setStyle] = useState("midnight");
  const [generating, setGenerating] = useState(false);
  const [generateVisuals, setGenerateVisuals] = useState(false);
  const [narrate, setNarrate] = useState(false);
  const [voice, setVoice] = useState("alloy");
  const [error, setError] = useState("");
  const base = `${API}/api/v1/projects/${encodeURIComponent(projectId)}`;

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${base}${path}`, { credentials: "include", ...init });
    if (response.status === 401) {
      onSessionExpired();
      throw new Error("Your session has expired. Please sign in again.");
    }
    const data = (await response.json()) as {
      success: boolean;
      error?: { message?: string };
      message?: string;
    } & T;
    if (!response.ok || !data.success) {
      throw new Error(data.error?.message ?? data.message ?? "Request failed.");
    }
    return data;
  }

  async function search(event: FormEvent): Promise<void> {
    event.preventDefault();
    setSearching(true);
    setError("");
    try {
      const data = await call<{ hits: SearchHit[] }>(`/search?q=${encodeURIComponent(query.trim())}`);
      setHits(data.hits);
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : "Search failed.");
    } finally {
      setSearching(false);
    }
  }

  async function generate(event: FormEvent): Promise<void> {
    event.preventDefault();
    setGenerating(true);
    setError("");
    try {
      const data = await call<{ asset: { id: string } }>("/script-to-video", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          script,
          style,
          generation: { generateVisuals, narrate, voice },
        }),
      });
      setScript("");
      onScriptVideoCreated(data.asset.id);
    } catch (generateError) {
      setError(generateError instanceof Error ? generateError.message : "Could not create the video.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <section className="creative-tools" aria-label="Search and script to video">
      <form className="creative-form" onSubmit={(event) => void search(event)}>
        <label htmlFor="transcript-search">Search words and visuals</label>
        <div className="creative-row">
          <input
            id="transcript-search"
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="e.g. pricing, how to edit"
          />
          <button type="submit" className="editor-button" disabled={query.trim().length < 2 || searching}>
            {searching ? "Searching..." : "Search"}
          </button>
        </div>
      </form>
      {hits && hits.length === 0 && (
        <p className="editor-muted">
          No matches. Generate subtitles or index visual content first.
        </p>
      )}
      {hits && hits.length > 0 && (
        <ul className="search-hits">
          {hits.map((hit) => (
            <li key={`${hit.assetId}-${hit.start}`}>
              <div>
                <strong title={hit.filename}>{hit.filename}</strong>
                {hit.source && <span>{hit.source}</span>}
                <span>
                  {formatTime(hit.start)} – {formatTime(hit.end)}
                </span>
                <p>{hit.text}</p>
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="editor-button"
                  onClick={() => onUseSegment(hit)}
                  aria-label={`Add clip from ${hit.filename} at ${formatTime(hit.start)}`}
                >
                  Add clip
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit && (
        <form className="creative-form" onSubmit={(event) => void generate(event)}>
          <label htmlFor="script-video">Script to video</label>
          <textarea
            id="script-video"
            value={script}
            rows={4}
            maxLength={4000}
            onChange={(event) => setScript(event.target.value)}
            placeholder="Paste a script. Paragraphs become title-card scenes."
          />
          <div className="creative-options">
            <select
              aria-label="Scene style"
              value={style}
              onChange={(event) => setStyle(event.target.value)}
            >
              {STYLES.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="editor-button"
              disabled={script.trim().length < 3 || generating}
            >
              {generating ? "Rendering scenes..." : "Create video"}
            </button>
          </div>
          <div className="creative-row">
            <label className="editor-checkbox">
              <input
                type="checkbox"
                checked={generateVisuals}
                onChange={(event) => setGenerateVisuals(event.target.checked)}
              />
              Generate AI visuals
            </label>
            <label className="editor-checkbox">
              <input
                type="checkbox"
                checked={narrate}
                onChange={(event) => setNarrate(event.target.checked)}
              />
              Add AI narration
            </label>
            <select
              aria-label="Narration voice"
              value={voice}
              disabled={!narrate}
              onChange={(event) => setVoice(event.target.value)}
            >
              {VOICES.map((option) => (
                <option key={option} value={option}>
                  {option[0]?.toUpperCase()}{option.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <p className="editor-muted">
            AI visuals and narration use the configured media provider and may incur usage costs.
          </p>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
