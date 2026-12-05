import { lockVersion } from "../../../core/concurrency/version.js";
import { prisma } from "../../../core/database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { escapeLike } from "../../../shared/query/where.js";
import type { TodoPriority, TodoSort } from "../dto/todos.dto.js";

export type Db = Prisma.TransactionClient;

const select = {
  id: true,
  text: true,
  dueDate: true,
  priority: true,
  doneAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  villa: {
    select: { id: true, villaNumber: true, block: true, plot: true, area: { select: { name: true } } },
  },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.TodoSelect;

export type TodoRow = Prisma.TodoGetPayload<{ select: typeof select }>;

export type TodoFields = {
  text?: string;
  villaId?: string | null;
  dueDate?: Date | null;
  priority?: TodoPriority;
  doneAt?: Date | null;
};

type ListParams = {
  search?: string | undefined;
  done?: boolean | undefined;
  villaId?: string | undefined;
  priority?: TodoPriority | undefined;
  // The open to-dos due before this day (today in the app's time zone).
  overdueBefore?: Date | undefined;
  sort: TodoSort;
  skip: number;
  take: number;
};

// The search looks in the text and the villa number.
function whereOf({
  search,
  done,
  villaId,
  priority,
  overdueBefore,
}: Omit<ListParams, "sort" | "skip" | "take">): Prisma.TodoWhereInput {
  const term = search ? escapeLike(search) : undefined;
  return {
    ...(done !== undefined && { doneAt: done ? { not: null } : null }),
    ...(villaId && { villaId }),
    ...(priority && { priority }),
    ...(overdueBefore && { doneAt: null, dueDate: { lt: overdueBefore } }),
    ...(term && {
      OR: [
        { text: { contains: term, mode: "insensitive" } },
        { villa: { villaNumber: { contains: term, mode: "insensitive" } } },
      ],
    }),
  };
}

// `id` breaks ties so pages never repeat or skip rows that share a value. A to-do with no due date comes last either way.
function orderByOf({ field, direction }: TodoSort): Prisma.TodoOrderByWithRelationInput[] {
  switch (field) {
    case "dueDate":
      return [{ dueDate: { sort: direction, nulls: "last" } }, { createdAt: "desc" }, { id: "asc" }];
    case "doneAt":
      return [{ doneAt: { sort: direction, nulls: "last" } }, { id: "asc" }];
    case "priority":
      return [{ priority: direction }, { dueDate: { sort: "asc", nulls: "last" } }, { id: "asc" }];
    case "text":
      return [{ text: direction }, { id: "asc" }];
    default:
      return [{ createdAt: direction }, { id: "asc" }];
  }
}

export class TodosRepository {
  transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    return prisma.$transaction(work);
  }

  async list(params: ListParams, db: Db = prisma): Promise<{ rows: TodoRow[]; total: number }> {
    const where = whereOf(params);
    const [rows, total] = await Promise.all([
      db.todo.findMany({
        where,
        select,
        orderBy: orderByOf(params.sort),
        skip: params.skip,
        take: params.take,
      }),
      db.todo.count({ where }),
    ]);
    return { rows, total };
  }

  findById(id: string, db: Db = prisma): Promise<TodoRow | null> {
    return db.todo.findUnique({ where: { id }, select });
  }

  async villaExists(id: string, db: Db = prisma): Promise<boolean> {
    return (await db.villa.findUnique({ where: { id }, select: { id: true } })) !== null;
  }

  create(
    data: {
      text: string;
      villaId: string | null;
      dueDate: Date | null;
      priority: TodoPriority;
      createdById: string;
    },
    db: Db = prisma,
  ): Promise<TodoRow> {
    return db.todo.create({ data, select });
  }

  // Locks the row for the rest of the transaction and returns its version (null: no such row).
  lockVersion(id: string, db: Db): Promise<number | null> {
    return lockVersion(db, "Todo", id);
  }

  // Compare-and-set: changes the row only if it is still at `version`, and bumps the version. Null: it was not.
  async update(id: string, version: number, data: TodoFields, db: Db = prisma): Promise<TodoRow | null> {
    const { count } = await db.todo.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    return count === 1 ? db.todo.findUnique({ where: { id }, select }) : null;
  }

  // False: the row was not at `version` any more.
  async delete(id: string, version: number, db: Db = prisma): Promise<boolean> {
    const { count } = await db.todo.deleteMany({ where: { id, version } });
    return count === 1;
  }
}
