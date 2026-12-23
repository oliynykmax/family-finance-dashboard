-- One shared budget for agent-triggered refreshes, independent of dashboard refreshes.
CREATE TABLE mcp_refresh_budget (id INTEGER PRIMARY KEY CHECK (id = 1), last_at TEXT NOT NULL);
