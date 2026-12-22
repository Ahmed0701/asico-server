import { Router } from "express";
import { auth } from "../../../core/middleware/auth.js";
import { denyEngineerScope } from "../../../core/middleware/denyEngineerScope.js";
import { idempotent } from "../../../core/idempotency/index.js";
import { importFingerprint, receiveImportFile } from "../../../core/middleware/importUpload.js";
import { exportRateLimiter, importRateLimiter } from "../../../core/middleware/rateLimit.js";
import { importQuerySchema } from "../../../shared/import/index.js";
import { requirePermission } from "../../../core/middleware/requirePermission.js";
import { validate } from "../../../core/middleware/validate.js";
import { PERMISSIONS } from "../../../shared/constants/permissions.js";
import { MonthlyProgressController } from "../controller/monthly-progress.controller.js";
import {
  applicationQuerySchema,
  contractorPaymentParams,
  donePaymentsQuerySchema,
  applicationsQuerySchema,
  manualPaymentSchema,
  monthlyProgressQuerySchema,
  owedByMonthQuerySchema,
  paymentParams,
  villaPaymentParams,
} from "../validators/monthly-progress.validators.js";

const controller = new MonthlyProgressController();

// The payments are the villas' money: a user linked to an electrical engineer never reaches them (denyEngineerScope).

export const monthlyProgressRouter = Router();

// The Monthly Payments page: each villa's progress now, its last payment and what its contractor is owed now. Read with
// villas:read. Never by a user linked to an electrical engineer.
monthlyProgressRouter.get(
  "/monthly-progress",
  auth,
  requirePermission(PERMISSIONS.VILLAS_READ),
  denyEngineerScope,
  validate(monthlyProgressQuerySchema, "query"),
  controller.list,
);

// What is owed, grouped by the month the work was finished in: each month its villas and total (villas:read, like the
// list). Never by a user linked to an electrical engineer.
monthlyProgressRouter.get(
  "/monthly-progress/months",
  auth,
  requirePermission(PERMISSIONS.VILLAS_READ),
  denyEngineerScope,
  validate(owedByMonthQuerySchema, "query"),
  controller.owedByMonth,
);

// The Monthly Payments list (its search and filters) as one Payment Application form per villa, for what is owed now:
// Excel or PDF files in one ZIP (payments:read, with the export rate limit).
monthlyProgressRouter.get(
  "/monthly-progress/applications",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  denyEngineerScope,
  exportRateLimiter,
  validate(applicationsQuerySchema, "query"),
  controller.paymentApplications,
);

// The Done Payments page: the payments made, month by month, grouped by contractor (payments:read).
monthlyProgressRouter.get(
  "/progress-payments/done",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  denyEngineerScope,
  validate(donePaymentsQuerySchema, "query"),
  controller.donePayments,
);

// A villa's payment history, the latest first, and what is owed now (payments:read).
monthlyProgressRouter.get(
  "/villas/:villaId/progress-payments",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  denyEngineerScope,
  validate(villaPaymentParams, "params"),
  controller.villaHistory,
);

// The same history as an Excel file (payments:read, with the export rate limit).
monthlyProgressRouter.get(
  "/villas/:villaId/progress-payments/export",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  denyEngineerScope,
  exportRateLimiter,
  validate(villaPaymentParams, "params"),
  controller.exportVillaHistory,
);

// Pays a villa's contractor what it is owed now (payments:create), and takes back a villa's latest payment
// (payments:delete).
monthlyProgressRouter.post(
  "/villas/:villaId/progress-payments",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_CREATE),
  denyEngineerScope,
  validate(villaPaymentParams, "params"),
  controller.pay,
);
// Pays every villa of one contractor what it is owed now, all in one transaction: the contractor's month
// (payments:create).
monthlyProgressRouter.post(
  "/contractors/:contractorId/progress-payments",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_CREATE),
  denyEngineerScope,
  validate(contractorPaymentParams, "params"),
  controller.payContractor,
);
// Payments made before the system, for any villas, from an Excel file: the template and the upload share the permission
// and the rate limit. The Idempotency-Key is required, so a retried upload never imports twice.
monthlyProgressRouter.get(
  "/progress-payments/import/template",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_CREATE),
  denyEngineerScope,
  importRateLimiter,
  controller.importTemplate,
);
monthlyProgressRouter.post(
  "/progress-payments/import",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_CREATE),
  denyEngineerScope,
  importRateLimiter,
  validate(importQuerySchema, "query"),
  receiveImportFile,
  idempotent({ required: true, fingerprint: importFingerprint }),
  controller.importPrevious,
);

// A payment made before the system, entered by hand (payments:create).
monthlyProgressRouter.post(
  "/villas/:villaId/progress-payments/manual",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_CREATE),
  denyEngineerScope,
  validate(villaPaymentParams, "params"),
  validate(manualPaymentSchema, "body"),
  controller.addManual,
);
// One payment on the company's Payment Application form, as an Excel file (payments:read, with the export rate limit).
monthlyProgressRouter.get(
  "/progress-payments/:id/application",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  denyEngineerScope,
  exportRateLimiter,
  validate(paymentParams, "params"),
  validate(applicationQuerySchema, "query"),
  controller.paymentApplication,
);
monthlyProgressRouter.delete(
  "/progress-payments/:id",
  auth,
  requirePermission(PERMISSIONS.PAYMENTS_DELETE),
  denyEngineerScope,
  validate(paymentParams, "params"),
  controller.undo,
);
