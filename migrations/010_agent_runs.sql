-- Audit trail of the feature-flagged agents (lib/agents.js). decision_json holds what was decided and, for a recommendation, who approved or dismissed it.
CREATE TABLE IF NOT EXISTS agent_runs (
  id            BIGSERIAL PRIMARY KEY,
  agent_name    TEXT NOT NULL,
  mode          TEXT NOT NULL DEFAULT 'rules',
  target_id     TEXT,
  decision_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status        TEXT NOT NULL,
  latency_ms    INT,
  est_cost_inr  NUMERIC(10,2) NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agent_runs_agent_idx ON agent_runs (agent_name, created_at DESC);