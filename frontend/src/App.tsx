
import { useEffect, useState } from "react";
import "./App.css";

const API = "http://localhost:5000";

interface Job {
  id: string;
  filename: string;
  status: string;
  progress: number;
  currentStage: string;
  thumbnail?: string;
  error?: string;
  videoInfo?: {
    duration?: number;
    size?: number;
    format?: string;
  };
}

function App() {
  const [file, setFile] = useState<File | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    async function fetchJobs() {
      setLoadingJobs(true);

      try {
        const response = await fetch(`${API}/api/jobs`);
        const data = await response.json();

        if (data.success) {
          setJobs(data.jobs);
        }
      } catch {
        setError("Unable to load job history.");
      } finally {
        setLoadingJobs(false);
      }
    }

    fetchJobs();
  }, []);

  useEffect(() => {
    if (!job || job.status === "completed" || job.status === "failed") {
      return;
    }

    const timer = setInterval(async () => {
      try {
        const response = await fetch(`${API}/api/jobs/${job.id}`);
        const data = await response.json();
        if (data.success) setJob(data.job);
      } catch {
        setError("Unable to connect to the backend.");
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [job]);

  async function handleUpload() {
    if (!file) return;

    setUploading(true);
    setUploadProgress(0);
    setError("");
    setJob(null);

    const formData = new FormData();
    formData.append("video", file);

    try {
      const uploadedJob = await new Promise<Job>((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", `${API}/api/upload`);

        request.upload.addEventListener("progress", (event) => {
          if (event.lengthComputable) {
            setUploadProgress(
              Math.round((event.loaded / event.total) * 100)
            );
          }
        });

        request.addEventListener("load", () => {
          let data: { success?: boolean; message?: string; job?: Job };

          try {
            data = JSON.parse(request.responseText);
          } catch {
            reject(new Error("Invalid response from server."));
            return;
          }

          if (
            request.status < 200 ||
            request.status >= 300 ||
            !data.success ||
            !data.job
          ) {
            reject(new Error(data.message || "Upload failed"));
            return;
          }

          resolve(data.job);
        });

        request.addEventListener("error", () => {
          reject(new Error("Unable to connect to the backend."));
        });

        request.addEventListener("abort", () => {
          reject(new Error("Upload was cancelled."));
        });

        request.send(formData);
      });

      setJob(uploadedJob);
      setFile(null);
      setPreviewUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  const thumbnailName = job?.thumbnail?.split(/[\\/]/).pop();

  return (
    <main className="app">
      <nav className="navbar">
        <div className="brand">CLIP<span>FLOW</span></div>
        <div className="nav-label">VIDEO PROCESSING PLATFORM</div>
      </nav>

      <section className="hero">
        <div className="eyebrow">YOUR VIDEO WORKFLOW, SIMPLIFIED</div>
        <h1>Turn videos into <span>possibilities.</span></h1>
        <p>Upload your video. Let CLIPFLOW process it and generate its thumbnail automatically.</p>
      </section>

      <section className="workspace">
        <div className="upload-card">
          <div className="section-heading">
            <h2>Upload your video</h2>
            <span>MP4 · MOV · MKV · WEBM</span>
          </div>

          <label className="dropzone">
            <div className="upload-icon">↑</div>
            <h3>{file ? file.name : "Choose a video to get started"}</h3>
            <p>{file ? "Video selected and ready to upload" : "Click here to browse your files"}</p>
            <input
              type="file"
              accept=".mp4,.mov,.mkv,.webm,video/mp4,video/quicktime,video/x-matroska,video/webm"
              onChange={(event) => {
                const selectedFile = event.target.files?.[0] ?? null;
                setFile(selectedFile);
                setPreviewUrl(
                  selectedFile ? URL.createObjectURL(selectedFile) : ""
                );
              }}
            />
          </label>

          {previewUrl && (
            <video
              className="video-preview"
              src={previewUrl}
              controls
              width="100%"
            />
          )}

          <button
            className="upload-button"
            onClick={handleUpload}
            disabled={!file || uploading}
          >
            {uploading ? "Uploading..." : "Upload and process video"}
          </button>

          {uploading && (
            <div className="upload-progress">
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
              <p className="progress-label">
                Uploading: {uploadProgress}%
              </p>
            </div>
          )}

          {error && <p className="error">{error}</p>}
        </div>

        {job && (
          <div className="job-card">
            <div className="section-heading">
              <h2>Processing status</h2>
              <span className={`status ${job.status}`}>{job.status}</span>
            </div>

            <h3>{job.filename}</h3>
            <p className="stage">{job.currentStage}</p>

            <div className="progress-track">
              <div
                className="progress-fill"
                style={{ width: `${job.progress || 0}%` }}
              />
            </div>
            <p className="progress-label">{job.progress || 0}% complete</p>

            {job.status === "completed" && (
              <div className="result">
                <h3>Video processed successfully!</h3>
                {job.videoInfo && (
                  <p>
                    Duration: {job.videoInfo.duration ?? "—"} seconds ·
                    Size: {job.videoInfo.size ?? "—"} bytes
                  </p>
                )}
                {thumbnailName && (
                  <img
                    className="thumbnail"
                    src={`${API}/api/jobs/download-thumbnail/${encodeURIComponent(thumbnailName)}`}
                    alt="Generated video thumbnail"
                  />
                )}
                <video
                  className="video-preview"
                  src={`${API}/api/jobs/video/${encodeURIComponent(job.filename)}`}
                  controls
                  playsInline
                />
              </div>
            )}

            {job.status === "failed" && (
              <p className="error">{job.error || "Video processing failed."}</p>
            )}
          </div>
        )}
      </section>

      <section className="history-section">
        <div className="section-heading">
          <h2>Recent video jobs</h2>
          <span>{jobs.length} jobs</span>
        </div>

        {loadingJobs && <p>Loading job history...</p>}

        {!loadingJobs && jobs.length === 0 && (
          <p>No previous video jobs found.</p>
        )}

        <div className="history-list">
          {jobs.map((item) => (
            <div className="history-item" key={item.id}>
              <div>
                <h3>{item.filename}</h3>
                <p>{item.currentStage}</p>
              </div>

              <span className={`status ${item.status}`}>
                {item.status}
              </span>
            </div>
          ))}
        </div>
      </section>

      <footer>CLIPFLOW · Video processing made simple.</footer>
    </main>
  );
}

export default App;
