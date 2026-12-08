import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const ROLES = ['member', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ASSET_KINDS = ['input', 'output'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const JOB_STATUSES = ['queued', 'submitting', 'running', 'succeeded', 'failed', 'failed_unknown', 'timed_out'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const ASPECTS = ['9:16', '1:1'] as const;
/** Every ratio a job may store: 'auto' (follow the input) and the image models' ratios. A video Run is still limited to its model's own ratios. */
export const IMAGE_RATIOS = ['auto', '1:1', '9:16', '16:9', '3:4', '4:3', '2:3', '3:2', '4:5', '5:4', '21:9', '4:1', '1:4', '8:1', '1:8'] as const;
export const MODEL_KINDS = ['video', 'image'] as const;
export const PROVIDERS = ['fal', 'vertex', 'byteplus', 'mock'] as const;
/** What a job is for. `video` and `marketing` spend the company video budget; the rest share the image and apps budget (FEATURE_BUDGET). */
export const FEATURES = [
  'video', 'marketing', 'try_on', 'image', 'character_swap', 'model_swap', 'background_changer', 'reframe', 'image_upscale', 'face_swap',
  'background_remover', 'motion_control', 'media_optimizer', 'jewelry_try_on', 'lingerie_try_on', 'fashion_model', 'multi_angle', 'breed_swap', 'pet_portrait', 'mockup_pack', 'name_swap', 'pose_generator', 'product_recolor', 'listing_set', 'hook_effect', 'video_edit', 'print_fix', 'seamless_pattern', 'area_fix', 'angle_grid',
] as const;
/** The features under settings.features_monthly_cap_usd and the per-member USD caps (which count a Smart Remake too, packages/core/src/limits.ts). */
export const FEATURE_BUDGET = FEATURES.filter((f) => f !== 'video' && f !== 'marketing');
export const COST_KINDS = ['estimate', 'actual_adjustment', 'release', 'late_bill', 'bakeoff', 'manual_adjustment', 'invoice_diff', 'store_reassign', 'llm'] as const;
export type CostKind = (typeof COST_KINDS)[number];
export const VERDICTS = ['pass', 'fail'] as const;

/** The id of the "unassigned" team that migration 0002 seeds; users.team_id defaults to it. */
export const DEFAULT_TEAM_ID = 'team-unassigned';

export const WORKSPACE_ROLES = ['owner', 'member'] as const;
/** The company's workspace, which migration 0106 seeds and files every earlier row under (docs/WORKSPACES.md). */
export const COMPANY_WORKSPACE_ID = 'ws_vet';
export const ERP_PERSONAL_WORKSPACE = 'ws_erp_personal_video';
export const ERP_PERSONAL_USER = 'svc_erp_personal_video';

const tstz = (name: string) => timestamp(name, { withTimezone: true });
// The workspace a root row belongs to (docs/WORKSPACES.md §2). No default (phase 2b): an insert that names none fails instead of filing the row under the company.
const workspaceId = () =>
  text('workspace_id')
    .notNull()
    .references((): AnyPgColumn => workspaces.id, { onDelete: 'restrict' });
// The agent connection (api_tokens) a row was made through; null for a browser session (docs: plan "Connect AI", migration 0127).
const apiTokenId = () => text('api_token_id').references((): AnyPgColumn => apiTokens.id, { onDelete: 'restrict' });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const teams = pgTable(
  'teams',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    costCentreCode: text('cost_centre_code'),
    hidden: boolean('hidden').notNull().default(false),
    /** The page a member of this team lands on after login (apps/web lib/landing.ts); null lands on Create, as everyone did before. */
    defaultTool: text('default_tool'),
    /** A sales team (docs/BILLING.md): its month's costs past `freeMonthlyUsd` are billed to it, and its members run jobs only for its stores. */
    billable: boolean('billable').notNull().default(false),
    freeMonthlyUsd: numeric('free_monthly_usd', { precision: 12, scale: 4 }).notNull().default('20'),
    /** Left out of the real-user figures of the Admin reports, Costs and Usage (apps/web lib/real-users.ts), such as the engineering team; billing is unchanged. */
    excludedFromReports: boolean('excluded_from_reports').notNull().default(false),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('teams_default_tool_check', sql`${t.defaultTool} is null or ${t.defaultTool} in ('/explore', '/try-on', '/image-generation', '/create', '/marketing-studio', '/apps')`),
    check('teams_free_monthly_usd_check', sql`${t.freeMonthlyUsd} >= 0`),
  ],
);

// The code equals POD Studio's store_id.
export const stores = pgTable('stores', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  /** Closed (owner decision, 2026-11-11): out of every picker, its history kept; an Admin may reopen it. */
  hidden: boolean('hidden').notNull().default(false),
  /** Paused (owner decision, 2026-11-11): still in the pickers, after the open stores and marked as paused; an Admin resumes it with one click. */
  paused: boolean('paused').notNull().default(false),
  /** The store's brand kit (owner decision, 2026-11-04), added to Marketing Studio and Image Generation prompts on request; validated by the API (lib/brand.ts). */
  brandVoice: text('brand_voice'),
  brandColors: text('brand_colors').array().notNull().default(sql`'{}'`),
  brandTagline: text('brand_tagline'),
  workspaceId: workspaceId(),
  /** The team that owns the store (docs/BILLING.md); only a company store has one. */
  teamId: text('team_id').references(() => teams.id, { onDelete: 'set null' }),
  createdAt: tstz('created_at').notNull().defaultNow(),
  /** VET ERP's store code (e.g. BLACK-VOICE; owner decision, 2026-12-07): the one shared key between ERP and this app, set only by an Admin
   * (PUT /api/admin/stores/[id]/erp-code). Null: not linked to ERP. Never matched by name. */
  erpCode: text('erp_code').unique(),
}, (t) => [index('stores_workspace_id_idx').on(t.workspaceId), index('stores_team_id_idx').on(t.teamId)]);

// Property names follow better-auth's models; apps/web/src/lib/auth.ts maps its drizzle adapter onto these tables.
export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    role: text('role', { enum: ROLES }).notNull().default('member'),
    banned: boolean('banned').notNull().default(false),
    banReason: text('ban_reason'),
    banExpires: tstz('ban_expires'),
    emailVerified: boolean('email_verified').notNull().default(false),
    // Set with an Admin's temporary password; the app lets the user do nothing but change it (lib/session.ts, (app)/layout.tsx).
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    // better-auth's twoFactor plugin: set once the user confirms a TOTP code, asked only at email+password sign-in.
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
    image: text('image'),
    // A colour from the app's avatar palette (apps/web/src/lib/profile.ts), chosen by the user; null is the colour derived from the name.
    avatarColor: text('avatar_color'),
    // Set by an Admin: the user edits the motion presets and decides the members' proposals, as an Admin does (lib/session.ts).
    canEditTemplates: boolean('can_edit_templates').notNull().default(false),
    // Set by an Admin: an account for automation (the deploy Admin, test and demo accounts), listed apart from the staff on Admin Users.
    system: boolean('system').notNull().default(false),
    // Set by an Admin: a collaborator outside the company's Lark organisation, who can never link Lark and so gets no reminder to.
    outsideLark: boolean('outside_lark').notNull().default(false),
    // Set by an Admin who has it: a developer Admin may sign in as another user to see what they see (POST /api/admin/users/[id]/impersonate). Never granted by a migration.
    canImpersonate: boolean('can_impersonate').notNull().default(false),
    // Set when the user snoozes the satisfaction prompt: it stays hidden until then (lib/rating.ts).
    ratingSnoozedUntil: tstz('rating_snoozed_until'),
    // Set by an Admin (billsStoreTeam on PATCH /api/admin/users/[id]) on VET ERP's service member: from then on its ledger rows bill the team of the
    // row's store when that team is billed (docs/BILLING.md). Null: billed as any user. Never set by a migration.
    billsStoreTeamFrom: tstz('bills_store_team_from'),
    teamId: text('team_id')
      .notNull()
      .default(DEFAULT_TEAM_ID)
      .references(() => teams.id, { onDelete: 'restrict' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('users_email_key').on(sql`lower(${t.email})`),
    index('users_team_id_idx').on(t.teamId),
    check('users_role_check', sql`${t.role} in ('member', 'admin')`),
  ],
);

// A tenant (docs/WORKSPACES.md): its members see only its rows. Disabled (disabled_at set): it refuses its members' requests and keeps its data.
export const workspaces = pgTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    disabledAt: tstz('disabled_at'),
  },
  (t) => [uniqueIndex('workspaces_name_key').on(sql`lower(${t.name})`)],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: WORKSPACE_ROLES }).notNull(),
    addedBy: text('added_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index('workspace_members_user_id_idx').on(t.userId),
    check('workspace_members_role_check', sql`${t.role} in ('owner', 'member')`),
  ],
);

// An agent connection (Claude Code, OpenMausBot): it acts as its creator in one workspace, under the same team and company caps as a browser Run (apps/web/src/lib/agent-access.ts).
// A personal access token stores only the sha256 of its secret and may never expire (migration 0129); an OAuth connection (migration 0128) has no
// secret and never expires while refreshed.
export const API_TOKEN_KINDS = ['pat', 'oauth'] as const;
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    workspaceId: workspaceId(),
    kind: text('kind', { enum: API_TOKEN_KINDS }).notNull(),
    name: text('name').notNull(),
    secretHash: bytea('secret_hash').unique(),
    oauthClientId: text('oauth_client_id').references((): AnyPgColumn => oauthClients.id, { onDelete: 'restrict' }),
    expiresAt: tstz('expires_at'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastUsedAt: tstz('last_used_at'),
    lastUsedIp: text('last_used_ip'),
    revokedAt: tstz('revoked_at'),
    revokedBy: text('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    revokeReason: text('revoke_reason'),
    // A read-only connection may only read (lib/agent-access.ts agentGate): every write is refused with read_only.
    readOnly: boolean('read_only').notNull().default(false),
  },
  (t) => [
    index('api_tokens_user_id_idx').on(t.userId).where(sql`${t.revokedAt} is null`),
    check('api_tokens_kind_check', sql`${t.kind} in ('pat', 'oauth')`),
    check('api_tokens_name_check', sql`char_length(${t.name}) between 1 and 60`),
    check('api_tokens_pat_check', sql`${t.kind} <> 'pat' or ${t.secretHash} is not null`),
  ],
);

// One confirm token used by an agent (apps/web/src/lib/agent-access.ts): its nonce is single-use. A paid create stores its first answer here and replays it.
export const agentConfirms = pgTable('agent_confirms', {
  nonce: text('nonce').primaryKey(),
  apiTokenId: text('api_token_id')
    .notNull()
    .references(() => apiTokens.id, { onDelete: 'cascade' }),
  method: text('method').notNull(),
  path: text('path').notNull(),
  resultStatus: integer('result_status'),
  resultBody: jsonb('result_body'),
  createdAt: tstz('created_at').notNull().defaultNow(),
});

// An MCP client that registered itself (RFC 7591) to ask an Admin for a connection (apps/web/src/lib/oauth.ts): loopback redirects only. A client no
// Admin ever approved (first_consent_at null) is deleted after a day, and the oldest such client makes room once 200 wait.
export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    registeredIp: text('registered_ip'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    firstConsentAt: tstz('first_consent_at'),
  },
  (t) => [
    index('oauth_clients_pending_idx').on(t.createdAt).where(sql`${t.firstConsentAt} is null`),
    check('oauth_clients_name_check', sql`char_length(${t.name}) between 1 and 80`),
    check('oauth_clients_redirect_uris_check', sql`cardinality(${t.redirectUris}) between 1 and 3`),
  ],
);

// A single-use authorization code (5 minutes) for the connection an Admin just approved; only its sha256 is stored.
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: bytea('code_hash').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => oauthClients.id, { onDelete: 'cascade' }),
  apiTokenId: text('api_token_id')
    .notNull()
    .references(() => apiTokens.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  resource: text('resource'),
  expiresAt: tstz('expires_at').notNull(),
  usedAt: tstz('used_at'),
});

// An OAuth access token (`cvs_oat_`, one hour) of a connection; only its sha256 is stored.
export const oauthAccessTokens = pgTable(
  'oauth_access_tokens',
  {
    hash: bytea('hash').primaryKey(),
    apiTokenId: text('api_token_id')
      .notNull()
      .references(() => apiTokens.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [index('oauth_access_tokens_api_token_id_idx').on(t.apiTokenId)],
);

// An OAuth refresh token (`cvs_ort_`, 30 days from issue); only its sha256 is stored. A use rotates it: `used_at`, `replaced_by` (the new one's hash) and
// `grace`, the answer sealed with a key derived from this token, so a retry within 30 s gets the same pair; a later use revokes the connection.
export const oauthRefreshTokens = pgTable(
  'oauth_refresh_tokens',
  {
    hash: bytea('hash').primaryKey(),
    apiTokenId: text('api_token_id')
      .notNull()
      .references(() => apiTokens.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    usedAt: tstz('used_at'),
    replacedBy: bytea('replaced_by'),
    grace: text('grace'),
  },
  (t) => [index('oauth_refresh_tokens_api_token_id_idx').on(t.apiTokenId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: tstz('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    impersonatedBy: text('impersonated_by'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: tstz('access_token_expires_at'),
    refreshTokenExpiresAt: tstz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('accounts_user_id_idx').on(t.userId)],
);

export const verifications = pgTable(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('verifications_identifier_idx').on(t.identifier)],
);

// A WebAuthn credential of @better-auth/passkey; the JS keys are the plugin's field names. Only a signed-in user adds one.
export const passkeys = pgTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    publicKey: text('public_key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialID: text('credential_id').notNull().unique(),
    // The WebAuthn signature counter is a uint32, past the range of integer.
    counter: bigint('counter', { mode: 'number' }).notNull(),
    deviceType: text('device_type').notNull(),
    backedUp: boolean('backed_up').notNull(),
    transports: text('transports'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    aaguid: text('aaguid'),
  },
  (t) => [index('passkeys_user_id_idx').on(t.userId)],
);

// The TOTP secret and backup codes of better-auth's twoFactor plugin, both encrypted with BETTER_AUTH_SECRET; one row per user.
export const twoFactors = pgTable(
  'two_factors',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    verified: boolean('verified').notNull().default(true),
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: tstz('locked_until'),
  },
  (t) => [uniqueIndex('two_factors_user_id_key').on(t.userId)],
);

// An uploaded input image or video, or a generated output; the bytes live in MinIO under s3Key.
export const assets = pgTable(
  'assets',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: ASSET_KINDS }).notNull(),
    s3Key: text('s3_key').notNull().unique(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    /** The length of an input video (Motion Control's reference), read from its MP4/MOV header at upload; null for images and outputs. */
    durationMs: integer('duration_ms'),
    /** The store chosen on the page an input was uploaded from, for the uploaded-photos picker's store filter; null when none was chosen. */
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    /** The hex SHA-256 of an input's bytes: an upload of a file the owner already has reuses that asset, and the uploaded-photos picker shows each file once.
     * Null until hashed (an upload hashes at once; the worker hashes older inputs, apps/worker/src/asset-dedupe.ts). */
    sha256: text('sha256'),
    /** The form slot an input was uploaded or first used for (lib/upload-slots.ts: garment, model, product...), for the uploaded-photos picker's tabs; null when unknown. */
    slot: text('slot'),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    deletedAt: tstz('deleted_at'),
  },
  (t) => [
    index('assets_owner_id_idx').on(t.ownerId),
    index('assets_workspace_id_created_at_idx').on(t.workspaceId, t.createdAt.desc().nullsFirst()),
    index('assets_owner_id_sha256_idx').on(t.ownerId, t.sha256),
    index('assets_owner_id_store_id_created_at_idx').on(t.ownerId, t.storeId, t.createdAt),
    check('assets_kind_check', sql`${t.kind} in ('input', 'output')`),
  ],
);

export const PRESET_FEATURES = ['video', 'image'] as const;
/** The picker sections, in display order: print-on-demand products, products in general, fashion models. */
export const PRESET_GROUPS = ['pod', 'product', 'fashion'] as const;

export const presets = pgTable(
  'presets',
  {
    id: text('id').primaryKey(),
    /** Vietnamese UI label. */
    label: text('label').notNull(),
    /** English prompt: the whole prompt of a Create video Run, or a style added to the member's prompt on Image Generation. */
    prompt: text('prompt').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    isBakeoffSafe: boolean('is_bakeoff_safe').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    /** The page it belongs to: a motion preset on Create (`video`) or a style on Image Generation (`image`). */
    feature: text('feature', { enum: PRESET_FEATURES }).notNull().default('video'),
    /** The picker section it shows under; a preset added later (or an approved proposal) lands in `product` until an editor moves it. */
    group: text('group', { enum: PRESET_GROUPS }).notNull().default('product'),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [check('presets_feature_check', sql`${t.feature} in ('video', 'image')`), check('presets_group_check', sql`${t.group} in ('pod', 'product', 'fashion')`)],
);

export const PROPOSAL_STATUSES = ['pending', 'approved', 'rejected'] as const;

// A member's proposed change to a preset, or a new preset when preset_id is null. One Admin or template editor approves it, which applies it, or rejects it.
export const presetProposals = pgTable(
  'preset_proposals',
  {
    id: text('id').primaryKey(),
    presetId: text('preset_id').references(() => presets.id, { onDelete: 'restrict' }),
    /** The preset's updated_at when proposed: an approval is refused once the preset was changed since, so it never undoes a newer edit. */
    baseUpdatedAt: tstz('base_updated_at'),
    /** A null value is left as it is; a new preset needs a label and a prompt. */
    label: text('label'),
    prompt: text('prompt'),
    enabled: boolean('enabled'),
    sortOrder: integer('sort_order'),
    /** The preset's feature (presets.feature): given for a new preset, the named preset's otherwise. */
    feature: text('feature', { enum: PRESET_FEATURES }).notNull().default('video'),
    note: text('note'),
    proposedBy: text('proposed_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status', { enum: PROPOSAL_STATUSES }).notNull().default('pending'),
    decidedBy: text('decided_by').references(() => users.id, { onDelete: 'restrict' }),
    decidedAt: tstz('decided_at'),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('preset_proposals_status_idx').on(t.status, t.createdAt),
    index('preset_proposals_proposed_by_idx').on(t.proposedBy),
    check('preset_proposals_status_check', sql`${t.status} in ('pending', 'approved', 'rejected')`),
    check('preset_proposals_feature_check', sql`${t.feature} in ('video', 'image')`),
    check('preset_proposals_new_check', sql`${t.presetId} is not null or (${t.label} is not null and ${t.prompt} is not null)`),
    check('preset_proposals_base_check', sql`(${t.presetId} is null) = (${t.baseUpdatedAt} is null)`),
    check('preset_proposals_decided_check', sql`(${t.status} = 'pending') = (${t.decidedBy} is null) and (${t.status} = 'pending') = (${t.decidedAt} is null)`),
  ],
);

// The limits and price are NULL (or empty) until B.1 records them from the provider schema; such a model cannot be enabled.
// A video model is priced per second (usd_per_second); an image model per image and resolution (image_prices), and has no durations.
export const modelConfigs = pgTable(
  'model_configs',
  {
    id: text('id').primaryKey(),
    provider: text('provider', { enum: PROVIDERS }).notNull(),
    /** The provider's model path. */
    endpoint: text('endpoint').notNull(),
    label: text('label').notNull(),
    kind: text('kind', { enum: MODEL_KINDS }).notNull().default('video'),
    /** The job features that may use this model. */
    features: text('features').array().notNull().default(sql`'{video}'`),
    ratios: text('ratios').array().notNull(),
    /** Image models: the thinking levels the provider's schema takes, in the order offered (the first is the default); empty when it offers none. */
    thinkingLevels: text('thinking_levels').array().notNull().default(sql`'{}'`),
    durationsSec: integer('durations_sec').array().notNull(),
    maxImages: integer('max_images'),
    /** The longest prompt the provider's schema allows; 2000 when the schema states none. The app also caps it at PROMPT_CEILING (core/models). */
    maxPromptChars: integer('max_prompt_chars').notNull().default(2000),
    outputResolution: text('output_resolution'),
    usdPerSecond: numeric('usd_per_second', { precision: 10, scale: 4 }),
    /** Image models: resolution label to USD per image as a string, for example { "1K": "0.15", "4K": "0.30" }. */
    imagePrices: jsonb('image_prices').$type<Record<string, string>>(),
    /** Image models with thinking levels: level to { resolution: USD per image }, the same keys as image_prices; null prices every level at image_prices. */
    thinkingPrices: jsonb('thinking_prices').$type<Record<string, Record<string, string>>>(),
    billedAmountField: text('billed_amount_field'),
    /** Where each fact was read: field name to { url, readAt }. */
    sources: jsonb('sources').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    passSeedPasses: integer('pass_seed_passes'),
    passSeedTotal: integer('pass_seed_total'),
    /** Set on the dearer row of a duplicate pair: the row that replaces it. Admin Settings does not list it; the pickers offer it only while its twin cannot serve. */
    twinOf: text('twin_of').references((): AnyPgColumn => modelConfigs.id, { onDelete: 'restrict' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('model_configs_twin_of_check', sql`${t.twinOf} <> ${t.id}`),
    check('model_configs_provider_check', sql`${t.provider} in ('fal', 'vertex', 'byteplus', 'mock')`),
    check('model_configs_kind_check', sql`${t.kind} in ('video', 'image')`),
    check('model_configs_max_prompt_chars_check', sql`${t.maxPromptChars} > 0`),
    check(
      'model_configs_enabled_complete_check',
      sql`not ${t.enabled} or (${t.kind} = 'video' and ${t.usdPerSecond} is not null and ${t.maxImages} is not null and ${t.outputResolution} is not null and cardinality(${t.ratios}) > 0 and cardinality(${t.durationsSec}) > 0) or (${t.kind} = 'image' and ${t.imagePrices} is not null and ${t.imagePrices} <> '{}'::jsonb and ${t.maxImages} is not null and cardinality(${t.ratios}) > 0)`,
    ),
  ],
);

// One row (id = 1): the Admin-editable caps.
export const settings = pgTable(
  'settings',
  {
    id: integer('id').primaryKey().default(1),
    monthlyCapUsd: numeric('monthly_cap_usd', { precision: 12, scale: 4 }).notNull().default('200'),
    memberDailyClipCap: integer('member_daily_clip_cap').notNull().default(5),
    /** How many reference-video analyses (POST /api/analyses) a member may start on one ICT day; a failed one with no cost booked does not count. */
    memberDailyAnalysisCap: integer('member_daily_analysis_cap').notNull().default(20),
    /** Hard caps on the image and apps features (FEATURE_BUDGET): the month for all members, and each member's ICT day and month (with their Smart Remakes). */
    featuresMonthlyCapUsd: numeric('features_monthly_cap_usd', { precision: 12, scale: 4 }).notNull().default('260'),
    memberDailyUsdCap: numeric('member_daily_usd_cap', { precision: 12, scale: 4 }).notNull().default('10'),
    memberMonthlyUsdCap: numeric('member_monthly_usd_cap', { precision: 12, scale: 4 }).notNull().default('50'),
    /** The Vertex account (its project id) new Vertex jobs go to; the worker's credits guard writes it, null when no account is usable. */
    vertexActiveProject: text('vertex_active_project'),
    /** Admin Costs shows a provider balance under this many USD in red. */
    balanceWarningUsd: numeric('balance_warning_usd', { precision: 12, scale: 4 }).notNull().default('10'),
    /** When the worker messaged the Admins on Lark that fal's balance went under balance_warning_usd; null again once it is back over (apps/worker/src/fal-alert.ts). */
    falLowAlertedAt: tstz('fal_low_alerted_at'),
    /**
     * When the worker moved new fal jobs from FAL_KEY (the personal account) to FAL_KEY_NEXT (the "VET Group" team) because the first ran out
     * (owner request, 2026-11-11; apps/worker/src/fal-next.ts). Null while FAL_KEY takes them.
     */
    falNextAt: tstz('fal_next_at'),
    /**
     * The BytePlus Seedance 2.0 prepaid resource pack (docs/ops/provider-balances.md). BytePlus has no API for a pack's balance, so the Admin enters the tokens
     * left at a moment and the app subtracts the tokens of the jobs finished after it. All four are set together or all null.
     */
    byteplusPackTotalTokens: integer('byteplus_pack_total_tokens'),
    byteplusPackTokens: integer('byteplus_pack_tokens'),
    byteplusPackAsOf: tstz('byteplus_pack_as_of'),
    byteplusPackExpiresAt: tstz('byteplus_pack_expires_at'),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('settings_singleton_check', sql`${t.id} = 1`),
    check(
      'settings_byteplus_pack_check',
      sql`(${t.byteplusPackTotalTokens} is null) = (${t.byteplusPackTokens} is null) and (${t.byteplusPackTotalTokens} is null) = (${t.byteplusPackAsOf} is null) and (${t.byteplusPackTotalTokens} is null) = (${t.byteplusPackExpiresAt} is null)
        and (${t.byteplusPackTotalTokens} is null or (${t.byteplusPackTotalTokens} > 0 and ${t.byteplusPackTokens} between 0 and ${t.byteplusPackTotalTokens}))`,
    ),
  ],
);

// The Admin-entered credits of each Vertex account (docs/ops/vertex-accounts.md); Google has no API for the balance, so remaining = total - credits used.
export const vertexAccounts = pgTable('vertex_accounts', {
  projectId: text('project_id').primaryKey(),
  creditTotal: numeric('credit_total'),
  creditCurrency: text('credit_currency').notNull().default('USD'),
  creditExpiresOn: date('credit_expires_on', { mode: 'string' }),
  /** Stop sending jobs to this account when its credits run low or expire, so its card is never charged. */
  stopWhenCreditsEnd: boolean('stop_when_credits_end').notNull().default(false),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
});

// Job rows are tombstones once purged (purged_at); they are never deleted, because the cost ledger points at them.
// There are no money columns: cost lives only in cost_entries.
export const jobs = pgTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** The user's team at Run; it never changes afterwards. */
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'restrict' }),
    retryOf: text('retry_of').references((): AnyPgColumn => jobs.id, { onDelete: 'restrict' }),
    feature: text('feature', { enum: FEATURES }).notNull().default('video'),
    model: text('model')
      .notNull()
      .references(() => modelConfigs.id, { onDelete: 'restrict' }),
    provider: text('provider', { enum: PROVIDERS }).notNull(),
    presetId: text('preset_id').references(() => presets.id, { onDelete: 'restrict' }),
    prompt: text('prompt').notNull(),
    /** Enhance: the worker has an LLM rewrite `prompt` into a detailed brief before the provider call. */
    enhance: boolean('enhance').notNull().default(false),
    /** The brief the provider received when Enhance rewrote the prompt; null when it was off or fell back to `prompt`. */
    enhancedPrompt: text('enhanced_prompt'),
    /** What the Enhance call cost, from the LLM's usage report. */
    enhanceCostUsd: numeric('enhance_cost_usd', { precision: 10, scale: 6 }),
    aspect: text('aspect', { enum: IMAGE_RATIOS }).notNull(),
    /** Seconds of a video; 0 for an image. */
    durationS: integer('duration_s').notNull(),
    /** Options of the feature; for images { resolution, quality? }. Validated by the API. */
    params: jsonb('params').$type<Record<string, string>>().notNull().default(sql`'{}'`),
    inputAssetIds: text('input_asset_ids').array().notNull(),
    status: text('status', { enum: JOB_STATUSES }).notNull().default('queued'),
    providerJobId: text('provider_job_id'),
    /** While the provider holds a running job in its own queue: how many of its requests are ahead (fal's queue_position, 0 = next); null once it runs or reports none. */
    providerQueuePosition: integer('provider_queue_position'),
    /** The worker instance that moved the job from queued to submitting. */
    claimedBy: text('claimed_by'),
    error: text('error'),
    /** The tokens the provider billed the job, when it reports them (BytePlus Seedance's usage.completion_tokens); the pack balance sums them. */
    providerTokens: integer('provider_tokens'),
    /** A pose generator result's face likeness to its model photo, set by the worker once the image is stored: { score } (cosine, 2 decimals) or { noFace: 'model' | 'result' }; null for every other job and when scoring failed. */
    faceMatch: jsonb('face_match').$type<{ score: number } | { noFace: 'model' | 'result' }>(),
    /** The worker's product check of an image result (JobQc in packages/core/src/qc.ts): pending until the check answers, then ok, flagged or error; null when the job was not checked. */
    qc: jsonb('qc').$type<{ status: 'pending' | 'ok' | 'flagged' | 'error'; pendingAt: string } & Record<string, unknown>>(),
    isMock: boolean('is_mock').notNull().default(false),
    outputAssetId: text('output_asset_id').references(() => assets.id, { onDelete: 'restrict' }),
    posterAssetId: text('poster_asset_id').references(() => assets.id, { onDelete: 'restrict' }),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    /** When the job entered running; queue wait does not count. */
    startedAt: tstz('started_at'),
    finishedAt: tstz('finished_at'),
    deletedAt: tstz('deleted_at'),
    purgedAt: tstz('purged_at'),
    apiTokenId: apiTokenId(),
  },
  (t) => [
    index('jobs_user_id_created_at_idx').on(t.userId, t.createdAt),
    index('jobs_workspace_id_created_at_idx').on(t.workspaceId, t.createdAt.desc().nullsFirst()),
    index('jobs_status_idx').on(t.status),
    // Every thumbnail and range request of another member's clip asks whether a Library clip names the asset (readableAsset in apps/web/src/lib/assets.ts): one index per arm of its OR.
    index('jobs_output_asset_id_idx').on(t.outputAssetId),
    index('jobs_poster_asset_id_idx').on(t.posterAssetId),
    index('jobs_input_asset_ids_idx').using('gin', t.inputAssetIds),
    // "Has this job been retried" is asked for every row of the tray on every poll (GET /api/jobs?mine), and under the caps lock on a retry.
    index('jobs_retry_of_idx').on(t.retryOf).where(sql`${t.retryOf} is not null`),
    check('jobs_status_check', sql`${t.status} in ('queued', 'submitting', 'running', 'succeeded', 'failed', 'failed_unknown', 'timed_out')`),
    check('jobs_aspect_check', sql`${t.aspect} in ('auto', '1:1', '9:16', '16:9', '3:4', '4:3', '2:3', '3:2', '4:5', '5:4', '21:9', '4:1', '1:4', '8:1', '1:8')`),
    check('jobs_provider_check', sql`${t.provider} in ('fal', 'vertex', 'byteplus', 'mock')`),
    check('jobs_feature_check', sql`${t.feature} in ('video', 'marketing', 'try_on', 'image', 'character_swap', 'model_swap', 'background_changer', 'reframe', 'image_upscale', 'face_swap', 'background_remover', 'motion_control', 'media_optimizer', 'jewelry_try_on', 'lingerie_try_on', 'fashion_model', 'multi_angle', 'breed_swap', 'pet_portrait', 'mockup_pack', 'name_swap', 'pose_generator', 'product_recolor', 'listing_set', 'hook_effect', 'video_edit', 'print_fix', 'seamless_pattern', 'area_fix', 'angle_grid')`),
  ],
);

export const CUSTOM_APP_FEATURES = ['video', 'image'] as const;
export const CUSTOM_APP_CATEGORIES = ['fashion', 'photo', 'video', 'utility'] as const;
/** One input of the source clip, in the order it was sent: a photo the member uploads (with its label and hint), or the source job's own photo, kept fixed. */
export type CustomAppInput = { slot: { label: string; hint: string } } | { fixed: string };

// An Admin's one-tap app made from a live clip (docs/WORKSPACES.md §2): everything but the member's slot photos comes from this row when the app runs (POST /api/custom-apps/[id]/run).
// A fixed input is an asset id copied server-side from the source job's `input_asset_ids`; `model` is the cheaper row of a pair of duplicate models (migration 0075).
export const customApps = pgTable(
  'custom_apps',
  {
    id: text('id').primaryKey(),
    workspaceId: workspaceId(),
    /** Jobs are never hard-deleted, and DELETE /api/jobs/[id] refuses a clip that is an app's source. */
    sourceJobId: text('source_job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'restrict' }),
    feature: text('feature', { enum: CUSTOM_APP_FEATURES }).notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category', { enum: CUSTOM_APP_CATEGORIES }).notNull(),
    model: text('model')
      .notNull()
      .references(() => modelConfigs.id, { onDelete: 'restrict' }),
    /** Stored trimmed. The model's own limit is checked by the API. */
    prompt: text('prompt').notNull(),
    aspect: text('aspect', { enum: IMAGE_RATIOS }).notNull(),
    /** Seconds of a video; 0 for an image. */
    durationS: integer('duration_s').notNull(),
    /** A video's `audio`; an image's `resolution`, `quality` and `thinking`. */
    params: jsonb('params').$type<Record<string, string>>().notNull().default(sql`'{}'`),
    inputs: jsonb('inputs').$type<CustomAppInput[]>().notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Null while it is a draft only an Admin sees. */
    publishedAt: tstz('published_at'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('custom_apps_workspace_id_published_at_idx').on(t.workspaceId, t.publishedAt),
    check('custom_apps_feature_check', sql`${t.feature} in ('video', 'image')`),
    check('custom_apps_category_check', sql`${t.category} in ('fashion', 'photo', 'video', 'utility')`),
    check('custom_apps_name_check', sql`char_length(${t.name}) between 1 and 60`),
    check('custom_apps_description_check', sql`char_length(${t.description}) <= 200`),
    check('custom_apps_prompt_check', sql`char_length(${t.prompt}) between 1 and 5000`),
    check('custom_apps_aspect_check', sql`${t.aspect} in ('auto', '1:1', '9:16', '16:9', '3:4', '4:3', '2:3', '3:2', '4:5', '5:4', '21:9', '4:1', '1:4', '8:1', '1:8')`),
  ],
);

// Soft monthly caps per feature: crossing 80% or 100% only warns the Admin; Runs are never refused by these.
export const featureCaps = pgTable('feature_caps', {
  feature: text('feature', { enum: FEATURES }).primaryKey(),
  monthlyUsd: numeric('monthly_usd', { precision: 12, scale: 4 }).notNull(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
});

// The cost ledger. Append-only: a trigger (migration 0002) raises on UPDATE, DELETE and TRUNCATE. All writes go through
// packages/core/src/ledger.ts; the view job_costs sums a job's rows.
export const costEntries = pgTable(
  'cost_entries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    kind: text('kind', { enum: COST_KINDS }).notNull(),
    usd: numeric('usd', { precision: 12, scale: 4 }).notNull(),
    /** ICT month 'YYYY-MM': the job's Run month, or the explicit month of a shared row. */
    month: text('month').notNull(),
    /** ICT date of the job's Run; null on shared rows. */
    day: date('day', { mode: 'string' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'restrict' }),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'restrict' }),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'restrict' }),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'restrict' }),
    provider: text('provider'),
    model: text('model'),
    /** True on the row that closes the job; shared rows and job-less llm rows are always final, a job's llm row never closes it. */
    isFinal: boolean('is_final').notNull().default(false),
    ref: text('ref').unique(),
    note: text('note'),
    /** Never updated (append-only): rows from before workspaces got the column's constant default, which rewrites nothing and fires no row trigger. */
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    /** Copied from the row's job, analysis, suggestion run or remake at insert; the connection's month spend sums it (tokenMonthSpend). */
    apiTokenId: apiTokenId(),
  },
  (t) => [
    index('cost_entries_month_idx').on(t.month),
    index('cost_entries_api_token_id_month_idx').on(t.apiTokenId, t.month).where(sql`${t.apiTokenId} is not null`),
    index('cost_entries_job_id_idx').on(t.jobId),
    index('cost_entries_team_id_month_idx').on(t.teamId, t.month),
    uniqueIndex('cost_entries_job_kind_once_idx')
      .on(t.jobId, t.kind)
      .where(sql`${t.kind} in ('estimate', 'actual_adjustment', 'release', 'late_bill')`),
    check(
      'cost_entries_kind_check',
      sql`${t.kind} in ('estimate', 'actual_adjustment', 'release', 'late_bill', 'bakeoff', 'manual_adjustment', 'invoice_diff', 'store_reassign', 'llm')`,
    ),
    check('cost_entries_job_shared_check', sql`${t.kind} = 'llm' or (${t.jobId} is null) = (${t.kind} in ('bakeoff', 'manual_adjustment', 'invoice_diff'))`),
    check('cost_entries_manual_note_check', sql`${t.kind} <> 'manual_adjustment' or coalesce(length(trim(${t.note})), 0) > 0`),
    check('cost_entries_month_check', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('cost_entries_shared_unattributed_check', sql`${t.jobId} is not null or ${t.kind} = 'llm' or (${t.userId} is null and ${t.teamId} is null and ${t.storeId} is null)`),
    // An LLM call (Enhance on a job, or a suggestion or translation run without one) always names its user and team, its ICT day, and its source ref;
    // it is final exactly when it has no job, so it never closes a job.
    check(
      'cost_entries_llm_check',
      sql`${t.kind} <> 'llm' or (${t.userId} is not null and ${t.teamId} is not null and ${t.day} is not null and ${t.ref} is not null and (${t.jobId} is null) = ${t.isFinal})`,
    ),
    check('cost_entries_day_check', sql`${t.jobId} is null or ${t.day} is not null`),
  ],
);

// A month accounting has read (docs/BILLING.md): its billing figures frozen, so a later team or store change does not move them. Reopening deletes the row (audited).
export const billingMonthCloses = pgTable(
  'billing_month_closes',
  {
    month: text('month').primaryKey(),
    /** The largest ledger id the figures include. */
    asOf: bigint('as_of', { mode: 'number' }).notNull(),
    /** One entry per team, partner workspace and company reason: bucket, id, name, total, free allowance, payable (USD as numeric text). */
    buckets: jsonb('buckets').notNull(),
    /** The rows behind the buckets, summed per bucket, user, store, kind and model: what the CSV and the drill-down read. */
    lines: jsonb('lines').notNull(),
    /** The ledger total and the sums of the teams, the partners and the company. */
    totals: jsonb('totals').notNull(),
    closedBy: text('closed_by').references(() => users.id, { onDelete: 'set null' }),
    closedAt: tstz('closed_at').notNull().defaultNow(),
  },
  (t) => [check('billing_month_closes_month_check', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`)],
);

// Pass or Fail per job's clip. It is keyed by job so it survives a purge, which nulls output_asset_id.
export const verdicts = pgTable(
  'verdicts',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .unique()
      .references(() => jobs.id, { onDelete: 'restrict' }),
    outputAssetId: text('output_asset_id')
      .unique()
      .references(() => assets.id, { onDelete: 'restrict' }),
    verdict: text('verdict', { enum: VERDICTS }).notNull(),
    /** Required for a Fail. */
    fault: text('fault'),
    /** The "featured" mark: a Pass good enough to show the whole company; Explore model cards pick these first. Still counts as a Pass everywhere. */
    featured: boolean('featured').notNull().default(false),
    markedBy: text('marked_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('verdicts_verdict_check', sql`${t.verdict} in ('pass', 'fail')`),
    check('verdicts_fault_check', sql`${t.verdict} <> 'fail' or ${t.fault} is not null`),
    check('verdicts_featured_check', sql`${t.verdict} = 'pass' or not ${t.featured}`),
  ],
);

export const ANALYSIS_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

// A reference-video analysis produced by rea-video. It is its own entity, not a generation job, so it
// stays off the jobs pipeline's invariants. `result` holds the derived Analysis the UI shows; `rawKey`
// points at the stored raw breakdown.json so the later Smart Remake stage can re-parse richer fields
// without re-running an expensive decompose. An Admin may share a finished one as a Smart Remake reference video
// for every member (`sharedTitle` and `sharedAt`, set together); its source video is then readable by all (readableAsset).
export const analyses = pgTable(
  'analyses',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    sourceKey: text('source_key').notNull(),
    status: text('status', { enum: ANALYSIS_STATUSES }).notNull().default('queued'),
    provider: text('provider'),
    model: text('model'),
    result: jsonb('result'),
    rawKey: text('raw_key'),
    costUsd: numeric('cost_usd'),
    error: text('error'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    startedAt: tstz('started_at'),
    finishedAt: tstz('finished_at'),
    sharedTitle: text('shared_title'),
    sharedAt: tstz('shared_at'),
    workspaceId: workspaceId(),
    apiTokenId: apiTokenId(),
  },
  (t) => [
    check('analyses_shared_check', sql`(${t.sharedTitle} is null) = (${t.sharedAt} is null)`),
    index('analyses_workspace_id_idx').on(t.workspaceId),
    index('analyses_shared_at_idx')
      .on(t.sharedAt)
      .where(sql`${t.sharedAt} is not null`),
  ],
);

export const REMAKE_STATUSES = ['queued', 'running', 'succeeded', 'partial', 'failed'] as const;
export type RemakeStatus = (typeof REMAKE_STATUSES)[number];

// A Smart Remake: a member's product image put into chosen shots of one of their analyses or a shared one (@cvs/core/analysis/remake). Like an analysis it is its
// own entity off the jobs pipeline. `shots` are the chosen shot indices in order; `result` records each shot (its clip asset, cost or error) as the
// worker goes, so a remake whose worker stopped still shows the clips it made. 'partial': some shots made clips. The product image and the output
// may be purged with a deleted job's files, so those links are dropped rather than blocking the purge.
export const remakes = pgTable(
  'remakes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    analysisId: text('analysis_id')
      .notNull()
      .references(() => analyses.id, { onDelete: 'restrict' }),
    productAssetId: text('product_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    shots: jsonb('shots').notNull(),
    status: text('status', { enum: REMAKE_STATUSES }).notNull().default('queued'),
    result: jsonb('result'),
    outputAssetId: text('output_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    /** What the API estimated the chosen shots to cost when it admitted the remake; the caps hold it less cost_usd while the remake is open. Null on rows from before 0116. */
    estimateUsd: numeric('estimate_usd', { precision: 12, scale: 4 }),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
    error: text('error'),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    startedAt: tstz('started_at'),
    finishedAt: tstz('finished_at'),
    apiTokenId: apiTokenId(),
  },
  (t) => [index('remakes_user_id_created_at_idx').on(t.userId, t.createdAt)],
);

export const STORYBOARD_STATUSES = ['writing', 'draft', 'rendering', 'joining', 'succeeded', 'failed'] as const;
export type StoryboardStatus = (typeof STORYBOARD_STATUSES)[number];

// The storyboard video app (packages/core/src/storyboard.ts): ordered scenes and their jobs' ids; the scene images and clips are normal jobs, joined by the worker
// (apps/worker/src/storyboard.ts) into `output_asset_id`, which is free and has no ledger row. Only the scene writes are booked (`llm:storyboard:<id>:<step>`).
export const storyboards = pgTable(
  'storyboards',
  {
    /** Also the clips' `params.batch`. */
    id: text('id').primaryKey(),
    /** The scene images' `params.batch`. */
    imageBatch: text('image_batch').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    workspaceId: workspaceId(),
    productAssetId: text('product_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    /** The shelf product's name, or null for an upload. */
    productName: text('product_name'),
    idea: text('idea').notNull(),
    aspect: text('aspect').notNull(),
    modelId: text('model_id').notNull(),
    durationS: integer('duration_s').notNull(),
    status: text('status', { enum: STORYBOARD_STATUSES }).notNull().default('writing'),
    /** The key of the one scene being rewritten while `writing`; null when the whole board is. */
    writingScene: text('writing_scene'),
    /** When `status` last changed: the reconcile loop closes or re-drives a board stuck in `writing` or `joining`. */
    statusAt: tstz('status_at').notNull().defaultNow(),
    /** Joins sent again by the reconcile loop. */
    attempts: integer('attempts').notNull().default(0),
    /** StoryboardScene[] in order. */
    scenes: jsonb('scenes').notNull().default([]),
    /** Bumped by every change of the scenes or status that a page could race. */
    rev: integer('rev').notNull().default(0),
    outputAssetId: text('output_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    /** The clip jobs the output was joined from, in scene order: a join with the same clips does nothing. */
    outputClipIds: text('output_clip_ids').array(),
    /** The seamless video's one job (api/storyboards/[id]/seamless), whose clip becomes the output instead of a join; null on a board of per-scene clips. */
    seamlessJobId: text('seamless_job_id'),
    error: text('error'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    renderedAt: tstz('rendered_at'),
    finishedAt: tstz('finished_at'),
    deletedAt: tstz('deleted_at'),
    /** The agent connection that started the board: its writer calls count on that connection (core ledger.ts bookLlm). */
    apiTokenId: apiTokenId(),
  },
  (t) => [
    index('storyboards_user_id_created_at_idx').on(t.userId, t.createdAt),
    check('storyboards_idea_check', sql`char_length(${t.idea}) between 1 and 500`),
    check('storyboards_aspect_check', sql`${t.aspect} in ('9:16', '1:1', '16:9')`),
    check('storyboards_status_check', sql`${t.status} in ('writing', 'draft', 'rendering', 'joining', 'succeeded', 'failed')`),
    check('storyboards_scenes_check', sql`jsonb_typeof(${t.scenes}) = 'array' and jsonb_array_length(${t.scenes}) <= 5`),
  ],
);

// Each user's own favourites in the Library. They mark nothing on the job itself and go with the user or the job.
export const favorites = pgTable(
  'favorites',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.jobId] })],
);

// A member's named set of Library results, private to them in one workspace: a favourites list with a name. The name is stored NFC and is unique per member
// and workspace without regard to case. Its items go with the board or the job; deleting a board never touches a job, a favourite or a mark.
export const libraryBoards = pgTable(
  'library_boards',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('library_boards_user_name_key').on(t.userId, t.workspaceId, sql`lower(${t.name})`),
    index('library_boards_workspace_id_idx').on(t.workspaceId),
    check('library_boards_name_check', sql`char_length(${t.name}) between 1 and 60`),
  ],
);

export const libraryBoardItems = pgTable(
  'library_board_items',
  {
    boardId: text('board_id')
      .notNull()
      .references(() => libraryBoards.id, { onDelete: 'cascade' }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.boardId, t.jobId] }), index('library_board_items_job_id_idx').on(t.jobId)],
);

/** A Library result an Admin put on its page's Examples tab, beside the fixed samples. A featured mark only suggests one; it never puts it there. */
export const examples = pgTable(
  'examples',
  {
    jobId: text('job_id')
      .primaryKey()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    addedBy: text('added_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
    /** Its place on the tab once an Admin has ordered the tab (from 1); null for one put there since, which shows first, newest first. */
    position: integer('position'),
    /** The kind of product it shows, which the tab filters by; the keys are apps/web/src/lib/product-types.ts. Null when not tagged. */
    productType: text('product_type'),
  },
  (t) => [
    check('examples_product_type_check', sql`${t.productType} in ('tshirt', 'jersey', 'hoodie', 'mask_hoodie', 'hawaiian', 'polo', 'mug', 'tumbler', 'ornament', 'flag', 'decal', 'poster', 'blanket', 'rug', 'cap', 'jewelry', 'shoes', 'garage', 'door', 'curtain', 'home', 'other')`),
  ],
);

// A member's saved form (Save template): the inputs of one page, in the shape the reuse link reads from a job, so applying it refills the form the same way.
// `is_company` (set by an Admin or a template editor) shares it with everyone, `store_id` with every member who picks that store on the form;
// others never see the author's own photos in it.
export const userTemplates = pgTable(
  'user_templates',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    feature: text('feature', { enum: FEATURES }).notNull(),
    name: text('name').notNull(),
    data: jsonb('data').notNull(),
    isCompany: boolean('is_company').notNull().default(false),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('user_templates_user_id_idx').on(t.userId),
    index('user_templates_store_id_idx').on(t.storeId),
    index('user_templates_workspace_id_idx').on(t.workspaceId),
    check('user_templates_name_check', sql`char_length(${t.name}) between 1 and 60`),
    check('user_templates_scope_check', sql`not (${t.isCompany} and ${t.storeId} is not null)`),
  ],
);

// A product a member saved on the shelf (the Library's Products view, the shelf picker): a name and one to four of the member's own input photos, private to them in one workspace.
// `asset_ids` are not foreign keys, as with `feedback.image_asset_ids`: a key would block the purge's delete (apps/worker/src/purge.ts), so the purge and the duplicate
// sweep skip any asset a product names instead. The name is stored NFC and is unique per member and workspace without regard to case; the API asks for two photos or more.
export const products = pgTable(
  'products',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    // A lib/product-types.ts key, checked by the API only (examples.product_type has its own check, so a new type needs a migration there anyway).
    productType: text('product_type'),
    assetIds: text('asset_ids').array().notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('products_user_name_key').on(t.userId, t.workspaceId, sql`lower(${t.name})`),
    index('products_workspace_id_idx').on(t.workspaceId),
    check('products_name_check', sql`char_length(${t.name}) between 1 and 60`),
    check('products_photos_check', sql`cardinality(${t.assetIds}) between 1 and 4`),
  ],
);

export const CHOICE_KINDS = ['hook', 'location', 'ending'] as const;
export type ChoiceKind = (typeof CHOICE_KINDS)[number];

// A member's own hook, location or ending (how the clip ends): private, shared with one store (any member), or with the company (a template
// editor), as templates are. It may carry a niche tag and a photo (one of the owner's uploads).
export const userChoices = pgTable(
  'user_choices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: CHOICE_KINDS }).notNull(),
    name: text('name').notNull(),
    phrase: text('phrase').notNull(),
    description: text('description'),
    isCompany: boolean('is_company').notNull().default(false),
    storeId: text('store_id').references(() => stores.id, { onDelete: 'set null' }),
    niche: text('niche'),
    imageAssetId: text('image_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('user_choices_user_id_idx').on(t.userId),
    index('user_choices_store_id_kind_idx').on(t.storeId, t.kind),
    index('user_choices_workspace_id_idx').on(t.workspaceId),
    check('user_choices_kind_check', sql`${t.kind} in ('hook', 'location', 'ending')`),
    check('user_choices_niche_check', sql`${t.niche} is null or char_length(${t.niche}) between 1 and 30`),
    check('user_choices_scope_check', sql`not (${t.isCompany} and ${t.storeId} is not null)`),
    check('user_choices_name_check', sql`char_length(${t.name}) between 1 and 40`),
    check('user_choices_phrase_check', sql`char_length(${t.phrase}) between 1 and 300`),
    check('user_choices_description_check', sql`${t.description} is null or char_length(${t.description}) <= 100`),
  ],
);

// One Marketing Studio suggestion request (packages/core/src/suggest.ts): what was asked, the options, their LLM cost. Counted for the daily limit.
export const suggestionRuns = pgTable(
  'suggestion_runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    input: jsonb('input').notNull(),
    output: jsonb('output'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
    status: text('status', { enum: ['queued', 'succeeded', 'failed'] }).notNull().default('queued'),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    apiTokenId: apiTokenId(),
  },
  (t) => [index('suggestion_runs_user_created_idx').on(t.userId, t.createdAt)],
);

// Who did what to whom: an Admin deleting another user's clip, any Pass/Fail edit, and the Admin changes of M.5.
export const auditEntries = pgTable(
  'audit_entries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** Null for the system (the worker), for example vertex.switch_account. */
    actorId: text('actor_id').references(() => users.id, { onDelete: 'restrict' }),
    /** The event type, for example 'verdict.set' or 'clip.delete'. */
    action: text('action').notNull(),
    /** What the action touched, as 'kind:id' (for example 'job:<id>'). */
    target: text('target').notNull(),
    oldValue: jsonb('old_value'),
    newValue: jsonb('new_value'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [index('audit_entries_created_at_idx').on(t.createdAt), index('audit_entries_target_idx').on(t.target)],
);

// One row per worker instance; the UI shows "worker offline" after 60 s without a beat.
export const workerHeartbeat = pgTable('worker_heartbeat', {
  workerId: text('worker_id').primaryKey(),
  beatAt: tstz('beat_at').notNull().defaultNow(),
});

export const monthlyRates = pgTable(
  'monthly_rates',
  {
    /** ICT month 'YYYY-MM'. */
    month: text('month').primaryKey(),
    vndPerUsd: numeric('vnd_per_usd', { precision: 14, scale: 4 }).notNull(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [check('monthly_rates_rate_check', sql`${t.vndPerUsd} > 0`)],
);

// The provider's real invoice total for a month; the difference to the ledger is booked as an invoice_diff row.
export const providerInvoices = pgTable(
  'provider_invoices',
  {
    month: text('month').notNull(),
    provider: text('provider').notNull(),
    totalUsd: numeric('total_usd', { precision: 12, scale: 4 }).notNull(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.month, t.provider] })],
);

// Staff feedback board: suggestions, bug reports and feature requests, public to every member, with upvotes and comments; an Admin sets the status and a reply.
export const FEEDBACK_KINDS = ['feedback', 'bug', 'feature'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_STATUSES = ['new', 'reviewing', 'done', 'rejected'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const feedback = pgTable(
  'feedback',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: FEEDBACK_KINDS }).notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    // Images the author attached, owned by the author; validated on insert, not foreign-keyed (the shape of jobs.input_asset_ids).
    imageAssetIds: text('image_asset_ids').array().notNull(),
    status: text('status', { enum: FEEDBACK_STATUSES }).notNull().default('new'),
    adminNote: text('admin_note'),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('feedback_created_idx').on(t.createdAt),
    index('feedback_status_idx').on(t.status),
    index('feedback_workspace_id_idx').on(t.workspaceId),
    check('feedback_kind_check', sql`${t.kind} in ('feedback', 'bug', 'feature')`),
    check('feedback_status_check', sql`${t.status} in ('new', 'reviewing', 'done', 'rejected')`),
    check('feedback_title_check', sql`char_length(${t.title}) between 1 and 120`),
    check('feedback_body_check', sql`char_length(${t.body}) between 1 and 4000`),
    check('feedback_images_check', sql`array_length(${t.imageAssetIds}, 1) is null or array_length(${t.imageAssetIds}, 1) <= 20`),
    check('feedback_note_check', sql`${t.adminNote} is null or char_length(${t.adminNote}) <= 4000`),
  ],
);

export const feedbackVotes = pgTable(
  'feedback_votes',
  {
    feedbackId: text('feedback_id')
      .notNull()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.feedbackId, t.userId] })],
);

export const feedbackComments = pgTable(
  'feedback_comments',
  {
    id: text('id').primaryKey(),
    feedbackId: text('feedback_id')
      .notNull()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    body: text('body').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('feedback_comments_feedback_idx').on(t.feedbackId, t.createdAt),
    check('feedback_comments_body_check', sql`char_length(${t.body}) between 1 and 2000`),
  ],
);

// When each member last opened a board item. An item they posted or voted for counts as updated for them while the Admin's
// last status or reply change (feedback.updated_at) is newer than this, or than their post or vote when they never opened it.
export const feedbackReads = pgTable(
  'feedback_reads',
  {
    feedbackId: text('feedback_id')
      .notNull()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    seenAt: tstz('seen_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.feedbackId, t.userId] })],
);

// A member's vote on a changelog entry (apps/web/src/lib/changelog.ts, keyed by the entry's `at`): 1 helpful, -1 not. Pressing the same
// button again removes the row. Admins see the counts beside each entry on /changelog; a "not helpful" note goes to the feedback board.
export const changelogVotes = pgTable(
  'changelog_votes',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entryAt: text('entry_at').notNull(),
    vote: smallint('vote').notNull(),
    votedAt: tstz('voted_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.entryAt] }), check('changelog_votes_vote_check', sql`${t.vote} in (-1, 1)`), check('changelog_votes_entry_at_check', sql`char_length(${t.entryAt}) between 1 and 40`)],
);

// A member's 1-10 satisfaction score for the app (the stage-1 goal is real users rating it 8 or more), with the team they were in at the time.
export const ratings = pgTable(
  'ratings',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'set null' }),
    score: smallint('score').notNull(),
    comment: text('comment'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('ratings_created_idx').on(t.createdAt),
    check('ratings_score_check', sql`${t.score} between 1 and 10`),
    check('ratings_comment_check', sql`${t.comment} is null or char_length(${t.comment}) <= 1000`),
  ],
);

// A member's relationship to a store (owner decision, 2026-11-11): one user may be responsible for many stores. `pinned` is set by the
// member; `assigned` by an Admin. Either flag makes the store one of "theirs", listed first in the store pickers. `lastUsedAt`, set when
// they run a job for that store, orders the rest by recency and seeds the default choice. A row is kept only while it still carries a flag
// or a last-used time.
export const userStores = pgTable(
  'user_stores',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    storeId: text('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'cascade' }),
    pinned: boolean('pinned').notNull().default(false),
    assigned: boolean('assigned').notNull().default(false),
    lastUsedAt: tstz('last_used_at'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.storeId] }),
    index('user_stores_store_id_idx').on(t.storeId),
  ],
);

// An AI model a member saved from a Fashion Model Generator result: a private input asset the person pickers offer, shared with every member only
// when `shared`. `shared_locked`: an Admin decided, and only an Admin changes it again.
export const fashionModels = pgTable(
  'fashion_models',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    assetId: text('asset_id')
      .notNull()
      .references(() => assets.id),
    traits: jsonb('traits').notNull().default({}),
    shared: boolean('shared').notNull().default(false),
    sharedLocked: boolean('shared_locked').notNull().default(false),
    workspaceId: workspaceId(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    deletedAt: tstz('deleted_at'),
  },
  (t) => [
    index('fashion_models_user_id_idx').on(t.userId),
    index('fashion_models_asset_id_idx').on(t.assetId),
    index('fashion_models_workspace_id_idx').on(t.workspaceId),
    check('fashion_models_name_check', sql`char_length(${t.name}) between 1 and 60`),
  ],
);
