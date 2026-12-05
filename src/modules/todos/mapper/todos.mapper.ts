import { toDay } from "../../../shared/utils/day.js";
import { locationOf } from "../../villas/mapper/villas.mapper.js";
import type { TodoDto } from "../dto/todos.dto.js";
import type { TodoRow } from "../repository/todos.repository.js";

// `today` is the day (YYYY-MM-DD, in the app's time zone) a due date is compared with.
export function toTodoDto(row: TodoRow, today: string): TodoDto {
  const dueDate = row.dueDate ? toDay(row.dueDate) : null;
  return {
    id: row.id,
    text: row.text,
    villa: row.villa
      ? {
          id: row.villa.id,
          villaNumber: row.villa.villaNumber,
          location: locationOf(row.villa.area.name, row.villa.block, row.villa.plot),
        }
      : null,
    dueDate,
    priority: row.priority,
    done: row.doneAt !== null,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    overdue: row.doneAt === null && dueDate !== null && dueDate < today,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// What the audit entry records.
export function toTodoSnapshot(row: TodoRow) {
  return {
    text: row.text,
    villaId: row.villa?.id ?? null,
    villaNumber: row.villa?.villaNumber ?? null,
    dueDate: row.dueDate ? toDay(row.dueDate) : null,
    priority: row.priority,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
  };
}
