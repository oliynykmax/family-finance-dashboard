// Deletes a payment from the dashboard, or restores it. The Worker keeps the choice in its own table.
export async function saveDeleted(id: string, deleted: boolean): Promise<void> {
  const response = await fetch("/api/deleted", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, deleted }),
    cache: "no-store",
    redirect: "manual",
  });
  if (response.status === 401 || response.type === "opaqueredirect") {
    location.assign("/auth/login");
    throw new Error("Session expired.");
  }
  if (!response.ok) throw new Error(`Request failed (HTTP ${response.status}).`);
}
