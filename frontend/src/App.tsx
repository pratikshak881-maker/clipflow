
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";
import CinematicIntro from "./CinematicIntro";
import GalaxyBackdrop from "./GalaxyBackdrop";
import AccountHub from "./AccountHub";
import type { AccountPage } from "./AccountHub";
import CollaborationPanel from "./CollaborationPanel";
import CreatorPreferences from "./CreatorPreferences";
import CreatorMemory from "./CreatorMemory";
import TimelineEditor from "./TimelineEditor";
import "./App.css";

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

interface User {
  id: string;
  email: string;
  displayName: string | null;
}

interface Workspace {
  id: string;
  name: string;
  role: "owner" | "admin" | "editor" | "viewer";
}

interface Project {
  id: string;
  title: string;
  role?: Workspace["role"];
}

interface AssistantWorkflow {
  id: string;
  status: string;
  progress: number;
  render?: {
    id: string;
    status: string;
    progress: number;
    currentStage: string;
    error: string | null;
    downloadUrl: string | null;
  } | null;
  plan: {
    kind: "answer" | "clarification" | "edit";
    message: string;
    operations: Record<string, unknown>[];
    render?: {
      id: string;
      status: string;
      downloadUrl: string;
    };
  } | null;
  error: string | null;
}

interface AssistantConversation {
  id: string;
  prompt: string;
  status: string;
  workflowId: string | null;
  response: string | null;
  error: string | null;
  createdAt: string;
}

function App() {
  const [showIntro, setShowIntro] = useState(true);
  const [accountPage, setAccountPage] = useState<AccountPage | "studio">("dashboard");
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register" | "forgot" | "reset">(
    () => (new URLSearchParams(window.location.search).has("reset") ? "reset" : "login")
  );
  const [resetToken] = useState(
    () => new URLSearchParams(window.location.search).get("reset") ?? ""
  );
  const [showPassword, setShowPassword] = useState(false);
  const [authNotice, setAuthNotice] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectRole, setProjectRole] = useState<Workspace["role"] | "">("");
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [projectError, setProjectError] = useState("");
  const [workspaceRole, setWorkspaceRole] = useState<Workspace["role"] | "">("");
  const [scopeLoading, setScopeLoading] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [assistantPrompt, setAssistantPrompt] = useState("");
  const [assistantWorkflow, setAssistantWorkflow] = useState<AssistantWorkflow | null>(null);
  const [assistantConversation, setAssistantConversation] = useState<AssistantConversation[]>([]);
  const [assistantSubmitting, setAssistantSubmitting] = useState(false);
  const [assistantError, setAssistantError] = useState("");
  const assistantWorkflowId = assistantWorkflow?.id;
  const assistantWorkflowStatus = assistantWorkflow?.status;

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
  const handleSessionExpired = useCallback(() => {
    setError("");
    setUser(null);
  }, []);
  const handleInvitationAccepted = useCallback((joinedWorkspaceId: string) => {
    setWorkspaceId(joinedWorkspaceId);
    setProjects([]);
    setProjectId("");
    setProjectRole("");
  }, []);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const response = await fetch(`${API}/api/v1/auth/me`, {
          credentials: "include",
        });
        if (response.status === 401) {
          return;
        }
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error?.message || "Unable to restore session.");
        }
        if (active) setUser(data.user);
      } catch {
        if (active) setError("Unable to connect to the backend.");
      } finally {
        if (active) setAuthLoading(false);
      }
    }

    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user) {
      return;
    }

    let active = true;
    async function loadProjectScope() {
      setScopeLoading(true);
      try {
        const workspaceResponse = await fetch(`${API}/api/v1/workspaces`, {
          credentials: "include",
        });
        const workspaceData = await workspaceResponse.json();
        if (workspaceResponse.status === 401) {
          setError("");
          setUser(null);
          return;
        }
        if (!workspaceResponse.ok || !workspaceData.success) {
          throw new Error(
            workspaceData.error?.message || "Unable to load workspaces."
          );
        }
        const availableWorkspaces = workspaceData.workspaces as Workspace[];
        if (active) setWorkspaces(availableWorkspaces);
        const workspace =
          availableWorkspaces.find((item) => item.id === workspaceId) ??
          availableWorkspaces[0];
        if (!workspace) throw new Error("No workspace is available for this account.");
        if (workspace.id !== workspaceId) {
          if (active) setWorkspaceId(workspace.id);
          return;
        }

        const projectsUrl = `${API}/api/v1/workspaces/${encodeURIComponent(workspace.id)}/projects`;
        const projectsResponse = await fetch(projectsUrl, {
          credentials: "include",
        });
        const projectsData = await projectsResponse.json();
        if (projectsResponse.status === 401) {
          setError("");
          setUser(null);
          return;
        }
        if (!projectsResponse.ok || !projectsData.success) {
          throw new Error(projectsData.error?.message || "Unable to load projects.");
        }

        const availableProjects = projectsData.projects as Project[];
        let project = availableProjects[0];
        if (!project) {
          const createResponse = await fetch(projectsUrl, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "My first project" }),
          });
          const createData = await createResponse.json();
          if (createResponse.status === 401) {
            setError("");
            setUser(null);
            return;
          }
          if (!createResponse.ok || !createData.success) {
            throw new Error(
              createData.error?.message || "Unable to create a project."
            );
          }
          project = createData.project as Project;
          availableProjects.push(project);
        }

        if (active) {
          setWorkspaceId(workspace.id);
          setProjectId(project.id);
          setProjects(availableProjects);
          setWorkspaceRole(workspace.role);
          setProjectRole(project.role || workspace.role);
        }
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load project access."
          );
        }
      } finally {
        if (active) setScopeLoading(false);
      }
    }

    void loadProjectScope();
    return () => {
      active = false;
    };
  }, [user, workspaceId]);

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || !newProjectTitle.trim()) return;
    setProjectError("");
    try {
      const response = await fetch(
        `${API}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: newProjectTitle.trim() }),
        }
      );
      const data = await response.json();
      if (response.status === 401) {
        setError("Your session has expired. Please sign in again.");
        setUser(null);
        return;
      }
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Unable to create a project.");
      }
      const createdProject = data.project as Project;
      setProjects((current) => [...current, createdProject]);
      setProjectId(createdProject.id);
      setProjectRole(createdProject.role || workspaceRole);
      setNewProjectTitle("");
    } catch (createError) {
      setProjectError(
        createError instanceof Error ? createError.message : "Unable to create a project."
      );
    }
  }

  useEffect(() => {
    if (!user) return;
    async function fetchJobs() {
      setLoadingJobs(true);

      try {
        const response = await fetch(`${API}/api/jobs`, {
          credentials: "include",
        });
        const data = await response.json();
        if (response.status === 401) {
          setError("Your session has expired. Please sign in again.");
          setUser(null);
        } else if (response.status === 403) {
          setError(data.error?.message || "You do not have permission to view these jobs.");
        } else if (!response.ok || !data.success) {
          throw new Error(data.error?.message || "Unable to load job history.");
        } else {
          setJobs(data.jobs);
        }
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Unable to load job history."
        );
      } finally {
        setLoadingJobs(false);
      }
    }

    fetchJobs();
  }, [user]);

  useEffect(() => {
    if (!user || !job || job.status === "completed" || job.status === "failed") {
      return;
    }

    const timer = setInterval(async () => {
      try {
        const response = await fetch(`${API}/api/jobs/${job.id}`, {
          credentials: "include",
        });
        const data = await response.json();
        if (response.status === 401) {
          setError("Your session has expired. Please sign in again.");
          setUser(null);
        } else if (response.status === 403) {
          setError(data.error?.message || "You do not have permission to view this job.");
        } else if (!response.ok || !data.success) {
          throw new Error(data.error?.message || "Unable to refresh job status.");
        } else {
          setJob(data.job);
        }
      } catch {
        setError("Unable to connect to the backend.");
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [job, user]);

  useEffect(() => {
    if (!user || !projectId) return;
    let active = true;
    async function loadAssistantConversation() {
      try {
        const response = await fetch(
          `${API}/api/v1/projects/${encodeURIComponent(projectId)}/assistant/conversations`,
          { credentials: "include" }
        );
        const data = await response.json();
        if (response.status === 401) {
          setError("Your session has expired. Please sign in again.");
          setUser(null);
          return;
        }
        if (!response.ok || !data.success) {
          throw new Error(data.error?.message || "Unable to load assistant history.");
        }
        if (active) setAssistantConversation(data.conversations);
      } catch (loadError) {
        if (active) {
          setAssistantError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load assistant history."
          );
        }
      }
    }
    void loadAssistantConversation();
    return () => {
      active = false;
    };
  }, [user, projectId]);

  useEffect(() => {
    if (
      !user ||
      !projectId ||
      !assistantWorkflowId ||
      !assistantWorkflowStatus ||
      !["queued", "planning", "running"].includes(assistantWorkflowStatus)
    ) {
      return;
    }
    const workflowId = assistantWorkflowId;
    let active = true;
    let checking = false;
    async function refreshAssistantWorkflow() {
      if (checking) return;
      checking = true;
      try {
        const response = await fetch(
          `${API}/api/v1/projects/${encodeURIComponent(projectId)}/assistant/workflows/${encodeURIComponent(workflowId)}`,
          { credentials: "include" }
        );
        const data = await response.json();
        if (response.status === 401) {
          setError("Your session has expired. Please sign in again.");
          setUser(null);
          return;
        }
        if (!response.ok || !data.success) {
          throw new Error(data.error?.message || "Unable to refresh assistant status.");
        }
        if (!active) return;
        const workflow = data.workflow as AssistantWorkflow;
        setAssistantWorkflow(workflow);
        if (["completed", "failed"].includes(workflow.status)) {
          const historyResponse = await fetch(
            `${API}/api/v1/projects/${encodeURIComponent(projectId)}/assistant/conversations`,
            { credentials: "include" }
          );
          const historyData = await historyResponse.json();
          if (historyResponse.ok && historyData.success && active) {
            setAssistantConversation(historyData.conversations);
          }
        }
      } catch (pollError) {
        if (active) {
          setAssistantError(
            pollError instanceof Error
              ? pollError.message
              : "Unable to refresh assistant status."
          );
        }
      } finally {
        checking = false;
      }
    }
    const timer = setInterval(() => {
      void refreshAssistantWorkflow();
    }, 1000);
    void refreshAssistantWorkflow();
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [assistantWorkflowId, assistantWorkflowStatus, projectId, user]);

  async function handleAssistantSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectId || !assistantPrompt.trim()) return;
    setAssistantSubmitting(true);
    setAssistantError("");
    try {
      const response = await fetch(
        `${API}/api/v1/projects/${encodeURIComponent(projectId)}/assistant/messages`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: assistantPrompt }),
        }
      );
      const data = await response.json();
      if (response.status === 401) {
        setError("Your session has expired. Please sign in again.");
        setUser(null);
        return;
      }
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Unable to submit assistant prompt.");
      }
      setAssistantWorkflow(data.workflow);
      setAssistantPrompt("");
    } catch (submitError) {
      setAssistantError(
        submitError instanceof Error
          ? submitError.message
          : "Unable to submit assistant prompt."
      );
    } finally {
      setAssistantSubmitting(false);
    }
  }

  async function handleAuthentication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setAuthNotice("");
    if (authMode === "forgot" || authMode === "reset") {
      try {
        const isReset = authMode === "reset";
        const response = await fetch(
          `${API}/api/v1/auth/${isReset ? "reset-password" : "forgot-password"}`,
          {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              isReset ? { token: resetToken, password } : { email }
            ),
          }
        );
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error?.message || data.message || "Request failed.");
        }
        setPassword("");
        if (isReset) {
          window.history.replaceState({}, "", window.location.pathname);
          setAuthMode("login");
          setAuthNotice("Password updated. Sign in with your new password.");
        } else {
          setAuthNotice(data.message);
        }
      } catch (resetError) {
        setError(resetError instanceof Error ? resetError.message : "Request failed.");
      }
      return;
    }
    try {
      const response = await fetch(`${API}/api/v1/auth/${authMode}`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || data.message || "Authentication failed.");
      }
      setWorkspaceId("");
      setWorkspaces([]);
      setProjectId("");
      setProjectRole("");
      setProjects([]);
      setWorkspaceRole("");
      setJobs([]);
      setJob(null);
      setAssistantWorkflow(null);
      setAssistantConversation([]);
      setAssistantError("");
      setAccountPage(authMode === "register" ? "profile" : "dashboard");
      setUser(data.user);
      setPassword("");
    } catch (authError) {
      setError(
        authError instanceof Error
          ? authError.message
          : "Authentication failed."
      );
    }
  }

  async function handleLogout() {
    try {
      const response = await fetch(`${API}/api/v1/auth/logout`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error("Unable to end your session. Please try again.");
      }
      setUser(null);
      setWorkspaceId("");
      setWorkspaces([]);
      setProjectId("");
      setProjectRole("");
      setProjects([]);
      setWorkspaceRole("");
      setJobs([]);
      setJob(null);
      setAssistantWorkflow(null);
      setAssistantConversation([]);
      setAssistantError("");
      setError("");
    } catch (logoutError) {
      setError(
        logoutError instanceof Error
          ? logoutError.message
          : "Unable to end your session."
      );
    }
  }

  async function handleUpload() {
    if (!file || !workspaceId || !projectId) return;

    setUploading(true);
    setUploadProgress(0);
    setError("");
    setJob(null);

    const formData = new FormData();
    formData.append("video", file);

    try {
      const uploadedJob = await new Promise<Job>((resolve, reject) => {
        const request = new XMLHttpRequest();
        const query = new URLSearchParams({ workspaceId, projectId });
        request.open("POST", `${API}/api/upload?${query.toString()}`);
        request.withCredentials = true;

        request.upload.addEventListener("progress", (event) => {
          if (event.lengthComputable) {
            setUploadProgress(
              Math.round((event.loaded / event.total) * 100)
            );
          }
        });

        request.addEventListener("load", () => {
          let data: {
            success?: boolean;
            message?: string;
            error?: { message?: string };
            job?: Job;
          };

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
            reject(
              new Error(
                data.error?.message || data.message || "Upload failed"
              )
            );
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

  if (showIntro) {
    return (
      <CinematicIntro
        onFinish={() => {
          setShowIntro(false);
          window.setTimeout(() => window.scrollTo({ top: 0, left: 0 }), 0);
        }}
      />
    );
  }

  if (authLoading) {
    return (
      <main className="app app-cosmic">
        <GalaxyBackdrop intensity="subtle" />
        <nav className="navbar">
          <div className="brand">CLIP<span>FLOW</span></div>
          <div className="nav-label">VIDEO PROCESSING PLATFORM</div>
        </nav>
        <p className="auth-loading">Checking your session...</p>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="app app-cosmic auth-universe">
        <GalaxyBackdrop intensity="immersive" />
        <nav className="navbar">
          <div className="brand">CLIP<span>FLOW</span></div>
          <div className="nav-label">VIDEO PROCESSING PLATFORM</div>
        </nav>
        <section className="hero hero-auth">
          <div className="eyebrow">AI VIDEO CREATION UNIVERSE</div>
          <h1>Enter the next dimension of <span>storytelling.</span></h1>
          <p>
            One cinematic workspace for directing, editing, reframing, narrating,
            and delivering extraordinary video.
          </p>
          <div className="hero-capabilities" aria-label="Platform capabilities">
            <span>AI direction</span>
            <span>Precision editing</span>
            <span>Generative media</span>
            <span>Team collaboration</span>
          </div>
        </section>
        <form className="auth-card" onSubmit={handleAuthentication}>
          <div className="section-heading">
            <h2>
              {authMode === "login" && "Sign in"}
              {authMode === "register" && "Create your account"}
              {authMode === "forgot" && "Forgot password"}
              {authMode === "reset" && "Choose a new password"}
            </h2>
            <span>Secure workspace access</span>
          </div>
          {new URLSearchParams(window.location.search).has("invite") && (
            <p className="collaboration-message">
              A workspace invitation is attached. Sign in with the invited email address to accept it.
            </p>
          )}
          {authNotice && <p className="collaboration-message" role="status">{authNotice}</p>}
          {authMode !== "reset" && (
            <label>
              Email
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
          )}
          {authMode !== "forgot" && (
            <label>
              {authMode === "reset" ? "New password" : "Password"}
              <div className="password-field">
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete={authMode === "login" ? "current-password" : "new-password"}
                  minLength={authMode === "register" || authMode === "reset" ? 12 : undefined}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
                    <circle cx="12" cy="12" r="3" />
                    {showPassword && <path d="M3 3l18 18" />}
                  </svg>
                </button>
              </div>
            </label>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="upload-button" type="submit">
            {authMode === "login" && "Sign in"}
            {authMode === "register" && "Create account"}
            {authMode === "forgot" && "Send reset link"}
            {authMode === "reset" && "Update password"}
          </button>
          {authMode === "login" && (
            <p className="auth-switch">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setAuthNotice("");
                  setAuthMode("forgot");
                }}
              >
                Forgot password?
              </button>
            </p>
          )}
          <p className="auth-switch">
            {authMode === "login" ? "New to CLIPFLOW?" : "Already have an account?"}{" "}
            <button
              type="button"
              onClick={() => {
                setError("");
                setAuthNotice("");
                setAuthMode(authMode === "login" ? "register" : "login");
              }}
            >
              {authMode === "login" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </form>
        <footer>CLIPFLOW · Create beyond the frame.</footer>
      </main>
    );
  }

  if (scopeLoading || !projectId) {
    return (
      <main className="app app-cosmic">
        <GalaxyBackdrop intensity="subtle" />
        <nav className="navbar">
          <div className="brand">CLIP<span>FLOW</span></div>
          <button className="nav-action" onClick={handleLogout}>Sign out</button>
        </nav>
        <p className="auth-loading">{error || "Loading your project..."}</p>
      </main>
    );
  }

  return (
    <main className="app app-cosmic studio-universe">
      <GalaxyBackdrop intensity="subtle" />
      <nav className="navbar">
        <div className="brand">CLIP<span>FLOW</span></div>
        <div className="nav-user">
          <div className="product-nav" aria-label="Application pages">
            <button
              type="button"
              className={accountPage === "dashboard" ? "active" : ""}
              onClick={() => setAccountPage("dashboard")}
            >
              Dashboard
            </button>
            <button
              type="button"
              className={accountPage === "profile" ? "active" : ""}
              onClick={() => setAccountPage("profile")}
            >
              Profile
            </button>
            <button
              type="button"
              className={accountPage === "history" ? "active" : ""}
              onClick={() => setAccountPage("history")}
            >
              History
            </button>
            <button
              type="button"
              className={accountPage === "subscription" ? "active" : ""}
              onClick={() => setAccountPage("subscription")}
            >
              Plans
            </button>
            <button
              type="button"
              className={accountPage === "settings" ? "active" : ""}
              onClick={() => setAccountPage("settings")}
            >
              Settings
            </button>
            <button
              type="button"
              className={accountPage === "studio" ? "active" : ""}
              onClick={() => setAccountPage("studio")}
            >
              Studio
            </button>
          </div>
          {workspaces.length > 1 && (
            <label className="workspace-picker">
              Workspace
              <select
                aria-label="Current workspace"
                value={workspaceId}
                onChange={(event) => {
                  setWorkspaceId(event.target.value);
                  setProjects([]);
                  setProjectId("");
                  setProjectRole("");
                }}
              >
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
                ))}
              </select>
            </label>
          )}
          <label className="project-picker">
            Project
            <select
              aria-label="Current project"
              value={projectId}
              onChange={(event) => {
                const nextProject = projects.find(
                  (project) => project.id === event.target.value
                );
                setProjectId(event.target.value);
                setProjectRole(nextProject?.role || workspaceRole);
              }}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.title}</option>
              ))}
            </select>
          </label>
          <span>{user.displayName || user.email}</span>
          <button className="nav-action" onClick={handleLogout}>Sign out</button>
        </div>
      </nav>

      {accountPage !== "studio" && (
        <AccountHub
          page={accountPage}
          onPageChange={setAccountPage}
          onOpenStudio={() => setAccountPage("studio")}
          onSessionExpired={handleSessionExpired}
        />
      )}

      {accountPage === "studio" && (
      <>
      <form className="new-project-form" onSubmit={createProject}>
        <label htmlFor="new-project-title">Create project</label>
        <input
          id="new-project-title"
          value={newProjectTitle}
          onChange={(event) => setNewProjectTitle(event.target.value)}
          maxLength={120}
          placeholder="Project name"
          disabled={workspaceRole === "viewer"}
        />
        <button
          type="submit"
          className="editor-button"
          disabled={!newProjectTitle.trim() || workspaceRole === "viewer"}
        >
          Create
        </button>
        {projectError && <p className="error" role="alert">{projectError}</p>}
      </form>

      <section className="hero studio-hero">
        <div className="eyebrow">CLIPFLOW PRODUCTION STUDIO</div>
        <h1>Direct your next <span>visual universe.</span></h1>
        <p>Organize footage, collaborate, direct AI, and deliver your story from one workspace.</p>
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
            disabled={!file || uploading || projectRole === "viewer"}
          >
            {uploading
              ? "Uploading..."
              : projectRole === "viewer"
                ? "You have view-only access"
                : "Upload and process video"}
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
                    crossOrigin="use-credentials"
                  />
                )}
                <video
                  className="video-preview"
                  src={`${API}/api/jobs/video/${encodeURIComponent(job.filename)}`}
                  controls
                  playsInline
                  crossOrigin="use-credentials"
                />
              </div>
            )}

            {job.status === "failed" && (
              <p className="error">{job.error || "Video processing failed."}</p>
            )}
          </div>
        )}
      </section>

      <TimelineEditor
        key={projectId}
        workspaceId={workspaceId}
        projectId={projectId}
        canEdit={projectRole !== "viewer"}
        onSessionExpired={handleSessionExpired}
      />

      <CollaborationPanel
        key={`${workspaceId}:${projectId}`}
        workspaceId={workspaceId}
        projectId={projectId}
        workspaceRole={workspaceRole}
        onSessionExpired={handleSessionExpired}
        onInvitationAccepted={handleInvitationAccepted}
      />

      <CreatorPreferences onSessionExpired={handleSessionExpired} />
      <CreatorMemory onSessionExpired={handleSessionExpired} />

      <section className="assistant-card" aria-labelledby="assistant-heading">
        <div className="section-heading">
          <h2 id="assistant-heading">AI editing assistant</h2>
          <span>Project-aware editing</span>
        </div>
        <p className="assistant-note">
          Ask for timeline edits in natural language. The assistant uses your project timeline and
          only applies validated editing operations. Generate subtitles for spoken context and index
          visual content for scene-aware search and style guidance.
        </p>
        <form className="assistant-form" onSubmit={handleAssistantSubmit}>
          <label htmlFor="assistant-prompt">What would you like to change?</label>
          <textarea
            id="assistant-prompt"
            rows={3}
            maxLength={4000}
            value={assistantPrompt}
            onChange={(event) => setAssistantPrompt(event.target.value)}
            placeholder="For example: trim the opening clip to its first 20 seconds."
            disabled={projectRole === "viewer" || assistantSubmitting}
          />
          <button
            className="upload-button"
            type="submit"
            disabled={
              projectRole === "viewer" ||
              assistantSubmitting ||
              !assistantPrompt.trim()
            }
          >
            {assistantSubmitting
              ? "Submitting..."
              : projectRole === "viewer"
                ? "You have view-only access"
                : "Ask the assistant"}
          </button>
        </form>
        {assistantError && <p className="error" role="alert">{assistantError}</p>}
        {assistantWorkflow && (
          <div className="assistant-workflow" aria-live="polite">
            <div className="section-heading">
              <strong>Current request</strong>
              <span className={`status ${assistantWorkflow.status}`}>
                {assistantWorkflow.status}
              </span>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{ width: `${assistantWorkflow.progress}%` }}
              />
            </div>
            <p className="progress-label">{assistantWorkflow.progress}% complete</p>
            {assistantWorkflow.plan?.message && (
              <p className="assistant-response">{assistantWorkflow.plan.message}</p>
            )}
            {assistantWorkflow.render && (
              <div className="assistant-render">
                <p>
                  Export: {assistantWorkflow.render.status}
                  {assistantWorkflow.render.status !== "completed" &&
                    ` — ${assistantWorkflow.render.currentStage} (${assistantWorkflow.render.progress}%)`}
                </p>
                {assistantWorkflow.render.downloadUrl && (
                  <a
                    className="editor-button editor-button-primary"
                    href={`${API}${assistantWorkflow.render.downloadUrl}`}
                    download
                  >
                    Download finished video
                  </a>
                )}
              </div>
            )}
            {assistantWorkflow.error && (
              <p className="error">{assistantWorkflow.error}</p>
            )}
          </div>
        )}
        {assistantConversation.length > 0 && (
          <div className="assistant-history">
            <h3>Recent assistant conversations</h3>
            {assistantConversation.slice(0, 5).map((item) => (
              <article className="assistant-message" key={item.id}>
                <p><strong>You:</strong> {item.prompt}</p>
                {item.response && <p><strong>CLIPFLOW:</strong> {item.response}</p>}
                <span className={`status ${item.status}`}>{item.status}</span>
              </article>
            ))}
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
      </>
      )}
    </main>
  );
}

export default App;
