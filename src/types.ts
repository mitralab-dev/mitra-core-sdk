export interface PlanPrice {
  currency: string
  amountMinorUnits: number
  interval: string
}

export interface UserPlan {
  id: string
  code: string
  name: string
  maxUsers: number
  prices: PlanPrice[]
}

export interface Tenant {
  id: string
  shortId: string
  legacyId: number | null
  slug: string
  clusterType: "SHARED" | "DEDICATED"
  name: string
  description: string | null
  hexColor: string | null
  icon: string | null
  infraStatus: string
  active: boolean
  [key: string]: unknown
}

export interface User {
  id: string
  tenant: Tenant
  name: string
  email: string
  imageUrl: string | null
  /** Plan selected for the authenticated user in the current tenant. */
  planId: string
  onboardingCompleted: boolean
  /** User language preference returned by IAM. */
  language: string
}

export interface EntityListOptions {
  sort?: string
  limit?: number
  skip?: number
  fields?: string[]
}

export interface EntityTable<T = Record<string, unknown>> {
  list(
    sortOrOptions?: string | EntityListOptions,
    limit?: number,
    skip?: number,
    fields?: string[],
  ): Promise<EntityListResponse<T>>
  filter(
    query: Record<string, unknown>,
    sort?: string,
    limit?: number,
    skip?: number,
    fields?: string[],
  ): Promise<EntityListResponse<T>>
  get(id: string | number): Promise<T>
  create(data: Partial<T>): Promise<T>
  bulkCreate(data: Partial<T>[]): Promise<T[]>
  update(id: string | number, data: Partial<T>): Promise<T>
  delete(id: string | number): Promise<void>
  deleteMany(query: Record<string, unknown>): Promise<{ deleted: number }>
}

export interface EntityListResponse<T> {
  /** Records in the requested window. */
  data: T[]
  /** Effective maximum number of records returned. */
  limit: number
  /** Effective number of records skipped. */
  skip: number
  /** Total records matching the request. */
  total: number
  /** Whether another window is available after this one. */
  hasMore: boolean
}

export interface QueryResult {
  rows: Record<string, unknown>[]
  affectedRows?: number | null
  durationMs: number
}

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export interface FunctionExecution {
  id: string
  functionId: string
  functionVersionId: string
  status: string
  input: Record<string, unknown> | null
  output: Record<string, unknown> | null
  errorMessage: string | null
  logs: string | null
  durationMs: number | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string | null
}

export interface ProxyInput {
  method: string
  endpoint: string
  headers?: Record<string, string>
  body?: unknown
  queryParams?: Record<string, unknown>
}

export interface ProxyResult {
  status: number
  headers: Record<string, string>
  body: unknown
  durationMs: number
  executionId: string
}

export interface DdlStatement {
  /** One DDL command. Batch execution is ordered and stops after the first failure. */
  sql: string
}

export interface DmlStatement {
  /** One DML command using named parameters instead of interpolated values. */
  sql: string
  /** Values bound by the database driver. Defaults to an empty object. */
  parameters?: Record<string, unknown>
}

export interface BatchStatementResult {
  index: number
  /** Reported for DML statements only. The DDL path omits the field entirely. */
  affectedRows?: number
  durationMs: number
}

export interface BatchExecution {
  results: BatchStatementResult[]
  executedCount: number
  totalDurationMs: number
}

export type SchemaScope = "APP" | "SHARED"

export interface ListTablesOptions {
  /** APP, SHARED, or omission for both scopes. */
  scope?: SchemaScope
  /** Includes column and foreign-key metadata. Defaults to false. */
  includeColumns?: boolean
}

export interface TableColumn {
  name: string
  type: string
  primaryKey: boolean
  nullable: boolean
  defaultValue: string | null
}

export interface TableForeignKey {
  columns: string[]
  referencedTable: string
  referencedColumns: string[]
}

export interface TableDefinition {
  tableName: string
  columns: TableColumn[]
  foreignKeys: TableForeignKey[]
}

export interface SchemaTables {
  schema: string
  tables: TableDefinition[]
}

/** Core authoring APIs create and mutate EXTERNAL Data Sources only. */
export type DataSourceInstanceType = "MITRA_SHARED" | "MITRA_DEDICATED" | "EXTERNAL"
export type DataSourceDbType = "POSTGRES" | "MYSQL" | "SQLSERVER" | "ORACLE"

export interface ConnectionConfig {
  host: string
  port: number
  schema?: string
  databaseName: string
  username: string
  /** Write-only. The service never returns it, and an update that omits it keeps the stored one. */
  credential?: string
  /** Maximum pool size. Defaults to 10. */
  maxPoolSize?: number
  /** Connection acquisition timeout in milliseconds. Defaults to 30000. */
  connectionTimeoutMs?: number
  /** Idle connection timeout in milliseconds. Defaults to 600000. */
  idleTimeoutMs?: number
  /** Minimum idle connections. Defaults to 2. */
  minimumIdle?: number
  /** Maximum connection lifetime in milliseconds. Defaults to 1800000. */
  maxLifetimeMs?: number
  additionalParams?: Record<string, string>
}

export interface DataSourceCreateInput {
  legacyId?: number
  name: string
  instanceType: DataSourceInstanceType
  dbType: DataSourceDbType
  writeConnectionConfig: ConnectionConfig
  readConnectionConfig?: ConnectionConfig
}

export interface DataSourceUpdateInput {
  dataSourceId: string
  name: string
  instanceType: DataSourceInstanceType
  dbType: DataSourceDbType
  writeConnectionConfig: ConnectionConfig
  readConnectionConfig?: ConnectionConfig
}

export interface DataSourceBulkItemResult {
  index: number
  success: boolean
  dataSourceId: string | null
  errorCode: string | null
  message: string | null
}

export interface DataSourceBulkResult {
  results: DataSourceBulkItemResult[]
  processedCount: number
  succeededCount: number
  failedCount: number
}

export interface DataSourceDefinition {
  id: string
  /** Legacy identifier when the Data Source was migrated from the previous platform. */
  legacyId: number | null
  /** Owning app, or null for a tenant-level Data Source. */
  appId: string | null
  name: string
  instanceType: DataSourceInstanceType
  dbType: DataSourceDbType
  /** Write connection metadata. Stored credentials are always returned as null. */
  writeConnectionConfig: ConnectionConfigResponse
  /** Read connection metadata when a separate read connection is configured. */
  readConnectionConfig: ConnectionConfigResponse | null
  /** Result of the most recent connection check. */
  connectionStatus: "CONNECTED" | "ERROR" | null
  lastCheckedAt: string | null
  /** Latest measured storage usage, or null when no measurement exists. */
  storageQuota: {
    status: "NORMAL" | "WATCH" | "BLOCKED" | null
    usedBytes: number | null
    limitBytes: number | null
    measuredAt: string | null
    measurementVersion: number | null
  } | null
}

export interface ConnectionConfigResponse {
  host: string | null
  port: number | null
  schema: string | null
  databaseName: string | null
  username: string | null
  /** Write-only in requests. Producer responses serialize it as null. */
  credential: null
  maxPoolSize: number | null
  connectionTimeoutMs: number | null
  idleTimeoutMs: number | null
  minimumIdle: number | null
  maxLifetimeMs: number | null
  additionalParams: Record<string, string> | null
}

export type FunctionRuntime = "JAVASCRIPT" | "PYTHON" | "SQL" | "API"

/**
 * Creates a Function and optionally composes its schedule in the same operation.
 *
 * `cronExpression`, `cronInputJson`, and `cronEnabled` are one scheduling unit. Omit all three to
 * create no schedule. Supplying any one requires a non-blank `cronExpression`; the new schedule is
 * evaluated in UTC and starts enabled unless `cronEnabled` is false.
 */
export interface FunctionCreateInput {
  legacyId?: number
  name: string
  description?: string
  runtime: FunctionRuntime
  /** Required for the SQL runtime and rejected for every other runtime. */
  dataSourceId?: string
  code: string
  inputSchema?: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  secrets?: string[]
  /** Optional six-field schedule expression including seconds. */
  cronExpression?: string
  /** Input supplied to scheduled executions. Requires `cronExpression` on create. */
  cronInputJson?: Record<string, JsonValue>
  /** Initial schedule state. Defaults to true and requires `cronExpression` on create. */
  cronEnabled?: boolean
}

export interface FunctionUpdateInput {
  name: string
  description?: string
  code: string
  inputSchema?: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  secrets?: string[]
}

/**
 * Partial Function update used by PATCH endpoints.
 *
 * Omitted and null fields preserve the stored value. Empty strings, objects, and arrays are sent
 * as explicit replacements when the service accepts them.
 *
 * `cronExpression`, `cronInputJson`, and `cronEnabled` are one composed scheduling unit. A blank
 * expression removes the schedule. A non-blank expression creates a missing schedule in UTC;
 * otherwise patching a missing schedule fails. An empty input object clears the scheduled input,
 * and `cronEnabled` explicitly pauses or resumes the schedule.
 */
export interface FunctionPatchInput {
  /** New name, 3 to 255 characters. */
  name?: string | null
  /** New description, at most 1000 characters. */
  description?: string | null
  /** New non-blank source code. */
  code?: string | null
  /** Complete replacement input schema. */
  inputSchema?: Record<string, unknown> | null
  /** Complete replacement output schema. */
  outputSchema?: Record<string, unknown> | null
  /** Complete replacement secret-name list. */
  secrets?: string[] | null
  /** Six-field schedule expression. Blank removes the schedule; null or omission preserves it. */
  cronExpression?: string | null
  /** Complete scheduled-input replacement. Null or omission preserves it; an empty object clears it. */
  cronInputJson?: Record<string, JsonValue> | null
  /** Enables or pauses the schedule. Null or omission preserves its state. */
  cronEnabled?: boolean | null
}

/** Bulk create does not compose schedule changes; use the single-Function create endpoint. */
export type FunctionBulkCreateInput = Omit<
  FunctionCreateInput,
  "cronExpression" | "cronInputJson" | "cronEnabled"
>

/** Bulk patch does not compose schedule changes; use the single-Function patch endpoint. */
export type FunctionBulkPatchInput = Omit<
  FunctionPatchInput,
  "cronExpression" | "cronInputJson" | "cronEnabled"
>

export interface FunctionBulkUpdateItem {
  id: string
  update: FunctionUpdateInput
}

export interface FunctionBulkPatchItem {
  id: string
  update: FunctionBulkPatchInput
}

export type FunctionBulkDeleteInput =
  { ids: string[]; allInApp?: undefined } | { allInApp: true; ids?: undefined }

export interface FunctionBulkDeleteResult {
  deleted: string[]
  notFound: string[]
  deletedCount: number
}

export interface FunctionVersion {
  id: string
  functionId: string
  status: string
  code: string | null
  inputSchema: Record<string, unknown> | null
  outputSchema: Record<string, unknown> | null
  secrets: string[] | null
  createdAt: string
}

/**
 * Complete Function detail. On Function get responses, the three cron fields are populated only
 * with `SCHEDULE_READ`; all three are also null when no schedule exists.
 */
export interface FunctionDefinition {
  id: string
  tenantId: string
  appId: string | null
  legacyId: number | null
  name: string
  description: string | null
  runtime: string
  dataSourceId: string | null
  visibility: string
  currentVersion: FunctionVersion | null
  cronExpression: string | null
  cronInputJson: Record<string, JsonValue> | null
  cronEnabled: boolean | null
  createdAt: string | null
  updatedAt: string
}

/**
 * Creates an integration config from a catalog template or from an inline definition.
 *
 * Send exactly one of the two: either `templateId`, or the inline definition carried by
 * `fieldsSchemaInline` and `requestConfigInline` with the optional `loginConfigInline`. Sending
 * both or neither is rejected by the producer; Core does not check it locally. An inline
 * definition connects a provider that has no template in the catalog.
 */
export interface TemplateConfigCreateInput {
  /** Integration template UUID. Omitted when the inline definition is sent. */
  templateId?: string | null
  /** App-unique alias used by proxy execution. */
  alias: string
  legacyId?: number
  /** Inline field definitions, in the same shape as a template `fieldsSchema`. */
  fieldsSchemaInline?: IntegrationFieldSchemaInput[]
  /** Inline header and credential placement rules, in the same shape as a template. */
  requestConfigInline?: IntegrationRequestConfig
  /** Inline login handshake. Null when the provider authenticates on the request itself. */
  loginConfigInline?: IntegrationLoginConfig | null
  /** Complete credential and configuration map. Values are write-only. */
  values: Record<string, JsonValue>
}

export interface TemplateConfigUpdateInput {
  configId: string
  alias: string
  /** Omitting it keeps the stored configuration. Sending it replaces the whole map. */
  values?: Record<string, JsonValue>
}

export interface TemplateConfigBulkItemResult {
  index: number
  success: boolean
  configId: string | null
  errorCode: string | null
  message: string | null
}

export interface TemplateConfigBulkResult {
  results: TemplateConfigBulkItemResult[]
  processedCount: number
  succeededCount: number
  failedCount: number
}

export interface TemplateConfigSummary {
  id: string
  appId: string | null
  legacyId: number | null
  /** Null on a config created from an inline definition. */
  templateId: string | null
  alias: string
  /** Inline definition echoed back. Absent or null on a template-backed config. */
  fieldsSchemaInline?: IntegrationFieldSchema[] | null
  requestConfigInline?: IntegrationRequestConfig | null
  loginConfigInline?: IntegrationLoginConfig | null
  status: IntegrationConnectionStatus | null
  lastCheckedAt: string | null
}

export interface TemplateConfig extends TemplateConfigSummary {
  tenantId: string
  config: Record<string, JsonValue>
  lastCheckMessage: string | null
  createdAt: string
  updatedAt: string
}

export type TemplateConfigPage = LegacyPage<TemplateConfigSummary>

export interface ListTemplateConfigsOptions {
  page?: number
  size?: number
  sort?: string
}

/**
 * Tests credentials against a catalog template or against an inline definition.
 *
 * Follows the same exclusivity as `TemplateConfigCreateInput`: exactly one of `templateId` or the
 * inline definition, checked by the producer and not by Core. Nothing is stored either way.
 */
export interface TestCredentialsInput {
  /** Integration template UUID. Omitted when the inline definition is sent. */
  templateId?: string | null
  /** Inline field definitions, in the same shape as a template `fieldsSchema`. */
  fieldsSchemaInline?: IntegrationFieldSchemaInput[]
  /** Inline header and credential placement rules, in the same shape as a template. */
  requestConfigInline?: IntegrationRequestConfig
  /** Inline login handshake. Null when the provider authenticates on the request itself. */
  loginConfigInline?: IntegrationLoginConfig | null
  values: Record<string, JsonValue>
}

export interface ConnectionTestResult {
  status: IntegrationConnectionStatus
  durationMs: number
  checkedAt: string
  message: string | null
}

export interface AppMember {
  userId: string
  name: string
  email: string
  accessLevel: string
  accessSource: string
}

export interface InviteAppUserInput {
  /** Email receiving app access. */
  email: string
  /** Display name used only if a new Mitra identity must be created. */
  name?: string
}

export interface BulkUnsubscribeResult {
  revoked: string[]
  notFound: string[]
  revokedCount: number
}

/** Stable Spring page returned by services using VIA_DTO serialization. */
export interface Page<T> {
  content: T[]
  /** Pagination metadata nested by Spring's stable DTO representation. */
  page: {
    size: number
    totalElements: number
    totalPages: number
    number: number
  }
}

/** Legacy Spring PageImpl shape still returned by mitra-integration. */
export interface LegacyPage<T> {
  content: T[]
  totalElements: number
  totalPages?: number
  size?: number
  number?: number
  [key: string]: unknown
}

/** Common zero-based pagination accepted by builder list methods. */
export interface PageOptions {
  /** Zero-based page number. Defaults to 0 in the service. */
  page?: number
  /** Items per page. Service defaults vary by resource; the maximum is 100 unless documented. */
  size?: number
  /** Spring sort expression, for example `createdAt,desc`. */
  sort?: string
}

export interface AgentMessageListOptions extends PageOptions {
  /**
   * `all` asks for every row the Copilot recorded from the box, one per piece: also `REASONING`,
   * `SUBAGENT_TEXT`, `APPROVAL`, `USER_INPUT_REQUEST` and a subagent's tools. Without it the Copilot answers only `TEXT`, `ERROR`
   * and `TOOL_USE` rows of the chat itself, as before.
   */
  kinds?: "all"
  /**
   * `plan` also asks for the `PLAN` rows, which `kinds: "all"` alone leaves out: 0.3.0 to 0.3.5 read
   * a row of a type they do not know as text. A Copilot without them ignores it.
   */
  include?: "plan"
  /** Id of a message: only the rows recorded before it, so the next page back holds still. */
  before?: string
  /**
   * `root` asks only for the rows of the chat itself, with every kind, and the page counts only
   * them: a subagent's rows no longer push the chat out of the newest page. A Copilot without it
   * ignores it and answers every thread.
   */
  thread?: "root"
  /**
   * `root` makes `size` count only the chat's own rows, and the page brings every row (the
   * subagents' too) from the oldest of them to the newest. A Copilot without it ignores it and
   * counts every row.
   */
  count?: "root"
  /**
   * The `toolId` of the tool call that spawned a subagent: only that subagent's rows. A Copilot
   * without it ignores it and answers every thread.
   */
  parentToolId?: string
}

export type AppColor =
  { type: "SOLID"; hex: string } | { type: "GRADIENT"; startHex: string; endHex: string }

export type AppVersionStatus = "DRAFT" | "PUBLISHED"

export interface AppListOptions extends PageOptions {
  /** Optional case-insensitive app name search. Blank values are ignored by the service. */
  search?: string
  /** Filters apps by the status of their current version. */
  version?: AppVersionStatus
  /** Filters apps by their lowercase brand identifier. Blank values are ignored. */
  brand?: string
}

export interface AppGetOptions {
  /** Returns the selected DRAFT or PUBLISHED version instead of the default current version. */
  version?: AppVersionStatus
}

export interface AppPublishOptions {
  /** Updates external access as part of the publish request when supplied. */
  externalAccess?: boolean
}

export interface AppCreateInput {
  /** Optional positive identifier preserved while migrating a legacy app. */
  legacyId?: number
  /** App name, at most 100 characters. */
  name: string
  /** Optional context shown to builders and coding agents. */
  description?: string
  /** Solid or gradient presentation color. Defaults to solid `#7839EE`. */
  color?: AppColor
  /** Optional icon identifier, at most 50 characters. Blank values are stored as null. */
  icon?: string
  /** Optional data source UUID bound to the app. */
  dataSourceId?: string
  /** Optional IAM app plan UUID. */
  planId?: string
  /** Initial file template. Defaults to `react-vite-shadcn`. */
  template?: string
  /** Optional vanity subdomain, 3 to 51 lowercase alphanumeric or hyphen characters. */
  subdomain?: string
  /** Optional lowercase brand identifier, at most 32 characters. */
  brand?: string
  /** Whether users may sign up through this app. Defaults to true. */
  allowSignup?: boolean
}

export interface AppUpdateInput {
  /** New name, at most 100 characters. Omission preserves the current value. */
  name?: string
  /** New description, at most 1000 characters. Omission preserves the current value. */
  description?: string
  /** New solid or gradient color. Omission preserves the current value. */
  color?: AppColor
  /** New icon identifier, at most 50 characters. Omission preserves the current value. */
  icon?: string
  /** Whether users may sign up through this app. Omission preserves the current value. */
  allowSignup?: boolean
}

export interface AppDomain {
  hostname: string
  kind: "PLATFORM" | "CUSTOM"
  status: "ACTIVE" | "PENDING" | "INACTIVE"
}

export interface AppSummary {
  id: string
  tenantId: string
  shortId: string
  subdomain: string
  brand: string
  domains: AppDomain[]
  legacyId: number | null
  name: string
  description: string | null
  color: AppColor
  icon: string | null
  template: string | null
  planId: string
  allowSignup: boolean
  externalAccessEnabled: boolean
  currentVersion: AppVersion | null
  createdAt: string
  updatedAt: string
}

export interface AppDefinition {
  id: string
  shortId: string
  subdomain: string
  brand: string
  domains: AppDomain[]
  legacyId: number | null
  name: string
  description: string | null
  color: AppColor
  icon: string | null
  dataSourceId: string | null
  planId: string
  template: string | null
  allowSignup: boolean
  externalAccessEnabled: boolean
  currentVersion: AppVersion | null
  createdAt: string
  updatedAt: string
}

export interface AppFiles {
  files: Record<string, string>
  [key: string]: unknown
}

export interface AppDeploy {
  id: string
  appId: string
  appVersionId: string
  status: "PENDING" | "BUILDING" | "DEPLOYED" | "FAILED" | "CANCELLED"
  deployUrl: string | null
  errorMessage: string | null
  logs: string | null
  durationMs: number | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export interface AppVersion {
  id: string
  appId: string
  status: AppVersionStatus
  currentDeploy: AppDeploy | null
  createdAt: string
}

export interface PublicFunctionResult {
  success: boolean
  output: Record<string, unknown> | null
  error: string | null
}

export interface PublicFunctionAsyncResult {
  id: string
  status: string
}

/**
 * Function list item. The three cron fields are populated only with `SCHEDULE_READ`; all three are
 * also null when no schedule exists.
 */
export interface FunctionSummary {
  id: string
  tenantId: string
  appId: string | null
  legacyId: number | null
  name: string
  description: string | null
  runtime: string
  dataSourceId: string | null
  visibility: string
  cronExpression: string | null
  cronInputJson: Record<string, JsonValue> | null
  cronEnabled: boolean | null
  createdAt: string
  updatedAt: string
}

export interface FunctionListOptions extends PageOptions {
  /** Optional case-insensitive name search. Blank values are ignored by the service. */
  search?: string
}

export type FunctionVersionListOptions = PageOptions

export type FunctionVisibility = "PRIVATE" | "PUBLIC"

export interface FunctionSecretInput {
  /** Uppercase environment variable name, for example `STRIPE_API_KEY`. */
  name: string
  /** Write-only value. It is stored in Secrets Manager and never returned. */
  value: string
}

export interface FunctionSecrets {
  secrets: string[]
}

export interface ColumnInput {
  /** Column name in snake_case. */
  name: string
  /** STRING, TEXT, INTEGER, DECIMAL, BOOLEAN, TIMESTAMP, UUID, or AUTO_INCREMENT. */
  type: string
  /** Whether this column is the primary key. Defaults to false. */
  primaryKey?: boolean
  /** Whether null values are accepted. Defaults to false. */
  nullable?: boolean
  /** Optional database default expression or value. */
  defaultValue?: string
}

export interface CustomQueryInput {
  /** Unique lowercase name; underscores are accepted. */
  name: string
  /** SELECT statement saved by the Data Manager. */
  sql: string
  /** Whether the query is exposed as a Virtual Table. Defaults to false. */
  isVirtualTable?: boolean
  /** Optional external connection for a Virtual Table. Omit for the app managed database. */
  connectionId?: string
}

export interface CustomQueryUpdateInput {
  name: string
  sql: string
  /** Defaults to false when omitted by the Data Manager producer. */
  isVirtualTable?: boolean
  connectionId?: string
}

export interface CustomQuerySummary {
  id: string
  name: string
  isVirtualTable: boolean
  connectionId: string | null
  createdAt: string | null
  updatedAt: string
}

export interface CustomQueryDefinition extends CustomQuerySummary {
  sql: string
}

export type ImportSource =
  | {
      type: "SQL"
      /** SELECT query executed against the current app's managed Data Source. */
      query: string
    }
  | {
      type: "CSV"
      /** File key returned by the upload endpoint. */
      fileKey: string
      /** CSV separator. Defaults to comma. */
      separator?: string
    }

export interface ImportTarget {
  /** Target table name in the current app's managed Data Source, at most 255 characters. */
  tableName: string
  /** REPLACE truncates first, APPEND inserts, and UPSERT inserts or updates. */
  mode: "REPLACE" | "APPEND" | "UPSERT"
  /** Columns used to match existing rows in UPSERT mode. */
  upsertKeyColumns?: string[]
}

export interface ImportProcessing {
  /** CHUNKED is parallel and default; STREAMING uses one worker. */
  mode?: "CHUNKED" | "STREAMING"
  /** Column used to order and split CHUNKED work. */
  orderColumn?: string
  /** Rows per chunk. Defaults to 10000. */
  chunkSize?: number
}

export interface ImportInput {
  /** Optional identifier used when importing a definition from the legacy platform. */
  legacyId?: number
  /** Display name of the reusable import definition. */
  name: string
  /** SQL or uploaded CSV source read by the import. */
  source: ImportSource
  /** Destination table and write behavior. */
  target: ImportTarget
  /** Chunking strategy. Defaults to CHUNKED with chunks of 10000 rows. */
  processing?: ImportProcessing
  /** Optional recurring schedule. Omission disables scheduling. */
  schedule?: ImportSchedule
  /** Optional source-to-target column mapping. */
  columnMappings?: ImportColumnMapping[]
}

export interface ImportSchedule {
  /** Cron expression evaluated by the Data Manager scheduler. */
  cron?: string
  /** Whether the schedule is active. Defaults to false. */
  enabled?: boolean
}

export interface ImportColumnMapping {
  /** Column name in the source rows. */
  source: string
  /** Column name in the target table. */
  target: string
  /** Optional conversion type applied while importing. */
  type?: string | null
}

export interface ImportDefinition {
  id: string
  /** Legacy identifier when the import was migrated from the previous platform. */
  legacyId: number | null
  name: string
  source: ImportSourceResponse
  target: Required<Pick<ImportTarget, "tableName" | "mode">> & {
    upsertKeyColumns: string[] | null
  }
  processing: {
    mode: "CHUNKED" | "STREAMING"
    orderColumn: string | null
    chunkSize: number
  }
  schedule: {
    cron: string | null
    enabled: boolean
  }
  columnMappings: ImportColumnMapping[] | null
  createdAt: string
  updatedAt: string
}

export type ImportSourceResponse =
  { type: "SQL"; query: string } | { type: "CSV"; fileKey: string; separator: string }

export interface ImportExecution {
  id: string
  importDefinitionId: string
  /** Definition name captured for display, when available. */
  importName: string | null
  status:
    | "PENDING"
    | "PREPARING"
    | "RUNNING"
    | "COMPLETED"
    | "PARTIALLY_COMPLETED"
    | "FAILED"
    | "CANCELLED"
  triggerType: "MANUAL" | "SCHEDULED" | "API"
  totalChunks: number | null
  completedChunks: number
  failedChunks: number
  progressPercent: number | null
  rowsTotal: number | null
  rowsProcessed: number
  queuedAt: string
  startedAt: string | null
  completedAt: string | null
  durationSeconds: number | null
  errorMessage: string | null
}

/**
 * Once confirmed, `TEMPORARY` expires seven days after the upload request and `PERMANENT` never
 * does. Each kind has its own quota in the app and its own quota per owner; a file without an
 * owner counts only toward the app's.
 */
export type FileKind = "TEMPORARY" | "PERMANENT"

/**
 * Who gets a read link: `PRIVATE` the owner only, `RESTRICTED` the owner or a Server Function of
 * the app running for a user (a public execution does not), `APP` anyone with `FILE_READ` on the
 * app. A file without an owner is always `APP`.
 */
export type FileVisibility = "PRIVATE" | "RESTRICTED" | "APP"

/** `PENDING` until the upload is confirmed; only `READY` files can be read. */
export type FileStatus = "PENDING" | "READY" | "DELETED"

export type FileCreator = "USER" | "FUNCTION"

export interface FileUploadInput {
  /** Original file name, at most 255 characters and without control characters. */
  name: string
  /** Media type such as `image/png`; storage serves the file back with it. */
  contentType: string
  /** Exact size in bytes. The upload link is signed with it, so storage refuses any other size. */
  sizeBytes: number
  kind: FileKind
  visibility: FileVisibility
  /**
   * Server Functions only: the file belongs to the app instead of the token's user, and must be
   * `APP`. Any other caller gets `400 INVALID_FILE_REQUEST`.
   */
  appOwned?: boolean
}

/** A `PENDING` file and the signed link that takes its bytes. */
export interface FileUpload {
  fileId: string
  /** Signed storage URL. It authorizes the upload by itself, so it is never logged. */
  uploadUrl: string
  /** HTTP method the upload must use. */
  uploadMethod: string
  /** Headers the upload must repeat exactly, because the link is signed with them. */
  uploadHeaders: Record<string, string>
  /** When the link stops accepting the upload. */
  expiresAt: string
}

export interface FileMetadata {
  id: string
  name: string
  contentType: string
  sizeBytes: number
  kind: FileKind
  visibility: FileVisibility
  status: FileStatus
  /**
   * Null for a file of the app: one a Server Function uploaded with `appOwned`, or uploaded by a
   * Server Function running without a user, such as a public execution.
   */
  ownerUserId: string | null
  createdBy: FileCreator
  createdAt: string
  /** Null while the file is `PENDING`. */
  confirmedAt: string | null
  /**
   * When the file stops answering: 24 hours after the request while `PENDING`, of either kind.
   * Null only for a confirmed `PERMANENT` file.
   */
  expiresAt: string | null
}

export interface FileReadUrlOptions {
  /**
   * Requested link validity. Only `APP` files get more than the service default, up to its
   * ceiling; `expiresAt` in the response carries the validity actually granted.
   */
  expiresInSeconds?: number
}

export interface FileReadUrl {
  /** Signed storage URL that opens the file by itself, so it is never logged. */
  url: string
  expiresAt: string
}

/**
 * One item per distinct `fileId`, in the order asked. A file the caller cannot read, for any
 * reason, comes with `errorCode` (`NOT_FOUND`) instead of a link, without failing the others.
 */
export type FileReadUrlItem =
  { fileId: string; url: string; expiresAt: string } | { fileId: string; errorCode: string }

export interface FileReadUrls {
  results: FileReadUrlItem[]
}

export interface AgentInput {
  /** Agent name, 3 to 255 characters. */
  name: string
  /** Optional description, at most 1000 characters. */
  description?: string
  /** System instructions used for the agent. */
  instructions?: string
  /** Complete list of Function UUIDs available to the agent. */
  functionIds?: string[]
  /** Shared provider connection used by the agent. */
  connectionId?: string
  /**
   * @deprecated The platform ignores the agent-level flag: autonomy is asked per chat
   * through `AgentTaskCreateInput.autonomous`. Accepted and stored for compatibility.
   */
  autonomous?: boolean
}

export interface AgentDefinition extends AgentInput {
  id: string
  functionIds: string[]
  autonomous: boolean
  createdAt: string
  updatedAt: string
}

export interface AgentUpdateItem {
  id: string
  /** Complete replacement. Omitted optionals are reset by the Functions service. */
  update: AgentInput
}

export interface AgentBulkDeleteResult {
  deleted: string[]
  notFound: string[]
  deletedCount: number
}

export interface WorkflowInput {
  /** Workflow name, 3 to 255 characters. */
  name: string
  /** Complete workflow definition including steps, conditions, context, and goto targets. */
  definition: Record<string, unknown>
}

export interface WorkflowDefinition extends WorkflowInput {
  id: string
  tenantId: string
  appId: string | null
  createdAt: string
  updatedAt: string
}

export interface WorkflowSummary {
  id: string
  tenantId: string
  appId: string | null
  name: string
  createdAt: string
  updatedAt: string
}

export interface WorkflowExecution {
  id: string
  tenantId: string
  appId: string | null
  workflowId: string
  triggerType: "MANUAL" | "SCHEDULED"
  triggeredBy: string | null
  status: "PENDING" | "RUNNING" | "SUCCESS" | "FAILED" | "CANCELLED"
  currentStepId: string | null
  context: Record<string, JsonValue> | null
  errorMessage: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export interface IntegrationResourceParam {
  type: string
  required: boolean
  defaultValue: JsonValue
  description: string | null
}

export interface IntegrationResourceInput {
  /** Template config UUID that owns the resource. */
  templateConfigId: string
  /** Resource name, unique per tenant and at most 100 characters. */
  name: string
  /** HTTP method used by the resource. */
  method: string
  /** Endpoint with optional `{{params.name}}` placeholders. */
  endpoint: string
  /** Optional request body containing placeholders. */
  body?: Record<string, JsonValue>
  /** Optional parameter schema. */
  params?: Record<string, IntegrationResourceParam>
}

export type IntegrationResourceUpdateInput = Omit<IntegrationResourceInput, "templateConfigId">

export interface IntegrationResource {
  id: string
  tenantId: string
  templateConfigId: string
  name: string
  method: string
  endpoint: string
  body: Record<string, JsonValue> | null
  params: Record<string, IntegrationResourceParam>
  createdAt: string
  updatedAt: string
}

export interface IntegrationResourceSummary {
  id: string
  name: string
  method: string
  endpoint: string
}

export type IntegrationProxyMode = "OPEN" | "RESOURCE_ONLY"
export type IntegrationTemplateType = "GENERIC_AUTH" | "PROVIDER"
export type IntegrationConnectionStatus = "unchecked" | "connected" | "error"

export interface IntegrationTemplateSummary {
  id: string
  name: string
  baseUrl: string | null
  proxyMode: IntegrationProxyMode
  logoUrl: string | null
  templateType: IntegrationTemplateType
}

export interface IntegrationTokenExtraction {
  source: string | null
  path: string | null
  name: string | null
}

export interface IntegrationLoginConfig {
  url: string | null
  method: string | null
  headers: Record<string, JsonValue> | null
  query_params: Record<string, JsonValue> | null
  body_form: Record<string, JsonValue> | null
  body: Record<string, JsonValue> | null
  token_extraction: IntegrationTokenExtraction | null
  token_ttl_seconds: number | null
}

export interface IntegrationCredentialRule {
  placement: "HEADER" | "QUERY" | "COOKIE" | "BODY" | "BASIC" | null
  name: string | null
  path: string | null
  value: string | null
}

export interface IntegrationRequestConfig {
  headers: Record<string, JsonValue> | null
  credential_rules: IntegrationCredentialRule[] | null
}

export interface IntegrationFieldSchema {
  key: string
  label: string
  type: "url" | "text" | "secret"
  required: boolean
  placeholder: string | null
  default: string | null
}

/** Inline field authoring shape. The producer stores an omitted `placeholder` or `default` as null. */
export type IntegrationFieldSchemaInput = Omit<IntegrationFieldSchema, "placeholder" | "default"> &
  Partial<Pick<IntegrationFieldSchema, "placeholder" | "default">>

export interface IntegrationTemplate extends IntegrationTemplateSummary {
  loginConfig: IntegrationLoginConfig | null
  requestConfig: IntegrationRequestConfig
  fieldsSchema: IntegrationFieldSchema[]
  documentationUrl: string | null
}

export interface IntegrationExecution {
  id: string
  templateConfigId: string
  appId: string | null
  method: string
  endpoint: string
  requestBody: JsonValue
  responseStatus: number | null
  responseBody: JsonValue
  durationMs: number | null
  success: boolean
  errorMessage: string | null
  source: string | null
  createdAt: string
}

export type CopilotProvider = "ANTHROPIC" | "OPENAI" | "GOOGLE" | (string & {})

/** Execution runtime a chat is born on. Absent means the Copilot server default. */
export type AgentTaskRuntime = "T3" | "RUNNER"

/** Credential scope a call or a chat resolves against. Absent means the Copilot server default. */
export type AgentCredentialScope = "ACCOUNT"

export interface AgentTaskCreateInput {
  /** Optional title, at most 255 characters. */
  title?: string
  /** Model harness accepted by Copilot, for example CLAUDE or CODEX. */
  agentType: string
  /** Optional business agent UUID. */
  agentId?: string
  /** Optional reasoning setting supported by the selected model. */
  reasoningEffort?: string
  /** Optional runtime. Core never defaults it; the concrete SDK decides what to send. */
  runtime?: AgentTaskRuntime
  /** Optional credential scope. Core never defaults it; the concrete SDK decides what to send. */
  scope?: AgentCredentialScope
  /** Owner for an on-behalf chat. Requires AGENT_WRITE in the current app. */
  userId?: string
  /**
   * The workspace whose included AI pays for the chat: a UUID names a workspace of the new Mitra, a
   * positive integer one of the old Mitra. The Copilot binds it to the chat once and refuses a
   * person who is not a developer of it. Absent, the person's own rule applies. A T3 chat can only
   * be bound here: the Copilot refuses the bind by message for it.
   */
  workspaceId?: string | number
  /**
   * Opens an ownerless chat that belongs to the named agent. Requires AGENT_WRITE and an
   * agent holding a connection; mutually exclusive with `userId`.
   */
  autonomous?: boolean
  /**
   * The chat's own instructions, added to the agent's, at most 32,768 characters. They are set
   * at creation: a chat opened without them (or with blank text) can never get them later, and
   * `agentTasks.setInstructions` refuses it with 409 `TASK_INSTRUCTIONS_NEED_A_NEW_CHAT`, unless
   * it was created with a `folderKey`. To give a chat instructions later, open it with some text
   * or with a `folderKey`.
   */
  instructions?: string
  /**
   * Names the chat's folder on the box: 1 to 64 characters of `[A-Za-z0-9_-]`, refused with 400
   * otherwise, and fixed once the chat exists. Chats created with the same key for the same app,
   * agent and owner share one folder and one set of instructions: `instructions` sent here
   * replaces the text of all of them, and a chat created without `instructions` takes the text
   * the others have. The files are shared only among the chats that run on the same box (same
   * person, app, provider harness and credential profile): chats with the same key on different
   * boxes share the instructions but not the files. A chat with a key always has its own folder,
   * so its `instructions` come back `""` when there is no text and `agentTasks.setInstructions`
   * accepts it. An ownerless chat shares with no other.
   */
  folderKey?: string
}

export interface AgentTask {
  id: string
  appId: string | null
  agentId: string | null
  userId: string | null
  title: string | null
  agentType: string
  reasoningEffort: string | null
  /** Absent on a Copilot that predates credential scopes; null on a task without one. */
  scope?: AgentCredentialScope | null
  archived: boolean
  createdAt: string | null
  updatedAt: string
  /**
   * Where the chat's turn stands. Only `get` carries it, and only for a chat on an agent box:
   * absent from the listing, from the writes, from a chat on another runtime and from a Copilot
   * that predates it.
   */
  turn?: AgentTaskTurn | null
  /**
   * The chat's own instructions. Absent on a chat created without them, which never has them,
   * unless it was created with a `folderKey`: that one always carries them, `""` or the text its
   * folder already had. Also absent from the listing and from a Copilot that predates them. `""`
   * on a chat whose text was cleared, which can get text again. A value that is not text is left
   * out, with no error. Absent from the `rename` answer too, even on a chat that has them.
   */
  instructions?: string
  /**
   * The folder key the chat was created with, which never changes. Absent on a chat created
   * without one and from a Copilot that predates it; the listing may leave it out. A value that
   * is not text is left out, with no error.
   */
  folderKey?: string
}

/**
 * Where a chat's turn stands, as the Copilot reads it without the live session. The two readings
 * behind it are not of the same instant: a turn that ends between them can show as `RUNNING` and
 * as `lastTurn` in one answer, and the next read is right.
 */
export interface AgentTaskTurn {
  /**
   * `RUNNING` with a box holding a message, `QUEUED` with messages waiting and none running,
   * `IDLE` otherwise. Open to other strings so a state the Copilot adds later still compiles.
   */
  state: "RUNNING" | "QUEUED" | "IDLE" | (string & {})
  /** The message that opened the turn that runs; null outside `RUNNING`. */
  currentTurnId: string | null
  /** Messages waiting for a box to take them. */
  queuedCount: number
  /** The turn that last reached a final state; null when none did, or after the retention took it. */
  lastTurn: AgentTaskLastTurn | null
}

export interface AgentTaskLastTurn {
  /** The message that opened the turn. */
  turnId: string
  /** Every message the turn closed, oldest first: more than one when it took steers. */
  messageIds: string[]
  status: "COMPLETED" | "INTERRUPTED" | "FAILED" | "REJECTED" | "EXPIRED" | "LOST" | (string & {})
  /** The reason the box closed the turn with; null on a turn that ended with an error or never ran. */
  finishReason: string | null
  /** Not a closed set: an unknown value is a generic error. Null on an end without an error. */
  errorCode: string | null
  /** ISO instant a box took the turn's first message; null for a message no box took. */
  startedAt: string | null
  /** ISO instant; null on a turn that ended before the Copilot recorded it. */
  endedAt: string | null
}

/** One chat of `agentTasks.turnStates`; `turn` is null for a chat that does not run on an agent box. */
export interface AgentTaskTurnStateEntry {
  taskId: string
  turn: AgentTaskTurn | null
}

export interface AgentTaskListOptions extends PageOptions {
  /** Include archived chats. Defaults to false. */
  archived?: boolean
  /** Restrict to chats for one business agent. */
  agentId?: string
  /** Search chat titles. */
  search?: string
  /** Read another user's chats. Requires AGENT_WRITE in the current app. */
  userId?: string
}

export type AgentTaskInput =
  | {
      type: "message"
      content: string
      agentType?: string
      reasoningEffort?: string
      /**
       * Binds the chat to this workspace when it has none yet, as `AgentTaskCreateInput.workspaceId`.
       * A chat bound to another workspace refuses the message with 409, and so do a T3 chat and a
       * chat that already has messages: only a runner chat that has not started is bound here.
       */
      workspaceId?: string | number
      /**
       * With a turn running, as T3's composer: `queue` puts the message in T3's queue behind it and
       * `steer` takes it into the running turn. A box given none lets T3 decide. The Copilot passes
       * it to the box and steers a message sent without one.
       */
      mode?: "queue" | "steer"
      /**
       * Text from outside the chat, such as another agent's answer: the box runs its turn without
       * writes, network or web search, keeping only the Mitra MCP. Only a box that announces
       * `sealedTurns` on its hello takes it; the Copilot does not carry it, so the session and
       * `sendInput` refuse it with `SEALED_TURN_UNSUPPORTED` instead of running the turn open.
       */
      sealed?: boolean
      /**
       * The id the box echoes on the frames that take the message (`stepStart`, `steer`,
       * `messageQueued`) and the history item of the question carries. The session sends the one
       * `send` returned, to the box and to the Copilot, which keeps it and hands it to the box.
       */
      clientMessageId?: string
    }
  | { type: "interrupt" }
  | { type: "approval_response"; approved: boolean }
  /**
   * The answer to a `user_input_request` the box forwards from T3 mid-turn (a `raw` event whose
   * payload is T3's item). Same shape as T3's own command; only the box's direct channel takes it.
   */
  | {
      type: "runtime-request.respond"
      requestId: string
      answers: Record<string, unknown>
      attachmentsByQuestionId?: Record<string, unknown>
    }
  /** Stops one subagent, as T3's own `subagent.stop`; only the box channel takes it. */
  | { type: "subagent.stop"; subagentId: string }
  /** Takes a message out of T3's queue, named by its `clientMessageId`; only the box takes it. */
  | { type: "queued-run.cancel"; clientMessageId: string }
  /** Changes the text of a message in T3's queue; only the box channel takes it. */
  | { type: "queued-run.edit"; clientMessageId: string; text: string }
  /** Moves a message from T3's queue into the running turn, as T3's own Steer on a queued message. */
  | { type: "queued-message.promote-to-steer"; clientMessageId: string }
  /** Lets T3's queue go on after a Stop held it, as T3's own `queue.resume`. */
  | { type: "queue.resume" }

export interface AgentTaskEvent {
  /** Event names are open and can grow without a client release. */
  type: string
  payload: unknown
  timestamp: number
  /** Present only on persisted structural events; live deltas omit it. */
  sequence?: number
}

/** Where the Copilot serves a chat on its box, and how far that box's log went when it answered. */
export interface AgentTaskChannel {
  /** Box socket address. The query carries a short-lived grant, so it is never logged or reused. */
  wsUrl: string
  /** Last sequence in the box log, 0 when the box reported none. */
  lastSequence: number
  /**
   * Which box log the chat is on now, counted by the Copilot: a box that comes up without the
   * log starts a new one. The `boxLog` of the history items. Absent from an older Copilot.
   */
  boxLog?: number
}

/** One call to the provider inside a turn, or one model's total when the source gives only that. */
export interface AgentTurnUsageRequest {
  model?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
}

/**
 * What one Agent turn consumed. `inputTokens` is the input without cache, as in the legacy
 * platform: cache reads and writes are counted apart in `cacheReadTokens` and
 * `cacheCreationTokens`. Codex sends no cost and no cache writes.
 */
export interface AgentTurnUsage {
  inputTokens: number
  outputTokens: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
  model?: string
  provider?: string
  /** Cost of this turn in USD. */
  costUsd?: number
  /** Cost the provider reported for its whole session so far, in USD. */
  costUsdRaw?: number
  costSource?: string
  /** Provider calls made in the turn. */
  requestCount?: number
  requests?: AgentTurnUsageRequest[]
  /**
   * How the turn's credential was billed. Open to other strings so a mode the Copilot adds later
   * reaches the caller instead of being dropped. Only the Copilot's record has it, so it shows
   * in the history and in a recovered turn, never in the live `turnEnd`.
   */
  authMode?: "subscription" | "api_key" | "included_ai" | "custom" | "unknown" | (string & {})
  /** Provider time, sent by the box in `stepFinish`: live in `turnEnd` and in the history. */
  durationMs?: number
  /**
   * The person's message that opened the turn. Only the Copilot's record has it, so it shows in
   * the history and in a recovered turn, never in the live `turnEnd`.
   */
  requestMessageId?: string
  /**
   * Tokens occupying the chat's context window at the end of the turn: the prompt of the last
   * request of the main conversation, cache included, subagents excluded. Sent by the box in
   * `stepFinish`: live in `turnEnd` and in the history. Absent from older boxes and older turns.
   */
  contextTokens?: number
  /**
   * Size of the model's context window, in tokens, always positive. Sent by the box in
   * `stepFinish`: live in `turnEnd` and in the history. Absent when the box does not know it, and
   * from older boxes and older turns.
   */
  contextWindow?: number
}

/** One time the provider compacted the conversation's context during a turn, as the box sent it. */
export interface AgentTurnCompaction {
  /**
   * `manual` when the person asked for it, `auto` when the provider did it because the context
   * filled up. Open to other strings so a trigger the box adds later still compiles.
   */
  trigger: "auto" | "manual" | (string & {})
  /** The context's size before it, in tokens; null when the provider reports none. */
  tokensBefore: number | null
  tokensAfter: number | null
  /** ISO instant the compaction finished; null when the box did not say. */
  at: string | null
}

export interface AgentMessage {
  id: string
  sender: string
  /**
   * `TEXT`, `ERROR`, `TOOL_USE`; asked with `kinds: "all"`, also `REASONING`, `SUBAGENT_TEXT`,
   * `APPROVAL`, `USER_INPUT_REQUEST` and `NOTIFICATION`; with `include: "plan"`, also `PLAN`.
   */
  type: string
  content: string
  createdAt: string
  /** Present on the Agent message that closed a turn, when the Copilot recorded its usage. */
  usage?: AgentTurnUsage
  /**
   * The box log's sequence of the row's first chunk, the same as its live event; absent on older
   * rows.
   */
  sequence?: number
  /** The box log's sequence of the row's last chunk, only when the row came in more than one. */
  lastSequence?: number
  /** Which box log `sequence` counts in; absent on older rows. */
  boxLog?: number
  /** T3's id of the item the row holds. */
  itemId?: string
  /** On a subagent's own reasoning, text or tool: the tool call that spawned the subagent. */
  parentToolId?: string
  /** On the person's message: the `clientMessageId` it went out with. */
  clientMessageId?: string
  /** On a tool call that spawned a subagent: its last state, as the box sent it. */
  subagent?: Partial<AgentSubagentFrame>
  /** On the row that closed a turn: the reason the box ended it with. */
  reason?: string
}

/**
 * A subagent's state as the box sends it in a `subagentUpdate` frame. The Copilot keeps the last
 * one on the rows of the tool call that spawned the subagent.
 */
export interface AgentSubagentFrame {
  /** The tool call that spawned the subagent. */
  toolId: string
  subagentId: string
  status: string
  progress?: string
  /** As the box sent it: epoch milliseconds or an ISO string. */
  startedAt?: number | string
  endedAt?: number | string
  childThreadId?: string
}

export interface AgentModel {
  model: string
  name: string
  provider: CopilotProvider
  agentType: string
  reasoningOptions: string[]
  /** Name the person chose for a custom provider; null on built-in models. Absent on an older Copilot. */
  providerName?: string | null
}

/**
 * A provider the next turn can run on, with the models the catalog offers on it and the last
 * subscription reading of the person's login.
 */
export interface AgentReadyProvider {
  provider: CopilotProvider
  /** Name the person chose for a custom provider; null on a built-in one. */
  providerName: string | null
  /** The catalog's models of this provider, in the catalog's order. */
  models: AgentModel[]
  /**
   * The same reading `usage(provider)` answers; null on an API key, before a turn reported a
   * window, on a custom provider, which has no subscription, and when the Copilot could not read it.
   */
  usage: CredentialUsage | null
}

export interface AiProviders {
  activeEngine: "FREE" | "CLAUDE" | "CODEX" | "CUSTOM" | "OPENCODE" | (string & {})
  includedAiAvailable: boolean
  includedAiQuota: IncludedAiQuota | null
  activeCustomProviderId: string | null
  customProviders: AgentConnectionCustomProvider[]
  opencode: OpencodeAiProvider
  /** Null when ineligible; absent on a Copilot that predates managed profiles. */
  managedAiProfile?: ManagedAiProfile | null
}

export interface IncludedAiQuota {
  planCode: string
  /** Omitted when no window is exhausted. */
  blockingWindow?: "DAY" | "MONTH" | (string & {})
  /** A window the plan does not have is omitted, never null. */
  windows: { day?: IncludedAiQuotaWindow; month?: IncludedAiQuotaWindow }
  /** Omitted when no token reading is available. */
  remainingTokens?: number
}

export interface IncludedAiQuotaWindow {
  limit: number
  left: number
  leftCenticredits: number
  resetsAt: string
}

export interface OpencodeAiProvider {
  connected: boolean
  presetId: string | null
  presetName: string | null
  authMethod: "API_KEY" | "ENDPOINT" | (string & {}) | null
  providerId: string | null
  baseUrl: string | null
  models: string[] | null
}

export interface ManagedAiProfile {
  profile: "IMMERSION" | (string & {})
  agentType: "IMMERSION" | (string & {})
  selectionMode: "FORCED" | (string & {})
  model: string
  requiredScope: "ACCOUNT" | (string & {})
}

export interface CredentialStatus {
  provider: CopilotProvider
  connected: boolean
  credentialType: string | null
  accountEmail: string | null
  maskedApiKey: string | null
}

/** One window of a provider subscription. `resetsAt` and `windowSeconds` are null when the harness did not state them. */
export interface CredentialUsageWindow {
  /**
   * Stable name in UPPER_SNAKE: FIVE_HOUR, WEEKLY, WEEKLY_OPUS, or the provider's own. A Codex
   * bucket other than the account's own carries its limit id as a suffix (FIVE_HOUR_GPT_5_5_PRO).
   */
  kind: string
  /** Share of the window already consumed, 0 to 100. */
  usedPercent: number
  /** ISO instant the window resets. */
  resetsAt: string | null
  windowSeconds: number | null
}

/**
 * Every window of a provider subscription as chats on that credential last reported it, with the
 * provider's own status (Claude: `allowed`, `allowed_warning` or `rejected`; Codex: the limit it
 * says was reached, or null). Claude reports every window at once. Codex reports only what changed,
 * so each of its windows is the last one reported for that kind, a window past its reset is dropped,
 * and the status is the one of the last event, whichever bucket sent it.
 */
export interface CredentialUsage {
  harness: "claude" | "codex" | (string & {})
  /** ISO instant the harness reported this reading. */
  observedAt: string
  status: string | null
  windows: CredentialUsageWindow[]
}

export interface OAuthStartResult {
  authUrl: string
  state: string
}

export interface OAuthExchangeInput {
  /** Authorization code returned by the provider. */
  code: string
  /** Opaque state returned unchanged by `startOAuth`. */
  state: string
}

export interface AuthenticationResult {
  connected: boolean
  email: string | null
}

export interface DeviceAuthorization {
  deviceAuthId: string
  userCode: string
  verificationUri: string
  intervalSeconds: number
}

export interface AgentConnectionCreateInput {
  /** Connection name, at most 255 characters. */
  name: string
  /** Provider to connect during creation. Must be paired with `apiKey`. */
  provider?: CopilotProvider
  /** Write-only key. Must be paired with `provider`. */
  apiKey?: string
}

export interface ProviderCredentialStatus {
  provider: CopilotProvider
  connected: boolean
  credentialType: string | null
  accountEmail: string | null
}

export interface AgentConnectionCustomProviderInput {
  /**
   * Name the person chooses for the provider, unique within the connection, or within the
   * person's account on the credentials surface.
   */
  name: string
  /** OpenAI-compatible endpoint, http or https without a query string. */
  baseUrl: string
  /** Write-only key. Copilot never returns it. */
  apiKey: string
  /** 1 to 32 unique model ids served by the endpoint. */
  models: string[]
}

export interface AgentConnectionCustomProvider {
  id: string
  name: string
  baseUrl: string
  maskedApiKey: string
  models: string[]
}

export interface AgentConnection {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  credentials: ProviderCredentialStatus[]
  /** Absent on a Copilot that predates custom providers. */
  customProviders?: AgentConnectionCustomProvider[]
}

export interface MessageAccepted {
  /** Identifier assigned by Messenger to the accepted message. */
  messageId: string
}

/**
 * Email sent with the app's sender. There is no `from` because Messenger picks the sender from
 * the app in the token, and only the app's backend sends: a token exchanged from an api key or
 * the Server Function token. An app end-user token is refused with `403`. Recipient and content
 * rules, such as Messenger's cap on recipients across `to`, `cc` and `bcc`, are enforced there.
 */
export interface SendEmailInput {
  /** One address per entry. */
  to: string[]
  /** One address per entry. */
  cc?: string[]
  /** One address per entry. */
  bcc?: string[]
  replyTo?: string
  subject: string
  html: string
  /** Plain-text alternative for clients that do not render HTML. */
  text?: string
}

export interface AppContext {
  appId: string
  app: AppDefinition
  tables: SchemaTables[]
  functions: FunctionSummary[]
  functionsTotal: number
  functionsTruncated: boolean
  agents: AgentDefinition[]
  agentsTotal: number
  agentsTruncated: boolean
  files: string[]
  integrations: TemplateConfigSummary[]
  integrationsTotal: number
  integrationsTruncated: boolean
  connections: AgentConnection[]
}
