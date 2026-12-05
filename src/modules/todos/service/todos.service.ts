import { audit, withMeta } from "../../../core/audit/audit.js";
import { assertVersion, versionConflict } from "../../../core/concurrency/version.js";
import { AppError } from "../../../core/errors/AppError.js";
import { t } from "../../../core/i18n/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import { buildMeta, toPagination } from "../../../shared/query/pagination.js";
import { parseSort } from "../../../shared/query/sort.js";
import { envDeadlinePolicy } from "../../../core/config/deadlinePolicy.js";
import { type DeadlinePolicy, zoneToday } from "../../../shared/utils/deadline.js";
import { toDay } from "../../../shared/utils/day.js";
import { isRecordNotFound } from "../../../shared/utils/index.js";
import {
  TODO_SORT_FIELDS,
  isTodoSortField,
  type TodoDto,
  type TodoListResult,
  type TodoSort,
} from "../dto/todos.dto.js";
import { toTodoDto, toTodoSnapshot } from "../mapper/todos.mapper.js";
import { TodosRepository, type Db, type TodoFields, type TodoRow } from "../repository/todos.repository.js";
import type { CreateTodoInput, ListTodosQuery, UpdateTodoInput } from "../validators/todos.validators.js";

// The open list: the soonest due first (no date last). The done list asks for doneAt itself.
const DEFAULT_SORT: TodoSort = { field: "dueDate", direction: "asc" };
const ENTITY = "Todo";

const notFound = (ctx: RequestContext): AppError =>
  new AppError(404, t(ctx.locale, "errors.todoNotFound"), "TODO_NOT_FOUND");
const villaNotFound = (ctx: RequestContext): AppError =>
  new AppError(404, t(ctx.locale, "errors.villaNotFound"), "VILLA_NOT_FOUND");

// The audit action of a change: checking or unchecking "done" alone has its own, anything else is an update.
function actionOf(input: UpdateTodoInput): string {
  const onlyDone = Object.keys(input).every((key) => key === "done");
  let action = "todo.update";
  if (onlyDone && input.done === true) action = "todo.done";
  else if (onlyDone && input.done === false) action = "todo.done_undo";
  return action;
}

export class TodosService {
  constructor(
    private readonly repository = new TodosRepository(),
    private readonly clock: () => Date = () => new Date(),
    private readonly policy: Pick<DeadlinePolicy, "timeZone"> = envDeadlinePolicy(),
  ) {}

  // Today, in the app's time zone, as YYYY-MM-DD and as the DATE value it is stored as.
  private today(): { day: string; date: Date } {
    const date = zoneToday(this.clock(), this.policy.timeZone);
    return { day: toDay(date), date };
  }

  async list(query: ListTodosQuery): Promise<TodoListResult> {
    const requested = parseSort(query.sort, TODO_SORT_FIELDS);
    const sort: TodoSort =
      requested && isTodoSortField(requested.field)
        ? { field: requested.field, direction: requested.direction }
        : DEFAULT_SORT;
    const { page, limit, skip, take } = toPagination(query);
    const today = this.today();
    const { rows, total } = await this.repository.list({
      search: query.search,
      done: query.done,
      villaId: query.villaId,
      priority: query.priority,
      overdueBefore: query.overdue ? today.date : undefined,
      sort,
      skip,
      take,
    });
    return { items: rows.map((row) => toTodoDto(row, today.day)), meta: buildMeta(page, limit, total) };
  }

  async get(id: string, ctx: RequestContext): Promise<TodoDto> {
    const row = await this.repository.findById(id);
    if (!row) throw notFound(ctx);
    return toTodoDto(row, this.today().day);
  }

  async create(actor: Actor, input: CreateTodoInput, ctx: RequestContext): Promise<TodoDto> {
    const created = await this.repository.transaction(async (tx) => {
      if (input.villaId && !(await this.repository.villaExists(input.villaId, tx))) throw villaNotFound(ctx);
      const row = await this.repository.create(
        {
          text: input.text,
          villaId: input.villaId ?? null,
          dueDate: input.dueDate ?? null,
          priority: input.priority ?? "MEDIUM",
          createdById: actor.id,
        },
        tx,
      );
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "todo.create",
          entity: ENTITY,
          entityId: row.id,
          after: toTodoSnapshot(row),
        }),
      );
      return row;
    });
    return toTodoDto(created, this.today().day);
  }

  async update(
    actor: Actor,
    id: string,
    input: UpdateTodoInput,
    ctx: RequestContext,
    expectedVersion?: number,
  ): Promise<TodoDto> {
    try {
      const updated = await this.repository.transaction(async (tx) => {
        const target = await this.lock(id, expectedVersion, ctx, tx);
        if (input.villaId && !(await this.repository.villaExists(input.villaId, tx)))
          throw villaNotFound(ctx);
        const data: TodoFields = {
          ...(input.text !== undefined && { text: input.text }),
          ...(input.villaId !== undefined && { villaId: input.villaId }),
          ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
          ...(input.priority !== undefined && { priority: input.priority }),
        };
        // Checking an already done one keeps its time; unchecking clears it.
        if (input.done === true && target.doneAt === null) data.doneAt = this.clock();
        else if (input.done === false) data.doneAt = null;
        const row = await this.repository.update(id, target.version, data, tx);
        if (!row) {
          throw versionConflict(ctx.locale, (await this.repository.lockVersion(id, tx)) ?? target.version);
        }
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: actionOf(input),
            entity: ENTITY,
            entityId: id,
            before: toTodoSnapshot(target),
            after: toTodoSnapshot(row),
          }),
        );
        return row;
      });
      return toTodoDto(updated, this.today().day);
    } catch (err) {
      throw isRecordNotFound(err) ? notFound(ctx) : err;
    }
  }

  async remove(actor: Actor, id: string, ctx: RequestContext, expectedVersion?: number): Promise<void> {
    try {
      await this.repository.transaction(async (tx) => {
        const target = await this.lock(id, expectedVersion, ctx, tx);
        if (!(await this.repository.delete(id, target.version, tx))) {
          throw versionConflict(ctx.locale, (await this.repository.lockVersion(id, tx)) ?? target.version);
        }
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "todo.delete",
            entity: ENTITY,
            entityId: id,
            before: toTodoSnapshot(target),
          }),
        );
      });
    } catch (err) {
      throw isRecordNotFound(err) ? notFound(ctx) : err;
    }
  }

  // Locks the row for this transaction, refuses a version the caller did not read, and returns the row as it is now.
  private async lock(
    id: string,
    expectedVersion: number | undefined,
    ctx: RequestContext,
    tx: Db,
  ): Promise<TodoRow> {
    const version = await this.repository.lockVersion(id, tx);
    if (version === null) throw notFound(ctx);
    assertVersion(ctx.locale, expectedVersion, version);
    const row = await this.repository.findById(id, tx);
    if (!row) throw notFound(ctx);
    return row;
  }
}
