import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";

interface CreatorPreferenceValues {
  aspectRatio: "16:9" | "9:16" | "1:1";
  brandColor: string;
  captionFontSize: number;
  captionFontColor: string;
  captionBackgroundColor: string;
  editingGuidance: string;
  learnFromEdits: boolean;
}

interface LearnedPreference {
  key: string;
  value: string | number;
  evidenceCount: number;
  confidence: number;
}

interface ApiResponse {
  success: boolean;
  preferences?: CreatorPreferenceValues;
  error?: { message?: string };
}

const defaults: CreatorPreferenceValues = {
  aspectRatio: "16:9",
  brandColor: "#777cff",
  captionFontSize: 48,
  captionFontColor: "#ffffff",
  captionBackgroundColor: "#000000",
  editingGuidance: "",
  learnFromEdits: false,
};

interface CreatorPreferencesProps {
  onSessionExpired: () => void;
}

export default function CreatorPreferences({
  onSessionExpired,
}: CreatorPreferencesProps) {
  const [values, setValues] = useState(defaults);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [learned, setLearned] = useState<LearnedPreference[]>([]);
  const [resetting, setResetting] = useState(false);

  const loadPreferences = useCallback(async () => {
    try {
      const response = await fetch(`${API}/api/v1/preferences`, {
        credentials: "include",
      });
      const data = (await response.json()) as ApiResponse;
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok || !data.success || !data.preferences) {
        throw new Error(data.error?.message || "Unable to load creator preferences.");
      }
      setValues(data.preferences);
      const learnedResponse = await fetch(
        `${API}/api/v1/learned-preferences`,
        { credentials: "include" }
      );
      const learnedData = (await learnedResponse.json()) as {
        success: boolean;
        preferences?: LearnedPreference[];
      };
      if (learnedResponse.ok && learnedData.success) {
        setLearned(learnedData.preferences ?? []);
      }
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Unable to load creator preferences."
      );
    } finally {
      setLoading(false);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPreferences();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadPreferences]);

  async function savePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`${API}/api/v1/preferences`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = (await response.json()) as ApiResponse;
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok || !data.success || !data.preferences) {
        throw new Error(data.error?.message || "Unable to save creator preferences.");
      }
      setValues(data.preferences);
      setMessage("Creator preferences saved and available to the assistant.");
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : "Unable to save creator preferences."
      );
    } finally {
      setSaving(false);
    }
  }

  function update<K extends keyof CreatorPreferenceValues>(
    key: K,
    value: CreatorPreferenceValues[K]
  ) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function resetLearning(): Promise<void> {
    setResetting(true);
    setError("");
    try {
      const response = await fetch(`${API}/api/v1/learned-preferences`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!response.ok) throw new Error("Unable to reset learned preferences.");
      setLearned([]);
      setMessage("Learned style preferences were reset.");
    } catch (resetError) {
      setError(
        resetError instanceof Error ? resetError.message : "Unable to reset learned preferences."
      );
    } finally {
      setResetting(false);
    }
  }

  return (
    <section className="preferences-card" aria-labelledby="preferences-heading">
      <div className="section-heading">
        <h2 id="preferences-heading">Creator preferences</h2>
        <span>Personal style memory</span>
      </div>
      <p className="editor-muted">
        These preferences are saved to your account and included as style context in assistant requests.
        They do not enable video-content analysis.
      </p>
      {loading ? (
        <p className="editor-muted">Loading preferences...</p>
      ) : (
        <form className="preferences-form" onSubmit={(event) => void savePreferences(event)}>
          <label>
            Default aspect ratio
            <select
              value={values.aspectRatio}
              onChange={(event) =>
                update("aspectRatio", event.target.value as CreatorPreferenceValues["aspectRatio"])
              }
            >
              <option value="16:9">Landscape · 16:9</option>
              <option value="9:16">Portrait · 9:16</option>
              <option value="1:1">Square · 1:1</option>
            </select>
          </label>
          <label>
            Brand color
            <input
              type="color"
              value={values.brandColor}
              onChange={(event) => update("brandColor", event.target.value)}
            />
          </label>
          <label>
            Caption font size
            <input
              type="number"
              min={6}
              max={180}
              value={values.captionFontSize}
              onChange={(event) => update("captionFontSize", Number(event.target.value))}
            />
          </label>
          <label>
            Caption color
            <input
              type="color"
              value={values.captionFontColor}
              onChange={(event) => update("captionFontColor", event.target.value)}
            />
          </label>
          <label>
            Caption background
            <input
              type="color"
              value={values.captionBackgroundColor}
              onChange={(event) => update("captionBackgroundColor", event.target.value)}
            />
          </label>
          <label className="guidance-field">
            Assistant style guidance
            <textarea
              maxLength={1000}
              rows={3}
              value={values.editingGuidance}
              onChange={(event) => update("editingGuidance", event.target.value)}
              placeholder="For example: prefer concise captions and high-contrast titles."
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={values.learnFromEdits}
              onChange={(event) => update("learnFromEdits", event.target.checked)}
            />
            Learn my style from newly rendered timelines
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          {message && <p className="collaboration-message" role="status">{message}</p>}
          <button type="submit" className="editor-button editor-button-primary" disabled={saving}>
            {saving ? "Saving..." : "Save preferences"}
          </button>
        </form>
      )}
      {learned.length > 0 && (
        <section aria-label="Learned style preferences">
          <h3>Learned style</h3>
          <ul>
            {learned.map((preference) => (
              <li key={preference.key}>
                {preference.key.replaceAll("_", " ")}: {String(preference.value)} (
                {Math.round(preference.confidence * 100)}%, {preference.evidenceCount} renders)
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="editor-button"
            disabled={resetting}
            onClick={() => void resetLearning()}
          >
            {resetting ? "Resetting..." : "Reset learned style"}
          </button>
        </section>
      )}
    </section>
  );
}
