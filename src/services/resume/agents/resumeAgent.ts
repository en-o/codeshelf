export type AgentStepKind =
  | "tool_call"
  | "tool_result"
  | "todo_update"
  | "llm_text"
  | "error";

export interface AgentStep {
  kind: AgentStepKind;
  label?: string;
  detail?: string;
  ts: number;
}
