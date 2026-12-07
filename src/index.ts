export { type AuditEntry, AuditLogger } from "./infra/audit.js";
export { createBearerVerifier, readTokenOrThrow } from "./infra/auth.js";
export { type AppConfig, loadConfig } from "./infra/config.js";
export { createMcpServer, type McpServerDeps, SERVER_INFO } from "./mcp/server.js";
export {
  type JsEvalParams,
  type JsEvalResult,
  JsReplRuntime,
  type JsReplSession,
} from "./runtime/js-repl.js";
export {
  type BackgroundJob,
  type ShellBgKillParams,
  type ShellBgStartParams,
  type ShellBgStatusParams,
  type ShellExecParams,
  type ShellExecResult,
  ShellRuntime,
  type ShellSession,
} from "./runtime/shell.js";
export {
  extractCapturedEnv,
  hydrateProcessEnvFromUserShell,
  type LoadUserShellEnvResult,
  loadUserShellEnv,
  mergePath,
  mergeShellEnvIntoProcessEnv,
  type ShellEnvOptions,
  type ShellEnvStatus,
} from "./runtime/shell-env.js";
