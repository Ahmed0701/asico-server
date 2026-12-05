import { Router } from "express";
import { ifMatch } from "../../../core/concurrency/version.js";
import { idempotent } from "../../../core/idempotency/index.js";
import { auth } from "../../../core/middleware/auth.js";
import { denyEngineerScope } from "../../../core/middleware/denyEngineerScope.js";
import { requirePermission } from "../../../core/middleware/requirePermission.js";
import { validate } from "../../../core/middleware/validate.js";
import { PERMISSIONS, type Permission } from "../../../shared/constants/permissions.js";
import { idParams } from "../../../shared/validation/fields.js";
import { TodosController } from "../controller/todos.controller.js";
import { createTodoSchema, listTodosQuerySchema, updateTodoSchema } from "../validators/todos.validators.js";

const controller = new TodosController();

// Authentication first, then the permission, then validation, so a caller without access learns nothing. The to-dos are
// the whole team's (some about no villa), so a user linked to an electrical engineer never reaches them.
const can = (permission: Permission) => [auth, requirePermission(permission), denyEngineerScope];

export const todosRouter = Router();

todosRouter.get(
  "/todos",
  ...can(PERMISSIONS.TODOS_READ),
  validate(listTodosQuerySchema, "query"),
  controller.list,
);
todosRouter.get("/todos/:id", ...can(PERMISSIONS.TODOS_READ), validate(idParams, "params"), controller.get);
todosRouter.post(
  "/todos",
  ...can(PERMISSIONS.TODOS_CREATE),
  validate(createTodoSchema),
  idempotent(),
  controller.create,
);
// Also checks it as done (or not): `done` in the body.
todosRouter.patch(
  "/todos/:id",
  ...can(PERMISSIONS.TODOS_UPDATE),
  validate(idParams, "params"),
  ifMatch(),
  validate(updateTodoSchema),
  controller.update,
);
todosRouter.delete(
  "/todos/:id",
  ...can(PERMISSIONS.TODOS_DELETE),
  validate(idParams, "params"),
  ifMatch(),
  controller.remove,
);
