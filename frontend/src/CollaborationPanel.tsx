import { useCallback, useEffect, useState } from "react";
import { API } from "./api";

type WorkspaceRole = "owner" | "admin" | "editor" | "viewer";
type InviteRole = "admin" | "editor" | "viewer";

interface WorkspaceMember {
  id: string;
  email: string;
  display_name: string | null;
  role: WorkspaceRole;
}

interface ProjectMember {
  id: string;
  email: string;
  display_name: string | null;
  workspace_role: WorkspaceRole;
  project_role: WorkspaceRole;
  has_project_override: boolean;
}

interface Invitation {
  id: string;
  email: string;
  role: InviteRole;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

interface ApiResponse {
  success: boolean;
  error?: { message?: string };
  [key: string]: unknown;
}

interface CollaborationPanelProps {
  workspaceId: string;
  projectId: string;
  workspaceRole: WorkspaceRole | "";
  onSessionExpired: () => void;
  onInvitationAccepted: (workspaceId: string) => void;
}

export default function CollaborationPanel({
  workspaceId,
  projectId,
  workspaceRole,
  onSessionExpired,
  onInvitationAccepted,
}: CollaborationPanelProps) {
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [projectMembers, setProjectMembers] = useState<ProjectMember[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InviteRole>("editor");
  const [inviteUrl, setInviteUrl] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const canManage = workspaceRole === "owner" || workspaceRole === "admin";
  const workspacePath = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  const projectPath = `/api/v1/projects/${encodeURIComponent(projectId)}`;

  const send = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const response = await fetch(`${API}${url}`, {
        ...init,
        credentials: "include",
      });
      let data: ApiResponse;
      try {
        data = (await response.json()) as ApiResponse;
      } catch {
        throw new Error("The server returned an invalid response.");
      }
      if (response.status === 401) {
        onSessionExpired();
        throw new Error("Your session has expired. Please sign in again.");
      }
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "The collaboration request failed.");
      }
      return data as T;
    },
    [onSessionExpired]
  );

  const loadCollaboration = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [workspaceResult, projectResult, invitationResult] = await Promise.all([
        send<{ members: WorkspaceMember[] }>(`${workspacePath}/members`),
        send<{ members: ProjectMember[] }>(`${projectPath}/members`),
        send<{ invitations: Invitation[] }>(`${workspacePath}/invitations`),
      ]);
      setMembers(workspaceResult.members);
      setProjectMembers(projectResult.members);
      setInvitations(invitationResult.invitations);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load collaboration.");
    } finally {
      setLoading(false);
    }
  }, [canManage, projectPath, send, workspacePath]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadCollaboration();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadCollaboration]);

  async function createInvitation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await send<{
        invitation: Invitation & { token: string };
      }>(`${workspacePath}/invitations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, role: inviteRole }),
      });
      const link = new URL(window.location.href);
      link.searchParams.set("invite", result.invitation.token);
      setInviteUrl(link.toString());
      setMessage("Invitation created. Email delivery is not configured; share this link privately.");
      setEmail("");
      await loadCollaboration();
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : "Unable to invite this person.");
    } finally {
      setBusy(false);
    }
  }

  async function acceptInvitation() {
    const token = new URLSearchParams(window.location.search).get("invite");
    if (!token) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await send<{ membership: { workspaceId: string } }>(
        "/api/v1/invitations/accept",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        }
      );
      setMessage("Invitation accepted. Select the workspace to open its projects.");
      onInvitationAccepted(result.membership.workspaceId);
      const url = new URL(window.location.href);
      url.searchParams.delete("invite");
      window.history.replaceState({}, "", url);
      window.dispatchEvent(
        new CustomEvent("clipflow-workspace-joined", {
          detail: { workspaceId: result.membership.workspaceId },
        })
      );
    } catch (acceptError) {
      setError(acceptError instanceof Error ? acceptError.message : "Unable to accept invitation.");
    } finally {
      setBusy(false);
    }
  }

  async function setWorkspaceRole(member: WorkspaceMember, role: InviteRole) {
    setBusy(true);
    setError("");
    try {
      await send(`${workspacePath}/members/${encodeURIComponent(member.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role }),
      });
      await loadCollaboration();
    } catch (roleError) {
      setError(roleError instanceof Error ? roleError.message : "Unable to change member role.");
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(memberId: string) {
    setBusy(true);
    setError("");
    try {
      await send(`${workspacePath}/members/${encodeURIComponent(memberId)}`, {
        method: "DELETE",
      });
      await loadCollaboration();
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Unable to remove member.");
    } finally {
      setBusy(false);
    }
  }

  async function updateProjectRole(member: ProjectMember, value: string) {
    setBusy(true);
    setError("");
    try {
      const url = `${projectPath}/members/${encodeURIComponent(member.id)}`;
      if (value === "inherit") {
        await send(url, { method: "DELETE" });
      } else {
        await send(url, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role: value }),
        });
      }
      await loadCollaboration();
    } catch (roleError) {
      setError(roleError instanceof Error ? roleError.message : "Unable to change project role.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeInvitation(invitationId: string) {
    setBusy(true);
    setError("");
    try {
      await send(
        `${workspacePath}/invitations/${encodeURIComponent(invitationId)}`,
        { method: "DELETE" }
      );
      await loadCollaboration();
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : "Unable to revoke invitation.");
    } finally {
      setBusy(false);
    }
  }

  async function copyInvitation(): Promise<void> {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setMessage("Invitation link copied. Share it only with the invited email address.");
    } catch {
      setError("Clipboard access is unavailable. Select and copy the invitation link manually.");
    }
  }

  return (
    <section className="collaboration-card" aria-labelledby="collaboration-heading">
      <div className="section-heading">
        <h2 id="collaboration-heading">Collaboration</h2>
        <span>{canManage ? "Workspace and project access" : "Managed by workspace admins"}</span>
      </div>

      {new URLSearchParams(window.location.search).has("invite") && (
        <div className="invite-accept">
          <p>Sign in with the invited email address, then accept the workspace invitation.</p>
          <button type="button" className="editor-button editor-button-primary" onClick={() => void acceptInvitation()} disabled={busy}>
            Accept invitation
          </button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="collaboration-message" role="status">{message}</p>}
      {inviteUrl && (
        <div className="invite-link">
          <label htmlFor="invite-link">One-time invitation link</label>
          <input id="invite-link" readOnly value={inviteUrl} onFocus={(event) => event.target.select()} />
          <button type="button" className="editor-button" onClick={() => void copyInvitation()}>
            Copy link
          </button>
        </div>
      )}
      {!canManage ? (
        <p className="editor-muted">Only workspace owners and admins can manage access.</p>
      ) : loading ? (
        <p className="editor-muted">Loading members and invitations...</p>
      ) : (
        <>
          <form className="invite-form" onSubmit={(event) => void createInvitation(event)}>
            <label>
              Invite by email
              <input
                type="email"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="creator@example.com"
                disabled={busy}
              />
            </label>
            <label>
              Workspace role
              <select
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as InviteRole)}
                disabled={busy}
              >
                {workspaceRole === "owner" && <option value="admin">Admin</option>}
                <option value="editor">Editor</option>
                <option value="viewer">Viewer</option>
              </select>
            </label>
            <button type="submit" className="editor-button editor-button-primary" disabled={busy}>
              Create invite
            </button>
          </form>

          <div className="collaboration-columns">
            <div>
              <h3>Workspace members</h3>
              <div className="collaboration-list">
                {members.map((member) => (
                  <div className="collaboration-item" key={member.id}>
                    <span>
                      <strong>{member.display_name || member.email}</strong>
                      <small>{member.email}</small>
                    </span>
                    {member.role === "owner" ? (
                      <span className="member-role">Owner</span>
                    ) : (
                      <div className="member-controls">
                        <select
                          aria-label={`Workspace role for ${member.email}`}
                          value={member.role}
                          onChange={(event) => void setWorkspaceRole(member, event.target.value as InviteRole)}
                          disabled={busy || (workspaceRole !== "owner" && member.role === "admin")}
                        >
                          {workspaceRole === "owner" && <option value="admin">Admin</option>}
                          <option value="editor">Editor</option>
                          <option value="viewer">Viewer</option>
                        </select>
                        {workspaceRole === "owner" || member.role !== "admin" ? (
                          <button
                            type="button"
                            className="editor-button editor-button-danger"
                            onClick={() => void removeMember(member.id)}
                            disabled={busy}
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3>Project access</h3>
              <div className="collaboration-list">
                {projectMembers.map((member) => (
                  <div className="collaboration-item" key={member.id}>
                    <span>
                      <strong>{member.display_name || member.email}</strong>
                      <small>Workspace: {member.workspace_role}</small>
                    </span>
                    {member.workspace_role === "owner" || member.workspace_role === "admin" ? (
                      <span className="member-role">Manager</span>
                    ) : (
                      <select
                        aria-label={`Project role for ${member.email}`}
                        value={member.has_project_override ? member.project_role : "inherit"}
                        onChange={(event) => void updateProjectRole(member, event.target.value)}
                        disabled={busy}
                      >
                        <option value="inherit">Inherit workspace role ({member.workspace_role})</option>
                        <option value="editor">Project editor</option>
                        <option value="viewer">Project viewer</option>
                      </select>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="pending-invitations">
            <h3>Invitations</h3>
            {invitations
              .filter((invitation) => !invitation.accepted_at && !invitation.revoked_at)
              .map((invitation) => (
                <div className="collaboration-item" key={invitation.id}>
                  <span>
                    <strong>{invitation.email}</strong>
                    <small>{invitation.role} · expires {new Date(invitation.expires_at).toLocaleDateString()}</small>
                  </span>
                  <button
                    type="button"
                    className="editor-button editor-button-danger"
                    onClick={() => void revokeInvitation(invitation.id)}
                    disabled={busy}
                  >
                    Revoke
                  </button>
                </div>
              ))}
            {invitations.every((invitation) => invitation.accepted_at || invitation.revoked_at) && (
              <p className="editor-muted">No pending invitations.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
