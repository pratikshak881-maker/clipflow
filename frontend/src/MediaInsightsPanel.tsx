import { useEffect, useState } from "react";
import { API } from "./api";
import { formatTime } from "./formatTime";

interface Range {
  start: number;
  end: number;
}

interface Analysis {
  durationSeconds: number;
  silences: Range[];
  scenes: Range[];
}

interface Insights {
  fillerWordCount: number;
  chapters: (Range & { title: string })[];
  shortCandidates: (Range & { duration: number; score: number; reasons: string[]; text: string })[];
  retakes?: (Range & { text: string; repeatedAt: number })[];
}

interface MediaInsightsPanelProps {
  projectId: string;
  assetId: string;
  filename: string;
  onSessionExpired: () => void;
  onCreateShort?: (range: { start: number; duration: number }) => Promise<void>;
  onApplyStyle?: (style: StyleRecommendation) => Promise<void>;
  onApplyMemeTemplate?: (template: MemeTemplate) => Promise<void>;
}

export interface StyleRecommendation {
  effect: "none" | "cinematic" | "vivid" | "warm" | "cool" | "noir";
  brightness: number;
  contrast: number;
  saturation: number;
  fadeSeconds: number;
  summary: string;
}

export interface MemeTemplate {
  id: string;
  name: string;
  description: string;
  primaryText: string;
  secondaryText: string;
  score: number;
}

async function getJson(
  url: string,
  onSessionExpired: () => void
): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await fetch(`${API}${url}`, { credentials: "include" });
  if (response.status === 401) {
    onSessionExpired();
    throw new Error("Your session has expired. Please sign in again.");
  }
  const data = (await response.json()) as Record<string, unknown>;
  return { status: response.status, data };
}

export default function MediaInsightsPanel({
  projectId,
  assetId,
  filename,
  onSessionExpired,
  onCreateShort,
  onApplyStyle,
  onApplyMemeTemplate,
}: MediaInsightsPanelProps) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [insights, setInsights] = useState<Insights | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [platform, setPlatform] = useState("shorts");
  const [creatingAll, setCreatingAll] = useState(false);
  const [indexingVisuals, setIndexingVisuals] = useState(false);
  const [visualStatus, setVisualStatus] = useState("");
  const [style, setStyle] = useState<StyleRecommendation | null>(null);
  const [templates, setTemplates] = useState<MemeTemplate[]>([]);
  const [analyzingStyle, setAnalyzingStyle] = useState(false);

  useEffect(() => {
    let active = true;
    const base = `/api/v1/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}`;
    async function load() {
      try {
        const analysisResult = await getJson(`${base}/analysis`, onSessionExpired);
        if (analysisResult.status !== 200) {
          const message = (analysisResult.data.error as { message?: string } | undefined)?.message;
          throw new Error(message || "Media analysis failed.");
        }
        const insightsResult = await getJson(
          `${base}/insights?platform=${encodeURIComponent(platform)}`,
          onSessionExpired
        );
        if (!active) return;
        setAnalysis(analysisResult.data.analysis as Analysis);
        // A missing transcript is expected until subtitles are generated.
        setInsights(insightsResult.status === 200 ? (insightsResult.data.insights as Insights) : null);
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Media analysis failed.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [projectId, assetId, onSessionExpired, platform]);

  async function createAll(): Promise<void> {
    if (!insights || !onCreateShort) return;
    setCreatingAll(true);
    try {
      for (const short of insights.shortCandidates) {
        await onCreateShort({ start: short.start, duration: short.duration });
      }
    } finally {
      setCreatingAll(false);
    }
  }

  async function indexVisuals(): Promise<void> {
    setIndexingVisuals(true);
    setError("");
    setVisualStatus("");
    try {
      const base = `/api/v1/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}`;
      const response = await fetch(`${API}${base}/visual-index`, {
        method: "POST",
        credentials: "include",
      });
      if (response.status === 401) {
        onSessionExpired();
        throw new Error("Your session has expired. Please sign in again.");
      }
      const data = (await response.json()) as {
        success: boolean;
        segments?: unknown[];
        error?: { message?: string };
      };
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Visual indexing failed.");
      }
      setVisualStatus(`Indexed ${data.segments?.length ?? 0} visual scene(s).`);
    } catch (indexError) {
      setError(indexError instanceof Error ? indexError.message : "Visual indexing failed.");
    } finally {
      setIndexingVisuals(false);
    }
  }

  async function analyzeStyle(): Promise<void> {
    setAnalyzingStyle(true);
    setError("");
    const base = `/api/v1/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}`;
    try {
      const response = await fetch(`${API}${base}/style-reference`, {
        method: "POST",
        credentials: "include",
      });
      const data = (await response.json()) as {
        success: boolean;
        reference?: { style: StyleRecommendation };
        error?: { message?: string };
      };
      if (!response.ok || !data.success || !data.reference) {
        throw new Error(data.error?.message || "Style analysis failed.");
      }
      setStyle(data.reference.style);
    } catch (styleError) {
      setError(styleError instanceof Error ? styleError.message : "Style analysis failed.");
    } finally {
      setAnalyzingStyle(false);
    }
  }

  async function findTemplates(): Promise<void> {
    setError("");
    const base = `/api/v1/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}`;
    try {
      const response = await fetch(`${API}${base}/meme-templates`, {
        credentials: "include",
      });
      const data = (await response.json()) as {
        success: boolean;
        templates?: MemeTemplate[];
        error?: { message?: string };
      };
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Template matching failed.");
      }
      setTemplates(data.templates ?? []);
    } catch (templateError) {
      setError(templateError instanceof Error ? templateError.message : "Template matching failed.");
    }
  }

  return (
    <section className="media-insights" aria-label={`Insights for ${filename}`}>
      <h3>Insights: {filename}</h3>
      <button
        type="button"
        className="editor-button"
        disabled={indexingVisuals}
        onClick={() => void indexVisuals()}
      >
        {indexingVisuals ? "Indexing visual content..." : "Index visual content"}
      </button>
      {visualStatus && <p className="editor-muted">{visualStatus}</p>}
      <button
        type="button"
        className="editor-button"
        disabled={analyzingStyle}
        onClick={() => void analyzeStyle()}
      >
        {analyzingStyle ? "Analyzing style..." : "Analyze reference style"}
      </button>
      {style && (
        <div className="style-reference-result">
          <p>{style.summary}</p>
          <span>
            {style.effect}, brightness {style.brightness}, contrast {style.contrast},
            saturation {style.saturation}
          </span>
          {onApplyStyle && (
            <button
              type="button"
              className="editor-button"
              onClick={() => void onApplyStyle(style)}
            >
              Apply style to video clips
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className="editor-button"
        onClick={() => void findTemplates()}
      >
        Match meme templates
      </button>
      {templates.length > 0 && (
        <ol aria-label="Meme template matches">
          {templates.slice(0, 3).map((template) => (
            <li key={template.id}>
              <strong>{template.name}</strong> ({Math.round(template.score * 100)}%)
              <p>{template.description}</p>
              {onApplyMemeTemplate && (
                <button
                  type="button"
                  className="editor-button"
                  onClick={() => void onApplyMemeTemplate(template)}
                >
                  Apply {template.name}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {loading && <p className="editor-muted">Analyzing media...</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {analysis && (
        <>
          <p>
            Duration {formatTime(analysis.durationSeconds)} · {analysis.silences.length} silent
            range(s) · {analysis.scenes.length} scene(s)
          </p>
          {analysis.silences.length > 0 && (
            <ul aria-label="Silent ranges">
              {analysis.silences.map((range) => (
                <li key={`s${range.start}`}>
                  {formatTime(range.start)}–{formatTime(range.end)}
                </li>
              ))}
            </ul>
          )}
          {!insights && (
            <p className="editor-muted">
              Generate subtitles to unlock chapters, filler detection and Shorts suggestions.
            </p>
          )}
        </>
      )}
      {insights && (
        <>
          <p>{insights.fillerWordCount} filler word(s) detected</p>
          {insights.chapters.length > 0 && (
            <ol aria-label="Chapters">
              {insights.chapters.map((chapter) => (
                <li key={`c${chapter.start}`}>
                  {formatTime(chapter.start)} {chapter.title}
                </li>
              ))}
            </ol>
          )}
          {insights.retakes && insights.retakes.length > 0 && (
            <ul aria-label="Retakes">
              {insights.retakes.map((retake) => (
                <li key={`r${retake.start}`}>
                  {formatTime(retake.start)}–{formatTime(retake.end)} repeated at{" "}
                  {formatTime(retake.repeatedAt)}: {retake.text}
                </li>
              ))}
            </ul>
          )}
          <label>
            Platform{" "}
            <select value={platform} onChange={(event) => setPlatform(event.target.value)}>
              <option value="shorts">YouTube Shorts (≤60s)</option>
              <option value="tiktok">TikTok (≤60s)</option>
              <option value="reels">Instagram Reels (≤90s)</option>
            </select>
          </label>
          <p className="editor-muted">
            Shorts use face-aware 9:16 framing when AI media generation is configured;
            otherwise they use centered framing.
          </p>
          {onCreateShort && insights.shortCandidates.length > 1 && (
            <button
              type="button"
              className="editor-button"
              disabled={creatingAll}
              onClick={() => void createAll()}
            >
              Create all {insights.shortCandidates.length} Shorts
            </button>
          )}
          {insights.shortCandidates.length > 0 && (
            <ol aria-label="Shorts suggestions">
              {insights.shortCandidates.map((short) => (
                <li key={`h${short.start}`}>
                  {formatTime(short.start)}–{formatTime(short.end)} ({Math.round(short.duration)}s,
                  score {Math.round(short.score)}): {short.text}{" "}
                  {onCreateShort && (
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() =>
                        void onCreateShort({ start: short.start, duration: short.duration })
                      }
                    >
                      Create 9:16 Short
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
