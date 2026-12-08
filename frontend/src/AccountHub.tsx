import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";
import CreatorPreferences from "./CreatorPreferences";

export type AccountPage =
  | "dashboard"
  | "profile"
  | "history"
  | "subscription"
  | "settings"
  | "admin";

interface AccountProfile {
  id: string;
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  createdAt: string;
  profile: { bio?: string; website?: string; timezone?: string };
}

interface AccountDashboard {
  subscription: {
    plan: string;
    name: string;
    status: string;
    amountInr: number;
    interval: string;
  };
  limits: {
    projects: number;
    monthlyExports: number;
    storageBytes: number;
    maximumQuality: string;
  };
  usage: {
    projects: number;
    monthlyExports: number;
    storageBytes: number;
  };
  activity: Array<{
    id: string;
    type: string;
    title: string;
    createdAt: string;
  }>;
}

interface Plan {
  id: string;
  name: string;
  amountInr: number;
  interval: string;
  projectLimit: number;
  monthlyExportLimit: number;
  storageLimitBytes: number;
  maximumQuality: string;
}

interface AdminUser {
  id: string;
  email: string;
  display_name: string | null;
  status: string;
  is_admin: boolean;
  created_at: string;
  plan: string;
  subscription_status: string;
}

interface AccountHubProps {
  page: AccountPage;
  onPageChange: (page: AccountPage) => void;
  onOpenStudio: () => void;
  onSessionExpired: () => void;
}

function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export default function AccountHub({
  page,
  onPageChange,
  onOpenStudio,
  onSessionExpired,
}: AccountHubProps) {
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [dashboard, setDashboard] = useState<AccountDashboard | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [adminTotals, setAdminTotals] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [profileResponse, dashboardResponse, plansResponse] = await Promise.all([
        fetch(`${API}/api/v1/account/profile`, { credentials: "include" }),
        fetch(`${API}/api/v1/account/dashboard`, { credentials: "include" }),
        fetch(`${API}/api/v1/account/plans`, { credentials: "include" }),
      ]);
      if (
        profileResponse.status === 401 ||
        dashboardResponse.status === 401 ||
        plansResponse.status === 401
      ) {
        onSessionExpired();
        return;
      }
      const profileData = await profileResponse.json();
      const dashboardData = await dashboardResponse.json();
      const plansData = await plansResponse.json();
      if (!profileResponse.ok || !dashboardResponse.ok || !plansResponse.ok) {
        throw new Error(
          profileData.error?.message ||
          dashboardData.error?.message ||
          "Unable to load account dashboard."
        );
      }
      setProfile(profileData.profile);
      setDashboard(dashboardData.dashboard);
      setPlans(plansData.plans);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load account.");
    } finally {
      setLoading(false);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (page !== "admin" || !profile?.isAdmin) return;
    void fetch(`${API}/api/v1/admin/overview`, { credentials: "include" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error?.message || "Unable to load admin dashboard.");
        }
        setAdminUsers(data.admin.users);
        setAdminTotals(data.admin.totals);
      })
      .catch((adminError) => setError(
        adminError instanceof Error ? adminError.message : "Unable to load admin dashboard."
      ));
  }, [page, profile?.isAdmin]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile) return;
    setSaving(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(`${API}/api/v1/account/profile`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: form.get("displayName"),
          bio: form.get("bio"),
          website: form.get("website"),
          timezone: form.get("timezone"),
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Unable to save profile.");
      }
      setProfile(data.profile);
      setMessage("Profile saved.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save profile.");
    } finally {
      setSaving(false);
    }
  }

  async function selectPlan(plan: string) {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`${API}/api/v1/account/subscription`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Unable to select plan.");
      }
      setMessage(
        plan === "free"
          ? "Free plan selected."
          : "Plan selected. Payment is not enabled yet; the plan remains pending until payment or admin activation."
      );
      await load();
    } catch (planError) {
      setError(planError instanceof Error ? planError.message : "Unable to select plan.");
    } finally {
      setSaving(false);
    }
  }

  async function activatePlan(targetUserId: string, plan: string) {
    setSaving(true);
    try {
      const response = await fetch(
        `${API}/api/v1/admin/users/${encodeURIComponent(targetUserId)}/subscription`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ plan }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Unable to activate plan.");
      }
      setMessage("User subscription updated.");
    } catch (adminError) {
      setError(adminError instanceof Error ? adminError.message : "Unable to activate plan.");
    } finally {
      setSaving(false);
    }
  }

  async function changeUserStatus(targetUserId: string, status: string) {
    setSaving(true);
    try {
      const response = await fetch(
        `${API}/api/v1/admin/users/${encodeURIComponent(targetUserId)}/status`,
        {
          method: "PATCH",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status }),
        }
      );
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error?.message || "Unable to update account status.");
      }
      setMessage("User status updated.");
      setAdminUsers((current) =>
        current.map((user) =>
          user.id === targetUserId ? { ...user, status } : user
        )
      );
    } catch (adminError) {
      setError(
        adminError instanceof Error
          ? adminError.message
          : "Unable to update account status."
      );
    } finally {
      setSaving(false);
    }
  }

  const pages: Array<{ id: AccountPage; label: string }> = [
    { id: "dashboard", label: "Dashboard" },
    { id: "profile", label: "Profile" },
    { id: "history", label: "History" },
    { id: "subscription", label: "Subscription" },
    { id: "settings", label: "Settings" },
    ...(profile?.isAdmin ? [{ id: "admin" as const, label: "Admin" }] : []),
  ];

  return (
    <section className="account-shell" aria-label="Account dashboard">
      <div className="account-header">
        <div>
          <p className="eyebrow">ACCOUNT COMMAND CENTER</p>
          <h1>{profile?.displayName || profile?.email || "Your workspace"}</h1>
          <p className="editor-muted">
            Manage your projects, profile, plan, settings, and production history.
          </p>
        </div>
        <button type="button" className="upload-button" onClick={onOpenStudio}>
          Open production studio
        </button>
      </div>
      <nav className="account-tabs" aria-label="Account pages">
        {pages.map((item) => (
          <button
            type="button"
            key={item.id}
            className={page === item.id ? "active" : ""}
            onClick={() => onPageChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {loading && <p className="editor-muted">Loading account data...</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="collaboration-message" role="status">{message}</p>}

      {!loading && profile && dashboard && page === "dashboard" && (
        <div className="account-dashboard-grid">
          <article className="account-stat">
            <span>Current plan</span>
            <strong>{dashboard.subscription.name}</strong>
            <small>{dashboard.subscription.status}</small>
          </article>
          <article className="account-stat">
            <span>Projects</span>
            <strong>{dashboard.usage.projects} / {dashboard.limits.projects}</strong>
          </article>
          <article className="account-stat">
            <span>Exports this month</span>
            <strong>{dashboard.usage.monthlyExports} / {dashboard.limits.monthlyExports}</strong>
          </article>
          <article className="account-stat">
            <span>Storage</span>
            <strong>
              {formatBytes(dashboard.usage.storageBytes)} / {formatBytes(dashboard.limits.storageBytes)}
            </strong>
          </article>
          <article className="account-panel account-quick-actions">
            <h2>Quick actions</h2>
            <button className="editor-button" type="button" onClick={onOpenStudio}>Create or edit a video</button>
            <button className="editor-button" type="button" onClick={() => onPageChange("subscription")}>Review subscription</button>
            <button className="editor-button" type="button" onClick={() => onPageChange("settings")}>Configure AI style</button>
          </article>
          <article className="account-panel account-activity-preview">
            <h2>Recent activity</h2>
            <ul>
              {dashboard.activity.slice(0, 6).map((item) => (
                <li key={item.id}>
                  <strong>{item.title}</strong>
                  <span>{new Date(item.createdAt).toLocaleString()}</span>
                </li>
              ))}
              {dashboard.activity.length === 0 && <li>No activity yet.</li>}
            </ul>
          </article>
        </div>
      )}

      {!loading && profile && page === "profile" && (
        <form className="account-form account-panel" onSubmit={saveProfile}>
          <div className="profile-avatar">{(profile.displayName || profile.email)[0]?.toUpperCase()}</div>
          <label>
            Display name
            <input name="displayName" defaultValue={profile.displayName ?? ""} maxLength={80} />
          </label>
          <label>
            Email
            <input value={profile.email} disabled />
          </label>
          <label>
            Bio
            <textarea name="bio" defaultValue={profile.profile.bio ?? ""} maxLength={500} rows={4} />
          </label>
          <label>
            Website
            <input name="website" defaultValue={profile.profile.website ?? ""} maxLength={200} />
          </label>
          <label>
            Time zone
            <input name="timezone" defaultValue={profile.profile.timezone ?? ""} maxLength={100} />
          </label>
          <p className="editor-muted">Member since {new Date(profile.createdAt).toLocaleDateString()}</p>
          <button className="editor-button editor-button-primary" type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save profile"}
          </button>
        </form>
      )}

      {!loading && dashboard && page === "history" && (
        <article className="account-panel">
          <h2>Production history</h2>
          <ul className="account-history">
            {dashboard.activity.map((item) => (
              <li key={item.id}>
                <span className="history-type">{item.type}</span>
                <div>
                  <strong>{item.title}</strong>
                  <small>{new Date(item.createdAt).toLocaleString()}</small>
                </div>
              </li>
            ))}
            {dashboard.activity.length === 0 && <li>No production history yet.</li>}
          </ul>
        </article>
      )}

      {!loading && page === "subscription" && (
        <div className="subscription-grid">
          {plans.map((plan) => (
            <article
              key={plan.id}
              className={`subscription-card ${dashboard?.subscription.plan === plan.id ? "current" : ""}`}
            >
              <span>{plan.name}</span>
              <h2>₹{plan.amountInr.toLocaleString("en-IN")}</h2>
              <p>{plan.interval === "free" ? "Forever" : `per ${plan.interval}`}</p>
              <ul>
                <li>{plan.projectLimit} projects</li>
                <li>{plan.monthlyExportLimit} exports / month</li>
                <li>{formatBytes(plan.storageLimitBytes)} storage</li>
                <li>Up to {plan.maximumQuality} quality</li>
                <li>AI editing and graphics</li>
              </ul>
              <button
                type="button"
                className="editor-button editor-button-primary"
                disabled={saving || dashboard?.subscription.plan === plan.id}
                onClick={() => void selectPlan(plan.id)}
              >
                {dashboard?.subscription.plan === plan.id ? "Current plan" : "Select plan"}
              </button>
            </article>
          ))}
          <p className="editor-muted subscription-notice">
            Online payment is intentionally disabled. Paid selections are recorded as pending and require
            manual activation by a platform administrator.
          </p>
        </div>
      )}

      {page === "settings" && (
        <CreatorPreferences onSessionExpired={onSessionExpired} />
      )}

      {!loading && page === "admin" && profile?.isAdmin && (
        <div className="admin-grid">
          {adminTotals && (
            <div className="admin-totals">
              <article className="account-stat"><span>Users</span><strong>{adminTotals.users}</strong></article>
              <article className="account-stat"><span>Projects</span><strong>{adminTotals.projects}</strong></article>
              <article className="account-stat"><span>Exports</span><strong>{adminTotals.exports}</strong></article>
              <article className="account-stat"><span>Media</span><strong>{formatBytes(Number(adminTotals.media_bytes || 0))}</strong></article>
            </div>
          )}
          <article className="account-panel">
            <h2>Users and subscriptions</h2>
            <div className="admin-users">
              {adminUsers.map((adminUser) => (
                <div className="admin-user" key={adminUser.id}>
                  <div>
                    <strong>{adminUser.display_name || adminUser.email}</strong>
                    <span>{adminUser.email}</span>
                    <small>{adminUser.status} · {adminUser.subscription_status}</small>
                  </div>
                  <select
                    aria-label={`Plan for ${adminUser.email}`}
                    defaultValue={adminUser.plan}
                    onChange={(event) => void activatePlan(adminUser.id, event.target.value)}
                    disabled={saving}
                  >
                    <option value="free">Free</option>
                    <option value="pro_monthly">Pro Monthly</option>
                    <option value="pro_yearly">Pro Yearly</option>
                  </select>
                  {!adminUser.is_admin && (
                    <button
                      type="button"
                      className="editor-button editor-button-danger"
                      disabled={saving}
                      onClick={() =>
                        void changeUserStatus(
                          adminUser.id,
                          adminUser.status === "active" ? "suspended" : "active"
                        )
                      }
                    >
                      {adminUser.status === "active" ? "Suspend" : "Restore"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </article>
        </div>
      )}
    </section>
  );
}
