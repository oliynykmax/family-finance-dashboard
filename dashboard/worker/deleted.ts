// Payments deleted in the dashboard. They live in their own table, so a bank refresh rewriting a txn row cannot
// bring one back, and the category and name edits of a deleted payment are kept for when it is restored.

export const readDeletedQuery = "SELECT id, email, at FROM deleted ORDER BY at";
export const deleteQuery =
  "INSERT INTO deleted (id, email, at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET email = excluded.email, at = excluded.at";
export const restoreQuery = "DELETE FROM deleted WHERE id = ?";

export type DeletedChange = { readonly id: string; readonly deleted: boolean };

/** Reads `{id, deleted}` from a request body: delete one payment, or restore it with `deleted: false`. */
export function parseDeletedChange(body: unknown): DeletedChange | null {
  if (typeof body !== "object" || body === null || !("id" in body) || !("deleted" in body)) return null;
  const { id, deleted } = body;
  return typeof id === "string" && /^[^\p{Cc}]{1,200}$/u.test(id) && typeof deleted === "boolean" ? { id, deleted } : null;
}

/** The statement that stores a deletion change, shared by /api/deleted and the MCP server. */
export const deletedWrite = (change: DeletedChange, email: string, at: string) =>
  change.deleted ? { sql: deleteQuery, params: [change.id, email, at] } : { sql: restoreQuery, params: [change.id] };
