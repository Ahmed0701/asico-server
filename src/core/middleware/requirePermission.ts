import type { NextFunction, Request, Response } from "express";
import type { Permission } from "../../shared/constants/permissions.js";
import { prisma } from "../database/prisma.js";
import { AppError } from "../errors/AppError.js";
import { t } from "../i18n/index.js";
import { currentVillaScope } from "../scope/villa-scope.js";

// Must run after `auth`. ADMIN passes every check; EMPLOYEE needs the code granted in the database. With `linkedEngineer`,
// a user linked to an electrical engineer passes too, whatever it was granted: what it reaches is still only its own
// villas (the villa scope).
export function requirePermission(permission: Permission, options: { linkedEngineer?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      next(new AppError(401, t(req.locale, "errors.unauthorized"), "UNAUTHORIZED"));
      return;
    }
    if (req.user.role === "ADMIN") {
      next();
      return;
    }
    if (options.linkedEngineer && currentVillaScope()) {
      next();
      return;
    }

    const grant = await prisma.userPermission.findFirst({
      where: { userId: req.user.id, permission: { code: permission } },
      select: { userId: true },
    });
    if (!grant) {
      next(new AppError(403, t(req.locale, "errors.forbidden"), "FORBIDDEN"));
      return;
    }
    next();
  };
}
