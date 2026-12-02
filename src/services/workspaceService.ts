import { listWorkspacesForUser } from "../repositories/workspaceRepository.js";
import type { WorkspaceMembership } from "../repositories/workspaceRepository.js";

export async function getUserWorkspaces(
  userId: string
): Promise<WorkspaceMembership[]> {
  return listWorkspacesForUser(userId);
}
