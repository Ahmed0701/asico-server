import { audit, withMeta } from "../../../core/audit/audit.js";
import { AppError } from "../../../core/errors/AppError.js";
import { t } from "../../../core/i18n/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import { isRecordNotFound } from "../../../shared/utils/index.js";
import type { VillaNoteDto } from "../dto/villa-notes.dto.js";
import { toVillaNoteDto, toVillaNoteSnapshot } from "../mapper/villa-notes.mapper.js";
import { VillaNotesRepository } from "../repository/villa-notes.repository.js";
import type { CreateVillaNoteInput, UpdateVillaNoteInput } from "../validators/villa-notes.validators.js";

const ENTITY = "VillaNote";

const notFound = (ctx: RequestContext): AppError =>
  new AppError(404, t(ctx.locale, "errors.villaNoteNotFound"), "VILLA_NOTE_NOT_FOUND");
const villaNotFound = (ctx: RequestContext): AppError =>
  new AppError(404, t(ctx.locale, "errors.villaNotFound"), "VILLA_NOT_FOUND");

export class VillaNotesService {
  constructor(private readonly repository = new VillaNotesRepository()) {}

  async list(villaId: string, ctx: RequestContext): Promise<VillaNoteDto[]> {
    if (!(await this.repository.villaExists(villaId))) {
      throw villaNotFound(ctx);
    }
    return (await this.repository.listByVilla(villaId)).map(toVillaNoteDto);
  }

  async create(
    actor: Actor,
    villaId: string,
    input: CreateVillaNoteInput,
    ctx: RequestContext,
  ): Promise<VillaNoteDto> {
    try {
      const created = await this.repository.transaction(async (tx) => {
        if (!(await this.repository.villaExists(villaId, tx))) {
          throw villaNotFound(ctx);
        }
        const row = await this.repository.create({ villaId, text: input.text, createdById: actor.id }, tx);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "villa_note.create",
            entity: ENTITY,
            entityId: row.id,
            after: toVillaNoteSnapshot(row),
          }),
        );
        return row;
      });
      return toVillaNoteDto(created);
    } catch (err) {
      // A villa outside the caller's scope is refused by the client as a missing record.
      throw isRecordNotFound(err) ? villaNotFound(ctx) : err;
    }
  }

  async update(
    actor: Actor,
    id: string,
    input: UpdateVillaNoteInput,
    ctx: RequestContext,
  ): Promise<VillaNoteDto> {
    try {
      const updated = await this.repository.transaction(async (tx) => {
        const before = await this.repository.findById(id, tx);
        if (!before) {
          throw notFound(ctx);
        }
        const row = await this.repository.update(id, input.text, tx);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "villa_note.update",
            entity: ENTITY,
            entityId: id,
            before: toVillaNoteSnapshot(before),
            after: toVillaNoteSnapshot(row),
          }),
        );
        return row;
      });
      return toVillaNoteDto(updated);
    } catch (err) {
      throw isRecordNotFound(err) ? notFound(ctx) : err;
    }
  }

  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    try {
      await this.repository.transaction(async (tx) => {
        const before = await this.repository.findById(id, tx);
        if (!before) {
          throw notFound(ctx);
        }
        await this.repository.delete(id, tx);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "villa_note.delete",
            entity: ENTITY,
            entityId: id,
            before: toVillaNoteSnapshot(before),
          }),
        );
      });
    } catch (err) {
      throw isRecordNotFound(err) ? notFound(ctx) : err;
    }
  }
}
