import { z } from "zod";
import { paginationQuerySchema } from "../../../shared/query/pagination.js";
import { calendarDateField } from "../../../shared/validation/dates.js";
import { hasAnyField, required } from "../../../shared/validation/fields.js";
import { TODO_PRIORITIES, TODO_SORT_FIELDS } from "../dto/todos.dto.js";

// "createdAt", "dueDate:asc" or "priority:desc", for the whitelisted fields only.
const sortPattern = new RegExp(`^(${TODO_SORT_FIELDS.join("|")})(:(asc|desc))?$`);

const id = z.string(required).pipe(z.uuid({ error: "validation.idInvalid" }));
const queryId = z.uuid({ error: "validation.idInvalid" });

// The to-do itself: 1 to 4000 characters.
const text = z
  .string(required)
  .trim()
  .min(1, { error: "validation.todoTextLength" })
  .max(4000, { error: "validation.todoTextLength" });

const priority = z.enum(TODO_PRIORITIES, { error: "validation.priorityInvalid" });

const booleanQuery = z
  .enum(["true", "false"], { error: "validation.booleanInvalid" })
  .transform((value) => value === "true");

export const listTodosQuerySchema = paginationQuerySchema.extend({
  sort: z.string().regex(sortPattern, { error: "validation.sortTodosInvalid" }).optional(),
  // Looks in the text and the villa number.
  search: z.string().trim().max(100, { error: "validation.searchTooLong" }).optional(),
  // true: only the done ones; false: only the open ones. Missing: all of them.
  done: booleanQuery.optional(),
  villaId: queryId.optional(),
  priority: priority.optional(),
  // true: only the open ones past their due day.
  overdue: booleanQuery.optional(),
});

export const createTodoSchema = z.strictObject({
  text,
  villaId: id.nullable().optional(),
  dueDate: calendarDateField.nullable().optional(),
  priority: priority.optional(),
});

export const updateTodoSchema = z
  .strictObject({
    text: text.optional(),
    villaId: id.nullable().optional(),
    dueDate: calendarDateField.nullable().optional(),
    priority: priority.optional(),
    // Checking it as done moves it to the done list; unchecking moves it back.
    done: z.boolean({ error: "validation.booleanInvalid" }).optional(),
  })
  .refine(hasAnyField, { error: "validation.atLeastOneField" });

export type ListTodosQuery = z.output<typeof listTodosQuerySchema>;
export type CreateTodoInput = z.output<typeof createTodoSchema>;
export type UpdateTodoInput = z.output<typeof updateTodoSchema>;
