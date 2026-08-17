/** SentnelOps Node.js SDK — identity, lifecycle, and policy for AI agents. */

export {
  AIRClient,
  SentnelOps,
  DEFAULT_BASE_URL,
  VERSION,
} from "./client.js";
export type {
  Agent,
  AuditEvent,
  AIRClientOptions,
  Decision,
  FetchLike,
  ListParams,
  RegisterParams,
  RegisterResult,
  UpdateParams,
} from "./client.js";
export {
  APIError,
  AuthenticationError,
  LifecycleError,
  NotFoundError,
  PermissionDeniedError,
  PolicyViolation,
  RateLimitedError,
  SentnelOpsError,
  ValidationError,
} from "./errors.js";
export type { SentnelOpsErrorOptions } from "./errors.js";
export { InvalidTokenError, verifyToken } from "./verify.js";
export type { TokenClaims } from "./verify.js";
