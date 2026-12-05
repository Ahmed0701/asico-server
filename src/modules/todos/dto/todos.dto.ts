import type { PageMeta } from "../../../shared/query/pagination.js";

export const TODO_SORT_FIELDS = ["createdAt", "dueDate", "priority", "text", "doneAt"] as const;
export type TodoSortField = (typeof TODO_SORT_FIELDS)[number];

export function isTodoSortField(value: string): value is TodoSortField {
  return (TODO_SORT_FIELDS as readonly string[]).includes(value);
}

export type TodoSort = { field: TodoSortField; direction: "asc" | "desc" };

export const TODO_PRIORITIES = ["LOW", "MEDIUM", "HIGH"] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];

// A to-do of the team: its text, the villa it is about (null: a general one), when it is due (a calendar day, YYYY-MM-DD;
// null: no date) and how urgent it is. `done` is true once someone checked it as done (`doneAt` is when).
// `overdue`: not done and its due day is before today (in the app's time zone).
export type TodoDto = {
  id: string;
  text: string;
  villa: { id: string; villaNumber: string; location: string } | null;
  dueDate: string | null;
  priority: TodoPriority;
  done: boolean;
  doneAt: string | null;
  overdue: boolean;
  createdBy: { id: string; name: string } | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type TodoListResult = { items: TodoDto[]; meta: PageMeta };
