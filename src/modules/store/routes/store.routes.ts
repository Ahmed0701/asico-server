import { Router } from "express";
import { ifMatch } from "../../../core/concurrency/version.js";
import { idempotent } from "../../../core/idempotency/index.js";
import { auth } from "../../../core/middleware/auth.js";
import { importFingerprint, receiveImportFile } from "../../../core/middleware/importUpload.js";
import { importRateLimiter } from "../../../core/middleware/rateLimit.js";
import { requirePermission } from "../../../core/middleware/requirePermission.js";
import { validate } from "../../../core/middleware/validate.js";
import { PERMISSIONS, type Permission } from "../../../shared/constants/permissions.js";
import { idParams } from "../../../shared/validation/fields.js";
import { importQuerySchema } from "../../../shared/import/index.js";
import { StoreController } from "../controller/store.controller.js";
import { StoreImportController } from "../controller/store-import.controller.js";
import {
  createStoreCountSchema,
  createStoreFactorySchema,
  createStoreSupplierSchema,
  updateStoreSupplierSchema,
  updateStoreFactorySchema,
  villaIssueValueParams,
  storeReportQuerySchema,
  createStoreItemNameSchema,
  updateStoreItemNameSchema,
  createStoreItemSchema,
  createStoreMovementSchema,
  listStoreItemsQuerySchema,
  listStoreMovementsQuerySchema,
  storeImportQuerySchema,
  updateStoreItemSchema,
} from "../validators/store.validators.js";

const controller = new StoreController();
const importController = new StoreImportController();

// Authentication first, then the permission, then validation, so a caller without access learns nothing. Reading the store
// is store:read; adding items store:create, changing them and moving stock store:update, deleting an item store:delete.
const can = (permission: Permission) => [auth, requirePermission(permission)];

export const storeRouter = Router();

storeRouter.get(
  "/store/items",
  ...can(PERMISSIONS.STORE_READ),
  validate(listStoreItemsQuerySchema, "query"),
  controller.listItems,
);
storeRouter.get("/store/items/options", ...can(PERMISSIONS.STORE_READ), controller.options);
storeRouter.get(
  "/store/items/:id",
  ...can(PERMISSIONS.STORE_READ),
  validate(idParams, "params"),
  controller.getItem,
);
storeRouter.post(
  "/store/items",
  ...can(PERMISSIONS.STORE_CREATE),
  validate(createStoreItemSchema),
  idempotent(),
  controller.createItem,
);
storeRouter.patch(
  "/store/items/:id",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(idParams, "params"),
  ifMatch(),
  validate(updateStoreItemSchema),
  controller.updateItem,
);
storeRouter.delete(
  "/store/items/:id",
  ...can(PERMISSIONS.STORE_DELETE),
  validate(idParams, "params"),
  ifMatch(),
  controller.removeItem,
);

// The movements: every change of the stock, newest first. A POST receives, issues or corrects; a DELETE takes back an
// item's last movement.
// A stock count of a whole store: store:update, like a single count.
storeRouter.post(
  "/store/counts",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(createStoreCountSchema),
  idempotent(),
  controller.count,
);

// What the store issued to a villa, in value (read with the store).
storeRouter.get(
  "/store/villas/:villaId/value",
  ...can(PERMISSIONS.STORE_READ),
  validate(villaIssueValueParams, "params"),
  controller.villaValue,
);

// The usage reports: what came in and went out in a period, by item or by villa.
storeRouter.get(
  "/store/reports/items",
  ...can(PERMISSIONS.STORE_READ),
  validate(storeReportQuerySchema, "query"),
  controller.usageByItem,
);
storeRouter.get(
  "/store/reports/villas",
  ...can(PERMISSIONS.STORE_READ),
  validate(storeReportQuerySchema, "query"),
  controller.usageByVilla,
);

// The stores (Mutlaa, Khitan): every item has a stock in each.
storeRouter.get("/store/warehouses", ...can(PERMISSIONS.STORE_READ), controller.warehouses);

// The import of items and their stock into one store (?warehouseId=): the template and the upload share store:import and
// the rate limit. The Idempotency-Key is required, so a retried upload never imports twice.
storeRouter.get(
  "/store/import/template",
  ...can(PERMISSIONS.STORE_IMPORT),
  importRateLimiter,
  importController.template,
);
storeRouter.post(
  "/store/import",
  ...can(PERMISSIONS.STORE_IMPORT),
  importRateLimiter,
  validate(storeImportQuerySchema, "query"),
  receiveImportFile,
  idempotent({ required: true, fingerprint: importFingerprint }),
  importController.import,
);

// The items list's import (store:import, rate limited, the Idempotency-Key required).
storeRouter.get(
  "/store/item-names/import/template",
  ...can(PERMISSIONS.STORE_IMPORT),
  importRateLimiter,
  importController.itemNamesTemplate,
);
storeRouter.post(
  "/store/item-names/import",
  ...can(PERMISSIONS.STORE_IMPORT),
  importRateLimiter,
  validate(importQuerySchema, "query"),
  receiveImportFile,
  idempotent({ required: true, fingerprint: importFingerprint }),
  importController.itemNamesImport,
);

// The list of item names, by category: read with the store, added with store:create, deleted with store:delete.
storeRouter.get("/store/item-names", ...can(PERMISSIONS.STORE_READ), controller.listItemNames);
storeRouter.post(
  "/store/item-names",
  ...can(PERMISSIONS.STORE_CREATE),
  validate(createStoreItemNameSchema),
  idempotent(),
  controller.createItemName,
);
storeRouter.patch(
  "/store/item-names/:id",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(idParams, "params"),
  validate(updateStoreItemNameSchema),
  controller.updateItemName,
);
storeRouter.delete(
  "/store/item-names/:id",
  ...can(PERMISSIONS.STORE_DELETE),
  validate(idParams, "params"),
  controller.removeItemName,
);

// The suppliers the store buys from: read with the store, added with store:create, changed with store:update, deleted
// with store:delete.
storeRouter.get("/store/suppliers", ...can(PERMISSIONS.STORE_READ), controller.listSuppliers);
storeRouter.post(
  "/store/suppliers",
  ...can(PERMISSIONS.STORE_CREATE),
  validate(createStoreSupplierSchema),
  idempotent(),
  controller.createSupplier,
);
storeRouter.patch(
  "/store/suppliers/:id",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(idParams, "params"),
  validate(updateStoreSupplierSchema),
  controller.updateSupplier,
);
storeRouter.delete(
  "/store/suppliers/:id",
  ...can(PERMISSIONS.STORE_DELETE),
  validate(idParams, "params"),
  controller.removeSupplier,
);

// The factories of the wires and the boxes: read with the store, added with store:create, deleted with store:delete.
storeRouter.get("/store/factories", ...can(PERMISSIONS.STORE_READ), controller.listFactories);
storeRouter.post(
  "/store/factories",
  ...can(PERMISSIONS.STORE_CREATE),
  validate(createStoreFactorySchema),
  idempotent(),
  controller.createFactory,
);
storeRouter.patch(
  "/store/factories/:id",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(idParams, "params"),
  validate(updateStoreFactorySchema),
  controller.renameFactory,
);
storeRouter.delete(
  "/store/factories/:id",
  ...can(PERMISSIONS.STORE_DELETE),
  validate(idParams, "params"),
  controller.removeFactory,
);

storeRouter.get(
  "/store/movements",
  ...can(PERMISSIONS.STORE_READ),
  validate(listStoreMovementsQuerySchema, "query"),
  controller.listMovements,
);
storeRouter.post(
  "/store/movements",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(createStoreMovementSchema),
  idempotent(),
  controller.move,
);
storeRouter.delete(
  "/store/movements/:id",
  ...can(PERMISSIONS.STORE_UPDATE),
  validate(idParams, "params"),
  controller.undoMovement,
);
