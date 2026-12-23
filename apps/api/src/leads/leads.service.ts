import { Inject, Injectable } from '@nestjs/common';
import { sql, SqlBool, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { leadVisibility } from '../access/lead-scope.js';
import { scopeCondition, andIf } from '../access/scope.js';
import type { AuthContext } from '../auth/auth-context.js';
import { AppError } from '../common/app-error.js';
import { decodeCursor, Page, toPage } from '../common/pagination.js';
import { TtlCache } from '../common/ttl-cache.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DatabaseService, Trx } from '../database/database.service.js';
import { AssignmentService } from '../intake/assignment.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { StorageService } from '../storage/storage.service.js';
import { Assignees } from './assignees.js';
import { dealOut, mergeRuns, type DumpRun, type NotReady } from './hand-out.js';
import { ExportRow, MAX_EXPORT_ROWS, toCsv, toXlsx } from './lead-export.js';
import { FollowUpWriter } from './followup-writer.js';
import { LeadWriter } from './lead-writer.js';
import { LiveBus } from '../realtime/live-bus.js';
import {
  assertFollowUpForStatus,
  assertFollowUpTime,
  classifySearch,
  diffFields,
  isStatusLocked,
  likePattern,
} from './lead-rules.js';
import type {
  AssignDto,
  BulkAssignDto,
  BulkDeleteDto,
  BulkStatusDto,
  HandOutDto,
  TakeBackDto,
  TransferLeadsDto,
  ChangeStatusDto,
  CreateLeadDto,
  ExportLeadsDto,
  FilterValuesDto,
  ListLeadsDto,
  ListOrderColumn,
  UpdateLeadDto,
} from './leads.dto.js';

/**
 * The queue a lead is shown in. A fresh or follow-up lead that is still open and whose follow-up time has passed
 * belongs in Missed; otherwise it sits in the queue of its status. A Counselled or Application-fee-paid lead stays where
 * the counsellor put it, even when its follow-up date has passed (the date shows in red on the list). Each lead is in
 * exactly one queue, so the counts add up. A lead whose status means the admission is done (the company's "won"
 * statuses) is in "admitted". A won status that the company filed under "fee paid" stays there, so that list never
 * empties because of a settings tick.
 */
const EFFECTIVE_QUEUE = sql`CASE WHEN s.is_won AND s.queue <> 'fee_paid' THEN 'admitted' WHEN s.is_open AND s.queue IN ('fresh', 'followup') AND l.next_followup_at < now() THEN 'missed' ELSE s.queue END`;

/**
 * The lead dump: leads that sit in the name of a Super Admin. It is not a status and not a table. A lead taken back from
 * a counsellor is given to the Super Admin who took it, and stays there, with its history, until it is handed out again.
 * Every Super Admin sees the same dump.
 */
const HELD_BY_SUPER_ADMIN = sql<SqlBool>`l.assigned_to IN (
  SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.system_key = 'super_admin')`;

const FROM_LEADS = sql`
  FROM leads l
  JOIN lead_statuses s ON s.id = l.status_id
  JOIN lead_sources src ON src.id = l.source_id
  LEFT JOIN users a ON a.id = l.assigned_to
  CROSS JOIN tenants t`;

export interface LeadListItem {
  id: string;
  leadNo: string;
  name: string;
  phone: string;
  email: string | null;
  intent: string | null;
  studyMode: string | null;
  status: { id: string; name: string; queue: string; isOpen: boolean };
  queue: string;
  /** Null for someone who may not see where leads come from (see the permission `lead.source`). */
  source: { id: string; name: string } | null;
  assignedTo: { id: string; name: string } | null;
  nextFollowupAt: Date | null;
  expectedClosureOn: string | null;
  interestNote: string | null;
  /** The course the student wants: the one chosen from the list, or what was typed or imported. */
  course: string | null;
  /** The city (region) the student is in or wants: from the list, or what was typed or imported. */
  region: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ListRow {
  id: string;
  lead_no: string;
  name: string;
  primary_phone: string;
  email: string | null;
  intent: string | null;
  study_mode: string | null;
  next_followup_at: Date | null;
  expected_closure_on: string | null;
  interest_note: string | null;
  course: string | null;
  region: string | null;
  created_at: Date;
  updated_at: Date;
  assigned_to: string | null;
  assignee_name: string | null;
  status_id: string;
  status_name: string;
  status_queue: string;
  status_open: boolean;
  queue: string;
  source_id: string;
  source_name: string;
  sort_key: string;
}

/** The lead row as the write paths see it, locked until the transaction ends. */
interface LockedLead {
  id: string;
  lead_no: string;
  name: string;
  primary_phone: string;
  email: string | null;
  intent: string | null;
  study_mode: string | null;
  expected_closure_on: string | null;
  interested_course_id: string | null;
  interested_location_id: string | null;
  interest_note: string | null;
  status_id: string;
  substatus_id: string | null;
  assigned_to: string | null;
  assignee_name: string | null;
}

/** The most leads one transfer moves, so a single request cannot hold locks for long. */
export const MAX_TRANSFER = 2000;

const cursorShape = z.object({ t: z.string(), i: z.string() });
/** The cursor of a column sort: the value (null when empty) and the id of the last lead shown. */
const columnCursor = z.object({ v: z.string().nullable(), i: z.string() });

/** What the Course and Region columns show: the chosen one, else what the import wrote in the note. */
const COURSE_EXPR = sql`COALESCE((SELECT c.name FROM courses c WHERE c.id = l.interested_course_id),
                        NULLIF(CASE WHEN split_part(l.interest_note, ' | ', 1) ~ '^(Stream|City): ' THEN '' ELSE split_part(l.interest_note, ' | ', 1) END, ''))`;
const REGION_EXPR = sql`COALESCE((SELECT loc.name FROM locations loc WHERE loc.id = l.interested_location_id),
                        NULLIF(split_part(split_part(l.interest_note, 'City: ', 2), '|', 1), ''))`;

/** The Course and Region values as they are compared by the filters: trimmed, and null when there is nothing. */
const FILTER_EXPR = {
  course: sql`NULLIF(btrim(${COURSE_EXPR}), '')`,
  region: sql`NULLIF(btrim(${REGION_EXPR}), '')`,
};
/** The most names one drop-down is given: well above the course list, so every course can be scrolled to. */
const FILTER_VALUES_SHOWN = 1000;

/** The value each sortable column is ordered by. Words are compared without regard to capitals. */
const ORDER_KEYS: Record<ListOrderColumn, { key: RawBuilder<unknown>; type: 'text' | 'time' }> = {
  name: { key: sql`lower(l.name)`, type: 'text' },
  email: { key: sql`lower(NULLIF(l.email, ''))`, type: 'text' },
  course: { key: sql`lower(${COURSE_EXPR})`, type: 'text' },
  region: { key: sql`lower(NULLIF(btrim(${REGION_EXPR}), ''))`, type: 'text' },
  status: { key: sql`lower(s.name)`, type: 'text' },
  source: { key: sql`lower(src.name)`, type: 'text' },
  assigned: { key: sql`lower(a.name)`, type: 'text' },
  received: { key: sql`l.created_at`, type: 'time' },
  followup: { key: sql`l.next_followup_at`, type: 'time' },
  updated: { key: sql`l.updated_at`, type: 'time' },
};
const activityCursor = z.object({ t: z.string(), i: z.string() });

@Injectable()
export class LeadsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly writer: LeadWriter,
    private readonly followUps: FollowUpWriter,
    private readonly assignment: AssignmentService,
    private readonly notifications: NotificationsService,
    private readonly assignees: Assignees,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @Inject(ENV) env: Env,
    live: LiveBus,
  ) {
    this.queueCache =
      env.QUEUE_COUNT_CACHE_SEC > 0
        ? new TtlCache<Awaited<ReturnType<LeadsService['countQueues']>>>(
            env.QUEUE_COUNT_CACHE_SEC * 1000,
          )
        : undefined;
    // A lead changed (on this server or another): the counts are out of date now, not in a few seconds.
    live.on((e) => {
      if (e.topic === 'lead') this.queueCache?.invalidate(`${e.t}|`);
      else if (e.topic === 'resync') this.queueCache?.invalidate('');
    });
  }

  private readonly queueCache:
    TtlCache<Awaited<ReturnType<LeadsService['countQueues']>>> | undefined;

  // ------------------------------------------------------------------- list

  list(auth: AuthContext, query: ListLeadsDto): Promise<Page<LeadListItem>> {
    // Sorting by source would tell someone who may not see sources how leads are grouped by it.
    if (query.orderBy && !(query.orderBy === 'source' && !canSeeSource(auth)))
      return this.listByColumn(auth, query, query.orderBy);
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const after = decodeCursor(query.cursor, cursorShape);
      const conditions = this.filters(auth, query);

      // Each ordering names the column the cursor remembers, so the next page starts just after it.
      const order = {
        newest: { key: sql`l.created_at`, dir: sql`DESC`, op: sql`<`, tie: sql`DESC` },
        oldest: { key: sql`l.created_at`, dir: sql`ASC`, op: sql`>`, tie: sql`ASC` },
        updated: { key: sql`l.updated_at`, dir: sql`DESC`, op: sql`<`, tie: sql`DESC` },
        followup: {
          key: sql`COALESCE(l.next_followup_at, 'infinity'::timestamptz)`,
          dir: sql`ASC`,
          op: sql`>`,
          tie: sql`ASC`,
        },
      }[query.sort];
      if (after)
        conditions.push(
          sql<SqlBool>`(${order.key}, l.id) ${order.op} (${after.t}::timestamptz, ${after.i}::uuid)`,
        );

      const { rows } = await sql<ListRow>`
        SELECT l.id, l.lead_no::text AS lead_no, l.name, l.primary_phone, l.email, l.intent, l.study_mode,
               l.next_followup_at, l.expected_closure_on::text AS expected_closure_on, l.interest_note,
               l.created_at, l.updated_at, l.assigned_to, a.name AS assignee_name,
               ${COURSE_EXPR} AS course,
               ${REGION_EXPR} AS region,
               s.id AS status_id, s.name AS status_name, s.queue AS status_queue, s.is_open AS status_open,
               ${EFFECTIVE_QUEUE} AS queue, src.id AS source_id, src.name AS source_name,
               (${order.key})::text AS sort_key
        ${FROM_LEADS}
        WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY ${order.key} ${order.dir}, l.id ${order.tie}
        LIMIT ${query.limit + 1}`.execute(trx);

      const page = toPage(rows, query.limit, (last) => ({ t: last.sort_key, i: last.id }));
      const showSource = canSeeSource(auth);
      return {
        items: page.items.map((r) => toListItem(r, showSource)),
        nextCursor: page.nextCursor,
      };
    });
  }

  /**
   * The list sorted by one column, up or down. Leads without a value in that column come last either way, and the lead id
   * breaks ties, so paging with the cursor never skips or repeats a lead.
   */
  private listByColumn(
    auth: AuthContext,
    query: ListLeadsDto,
    column: ListOrderColumn,
  ): Promise<Page<LeadListItem>> {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const after = decodeCursor(query.cursor, columnCursor);
      const conditions = this.filters(auth, query);
      const { key, type } = ORDER_KEYS[column];
      const desc = query.dir === 'desc';
      const op = desc ? sql`<` : sql`>`;
      const dir = desc ? sql`DESC` : sql`ASC`;
      if (after) {
        if (after.v === null) {
          conditions.push(sql<SqlBool>`(${key} IS NULL AND l.id ${op} ${after.i}::uuid)`);
        } else {
          const value = type === 'time' ? sql`${after.v}::timestamptz` : sql`${after.v}::text`;
          conditions.push(
            sql<SqlBool>`(${key} IS NULL OR ${key} ${op} ${value} OR (${key} = ${value} AND l.id ${op} ${after.i}::uuid))`,
          );
        }
      }
      // A time goes into the cursor with its microseconds, so the next page starts exactly after it.
      const orderValue =
        type === 'time'
          ? sql`to_char(${key} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
          : sql`(${key})::text`;

      const { rows } = await sql<ListRow & { order_value: string | null }>`
        SELECT l.id, l.lead_no::text AS lead_no, l.name, l.primary_phone, l.email, l.intent, l.study_mode,
               l.next_followup_at, l.expected_closure_on::text AS expected_closure_on, l.interest_note,
               l.created_at, l.updated_at, l.assigned_to, a.name AS assignee_name,
               ${COURSE_EXPR} AS course,
               ${REGION_EXPR} AS region,
               s.id AS status_id, s.name AS status_name, s.queue AS status_queue, s.is_open AS status_open,
               ${EFFECTIVE_QUEUE} AS queue, src.id AS source_id, src.name AS source_name,
               '' AS sort_key, ${orderValue} AS order_value
        ${FROM_LEADS}
        WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY (${key} IS NULL) ASC, ${key} ${dir}, l.id ${dir}
        LIMIT ${query.limit + 1}`.execute(trx);

      const page = toPage(rows, query.limit, (last) => ({ v: last.order_value, i: last.id }));
      const showSource = canSeeSource(auth);
      return {
        items: page.items.map((r) => toListItem(r, showSource)),
        nextCursor: page.nextCursor,
      };
    });
  }

  /**
   * The names for the filter drop-downs. Courses: every course of the company's course list, whether or not a lead has it
   * yet, and any other name found on the leads this person may see (what an import wrote). Regions: the names on those
   * leads.
   */
  filterValues(
    auth: AuthContext,
    query: FilterValuesDto,
  ): Promise<{ items: string[]; more: boolean }> {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const expr = FILTER_EXPR[query.field];
      // MATERIALIZED: the name is worked out once per lead, not again for every condition that looks at it.
      const { rows } = await sql<{ value: string }>`
        WITH v AS MATERIALIZED (
          SELECT ${expr} AS value FROM leads l
          WHERE l.deleted_at IS NULL ${andIf(leadVisibility(auth))}
          ${query.field === 'course' ? sql`UNION ALL SELECT btrim(name) FROM courses WHERE is_active` : sql``}
        ), names AS (
          SELECT min(value) AS value FROM v WHERE value IS NOT NULL GROUP BY lower(value)
        )
        SELECT value FROM names
        WHERE position('|' IN value) = 0
          ${query.q ? sql`AND value ILIKE ${likePattern(query.q)}` : sql``}
        ORDER BY lower(value)
        LIMIT ${FILTER_VALUES_SHOWN + 1}`.execute(trx);
      return {
        items: rows.slice(0, FILTER_VALUES_SHOWN).map((r) => r.value),
        more: rows.length > FILTER_VALUES_SHOWN,
      };
    });
  }

  /**
   * Every lead that matches the filters, as a file. A selection too large for one file is cut into parts when the caller
   * asks for parts (`part`), and refused otherwise, so that nobody takes a cut-off file for the whole list.
   */
  exportFile(
    auth: AuthContext,
    query: ExportLeadsDto,
  ): Promise<{ fileName: string; contentType: string; body: string | Buffer; nextAfter?: string }> {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const filters = this.filters(auth, { ...query, limit: 1, sort: 'newest' } as ListLeadsDto);
      if (query.after) {
        // Where the part before this one ended. A lead added meanwhile is newer, so no lead is repeated or skipped.
        filters.push(
          sql`(l.created_at, l.id) < (SELECT p.created_at, p.id FROM leads p WHERE p.id = ${query.after})`,
        );
      }
      const { rows } = await sql<ExportRow & { id: string }>`
        SELECT l.id, l.lead_no::text AS lead_no, l.name, l.primary_phone AS phone, l.email,
               (SELECT loc.name FROM locations loc WHERE loc.id = l.interested_location_id) AS city,
               (SELECT st.name FROM lead_profiles lp JOIN streams st ON st.id = lp.preferred_stream_id WHERE lp.lead_id = l.id) AS stream,
               (SELECT lp.preferred_level FROM lead_profiles lp WHERE lp.lead_id = l.id) AS level,
               s.name AS status, ${EFFECTIVE_QUEUE} AS queue, src.name AS source,
               a.name AS assigned_to, l.intent, l.study_mode, l.interest_note AS interest,
               to_char(l.next_followup_at AT TIME ZONE t.timezone, 'YYYY-MM-DD HH24:MI') AS next_followup,
               l.expected_closure_on::text AS expected_closure,
               to_char(l.created_at AT TIME ZONE t.timezone, 'YYYY-MM-DD HH24:MI') AS created,
               to_char(l.updated_at AT TIME ZONE t.timezone, 'YYYY-MM-DD HH24:MI') AS updated
        ${FROM_LEADS}
        WHERE ${sql.join(filters, sql` AND `)}
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT ${MAX_EXPORT_ROWS + 1}`.execute(trx);
      const more = rows.length > MAX_EXPORT_ROWS;
      if (more && !query.part) {
        throw new AppError(
          'EXPORT_TOO_LARGE',
          `More than ${MAX_EXPORT_ROWS.toLocaleString('en-IN')} leads match. Narrow the filters (for example a date range) and export in parts.`,
          422,
        );
      }
      if (more) rows.length = MAX_EXPORT_ROWS;
      await this.audit.by(trx, auth, {
        action: 'lead.export',
        entity: 'lead',
        after: {
          count: rows.length,
          format: query.format,
          filters: { ...query, format: undefined },
        },
      });
      const day = new Date().toISOString().slice(0, 10);
      const part = query.part ?? 1;
      const stamp = more || part > 1 ? `${day}-part-${part}` : day;
      const nextAfter = more ? rows[rows.length - 1]!.id : undefined;
      return query.format === 'xlsx'
        ? {
            nextAfter,
            fileName: `leads-${stamp}.xlsx`,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            body: await toXlsx(rows),
          }
        : {
            nextAfter,
            fileName: `leads-${stamp}.csv`,
            contentType: 'text/csv; charset=utf-8',
            body: toCsv(rows),
          };
    });
  }

  /** How many leads are in each queue, for the tabs of the lead screen. */
  async queues(auth: AuthContext) {
    // Counting every lead of a company is the heaviest thing the dashboard does. For people who see
    // many leads (Admins, Super Admins) the answer is reused for a few seconds, and requests that
    // arrive together share one count. A counsellor's own count is cheap and is always fresh.
    // The key holds everything that changes the answer: company, scope, who asks, and whether they
    // also see unassigned leads.
    if (this.queueCache && auth.dataScope !== 'own') {
      const key = [
        auth.tenantId,
        auth.dataScope,
        auth.dataScope === 'team' ? auth.userId : '-',
        auth.permissions.has('lead.assign') ? 'a' : '-',
        auth.permissions.has('lead.dump') ? 'd' : '-',
      ].join('|');
      return this.queueCache.get(key, () => this.countQueues(auth));
    }
    return this.countQueues(auth);
  }

  private countQueues(auth: AuthContext) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const visible = leadVisibility(auth);
      const { rows } = await sql<{
        queue: string;
        n: string;
        unassigned: string;
        due_today: string;
      }>`
        SELECT ${EFFECTIVE_QUEUE} AS queue, count(*) AS n,
               count(*) FILTER (WHERE l.assigned_to IS NULL) AS unassigned,
               count(*) FILTER (WHERE s.is_open AND l.next_followup_at >= now()
                                  AND (l.next_followup_at AT TIME ZONE t.timezone)::date = (now() AT TIME ZONE t.timezone)::date) AS due_today
        ${FROM_LEADS}
        WHERE l.deleted_at IS NULL ${andIf(visible)}
        GROUP BY 1`.execute(trx);

      const counts: Record<string, number> = {
        fresh: 0,
        missed: 0,
        followup: 0,
        counselled: 0,
        fee_paid: 0,
        admitted: 0,
        closed: 0,
      };
      let unassigned = 0;
      let dueToday = 0;
      for (const r of rows) {
        counts[r.queue] = Number(r.n);
        unassigned += Number(r.unassigned);
        dueToday += Number(r.due_today);
      }
      // The dump is a view across the queues, not one of them: leads of any queue can sit in it.
      // Only those who can use the dump are shown it, so everyone else's screen costs the database nothing extra.
      const dump = auth.permissions.has('lead.dump')
        ? Number(
            (
              await sql<{ n: string }>`
                SELECT count(*) AS n FROM leads l
                WHERE l.deleted_at IS NULL AND ${HELD_BY_SUPER_ADMIN} ${andIf(visible)}`.execute(
                trx,
              )
            ).rows[0]!.n,
          )
        : 0;
      return {
        queues: counts,
        unassigned,
        dueToday,
        dump,
        total: Object.values(counts).reduce((a, b) => a + b, 0),
      };
    });
  }

  // ----------------------------------------------------------------- detail

  get(auth: AuthContext, id: string) {
    return this.db.withTenant(auth.tenantId, (trx) => this.detail(trx, auth, id));
  }

  activities(auth: AuthContext, id: string, query: { limit: number; cursor?: string }) {
    return this.db.withTenant(auth.tenantId, async (trx): Promise<Page<ActivityView>> => {
      await this.requireVisible(trx, auth, id);
      const after = decodeCursor(query.cursor, activityCursor);
      const conditions = [sql<SqlBool>`a.lead_id = ${id}::uuid`];
      if (after)
        conditions.push(
          sql<SqlBool>`(a.created_at, a.id) < (${after.t}::timestamptz, ${after.i}::bigint)`,
        );

      const { rows } = await sql<{
        id: string;
        type: string;
        field: string | null;
        old_value: string | null;
        new_value: string | null;
        remark: string | null;
        created_at: Date;
        created_text: string;
        user_id: string | null;
        user_name: string | null;
      }>`
        SELECT a.id::text AS id, a.type, a.field, a.old_value, a.new_value, a.remark, a.created_at,
               a.created_at::text AS created_text, a.user_id, u.name AS user_name
        FROM lead_activities a LEFT JOIN users u ON u.id = a.user_id
        WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT ${query.limit + 1}`.execute(trx);
      const page = toPage(rows, query.limit, (last) => ({ t: last.created_text, i: last.id }));
      return {
        items: page.items.map((r) => ({
          id: r.id,
          type: r.type,
          field: r.field,
          oldValue: r.old_value,
          newValue: r.new_value,
          remark: canSeeSource(auth) ? r.remark : withoutSource(r.remark),
          user: r.user_id ? { id: r.user_id, name: r.user_name ?? '' } : null,
          createdAt: r.created_at,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  // ----------------------------------------------------------------- create

  create(auth: AuthContext, dto: CreateLeadDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      if (dto.followUp && !auth.permissions.has('followup.manage')) throw AppError.forbidden();
      if (dto.followUp) assertFollowUpTime(dto.followUp.dueAt);

      const source = await trx
        .selectFrom('lead_sources')
        .select(['id', 'name', 'is_active'])
        .where('id', '=', dto.sourceId)
        .executeTakeFirst();
      if (!source || !source.is_active)
        throw invalid('SOURCE_INVALID', 'sourceId', 'Choose a lead source that is in use');
      await this.assertExists(trx, 'courses', dto.interestedCourseId, 'interestedCourseId');
      await this.assertExists(trx, 'locations', dto.interestedLocationId, 'interestedLocationId');

      const duplicate = await this.findByPhone(trx, dto.phone);
      if (duplicate) throw duplicateError(duplicate);

      const assignedTo = await this.chooseAssignee(trx, auth, dto, source.id);
      const created = await this.writer.insertLead(trx, {
        tenantId: auth.tenantId,
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        statusId: await this.writer.freshStatusId(trx),
        sourceId: source.id,
        studyMode: dto.studyMode,
        intent: dto.intent,
        expectedClosureOn: dto.expectedClosureOn,
        assignedTo,
        interestedCourseId: dto.interestedCourseId,
        interestedLocationId: dto.interestedLocationId,
        createdBy: auth.userId,
      });
      if (!created) throw duplicateError((await this.findByPhone(trx, dto.phone))!);

      await this.writer.activity(trx, {
        tenantId: auth.tenantId,
        leadId: created.id,
        userId: auth.userId,
        type: 'enquiry',
        remark: `Added by ${auth.name} (${source.name})`,
      });
      if (assignedTo)
        await this.recordAssignment(
          trx,
          auth,
          created.id,
          created.leadNo,
          null,
          assignedTo,
          'Assigned when the lead was added',
        );
      if (dto.note)
        await this.writer.activity(trx, {
          tenantId: auth.tenantId,
          leadId: created.id,
          userId: auth.userId,
          type: 'note',
          remark: dto.note,
        });
      if (dto.followUp) {
        await this.followUps.create(trx, {
          tenantId: auth.tenantId,
          leadId: created.id,
          userId: assignedTo ?? auth.userId,
          dueAt: dto.followUp.dueAt,
          note: dto.followUp.note,
          remindBeforeMin: dto.followUp.remindBeforeMin,
        });
        await this.writer.activity(trx, {
          tenantId: auth.tenantId,
          leadId: created.id,
          userId: auth.userId,
          type: 'followup',
          newValue: dto.followUp.dueAt.toISOString(),
          remark: dto.followUp.note ?? 'Follow-up set',
        });
      }
      return this.detail(trx, auth, created.id);
    });
  }

  // ------------------------------------------------------------------- edit

  update(auth: AuthContext, id: string, dto: UpdateLeadDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const lead = await this.lockVisible(trx, auth, id);
      if (dto.phone && dto.phone !== lead.primary_phone) {
        const taken = await this.findByPhone(trx, dto.phone);
        if (taken && taken.id !== id) throw duplicateError(taken);
      }
      await this.assertExists(trx, 'courses', dto.interestedCourseId, 'interestedCourseId');
      await this.assertExists(trx, 'locations', dto.interestedLocationId, 'interestedLocationId');

      // The columns to change, keyed by their database names, and the same facts under the API's names for the history.
      const next: Record<string, unknown> = {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(dto.email !== undefined && { email: dto.email }),
        ...(dto.intent !== undefined && { intent: dto.intent }),
        ...(dto.studyMode !== undefined && { study_mode: dto.studyMode }),
        ...(dto.expectedClosureOn !== undefined && { expected_closure_on: dto.expectedClosureOn }),
        ...(dto.interestedCourseId !== undefined && {
          interested_course_id: dto.interestedCourseId,
        }),
        ...(dto.interestedLocationId !== undefined && {
          interested_location_id: dto.interestedLocationId,
        }),
        ...(dto.interestNote !== undefined && { interest_note: dto.interestNote }),
      };
      const before = { ...lead, phone: lead.primary_phone };
      const changes = diffFields(before, next, [
        'name',
        'phone',
        'email',
        'intent',
        'study_mode',
        'expected_closure_on',
        'interested_course_id',
        'interested_location_id',
        'interest_note',
      ]);
      if (changes.length === 0) return this.detail(trx, auth, id);

      const columns: Record<string, unknown> = { updated_by: auth.userId };
      for (const c of changes)
        columns[c.field === 'phone' ? 'primary_phone' : c.field] = next[c.field];
      await trx
        .updateTable('leads')
        .set(columns as never)
        .where('id', '=', id)
        .execute();

      for (const c of changes) {
        await this.writer.activity(trx, {
          tenantId: auth.tenantId,
          leadId: id,
          userId: auth.userId,
          type: 'field_change',
          field: c.field,
          oldValue: c.oldValue,
          newValue: c.newValue,
        });
      }
      return this.detail(trx, auth, id);
    });
  }

  addNote(auth: AuthContext, id: string, remark: string) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      await this.requireVisible(trx, auth, id);
      await this.writer.activity(trx, {
        tenantId: auth.tenantId,
        leadId: id,
        userId: auth.userId,
        type: 'note',
        remark,
      });
      await sql`UPDATE leads SET updated_at = now(), updated_by = ${auth.userId} WHERE id = ${id}`.execute(
        trx,
      );
      return { ok: true as const };
    });
  }

  // ----------------------------------------------------------------- status

  changeStatus(auth: AuthContext, id: string, dto: ChangeStatusDto) {
    return this.db.withTenant(auth.tenantId, (trx) => this.changeStatusIn(trx, auth, id, dto));
  }

  /** The same as changeStatus, inside the caller's transaction, so other work can succeed or fail together with it. */
  async changeStatusIn(trx: Trx, auth: AuthContext, id: string, dto: ChangeStatusDto) {
    {
      const lead = await this.lockVisible(trx, auth, id);
      if (dto.followUp && !auth.permissions.has('followup.manage')) throw AppError.forbidden();
      if (dto.followUp) assertFollowUpTime(dto.followUp.dueAt);

      const status = await this.requireStatus(trx, dto.statusId, dto.substatusId);
      const sameStatus =
        lead.status_id === status.id &&
        (dto.substatusId === undefined || dto.substatusId === lead.substatus_id);

      if (!sameStatus) {
        if (!status.selectable)
          throw invalid(
            'STATUS_NOT_OFFERED',
            'statusId',
            `"${status.name}" is not one of the statuses to choose from`,
          );
        this.assertDisposition(status, !!dto.substatusId, dto.remark);
        assertFollowUpForStatus(
          { name: status.name, requiresFollowup: status.requires_followup, isOpen: status.is_open },
          !!dto.followUp,
          await this.followUps.hasUpcoming(trx, id),
        );
        const oldStatus = await trx
          .selectFrom('lead_statuses')
          .select(['name', 'queue', 'is_won'])
          .where('id', '=', lead.status_id)
          .executeTakeFirstOrThrow();
        await this.assertNotLocked(trx, auth, [{ id, ...oldStatus }], status);
        await trx
          .updateTable('leads')
          .set({
            status_id: status.id,
            substatus_id: dto.substatusId ?? null,
            updated_by: auth.userId,
          })
          .where('id', '=', id)
          .execute();
        await this.writer.activity(trx, {
          tenantId: auth.tenantId,
          leadId: id,
          userId: auth.userId,
          type: 'status_change',
          field: 'status',
          oldValue: oldStatus.name,
          newValue: status.name + (status.substatus_name ? ` / ${status.substatus_name}` : ''),
          remark: dto.remark,
        });
        if (!status.is_open) await this.followUps.closeAll(trx, id);
        await this.announceWins(trx, auth, [lead], status);
      } else if (dto.remark) {
        await this.writer.activity(trx, {
          tenantId: auth.tenantId,
          leadId: id,
          userId: auth.userId,
          type: 'note',
          remark: dto.remark,
        });
      }

      // Disposing the lead answers its follow-ups: the ones already due are finished, and when a new date is set every
      // earlier one is too, so nothing is left open by mistake and the overdue counts stay true. A later follow-up stays
      // when no new date is given, because a status that needs a follow-up may rely on it. (A closed status finished them
      // all above.)
      if (status.is_open && (!sameStatus || dto.remark || dto.followUp)) {
        const finished = await this.followUps.closeAnswered(trx, id, !!dto.followUp);
        if (finished > 0) {
          await this.writer.activity(trx, {
            tenantId: auth.tenantId,
            leadId: id,
            userId: auth.userId,
            type: 'followup',
            field: 'done',
            remark:
              finished === 1
                ? 'Earlier follow-up marked done'
                : `${finished} earlier follow-ups marked done`,
          });
        }
      }

      if (dto.followUp && status.is_open) {
        await this.followUps.create(trx, {
          tenantId: auth.tenantId,
          leadId: id,
          userId: lead.assigned_to ?? auth.userId,
          dueAt: dto.followUp.dueAt,
          note: dto.followUp.note,
          remindBeforeMin: dto.followUp.remindBeforeMin,
        });
        await this.writer.activity(trx, {
          tenantId: auth.tenantId,
          leadId: id,
          userId: auth.userId,
          type: 'followup',
          newValue: dto.followUp.dueAt.toISOString(),
          remark: dto.followUp.note ?? 'Follow-up set',
        });
      }
      return this.detail(trx, auth, id);
    }
  }

  bulkStatus(auth: AuthContext, dto: BulkStatusDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const status = await this.requireStatus(trx, dto.statusId, dto.substatusId);
      if (!status.selectable)
        throw invalid(
          'STATUS_NOT_OFFERED',
          'statusId',
          `"${status.name}" is not one of the statuses to choose from`,
        );
      this.assertDisposition(status, !!dto.substatusId, dto.remark);
      if (status.requires_followup && status.is_open) {
        throw AppError.badRequest(
          'BULK_FOLLOWUP_STATUS',
          `"${status.name}" needs a follow-up date for each lead, so it cannot be set in bulk`,
        );
      }
      const leads = await this.lockMany(trx, auth, dto.leadIds);
      const changing = leads.filter(
        (l) =>
          l.status_id !== status.id ||
          (dto.substatusId !== undefined && dto.substatusId !== l.substatus_id),
      );

      if (changing.length > 0) {
        const old = await trx
          .selectFrom('lead_statuses')
          .select(['id', 'name', 'queue', 'is_won'])
          .where('id', 'in', [...new Set(changing.map((l) => l.status_id))])
          .execute();
        const byId = new Map(old.map((r) => [r.id, r]));
        // All or nothing: the person is told how many to untick rather than left guessing which did not change.
        await this.assertNotLocked(
          trx,
          auth,
          changing.map((l) => ({ ...byId.get(l.status_id)!, id: l.id })),
          status,
        );
        // One UPDATE for all of them, and one lookup of the old status names instead of one per lead.
        await sql`UPDATE leads SET status_id = ${status.id}, substatus_id = ${dto.substatusId ?? null}, updated_by = ${auth.userId}
                  WHERE id = ANY (${changing.map((l) => l.id)}::uuid[])`.execute(trx);
        await this.writer.activities(
          trx,
          changing.map((lead) => ({
            tenantId: auth.tenantId,
            leadId: lead.id,
            userId: auth.userId,
            type: 'status_change',
            field: 'status',
            oldValue: byId.get(lead.status_id)?.name ?? null,
            newValue: status.name,
            remark: dto.remark,
          })),
        );
        if (!status.is_open)
          await this.followUps.closeAllMany(
            trx,
            changing.map((l) => l.id),
          );
        await this.announceWins(trx, auth, changing, status);
      }
      return { requested: leads.length, changed: changing.length };
    });
  }

  // ----------------------------------------------------------------- assign

  assign(auth: AuthContext, id: string, dto: AssignDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const lead = await this.lockVisible(trx, auth, id);
      const target = dto.userId
        ? await this.assignable(trx, auth, dto.userId, dto.allowUnavailable)
        : null;
      if ((lead.assigned_to ?? null) !== (target?.id ?? null)) {
        await this.reassign(trx, auth, [lead], target);
      }
      return this.detail(trx, auth, id);
    });
  }

  bulkAssign(auth: AuthContext, dto: BulkAssignDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const target = dto.userId
        ? await this.assignable(trx, auth, dto.userId, dto.allowUnavailable)
        : null;
      const leads = await this.lockMany(trx, auth, dto.leadIds);
      const moving = leads.filter((l) => (l.assigned_to ?? null) !== (target?.id ?? null));
      if (moving.length > 0) await this.reassign(trx, auth, moving, target);
      return { requested: leads.length, changed: moving.length };
    });
  }

  // ---------------------------------------------------------------- the dump

  /**
   * The leads a take-back means: the ones ticked, or every lead the list's filters match. Leads the caller already holds
   * are left out (taking back what is already yours moves nothing, and a run that finds them again would never finish),
   * unless `includeMine` is set, which is how the preview counts them.
   */
  private takeBackWhere(
    auth: AuthContext,
    dto: TakeBackDto,
    includeMine = false,
    forChoosing = false,
  ) {
    let c: ReturnType<typeof sql<SqlBool>>[];
    if (dto.leadIds) {
      c = [sql<SqlBool>`l.deleted_at IS NULL`, sql<SqlBool>`l.id = ANY(${dto.leadIds}::uuid[])`];
      const visible = leadVisibility(auth);
      if (visible) c.push(visible as never);
    } else {
      c = this.filters(auth, { ...dto.filter!, limit: 1, sort: 'newest', dir: 'asc' });
    }
    // Only from the people the Super Admin chose (the preview leaves this out, to list everyone to choose from).
    if (dto.fromUserIds && !forChoosing)
      c.push(sql<SqlBool>`l.assigned_to = ANY(${dto.fromUserIds}::uuid[])`);
    // A lead held by any Super Admin is already in the dump; moving it between Super Admins is not a take-back from a
    // counsellor, and would be counted as one.
    // (An unassigned lead has a NULL owner, so the test is spelled to keep it.)
    if (!includeMine) c.push(sql<SqlBool>`(l.assigned_to IS NULL OR NOT (${HELD_BY_SUPER_ADMIN}))`);
    return sql.join(c, sql` AND `);
  }

  /** What a take-back would do, before it is done: how many leads, and from whom. Nothing is changed. */
  takeBackPreview(auth: AuthContext, dto: TakeBackDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const { rows } = await sql<{ id: string | null; name: string | null; n: string }>`
        SELECT l.assigned_to AS id, a.name, count(*) AS n
        ${FROM_LEADS}
        WHERE ${this.takeBackWhere(auth, dto, false, true)}
        GROUP BY l.assigned_to, a.name
        ORDER BY count(*) DESC, a.name`.execute(trx);
      const mine = await sql<{ n: string }>`
        SELECT count(*) AS n ${FROM_LEADS}
        WHERE ${this.takeBackWhere(auth, dto, true, true)} AND l.assigned_to = ${auth.userId}::uuid`.execute(
        trx,
      );
      return {
        total: rows.reduce((n, r) => n + Number(r.n), 0),
        from: rows
          .filter((r) => r.id)
          .map((r) => ({ id: r.id!, name: r.name ?? 'Unknown', leads: Number(r.n) })),
        unassigned: Number(rows.find((r) => !r.id)?.n ?? 0),
        alreadyYours: Number(mine.rows[0]!.n),
      };
    });
  }

  /**
   * Takes leads back from the people who hold them and puts them in the caller's name: the lead dump. Nothing is deleted:
   * each lead keeps its status, notes, calls and history, and gets a line saying it was taken back. The previous owners
   * are told how many leads were taken. At most MAX_TRANSFER leads move per call; the answer says how many are left, so
   * the screen calls again until none are.
   */
  takeBack(auth: AuthContext, dto: TakeBackDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const me = await this.assignable(trx, auth, auth.userId, true);
      const where = this.takeBackWhere(auth, dto);
      const { rows: due } = await sql<{ id: string }>`
        SELECT l.id ${FROM_LEADS} WHERE ${where}
        ORDER BY l.created_at, l.id LIMIT ${MAX_TRANSFER}`.execute(trx);
      const ids = due.map((r) => r.id);
      const { rows: total } = await sql<{ n: string }>`
        SELECT count(*) AS n ${FROM_LEADS} WHERE ${where}`.execute(trx);
      const remaining = Math.max(0, Number(total[0]!.n) - ids.length);

      const from = new Map<string, { name: string; leads: number }>();
      let unassigned = 0;
      for (let at = 0; at < ids.length; at += 200) {
        const batch = await this.lockMany(trx, auth, ids.slice(at, at + 200));
        for (const lead of batch) {
          if (!lead.assigned_to) unassigned++;
          else {
            const seen = from.get(lead.assigned_to);
            if (seen) seen.leads++;
            else from.set(lead.assigned_to, { name: lead.assignee_name ?? 'Unknown', leads: 1 });
          }
        }
        await this.reassign(trx, auth, batch, me, `Taken back by ${auth.name}`);
      }
      for (const [userId, f] of from)
        await this.notifications.notify(trx, {
          tenantId: auth.tenantId,
          userIds: [userId],
          type: 'assignment',
          payload: { event: 'leads_taken_back', count: f.leads, by: auth.name },
        });
      const people = [...from].map(([id, f]) => ({ id, name: f.name, leads: f.leads }));
      await this.audit.by(trx, auth, {
        action: 'lead.take_back',
        entity: 'user',
        entityId: auth.userId,
        after: { moved: ids.length, remaining, unassigned, from: people },
      });
      return { moved: ids.length, remaining, unassigned, from: people };
    });
  }

  /**
   * What the lead dump holds and what has moved in and out of it: for the Super Admins, who all see the same figures.
   * "In" is what was taken back from counsellors, "out" what was handed out again, both from the audit log, so the record
   * is the same one that is kept for every change. Leads put straight into a Super Admin's name (an import given to one
   * person) are in the dump but are not "taken back", so they appear in the first figure and not in the others.
   */
  dumpSummary(auth: AuthContext) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const visible = leadVisibility(auth);
      const held = await sql<{
        total: string;
        open: string;
        closed: string;
        open_online: string;
        open_regular: string;
        open_other: string;
        online: string;
        regular: string;
        other: string;
      }>`
        SELECT count(*) AS total,
               count(*) FILTER (WHERE l.study_mode = 'online') AS online,
               count(*) FILTER (WHERE l.study_mode = 'regular') AS regular,
               count(*) FILTER (WHERE l.study_mode IS NULL) AS other,
               count(*) FILTER (WHERE s.is_open) AS open,
               count(*) FILTER (WHERE NOT s.is_open) AS closed,
               count(*) FILTER (WHERE s.is_open AND l.study_mode = 'online') AS open_online,
               count(*) FILTER (WHERE s.is_open AND l.study_mode = 'regular') AS open_regular,
               count(*) FILTER (WHERE s.is_open AND l.study_mode IS NULL) AS open_other
        FROM leads l JOIN lead_statuses s ON s.id = l.status_id
        WHERE l.deleted_at IS NULL AND ${HELD_BY_SUPER_ADMIN} ${andIf(visible)}`.execute(trx);

      const { rows: runs } = await sql<{
        at: Date;
        actor_id: string | null;
        actor_name: string | null;
        action: string;
        after: {
          moved?: number;
          unassigned?: number;
          handedOut?: number;
          from?: { name: string; leads: number }[];
          to?: { name: string; leads: number }[];
        } | null;
        today: boolean;
      }>`
        SELECT a.created_at AS at, a.actor_id, u.name AS actor_name, a.action, a.after,
               (a.created_at AT TIME ZONE t.timezone)::date = (now() AT TIME ZONE t.timezone)::date AS today
        FROM audit_logs a CROSS JOIN tenants t LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.action IN ('lead.take_back', 'lead.hand_out')
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 2000`.execute(trx);

      const totals = {
        takenBack: { today: 0, allTime: 0 },
        handedOut: { today: 0, allTime: 0 },
      };
      const parsed: DumpRun[] = [];
      for (const r of runs) {
        const back = r.action === 'lead.take_back';
        const leads = Number((back ? r.after?.moved : r.after?.handedOut) ?? 0);
        const t = back ? totals.takenBack : totals.handedOut;
        t.allTime += leads;
        if (r.today) t.today += leads;
        if (leads > 0)
          parsed.push({
            at: r.at,
            actorId: r.actor_id,
            actorName: r.actor_name,
            action: back ? 'take_back' : 'hand_out',
            leads,
            people: [
              ...((back ? r.after?.from : r.after?.to) ?? []).map((p) => ({
                name: p.name,
                leads: p.leads,
              })),
              // Leads that nobody held when they were taken back have no name to show.
              ...(back && r.after?.unassigned
                ? [{ name: 'Not assigned', leads: r.after.unassigned }]
                : []),
            ],
          });
      }
      const h = held.rows[0]!;
      return {
        inDump: {
          total: Number(h.total),
          open: Number(h.open),
          closed: Number(h.closed),
          openOnline: Number(h.open_online),
          openRegular: Number(h.open_regular),
          openOther: Number(h.open_other),
          // Open and closed together, so the three add up to `total`.
          online: Number(h.online),
          regular: Number(h.regular),
          other: Number(h.other),
        },
        takenBack: totals.takenBack,
        handedOut: totals.handedOut,
        log: mergeRuns(parsed).slice(0, 30),
      };
    });
  }

  /**
   * The counsellors the dump could be handed to, each with the reason they cannot take leads right now, if any. The test is
   * the one automatic hand-out uses for a new lead: checked in today and not out, not on approved leave, not on a break,
   * and their "automatic leads" switch on (a person taken off automatic leads is not given a pile by hand either).
   */
  private async handOutPeople(trx: Trx, dto: HandOutDto) {
    const { rows } = await sql<{ id: string; name: string; auto: boolean }>`
      SELECT u.id, u.name, u.receives_auto_leads AS auto
      FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.status = 'active' AND r.system_key = 'counsellor'
      ORDER BY u.name, u.id`.execute(trx);
    const people: { id: string; name: string; notReady: NotReady | null }[] = [];
    for (const u of rows) {
      let notReady: NotReady | null;
      if (dto.userIds && !dto.userIds.includes(u.id)) notReady = 'not_chosen';
      else
        notReady =
          (await this.assignees.unavailableReason(trx, u.id)) ?? (u.auto ? null : 'auto_off');
      people.push({ id: u.id, name: u.name, notReady });
    }
    return people;
  }

  /** The dump's leads that can be handed out: open ones (a closed lead is not work), of the kind of course chosen. */
  private handOutWhere(auth: AuthContext, dto: HandOutDto) {
    const c = [sql<SqlBool>`l.deleted_at IS NULL`, HELD_BY_SUPER_ADMIN, sql<SqlBool>`s.is_open`];
    if (dto.studyMode === 'none') c.push(sql<SqlBool>`l.study_mode IS NULL`);
    else if (dto.studyMode) c.push(sql<SqlBool>`l.study_mode = ${dto.studyMode}`);
    const visible = leadVisibility(auth);
    if (visible) c.push(visible as never);
    return sql.join(c, sql` AND `);
  }

  /** Who would get how many leads if the dump were handed out now. Nothing is changed. */
  handOutPreview(auth: AuthContext, dto: HandOutDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const people = await this.handOutPeople(trx, dto);
      const ready = people.filter((p) => !p.notReady);
      const { rows } = await sql<{ n: string }>`
        SELECT count(*) AS n FROM leads l JOIN lead_statuses s ON s.id = l.status_id
        WHERE ${this.handOutWhere(auth, dto)}`.execute(trx);
      const inDump = Number(rows[0]!.n);
      const closed = await sql<{ n: string }>`
        SELECT count(*) AS n FROM leads l JOIN lead_statuses s ON s.id = l.status_id
        WHERE l.deleted_at IS NULL AND ${HELD_BY_SUPER_ADMIN} AND NOT s.is_open`.execute(trx);
      const dealt = dealOut(
        Array.from({ length: Math.min(inDump, ready.length * dto.perPerson) }, (_v, i) =>
          String(i),
        ),
        ready,
        dto.perPerson,
      );
      return {
        perPerson: dto.perPerson,
        inDump,
        closedInDump: Number(closed.rows[0]!.n),
        willHandOut: [...dealt.values()].reduce((n, l) => n + l.length, 0),
        people: people.map((p) => ({
          id: p.id,
          name: p.name,
          notReady: p.notReady,
          willGet: dealt.get(p.id)?.length ?? 0,
        })),
      };
    });
  }

  /**
   * Hands the open leads of the dump out to the counsellors who are working now: each gets up to `perPerson`, dealt in turn
   * from the oldest lead, so when the dump is short nobody gets a full pile while another gets none. What is left stays in
   * the dump for the next time. Each lead keeps its status and history and gets a line saying where it came from; each
   * counsellor is told how many they were given.
   */
  handOut(auth: AuthContext, dto: HandOutDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const ready = (await this.handOutPeople(trx, dto)).filter((p) => !p.notReady);
      if (ready.length === 0)
        throw new AppError(
          'NO_ONE_AVAILABLE',
          'No counsellor is ready to take leads right now. They must have checked in, not be on a break or leave, and not be taken off automatic leads.',
          409,
        );
      // The rows are locked as they are read, and a lead another Super Admin is handing out at this moment is skipped,
      // so one lead can never go to two people.
      const { rows: due } = await sql<{ id: string }>`
        SELECT l.id FROM leads l JOIN lead_statuses s ON s.id = l.status_id
        WHERE ${this.handOutWhere(auth, dto)}
        ORDER BY l.created_at, l.id
        LIMIT ${ready.length * dto.perPerson}
        FOR UPDATE OF l SKIP LOCKED`.execute(trx);
      const dealt = dealOut(
        due.map((r) => r.id),
        ready,
        dto.perPerson,
      );
      const to: { id: string; name: string; leads: number }[] = [];
      for (const person of ready) {
        const ids = dealt.get(person.id) ?? [];
        if (ids.length === 0) continue;
        const leads = await this.lockMany(trx, auth, ids);
        await this.reassign(
          trx,
          auth,
          leads,
          person,
          `Handed out from the lead dump by ${auth.name}`,
        );
        to.push({ id: person.id, name: person.name, leads: ids.length });
      }
      const handedOut = to.reduce((n, p) => n + p.leads, 0);
      const { rows: left } = await sql<{ n: string }>`
        SELECT count(*) AS n FROM leads l JOIN lead_statuses s ON s.id = l.status_id
        WHERE ${this.handOutWhere(auth, dto)}`.execute(trx);
      await this.audit.by(trx, auth, {
        action: 'lead.hand_out',
        entity: 'user',
        entityId: auth.userId,
        after: {
          perPerson: dto.perPerson,
          studyMode: dto.studyMode ?? null,
          handedOut,
          left: Number(left[0]!.n),
          to,
        },
      });
      return { handedOut, left: Number(left[0]!.n), to };
    });
  }

  /**
   * Takes the leads one person holds and gives them to others, shared out evenly in turn. It is for
   * the day someone is not doing well and their work has to go elsewhere. Only leads the caller may
   * see are moved, the person's open follow-ups go with them, and every move is in the lead's history.
   * At most MAX_TRANSFER leads move in one go; the answer says how many are left so it can be run again.
   * With `pauseAutomation` the person is also taken out of the automatic hand-out.
   */
  transferAll(auth: AuthContext, dto: TransferLeadsDto) {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      if (dto.toUserIds.includes(dto.fromUserId)) {
        throw AppError.badRequest('TRANSFER_TO_SELF', 'Choose other people to give the leads to', [
          { field: 'toUserIds', message: 'Choose other people to give the leads to' },
        ]);
      }
      // The person the leads come from must be inside the caller's reach (404 otherwise).
      const reach = scopeCondition(auth, 'u.id');
      const { rows: from } = await sql<{ id: string; name: string }>`
        SELECT u.id, u.name FROM users u WHERE u.id = ${dto.fromUserId}::uuid ${andIf(reach)}`.execute(
        trx,
      );
      if (!from[0]) throw AppError.notFound('Person');

      const targets: { id: string; name: string }[] = [];
      for (const id of dto.toUserIds)
        targets.push(await this.assignable(trx, auth, id, dto.allowUnavailable));

      const visible = leadVisibility(auth);
      const { rows: due } = await sql<{ id: string }>`
        SELECT l.id FROM leads l JOIN lead_statuses s ON s.id = l.status_id
        WHERE l.assigned_to = ${dto.fromUserId}::uuid AND l.deleted_at IS NULL
          ${dto.which === 'open' ? sql`AND s.is_open` : sql``}
          ${andIf(visible)}
        ORDER BY l.created_at, l.id
        LIMIT ${MAX_TRANSFER + 1}`.execute(trx);
      const ids = due.slice(0, MAX_TRANSFER).map((r) => r.id);
      const remaining = due.length > MAX_TRANSFER ? due.length - MAX_TRANSFER : 0;

      // The leads are dealt out one by one so every target gets the same number, give or take one.
      const given = new Map<string, number>(targets.map((t) => [t.id, 0]));
      for (let from_ = 0; from_ < ids.length; from_ += 200) {
        const batch = await this.lockMany(trx, auth, ids.slice(from_, from_ + 200));
        const byTarget = new Map<string, LockedLead[]>();
        batch.forEach((lead, i) => {
          const target = targets[(from_ + i) % targets.length]!;
          byTarget.set(target.id, [...(byTarget.get(target.id) ?? []), lead]);
        });
        for (const [targetId, leads] of byTarget) {
          await this.reassign(
            trx,
            auth,
            leads,
            targets.find((t) => t.id === targetId)!,
          );
          given.set(targetId, (given.get(targetId) ?? 0) + leads.length);
        }
      }

      if (dto.pauseAutomation)
        await sql`UPDATE users SET receives_auto_leads = false WHERE id = ${dto.fromUserId}::uuid`.execute(
          trx,
        );
      await this.audit.by(trx, auth, {
        action: 'lead.transfer',
        entity: 'user',
        entityId: dto.fromUserId,
        after: {
          from: from[0].name,
          moved: ids.length,
          remaining,
          which: dto.which,
          pausedAutomation: dto.pauseAutomation,
          to: targets.map((t) => ({ name: t.name, leads: given.get(t.id) ?? 0 })),
        },
      });
      return {
        moved: ids.length,
        remaining,
        pausedAutomation: dto.pauseAutomation,
        to: targets.map((t) => ({ id: t.id, name: t.name, leads: given.get(t.id) ?? 0 })),
      };
    });
  }

  // ----------------------------------------------------------------- delete

  /** remove() for the leads that were ticked: all of them or none. */
  bulkDelete(auth: AuthContext, dto: BulkDeleteDto): Promise<{ deleted: number }> {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const leads = await this.lockMany(trx, auth, dto.leadIds);
      const ids = leads.map((l) => l.id);
      await sql`UPDATE leads SET deleted_at = now(), updated_by = ${auth.userId} WHERE id = ANY(${ids}::uuid[])`.execute(
        trx,
      );
      await this.followUps.closeAllMany(trx, ids);
      await this.writer.activities(
        trx,
        leads.map((lead) => ({
          tenantId: auth.tenantId,
          leadId: lead.id,
          userId: auth.userId,
          type: 'field_change',
          field: 'deleted',
          oldValue: null,
          newValue: 'yes',
          remark: `Lead ${lead.lead_no} deleted by ${auth.name}`,
        })),
      );
      return { deleted: ids.length };
    });
  }

  remove(auth: AuthContext, id: string): Promise<void> {
    return this.db.withTenant(auth.tenantId, async (trx) => {
      const lead = await this.lockVisible(trx, auth, id);
      await sql`UPDATE leads SET deleted_at = now(), updated_by = ${auth.userId} WHERE id = ${id}`.execute(
        trx,
      );
      await this.followUps.closeAll(trx, id);
      await this.writer.activity(trx, {
        tenantId: auth.tenantId,
        leadId: id,
        userId: auth.userId,
        type: 'field_change',
        field: 'deleted',
        oldValue: null,
        newValue: 'yes',
        remark: `Lead ${lead.lead_no} deleted by ${auth.name}`,
      });
    });
  }

  /**
   * Erases everything that identifies the student (see migration 032), then removes their files from
   * the file store. The lead row stays as an anonymous number. Cannot be undone.
   */
  async erase(auth: AuthContext, id: string): Promise<{ filesRemoved: number }> {
    const keys = await this.db.withTenant(auth.tenantId, async (trx) => {
      const lead = await this.lockVisible(trx, auth, id);
      const { rows } = await sql<{
        keys: string[] | null;
      }>`SELECT erase_lead(${id}::uuid) AS keys`.execute(trx);
      if (rows[0]?.keys == null) throw AppError.notFound('Lead');
      await this.followUps.closeAll(trx, id);
      await this.writer.activity(trx, {
        tenantId: auth.tenantId,
        leadId: id,
        userId: auth.userId,
        type: 'field_change',
        field: 'erased',
        oldValue: null,
        newValue: 'yes',
        remark: `Personal data of lead ${lead.lead_no} erased by ${auth.name}`,
      });
      await this.audit.by(trx, auth, {
        action: 'lead.erase',
        entity: 'lead',
        entityId: id,
        after: { leadNo: lead.lead_no, files: rows[0].keys.length },
      });
      return rows[0].keys;
    });
    // After the commit: if a file cannot be removed the data is already gone from the database, and the
    // orphan file has no row pointing to it. A missing file is not an error.
    for (const key of keys) await this.storage.delete(key);
    return { filesRemoved: keys.length };
  }

  // ---------------------------------------------------------------- helpers

  private filters(auth: AuthContext, q: ListLeadsDto) {
    const c: ReturnType<typeof sql<SqlBool>>[] = [sql<SqlBool>`l.deleted_at IS NULL`];
    const visible = leadVisibility(auth);
    if (visible) c.push(visible as never);

    const term = q.q ? classifySearch(q.q) : null;
    if (term?.kind === 'lead_no') c.push(sql<SqlBool>`l.lead_no = ${term.value}::bigint`);
    else if (term?.kind === 'lead_no_or_phone') {
      c.push(
        sql<SqlBool>`(l.lead_no = ${term.value}::bigint OR l.id = ANY (ARRAY(SELECT lead_ids_matching_phone(${likePattern(term.digits)}))))`,
      );
    }
    // Name, email and phone searches go through two database functions (migration 025). Under
    // row-level security PostgreSQL cannot use a trigram index for LIKE directly, so a plain
    // "name ILIKE ..." read every lead of the company (170 to 300 ms at 300,000 leads). The functions
    // find the matching ids through the indexes, for the current company only; the lead must be in
    // that set and is still subject to the caller's row-level security and data scope.
    // "= ANY (ARRAY(...))" makes the database fetch the ids first. With "IN (SELECT ...)" it walked all
    // leads in date order and checked each one (383 ms against 3 ms for a specific name at 300,000 leads).
    else if (term?.kind === 'text' && term.value.length < 3) {
      throw AppError.badRequest('SEARCH_TOO_SHORT', 'Type at least 3 letters to search', [
        { field: 'q', message: 'Type at least 3 letters to search' },
      ]);
    } else if (term?.kind === 'phone') {
      c.push(
        sql<SqlBool>`l.id = ANY (ARRAY(SELECT lead_ids_matching_phone(${likePattern(term.value)})))`,
      );
    } else if (term?.kind === 'text') {
      c.push(
        sql<SqlBool>`l.id = ANY (ARRAY(SELECT lead_ids_matching_text(${likePattern(term.value)})))`,
      );
    }

    if (q.queue === 'open') c.push(sql<SqlBool>`${EFFECTIVE_QUEUE} NOT IN ('closed', 'admitted')`);
    else if (q.queue) c.push(sql<SqlBool>`${EFFECTIVE_QUEUE} = ${q.queue}`);
    if (q.statusId) c.push(sql<SqlBool>`l.status_id = ${q.statusId}::uuid`);
    if (q.sourceId && canSeeSource(auth)) c.push(sql<SqlBool>`l.source_id = ${q.sourceId}::uuid`);
    if (q.intent) c.push(sql<SqlBool>`l.intent = ${q.intent}`);
    if (q.studyMode === 'none') c.push(sql<SqlBool>`l.study_mode IS NULL`);
    else if (q.studyMode) c.push(sql<SqlBool>`l.study_mode = ${q.studyMode}`);
    for (const field of ['course', 'region'] as const) {
      const wanted = q[field];
      if (wanted)
        c.push(
          sql<SqlBool>`lower(${FILTER_EXPR[field]}) IN (SELECT lower(v) FROM unnest(${wanted}::text[]) AS v)`,
        );
    }
    if (q.assignedTo === 'me') c.push(sql<SqlBool>`l.assigned_to = ${auth.userId}::uuid`);
    else if (q.assignedTo === 'unassigned') c.push(sql<SqlBool>`l.assigned_to IS NULL`);
    else if (q.assignedTo === 'dump') c.push(HELD_BY_SUPER_ADMIN);
    else if (q.assignedTo) c.push(sql<SqlBool>`l.assigned_to = ${q.assignedTo}::uuid`);
    if (q.createdFrom)
      c.push(
        sql<SqlBool>`l.created_at >= (${q.createdFrom}::date::timestamp AT TIME ZONE t.timezone)`,
      );
    if (q.createdTo)
      c.push(
        sql<SqlBool>`l.created_at < ((${q.createdTo}::date + 1)::timestamp AT TIME ZONE t.timezone)`,
      );
    if (q.createdAfter) c.push(sql<SqlBool>`l.created_at >= ${q.createdAfter}::timestamptz`);
    if (q.junk === 'only') c.push(sql<SqlBool>`s.is_junk`);
    if (q.junk === 'hide') c.push(sql<SqlBool>`NOT s.is_junk`);
    if (q.followup === 'overdue') c.push(sql<SqlBool>`s.is_open AND l.next_followup_at < now()`);
    if (q.followup === 'today')
      c.push(
        sql<SqlBool>`s.is_open AND l.next_followup_at >= now() AND (l.next_followup_at AT TIME ZONE t.timezone)::date = (now() AT TIME ZONE t.timezone)::date`,
      );
    if (q.followup === 'upcoming')
      c.push(
        sql<SqlBool>`s.is_open AND (l.next_followup_at AT TIME ZONE t.timezone)::date > (now() AT TIME ZONE t.timezone)::date`,
      );
    return c;
  }

  /** A lead the caller may see, or a 404. A 404 (not a 403) hides that it exists. */
  private async requireVisible(trx: Trx, auth: AuthContext, id: string): Promise<void> {
    const visible = leadVisibility(auth);
    const { rows } = await sql<{ id: string }>`
      SELECT l.id FROM leads l WHERE l.id = ${id} AND l.deleted_at IS NULL ${andIf(visible)}`.execute(
      trx,
    );
    if (!rows[0]) throw AppError.notFound('Lead');
  }

  /** The same, locked for the rest of the transaction because it is about to change. */
  private async lockVisible(trx: Trx, auth: AuthContext, id: string): Promise<LockedLead> {
    const rows = await this.lockMany(trx, auth, [id]).catch((e: unknown) => {
      if (e instanceof AppError && e.status === 404) throw AppError.notFound('Lead');
      throw e;
    });
    return rows[0]!;
  }

  private async lockMany(trx: Trx, auth: AuthContext, ids: string[]): Promise<LockedLead[]> {
    const visible = leadVisibility(auth);
    const { rows } = await sql<LockedLead>`
      SELECT l.id, l.lead_no::text AS lead_no, l.name, l.primary_phone, l.email, l.intent, l.study_mode,
             l.expected_closure_on::text AS expected_closure_on, l.interested_course_id, l.interested_location_id,
             l.interest_note, l.status_id, l.substatus_id, l.assigned_to, a.name AS assignee_name
      FROM leads l LEFT JOIN users a ON a.id = l.assigned_to
      WHERE l.id = ANY(${ids}::uuid[]) AND l.deleted_at IS NULL ${andIf(visible)}
      ORDER BY l.id
      FOR UPDATE OF l`.execute(trx);
    if (rows.length !== ids.length) {
      const found = new Set(rows.map((r) => r.id));
      const missing = ids.filter((i) => !found.has(i));
      throw new AppError(
        'LEADS_NOT_FOUND',
        `${missing.length} of the leads could not be found`,
        404,
        undefined,
        undefined,
        { missing },
      );
    }
    return rows;
  }

  private async detail(trx: Trx, auth: AuthContext, id: string) {
    const visible = leadVisibility(auth);
    const { rows } = await sql<DetailRow>`
      SELECT l.id, l.lead_no::text AS lead_no, l.name, l.primary_phone, l.email, l.intent, l.study_mode,
             l.expected_closure_on::text AS expected_closure_on, l.interest_note, l.next_followup_at, l.first_called_at,
             l.assigned_at, l.created_at, l.updated_at, l.assigned_to, a.name AS assignee_name,
             s.id AS status_id, s.name AS status_name, s.queue AS status_queue, s.is_open AS status_open,
             s.requires_followup, ${EFFECTIVE_QUEUE} AS queue, ss.id AS substatus_id, ss.name AS substatus_name,
             src.id AS source_id, src.name AS source_name,
             c.id AS course_id, c.name AS course_name, loc.id AS location_id, loc.name AS location_name, loc.type AS location_type,
             cb.name AS created_by_name,
             (SELECT count(*) FROM followups f WHERE f.lead_id = l.id AND f.done_at IS NULL) AS open_followups
      ${FROM_LEADS}
      LEFT JOIN lead_substatuses ss ON ss.id = l.substatus_id
      LEFT JOIN courses c ON c.id = l.interested_course_id
      LEFT JOIN locations loc ON loc.id = l.interested_location_id
      LEFT JOIN users cb ON cb.id = l.created_by
      WHERE l.id = ${id} AND l.deleted_at IS NULL ${andIf(visible)}`.execute(trx);
    const r = rows[0];
    if (!r) throw AppError.notFound('Lead');

    const phones = await trx
      .selectFrom('lead_phones')
      .select(['id', 'phone', 'label'])
      .where('lead_id', '=', id)
      .execute();
    const { rows: enquiries } = await sql<{
      source: string;
      form_name: string | null;
      page_path: string | null;
      utm_source: string | null;
      utm_medium: string | null;
      utm_campaign: string | null;
      created_at: Date;
    }>`
      SELECT s.name AS source, e.form_name, e.page_path, e.utm_source, e.utm_medium, e.utm_campaign, e.created_at
      FROM lead_enquiries e JOIN lead_sources s ON s.id = e.source_id WHERE e.lead_id = ${id} ORDER BY e.created_at`.execute(
      trx,
    );

    return {
      ...leadCore(r),
      status: {
        id: r.status_id,
        name: r.status_name,
        queue: r.status_queue,
        isOpen: r.status_open,
        requiresFollowup: r.requires_followup,
      },
      substatus: r.substatus_id ? { id: r.substatus_id, name: r.substatus_name! } : null,
      queue: r.queue,
      source: canSeeSource(auth) ? { id: r.source_id, name: r.source_name } : null,
      assignedTo: r.assigned_to ? { id: r.assigned_to, name: r.assignee_name ?? '' } : null,
      assignedAt: r.assigned_at,
      interestedCourse: r.course_id ? { id: r.course_id, name: r.course_name! } : null,
      interestedLocation: r.location_id
        ? { id: r.location_id, name: r.location_name!, type: r.location_type! }
        : null,
      nextFollowupAt: r.next_followup_at,
      firstCalledAt: r.first_called_at,
      openFollowUps: Number(r.open_followups),
      createdBy: r.created_by_name,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      extraPhones: phones.map((p) => ({ id: p.id, phone: p.phone, label: p.label })),
      enquiries: enquiries.map((e) =>
        canSeeSource(auth)
          ? {
              source: e.source,
              formName: e.form_name,
              page: e.page_path,
              utm: { source: e.utm_source, medium: e.utm_medium, campaign: e.utm_campaign },
              at: e.created_at,
            }
          : {
              source: null,
              formName: null,
              page: null,
              utm: { source: null, medium: null, campaign: null },
              at: e.created_at,
            },
      ),
    };
  }

  private async findByPhone(trx: Trx, phone: string) {
    const { rows } = await sql<{
      id: string;
      lead_no: string;
      name: string;
      assignee_name: string | null;
    }>`
      SELECT l.id, l.lead_no::text AS lead_no, l.name, a.name AS assignee_name
      FROM leads l LEFT JOIN users a ON a.id = l.assigned_to
      WHERE l.deleted_at IS NULL
        AND (l.primary_phone = ${phone} OR EXISTS (SELECT 1 FROM lead_phones x WHERE x.lead_id = l.id AND x.phone = ${phone}))
      LIMIT 1`.execute(trx);
    return rows[0];
  }

  /** The person who will own a new lead. */
  private async chooseAssignee(
    trx: Trx,
    auth: AuthContext,
    dto: CreateLeadDto,
    sourceId: string,
  ): Promise<string | null> {
    if (!auth.permissions.has('lead.assign')) return auth.userId; // whoever adds a lead owns it
    if (dto.assignTo === null) return null;
    if (dto.assignTo)
      return (await this.assignable(trx, auth, dto.assignTo, dto.allowUnavailable)).id;

    const policy = await this.writer.policy(trx);
    if (!policy.autoAssign) return null;
    const choice = await this.assignment.choose(trx, auth.tenantId, {
      sourceId,
      courseId: dto.interestedCourseId ?? null,
      locationId: dto.interestedLocationId ?? null,
      studyMode: dto.studyMode ?? null,
    });
    return choice.userId;
  }

  private assignable(trx: Trx, auth: AuthContext, userId: string, allowUnavailable?: boolean) {
    return this.assignees.ensure(trx, auth, userId, { allowUnavailable });
  }

  /** Moves leads to a new owner (or to nobody), with history, follow-ups and a notification. */
  private async reassign(
    trx: Trx,
    auth: AuthContext,
    leads: LockedLead[],
    target: { id: string; name: string } | null,
    remark?: string,
  ): Promise<void> {
    const ids = leads.map((l) => l.id);
    await sql`
      UPDATE leads SET assigned_to = ${target?.id ?? null},
                       assigned_at = ${target ? sql`clock_timestamp()` : null}, updated_by = ${auth.userId}
      WHERE id = ANY(${ids}::uuid[])`.execute(trx);
    // Open follow-ups belong to whoever now owns the lead.
    if (target)
      await sql`UPDATE followups SET user_id = ${target.id} WHERE lead_id = ANY(${ids}::uuid[]) AND done_at IS NULL`.execute(
        trx,
      );

    await this.writer.activities(
      trx,
      leads.map((lead) => ({
        tenantId: auth.tenantId,
        leadId: lead.id,
        userId: auth.userId,
        type: 'assignment',
        field: 'assigned_to',
        oldValue: lead.assignee_name,
        newValue: target?.name ?? null,
        remark: remark ?? `By ${auth.name}`,
      })),
    );
    if (target && target.id !== auth.userId) {
      await this.notifications.notify(trx, {
        tenantId: auth.tenantId,
        userIds: [target.id],
        type: 'assignment',
        payload:
          leads.length === 1
            ? {
                event: 'lead_assigned',
                leadId: leads[0]!.id,
                leadNo: leads[0]!.lead_no,
                name: leads[0]!.name,
                by: auth.name,
              }
            : { event: 'leads_assigned', count: leads.length, by: auth.name },
      });
    }
  }

  private async recordAssignment(
    trx: Trx,
    auth: AuthContext,
    leadId: string,
    leadNo: string,
    from: string | null,
    toUserId: string,
    remark: string,
  ): Promise<void> {
    const to = await trx
      .selectFrom('users')
      .select('name')
      .where('id', '=', toUserId)
      .executeTakeFirstOrThrow();
    await this.writer.activity(trx, {
      tenantId: auth.tenantId,
      leadId,
      userId: auth.userId,
      type: 'assignment',
      field: 'assigned_to',
      oldValue: from,
      newValue: to.name,
      remark,
    });
    if (toUserId !== auth.userId) {
      await this.notifications.notify(trx, {
        tenantId: auth.tenantId,
        userIds: [toUserId],
        type: 'assignment',
        payload: { event: 'lead_assigned', leadId, leadNo, by: auth.name },
      });
    }
  }

  /**
   * Leads that just moved into a "won" status, from one that was not: everyone in the company hears who won them, as a
   * small celebration. The win belongs to the counsellor who holds the lead (or the person who set the status, if nobody
   * does). Only the counsellor's name and the Lead ID are shared, not the student's details, since most people cannot open
   * other people's leads. A lead that bounces out of "won" and back within a month is not announced twice.
   */
  private async announceWins(
    trx: Trx,
    auth: AuthContext,
    moved: Pick<LockedLead, 'id' | 'lead_no' | 'status_id' | 'assigned_to'>[],
    status: { name: string; is_won: boolean },
  ) {
    if (!status.is_won || moved.length === 0) return;
    const wonBefore = new Set(
      (
        await trx
          .selectFrom('lead_statuses')
          .select('id')
          .where('id', 'in', [...new Set(moved.map((l) => l.status_id))])
          .where('is_won', '=', true)
          .execute()
      ).map((r) => r.id),
    );
    const fresh = moved.filter((l) => !wonBefore.has(l.status_id));
    if (fresh.length === 0) return;
    const { rows: told } = await sql<{ lead_id: string }>`
      SELECT DISTINCT payload->>'leadId' AS lead_id FROM notifications
      WHERE type = 'system' AND payload->>'event' = 'lead_won' AND payload->>'leadId' = ANY(${fresh.map((l) => l.id)}::text[])
        AND created_at > now() - interval '30 days'`.execute(trx);
    const already = new Set(told.map((r) => r.lead_id));
    const wins = fresh.filter((l) => !already.has(l.id));
    if (wins.length === 0) return;
    const winnerIds = [...new Set(wins.map((l) => l.assigned_to ?? auth.userId))];
    const names = new Map(
      (
        await trx.selectFrom('users').select(['id', 'name']).where('id', 'in', winnerIds).execute()
      ).map((u) => [u.id, u.name]),
    );
    const everyone = (
      await trx.selectFrom('users').select('id').where('status', '=', 'active').execute()
    ).map((u) => u.id);
    for (const lead of wins) {
      const winnerId = lead.assigned_to ?? auth.userId;
      await this.notifications.notify(trx, {
        tenantId: auth.tenantId,
        userIds: everyone,
        type: 'system',
        payload: {
          event: 'lead_won',
          leadId: lead.id,
          leadNo: Number(lead.lead_no),
          winnerId,
          winnerName: names.get(winnerId) ?? 'A counsellor',
          status: status.name,
        },
      });
    }
  }

  /** Refuses a change that would move a lead that has paid the application fee backwards (see isStatusLocked). */
  private async assertNotLocked(
    trx: Trx,
    auth: AuthContext,
    leads: { id: string; queue: string; is_won: boolean }[],
    to: { queue: string; is_won: boolean },
  ): Promise<void> {
    if (auth.roleKey === 'super_admin' || to.is_won || to.queue === 'fee_paid') return;
    // Only an admitted lead needs its history read: did it ever stand at "fee paid"?
    const admitted = leads.filter((l) => l.is_won).map((l) => l.id);
    const paid = new Set<string>();
    if (admitted.length > 0) {
      const { rows } = await sql<{ lead_id: string }>`
        SELECT DISTINCT a.lead_id FROM lead_activities a
        JOIN lead_statuses s ON s.queue = 'fee_paid' AND (a.new_value = s.name OR starts_with(a.new_value, s.name || ' / '))
        WHERE a.type = 'status_change' AND a.lead_id = ANY (${admitted}::uuid[])`.execute(trx);
      for (const r of rows) paid.add(r.lead_id);
    }
    const locked = leads.filter((l) =>
      isStatusLocked(
        { queue: l.queue, isWon: l.is_won, hasPaid: paid.has(l.id) },
        { queue: to.queue, isWon: to.is_won },
      ),
    ).length;
    if (locked === 0) return;
    throw AppError.conflict(
      'STATUS_LOCKED',
      leads.length === 1
        ? 'The application fee is paid, so this status cannot be changed. Ask a Super Admin.'
        : `${locked} of these leads have paid the application fee, so their status cannot be changed. Untick them, or ask a Super Admin.`,
    );
  }

  private async requireStatus(trx: Trx, statusId: string, substatusId: string | null | undefined) {
    const { rows } = await sql<{
      id: string;
      name: string;
      is_open: boolean;
      requires_followup: boolean;
      substatus_name: string | null;
      requires_substatus: boolean;
      selectable: boolean;
      substatus_requires_comment: boolean;
      is_won: boolean;
      queue: string;
    }>`
      SELECT s.id, s.name, s.is_open, s.requires_followup, s.requires_substatus, s.selectable, s.is_won, s.queue, ss.name AS substatus_name,
             COALESCE(ss.requires_comment, false) AS substatus_requires_comment
      FROM lead_statuses s
      LEFT JOIN lead_substatuses ss ON ss.id = ${substatusId ?? null}::uuid AND ss.status_id = s.id
      WHERE s.id = ${statusId} AND s.is_active
        AND (${substatusId ?? null}::uuid IS NULL OR ss.id IS NOT NULL)`.execute(trx);
    if (!rows[0])
      throw invalid(
        'STATUS_INVALID',
        'statusId',
        'Choose a status that is in use (and a sub-status that belongs to it)',
      );
    return rows[0];
  }

  /**
   * The rules of disposing a lead: some statuses need the reason chosen (a sub-status), and some reasons need a
   * comment ("Other reasons"). Only a change of status is checked, so saving the same status again asks for nothing new.
   */
  private assertDisposition(
    status: {
      name: string;
      requires_substatus: boolean;
      substatus_name: string | null;
      substatus_requires_comment: boolean;
    },
    substatusGiven: boolean,
    remark: string | undefined,
  ): void {
    if (status.requires_substatus && !substatusGiven) {
      throw invalid('SUBSTATUS_REQUIRED', 'substatusId', `Choose the reason for "${status.name}"`);
    }
    if (status.substatus_requires_comment && !(remark ?? '').trim()) {
      throw invalid(
        'COMMENT_REQUIRED',
        'remark',
        `A comment is needed for "${status.substatus_name ?? 'this reason'}"`,
      );
    }
  }

  private async assertExists(
    trx: Trx,
    table: 'courses' | 'locations',
    id: string | null | undefined,
    field: string,
  ): Promise<void> {
    if (!id) return;
    const found = await trx.selectFrom(table).select('id').where('id', '=', id).executeTakeFirst();
    if (!found) throw invalid('REFERENCE_INVALID', field, 'Choose one from the list');
  }
}

// ---------------------------------------------------------------- mapping

export interface ActivityView {
  id: string;
  type: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  remark: string | null;
  user: { id: string; name: string } | null;
  createdAt: Date;
}

interface DetailRow extends Omit<ListRow, 'sort_key'> {
  first_called_at: Date | null;
  assigned_at: Date | null;
  requires_followup: boolean;
  substatus_id: string | null;
  substatus_name: string | null;
  course_id: string | null;
  course_name: string | null;
  location_id: string | null;
  location_name: string | null;
  location_type: string | null;
  created_by_name: string | null;
  open_followups: string;
}

/** The fields a lead has in every view of it (the list and the single lead), named the way the API shows them. */
function leadCore(r: {
  id: string;
  lead_no: string;
  name: string;
  primary_phone: string;
  email: string | null;
  intent: string | null;
  study_mode: string | null;
  expected_closure_on: string | null;
  interest_note: string | null;
}) {
  return {
    id: r.id,
    leadNo: r.lead_no,
    name: r.name,
    phone: r.primary_phone,
    email: r.email,
    intent: r.intent,
    studyMode: r.study_mode,
    expectedClosureOn: r.expected_closure_on,
    interestNote: r.interest_note,
  };
}

/** Whether the person may see where leads come from: the source, the form and the campaign. */
const canSeeSource = (auth: AuthContext): boolean => auth.permissions.has('lead.source');

/** The history line that says where a lead came from, without the source: "New lead" or "Enquired again". */
const withoutSource = (remark: string | null): string | null =>
  remark
    ? remark.replace(/^(New lead) from .*$/s, '$1').replace(/^(Enquired again) through .*$/s, '$1')
    : remark;

function toListItem(r: ListRow, showSource: boolean): LeadListItem {
  return {
    ...leadCore(r),
    status: { id: r.status_id, name: r.status_name, queue: r.status_queue, isOpen: r.status_open },
    queue: r.queue,
    source: showSource ? { id: r.source_id, name: r.source_name } : null,
    assignedTo: r.assigned_to ? { id: r.assigned_to, name: r.assignee_name ?? '' } : null,
    nextFollowupAt: r.next_followup_at,
    course: r.course,
    region: r.region,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const invalid = (code: string, field: string, message: string) =>
  AppError.badRequest(code, message, [{ field, message }]);

const duplicateError = (existing: {
  id: string;
  lead_no: string;
  name: string;
  assignee_name: string | null;
}) =>
  AppError.conflict('DUPLICATE_LEAD', 'A lead with this phone number already exists', {
    existing: {
      id: existing.id,
      leadNo: existing.lead_no,
      name: existing.name,
      assignedTo: existing.assignee_name,
    },
  });
