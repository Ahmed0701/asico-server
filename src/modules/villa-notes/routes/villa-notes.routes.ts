import { Router } from "express";
import { idempotent } from "../../../core/idempotency/index.js";
import { auth } from "../../../core/middleware/auth.js";
import { requirePermission } from "../../../core/middleware/requirePermission.js";
import { validate } from "../../../core/middleware/validate.js";
import { PERMISSIONS, type Permission } from "../../../shared/constants/permissions.js";
import { VillaNotesController } from "../controller/villa-notes.controller.js";
import {
  createVillaNoteSchema,
  updateVillaNoteSchema,
  villaNoteParams,
  villaNoteVillaParams,
} from "../validators/villa-notes.validators.js";

const controller = new VillaNotesController();

// Authentication first, then the permission, then validation, so a caller without access learns nothing.
const can = (permission: Permission) => [auth, requirePermission(permission)];

export const villaNotesRouter = Router();

// Whoever opens a villa reads its important notes; whoever changes a villa adds, edits and deletes them.
villaNotesRouter.get(
  "/villas/:villaId/notes",
  ...can(PERMISSIONS.VILLAS_DETAIL),
  validate(villaNoteVillaParams, "params"),
  controller.list,
);
villaNotesRouter.post(
  "/villas/:villaId/notes",
  ...can(PERMISSIONS.VILLAS_UPDATE),
  validate(villaNoteVillaParams, "params"),
  validate(createVillaNoteSchema),
  idempotent(),
  controller.create,
);
villaNotesRouter.patch(
  "/villa-notes/:id",
  ...can(PERMISSIONS.VILLAS_UPDATE),
  validate(villaNoteParams, "params"),
  validate(updateVillaNoteSchema),
  controller.update,
);
villaNotesRouter.delete(
  "/villa-notes/:id",
  ...can(PERMISSIONS.VILLAS_UPDATE),
  validate(villaNoteParams, "params"),
  controller.remove,
);
